import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'
import { ranked, autoJob, billing, validQuota, apiEligible } from '../src/types.ts'
import { manualBalances, matchBalance } from '../src/budget.ts'

function make(ctx) {
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/budget-it-')), true)
  ctx.after(() => s.close())
  return s
}
async function until(ok) {
  for (let i = 0; i < 750; i++) {
    if (ok()) return
    await wait(40)
  }
  throw Error('timeout')
}
test('three-tier work actually dispatches in order; single fast task, recorded usage and saved tiers survive restart', async (ctx) => {
  const s = make(ctx)
  const names = ['OpenCode', 'MiniMax Code', 'MiMo Code', 'WorkBuddy']
  for (const name of names) await s.action({ op: 'catalog', name })
  const tiers = {
    sota: [
      { name: names[0], model: 'demo-large' },
      { name: names[3], model: 'demo-large' },
    ],
    module: [{ name: names[1], model: 'demo-small' }],
    quick: [{ name: names[2], model: 'demo-small' }],
  }
  await s.action({ op: 'tiersSave', tiers })
  const dispatch = async (mode) => {
    const id = await s.action({ op: 'tiersDispatch', task: { mode, text: 'design a plan' }, cwd: s.cwd })
    await until(() => !s.inFlight(id))
    return s.thread(id)
  }
  const t = await dispatch('chain')
  assert.equal(t.isolated, true)
  assert.equal(t.items.filter((x) => x.kind === 'user').length, 1)
  const calls = s.snapshot().budget.calls.slice().reverse()
  assert.deepEqual(
    calls.map((c) => c.name),
    names,
  )
  assert.deepEqual(
    calls.map((c) => c.tier),
    ['SOTA', '模块执行', '快速任务', 'SOTA'],
  )
  assert.ok(calls.every((c) => c.context === 12 && c.state === '成功' && !c.tokens && c.end >= c.at))
  assert.ok(!JSON.stringify(calls).includes('design a plan'))
  await s.action({ op: 'catalog', name: names[2] })
  await dispatch('quick')
  assert.equal(s.snapshot().budget.calls.length, 5)
  s.close()
  const b = new Service(process.cwd(), s.dir, true)
  ctx.after(() => b.close())
  assert.deepEqual(b.snapshot().tiers, tiers)
  assert.equal(b.snapshot().budget.calls[0].tier, '快速任务')
  assert.equal((await b.action({ op: 'budgetPage', offset: 1 })).length, 4)
})
test('manual buckets distinguish balances, units and deadlines; policy affects routing across agents', async (ctx) => {
  const s = make(ctx)
  const record = (name, source, left, date, plan = '') =>
    s.action({ op: 'quota', quota: { name, source, left, date, plan, unit: 'points' } })
  await record('OpenCode', '免费积分', '2', '2090-12-01')
  await record('OpenCode', '免费积分', '1', '2090-12-01')
  await record('MiniMax Code', '订阅额度', '72', '2090-10-01')
  await record('WorkBuddy', '付费余额', '9', '2090-11-01')
  await record('OpenCode', '活动赠送', '6', '2090-10-10', 'gift')
  const lead = () => ranked(s.snapshot().agents)[0].name
  assert.equal(lead(), 'OpenCode')
  assert.equal(s.snapshot().budget.balances.length, 4)
  await s.action({ op: 'budgetPolicy', policy: '临期优先' })
  assert.equal(lead(), 'MiniMax Code')
  await s.action({ op: 'budgetPolicy', policy: '付费优先' })
  assert.equal(lead(), 'WorkBuddy')
  await s.action({ op: 'budgetPolicy', policy: '订阅优先' })
  assert.equal(lead(), 'MiniMax Code')
  await assert.rejects(s.action({ op: 'budgetPolicy', policy: 'bad' }))
  await assert.rejects(record('OpenCode', '免费积分', '1', '2027-02-30'))
  const now = Date.now()
  assert.equal(validQuota({ at: now, left: '1', resetAt: '2000-01-01T00:00' }), false)
  const balances = manualBalances([
    {
      name: 'OpenCode',
      source: '免费积分',
      at: now,
      left: '5',
      date: '2032-02-04',
      expiryTime: '10:00',
      resetAt: '2032-02-02T12:00',
    },
  ])
  const b = matchBalance(balances, 'OpenCode', '', '免费积分', '临期优先')
  assert.ok(b.reset < b.expires)
  assert.equal(new Date(b.expires).getHours(), 10)
})
test('per-call records snapshot expiry and report tokens separately from latest context, empty and failed attempts', async (ctx) => {
  const s = make(ctx)
  const name = 'OpenCode'
  await s.action({
    op: 'quota',
    quota: { name, source: '免费积分', unit: '积分', left: '100', date: '2091-12-31' },
  })
  const [id] = s.start([name], s.cwd)
  await until(() => s.thread(id).online)
  const t = s.thread(id)
  const send = async (handler) => {
    s.clients.get(id).prompt = handler
    const agent = s.snapshot().agents.find((a) => a.name === name)
    await s.action({
      op: 'send',
      parallel: false,
      jobs: [{ ...autoJob(t, agent, s.prefs), text: 'private text' }],
    })
    await until(() => !t.busy)
  }
  await send(async () => {
    s.observe(t, {
      sessionUpdate: 'usage_update',
      used: 612,
      size: 8192,
      cost: { amount: 0.001, currency: 'USD' },
    })
    s.add(t, 'answer', 'private response')
    return { stopReason: 'end_turn', usage: { totalTokens: 55 } }
  })
  await send(async () => ({ stopReason: 'end_turn' }))
  await send(async () => {
    throw Error('unexpected failure')
  })
  const [failed, empty, ok] = s.snapshot().budget.calls
  assert.equal(ok.state, '成功')
  assert.equal(ok.tokens, 55)
  assert.equal(ok.context, 612)
  assert.equal(ok.amount, 0.001)
  assert.equal(ok.left, 100)
  assert.equal(new Date(ok.expires).getFullYear(), 2091)
  assert.equal(empty.state, '空回复')
  assert.equal(s.snapshot().agents.find((a) => a.name === name).auth, '调用异常')
  assert.equal(
    ranked(s.snapshot().agents).some((a) => a.name === name),
    false,
  )
  assert.equal(empty.amount, undefined)
  assert.equal(failed.state, '失败')
  assert.equal(JSON.stringify(s.snapshot().budget.calls).includes('private'), false)
})
test('native API models retain existing confirmation and cannot become a free source via a manual label', () => {
  for (const [name, model] of [
    ['Kimi Code', 'moonshot-cn/kimi-k2.6'],
    ['Qwen Code', 'qwen3.6-plus(openai)'],
  ]) {
    const a = { name, quota: { name, at: Date.now(), source: '免费积分', left: '999' } }
    assert.match(billing(a, model, { allowApi: false }), /启用/)
    assert.equal(billing(a, model, { allowApi: true }), 'API Key')
  }
})
test('refresh coalesces reads and never auto-routes against cached readings after a failure', async (ctx) => {
  const s = make(ctx)
  const name = 'Codex CLI'
  let n = 0
  s.book.read = async () => [
    {
      name,
      status: 'test',
      balances:
        ++n === 1
          ? [
              {
                name,
                source: '订阅额度',
                origin: 'native',
                at: Date.now(),
                left: 99,
                unit: '%',
                plan: 'weekly',
              },
            ]
          : [],
    },
  ]
  const refresh = () => s.book.refresh(s.adapters, false)
  await Promise.all([refresh(), refresh()])
  assert.equal(n, 1)
  assert.equal(s.snapshot().agents.find((a) => a.name === name).quota.left, '99')
  await refresh()
  assert.equal(s.snapshot().budget.balances[0].stale, true)
  assert.equal(s.snapshot().agents.find((a) => a.name === name).quota, undefined)
  assert.equal(matchBalance(s.snapshot().budget.balances, name, '', '订阅额度', '免费优先'), undefined)
})
test('a model-restricted API record cannot suppress confirmation for other models', async (ctx) => {
  const s = make(ctx)
  const name = 'Qwen Code'
  const model = 'demo-small'
  await s.action({ op: 'quota', quota: { name, model, source: 'API Key', left: '3' } })
  const a = s.snapshot().agents.find((a) => a.name === name)
  assert.ok(apiEligible(a, model))
  assert.equal(apiEligible(a, 'demo-large'), false)
  assert.equal(billing(a, 'demo-large', { allowApi: true }), '原生默认')
})
test('a tier task can recover using a different configured agent in the same tier only', async (ctx) => {
  const s = make(ctx)
  const [first, second, other] = ['OpenCode', 'WorkBuddy', 'MiniMax Code'].map((name) => ({
    name,
    model: 'demo-small',
  }))
  for (const agent of [first, second, other]) await s.action({ op: 'catalog', name: agent.name })
  await s.action({ op: 'tiersSave', tiers: { sota: [other], module: [], quick: [first, second] } })
  const run = s.run.bind(s)
  s.run = (t, c, ...args) => {
    c.prompt = async () => {
      if (t.name === first.name) throw Error('provider unavailable')
      s.add(t, 'answer', 'OK')
      return { stopReason: 'end_turn' }
    }
    return run(t, c, ...args)
  }
  const id = await s.action({
    op: 'tiersDispatch',
    task: { mode: 'quick', text: 'simple' },
    access: 'full',
    cwd: s.cwd,
  })
  await until(() => !s.inFlight(id))
  assert.equal(s.thread(id).access, 'ask')
  assert.deepEqual(
    s.snapshot().budget.calls.map((c) => [c.name, c.state]),
    [
      [second.name, '成功'],
      [first.name, '失败'],
    ],
  )
})
