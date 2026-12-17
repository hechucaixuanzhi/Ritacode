import { refreshInstalls, toolModules } from '../src/windowsInstalls.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import cp from 'node:child_process'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loginBailian, qwenBalances, qwenCatalog, qwenPlan, qwenQuota } from '../src/qwenQuota.ts'
import { relevantBalances } from '../src/budget.ts'

await refreshInstalls()
const node = join(process.env.ProgramFiles || 'C:/Program Files','nodejs/node.exe')
const script = join(toolModules(), 'bailian-cli/dist/bailian.mjs')
const isolated = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), 'Ritacode/bailian')
const entry = join(
  process.env.APPDATA || join(homedir(), 'AppData/Roaming'),
  'npm/node_modules/@qwen-code/qwen-code/cli-entry.js',
)
const adapter = { name: 'Qwen Code', entry, cmd: { exe: node, args: [entry, '--acp'] } }
const model = 'qwen3.6-plus'
const at = Date.now(),
  expires = at + 234567
const item = {
  model,
  quotaInitTotal: 1_000_000,
  quotaTotal: 345_678,
  quotaValidityPeriod: expires,
  quotaStatus: 'VALID',
}
const payload = (items) => ({ data: { data: { freeTierQuotas: items } } })
const baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
function settings() {
  const provider = (id) => ({
    name: '[ModelStudio Standard] ' + id,
    id,
    baseUrl,
    envKey: 'DASHSCOPE_API_KEY',
  })
  return {
    model: { name: model, baseUrl: '' },
    env: { DASHSCOPE_API_KEY: 'sensitive-fixture' },
    security: { auth: { selectedType: 'openai' } },
    modelProviders: {
      openai: [
        provider(model),
        provider(model),
        provider('deepseek-v4-flash'),
        { ...provider('qwen-not-for-bailian'), baseUrl: 'https://example.invalid' },
        provider('qwen; login'),
        provider('other'),
      ],
    },
  }
}
test('百炼免费额度只查本机标准 API 的模型，排除专属套餐、OAuth 和其他地址', () => {
  assert.deepEqual(qwenPlan(settings()), [model, 'deepseek-v4-flash'])
  const q = settings()
  q.model.baseUrl = baseUrl + '.example.invalid'
  assert.match(qwenPlan(q), /标准 API/)
  q.model.baseUrl = ''
  q.env.DASHSCOPE_API_KEY = 'sk-sp-example'
  assert.match(qwenPlan(q), /套餐/)
  q.security.auth.selectedType = 'qwen-oauth'
  assert.match(qwenPlan(q), /OAuth/)
})
test('百炼两种返回格式都保留每个模型精确到期毫秒和零余额，未核实同账户前只显示', () => {
  const rows = [item, { ...item, model: 'other' }]
  const v2 = { data: { DataV2: { data: { data: { freeTierQuotas: rows } } } } }
  const balances = qwenBalances(payload(rows), [model], at)
  assert.deepEqual(qwenBalances(v2, [model], at), balances)
  assert.equal(balances.length, 1)
  const [b] = balances
  assert.deepEqual(
    [b.source, b.model, b.left, b.total, b.expires, b.unit, b.displayOnly],
    ['免费积分', model + '(openai)', 345678, 1000000, expires, 'tokens', true],
  )
  assert.deepEqual(relevantBalances(balances, 'Qwen Code', b.model), [])
  const [spent] = qwenBalances(payload([{ ...item, quotaTotal: 0 }]), [model], at)
  assert.equal(spent.left, 0)
  assert.equal(spent.displayOnly, true)
})
test('未知用量、错误数据不虚构为零，不根据比例或会话消耗推算免费限额', () => {
  assert.throws(() => qwenBalances({ data: { usage: { used: 44 } } }, [model]))
  assert.throws(() => qwenBalances(payload([item, item]), [model]))
  for (const change of [
    { quotaStatus: 'UNKNOWN' },
    { quotaTotal: 2000000 },
    { quotaInitTotal: -1 },
    { quotaTotal: null },
    { quotaTotal: '100' },
    { quotaValidityPeriod: 123 },
    { quotaTotal: undefined, remainingPercent: 30 },
  ])
    assert.deepEqual(qwenBalances(payload([{ ...item, ...change }]), [model]), [])
})
function mockSettings(t) {
  const file = join(homedir(), '.qwen', 'settings.json')
  const lstat = fs.lstat.bind(fs),
    realpath = fs.realpath.bind(fs),
    read = fs.readFile.bind(fs)
  t.mock.method(fs, 'lstat', async (f) => (f === file ? { isFile: () => true, size: 1000 } : lstat(f)))
  t.mock.method(fs, 'realpath', async (f) => (f === file ? f : realpath(f)))
  t.mock.method(fs, 'readFile', async (f) => (f === file ? JSON.stringify(settings()) : read(f)))
}
test('百炼未登录不打开浏览器，未核实的 Qwen 入口不启动任何命令', async (t) => {
  mockSettings(t)
  t.mock.method(fs, 'stat', async () => {
    throw Error('missing')
  })
  const spawn = t.mock.method(cp, 'execFile', () => assert.fail('unexpected subprocess'))
  for (const a of [
    { ...adapter, custom: true },
    { ...adapter, entry: 'unknown' },
    { ...adapter, version: 'Demo' },
    { ...adapter, cmd: null },
  ])
    assert.equal((await qwenQuota(a)).balances.length, 0)
  const r = await qwenQuota(adapter)
  assert.match(r.status, /控制台/)
  assert.deepEqual(r.balances, [])
  await assert.rejects(qwenCatalog(adapter), /百炼/)
  await assert.rejects(qwenCatalog({ ...adapter, custom: true }), /百炼/)
  assert.equal(spawn.mock.callCount(), 0)
})
test(
  '只读独立配置，核对授权再查本机型号，任何失败都不回显控制台或 Qwen 凭据',
  { skip: !existsSync(script) || !existsSync(node) },
  async (t) => {
    mockSettings(t)
    const profile = join(isolated, 'config.json')
    const stat = fs.stat.bind(fs)
    t.mock.method(fs, 'stat', async (f) => (f === profile ? { isFile: () => true } : stat(f)))
    const sent = []
    let auth = { authenticated: false, config: 'ritacode' }
    let result = payload([item])
    t.mock.method(cp, 'execFile', (exe, args, opts, cb) => {
      sent.push({ exe, args, opts })
      const body = args[1] === 'auth' ? auth : result
      if (body instanceof Error) cb(body, '', 'sensitive-fixture')
      else cb(null, JSON.stringify(body), '')
      return {}
    })
    const unauthorized = await qwenQuota(adapter)
    assert.match(unauthorized.status, /控制台/)
    assert.equal(sent.length, 1)
    auth = {
      authenticated: true,
      config: 'ritacode',
      console: { source: 'config', method: 'aliyun', site: 'domestic', region: 'cn-beijing' },
      aliyun_oauth: { console_enabled: true },
    }
    assert.equal((await qwenQuota(adapter)).balances.length, 1)
    assert.equal(sent.length, 3)
    assert.deepEqual(sent[1].args.slice(1, 3), ['auth', 'status'])
    const { exe, args, opts } = sent[2]
    assert.equal(exe, node)
    assert.equal(args[0], script)
    assert.deepEqual(args.slice(1, 4), ['console', 'call', '--api'])
    assert.equal(args[4], 'zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuota')
    assert.equal(args[args.indexOf('--config') + 1], 'ritacode')
    assert.deepEqual(JSON.parse(args[args.indexOf('--data') + 1]), {
      queryFreeTierQuotaRequest: { models: [model, 'deepseek-v4-flash'] },
    })
    assert.equal(opts.shell, false)
    assert.equal(opts.windowsHide, true)
    assert.equal(opts.env.DASHSCOPE_API_KEY, undefined)
    assert.equal(opts.env.BAILIAN_API_KEY, undefined)
    assert.equal(opts.env.CI, '1')
    assert.equal(opts.env.BAILIAN_CONFIG_DIR, isolated)
    assert.equal(sent[1].opts.env.BAILIAN_CONFIG_DIR, isolated)
    assert.doesNotMatch(JSON.stringify(sent), /sensitive-fixture|login/)
    result = Error('sensitive-fixture')
    const bad = await qwenQuota(adapter)
    assert.doesNotMatch(JSON.stringify(bad), /sensitive-fixture/)
    assert.deepEqual(bad.balances, [])
    const n = sent.length
    auth.console.site = 'international'
    assert.equal((await qwenQuota(adapter)).balances.length, 0)
    assert.equal(sent.length, n + 1)
    auth.console.site = 'domestic'
    auth.aliyun_oauth.console_enabled = false
    assert.equal((await qwenQuota(adapter)).balances.length, 0)
    delete auth.console
    assert.equal((await qwenQuota(adapter)).balances.length, 0)
    assert.equal(sent.length, n + 3)
  },
)

const installed = existsSync(script) && existsSync(node)
function mockCatalog(t) {
  const config = join(isolated, 'config.json')
  const stat = fs.stat.bind(fs)
  t.mock.method(fs, 'stat', async (f) => (f === config ? { isFile: () => true } : stat(f)))
  const data = {
    auth: {
      authenticated: true,
      config: 'ritacode',
      console: { source: 'config', method: 'aliyun', site: 'domestic', region: 'cn-beijing' },
      aliyun_oauth: { console_enabled: true },
    },
    usage: [],
  }
  const sent = []
  t.mock.method(cp, 'execFile', (exe, args, opts, cb) => {
    sent.push({ exe, args, opts })
    const payload = data[args[1]]
    if (payload instanceof Error) cb(payload, '', 'sensitive-fixture')
    else cb(null, JSON.stringify(payload), '')
    return {}
  })
  return { data, sent }
}
const catalogEntry = {
  model,
  type: 'Text',
  remaining: 0,
  total: 1000000,
  expires: '2028-02-29',
  autoStop: false,
  extra: 'sensitive-fixture',
}
test(
  '百炼账号全量目录只查授权后的免费额度，不限于本机标准模型，不输出多余字段',
  { skip: !installed },
  async (t) => {
    const { data, sent } = mockCatalog(t)
    const rows = [
      catalogEntry,
      {
        ...catalogEntry,
        model: 'qwen-image',
        type: 'Vision',
        remaining: 11,
        total: 20,
        expires: null,
        autoStop: true,
      },
      { ...catalogEntry, model: 'text-embedding-v4', type: 'Embedding', expires: null, autoStop: null },
    ]
    data.usage = rows
    const before = Date.now()
    const result = await qwenCatalog(adapter)
    assert.ok(result.at >= before && result.at <= Date.now())
    assert.deepEqual(result.items, [
      { model, kind: 'Text', left: 0, total: 1e6, expires: '2028-02-29', autoStop: false },
      { model: 'qwen-image', kind: 'Vision', left: 11, total: 20, autoStop: true },
      { model: 'text-embedding-v4', kind: 'Embedding', left: 0, total: 1e6 },
    ])
    assert.equal(sent.length, 2)
    assert.deepEqual(sent[0].args.slice(1, 3), ['auth', 'status'])
    const { exe, args, opts } = sent[1]
    assert.equal(exe, node)
    assert.deepEqual(args.slice(0, 4), [script, 'usage', 'free', '--all'])
    assert.equal(args[args.indexOf('--config') + 1], 'ritacode')
    assert.equal(opts.env.BAILIAN_CONFIG_DIR, isolated)
    assert.equal(opts.timeout, 22000)
    assert.equal(opts.shell, false)
    assert.equal(opts.env.CI, '1')
    assert.doesNotMatch(JSON.stringify([sent, result]), /sensitive-fixture|login|auto-stop/)
    data.usage = []
    assert.deepEqual((await qwenCatalog(adapter)).items, [])
    data.usage = [
      { ...catalogEntry, model: 'sambert-demo-v1', type: 'Audio' },
      { ...catalogEntry, model: 'decision-demo', type: '-' },
    ]
    assert.deepEqual(
      (await qwenCatalog(adapter)).items.map((row) => row.kind),
      ['Audio', '-'],
    )
  },
)
test('百炼目录拒绝无授权、其他配置和错误区域，不自动启动登录', { skip: !installed }, async (t) => {
  const { data, sent } = mockCatalog(t)
  const auth = data.auth
  for (const changed of [
    { authenticated: false },
    { config: 'other' },
    { console: null },
    { console: { ...auth.console, site: 'international' } },
    { aliyun_oauth: { console_enabled: false } },
    { console: { ...auth.console, source: 'env' } },
  ]) {
    data.auth = { ...auth, ...changed }
    await assert.rejects(qwenCatalog(adapter), /百炼/)
  }
  assert.ok(sent.every((x) => x.args[1] === 'auth' && x.args[2] === 'status'))
})
test('百炼全量目录校验条数、类型、日期和额度，异常时不回显原始内容', { skip: !installed }, async (t) => {
  const { data } = mockCatalog(t)
  for (const value of [
    { items: [] },
    [catalogEntry, catalogEntry],
    Array(2001).fill(catalogEntry),
    Error('sensitive-fixture'),
    ...[
      { model: 'sk-sensitive-fixture' },
      { model: 'qwen-test/..' },
      { type: '<script>' },
      { remaining: -1 },
      { remaining: 1000001 },
      { remaining: 0.2 },
      { total: 0 },
      { total: Number.MAX_SAFE_INTEGER + 1 },
      { expires: '2026-02-29' },
      { expires: '2026-01-01T00:00:00Z' },
      { autoStop: 'true' },
    ].map((change) => [{ ...catalogEntry, ...change }]),
  ]) {
    data.usage = value
    await assert.rejects(
      qwenCatalog(adapter),
      (e) => e.message.includes('百炼') && !e.message.includes('sensitive-fixture'),
    )
  }
})
test('百炼登录只接受内置入口和用户明确发起的新请求', async (t) => {
  const spawn = t.mock.method(cp, 'execFile', () => assert.fail('unexpected subprocess'))
  await assert.rejects(loginBailian({ ...adapter, custom: true }, new AbortController().signal), /入口/)
  await assert.rejects(loginBailian(adapter, AbortSignal.abort()), /取消/)
  assert.equal(spawn.mock.callCount(), 0)
})
test(
  '百炼 OAuth 只在独立配置授权并丢弃所有授权输出，失败时不回显凭据',
  { skip: !installed },
  async (t) => {
    mockSettings(t)
    let response = {
      authenticated: true,
      config: 'ritacode',
      method: 'aliyun',
      console: true,
      openapi: true,
    }
    const spawn = t.mock.method(cp, 'execFile', (_exe, _args, _opts, cb) => {
      if (response instanceof Error) cb(response, '', 'sensitive-fixture')
      else cb(null, JSON.stringify({ ...response, extra: 'sensitive-fixture' }), '')
      return {}
    })
    const signal = new AbortController().signal
    assert.equal(await loginBailian(adapter, signal), undefined)
    assert.equal(spawn.mock.callCount(), 1)
    const [exe, args, opts] = spawn.mock.calls[0].arguments
    assert.equal(exe, node)
    assert.deepEqual(args.slice(0, 4), [script, 'auth', 'login', '--oauth'])
    assert.equal(args[args.indexOf('--config') + 1], 'ritacode')
    assert.equal(args[args.indexOf('--console-region') + 1], 'cn-beijing')
    assert.equal(args[args.indexOf('--console-site') + 1], 'domestic')
    assert.equal(args[args.indexOf('--output') + 1], 'json')
    assert.equal(opts.windowsHide, true)
    assert.equal(opts.shell, false)
    assert.equal(opts.env.CI, undefined)
    assert.equal(opts.env.BAILIAN_CONFIG_DIR, isolated)
    assert.match(opts.env.PATH, /System32/i)
    assert.match(opts.env.ComSpec, /System32[\\/]cmd\.exe/i)
    assert.doesNotMatch(
      JSON.stringify([args, opts]),
      /sensitive-fixture|--no-browser|NODE_OPTIONS|BAILIAN_API_KEY|DASHSCOPE_API_KEY/,
    )
    response.config = 'default'
    await assert.rejects(loginBailian(adapter, signal), /未完成百炼/)
    response.config = 'ritacode'
    response.console = false
    await assert.rejects(loginBailian(adapter, signal), /未完成百炼/)
    response = Error('sensitive-fixture')
    await assert.rejects(loginBailian(adapter, signal), (e) => !e.message.includes('sensitive-fixture'))
  },
)
test('等待浏览器授权时阻止重复登录和轮询，取消或超时都终止 CLI', { skip: !installed }, async (t) => {
  mockSettings(t)
  const deadline = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  let started
  const spawn = t.mock.method(cp, 'execFile', (_exe, _args, opts, cb) => {
    opts.signal.addEventListener('abort', () => cb(Error('sensitive-fixture'), '', ''))
    started.resolve()
    return {}
  })
  for (const cancel of [true, false]) {
    started = Promise.withResolvers()
    const controller = new AbortController()
    const pending = loginBailian(adapter, controller.signal)
    await started.promise
    await assert.rejects(loginBailian(adapter, controller.signal), /等待/)
    assert.match((await qwenQuota(adapter)).status, /等待/)
    ;(cancel ? controller : deadline).abort()
    await assert.rejects(pending, cancel ? /已取消/ : /超时/)
  }
  assert.equal(spawn.mock.callCount(), 2)
})
