import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compareRemaining,
  constrainedBalance,
  nativeMaxAgeMs,
  nativeStale,
  staleFunds,
  usable,
} from '../src/budget.ts'
import { ranked, validQuota } from '../src/types.ts'
import { compareCandidates, emptyTiers, planTiers, tierIssue } from '../src/tiers.ts'

const now = Date.now()
const lead = { name: 'Codex CLI', model: 'gpt-6.3-extra' }
const second = { name: 'Claude Code', model: 'opus' }
const policy = '到期与成本优先'
const row = (choice, left, options = {}) => ({
  name: choice.name,
  at: now,
  source: '订阅额度',
  origin: 'native',
  plan: 'plan',
  unit: '%',
  left,
  ...options,
})
function snapshot(balances) {
  return {
    agents: [lead, second].map(({ name, model }) => ({
      name,
      policy,
      ready: true,
      preview: { model, models: [{ id: model }] },
    })),
    threads: [],
    prefs: { allowApi: false },
    budget: { policy, balances },
    tiers: emptyTiers(),
  }
}

test('native readings age out at five minutes or reset, manual records keep their 24-hour lifetime', () => {
  assert.equal(nativeMaxAgeMs, 300_000)
  const fresh = row(lead, 10)
  assert.equal(nativeStale(fresh, now + nativeMaxAgeMs - 1), false)
  assert.equal(usable(fresh, now + nativeMaxAgeMs), false)
  assert.ok(nativeStale({ ...fresh, stale: true }, now))
  assert.ok(nativeStale({ ...fresh, reset: now }, now))
  assert.ok(nativeStale({ ...fresh, at: now + 1 }, now))
  const manual = { ...fresh, origin: 'manual', at: now - 23 * 3600_000 }
  assert.equal(nativeStale(manual), false)
  assert.ok(usable(manual, now))
  assert.equal(usable(manual, now + 3600_000), false)
  assert.ok(validQuota(manual))
  assert.equal(validQuota({ ...manual, native: true }), false)
})

test('automatic tiers skip a stale source, recover after refresh and preserve unknown routes', () => {
  const b = row(lead, 90, { at: now - nativeMaxAgeMs })
  const s = snapshot([b])
  assert.match(tierIssue(s, lead), /刷新/)
  assert.equal(tierIssue(s, second), '')
  const choose = () =>
    planTiers({ ...emptyTiers(), module: [lead, second] }, { mode: 'module', text: 'test' }, s)[0].name
  assert.equal(choose(), second.name)
  b.at = now
  assert.equal(choose(), lead.name)
  b.left = 0
  assert.match(tierIssue(s, lead), /用尽/)
  b.at = now - nativeMaxAgeMs
  assert.match(tierIssue(s, lead), /用尽/)
  b.left = 1
  b.model = 'other'
  assert.equal(tierIssue(s, lead), '')
  b.model = lead.model
  b.displayOnly = true
  assert.equal(tierIssue(s, lead), '')
})

test('tightest simultaneous window controls capacity without rewriting an earlier reset or label', () => {
  const reset = now + 60_000
  const hourly = row(lead, 90, { reset, plan: 'hour' })
  const weekly = row(lead, 10, { reset: reset + 60_000, plan: 'week', model: lead.model })
  const other = row(second, 50, { reset })
  const s = snapshot([hourly, weekly, other])
  assert.deepEqual(constrainedBalance([hourly, weekly]), { ...hourly, limitRatio: 0.1 })
  const credits = row(lead, 800, { unit: '积分', total: 1000 })
  assert.deepEqual(constrainedBalance([credits, weekly]), { ...credits, limitRatio: 0.1 })
  assert.ok(compareCandidates(s, lead, second) > 0)
  weekly.stale = true
  assert.match(tierIssue(s, lead), /刷新/)
  weekly.stale = false
  weekly.left = 0
  assert.match(tierIssue(s, lead), /用尽/)
  weekly.left = 80
  assert.ok(compareCandidates(s, lead, second) < 0)
  other.reset -= 1
  assert.ok(compareCandidates(s, lead, second) > 0)
})

test('only percentages, proportions or same-provider equal units can be compared', () => {
  const x = row(lead, 20, { unit: '积分' })
  const y = row(second, 1000, { unit: '积分' })
  assert.equal(compareRemaining(x, y), 0)
  assert.equal(compareRemaining(x, { ...y, name: x.name, unit: '元' }), 0)
  assert.ok(compareRemaining(x, { ...y, name: x.name }) > 0)
  assert.ok(compareRemaining({ ...x, total: 25 }, { ...y, unit: '元', total: 5000 }) < 0)
})

test('verified ranking prefers imminent deadlines then greater remaining share even across units', () => {
  const s = snapshot([])
  const [a, b] = s.agents
  a.quota = { ...row(lead, 30), native: true }
  b.quota = { ...row(second, 5), unit: '积分', total: '10', native: true }
  const first = () => ranked(s.agents, false, a.name)[0].name
  assert.equal(first(), b.name)
  a.quota.resetAt = new Date(now + 60_000).toISOString()
  assert.equal(first(), a.name)
  b.quota.source = '免费积分'
  assert.equal(first(), b.name)
  a.quota.resetAt = undefined
  b.quota.source = '活动赠送'
  a.quota.source = '免费积分'
  assert.equal(first(), b.name)
  b.quota.at = now - nativeMaxAgeMs
  assert.equal(first(), a.name)
  b.quota.at = now
  b.quota.source = 'API Key'
  assert.equal(first(), a.name)
})

test('different sources can take over, but stale windows cannot vouch for the same subscription', () => {
  const old = row(lead, 75, { stale: true })
  const paid = row(lead, 5, { source: '付费余额', unit: '元' })
  const rows = [old, paid]
  assert.ok(staleFunds(rows, lead.name, lead.model, '订阅额度'))
  assert.equal(staleFunds(rows, lead.name, lead.model, '付费余额'), false)
  assert.equal(staleFunds(rows, lead.name, lead.model, '原生默认'), false)
  rows.push(row(lead, 123, { unit: 'Credits', source: '未知' }))
  assert.ok(staleFunds(rows, lead.name, lead.model, '订阅额度'))
})

test('manual SOTA lead remains first when the reviewer has more capacity', () => {
  const s = snapshot([row(lead, 5), row(second, 90)])
  const tiers = { ...emptyTiers(), sota: [lead, second] }
  const task = { mode: 'sota', text: 'test', automatic: true }
  assert.equal(planTiers(tiers, task, s)[0].name, lead.name)
  assert.equal(planTiers(emptyTiers(), task, s)[0].name, second.name)
})
