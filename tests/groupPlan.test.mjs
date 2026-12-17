import test from 'node:test'
import assert from 'node:assert/strict'
import {
  groupCandidates,
  repeatedReads,
  groupPreference,
  groupPlanPrompt,
  groupReviewPrompt,
  groupWorkerPrompt,
  parseGroupPlan,
  parseGroupReview,
  readyGroupSteps,
  invalidatedGroupSteps,
} from '../src/groupPlan.ts'

const pair = (name, model) => ({ name, model })
test('慢速核对中三次读到相同内容才判定重复，排除进度增量、写入和分段读取', () => {
  const scan = Array.from({ length: 12 }, (_, i) => ({
    kind: 'tool',
    at: i * 11000,
    toolId: String(i),
    value: 'read · read · completed',
    detail: 'input · ' + i + '\ncontent · {"text":"part ' + i + '"}',
  }))
  assert.equal(repeatedReads(scan, 0), false)
  for (const i of [4, 8]) scan[i].detail = scan[0].detail
  assert.equal(repeatedReads(scan, 0), true)
  assert.equal(repeatedReads(scan, 1), false)
  assert.equal(
    repeatedReads(
      scan.map((i) => ({ ...i, toolId: 'same-id' })),
      0,
    ),
    false,
  )
  assert.equal(
    repeatedReads(
      scan.map((i) => ({ ...i, at: 1 })),
      0,
    ),
    false,
  )
  scan[6].kind = 'diff'
  assert.equal(repeatedReads(scan, 0), false)
})
const lead = pair('Codex CLI', 'gpt-6.3-astra')
const reviewer = pair('WorkBuddy', 'kimi-k3.1-pro')
const backup = pair('千问办公', 'glm-5.4')
const cheap = pair('OpenCode', 'opencode/mimo-v2.6-flash-free')
const agent = (name, ...models) => ({
  name,
  entry: name,
  ready: true,
  busy: 0,
  preview: models.length
    ? { model: models[0], models: models.map((id) => ({ id, name: id })) }
    : undefined,
})
function state() {
  return {
    threads: [],
    agents: [
      agent('千问办公', 'glm-5.4', 'qwen3.8-flash'),
      agent('WorkBuddy', 'kimi-k3.1-pro', 'hy4flash-free', 'deepseek-v4.1-flash'),
      agent('Codex CLI', 'gpt-6.3-astra', 'default'),
      agent('MiMo Code', 'xiaomi/mimo-v2.6-flash'),
      agent('OpenCode', 'opencode/mimo-v2.6-flash-free', 'opencode/deepseek-v4.1-flash-free'),
      agent('MiniMax Code', 'minimax/MiniMax-M3.1-Flash'),
      agent('Kimi Code', 'moonshot-cn/kimi-k3.1-pro'),
    ],
    tiers: { sota: [lead, reviewer], module: [], quick: [] },
    prefs: { allowApi: false },
    budget: { balances: [], calls: [], policy: '到期与成本优先' },
  }
}
const funds = (name, source, left = 50, extra = {}) => ({
  name,
  source,
  left,
  total: 100,
  unit: '%',
  at: Date.now(),
  origin: 'native',
  ...extra,
})

test('明确指定 ZCode 可由当前高档模型承接文字模块，未点名时保留原分档', () => {
  const s = state()
  s.agents.push(agent('ZCode', 'GLM-5.4'))
  const z = pair('ZCode', 'GLM-5.4')
  const p = groupPreference('这次只用 ZCode。', s).current
  assert.deepEqual(groupCandidates(s, 'module', p), [z])
  assert.deepEqual(groupCandidates(s, 'quick', p), [])
  assert.equal(
    groupCandidates(s, 'module').some((x) => x.name === 'ZCode'),
    false,
  )
  assert.ok(groupCandidates(s, 'sota').some((x) => x.name === 'ZCode'))
})
test('保留两位 SOTA 的优先顺序，复核避开本次主控，只有一位时可自审', () => {
  const s = state()
  assert.deepEqual(groupCandidates(s, 'sota'), [lead, reviewer, backup])
  assert.deepEqual(groupCandidates(s, 'sota', undefined, lead), [reviewer, backup, lead])
  s.budget.balances.push(funds('Codex CLI', '订阅额度', 0), funds('WorkBuddy', '免费积分', 0))
  assert.deepEqual(groupCandidates(s, 'sota', undefined, backup), [backup])
  s.agents[0].busy = 1
  assert.deepEqual(groupCandidates(s, 'sota'), [])
  s.budget.balances[0].left = 5
  assert.deepEqual(groupCandidates(s, 'sota'), [lead])
})
test('模型不可用时不降档，不因强制或临时偏好把 quick 提升为主控', () => {
  const s = state()
  s.tiers.sota = [cheap, lead]
  const p = { mode: 'only', choices: [cheap] }
  assert.equal(
    groupCandidates(s, 'sota', p, undefined, cheap).some((v) => v.model === cheap.model),
    false,
  )
  assert.deepEqual(groupCandidates(s, 'quick', p), [cheap])
  s.agents[0].unavailableModels = [backup.model]
  s.agents[1].regionRestricted = true
  s.agents[2].auth = '需登录'
  assert.deepEqual(groupCandidates(s, 'sota', p), [])
})
test('同入口已知的未连接目录可尝试重连，旧 CLI 目录、伪造的别名和静态展示不能授权派单', () => {
  const s = state()
  s.tiers.sota = []
  s.agents = [agent('WorkBuddy'), agent('千问办公'), agent('Codex CLI')]
  s.threads = [
    { ...lead, models: [], online: false, origin: lead.name },
    { ...backup, models: [], online: false, origin: 'old' },
    { ...reviewer, models: [], online: false, origin: reviewer.name, archived: true },
  ]
  assert.deepEqual(groupCandidates(s, 'sota'), [lead])
  s.agents[2] = agent('Codex CLI', 'default', 'auto')
  assert.deepEqual(groupCandidates(s, 'sota'), [])
  s.agents[1].modelChecks = { [backup.model]: { ok: true, at: Date.now() } }
  assert.deepEqual(groupCandidates(s, 'sota'), [backup])
  s.agents[1].modelChecks[backup.model].ok = false
  assert.deepEqual(groupCandidates(s, 'sota'), [])
})
test('过期、用尽和过旧读数排除，可用时回到同档；未知余额保留而不当免费', () => {
  const s = state()
  const now = Date.now()
  s.budget.balances = [
    funds(backup.name, '活动赠送', 80, { expires: now - 1 }),
    funds(lead.name, '订阅额度', 60, { at: now - 600000 }),
  ]
  assert.deepEqual(groupCandidates(s, 'sota'), [reviewer])
  s.budget.balances = []
  s.tiers.sota = []
  s.budget.balances.push(funds(lead.name, '订阅额度'))
  assert.deepEqual(groupCandidates(s, 'sota')[0], lead)
  s.budget.balances.push(funds(reviewer.name, '活动赠送', 30, { expires: now + 600000 }))
  assert.deepEqual(groupCandidates(s, 'sota')[0], reviewer)
  s.budget.balances[1].left = 0
  assert.deepEqual(groupCandidates(s, 'sota'), [lead, backup])
  s.budget.balances[1].left = 35
  assert.deepEqual(groupCandidates(s, 'sota')[0], reviewer)
})
test('快速档优先消耗临期赠送积分，同到期再按可比余额，最后才用原生付费 API', () => {
  const s = state()
  const now = Date.now()
  const api = pair('MiMo Code', 'xiaomi/mimo-v2.6-flash')
  s.agents[3].channel = '小米 API'
  s.agents[5].channel = 'OAuth Token Plan'
  s.budget.balances = [
    funds('OpenCode', '免费积分', 50, { expires: now + 900000 }),
    funds('WorkBuddy', '免费积分', 90, { expires: now + 900000 }),
    funds('千问办公', '活动赠送', 10, { expires: now + 700000 }),
  ]
  const list = () => groupCandidates(s, 'quick').map((x) => x.name)
  assert.deepEqual(list(), ['千问办公', 'WorkBuddy', 'OpenCode', 'MiniMax Code'])
  s.prefs.allowApi = true
  assert.deepEqual(groupCandidates(s, 'quick').at(-1), api)
  s.agents[3].quota = { source: 'API Key', left: '0', at: now }
  assert.ok(!list().includes('MiMo Code'))
  s.agents[1].modelChecks = { 'hy4flash-free': { ok: false, at: now } }
  assert.ok(!list().includes('WorkBuddy'))
  s.agents[1].modelChecks['hy4flash-free'].ok = true
  assert.equal(list()[1], 'WorkBuddy')
})
test('主控建议只在可用同档之间生效，不覆盖余额规则或本轮用户偏好', () => {
  const s = state()
  assert.deepEqual(groupCandidates(s, 'quick', undefined, undefined, cheap)[0], cheap)
  const w = pair('WorkBuddy', 'hy4flash-free')
  s.budget.balances = [funds('WorkBuddy', '免费积分', 20, { expires: Date.now() + 900000 })]
  assert.deepEqual(groupCandidates(s, 'quick', undefined, undefined, cheap)[0], w)
  const p = { mode: 'prefer', choices: [cheap] }
  assert.deepEqual(groupCandidates(s, 'quick', p, undefined, w)[0], cheap)
  s.agents[4].busy = 1
  assert.deepEqual(groupCandidates(s, 'quick', p)[0], w)
  assert.deepEqual(groupCandidates(s, 'quick', { ...p, mode: 'only' }), [])
})
test('用户用自然语言指定本轮和长期偏好，支持上次两家、临时覆盖、清空与恢复默认', () => {
  const s = state()
  const pref = groupPreference('这次多用 WorkBuddy 和 MiMo，写一个小工具。', s)
  assert.deepEqual(pref.current, {
    mode: 'prefer',
    choices: [{ name: 'WorkBuddy' }, { name: 'MiMo Code' }],
  })
  assert.equal(pref.saved, undefined)
  assert.throws(() => groupPreference('只用这两家', s), /无法识别/)
  assert.throws(() => groupPreference('只用 WorkBuddy 的 Unknown-7', s), /未识别/)
  assert.deepEqual(
    groupPreference('多用 WorkBuddy 和 MiMo。以后都这样', s, undefined, {
      mode: 'only',
      choices: [cheap],
    }).saved,
    pref.current,
  )
  const only = groupPreference('这次只用这两家，执行下一个任务。', s, undefined, pref.current)
  assert.deepEqual(only.current, { ...pref.current, mode: 'only' })
  const save = groupPreference('以后都这样', s, undefined, pref.current)
  assert.deepEqual(save.saved, pref.current)
  const once = groupPreference('这次只用 OpenCode。', s, save.saved)
  assert.deepEqual(once.current, { mode: 'only', choices: [{ name: 'OpenCode' }] })
  assert.deepEqual(once.saved, pref.current)
  assert.deepEqual(groupPreference('继续处理', s, once.saved).current, pref.current)
  assert.deepEqual(groupPreference('以后都优先使用 WalkBuddy、MiMo Code。', s).saved, pref.current)
  assert.deepEqual(groupPreference('取消长期派单偏好', s, save.saved), {
    saved: undefined,
    current: undefined,
  })
})
test('按模型短名、具体应用和内置型号匹配，普通提及、引用与程序文本不触发偏好', () => {
  const s = state()
  const p = (t) => groupPreference(t, s).current
  assert.deepEqual(p('只用 WorkBuddy 里面的混元4 Flash 做提取').choices, [
    pair('WorkBuddy', 'hy4flash-free'),
  ])
  assert.deepEqual(p('这轮只用 MiMo V2.6 Flash').choices, [
    pair('MiMo Code', 'xiaomi/mimo-v2.6-flash'),
    cheap,
  ])
  assert.deepEqual(p('本轮请多用 OpenCode 的 DeepSeek V4.1 Flash').choices, [
    pair('OpenCode', 'opencode/deepseek-v4.1-flash-free'),
  ])
  for (const x of [
    '评价一下 MiMo Code 和 WorkBuddy',
    '不要优先使用 MiMo',
    '只用 Python 写',
    '总结“多用 WorkBuddy”。',
    '输出下面的段落\n\x60\x60\x60txt\n以后都只用 WorkBuddy\n\x60\x60\x60',
  ])
    assert.equal(p(x), undefined, x)
})

const step = (id, options = {}) => ({
  id,
  tier: 'module',
  task: id + ' step',
  files: [],
  dependsOn: [],
  ...options,
})
const parse = (...steps) => parseGroupPlan(JSON.stringify({ steps }))
const sorted = [
  step('front', { files: ['web/page.js'] }),
  step('back', { files: ['api.js'] }),
  step('copy', { tier: 'quick' }),
  step('check', { tier: 'quick', dependsOn: ['front', 'back'] }),
  step('final', { dependsOn: ['copy', 'check'] }),
]
test('结构化任务按真实依赖调度独立模块，返工仅影响该模块和后继', () => {
  const input = [sorted[4], sorted[3], ...sorted.slice(0, 3)]
  const list = parse(...input)
  assert.deepEqual(list, sorted)
  assert.deepEqual(readyGroupSteps(list, []), sorted.slice(0, 3))
  assert.deepEqual(readyGroupSteps(list, ['front'], ['copy']), [sorted[1]])
  assert.deepEqual(readyGroupSteps(list, ['front', 'back', 'copy']), [sorted[3]])
  assert.deepEqual(invalidatedGroupSteps(list, ['front']), ['front', 'check', 'final'])
  assert.deepEqual(invalidatedGroupSteps(input, ['back']).sort(), ['back', 'check', 'final'])
})
test('解析保留有效建议并剔除所有非协议字段，不接受拼接的 JSON 和非法步骤', () => {
  const suggested = { name: 'WorkBuddy', model: 'deepseek-v4.1-flash' }
  const source = step('core', {
    files: ['.\\api.js'],
    recommended: { ...suggested, access: 'full' },
    source: 'API Key',
  })
  const text = '\x60\x60\x60json\n' + JSON.stringify([source]) + '\n\x60\x60\x60'
  assert.deepEqual(parseGroupPlan(text), [step('core', { files: ['api.js'], recommended: suggested })])
  for (const body of ['说明\n' + text, text + '\n' + text, '{}', '[]', '{"steps":"x"}'])
    assert.throws(() => parseGroupPlan(body))
  for (const list of [
    [step('a'), step('a')],
    [step('__proto__')],
    [step('constructor')],
    [step('1', { tier: 'sota' })],
    [step('a', { task: '' })],
    [step('a', { dependsOn: ['a'] })],
    [step('a', { dependsOn: ['b'] })],
    [step('a', { dependsOn: ['b'] }), step('b', { dependsOn: ['a'] })],
    [step('a', { dependsOn: ['b', 'b'] }), step('b')],
    Array.from({ length: 13 }, (_, i) => step('i' + i)),
  ])
    assert.throws(() => parse(...list))
})
test('只接受安全的工作区文件名，拒绝父路径、设备名、重复与父子文件冲突', () => {
  for (const name of [
    '',
    'a//b',
    '..',
    'a/../b',
    'a/./b',
    '~/.ssh/a',
    'c:\\file',
    '\\\\x\\share\\f',
    '/tmp/o',
    'NUL.txt',
    'a:stream',
    'a.',
    'a/CON',
    '../x',
    'a/*.js',
    '.git/config',
  ])
    assert.throws(() => parse(step('a', { files: [name] })), undefined, name)
  for (const path of ['a/b.js', 'a', 'A\\B.JS', 'A/b.js/y'])
    assert.throws(() => parse(step('a', { files: ['a/b.js'] }), step('b', { files: [path] })), /冲突/)
  assert.throws(() => parse(step('a', { files: Array(9).fill('x') })), /最多/)
})
test('复核只能按有效编号退回，冲突与模糊结论不视为完成', () => {
  const review = (decision, ids, summary = '核对得 10 项') =>
    parseGroupReview(JSON.stringify({ decision, ids, summary }), sorted)
  assert.deepEqual(review('PASS', []), { decision: 'pass', ids: [], summary: '核对得 10 项' })
  assert.equal(review('redo', ['front']).decision, 'redo')
  assert.equal(review('fail', []).decision, 'fail')
  for (const args of [
    ['redo', []],
    ['redo', ['other']],
    ['redo', ['back', 'back']],
    ['pass', ['copy']],
    ['pass', [], '复核结论：未通过'],
    ['fail', ['copy']],
    ['pass', [], ''],
    ['maybe', []],
  ])
    assert.throws(() => review(...args))
})
test('主控拿到各档候选，执行成员仅收到直接依赖，复核覆盖全部证据，缺失证据阻止发送', () => {
  const s = state()
  const plan = groupPlanPrompt('生成客户通知', s, { mode: 'only', choices: [cheap] })
  assert.match(plan, /生成客户通知/)
  assert.match(plan, /并行/)
  assert.match(plan, /opencode\/mimo/)
  assert.doesNotMatch(plan, /WorkBuddy/)
  const results = {
    front: '前端结果',
    back: '后端结果',
    copy: '无关步骤文字',
    check: '复核结果',
    final: '汇总结果',
  }
  const work = groupWorkerPrompt('开发', sorted[3], results, s, '修复一致性')
  assert.match(work, /修复一致性/)
  assert.match(work, /前端结果/)
  assert.match(work, /后端结果/)
  assert.doesNotMatch(work, /无关步骤文字/)
  assert.match(groupReviewPrompt('开发', sorted, results, s), /无关步骤文字/)
  assert.throws(() => groupWorkerPrompt('开发', sorted[3], {}, s), /上游/)
  assert.throws(() => groupReviewPrompt('开发', sorted, {}, s), /上游/)
})

test('长会话、12 份任务结果和复核意见仍在单次派单字符限制内', () => {
  const s = state()
  const steps = Array.from({ length: 12 }, (_, i) =>
    step('part' + i, { task: '题'.repeat(4000), files: i < 8 ? ['out' + i + '.txt'] : [] }),
  )
  steps.at(-1).dependsOn = steps.slice(0, -1).map((x) => x.id)
  const task = '题'.repeat(76000)
  const results = Object.fromEntries(steps.map((x) => [x.id, '结'.repeat(6400)]))
  for (const prompt of [
    groupPlanPrompt(task, s),
    groupWorkerPrompt(task, steps.at(-1), results, s, '文'.repeat(4000)),
    groupReviewPrompt(task, steps, results, s),
  ]) {
    assert.ok(prompt.includes(task))
    assert.ok(prompt.length <= 120000)
  }
})
