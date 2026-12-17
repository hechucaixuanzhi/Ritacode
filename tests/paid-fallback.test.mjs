import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import { autoJob, billing, ranked, preferredQuota } from '../src/types.ts'

const paid = 'openai/gpt-6-luna'
const free = 'opencode/example-free'
async function until(f) {
  const start = Date.now()
  while (!f()) {
    if (Date.now() - start > 10000) throw Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}
async function fixture(ctx, group = false) {
  mkdirSync('.local', { recursive: true })
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/paid-')), true)
  ctx.after(() => s.close())
  if (group)
    await s.action({
      op: 'room',
      command: {
        kind: 'create',
        title: 'test',
        cwd: s.cwd,
        members: ['OpenCode', 'DSH'].map((name) => ({ name, role: 'check' })),
      },
    })
  else s.start(['OpenCode'], s.cwd)
  await until(() => s.threads.every((t) => t.online))
  const t = s.threads.find((t) => t.name === 'OpenCode')
  // Keep the simulated transport, exercise production source validation and preflight.
  s.demo = false
  t.models.push({ id: free, name: 'Free' }, { id: paid, name: 'OpenAI / GPT-6 Luna' })
  t.model = paid
  const agent = (v = t) => s.snapshot().agents.find((a) => a.name === v.name)
  const job = (v = t) => autoJob(v, agent(v), s.prefs)
  const record = (source, left, name = t.name) =>
    s.action({ op: 'quota', quota: { name, source, left } })
  async function send() {
    await s.action({ op: 'send', jobs: [{ ...job(), text: 'sample' }], parallel: false })
    await until(() => !t.busy)
  }
  return { s, t, agent, job, record, send }
}
test('manual OpenCode paid model uses native billing without a balance record, including when free is empty', async (ctx) => {
  const { t, job, record, send } = await fixture(ctx)
  assert.equal(job().source, '原生默认')
  await send()
  await record('免费积分', '0')
  assert.equal(job().source, '原生默认')
  await send()
  assert.equal(t.model, paid)
  assert.equal(t.items.filter((i) => i.kind === 'answer').length, 2)
})
test('default order and app-specific priority use current balances without labelling a paid model free', async (ctx) => {
  const { s, t, agent, job, record, send } = await fixture(ctx)
  await record('免费积分', '1')
  await record('订阅额度', '2')
  await record('付费余额', '3')
  assert.equal(agent().quota.source, '免费积分')
  assert.equal(job().source, '订阅额度')
  assert.equal(billing(agent(), free, s.prefs), '免费积分')
  await record('免费积分', '0')
  assert.equal(agent().quota.source, '订阅额度')
  await record('订阅额度', '0')
  assert.equal(agent().quota.source, '付费余额')
  assert.equal(job().source, '付费余额')
  t.autoRoute = true
  await send()
  await record('活动赠送', '7')
  assert.equal(agent().quota.source, '活动赠送')
  await s.action({ op: 'prefs', prefs: { ...s.prefs, priorities: { OpenCode: '付费余额' } } })
  assert.equal(job().source, '付费余额')
  await record('付费余额', '0')
  assert.equal(job().source, '活动赠送')
  await record('活动赠送', '0')
  assert.equal(ranked(s.snapshot().agents).length, 0)
  await assert.rejects(send(), /额度已用尽或到期/)
  assert.equal(t.items.filter((i) => i.kind === 'user').length, 1)
  await record('付费余额', '1')
  await send()
  assert.equal(t.items.filter((i) => i.kind === 'user').length, 2)
})
test('paid routing ranks below free and subscription, excludes expired, depleted and other accounts', async (ctx) => {
  const { s, record } = await fixture(ctx)
  await record('付费余额', '20')
  await record('订阅额度', '10', 'DSH')
  await record('免费积分', '10', 'MiMo Code')
  await record('API Key', '40', 'WorkBuddy')
  const order = () => ranked(s.snapshot().agents, true).map((a) => a.name)
  assert.deepEqual(order(), ['MiMo Code', 'DSH', 'OpenCode', 'WorkBuddy'])
  const balance = s.history.find((q) => q.name === 'OpenCode')
  balance.at -= 86400001
  assert.ok(!order().includes('OpenCode'))
  const q = { ...balance, at: Date.now(), account: 'A' }
  const depleted = { ...q, source: '免费积分', left: '0' }
  for (const older of [
    { ...q, account: 'B' },
    { ...q, date: '2000-01-01' },
    { ...q, left: '0' },
  ])
    assert.equal(preferredQuota([depleted, older], q.name), depleted)
})
test('group relay uses paid balance with no picker, stale source cannot escape API checks', async (ctx) => {
  const { s, t, job, record } = await fixture(ctx, true)
  await record('付费余额', '2')
  const room = s.rooms.list[0]
  const choices = room.members.map((m) => job(s.thread(m.id)))
  const command = { kind: 'task', id: room.id, target: 'all', choices, task: 'sample' }
  await s.action({ op: 'room', command })
  await until(() => room.rounds[0].state !== '执行中')
  assert.equal(room.rounds[0].state, '完成')
  assert.match(t.items.find((i) => i.kind === 'user').detail, /付费余额/)
  await record('API Key', '10')
  await assert.rejects(s.action({ op: 'room', command }), /来源已变化/)
  assert.match(job().source, /API 未启用/)
  assert.equal(room.rounds.length, 1)
})
test('single conversation relay can begin with a paid OpenCode model and no record', async (ctx) => {
  const { s, t } = await fixture(ctx)
  const steps = [paid, paid].map((model) => ({ name: t.name, model, role: 'review' }))
  await s.action({ op: 'relay', id: t.id, text: 'test', steps })
  await until(() => !s.snapshot().threads[0].relay)
  assert.equal(t.items.filter((i) => i.kind === 'answer').length, 2)
  assert.equal(t.items.filter((i) => i.kind === 'user').length, 1)
})
