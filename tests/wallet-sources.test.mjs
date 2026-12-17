import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  walletSources,
  moonshotBalances,
  kimiMemberBalances,
  minimaxBalances,
  minimaxUnavailableModels,
  qoderBalances,
  workBuddyBalances,
  workBuddyUsage,
  stepCredits,
  stepPlan,
} from '../src/walletSources.ts'

const at = Date.UTC(2026, 11, 14)
const native = { name: 'Kimi Code', installed: true, version: '', custom: false }

const wbPack = { CapacityUnit: 'credits', CycleTotalCapacity: '200.00', CycleRemainCapacity: '65.75' }
const wbSummary = {
  Packages: [wbPack],
  CreditGroups: [
    { ...wbPack, Kind: 'benefit', CycleTotalCapacity: 100, CycleRemainCapacity: 41.75 },
    { ...wbPack, Kind: 'plan_base', CycleTotalCapacity: 100, CycleRemainCapacity: 24 },
  ],
}
test('WorkBuddy reconciles split credits with summary and rejects malformed amounts', () => {
  const rows = workBuddyBalances({ code: 0, data: wbSummary })
  assert.deepEqual(
    rows.map((b) => [b.source, b.left]),
    [
      ['免费积分', 41.75],
      ['订阅额度', 24],
    ],
  )
  assert.deepEqual(workBuddyBalances({ code: 1, data: wbSummary }), [])
  assert.deepEqual(
    workBuddyBalances({ Packages: [wbPack, { ...wbPack, CycleRemainCapacity: 'oops' }] }),
    [],
  )
  assert.deepEqual(workBuddyBalances({ Packages: [{ ...wbPack, CapacityUnit: 'tokens' }] }), [])
  const fallback = workBuddyBalances({ ...wbSummary, CreditGroups: [wbSummary.CreditGroups[1]] })
  assert.equal(
    fallback.reduce((n, b) => n + b.left, 0),
    65.75,
  )
})
test('WorkBuddy reads only the three same-site usage endpoints, preserves reward expiry and excludes spent lots', async () => {
  const calls = []
  const grant = {
    CapacityUnit: 'credits',
    PackageCode: 'TCACA_code_007_nzdH5h4Nl0',
    CycleCapacityRemain: '12.75',
    CycleEndTime: '2090-10-02 23:59:59',
  }
  const request = async (url, opts) => {
    calls.push([url, opts])
    if (url.endsWith('-summary')) return Response.json({ code: 0, data: wbSummary })
    const Accounts = url.endsWith('free-packages')
      ? [
          { ...grant, CycleEndTime: '2090-10-01 23:59:59', CycleCapacityRemain: '0' },
          grant,
          { ...grant, CycleEndTime: '2090-10-03 23:59:59', CycleCapacityRemain: '29.00' },
        ]
      : [
          {
            ...grant,
            PackageCode: 'plan',
            CycleEndTime: '2090-10-30 23:59:59',
            CycleCapacityRemain: '24',
          },
        ]
    return Response.json({ code: 0, data: { Accounts } })
  }
  const { balances } = await workBuddyUsage(request)
  assert.equal(calls.length, 3)
  for (const [url, opts] of calls) {
    assert.match(
      url,
      /^https:\/\/www\.workbuddy\.cn\/billing\/meter\/get-user-resource-(?:summary|paid-packages|free-packages)$/,
    )
    assert.equal(opts.method, 'POST')
    assert.equal(opts.credentials, 'include')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers.Cookie, undefined)
    assert.equal(opts.headers.Authorization, undefined)
  }
  assert.equal(
    balances.reduce((n, b) => n + b.left, 0),
    65.75,
  )
  assert.deepEqual(
    balances.filter((b) => b.source === '免费积分').map((b) => [b.left, b.expires]),
    [
      [12.75, Date.UTC(2090, 9, 2, 16)],
      [29, Date.UTC(2090, 9, 3, 16)],
    ],
  )
  assert.equal(balances.at(-1).reset, Date.UTC(2090, 9, 30, 16))
})
test('WorkBuddy login and listing errors do not turn into zero or leak session data', async () => {
  const failed = await workBuddyUsage(async () => new Response('SECRET', { status: 401 }))
  assert.deepEqual(failed.balances, [])
  assert.match(failed.status, /登录/)
  assert.doesNotMatch(JSON.stringify(failed), /SECRET/)
  const partial = await workBuddyUsage(async (uri) => {
    if (uri.endsWith('-summary')) return Response.json({ code: 0, data: wbSummary })
    throw Error('SECRET')
  })
  assert.deepEqual(
    partial.balances.map((x) => x.left),
    [41.75, 24],
  )
  assert.doesNotMatch(JSON.stringify(partial), /SECRET/)
})

test('only explicit MiniMax upgrade restrictions are passed to model selection', () => {
  const account = {
    base_resp: { status_code: 0 },
    model_display: {
      'minimax/MiniMax-M4': { access_state: 'upgrade' },
      'minimax/DeepSeek-Flash': { access_state: 'upgrade' },
      'minimax/MiniMax-M3.1-Flash': { access_state: 'available' },
      'minimax/MiniMax-M3': { access_state: 'available' },
      'minimax/New-model': { access_state: 'unknown' },
      untrusted: { access_state: 'upgrade' },
    },
  }
  assert.deepEqual(minimaxUnavailableModels(account), ['minimax/MiniMax-M4', 'minimax/DeepSeek-Flash'])
  assert.deepEqual(minimaxUnavailableModels({ ...account, base_resp: { status_code: 401 } }), [])
})
test('Qoder wallet uses exact credits, keeps dedicated packages informational', () => {
  const data = {
    displayMode: 'qoder',
    qoderUsage: {
      userQuota: { total: 100, used: 16, expiresAt: at + 46000, unit: 'credits' },
      addOnQuota: { total: '100', remaining: 0 },
      dedicatedResourcePackages: [{ total: 30, remaining: 25, expiresAt: (at + 55000) / 1000 }],
    },
  }
  const rows = qoderBalances({ data }, at)
  assert.deepEqual(
    rows.map((x) => [x.left, x.expires, x.displayOnly]),
    [
      [84, at + 46000, false],
      [0, undefined, false],
      [25, at + 55000, true],
    ],
  )
  assert.deepEqual(qoderBalances({ data: { userQuota: { total: 0, remaining: 0 } } }), [])
})
test('Qoder usage supports a native job token but never submits a personal access token', async (t) => {
  const names = ['QODER_ENV_JOB_TOKEN', 'QODER_USAGE_TOKEN', 'QODER_PERSONAL_ACCESS_TOKEN']
  const vars = names.map((k) => [k, process.env[k]])
  for (const k of names) delete process.env[k]
  t.after(() => {
    for (const [k, v] of vars) {
      if (v == null) delete process.env[k]
      else process.env[k] = v
    }
  })
  const adapter = { ...native, name: '千问办公', entry: 'app/bin/qoderclicn.exe' }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (uri, opts) => {
    calls.push([uri, opts.headers.Authorization, opts.redirect])
    return Response.json({ qoderUsage: { userQuota: { total: 201, remaining: 70 } } })
  })
  process.env.QODER_PERSONAL_ACCESS_TOKEN = 'not-for-usage'
  assert.deepEqual((await walletSources([adapter]))[0].balances, [])
  assert.equal(calls.length, 0)
  process.env.QODER_ENV_JOB_TOKEN = 'jt-fake'
  assert.equal((await walletSources([adapter]))[0].balances[0].left, 70)
  assert.deepEqual(calls, [
    ['https://openapi.qoder.com.cn/sash/api/v2/me/usage', 'Bearer jt-fake', 'error'],
  ])
})

test('Step Plan distinguishes inactive membership from campaign funds and API keys', () => {
  const campaign = {
    total: { credit_total: 100, credit_residual: 7 },
    grants: [
      { usable_now: true, credit_residual: 5, credit_total: 10, expire_at: at + 85000 },
      { usable_now: false, credit_residual: 3, expire_at: at - 1000 },
      { usable_now: true, credit_residual: 2, credit_total: 9, expire_at: (at + 1000) / 1000 },
    ],
  }
  assert.deepEqual(
    stepCredits(campaign, at).map((b) => [b.left, b.expires]),
    [
      [2, at + 1000],
      [5, at + 85000],
    ],
  )
  assert.deepEqual(
    stepPlan({
      plan: { state: 'known', family: 'none' },
      quota: { state: 'known', allowed: false, reason: 'no_active_subscription' },
    }),
    [],
  )
  const rows = stepPlan({
    plan: { subscription: { expires_at_ms: at + 60000 } },
    quota: {
      state: 'known',
      windows: [{ name: 'five_hour', used_percent: 2, resets_at_ms: at + 6000 }],
      credit_buckets: [
        { type: 'subscription', remaining: 0, total: 123 },
        { type: 'topup', remaining: 55, total: 65 },
      ],
    },
  })
  assert.deepEqual(
    rows.map((b) => [b.left, b.expires]),
    [
      [98, at + 60000],
      [0, at + 60000],
      [55, undefined],
    ],
  )
  assert.equal(rows[0].reset, at + 6000)
  assert.equal(rows[2].source, '付费余额')
})

test('StepCode keeps sessions on their own host and skips expired logins', async (t) => {
  fakeHome(t)
  const home = join(homedir(), '.stepcode')
  mkdirSync(home)
  const expiry = Date.now() + 600000
  writeFileSync(
    join(home, 'auth.json'),
    JSON.stringify({ step: { profile: 'step_plan', access: 'fake-plan', expires: expiry } }),
  )
  writeFileSync(
    join(home, 'step-login.json'),
    JSON.stringify({ profile: 'step_plan', accessToken: 'invalid', accessExpiresAt: 0 }),
  )
  const calls = []
  t.mock.method(globalThis, 'fetch', async (uri, init) => {
    calls.push([uri, init.headers.Authorization, init.redirect])
    return Response.json({ quota: { state: 'known', reason: 'no_active_subscription' } })
  })
  const [row] = await walletSources([{ ...native, name: 'StepCode' }])
  assert.deepEqual(calls, [['https://api.stepfun.com/step_plan/v1/usage', 'Bearer fake-plan', 'error']])
  assert.deepEqual(row.balances, [])
  assert.match(row.status, /当前无有效 Step Plan/)
  assert.match(row.status, /活动积分授权已过期/)
})

test('Moonshot cash and vouchers do not add a second spendable balance', () => {
  const rows = moonshotBalances(
    { code: 0, data: { available_balance: 9.56, voucher_balance: 3, cash_balance: 6.56 } },
    at,
  )
  assert.equal(rows.length, 3)
  assert.deepEqual(
    rows.filter((b) => !b.displayOnly).map((b) => [b.source, b.left, b.modelPrefix]),
    [['API Key', 9.56, 'moonshot-cn/']],
  )
  assert.equal(rows[1].source, '活动赠送')
  assert.equal(rows[2].left, 6.56)
  assert.equal(moonshotBalances({ code: 0, data: { available_balance: -1 } }, at)[0].left, 0)
  for (const body of [
    { code: 401, data: { available_balance: 0 } },
    { code: 0, data: {} },
    { code: 0, data: { available_balance: null } },
  ])
    assert.deepEqual(moonshotBalances(body), [])
})
test('Kimi membership quota windows cannot exhaust Moonshot API models', () => {
  const rows = kimiMemberBalances(
    {
      usage: { limit: '200', remaining: '21', resetTime: '2026-12-17T12:00:00Z' },
      limits: [
        {
          window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
          detail: { limit: '100', used: '100', resetTime: at + 5000 },
        },
      ],
    },
    at,
  )
  assert.deepEqual(
    rows.map((r) => [r.left, r.total, r.modelPrefix]),
    [
      [10.5, 100, 'kimi-code/'],
      [0, 100, 'kimi-code/'],
    ],
  )
  assert.equal(rows[0].reset, Date.UTC(2026, 11, 17, 12))
  assert.equal(rows[1].reset, at + 5000)
  assert.deepEqual(kimiMemberBalances({}), [])
  assert.deepEqual(kimiMemberBalances({ usage: { limit: 1, remaining: 5 } }), [])
})
test('MiniMax keeps free and purchased separate, never assigns membership expiry to gifts', () => {
  const rows = minimaxBalances(
    {
      hasTokenPlan: true,
      summary: { expiresAtMs: at + 123000 },
      quota: {
        fiveHour: { remainingPercent: 0, resetAtMs: at + 1000 },
        weekly: { remainingPercent: 72 },
      },
    },
    {
      base_resp: { status_code: 0 },
      op_credit_summary: {
        total_remaining_amount: '9.123',
        purchased_remaining_amount: '0',
        free_remaining_amount: '9.123',
      },
    },
    at,
  )
  assert.deepEqual(
    rows.map((b) => [b.left, b.source]),
    [
      [9.123, '免费积分'],
      [0, '付费余额'],
      [0, '订阅额度'],
      [72, '订阅额度'],
    ],
  )
  assert.equal(rows[0].expires, undefined)
  assert.equal(rows[2].expires, at + 123000)
  assert.equal(rows[2].reset, at + 1000)
  assert.equal(rows[3].reset, undefined)
  assert.deepEqual(
    minimaxBalances(
      { quotaState: 'unavailable' },
      { base_resp: { status_code: 2062 }, op_credit_summary: { total_remaining_amount: 0 } },
    ),
    [],
  )
  assert.deepEqual(
    minimaxBalances(
      { hasTokenPlan: true, quota: { fiveHour: { unlimited: true, remainingPercent: 0 } } },
      {},
    ),
    [],
  )
})
test('automatic reads exclude untrusted entries, demo, missing tools, and other wallets', async () => {
  const rows = await walletSources([
    { ...native, version: 'Demo' },
    { ...native, custom: true },
    { ...native, installed: false },
    { ...native, name: 'Qwen Code' },
  ])
  assert.deepEqual(rows, [])
})
function fakeHome(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'rita-wallet-test-'))
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = process.env.USERPROFILE = tmp
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v == null) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(tmp, { recursive: true, force: true })
  })
  assert.equal(homedir(), tmp)
  const home = join(tmp, '.kimi-code')
  mkdirSync(join(home, 'credentials'), { recursive: true })
  writeFileSync(
    join(home, 'credentials', 'kimi-code.json'),
    JSON.stringify({ access_token: 'fake-member-token', refresh_token: 'never-send' }),
  )
  return (config) => writeFileSync(join(home, 'config.toml'), config)
}
test('only fixed provider hosts receive their own credentials and only balances are returned', async (t) => {
  const config = fakeHome(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (uri, init) => {
    calls.push([uri, init.headers.Authorization, init.redirect])
    return Response.json(
      uri.includes('moonshot.cn')
        ? { code: 0, data: { available_balance: 2.75, profile: 'not-for-ui' } }
        : { usage: { limit: 4, remaining: 3, token: 'fake-member-token' } },
    )
  })
  config(
    '[providers.moonshot-cn]\r\napi_key = "fake-api-key"\r\nbase_url = "https://api.moonshot.cn/v1"\r\n[providers."managed:kimi-code"]\r\nbase_url = "https://api.kimi.com/coding/v1"\r\n',
  )
  const [result] = await walletSources([native])
  assert.deepEqual(
    result.balances.map((r) => r.left),
    [2.75, 75],
  )
  assert.deepEqual(calls, [
    ['https://api.moonshot.cn/v1/users/me/balance', 'Bearer fake-api-key', 'error'],
    ['https://api.kimi.com/coding/v1/usages', 'Bearer fake-member-token', 'error'],
  ])
  assert.doesNotMatch(JSON.stringify(result), /fake-|not-for-ui|never-send/)
  config(
    '[providers.moonshot-cn]\napi_key = "fake-key"\nbase_url = "https://api.moonshot.cn.evil.invalid/v1"\n[providers.other]\nbase_url = "https://api.moonshot.cn/v1"\n',
  )
  assert.deepEqual((await walletSources([native]))[0].balances, [])
  assert.equal(calls.length, 2)
})
test('cancellation and oversized replies fail closed without exposing the response', async (t) => {
  const config = fakeHome(t)
  config('[providers.moonshot-cn]\napi_key = "fake-key"\nbase_url = "https://api.moonshot.cn/v1"\n')
  const ctl = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => ctl.signal)
  let cancelled = false
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(1024 * 1024 + 1))
          },
          cancel() {
            cancelled = true
          },
        }),
      ),
  )
  assert.deepEqual((await walletSources([native]))[0].balances, [])
  assert.ok(cancelled)
  globalThis.fetch.mock.mockImplementation(async (_, opts) => {
    ctl.abort()
    assert.ok(opts.signal.aborted)
    throw Error('fake-key')
  })
  const [result] = await walletSources([native])
  assert.deepEqual(result.balances, [])
  assert.doesNotMatch(JSON.stringify(result), /fake-key/)
})
