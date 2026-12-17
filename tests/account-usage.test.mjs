import { desktopPath } from '../src/windowsInstalls.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { homedir } from 'node:os'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { accountUsage } from '../src/accountUsage.ts'
import { relevantBalances, exhausted } from '../src/budget.ts'

const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local')
const roaming = process.env.APPDATA || join(homedir(), 'AppData/Roaming')
const entry = join(roaming, 'npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
const exe = join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs/node.exe')
const pi = { name: 'Pi Agent Desktop', entry, cmd: { exe, args: [entry], rpc: 'pi' } }
const adapter = (name, path, cmd) => ({ name, entry: path, cmd: { exe: path, args: [], ...cmd } })
const dsh = adapter('DSH', desktopPath('DSH'), { node: true })
const github = adapter('GitHub Copilot', join(local, 'GitHubCopilotCLI/copilot.exe'), {
  args: ['--acp', '--no-auto-update'],
})
const claude = adapter('Claude Code', join(homedir(), '.local/bin/claude.exe'), { print: 'claude' })
const sensitive = 'private@example.invalid'
const date = '2027-01-01T00:00:00.000Z'
const requestKey = 'sk-' + 'test'.repeat(8)
const mimo = adapter('MiMo Code', join(roaming, 'npm/node_modules/@mimo-ai/cli/vendor/mimo.exe'), {
  args: ['acp'],
})
const openCode = adapter(
  'OpenCode',
  join(local, 'Programs/@opencode-aidesktop/resources/opencode-cli.exe'),
  { args: ['acp'] },
)

test('小米只使用原生全局 Xiaomi 配置查官方余额，拒绝代理、占位和冲突配置', async (t) => {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(join(process.cwd(), '.local', 'mi-usage-'))
  for (const name of ['HOME', 'USERPROFILE']) setEnv(t, name, dir)
  for (const name of [
    'MIMO_API_KEY',
    'MIMO_API_BASE',
    'MIMO_BASE_URL',
    'MIMOCODE_CONFIG',
    'MIMOCODE_CONFIG_DIR',
    'MIMOCODE_CONFIG_CONTENT',
    'XDG_CONFIG_HOME',
  ])
    setEnv(t, name, undefined)
  assert.equal(homedir(), dir)
  const cfg = join(dir, '.config', 'mimocode')
  mkdirSync(cfg, { recursive: true })
  const file = join(cfg, 'mimocode.jsonc')
  const xiaomi = {
    npm: '@ai-sdk/openai-compatible',
    options: { apiKey: requestKey },
    models: { 'mimo-v2.6-flash': {} },
  }
  const save = (vendor, model = 'xiaomi/mimo-v2.6-flash') =>
    writeFileSync(file, '// native\n' + JSON.stringify({ model, provider: { xiaomi: vendor } }))
  const api = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.xiaomimimo.com/v1/platform/balance')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'GET')
    assert.equal(init.headers.Authorization, 'Bearer ' + requestKey)
    return Response.json({
      object: 'balance',
      is_available: true,
      balance_infos: [
        { currency: 'CNY', total_available: '46', frozen_balance: '1', gift_balance: '0' },
      ],
    })
  })
  save(xiaomi)
  const [result] = await accountUsage([mimo])
  assert.equal(result.balances.length, 1)
  assert.equal(result.balances[0].left, 45)
  assert.equal(result.balances[0].displayOnly, true)
  assert.ok(!JSON.stringify(result).includes(requestKey))
  for (const override of [
    { npm: 'untrusted' },
    { api: 'https://proxy.invalid' },
    { models: { fake: { api: { url: 'https://proxy.invalid' } } } },
    { options: { ...xiaomi.options, baseURL: 'https://proxy.invalid' } },
    { options: { apiKey: '{env:OTHER_KEY}' } },
    { options: { apiKey: requestKey.replace('sk-', 'tp-') } },
  ]) {
    save({ ...xiaomi, ...override })
    assert.equal((await accountUsage([mimo]))[0].balances.length, 0)
  }
  save(xiaomi, 'other/mimo-v2.6-flash')
  await accountUsage([mimo])
  save(xiaomi)
  await accountUsage([{ ...mimo, custom: true }])
  writeFileSync(join(cfg, 'mimocode.json'), '{}')
  await accountUsage([mimo])
  assert.equal(api.mock.callCount(), 1)
})

test('小米普通 API 与订阅分开查，扣除冻结余额，按官方 UTC 计算套餐周期', async (t) => {
  setEnv(t, 'MIMO_API_KEY', requestKey)
  setEnv(t, 'MIMO_BASE_URL', undefined)
  setEnv(t, 'MIMO_API_BASE', undefined)
  const api = t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    text: async () =>
      JSON.stringify(
        url.includes('token-plan')
          ? {
              object: 'token_plan',
              period: { end_at: '2027-01-01 00:00:00' },
              quota: { total_credits: 1000, remaining_credits: 70 },
            }
          : {
              object: 'balance',
              is_available: true,
              balance_infos: [
                {
                  currency: 'CNY',
                  total_available: '100.50',
                  frozen_balance: '2.00',
                  gift_balance: '32.00',
                },
              ],
            },
      ),
  }))
  const [cash] = await accountUsage([mimo])
  process.env.MIMO_API_KEY = requestKey.replace('sk-', 'tp-')
  const [plan] = await accountUsage([mimo])
  assert.deepEqual(
    cash.balances.map((b) => b.left),
    [98.5, 32],
  )
  assert.deepEqual(
    plan.balances.map((b) => [b.left, b.total, b.expires]),
    [[70, 1000, Date.parse(date)]],
  )
  assert.ok([...cash.balances, ...plan.balances].every((b) => b.displayOnly))
  assert.deepEqual(
    api.mock.calls.map((c) => c.arguments[0]),
    [
      'https://api.xiaomimimo.com/v1/platform/balance',
      'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan',
    ],
  )
  assert.ok(api.mock.calls.every((c) => c.arguments[1].redirect === 'error'))
})
test('OpenCode Go 窗口使用百分数，保留小于 1% 用量，跳过自定义 API 域名', async (t) => {
  setEnv(t, 'OPENCODE_API_KEY', requestKey)
  setEnv(t, 'OPENCODE_BASE_URL', 'https://opencode.ai/zen/go/v1')
  const api = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    text: async () =>
      JSON.stringify({
        usage: {
          rolling: { percent: 0.5, resetInSec: 300 },
          weekly: { percent: 100 },
          monthly: { percent: 150 },
        },
      }),
  }))
  const [read] = await accountUsage([openCode])
  process.env.OPENCODE_BASE_URL = 'https://example.invalid'
  const [custom] = await accountUsage([openCode])
  assert.equal(api.mock.callCount(), 1)
  assert.equal(api.mock.calls[0].arguments[0], 'https://opencode.ai/zen/go/v1/usage')
  assert.equal(api.mock.calls[0].arguments[1].redirect, 'error')
  assert.equal(custom.balances.length, 0)
  assert.deepEqual(
    read.balances.map((b) => b.left),
    [99.5, 0],
  )
  assert.equal(read.balances[0].reset, read.balances[0].at + 300000)
  assert.ok(read.balances.every((b) => b.displayOnly))
})

test('OpenCode 原生限额、工作区预算和免费型号分开解析，不将预算当余额', async (t) => {
  setEnv(t, 'OPENCODE_API_KEY', requestKey)
  const when = Date.now() + 86400000
  const reply = {
    workspace: { id: sensitive, name: sensitive },
    go: {
      rolling: { percent: 17.25, limited: false, resetsAt: when },
      weekly: { percent: 99.9, limited: true, resetsAt: when },
      monthly: { percent: -5, limited: false, resetsAt: when },
    },
    budgets: [
      { per: 'set', coverage: 'models', shared: true, limit: 16, spent: 3.5, resetsAt: when },
      { per: 'model', limit: 10, spent: 1, resetsAt: when },
    ],
  }
  const api = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected')
  })
  const cli = t.mock.method(cp, 'execFile', (exe, args, options, done) => {
    assert.equal(exe, openCode.entry)
    assert.equal(options.shell, false)
    assert.equal(options.windowsHide, true)
    assert.ok(options.timeout > 0 && options.timeout <= 10000)
    assert.ok(!options.env.OPENCODE_API_KEY)
    assert.ok(args.includes('--standalone'))
    if (args[0] === 'api') {
      assert.deepEqual(args.slice(-2), ['GET', '/api/experimental/usage/limits'])
      done(null, JSON.stringify({ data: reply }))
    } else {
      assert.equal(args[0], 'models')
      done(
        null,
        ['opencode/a-free', 'opencode/a-free', 'other/z-free', sensitive, 'opencode/b-paid'].join('\n'),
      )
    }
  })
  const [r] = await accountUsage([{ ...openCode, installed: true }])
  assert.equal(cli.mock.callCount(), 2)
  assert.equal(api.mock.callCount(), 0)
  assert.deepEqual(r.freeCatalog.models, ['opencode/a-free'])
  assert.deepEqual(
    r.balances.map((b) => b.left),
    [82.75, 0, 12.5],
  )
  assert.ok(r.balances.every((b) => b.reset === when))
  assert.ok(r.balances.slice(0, 2).every((b) => b.modelPrefix === 'opencode-go/' && !b.displayOnly))
  assert.ok(r.balances[2].displayOnly)
  assert.ok(!JSON.stringify(r).includes(sensitive))
})
test('OpenCode 仅列出免费模型时不编造每日余量或重置时间，未执行自定义命令', async (t) => {
  setEnv(t, 'OPENCODE_API_KEY', '')
  const cli = t.mock.method(cp, 'execFile', (_exe, args, _options, done) =>
    done(null, args[0] === 'api' ? '{"data":null}' : 'opencode/a-free'),
  )
  const [r] = await accountUsage([{ ...openCode, installed: true }])
  await accountUsage([{ ...openCode, custom: true, installed: true }])
  assert.equal(cli.mock.callCount(), 2)
  assert.equal(r.balances.length, 0)
  assert.deepEqual(r.freeCatalog.models, ['opencode/a-free'])
  assert.match(r.status, /未提供每日余量/)
})

function mockRpc(t, onRequest) {
  const calls = []
  t.mock.method(cp, 'spawn', (path, args, options) => {
    const p = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exitCode: null,
      killed: false,
      kill() {
        this.killed = true
        this.emit('close')
      },
    })
    const requests = []
    calls.push({ p, args, options, requests })
    p.stdin.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString().split('\r\n\r\n').at(-1))
      requests.push(request)
      queueMicrotask(() => onRequest(p, request, path))
    })
    return p
  })
  return calls
}
function frame(p, message) {
  const text = JSON.stringify(message)
  const data = Buffer.from('Content-Length: ' + Buffer.byteLength(text) + '\r\n\r\n' + text)
  for (let i = 0; i < data.length; i += 7) p.stdout.write(data.subarray(i, i + 7))
}
test('Copilot 使用 SDK 控制请求，保留 AIC 小数、重置时刻，补全次数不参与模型路由', async (t) => {
  const snapshot = {
    hasQuota: true,
    isUnlimitedEntitlement: false,
    entitlementRequests: 200,
    remainingPercentage: 99.9,
    usedRequests: 0,
    tokenBasedBilling: true,
    resetDate: date,
  }
  const responses = mockRpc(t, (p, r) => {
    frame(p, { method: 'account.updated', params: { text: '多字节字符', private: sensitive } })
    frame(p, {
      id: r.id,
      result:
        r.id === 1
          ? {}
          : {
              user: sensitive,
              quotaSnapshots: {
                chat: snapshot,
                completions: {
                  ...snapshot,
                  entitlementRequests: 2000,
                  remainingPercentage: 81.2,
                  usedRequests: 376,
                },
                premium_interactions: {
                  hasQuota: false,
                  entitlementRequests: 0,
                  remainingPercentage: 0,
                },
              },
            },
    })
  })
  const [read] = await accountUsage([github, github])
  assert.equal(responses.length, 1)
  const { p, args, options, requests } = responses[0]
  assert.deepEqual(args, ['--headless', '--no-auto-update', '--stdio'])
  assert.equal(options.shell, false)
  assert.equal(options.windowsHide, true)
  assert.equal(p.killed, true)
  assert.deepEqual(
    requests.map((r) => r.method),
    ['connect', 'account.getQuota', 'auth.getStatus'],
  )
  assert.deepEqual(
    read.balances.map((b) => [b.plan, b.left, b.unit, b.source]),
    [
      ['聊天', 199.8, 'AIC', '未知'],
      ['代码补全', 1624, '次', '未知'],
    ],
  )
  assert.equal(read.balances[0].reset, Date.parse(date))
  assert.equal(relevantBalances(read.balances, github.name, 'auto').length, 1)
  assert.ok(!JSON.stringify(read).includes(sensitive))
})
test('Copilot 只在官方 CLI 的登录身份、免费 SKU 和余额均匹配时标免费，缺失时仍保留余额', async (t) => {
  mockRpc(t, (p, r) => {
    const result =
      r.method === 'auth.getStatus'
        ? { isAuthenticated: true, login: sensitive, host: 'https://github.com' }
        : r.method === 'account.getQuota'
          ? {
              quotaSnapshots: {
                chat: {
                  hasQuota: true,
                  entitlementRequests: 200,
                  remainingPercentage: 99.9,
                  tokenBasedBilling: true,
                },
              },
            }
          : {}
    frame(p, { id: r.id, result })
  })
  const answers = [
    [sensitive, 'free_limited_copilot', 199.8],
    ['other', 'free_limited_copilot', 199.8],
    [sensitive, 'free_limited_copilot', 200],
    [sensitive, 'unconfirmed', 199.8],
  ]
  const cli = t.mock.method(cp, 'execFile', (exe, args, opts, cb) => {
    const reply = answers.shift()
    cb(reply ? null : Error(sensitive), JSON.stringify(reply))
  })
  for (const expected of ['免费积分', '未知', '未知', '未知', '未知']) {
    const [read] = await accountUsage([github])
    assert.equal(read.balances[0].source, expected)
    assert.equal(read.balances[0].left, 199.8)
    assert.ok(!JSON.stringify(read).includes(sensitive))
  }
  const [exe, args, opts] = cli.mock.calls[0].arguments
  assert.ok(exe.endsWith(join('GitHub CLI', 'gh.exe')))
  assert.deepEqual(args.slice(0, 4), ['api', '--hostname', 'github.com', '/copilot_internal/user'])
  assert.equal(opts.env.GH_PROMPT_DISABLED, '1')
  assert.equal(opts.shell, false)
})
test('Claude 用户级 DeepSeek 配置只查固定官方地址，充值与赠送分开且不能当 Claude 订阅', async (t) => {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(join(process.cwd(), '.local', 'claude-quota-'))
  for (const k of ['USERPROFILE', 'HOME']) setEnv(t, k, dir)
  for (const k of [
    'CLAUDE_CONFIG_DIR',
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
  ])
    setEnv(t, k, undefined)
  const app = adapter('Claude Code', join(homedir(), '.local/bin/claude.exe'), { print: 'claude' })
  mkdirSync(join(dir, '.claude'))
  const config = (url, extra = {}) =>
    writeFileSync(
      join(dir, '.claude/settings.json'),
      '\ufeff' +
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: requestKey, ...extra } }),
    )
  const api = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    text: async () =>
      JSON.stringify({
        is_available: true,
        balance_infos: [
          { currency: 'CNY', total_balance: '7.25', granted_balance: '1.20', topped_up_balance: '6.05' },
        ],
      }),
  }))
  const cli = mockRpc(t, (p, r) =>
    p.stdout.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          request_id: r.request_id,
          subtype: 'success',
          response: { rate_limits_available: false },
        },
      }) + '\n',
    ),
  )
  config('https://api.deepseek.com/anthropic')
  const [ok] = await accountUsage([app])
  assert.deepEqual(
    ok.balances.map((b) => [b.left, b.source]),
    [
      [1.2, '活动赠送'],
      [6.05, 'API Key'],
    ],
  )
  assert.ok(ok.balances.every((b) => b.displayOnly && b.plan.includes('DeepSeek')))
  assert.equal(api.mock.calls[0].arguments[0], 'https://api.deepseek.com/user/balance')
  assert.equal(api.mock.calls[0].arguments[1].redirect, 'error')
  assert.ok(!JSON.stringify(ok).includes(requestKey))
  config('https://api.deepseek.com.example.invalid/anthropic')
  await accountUsage([app])
  config('https://api.deepseek.com/anthropic', { ANTHROPIC_API_KEY: requestKey })
  await accountUsage([app])
  assert.equal(cli.length, 2)
  assert.equal(api.mock.callCount(), 1)
})
test('Claude 仅用 get_usage 读取限额窗口，不投递用户消息，100% 已用优先于近似百分比', async (t) => {
  setEnv(t, 'CLAUDE_CONFIG_DIR', 'fixture')
  const calls = mockRpc(t, (p, r) => {
    const result = {
      rate_limits_available: true,
      subscription_type: 'pro',
      rate_limits: {
        five_hour: { utilization: 50, utilization_precise: 49.7, resets_at: date },
        seven_day_opus: { utilization: 100, utilization_precise: 99.9 },
        seven_day_sonnet: { utilization: -2 },
      },
    }
    p.stdout.write(JSON.stringify({ type: 'system', private: sensitive }) + '\n')
    p.stdout.write(
      JSON.stringify({
        type: 'control_response',
        response: { request_id: r.request_id, subtype: 'success', response: result },
      }) + '\n',
    )
  })
  const [read] = await accountUsage([claude])
  assert.equal(calls[0].p.killed, true)
  assert.deepEqual(calls[0].requests, [
    {
      type: 'control_request',
      request_id: 'quota',
      request: { subtype: 'get_usage', skip_behaviors: true },
    },
  ])
  assert.ok(calls[0].args.includes('--no-session-persistence'))
  assert.ok(!calls[0].args.includes('/usage'))
  assert.deepEqual(
    read.balances.map((b) => [b.model, b.left, b.source]),
    [
      [undefined, 50.3, '订阅额度'],
      ['opus', 0, '订阅额度'],
    ],
  )
  assert.equal(read.balances[0].reset, Date.parse(date))
  assert.ok(!JSON.stringify(read).includes(sensitive))
})
test('无套餐和超大响应不误判额度耗尽，错误信息不包含原始响应', async (t) => {
  setEnv(t, 'CLAUDE_CONFIG_DIR', 'fixture')
  const calls = mockRpc(t, (p, r, path) => {
    if (path === github.entry) return p.stdout.write('Content-Length: 9999999\r\n\r\n' + sensitive)
    p.stdout.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          request_id: r.request_id,
          subtype: 'success',
          response: { rate_limits_available: false, rate_limits: null, user: sensitive },
        },
      }) + '\n',
    )
  })
  const result = await accountUsage([claude, github])
  assert.ok(calls.every((c) => c.p.killed))
  assert.ok(result.every((r) => !r.balances.length && !exhausted(r.balances)))
  assert.ok(!JSON.stringify(result).includes(sensitive))
})
function setEnv(t, key, value) {
  const old = process.env[key]
  const set = (v) => {
    if (v === undefined) delete process.env[key]
    else process.env[key] = v
  }
  set(value)
  t.after(() => set(old))
}
function fixtureWallet(t, data) {
  setEnv(t, 'DEEPSEEK_API_KEY', requestKey)
  setEnv(t, 'DEEPSEEK_BASE_URL', 'https://api.deepseek.com/v1')
  const json = JSON.stringify({ ...data, user: sensitive })
  const api = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => json }))
  const sdk = t.mock.method(cp, 'execFile', (_exe, _args, _opts, cb) => cb(null, json))
  return { api, sdk }
}
test('Pi 和本机环境分开查询，赠款与充值不重复累计，DSH 账户未核实时仅展示', async (t) => {
  const { api, sdk } = fixtureWallet(t, {
    is_available: true,
    balance_infos: [
      { currency: 'CNY', total_balance: '9.82', granted_balance: '1', topped_up_balance: '8.82' },
      { currency: 'USD', total_balance: '0', granted_balance: '0', topped_up_balance: '0' },
    ],
  })
  const [a, b] = await accountUsage([pi, dsh])
  assert.equal(api.mock.callCount(), 1)
  const [url, options] = api.mock.calls[0].arguments
  assert.equal(url, 'https://api.deepseek.com/user/balance')
  assert.equal(options.redirect, 'error')
  assert.equal(options.method, 'GET')
  assert.equal(options.headers.Authorization, 'Bearer ' + requestKey)
  const [path, args, opts] = sdk.mock.calls[0].arguments
  assert.equal(path, exe)
  assert.ok(args[2].includes("readStoredCredential('deepseek')"))
  assert.ok(args[2].includes("redirect:'error'"))
  assert.ok(!JSON.stringify(args).includes(requestKey))
  assert.equal(opts.env.DEEPSEEK_API_KEY, undefined)
  assert.equal(opts.shell, false)
  assert.deepEqual(
    a.balances.map((b) => [b.source, b.left, b.unit]),
    [
      ['活动赠送', 1, 'CNY'],
      ['API Key', 8.82, 'CNY'],
    ],
  )
  assert.equal(relevantBalances(a.balances, pi.name, 'deepseek/deepseek-v4-flash').length, 2)
  assert.equal(relevantBalances(a.balances, pi.name, 'other/deepseek-v4-flash').length, 0)
  assert.equal(b.balances.length, 2)
  assert.ok(b.balances.every((x) => x.displayOnly))
  assert.ok(!JSON.stringify([a, b]).includes(sensitive))
})
test('已用完的官方钱包返回明确的 0，金额不一致的响应留空', async (t) => {
  fixtureWallet(t, {
    is_available: false,
    balance_infos: [
      { currency: 'CNY', total_balance: '0', granted_balance: '0', topped_up_balance: '0' },
      { currency: 'USD', total_balance: '0', granted_balance: '0', topped_up_balance: '1' },
    ],
  })
  const [r] = await accountUsage([pi])
  assert.equal(r.balances.length, 1)
  assert.equal(r.balances[0].source, 'API Key')
  assert.equal(r.balances[0].left, 0)
  assert.ok(exhausted(r.balances))
})
test('跳过自定义路径、非官方地址和未提供授权的入口', async (t) => {
  const { api, sdk } = fixtureWallet(t, {})
  const calls = mockRpc(t, () => assert.fail('unexpected command'))
  setEnv(t, 'DEEPSEEK_BASE_URL', 'https://api.deepseek.com.example.invalid')
  const results = await accountUsage([
    { ...pi, custom: true },
    dsh,
    { ...github, version: 'Demo' },
    adapter('Claude Code', join(homedir(), 'untrusted/claude.exe'), { print: 'claude' }),
    ...['Qwen Code', 'MiMo Code', 'OpenCode', 'Codex CLI'].map((name) => adapter(name, 'untrusted')),
  ])
  assert.equal(calls.length, 0)
  assert.equal(api.mock.callCount(), 0)
  assert.equal(sdk.mock.callCount(), 0)
  assert.equal(results.length, 7)
  assert.ok(results.every((r) => r.balances.length === 0))
})
