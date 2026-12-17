import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { defaultRequirements } from '../src/tiers.ts'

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
const render = (s) =>
  renderToStaticMarkup(
    createElement(mod.exports.TierPanel, { s, cwd: 'demo', initialText: '准备一个独立页面并核对结果' }),
  )
const fixture = () => {
  const app = (name, map) => ({
    name,
    ready: true,
    entry: name,
    preview: {
      model: Object.keys(map)[0],
      models: Object.entries(map).map(([id, name]) => ({ id, name })),
    },
  })
  return {
    demo: true,
    prefs: { allowApi: false },
    threads: [],
    agents: [
      app('Codex CLI', { 'gpt-6.3-astra': 'GPT 6.3 Astra', default: '默认别名' }),
      app('Claude Code', { opus: 'Opus', auto: '自动别名' }),
      app('DSH', { 'deepseek-v4-flash': 'DeepSeek V4 Flash' }),
      app('MiMo Code', { 'mimo-v2.6-flash': 'MiMo V2.6 Flash' }),
      app('WorkBuddy', { 'hy4flash-free': 'Hy4 Flash', hy4flash: 'Hy4 Flash' }),
    ],
    budget: { balances: [], policy: '到期与成本优先' },
  }
}
test('全量清单按来源计数，自动入口不算型号，三档全空仍可预演和串联', () => {
  const html = render(fixture())
  for (const text of [
    '全部 <span>6</span>',
    'SOTA <span>2</span>',
    '模块 <span>1</span>',
    '快速 <span>3</span>',
    '搜索模型或应用',
    '2 个自动入口',
    'GPT 6.3 Astra · Codex CLI',
    'Opus · Claude Code',
    'DeepSeek V4 Flash · DSH',
    'MiMo V2.6 Flash · MiMo Code',
    'Hy4 Flash（免费） · WorkBuddy',
    'Hy4 Flash · WorkBuddy',
    '手动指定',
    '自动编排',
    '到期与成本优先',
    '主控拆解',
    '独立复核',
    '复审明确通过',
    '退回修正一次',
  ])
    assert.ok(html.includes(text), text)
  assert.equal((html.match(/class="tier-model"/g) || []).length, 6)
  assert.equal((html.match(/class="tier-step"/g) || []).length, 4)
  assert.doesNotMatch(html, /自动别名|默认别名|class="primary" disabled|保存配置/)
})
test('不可用模型置灰，单 SOTA 自审，恢复额度后重新支持交叉复核', () => {
  const s = fixture()
  const remaining = {
    name: 'Claude Code',
    model: 'opus',
    origin: 'native',
    source: '订阅额度',
    unit: '%',
    total: 100,
    at: Date.now(),
    left: 0,
  }
  s.budget.balances.push(remaining)
  const spent = render(s)
  assert.match(spent, /data-spent="true"/)
  assert.match(spent, /无额度/)
  assert.match(spent, /disabled="" aria-label="指定 Opus · Claude Code"/)
  assert.match(spent, /主控验收/)
  remaining.left = 20
  const fresh = render(s)
  assert.doesNotMatch(fresh, /data-spent="true"|主控验收/)
  assert.match(fresh, /独立复核/)
  remaining.expires = Date.now() - 2000
  assert.match(render(s), /data-spent="true"/)
})
test('手动指定一档只限制该档，其他档自动补齐，旧自动别名不作为型号分发', () => {
  const s = fixture()
  s.tiers = { sota: [{ name: 'Claude Code', model: 'opus' }], module: [], quick: [] }
  const partial = render(s)
  assert.match(partial, /取消指定 Opus · Claude Code/)
  assert.match(partial, /主控验收/)
  assert.equal((partial.match(/class="tier-step"/g) || []).length, 4)
  assert.doesNotMatch(partial, /class="primary" disabled/)
  s.tiers.sota = [{ name: 'Claude Code', model: 'auto' }]
  const invalid = render(s)
  assert.match(invalid, /手动指定包含自动入口/)
  assert.match(invalid, /class="primary" disabled/)
})
test('历史型号可浏览但不进入自动分发', () => {
  const s = fixture()
  s.demo = false
  s.agents = [{ name: 'Codex CLI', ready: true, entry: 'Codex CLI' }]
  const html = render(s)
  assert.match(html, /GPT-6.3-Astra · Codex CLI/)
  assert.match(html, /待连接/)
  assert.match(html, /aria-label="加载模型 Codex CLI"/)
  assert.match(html, /class="primary" disabled/)
  assert.doesNotMatch(html, /class="tier-step"/)
})
test('分档面板预填三档正文，保存要求后显示保存的内容而非占位提示', () => {
  const s = fixture()
  for (const requirements of [
    defaultRequirements,
    { sota: '主控任务1', module: '模块任务2', quick: '快速任务3' },
  ]) {
    if (requirements !== defaultRequirements) s.tierRequirements = requirements
    const html = render(s)
    assert.match(html, /三档执行要求/)
    for (const v of Object.values(requirements)) assert.ok(html.includes('>' + v + '</textarea>'))
  }
})
