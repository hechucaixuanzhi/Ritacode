import { desktopPath } from '../src/windowsInstalls.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import cp from 'node:child_process'
import fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import { walletSources, qoderBalances } from '../src/walletSources.ts'
import { usable, unavailableFunds } from '../src/budget.ts'

const entry = join(desktopPath('千问办公'), '../2.6.1-26121404/resources/bin/qoderclicn.exe')
const adapter = {
  name: '千问办公',
  entry,
  installed: true,
  cmd: { exe: entry, args: ['--acp', '--permission-mode', 'default'] },
}
const at = Date.now()
const quota = {
  userType: 'personal_professional_trial',
  usageType: 'credits',
  expiresAt: at + 90_000,
  userQuota: { unit: 'credits', total: 300, used: 18, remaining: 282, percentage: 6 },
  addOnQuota: { unit: 'credits', total: 100, used: 0, remaining: 100, detailUrl: 'sensitive-example' },
  userId: 'sensitive-example',
  upgradeUrl: 'sensitive-example',
}
function mockCli(t, response) {
  for (const k of ['QODER_ENV_JOB_TOKEN', 'QODER_USAGE_TOKEN', 'QODERCN_PERSONAL_ACCESS_TOKEN']) {
    const old = process.env[k]
    delete process.env[k]
    t.after(() => {
      if (old === undefined) delete process.env[k]
      else process.env[k] = old
    })
  }
  process.env.QODERCN_PERSONAL_ACCESS_TOKEN = 'sensitive-example'
  const requests = []
  t.mock.method(fs, 'realpath', async (f) => f)
  t.mock.method(cp, 'execFile', (exe, args, opts, cb) => {
    const stdin = new Writable({
      write(chunk, encoding, done) {
        const frame = JSON.parse(chunk.toString())
        requests.push({ exe, args, opts, frame })
        const output = response(frame)
        if (output instanceof Error) cb(output, '', 'sensitive-example')
        else cb(null, output, '')
        done()
      },
    })
    return { stdin }
  })
  return requests
}
function reply(id, data) {
  return (
    JSON.stringify({
      type: 'control_response',
      response: { request_id: id, subtype: 'success', response: data },
    }) + '\n'
  )
}

test('千问办公仅发一次 SDK 用量控制帧，按请求 ID 匹配，不保存身份、链接和模型消耗', async (t) => {
  const sent = mockCli(
    t,
    ({ request_id }) =>
      reply('wrong', { usage: { ...quota, userQuota: { remaining: 1 } } }) +
      reply(request_id, { usage: quota, session: { total_credits: 555 } }),
  )
  const reads = await walletSources([adapter, adapter])
  assert.equal(sent.length, 1)
  assert.equal(reads.length, 1)
  const [{ exe, args, opts, frame }] = sent
  assert.equal(exe, entry)
  assert.equal(opts.cwd, dirname(entry))
  assert.equal(opts.windowsHide, true)
  assert.equal(opts.shell, false)
  assert.ok(opts.timeout > 0 && opts.timeout <= 9500)
  assert.ok(opts.maxBuffer <= 256 * 1024)
  assert.equal(opts.env.QODERCN_PERSONAL_ACCESS_TOKEN, undefined)
  assert.ok(args.includes('--strict-mcp-config'))
  assert.ok(args.includes('--no-session-persistence'))
  assert.equal(args[args.indexOf('--tools') + 1], '')
  assert.deepEqual(frame, {
    type: 'control_request',
    request_id: frame.request_id,
    request: { type: 'get_usage_info', subtype: 'get_usage_info' },
  })
  assert.deepEqual(
    reads[0].balances.map((b) => [b.left, b.total, b.source, b.expires]),
    [
      [282, 300, '免费积分', quota.expiresAt],
      [100, 100, '未知', undefined],
    ],
  )
  assert.doesNotMatch(JSON.stringify(reads), /sensitive-example|total_credits/)
})

test('千问办公只接受内置官方路径与已知 ACP 入口，拒绝重定向、自定义路径和演示入口', async (t) => {
  const sent = mockCli(t, () => {
    throw Error('must not start')
  })
  for (const other of [
    { ...adapter, custom: true },
    { ...adapter, launcherOnly: true },
    { ...adapter, version: 'Demo' },
    { ...adapter, cmd: { ...adapter.cmd, node: true } },
    { ...adapter, cmd: { ...adapter.cmd, args: ['--print'] } },
    { ...adapter, cmd: { ...adapter.cmd, exe: 'qoderclicn.exe' } },
    {
      ...adapter,
      entry: 'D:/fake/qoderclicn.exe',
      cmd: { ...adapter.cmd, exe: 'D:/fake/qoderclicn.exe' },
    },
  ])
    assert.equal((await walletSources([other])).flatMap((r) => r.balances).length, 0)
  fs.realpath.mock.mockImplementation(async () => 'D:/fake/qoderclicn.exe')
  assert.deepEqual((await walletSources([adapter]))[0].balances, [])
  assert.equal(sent.length, 0)
})

test('用量控制帧缺失、超时、错误、仅会话消费均不能当作账户余额，错误信息不外泄', async (t) => {
  const queue = [
    () => new Error('sensitive-example'),
    () => 'malformed sensitive-example',
    () => reply('unrelated', { usage: quota }),
    (id) => reply(id, { usage_error: 'sensitive-example', usage: quota }),
    (id) => reply(id, { session: { total_credits: 555 } }),
  ]
  mockCli(t, ({ request_id }) => queue.shift()(request_id))
  while (queue.length) {
    const [r] = await walletSources([adapter])
    assert.deepEqual(r.balances, [])
    assert.doesNotMatch(JSON.stringify(r), /sensitive-example/)
  }
})

test('试用到期不套用到附加包，组织资源包按 cap 计算，受限包不能参与派单', () => {
  const rows = qoderBalances(
    {
      ...quota,
      orgResourcePackage: { cap: 200, used: 30, available: false },
      dedicatedResourcePackages: [{ total: 99, used: 20, expiresAt: at + 10000 }],
    },
    at,
  )
  assert.equal(usable(rows[0], quota.expiresAt), false)
  assert.equal(usable(rows[1], quota.expiresAt), true)
  assert.deepEqual(
    rows.slice(2).map((b) => [b.left, b.total, b.displayOnly, b.expires]),
    [
      [170, 200, true, undefined],
      [79, 99, true, at + 10000],
    ],
  )
  assert.deepEqual(qoderBalances({ ...quota, usageType: 'tokens' }), [])
  const expired = qoderBalances({ ...quota, isQuotaExceeded: true }, at)
  assert.ok(expired.every((b) => !usable(b, at)))
  const zero = qoderBalances({ ...quota, userQuota: { total: 300, remaining: 0 } }, at)
  assert.equal(unavailableFunds(zero, adapter.name, 'auto', '免费积分'), true)
  assert.equal(unavailableFunds(zero, adapter.name, 'auto', '原生默认'), false)
})
