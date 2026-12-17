import { desktopPath } from '../src/windowsInstalls.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { relevantBalances } from '../src/budget.ts'
import { zcodeQuota } from '../src/zcodeQuota.ts'
import { accountUsage } from '../src/accountUsage.ts'
import { walletSources } from '../src/walletSources.ts'

const desktop = {
  name: 'ZCode',
  desktop: desktopPath('ZCode'),
  installed: true,
  launcherOnly: true,
  custom: false,
  version: '',
  cmd: null,
  entry: '',
}
const key = 'fixture.quota-only'
const five = { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 100 }
const week = { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 0 }
const tools = { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 22.5 }
const payload = (...limits) => ({ code: 200, success: true, data: { limits, level: 'lite' } })

function mock(t, reply) {
  const prior = process.env
  process.env = {
    RITACODE_ZCODE_CN_PLAN_KEY: key,
    ZCODE_BIGMODEL_USAGE_API_KEY: 'unrelated.other',
    BIGMODEL_USAGE_API_KEY: 'unrelated.other',
    ZCODE_BIGMODEL_USAGE_QUOTA_URL: 'https://example.invalid/usage',
    RITACODE_ZCODE_GLOBAL_PLAN_KEY: 'unrelated.other',
  }
  t.after(() => {
    process.env = prior
  })
  return t.mock.method(globalThis, 'fetch', async () => reply())
}

test('全量查询时 ZCode 仅有一份结果，旧入口提示不能覆盖编程套餐读数', async (t) => {
  const request = mock(t, () => Response.json(payload(week)))
  const sources = await Promise.all([walletSources([desktop]), accountUsage([desktop])])
  const matching = sources.flat().filter((r) => r.name === 'ZCode')
  assert.equal(matching.length, 1)
  assert.equal(matching[0].balances[0].left, 100)
  assert.equal(request.mock.callCount(), 1)
})

test('ZCode 仅向固定国内用量地址发起只读请求，各窗口独立、按已用比例换算、只显示', async (t) => {
  const reset = Date.now() + 300_000
  const request = mock(t, () =>
    Response.json(payload(week, { ...five, nextResetTime: reset }, tools, { type: 'UNKNOWN' })),
  )
  const { balances, status } = await zcodeQuota(desktop)
  assert.equal(request.mock.callCount(), 1)
  const [target, options] = request.mock.calls[0].arguments
  assert.equal(target, 'https://bigmodel.cn/api/monitor/usage/quota/limit')
  assert.equal(options.method, 'GET')
  assert.deepEqual(options.headers, { Authorization: key, Accept: 'application/json' })
  assert.equal(options.body, undefined)
  assert.equal(options.redirect, 'error')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.cache, 'no-store')
  assert.ok(options.signal instanceof AbortSignal)
  assert.match(status, /仅供查看/)
  assert.deepEqual(
    balances.map((b) => [b.left, b.reset]),
    [
      [100, undefined],
      [0, reset],
      [77.5, undefined],
    ],
  )
  assert.match(balances[0].plan, /每周/)
  assert.match(balances[1].plan, /5 小时/)
  assert.match(balances[2].plan, /工具调用/)
  assert.ok(
    balances.every(
      (b) =>
        b.origin === 'native' &&
        b.name === 'ZCode' &&
        b.source === '订阅额度' &&
        b.unit === '%' &&
        b.total === 100 &&
        b.displayOnly &&
        !b.expires,
    ),
  )
  assert.deepEqual(relevantBalances(balances, 'ZCode', 'glm-5.3-flash'), [])
  assert.ok(!JSON.stringify(balances).includes(key))
})

test('仅限已安装的固定 ZCode，缺少专用密钥不读取桌面登录或其他密钥', async (t) => {
  const request = mock(t, () => Response.json(payload(five)))
  for (const changes of [
    { name: 'OpenCode' },
    { desktop: 'C:/tmp/ZCode.exe' },
    { entry: 'other' },
    { cmd: {} },
    { launcherOnly: false },
    { installed: false },
    { custom: true },
    { version: 'Demo' },
  ])
    assert.deepEqual((await zcodeQuota({ ...desktop, ...changes })).balances, [])
  for (const value of ['', '   ', 'Bearer a.b', 'a.b.c', 'a.b\nInjected:c']) {
    process.env.RITACODE_ZCODE_CN_PLAN_KEY = value
    const result = await zcodeQuota(desktop)
    assert.deepEqual(result.balances, [])
    assert.match(result.status, /下方读取当前额度页/)
  }
  delete process.env.RITACODE_ZCODE_CN_PLAN_KEY
  assert.deepEqual((await zcodeQuota(desktop)).balances, [])
  assert.equal(request.mock.callCount(), 0)
})

test('体验版、团队、重复或异常读数均不伪造额度，响应与异常不泄漏', async (t) => {
  let respond
  mock(t, () => respond())
  const invalid = [null, '50', -1, 101].map((percentage) => payload({ ...five, percentage }))
  for (const data of [
    ...invalid,
    { ...payload(five), success: false },
    { ...payload(five), code: 401 },
    { code: 200, data: { level: 'team', limits: [five] } },
    { code: 200, data: { level: 'start', limits: [week] } },
    { code: 200, data: { balances: [{ remaining_units: 1 }] } },
    payload(five, five),
    payload({ ...five, nextResetTime: 1 }),
    payload({ ...five, number: 8 }),
  ]) {
    respond = () => Response.json({ ...data, msg: key })
    const result = await zcodeQuota(desktop)
    assert.deepEqual(result.balances, [])
    assert.ok(!result.status.includes(key))
    assert.match(result.status, /下方读取当前额度页/)
  }
  for (const failure of [
    () => new Response(key, { status: 403 }),
    () => new Response(key, { status: 302 }),
    () => new Response(key),
    () => {
      throw Error(key)
    },
  ]) {
    respond = failure
    const result = await zcodeQuota(desktop)
    assert.deepEqual(result.balances, [])
    assert.ok(!result.status.includes(key))
  }
})
