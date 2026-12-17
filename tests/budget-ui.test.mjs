import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

mkdirSync('.local', { recursive: true })
const file = join(mkdtempSync(resolve('.local/budget-ui-')), 'panel.mjs')
await build({
  stdin: {
    contents: "export * from './ui/budget.tsx'; export { PreferencesPage } from './ui/preferences.tsx'",
    resolveDir: process.cwd(),
  },
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  outfile: file,
})
const {
  BudgetPanel,
  BudgetAccounts,
  BudgetCalls,
  filterCalls,
  mergeCalls,
  PreferencesPage,
  CatalogRows,
} = await import(pathToFileURL(file).href)
const render = (component, props) => renderToStaticMarkup(createElement(component, props))
const day = 86400000
const at = Date.now()
const sample = { name: 'OpenCode', source: '免费积分', origin: 'manual', at, unit: '积分', plan: '赠送' }
const balances = [
  { ...sample, expires: at + 5 * day, left: 0, total: 300, model: 'vendor/model-A', account: '演示' },
  {
    ...sample,
    name: 'MiniMax Code',
    source: '订阅额度',
    origin: 'native',
    plan: 'Token Plan',
    unit: '%',
    reset: at + day,
    left: 75,
    total: 100,
  },
  {
    ...sample,
    name: 'DSH',
    source: 'API Key',
    plan: '预充',
    unit: 'USD',
    left: 12.5,
    expires: at + 2 * day,
  },
  { ...sample, source: '活动赠送', plan: '活动', unit: '次', total: 1000 },
  {
    ...sample,
    name: 'Codex CLI',
    origin: 'native',
    source: '未知',
    plan: 'Codex 积分',
    unit: 'Credits',
    left: 23,
  },
]
const call = {
  id: 'A',
  name: 'OpenCode',
  model: 'vendor/model-A',
  state: '成功',
  source: '免费积分',
  at,
  end: at + 1234,
  tier: '高级',
  context: 949494,
  tokens: 65,
  amount: 0.0000000111,
  currency: 'USD',
  plan: '赠送',
  left: 0,
  unit: '积分',
  balanceAt: at - 60000,
  expires: at + day,
  reset: at + 2 * day,
}
const calls = [
  call,
  {
    id: 'B',
    name: 'DSH',
    model: 'other',
    state: '失败',
    source: 'API Key',
    at: at - 8 * day,
    tier: '轻量',
    context: 898989,
  },
]
const s = {
  budget: {
    balances,
    reads: [{ name: 'Qwen Code', status: '原生端不提供余额接口', balances: [] }],
    calls,
    policy: '临期优先',
    refreshedAt: at,
    refreshing: false,
  },
  prefs: { allowApi: false, priorities: { OpenCode: '活动赠送' } },
  threads: [{ name: 'OpenCode', online: true, model: '模型甲' }],
  agents: ['OpenCode', 'MiniMax Code', 'DSH', 'Codex CLI', 'Qwen Code'].map((name) => ({
    name,
    ready: true,
  })),
}

test('WorkBuddy 只有读到官网余额才显示已同步，未完成的登录也可清除', () => {
  const view = (flags) =>
    render(BudgetAccounts, {
      s: { ...s, agents: [{ name: 'WorkBuddy', ready: true }], budget: { ...s.budget, ...flags } },
    })
  assert.match(view({}), /连接官网同步额度/)
  const pending = view({ workBuddyPending: true })
  assert.match(pending, /断开并清除授权/)
  assert.match(pending, /进入套餐与积分页后自动同步/)
  assert.doesNotMatch(pending, /已从官网同步额度/)
  const synced = view({
    workBuddyLinked: true,
    balances: [{ ...sample, name: 'WorkBuddy', origin: 'native', left: 0 }],
  })
  assert.match(synced, /已从官网同步额度/)
  assert.doesNotMatch(synced, /进入套餐与积分页后自动同步/)
  const failed = view({
    workBuddyLinked: true,
    balances: [{ ...sample, name: 'WorkBuddy', origin: 'native', left: 15, stale: true }],
  })
  assert.match(failed, /官网读数待刷新/)
  assert.doesNotMatch(failed, /已从官网同步额度/)
  const retry = view({
    workBuddyPending: true,
    balances: [{ ...sample, name: 'WorkBuddy', origin: 'native', left: 15, stale: true }],
  })
  assert.match(retry, /官网读数待刷新/)
  assert.doesNotMatch(retry, /进入套餐与积分页后自动同步/)
})

test('额度入口按本机能力显示，保留手读和单刷，模拟模式不发起真实查询', () => {
  const agents = ['ZCode', '豆包工作', 'Qwen Code'].map((name) => ({
    name,
    ready: name === 'Qwen Code',
    installed: true,
    launcherOnly: name !== 'Qwen Code',
  }))
  const view = (demo = false, status = '百炼标准 API · 需单独登录百炼控制台') =>
    render(BudgetAccounts, {
      s: {
        ...s,
        demo,
        agents,
        budget: { ...s.budget, reads: [{ name: 'Qwen Code', status, balances: [] }] },
      },
    })
  const html = view()
  assert.match(html, /连接百炼查额度/)
  assert.doesNotMatch(html, /打开ZCode/)
  assert.doesNotMatch(html, /打开豆包工作/)
  assert.match(html, /单独刷新 ZCode/)
  assert.match(html, /单独刷新 豆包工作/)
  assert.equal(html.match(/读取当前额度页/g)?.length, 2)
  assert.doesNotMatch(view(true), /读取当前额度页|连接百炼查额度|单独刷新|桌面监测/)
  assert.doesNotMatch(view(false, '未识别百炼标准 API 渠道'), /连接百炼查额度/)
})

test('桌面检查与上次页面快照时间分开，显示当前状态，避免旧提示和服务端读数混淆', () => {
  const checked = new Date(2026, 11, 16, 19, 30, 45).getTime()
  const page = {
    ...sample,
    name: 'ZCode',
    origin: 'native',
    displayOnly: true,
    desktopPage: true,
    at: checked - 60_000,
    left: 37,
  }
  const server = {
    ...page,
    desktopPage: false,
    source: '订阅额度',
    plan: 'BigModel 编程套餐 · 每周',
    at: checked - 120_000,
  }
  const snap = {
    ...s,
    prefs: { ...s.prefs, refresh: 15 },
    agents: ['ZCode', '豆包工作'].map((name) => ({ name, installed: true, launcherOnly: true })),
    budget: {
      ...s.budget,
      balances: [page, server],
      desktop: {
        ZCode: { at: checked, status: '已读取桌面额度' },
        豆包工作: { at: checked, status: '正在使用原应用，稍后再查' },
      },
      reads: [
        { name: '豆包工作', status: '暂不支持自动查询，可在下方读取当前额度页', balances: [] },
        { name: 'ZCode', status: '国内编程套餐 · 未核实与桌面同账号，仅供查看', balances: [server] },
      ],
    },
  }
  const html = render(BudgetAccounts, { s: snap })
  assert.match(html, /桌面监测.*已读取桌面额度/)
  assert.match(html, /上次检查 2026\/12\/16 19:30:45/)
  assert.match(html, /正在使用原应用，稍后再查/)
  assert.match(html, /仅后台读取，不切换窗口/)
  assert.match(html, /仅查看已展开的额度页，不切换页面/)
  assert.match(html, /后台每 3 分钟检查，使用中延后/)
  const disabled = { ...snap, prefs: { ...snap.prefs, desktopQuota: false } }
  assert.match(render(BudgetAccounts, { s: disabled }), /桌面自动检查已关闭/)
  assert.doesNotMatch(render(BudgetAccounts, { s: disabled }), /后台每 3 分钟检查|稍后再查/)
  assert.match(render(PreferencesPage, { s: disabled }), /桌面额度监测/)
  assert.match(html, /桌面快照/)
  assert.match(html, /页面读取时间<\/small><span>2026\/12\/16 19:29:45/)
  assert.match(html, /服务端读取/)
  assert.match(html, /未核实与桌面同账号/)
  assert.match(html, /仅供查看，不参与调度/)
  assert.doesNotMatch(html, /暂不支持自动查询|仅点击时|没有可用的会话接口/)
  const off = render(BudgetAccounts, { s: { ...snap, prefs: { ...snap.prefs, refresh: 0 } } })
  assert.match(off, /桌面自动检查已关闭/)
  assert.match(off, /单独刷新 豆包工作/)
  assert.doesNotMatch(off, /后台每 3 分钟|稍后自动重试|稍后再查/)
})

test('桌面首次检查不显示虚构的时间，在途时防止手读或重复刷新', () => {
  const view = (checking) =>
    render(BudgetAccounts, {
      s: {
        ...s,
        prefs: { ...s.prefs, refresh: 15 },
        agents: [{ name: '豆包工作', installed: true, launcherOnly: true }],
        budget: { ...s.budget, desktop: { 豆包工作: { at: 0, status: '', checking } } },
      },
    })
  assert.match(view(false), /桌面监测.*尚未检查/)
  const busy = view(true)
  assert.match(busy, /桌面监测.*检查中/)
  assert.match(busy, /<button[^>]*disabled=""[^>]*aria-label="单独刷新 豆包工作"/)
  assert.match(busy, /<button[^>]*disabled=""[^>]*>读取当前额度页/)
  assert.doesNotMatch(busy, /上次检查|1970\//)
})

test('监控总览区分已读、待补充和地区受限，未授权入口不可展开账号清单', () => {
  const snap = {
    ...s,
    agents: [
      { name: 'Antigravity CLI', ready: true, regionRestricted: true },
      { name: 'Qwen Code', ready: true },
      { name: 'ZCode', installed: true, launcherOnly: true },
    ],
    budget: {
      ...s.budget,
      balances: [
        {
          ...sample,
          origin: 'native',
          left: 20,
          displayOnly: true,
          name: 'Qwen Code',
          model: 'qwen4-max(openai)',
        },
        { ...sample, name: 'Antigravity CLI', origin: 'native', stale: true, left: 18 },
      ],
      reads: [{ name: 'Qwen Code', status: '百炼标准 API 免费额度 · 仅展示', balances: [] }],
    },
  }
  const panel = render(BudgetPanel, { s: snap })
  assert.match(panel, /已读 1\/3/)
  assert.match(panel, /待处理 2/)
  assert.match(panel, /服务地区受限/)
  assert.match(panel, /Qwen4 Max/)
  const attention = render(BudgetAccounts, { s: snap, group: 'monitor' })
  assert.match(attention, /单独刷新 Antigravity CLI/)
  assert.doesNotMatch(attention, /打开ZCode/)
  assert.doesNotMatch(attention, /单独刷新 Qwen Code/)
  assert.match(render(BudgetAccounts, { s: snap }), /百炼账号全部免费额度/)
  const timeout = {
    ...snap,
    budget: {
      ...snap.budget,
      balances: [
        {
          ...sample,
          name: 'Qwen Code',
          plan: '百炼 · qwen4-max',
          origin: 'native',
          stale: true,
          left: 42,
        },
      ],
      reads: [{ name: 'Qwen Code', status: '查询百炼额度超时 · 下方为上次读数', balances: [] }],
    },
  }
  assert.match(render(BudgetAccounts, { s: timeout }), /百炼账号全部免费额度/)
  assert.doesNotMatch(render(BudgetAccounts, { s }), /百炼账号全部免费额度/)
})

test('百炼账号目录按日期排序，类型可筛选，未知单位不猜测，未设置即停不写成开启', () => {
  const items = [
    { model: 'qwen4-max', kind: 'Text', left: 10, total: 100, expires: '2027-02-01', autoStop: false },
    { model: 'qwen-audio', kind: 'Audio', left: 20, total: 30, expires: '2027-01-01', autoStop: true },
    { model: 'qwen-new', kind: '-', left: 4, total: 5 },
  ]
  const view = (filter) => render(CatalogRows, { data: { items, at }, filter, linked: ['qwen4-max'] })
  const html = view('')
  assert.ok(html.indexOf('qwen-audio') < html.indexOf('qwen4-max'))
  assert.match(html, /已匹配/)
  assert.match(html, /10 \/ 100 tokens/)
  assert.match(html, />关</)
  assert.match(html, />未知</)
  assert.doesNotMatch(view('音频'), /qwen4-max|tokens/)
  assert.match(view('音频'), /qwen-audio/)
})

test('ZCode 体验卡分开显示三个窗口，保留月日，不猜测年度和时分', () => {
  const rows = ['5 小时', '每周', 'ZCode MCP'].map((period, i) => ({
    ...sample,
    name: 'ZCode',
    origin: 'native',
    plan: 'GLM Coding Plan 体验卡 · ' + period,
    unit: '%',
    displayOnly: true,
    total: 100,
    left: [100, 99, 100][i],
    expiresLabel: '12月22日',
  }))
  const snap = {
    ...s,
    agents: [{ name: 'ZCode', launcherOnly: true, installed: true }],
    budget: { ...s.budget, balances: rows },
  }
  const html = render(BudgetPanel, { s: snap })
  assert.match(html, /12月22日 到期/)
  assert.match(html, />MCP</)
  assert.match(html, />每周</)
  assert.match(html, />5 小时</)
  assert.match(render(BudgetAccounts, { s: snap }), /到期 12月22日/)
})

test('豆包工作的合计只计一次，指明到期日仅属于套餐', () => {
  const b = {
    ...sample,
    name: '豆包工作',
    origin: 'native',
    source: '活动赠送',
    displayOnly: true,
    unit: '额度',
  }
  const rows = [
    { ...b, plan: '获赠套餐', left: 7200, total: 7200, expiresLabel: '2027年1月2日' },
    { ...b, plan: '赠送', left: 5388 },
  ]
  const snap = {
    ...s,
    agents: [{ name: '豆包工作', launcherOnly: true, installed: true }],
    budget: { ...s.budget, balances: rows },
  }
  const html = render(BudgetPanel, { s: snap })
  assert.match(html, /可用 12,588 额度/)
  assert.match(html, />套餐</)
  assert.match(html, />赠送</)
  assert.match(html, />套餐 2027年1月2日 到期</)
  assert.doesNotMatch(html, />2027年1月2日 到期</)
  const details = render(BudgetAccounts, { s: snap })
  assert.match(details, /左下角头像 → 可用额度/)
  assert.equal(details.match(/到期 2027年1月2日/g)?.length, 1)
})

test('设置说明额度单独轮询与派单前复查，关闭时提示可手动刷新', () => {
  const options = (refresh) => ({ s: { ...s, prefs: { ...s.prefs, refresh } } })
  assert.match(render(PreferencesPage, options(15)), /每 3 分钟查询.*自动派单前.*1 分钟/)
  assert.match(render(PreferencesPage, options(15)), /ZCode.*保持运行.*使用中延后/)
  assert.doesNotMatch(render(PreferencesPage, options(15)), /豆包工作|桌面派单/)
  assert.doesNotMatch(render(PreferencesPage, options(0)), /后台每 3 分钟|使用中延后/)
  assert.match(render(PreferencesPage, options(0)), /自动查询额度已关闭/)
  assert.match(render(BudgetPanel, options(0)), /自动查询已关/)
})

test('全量查询和单笔成功读数分开显示，失败与超时均保留历史值，重新读取后恢复', (t) => {
  const now = new Date(2026, 10, 20, 12, 23, 45).getTime()
  t.mock.method(Date, 'now', () => now)
  const view = (rows) => ({
    s: {
      ...s,
      agents: [s.agents[0]],
      budget: { ...s.budget, balances: rows, refreshedAt: now },
    },
  })
  const old = { ...sample, origin: 'native', at: now - 300_000, left: 37, total: 100 }
  const failed = { ...old, at: now - 20_000, stale: true, left: 0 }
  const panel = render(BudgetPanel, view([old, failed]))
  assert.match(panel, /上次全量查询 12:23:45/)
  assert.match(panel, /1 家待刷新/)
  assert.match(panel, /data-state="stale"/)
  assert.doesNotMatch(panel, /ring-value|<strong>37 积分|已用完/)
  const details = render(BudgetAccounts, view([old, failed]))
  assert.match(details, /上次成功读取<\/small><span>2026\/11\/20 12:18:45/)
  assert.match(details, /上次成功读取<\/small><span>2026\/11\/20 12:23:25/)
  assert.match(details, /上次读数 \/ 总额/)
  assert.match(details, /37 积分/)
  assert.doesNotMatch(details, /12:23:45/)
  const zero = render(BudgetPanel, view([failed]))
  assert.match(zero, /data-exhausted="true"/)
  assert.match(zero, /待刷新/)
  assert.doesNotMatch(zero, /已用完/)
  for (const b of [
    { ...old, at: now - 299_999 },
    { ...old, origin: 'manual' },
  ]) {
    const current = render(BudgetPanel, view([b]))
    assert.match(current, /ring-value/)
    assert.match(current, /<strong>37 积分/)
    assert.doesNotMatch(current, /家待刷新/)
  }
})

test('WorkBuddy 的多笔奖励在头像旁合并，保留套餐和最先到期的金额，明细逐笔列出', () => {
  const reward = { ...sample, origin: 'native', name: 'WorkBuddy', plan: '平台赠送', total: 100 }
  const rows = [
    ...Array.from({ length: 15 }, (_, i) => ({
      ...reward,
      expires: at + (i + 1) * day,
      left: i === 0 ? 48.43 : 100,
    })),
    { ...reward, source: '订阅额度', plan: '套餐积分', left: 500, total: 500, reset: at + 30 * day },
  ]
  const snap = {
    ...s,
    agents: [{ name: 'WorkBuddy', ready: true }],
    budget: { ...s.budget, balances: rows },
  }
  const html = render(BudgetPanel, { s: snap })
  assert.match(html, /1,?448\.43 积分/)
  assert.match(html, /可用 1,?948\.43 积分 \/ 2,?000 积分/)
  assert.match(html, /48\.43 分 · /)
  assert.match(html, /<strong>500 积分<\/strong>/)
  assert.equal((html.match(/class="agent-amount"/g) || []).length, 2)
  const details = render(BudgetAccounts, { s: snap })
  assert.ok((details.match(/平台赠送/g) || []).length >= 15)
  assert.equal(rows.length, 16)
})

test('OpenCode 仅展示当前原生列表实际包含的免费型号数，不当成有剩余额度', () => {
  const html = render(BudgetPanel, {
    s: {
      ...s,
      agents: [{ name: 'OpenCode', ready: true }],
      tiers: {
        sota: [],
        module: [],
        quick: ['a', 'b'].map((m) => ({ name: 'OpenCode', model: 'opencode/' + m + '-free' })),
      },
      budget: {
        ...s.budget,
        balances: [],
        reads: [
          {
            name: 'OpenCode',
            balances: [],
            status: '测试',
            freeCatalog: { at: Date.now(), models: ['opencode/a-free'] },
          },
        ],
      },
    },
  })
  assert.match(html, /已选 1\/2 款在列 · 余量未知/)
  assert.doesNotMatch(html, /0 积分/)
})
test('OpenCode 免费型号数量不当作剩余次数，StepCode 活动登录过期不显示余额为零', () => {
  const c = { name: 'OpenCode', model: 'opencode/a-free' }
  const html = render(BudgetPanel, {
    s: {
      ...s,
      agents: [
        { name: 'OpenCode', ready: true },
        { name: 'StepCode', ready: true },
      ],
      tiers: {
        sota: [c],
        module: [{ name: 'OpenCode', model: 'openai/other' }],
        quick: [c, { name: 'OpenCode', model: 'opencode/b-free' }],
      },
      budget: {
        ...s.budget,
        balances: [],
        reads: [
          { name: 'StepCode', status: '活动积分授权已过期，请通过 Step CLI 重新登录', balances: [] },
        ],
      },
    },
  })
  assert.match(html, /已选 2 款免费模型 · 剩余次数未知/)
  assert.match(html, /活动积分授权已过期/)
  assert.doesNotMatch(html, /0 积分/)
})

test('compact overview shows each agent once, with individual balances and dates, separate from call history', () => {
  const html = render(BudgetPanel, { s })
  for (const text of [
    '总览',
    '应用额度',
    '调用明细',
    '全局使用策略',
    '临期优先',
    '模型档位',
    '刷新额度',
    '免费与活动',
    '订阅',
    'API 与余额',
    '12.5 USD',
    '75%',
    '23 Credits',
    '其他',
    '余量未知',
    '到期',
    '重置',
  ])
    assert.ok(html.includes(text), text)
  assert.equal((html.match(/class="agent-balance"/g) || []).length, s.agents.length)
  assert.equal((html.match(/class="balance-ring"/g) || []).length, s.agents.length)
  assert.match(html, /stroke-dasharray="75 100"/)
  assert.match(html, /stroke-dasharray="1.2 3.8"/)
  assert.match(html, /class="ring-unknown"/)
  assert.doesNotMatch(
    html,
    /87\.5|NaN|Infinity|<strong>0 次<\/strong>|<progress|最近 2 条调用|余量待补充|剩余 \/ 总额|登记额度/,
  )
  assert.ok(html.indexOf('<b>MiniMax Code</b>') < html.indexOf('<b>DSH</b>'))
  assert.ok(html.indexOf('<b>DSH</b>') < html.indexOf('<b>OpenCode</b>'))
})
test('rings separate multiple wallets, mute spent or expired agents, and revive on fresh quota', () => {
  const ring = (items) =>
    render(BudgetPanel, { s: { ...s, agents: [s.agents[0]], budget: { ...s.budget, balances: items } } })
  const dead = ring([{ ...sample, left: 0, total: 99, reset: at + day }])
  assert.match(dead, /data-exhausted="true"/)
  assert.match(dead, /已用完/)
  assert.match(dead, /重置/)
  assert.doesNotMatch(dead, /ring-value/)
  const expired = ring([{ ...sample, left: 5, total: 80, expires: at - 60000 }])
  assert.match(expired, /已到期/)
  assert.match(expired, /data-exhausted="true"/)
  assert.doesNotMatch(expired, /ring-value/)
  const fresh = ring([
    { ...sample, left: 2, total: 8, expires: at + 3600000 },
    { ...sample, source: '订阅额度', left: 50, total: 100, unit: '%' },
    { ...sample, source: 'API Key', left: 31.5, unit: 'USD' },
  ])
  assert.match(fresh, /data-exhausted="false"/)
  assert.match(fresh, /stroke-dasharray="25 100"/)
  assert.match(fresh, /stroke-dasharray="50 100"/)
  assert.match(fresh, /data-soon="true"/)
  assert.equal((fresh.match(/class="ring-value"/g) || []).length, 3)
  for (const v of ['2 积分', '50%', '31.5 USD', '免费', '订阅', 'API']) assert.ok(fresh.includes(v), v)
  const stale = ring([{ ...sample, left: 2, total: 5, stale: true }])
  assert.match(stale, /待刷新/)
  assert.doesNotMatch(stale, /ring-value/)
  const partial = ring([
    { ...sample, left: 0, total: 99 },
    { ...sample, source: '订阅额度', left: 2, total: 5 },
  ])
  assert.match(partial, /data-exhausted="false"/)
  assert.equal((partial.match(/class="ring-value"/g) || []).length, 1)
  const unknown = ring([])
  assert.match(unknown, /data-exhausted="false"/)
  assert.match(unknown, /余量未知/)
  assert.doesNotMatch(unknown, /已用完|已到期|ring-value/)
})
test('shared and display-only balances are labelled without leaking identifiers; separate reset windows can exhaust an agent', () => {
  const shared = { ...sample, pool: 'sensitive-id', displayOnly: true, left: 22, total: 40 }
  const view = { ...s, agents: [s.agents[0]], budget: { ...s.budget, balances: [shared] } }
  for (const component of [BudgetPanel, BudgetAccounts]) {
    const html = render(component, { s: view })
    assert.match(html, /共享/)
    assert.match(html, /仅供查看/)
    assert.doesNotMatch(html, /sensitive-id/)
  }
  const windows = [
    { ...sample, origin: 'native', source: '订阅额度', unit: '%', left: 0, total: 100, plan: '5 小时' },
    { ...sample, origin: 'native', source: '订阅额度', unit: '%', left: 95, total: 100, plan: '每周' },
  ]
  const html = render(BudgetPanel, { s: { ...view, budget: { ...view.budget, balances: windows } } })
  assert.match(html, /data-exhausted="true"/)
  assert.match(html, /已用完/)
})
test('opening one ring does not include other agents with a matching model or plan name', () => {
  const cross = {
    ...s,
    budget: { ...s.budget, balances: [...balances, { ...sample, plan: 'Codex CLI' }] },
  }
  const html = render(BudgetAccounts, { s: cross, name: 'Codex CLI' })
  assert.match(html, /登记 Codex CLI 额度/)
  assert.doesNotMatch(html, /登记 OpenCode 额度/)
})
test('balance records show origin and scope, read failures, manual updates and app priorities', () => {
  const html = render(BudgetAccounts, { s })
  for (const text of [
    '原生端不提供余额接口',
    '模型甲',
    '限定模型 vendor/model-A',
    '账户 演示',
    '原生读取',
    '手动登记',
    '登记 Qwen Code 额度',
    'OpenCode 优先渠道',
    '更新 OpenCode 赠送',
    '更新 ',
    '重置 ',
    '到期 ',
    '剩余额度未知',
  ])
    assert.ok(html.includes(text), text)
  assert.match(html, /value="API Key" disabled=""/)
  assert.match(html, /value="活动赠送" selected=""/)
  const unknown = render(BudgetAccounts, { s, group: 'unknown' })
  assert.match(unknown, /Qwen Code/)
  assert.doesNotMatch(unknown, /MiniMax Code/)
  assert.doesNotMatch(render(BudgetAccounts, { s, group: '1' }), /Token Plan|<b>赠送<\/b>|Credits/)
})
test('per-call values preserve reported zero and small amounts without using context or inventing costs', () => {
  const html = render(BudgetCalls, { calls })
  for (const text of [
    '筛选时间',
    '筛选应用',
    '筛选模型',
    '筛选档位',
    '筛选渠道',
    '筛选状态',
    '1.234 秒',
    '65 tokens',
    '0.0000000111 USD',
    '费用未知',
    'Token 未返回',
    '余额 0 积分',
    '记录于',
    '到期 ',
    '重置 ',
  ])
    assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /949,?494|898,?989|NaN|Infinity/)
  const zero = render(BudgetCalls, { calls: [{ ...call, tokens: 0, amount: 0 }] })
  assert.match(zero, /0 tokens/)
  assert.match(zero, /0 USD/)
  assert.match(render(BudgetCalls, { calls: [] }), /暂无调用记录/)
})
test('time, app, model, source, tier, search and state filter only loaded calls; overlapping pages retain fresh results', () => {
  assert.deepEqual(filterCalls(calls, { days: '7' }, at), [call])
  assert.deepEqual(
    filterCalls(
      calls,
      { name: 'DSH', model: 'other', source: 'API 额度', tier: '轻量', state: '失败', query: 'dSh' },
      at,
    ),
    [calls[1]],
  )
  assert.equal(filterCalls(calls, { name: 'OpenCode', tier: '轻量' }).length, 0)
  const old = { ...call, state: '进行中' }
  assert.deepEqual(mergeCalls([call], [old, calls[1]]), calls)
  const full = Array.from({ length: 500 }, (_, i) => ({ ...call, id: 'id-' + i }))
  const html = render(BudgetCalls, { calls: full })
  assert.match(html, /载入更早记录/)
  assert.match(html, /已载入 500 条/)
  assert.equal((html.match(/class="budget-call"/g) || []).length, 40)
})
