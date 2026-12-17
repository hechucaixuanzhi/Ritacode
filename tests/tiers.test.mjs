import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { emptyTiers, hintLimit, planTiers, tierCatalog, tierIssue, validateTiers } from '../src/tiers.ts'

const choice = (name, model) => ({ name, model })
const lead = choice('OpenCode', 'lead')
const review = choice('MiMo Code', 'review')
const moduleA = choice('OpenCode', 'implement')
const moduleB = choice('MiMo Code', 'alternative')
const quick = choice('Qwen Code', 'fast')
const chain = { mode: 'chain', text: '小范围修复并验收' }

function fixture() {
  const agent = (name, ...models) => ({
    name,
    ready: true,
    entry: name,
    busy: 0,
    preview: models.length
      ? { model: models[0], models: models.map((id) => ({ id, name: id })) }
      : undefined,
  })
  return {
    prefs: { allowApi: false },
    tiers: emptyTiers(),
    agents: [
      agent('OpenCode', 'lead', 'implement'),
      agent('MiMo Code', 'review', 'alternative'),
      agent('Qwen Code'),
      agent('Kimi Code', 'moonshot-cn/kimi-k2.6'),
    ],
    threads: [
      { name: 'Qwen Code', online: true, origin: 'Qwen Code', model: 'fast', models: [{ id: 'fast' }] },
    ],
  }
}
const plan = () => ({ sota: [lead, review], module: [moduleA, moduleB], quick: [quick] })

test('地区限制独立于额度耗尽，三档派单跳过受限入口，成功复查后恢复', () => {
  const s = fixture()
  s.agents[0].regionRestricted = true
  assert.match(tierIssue(s, lead), /地区/)
  assert.equal(planTiers(plan(), { ...chain, mode: 'module' }, s)[0].model, moduleB.model)
  s.agents[0].regionRestricted = false
  assert.equal(tierIssue(s, lead), '')
})

test('空配置不预选模型，可从预览和在线会话选择，不信任输入的角色或应用', () => {
  const s = fixture()
  assert.deepEqual(validateTiers(emptyTiers(), s), { sota: [], module: [], quick: [] })
  const tiers = plan()
  tiers.sota[0] = { ...lead, role: 'override', tier: 'other' }
  assert.deepEqual(validateTiers(tiers, s), plan())
  assert.throws(() => validateTiers({ ...plan(), quick: [choice('OpenCode', 'fast')] }, s), /未发现/)
  assert.throws(() => validateTiers({ ...plan(), quick: [choice('injected', 'lead')] }, s), /未发现/)
  assert.throws(() => validateTiers({ ...plan(), quick: [choice('OpenCode', ' ')] }, s), /具体模型/)
  assert.throws(() => validateTiers({ ...plan(), quick: [null] }, s), /具体模型/)
  assert.throws(() => validateTiers({ ...plan(), quick: {} }, s), /核对/)
  assert.throws(() => validateTiers({ ...plan(), sota: [lead, review, moduleA] }, s), /主控/)
  assert.throws(() => validateTiers({ ...plan(), quick: [moduleA] }, s), /重复/)
  assert.throws(() => validateTiers({ ...plan(), quick: [quick, quick] }, s), /重复/)
  s.threads[0].origin = 'old-cli'
  assert.equal(tierCatalog(s).has('Qwen Code'), false)
  assert.throws(() => validateTiers(plan(), s), /未发现/)
})

test('已保存的离线模型可留在原档、调整顺序或删除，不能重新分配或跨档兜底', () => {
  const s = fixture()
  s.tiers = plan()
  s.threads[0].online = false
  s.agents[0].preview = undefined
  const next = { ...plan(), module: [moduleB, moduleA] }
  assert.deepEqual(validateTiers(next, s), next)
  assert.deepEqual(validateTiers(emptyTiers(), s), emptyTiers())
  assert.throws(() => validateTiers({ ...emptyTiers(), module: [quick] }, s), /未发现/)
  assert.throws(() => planTiers(s.tiers, chain, s), /快速任务.*离线/)
  assert.equal(planTiers(s.tiers, { ...chain, mode: 'module' }, s)[0].model, moduleB.model)
  assert.equal(planTiers(s.tiers, { ...chain, mode: 'sota' }, s)[0].model, review.model)
})

test('串联由主控、模块、快速任务、复核按序执行，支持同应用不同模型，提示仅交给指定档', () => {
  const s = fixture()
  const task = { ...chain, moduleHint: '模块补充-M', quickHint: '边界-Q' }
  const steps = planTiers(plan(), task, s)
  assert.deepEqual(
    steps.map(({ name, model }) => ({ name, model })),
    [lead, moduleA, quick, review],
  )
  assert.deepEqual(
    steps.map((x) => x.tier),
    ['SOTA', '模块执行', '快速任务', 'SOTA'],
  )
  assert.match(steps[0].role, /拆解/)
  assert.match(steps[1].role, /自由设计.*\n.*模块补充-M/)
  assert.match(steps[2].role, /禁止擅自扩展.*\n.*边界-Q/)
  assert.match(steps[3].role, /独立复核/)
  assert.equal(steps.filter((x) => x.role.includes('模块补充-M')).length, 1)
  assert.equal(steps.filter((x) => x.role.includes('边界-Q')).length, 1)
  const swapped = planTiers({ ...plan(), module: [moduleB, moduleA], sota: [lead] }, chain, s)
  assert.equal(swapped[1].model, moduleB.model)
  assert.equal(swapped[3].model, lead.model)
  assert.match(swapped[3].role, /主控验收/)
  s.agents[1].busy = 1
  assert.equal(planTiers(plan(), chain, s)[3].model, lead.model)
  s.agents[0].auth = '需登录'
  assert.throws(() => planTiers(plan(), chain, s), /需登录/)
})

test('单发只选本档首个可用模型，拒绝未知模式、超长要求和空任务', () => {
  const s = fixture()
  for (const [mode, expected] of [
    ['sota', lead],
    ['module', moduleA],
    ['quick', quick],
  ]) {
    const tiers = { ...emptyTiers(), [mode]: [expected] }
    const steps = planTiers(
      tiers,
      { ...chain, mode, moduleHint: 'a'.repeat(hintLimit), quickHint: 'b'.repeat(hintLimit) },
      s,
    )
    assert.equal(steps.length, 1)
    assert.equal(steps[0].model, expected.model)
    assert.ok(steps[0].role.length <= 300)
  }
  assert.throws(() => planTiers(emptyTiers(), chain, s), /SOTA/)
  assert.throws(() => planTiers(plan(), { ...chain, mode: 'random' }, s), /分发方式/)
  assert.throws(() => planTiers(plan(), { ...chain, text: '  ' }, s), /任务/)
  assert.throws(() => planTiers(plan(), { ...chain, text: 'x'.repeat(60001) }, s), /任务/)
  assert.throws(
    () => planTiers(plan(), { ...chain, quickHint: 'x'.repeat(hintLimit + 1) }, s),
    /补充要求/,
  )
})

test('按应用计费策略跳过 API 未启用和失效项，不把已启用的 API 误判为不可选', () => {
  const s = fixture()
  const api = choice('Kimi Code', 'moonshot-cn/kimi-k2.6')
  const tiers = { ...emptyTiers(), sota: [api] }
  const task = { ...chain, mode: 'sota' }
  assert.throws(() => planTiers(tiers, task, s), /API/)
  assert.equal(planTiers({ ...tiers, sota: [api, lead] }, task, s)[0].model, lead.model)
  s.prefs.allowApi = true
  assert.equal(planTiers({ ...tiers, sota: [api, lead] }, task, s)[0].model, api.model)
  s.agents[3].quota = { source: 'API Key', left: '0', at: Date.now() }
  assert.throws(() => planTiers(tiers, task, s), /失效/)
})

// Exercise the panel with static markup only. No Electron process or provider.
test('面板显示实际分发步骤，空配置不默认分发', async () => {
  const { outputFiles } = await build({
    entryPoints: ['ui/tiers.tsx'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    packages: 'external',
    loader: { '.css': 'empty' },
  })
  const mod = { exports: {} }
  new Function('module', 'require', outputFiles[0].text)(mod, createRequire(import.meta.url))
  const s = fixture()
  const render = () =>
    renderToStaticMarkup(
      createElement(mod.exports.TierPanel, { s, initialText: chain.text, cwd: 'demo' }),
    )
  const empty = render()
  assert.match(empty, /请先为「SOTA」/)
  assert.match(empty, /class="primary" disabled=""/)
  s.tiers = plan()
  const full = render()
  for (const label of [
    '全部清空',
    '架构统筹',
    '模块执行',
    '快速任务',
    '独立复核',
    '保存配置',
    '开始串联',
    '模块补充要求',
    '快速任务补充要求',
    '上移 OpenCode',
    '移除 MiMo Code',
  ])
    assert.ok(full.includes(label), label)
  assert.doesNotMatch(full, /class="primary" disabled=""/)
  s.agents[0].preview = undefined
  assert.match(render(), /aria-label="加载模型 OpenCode"/)
})
