import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import { inventory, classify } from '../src/modelBands.ts'
import { observedModels } from '../src/observedModels.ts'
import { unavailableFunds, compareFunds, exhausted } from '../src/budget.ts'
import { emptyTiers, tierIssue, planTiers, reviewDecision } from '../src/tiers.ts'
const agent = (name, ...models) => ({
  name,
  ready: true,
  preview: { model: models[0], models: models.map((id) => ({ id, name: id })) },
})
const row = (name, source, left, extra = {}) => ({
  name,
  origin: 'native',
  at: Date.now(),
  unit: 'points',
  plan: 'test',
  source,
  left,
  ...extra,
})
const snap = (agents, balances = []) => ({
  agents,
  threads: [],
  prefs: { allowApi: true },
  budget: { policy: '到期与成本优先', balances },
  tiers: emptyTiers(),
})
test('catalog keeps model origins, honors all three anchors, offline entries never dispatched', () => {
  const s = snap(Object.keys(observedModels).map((name) => ({ name })))
  const rows = inventory(s)
  assert.ok(rows.length >= 100)
  assert.equal(rows.filter((r) => r.alias).length, 4)
  assert.ok(rows.every((r) => ['sota', 'module', 'quick'].includes(r.band)))
  assert.equal(new Set(rows.map((r) => r.model + '::' + r.name)).size, rows.length)
  assert.equal(inventory(s, false).length, 0)
  assert.throws(
    () => planTiers(emptyTiers(), { mode: 'chain', automatic: true, text: 'test' }, s),
    /SOTA/,
  )
  for (const [band, names] of Object.entries({
    sota: ['gpt-6.3-astra', 'gpt-6.3-extra', 'opus'],
    module: ['deepseek-v4-flash', 'opencode/deepseek-v4.1-flash-free', 'deepseek-v4-flash-0731(openai)'],
    quick: ['hy4flash-free', 'xiaomi/mimo-v2.6-flash'],
  }))
    for (const n of names) assert.equal(classify(n).band, band)
})
test('one-click routing must stay in band and prefer expiring gifts, then subscription, then funded and personal API', () => {
  const rows = [
    row('WorkBuddy', '免费积分', 5, { expires: Date.now() + 700000 }),
    row('MiniMax Code', '活动赠送', 1, { expires: Date.now() + 200000 }),
    row('Codex CLI', '订阅额度', 60, { reset: Date.now() + 100000, unit: '%' }),
    row('Kimi Code', 'API Key', 9, { modelPrefix: 'moonshot-cn/' }),
  ]
  const a = agent('WorkBuddy', 'minimax-m4', 'deepseek-v4-flash', 'hy4flash-free')
  const b = agent('MiniMax Code', 'minimax/MiniMax-M4')
  const c = agent('Codex CLI', 'gpt-6.3-astra')
  const d = agent('Kimi Code', 'moonshot-cn/kimi-k3.1-pro')
  const e = agent('Qwen Code', 'qwen4-max(openai)')
  const s = snap([e, d, c, a, b], rows)
  const plan = () => planTiers(emptyTiers(), { mode: 'chain', text: 'x', automatic: true }, s)
  assert.deepEqual(
    plan().map((x) => x.name),
    [b.name, a.name, a.name, a.name],
  )
  assert.equal(plan()[1].model, 'deepseek-v4-flash')
  assert.equal(plan()[2].model, 'hy4flash-free')
  b.unavailableModels = ['minimax/MiniMax-M4']
  assert.equal(plan()[0].name, a.name)
  assert.match(tierIssue(s, { name: b.name, model: b.preview.model }), /套餐/)
  rows[0].left = 0
  // Only SOTA is needed here. WorkBuddy is now wholly depleted.
  const lead = () => planTiers(emptyTiers(), { mode: 'sota', text: 'x', automatic: true }, s)[0].name
  assert.equal(lead(), c.name)
  rows[2].left = 0
  assert.equal(lead(), d.name)
  rows[3].left = 0
  assert.equal(lead(), e.name)
  rows[0].left = 0.5
  assert.equal(lead(), a.name)
  assert.ok(
    compareFunds(
      s.budget.policy,
      { source: '活动赠送', expires: 20 },
      { source: '免费积分', reset: 40 },
    ) < 0,
  )
})
test('a spent global window restricts Opus, an Opus-only limit does not grey Sonnet', () => {
  const name = 'Claude Code',
    source = '订阅额度'
  const all = row(name, source, 0, { unit: '%' }),
    one = row(name, source, 50, { unit: '%', model: 'opus' })
  const rows = [one, all]
  assert.ok(unavailableFunds(rows, name, 'opus', source))
  assert.ok(exhausted(rows))
  all.left = 20
  one.left = 0
  assert.ok(unavailableFunds(rows, name, 'opus', source))
  assert.ok(!unavailableFunds(rows, name, 'sonnet', source))
  assert.ok(!exhausted(rows))
  one.reset = Date.now() - 1
  assert.ok(unavailableFunds(rows, name, 'opus', source))
  one.left = 60
  one.reset = Date.now() + 50000
  assert.ok(!unavailableFunds(rows, name, 'opus', source))
})
test('unverified display-only wallets and different prefixes can never disable other models', () => {
  const k = 'Kimi Code'
  const rows = [
    row(k, 'API Key', 0, { modelPrefix: 'moonshot-cn/' }),
    row(k, '订阅额度', 0, { displayOnly: true }),
  ]
  assert.ok(unavailableFunds(rows, k, 'moonshot-cn/x', 'API Key'))
  assert.ok(!unavailableFunds(rows, k, 'kimi-code/x', '订阅额度'))
})
test('quota errors persist through failed readings, only a matching positive refresh re-enables the model', async (ctx) => {
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/routing-')), true)
  ctx.after(() => s.close())
  const name = 'WorkBuddy',
    source = '免费积分'
  const denied = () => unavailableFunds(s.snapshot().budget.balances, name, 'hy4flash-free', source)
  s.book.block(name, 'hy4flash-free', source)
  assert.ok(denied())
  let rows = []
  s.book.read = async (list) =>
    list.map((a) => ({ name: a.name, status: 'fixture', balances: a.name === name ? rows : [] }))
  for (const v of [[], [row(name, source, 0)], [row(name, source, 1, { model: 'other' })]]) {
    rows = v
    await s.book.refresh(s.adapters, false)
    assert.ok(denied())
  }
  rows = [row(name, source, 1)]
  await s.book.afterCall(s.adapters, name)
  assert.equal(denied(), false)
})
test('contradictory verdicts never mark the task as complete', () => {
  for (const r of [
    '未通过\nRITA_REVIEW PASS',
    'RITA_REVIEW FAIL\nRITA_REVIEW PASS',
    '通过',
    'RITA_REVIEW PASS\n还有问题',
  ])
    assert.equal(reviewDecision(r), 'FAIL')
})
test('a binding through the official site overrides the CLI status, clearing it keeps other accounts', async (ctx) => {
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/routing-')), true)
  ctx.after(() => s.close())
  s.book.read = async () => [
    { name: 'WorkBuddy', status: 'unknown', balances: [] },
    { name: 'MiniMax Code', status: 'ok', balances: [row('MiniMax Code', '免费积分', 100)] },
  ]
  let n = 0
  s.book.workBuddyRead = async () => ({
    name: 'WorkBuddy',
    status: 'linked',
    balances: [row('WorkBuddy', '免费积分', ++n)],
  })
  await s.book.refresh(s.adapters, false)
  assert.equal(s.snapshot().budget.balances.find((r) => r.name === 'WorkBuddy').left, 1)
  await s.book.afterCall(s.adapters, 'WorkBuddy')
  assert.equal(s.snapshot().budget.balances.find((r) => r.name === 'WorkBuddy').left, 2)
  s.book.workBuddyRead = undefined
  s.book.clearWebsite()
  const view = s.snapshot().budget
  assert.equal(view.workBuddyLinked, false)
  assert.equal(
    view.balances.some((b) => b.name === 'WorkBuddy'),
    false,
  )
  assert.equal(view.balances.find((b) => b.name === 'MiniMax Code').left, 100)
})
test('explicit lead and reviewer stay in position even when the reviewer is cheaper', () => {
  const s = snap(
    [
      agent('Claude Code', 'opus'),
      agent('WorkBuddy', 'minimax-m4', 'deepseek-v4-flash', 'hy4flash-free'),
    ],
    [row('WorkBuddy', '免费积分', 2)],
  )
  const plan = emptyTiers()
  plan.sota = [
    { name: 'Claude Code', model: 'opus' },
    { name: 'WorkBuddy', model: 'minimax-m4' },
  ]
  const steps = planTiers(plan, { mode: 'chain', text: 'test', automatic: true }, s)
  assert.equal(steps[0].name, 'Claude Code')
  assert.equal(steps.at(-1).name, 'WorkBuddy')
})
