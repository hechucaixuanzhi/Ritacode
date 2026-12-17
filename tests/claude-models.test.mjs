import test from 'node:test'
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { PrintClient } from '../dist/printClient.cjs'

const token = 'sk-' + 'fixture'.repeat(4)
const endpoint = 'https://api.deepseek.com/anthropic'
const flash = 'deepseek-flash',
  pro = 'deepseek-v4-pro'
const model = (id, name) => ({ id, name, api_capabilities: { anthropic_messages: {} } })
function setup(t, options = {}) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/claude-models-'))
  for (const key of Object.keys(process.env)
    .filter((k) => /^(?:ANTHROPIC_|CLAUDE_CONFIG_DIR|CLAUDE_CODE_USE_)/i.test(k))
    .concat('USERPROFILE', 'HOME', 'APPDATA')) {
    const saved = process.env[key]
    delete process.env[key]
    t.after(() => (saved === undefined ? delete process.env[key] : (process.env[key] = saved)))
  }
  process.env.USERPROFILE = process.env.HOME = process.env.APPDATA = dir
  assert.equal(homedir(), dir)
  mkdirSync(join(dir, '.claude'))
  const configure = (env = {}, config = {}) =>
    writeFileSync(
      join(dir, '.claude/settings.json'),
      JSON.stringify({
        model: 'haiku',
        env: {
          ANTHROPIC_BASE_URL: endpoint,
          ANTHROPIC_AUTH_TOKEN: token,
          ANTHROPIC_MODEL: flash,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: flash,
          ANTHROPIC_DEFAULT_OPUS_MODEL: flash,
          ANTHROPIC_DEFAULT_SONNET_MODEL: flash,
          ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'DeepSeek V4.1 Flash',
          ...env,
        },
        ...config,
      }),
    )
  configure()
  t.after(() => {
    unlinkSync(join(dir, '.claude/settings.json'))
    rmdirSync(join(dir, '.claude'))
    rmdirSync(dir)
  })
  const cmd = { print: 'claude', exe: join(dir, '.local/bin/claude.exe'), args: [], ...options.cmd }
  const data = options.data ?? [
    model(pro, 'DeepSeek-V4-Pro'),
    model(flash, 'DeepSeek-V4.1-Flash'),
    model(flash, 'duplicate'),
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data }))
  const updates = []
  const calls = []
  // The mock is installed before opening the client. No CLI or real process runs.
  t.mock.method(cp, 'spawn', (_exe, args) => {
    calls.push(args)
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    })
    child.stdin.on('finish', () => {
      child.stdout.end(
        JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }),
      )
      child.emit('close', 0)
    })
    return child
  })
  const client = new PrintClient(cmd, dir, {
    update: (e) => updates.push(e),
    exit: () => {},
    ask: () => assert.fail(),
  })
  t.after(() => {
    client.close()
    assert.ok(!JSON.stringify({ updates, calls }).includes(token))
  })
  return { client, configure, fetch, calls, cmd, open: () => client.open(dir, '') }
}

test('Claude shows actual DeepSeek catalogue, not three aliases, and forwards selected ID only', async (t) => {
  const { client, open, fetch, calls } = setup(t)
  const view = await open()
  assert.equal(view.current, flash)
  assert.deepEqual(view.models.map((m) => m.id).sort(), [flash, pro].sort())
  assert.match(view.models.find((m) => m.id === flash).name, /V4\.1/)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, opts] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://api.deepseek.com/models')
  assert.equal(opts.redirect, 'error')
  assert.ok(opts.signal)
  assert.ok(opts.headers.Authorization === 'Bearer ' + token)
  assert.ok(!JSON.stringify(view).includes(token))
  await assert.rejects(client.setModel('opus'), /模型不可用/)
  await client.setModel(pro)
  await client.prompt('fixture')
  assert.equal(calls.length, 1)
  const args = calls[0]
  assert.equal(args[args.indexOf('--model') + 1], pro)
  assert.equal(args[args.indexOf('--setting-sources') + 1], 'user')
  assert.ok(args.includes('--strict-mcp-config') && args.includes('--safe-mode'))
  assert.equal(args[args.indexOf('--tools') + 1], '')
})

test('Claude rejects non-Anthropic rows, unsafe names, duplicate rows and unverified IDs', async (t) => {
  const { open } = setup(t, {
    data: [
      model(flash, 'DeepSeek-V4.1-Flash'),
      { id: pro, name: 'DeepSeek V4 Pro', api_capabilities: {} },
      model('--help', 'bad'),
      model('deepseek-flash/evil', 'bad'),
      model('deepseek-other\n', 'bad'),
      model('deepseek-flash', 'bad'),
    ],
  })
  const view = await open()
  assert.deepEqual(
    view.models.map((m) => m.id),
    [flash],
  )
})

test('Claude falls back only to configured DeepSeek model IDs on a failed lookup, never exposes config text', async (t) => {
  const { open, fetch, configure, client, calls } = setup(t)
  configure({ ANTHROPIC_DEFAULT_OPUS_MODEL: pro, ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: token })
  fetch.mock.mockImplementation(async () => {
    throw Error(token)
  })
  const view = await open()
  assert.equal(view.current, flash)
  assert.deepEqual(view.models.map((m) => m.id).sort(), [flash, pro].sort())
  assert.ok(!JSON.stringify(view).includes(token))
  configure({ ANTHROPIC_BASE_URL: 'https://example.invalid' })
  await assert.rejects(client.prompt('fixture'), /配置.*变/)
  assert.equal(calls.length, 0)
})

for (const [label, cmd] of [
  ['custom executable', { exe: process.execPath }],
  ['custom flag', { custom: true }],
  ['argument override', { args: ['--settings', 'other'] }],
  ['custom isolated process', { sandbox: { root: 'isolated' } }],
]) {
  test('no Claude profile lookup over ' + label, async (t) => {
    const { open, fetch } = setup(t, { cmd })
    const view = await open()
    assert.equal(fetch.mock.callCount(), 0)
    assert.equal(view.current, 'default')
  })
}

test('foreign Claude endpoint cannot trigger a catalogue request', async (t) => {
  const { open, configure, fetch } = setup(t)
  configure({ ANTHROPIC_BASE_URL: 'https://api.deepseek.com.example.invalid/anthropic' })
  assert.equal((await open()).current, 'default')
  assert.equal(fetch.mock.callCount(), 0)
})

test('Claude key helpers are never invoked for a catalogue request', async (t) => {
  const { open, configure, fetch, calls } = setup(t)
  configure({}, { apiKeyHelper: 'mock helper' })
  assert.equal((await open()).current, 'default')
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(calls.length, 0)
})

test('Claude uses only verified available models when the configured default disappeared', async (t) => {
  const { open, client } = setup(t, { data: [model(pro, token)] })
  const view = await open()
  assert.equal(view.current, pro)
  assert.deepEqual(view.models, [{ id: pro, name: pro }])
  await assert.rejects(client.setModel(flash), /模型不可用/)
})

test('Claude rejects a valid empty catalogue instead of reviving unverified aliases', async (t) => {
  const { open, client } = setup(t, { data: [] })
  await assert.rejects(open(), /未找到/)
  assert.equal(client.session, '')
})

test('Claude late catalogue response cannot reopen a closed session', async (t) => {
  const { open, client } = setup(t)
  const pending = open()
  client.close()
  await assert.rejects(pending, /关闭/)
  assert.equal(client.session, '')
})

test('Claude deduplicates alias defaults on timeout and pins the configured model', async (t) => {
  const { open, fetch, configure, client, calls } = setup(t)
  configure({
    ANTHROPIC_DEFAULT_HAIKU_MODEL: pro,
    ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'DeepSeek V4 Pro',
  })
  fetch.mock.mockImplementation(async () => {
    throw new DOMException('timeout', 'TimeoutError')
  })
  const view = await open()
  assert.equal(view.current, pro)
  assert.equal(view.models.length, 2)
  await client.prompt('fixture')
  assert.equal(calls[0][calls[0].indexOf('--model') + 1], pro)
})
