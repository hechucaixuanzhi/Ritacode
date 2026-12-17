import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/session-ui-'))
const file = join(dir, 'ui.mjs')
await build({
  stdin: {
    contents: "export * from './ui/session.tsx';export * from './ui/preferences.tsx'",
    resolveDir: process.cwd(),
  },
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  outfile: file,
})
const { ModelField, SessionControls, matchingCatalog, PreferencesPage, currentChoice, catalogKey } =
  await import(pathToFileURL(file).href)
const models = Array.from({ length: 10 }, (_, n) => ({ id: 'vendor/id-' + n, name: 'Model ' + n }))
const preview = { model: models[0].id, models }
const a = { name: 'OpenCode', entry: 'opencode.exe', preview, ready: true }
const s = {
  agents: [a, { ...a, name: 'Claude Code' }],
  threads: [],
  cwd: 'P',
  prefs: {
    allowApi: false,
    theme: 'dark',
    tray: true,
    notifications: true,
    autoConnect: true,
    idle: 3,
    refresh: 5,
  },
}
const render = (component, props) => renderToStaticMarkup(createElement(component, props))

test('model catalogs never cross projects, isolation modes or executable changes', () => {
  const current = {
    name: a.name,
    origin: a.entry,
    online: true,
    cwd: 'Q',
    isolated: true,
    model: 'local',
    models: [{ name: 'Local', id: 'local' }],
  }
  const snapshot = { ...s, threads: [current] }
  assert.equal(matchingCatalog(snapshot, a, 'P', true), preview)
  assert.equal(matchingCatalog(snapshot, a, 'P', false), undefined)
  assert.equal(matchingCatalog(snapshot, a, 'Q', true)?.model, 'local')
  assert.equal(matchingCatalog(snapshot, a, 'Q', false), undefined)
  assert.equal(matchingCatalog(snapshot, { ...a, entry: 'different.exe' }, 'Q', true), undefined)
  assert.equal(
    matchingCatalog({ ...s, threads: [{ ...current, online: false }] }, a, 'Q', true),
    undefined,
  )
})
test('only a listed native model can prefill a launch, keyed to app, CLI, project and isolation', () => {
  assert.equal(currentChoice(preview), models[0].id)
  assert.equal(currentChoice({ ...preview, model: 'not-listed' }), undefined)
  assert.equal(currentChoice({ ...preview, models: [] }), undefined)
  const key = catalogKey(a, 'P', true)
  assert.notEqual(key, catalogKey(a, 'Q', true))
  assert.notEqual(key, catalogKey(a, 'P', false))
  assert.notEqual(key, catalogKey({ ...a, entry: 'other.exe' }, 'P', true))
  assert.notEqual(key, catalogKey({ ...a, name: 'Kimi Code' }, 'P', true))
})
test('native selectors preserve the provider model ID and expose search, loading and recovery', () => {
  const html = render(SessionControls, {
    s,
    a,
    model: 'vendor/id-8',
    models,
    automatic: false,
    locked: false,
  })
  assert.match(html, /aria-label="会话应用"/)
  assert.match(html, /搜索应用或 CLI/)
  assert.match(html, /应用类型/)
  const cli = render(SessionControls, { s, a: s.agents[1], model: '', models })
  assert.match(cli, /独立 Agent CLI/)
  assert.doesNotMatch(cli, /class="plain app-choice"[^>]+value="OpenCode"/)
  assert.match(html, /aria-label="搜索模型"/)
  assert.match(html, /<button[^>]+value="vendor\/id-8"[^>]*aria-pressed="true"[^>]*><span>Model 8/)
  assert.doesNotMatch(html, /<select|<option|chevron-down/)
  assert.match(html, /class="pick-row"/)
  assert.match(cli, /<small>CLI<\/small>/)
  assert.match(render(ModelField, { a, model: 'stale', models }), /选择模型/)
  assert.match(render(ModelField, { a, model: '', models: [], pending: true }), /读取模型中/)
  assert.match(
    render(ModelField, { a, model: '', models: [], problem: '不可用', load: () => {} }),
    /重试读取模型/,
  )
  assert.doesNotMatch(render(ModelField, { a, model: '', models: [] }), /vendor\/id-/)
})
test('compact selector keeps status in the menu and only the chosen model on the button', () => {
  const agent = {
    ...a,
    name: 'WorkBuddy',
    modelChecks: {
      hy4flash: { ok: false, at: Date.now() },
      'hy4flash-free': { ok: true, at: Date.now() },
    },
    unavailableModels: ['blocked'],
  }
  const models = [
    { id: 'hy4flash-free', name: '混元 Flash' },
    { id: 'hy4flash', name: '混元 Flash' },
    { id: 'blocked', name: 'M4' },
  ]
  const html = render(SessionControls, {
    s: { ...s, agents: [agent] },
    a: agent,
    model: 'hy4flash-free',
    models,
  })
  assert.match(html, /class="model-caption"[^>]*>混元 Flash · 免费</)
  assert.match(html, /混元 Flash · 免费 · 已回复/)
  assert.match(html, /混元 Flash · 上次失败/)
  assert.match(html, /<button[^>]*aria-label="M4 · 套餐不支持"[^>]*disabled=""[^>]*><span>M4</)
  assert.match(html, /title="WorkBuddy · 切换应用或 CLI/)
})
test('settings keep theme, connection, quota, privacy and native CLI controls accessible', () => {
  const html = render(PreferencesPage, { s })
  for (const label of [
    '设置分区',
    '工作目录写入隔离',
    '按应用设置',
    '查找应用或 CLI',
    '自动连接',
    '管理 Agent CLI',
    '打开目录',
    'OpenCode 额度优先级',
    'Claude Code 额度优先级',
    '付费余额优先',
  ])
    assert.ok(html.includes(label), label)
  assert.match(html, /value="API Key" disabled=""/)
})

test('未登录和仅启动入口置灰，未预热的可用应用可以直接选', () => {
  const html = render(SessionControls, {
    s: {
      ...s,
      agents: [
        a,
        { ...a, name: 'WorkBuddy', auth: '需登录' },
        { ...a, name: 'ZCode', launcherOnly: true, installed: true },
      ],
    },
    a,
    models,
    model: '',
  })
  for (const name of ['WorkBuddy', 'ZCode']) {
    const item = html.split('<button').find((x) => x.includes('aria-label="' + name + '"'))
    assert.match(item, /disabled=""/)
  }
  assert.doesNotMatch(
    html.split('<button').find((x) => x.includes('aria-label="OpenCode"')),
    /disabled=""/,
  )
})
