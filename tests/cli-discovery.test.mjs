import assert from 'node:assert/strict'
import test from 'node:test'
import { delimiter, dirname, join, resolve } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { customCli, discoverClis } from '../src/cliDiscovery.ts'

function profile() {
  mkdirSync('.local', { recursive: true })
  const home = mkdtempSync(resolve('.local/agent-discovery-'))
  const env = {
    APPDATA: join(home, 'roaming'),
    LOCALAPPDATA: join(home, 'local'),
    PATH: '',
    SystemRoot: join(home, 'Windows'),
  }
  function file(name, data = '') {
    const path = join(home, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
    return path
  }
  function discover(adapters = []) {
    return discoverClis(adapters, { home, env })
  }
  return { home, env, file, discover }
}

test('passive agent discovery filters helpers, unrelated tools, stale launchers, system and temporary paths', async () => {
  const { home, env, file, discover } = profile()
  for (const path of [
    'tools/git.exe',
    'tools/claude-update.exe',
    'tools/agent-browser.cmd',
    'tools/steppage-mcp.mjs',
    'tools/server.exe',
    'tools/xwh.cmd',
    'tools/ffmpeg.exe',
    'tools/douyin-open-cli.exe',
    'tools/mcode-tools.cmd',
    'tools/agy.exe.bak',
    'tools/gemini.md',
    'tools/t3.cmd',
    'Windows/System32/gemini.exe',
    'Microsoft/WindowsApps/copilot.exe',
    '.codex/tmp/arg0/codex.exe',
    'X.W-Harness/claude.exe',
    'copilot-shim/copilot.exe',
  ])
    file(path)
  const script = file(
    '工具 目录/GEMINI.cmd',
    '@echo off\r\necho bad > "' + join(home, 'would-run.txt') + '"\r\n',
  )
  file('工具 目录/gemini.ps1')
  file('.local/bin/aider.exe')
  file('local/GitHubCopilotCLI/copilot.exe')
  file('local/agy/bin/agy.exe')
  env.PATH = [
    'tools',
    'Windows/System32',
    'Microsoft/WindowsApps',
    '.codex/tmp/arg0',
    'X.W-Harness',
    'copilot-shim',
    '工具 目录',
    '工具 目录',
    'missing',
  ]
    .map((d) => join(home, d))
    .join(delimiter)
  const rows = await discover()
  assert.deepEqual(
    rows.map((r) => r.name),
    ['agy', 'aider', 'copilot', 'gemini'],
  )
  assert.ok(rows.every((r) => r.category === 'AI 助手' && !r.agent))
  assert.equal(rows.find((r) => r.name === 'gemini').path, script)
  assert.equal(existsSync(join(home, 'would-run.txt')), false)
})

test('matches only exact registered paths, deduplicates shims, retains independent installations', async () => {
  const { home, env, file, discover } = profile()
  env.PATH = [join(home, 'roaming/npm'), join(home, 'extra')].join(delimiter)
  const root = 'roaming/npm/node_modules/@openai/codex'
  file(
    root + '/package.json',
    JSON.stringify({ name: '@openai/codex', bin: { codex: 'bin/codex.js' }, version: '0.2.1' }),
  )
  file(root + '/bin/codex.js')
  file('roaming/npm/codex.cmd')
  file('roaming/npm/codex.ps1')
  const exe = file(
    root + '/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
  )
  const other = file('extra/codex.exe')
  file('extra/codex.cmd')
  const desktop = file('desktop/ZCode.exe')
  const rows = await discover([
    { name: 'Codex CLI', entry: exe, cmd: { exe, args: [] } },
    { name: 'ZCode', launcherOnly: true, entry: desktop, cmd: null },
    { name: 'Claude Code', entry: join(home, 'missing.exe'), cmd: {} },
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].path, exe)
  assert.equal(rows[0].version, '0.2.1')
  assert.equal(rows[0].packageName, '@openai/codex')
  assert.equal(rows[0].agent, 'Codex CLI')
  assert.equal(rows[1].path, other)
  assert.equal(rows[1].agent, undefined)
  assert.equal(customCli(other).agent, undefined)
})

test('uses only existing bins inside known packages and ignores unrelated or malformed metadata', async () => {
  const { file, discover } = profile()
  const prefix = 'roaming/npm/node_modules/'
  const manifest = (name, bin) =>
    file(prefix + name + '/package.json', JSON.stringify({ name, bin, version: '3.0.2' }))
  manifest('@qwen-code/qwen-code', { qwen: './cli-entry.js' })
  const qwen = file(prefix + '@qwen-code/qwen-code/cli-entry.js')
  manifest('@google/gemini-cli', 'dist/index.js')
  file(prefix + '@google/gemini-cli/dist/index.js')
  manifest('@anthropic-ai/claude-code', '../../other.exe')
  file(prefix + 'other.exe')
  manifest('@mimo-ai/cli', 'missing.js')
  manifest('other', { kimi: 'fake.js' })
  file(prefix + 'other/fake.js')
  file(prefix + '@openai/codex/package.json', '{broken metadata')
  const rows = await discover()
  assert.deepEqual(
    rows.map((r) => r.name),
    ['gemini', 'qwen'],
  )
  assert.equal(rows[1].path, qwen)
  assert.equal(rows[1].version, '3.0.2')
  assert.equal(rows[1].agent, undefined)
})

test('manual selection accepts an explicit custom agent without trusting its name as a chat connection', () => {
  const { file, home } = profile()
  const custom = file('private/my-llm.cjs')
  assert.deepEqual(customCli(custom), {
    name: 'my-llm',
    displayName: 'my-llm',
    path: custom,
    source: '手动添加',
    category: 'AI 助手',
  })
  for (const bad of [
    'relative.exe',
    file('xwh.exe'),
    file('folder/steppage-mcp.cmd'),
    file('X.W-Harness/assistant.js'),
    file('unknown.json'),
    join(home, 'gone.exe'),
    home,
  ])
    assert.throws(() => customCli(bad))
})
