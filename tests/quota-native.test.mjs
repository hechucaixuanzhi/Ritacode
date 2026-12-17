import assert from 'node:assert/strict'
import test from 'node:test'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readNativeBalances } from '../src/quotaNative.ts'

const codex = join(homedir(), '.local/bin/codex.exe')
const agy = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), 'agy/bin/agy.exe')
const codexCLI = { name: 'Codex CLI', entry: codex, cmd: { exe: codex, print: 'codex', args: [] } }
const agyCLI = { name: 'Antigravity CLI', entry: agy, cmd: { exe: agy, args: ['acp'] } }
const secret = 'private-test-value@example.org'

// Mock at the process boundary: no CLI execution, real config, user sessions or network.
function fixture(t, run) {
  const calls = []
  t.mock.method(childProcess, 'spawn', (exe, args, options) => {
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: options.stdio[2] === 'pipe' ? new PassThrough() : null,
      exitCode: null,
      killed: false,
      kill() {
        this.killed = true
        this.emit('close', null)
      },
      finish(code = 0) {
        this.exitCode = code
        this.emit('close', code)
      },
    })
    const requests = []
    calls.push({ exe, args, options, proc, requests })
    proc.stdin.setEncoding('utf8').on('data', (chunk) => requests.push(JSON.parse(chunk)))
    queueMicrotask(() => run(proc, requests, exe))
    return proc
  })
  return calls
}
function server(proc, data) {
  proc.stdout.write(JSON.stringify({ method: 'account/updated', params: { private: secret } }) + '\n')
  proc.stdout.write('{"id":1,"res')
  proc.stdout.write('ult":{}}\r\n')
  proc.stdout.write(JSON.stringify({ id: 2, result: data }) + '\n')
}

test('Codex 查询只读额度，合并相同窗口且不记录账号或推断积分来源', async (t) => {
  const primary = { usedPercent: 100, windowDurationMins: 300, resetsAt: 1900000000 }
  const limits = {
    limitId: 'codex',
    planType: 'prolite',
    primary,
    secondary: { usedPercent: 31.2, windowDurationMins: 10080, resetsAt: 1900500000 },
    credits: { balance: '2.50', hasCredits: true, unlimited: false },
  }
  const calls = fixture(t, (p) =>
    server(p, {
      accountId: secret,
      rateLimits: limits,
      rateLimitsByLimitId: {
        codex: limits,
        spark: { ...limits, limitId: 'codex_spark', secondary: null },
      },
      rateLimitResetCredits: { availableCount: 3 },
    }),
  )
  const [read] = await readNativeBalances([codexCLI])
  assert.equal(calls.length, 1)
  const { proc, args, options, requests } = calls[0]
  assert.deepEqual(args, ['app-server', '--listen', 'stdio://'])
  assert.equal(options.shell, false)
  assert.equal(options.windowsHide, true)
  assert.equal(options.stdio[2], 'ignore')
  assert.deepEqual(
    requests.map((r) => r.method),
    ['initialize', 'initialized', 'account/rateLimits/read'],
  )
  assert.deepEqual(requests[2].params, {})
  assert.equal(proc.killed, true)
  assert.equal(read.balances.length, 4)
  assert.ok(read.balances.every((b) => b.at > 1e12 && b.origin === 'native' && b.expires === undefined))
  assert.deepEqual(
    read.balances.map((b) => [b.source, b.unit, b.left, b.reset]),
    [
      ['订阅额度', '%', 0, 1900000000000],
      ['订阅额度', '%', 68.8, 1900500000000],
      ['订阅额度', '%', 0, 1900000000000],
      ['未知', 'Credits', 2.5, undefined],
    ],
  )
  assert.ok(!JSON.stringify(read).includes(secret))
})

test('Antigravity 只取 usage 结构化区域，并保留零余额和 UTC 重置时间', async (t) => {
  const response = {
    account: secret,
    response: secret,
    command: {
      name: 'usage',
      data: {
        description: secret,
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { window: 'weekly', remaining_fraction: 0, reset_time: '2030-01-01T08:00:00+08:00' },
              { window: 'daily', remaining_fraction: 0.785 },
            ],
          },
          {
            name: secret,
            buckets: [
              { remaining_fraction: 1 },
              { remaining_fraction: null },
              { remaining_fraction: -1 },
              { remaining_fraction: 1.01 },
            ],
          },
        ],
      },
    },
  }
  const calls = fixture(t, (p) => {
    p.stdout.write(JSON.stringify(response))
    p.finish()
  })
  const [row] = await readNativeBalances([agyCLI])
  assert.deepEqual(calls[0].args, ['usage', '--json'])
  assert.equal(calls[0].requests.length, 0)
  assert.deepEqual(
    row.balances.map((b) => b.left),
    [0, 78.5, 100],
  )
  assert.equal(row.balances[0].reset, Date.parse('2030-01-01T00:00:00Z'))
  assert.match(row.balances[0].plan, /Gemini Models.*每周/)
  assert.ok(row.balances.every((b) => b.source === '未知' && b.unit === '%' && b.total === 100))
  assert.ok(!JSON.stringify(row).includes(secret))
})

test('Antigravity 地区限制仅记录固定原因，不把原生拒绝当余额耗尽，下次成功即恢复', async (t) => {
  let attempt = 0
  const calls = fixture(t, (p) => {
    if (!attempt++) {
      p.stderr.write('Error: quota failed ' + secret + ' PERMISSION_DENIED (code: 403): ')
      p.stderr.write('Your account is not eligible. It is not currently avail')
      p.stderr.write('able in your location. ' + secret)
      p.finish(1)
      return
    }
    p.stderr.write('Unrelated warning ' + secret)
    const data = { groups: [{ buckets: [{ remaining_fraction: 0.2 }] }] }
    p.stdout.write(JSON.stringify({ command: { name: 'usage', data } }))
    p.finish()
  })
  const [blocked] = await readNativeBalances([agyCLI])
  assert.equal(calls.length, 1)
  assert.deepEqual(blocked, {
    name: 'Antigravity CLI',
    status: '服务暂不支持当前地区（403）',
    balances: [],
    regionRestricted: true,
  })
  const [ok] = await readNativeBalances([agyCLI])
  assert.equal(calls.length, 2)
  assert.equal(ok.regionRestricted, undefined)
  assert.equal(ok.balances[0].left, 20)
  assert.ok(!JSON.stringify(ok).includes(secret))
})

test('Antigravity 普通 403、断网和其他登录错误不会变成地区限制或泄露原始错误', async (t) => {
  const messages = [
    'PERMISSION_DENIED (code: 403) ' + secret,
    'timeout ' + secret,
    '401 not currently available in your location ' + secret,
    'x'.repeat(65536) + 'PERMISSION_DENIED 403 not currently available in your location ' + secret,
  ]
  fixture(t, (p) => {
    p.stderr.write(messages.shift())
    p.finish(1)
  })
  for (const status of [
    '原生额度查询被拒绝（403）',
    '原生额度查询失败',
    '原生额度查询失败',
    '原生额度查询失败',
  ]) {
    const [r] = await readNativeBalances([agyCLI])
    assert.deepEqual(r, { name: 'Antigravity CLI', status, balances: [] })
  }
})

test('只允许正式入口，跳过自定义、模拟、非官方路径和额外参数', async (t) => {
  const calls = fixture(t, (p) => p.finish())
  for (const a of [
    { ...codexCLI, custom: true },
    { ...agyCLI, version: 'Demo' },
    { ...agyCLI, entry: codex },
    { ...codexCLI, cmd: { ...codexCLI.cmd, args: ['exec'] } },
    { ...codexCLI, entry: agy, cmd: { ...codexCLI.cmd, exe: agy } },
    { name: 'Kimi Code', cmd: { exe: agy } },
    { name: 'MiniMax Code', cmd: { exe: agy } },
    { name: 'Claude Code', cmd: { exe: agy } },
    { name: '豆包工作', launcherOnly: true },
    { name: 'Codex CLI', cmd: null },
  ]) {
    const [read] = await readNativeBalances([a])
    assert.equal(read.balances.length, 0)
    assert.ok(read.status)
  }
  assert.equal(calls.length, 0)
})

test('不将无效或缺失数据解释为免费额度或可用积分，识别 Codex 免费套餐', async (t) => {
  const calls = fixture(t, (p, _, exe) => {
    if (exe === codex)
      server(p, {
        rateLimits: {
          planType: 'free',
          primary: { usedPercent: 0 },
          secondary: { usedPercent: 101 },
          credits: { balance: '0', unlimited: true },
        },
      })
    else {
      p.stdout.write(JSON.stringify({ command: { name: 'other' }, response: secret }))
      p.finish()
    }
  })
  const [c, a] = await readNativeBalances([codexCLI, agyCLI, codexCLI])
  assert.equal(calls.length, 2)
  assert.equal(c.balances.length, 1)
  assert.equal(c.balances[0].source, '免费积分')
  assert.equal(c.balances[0].left, 100)
  assert.equal(a.balances.length, 0)
})

test('查询逐一执行，超时终止当前进程后继续，原生报错脱敏', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = fixture(t, (p, _, exe) => {
    if (exe === codex)
      p.stdout.write(
        JSON.stringify({ id: 1, error: { code: -32000, message: 'requires ChatGPT login ' + secret } }) +
          '\n',
      )
  })
  const request = readNativeBalances([agyCLI, codexCLI])
  assert.equal(calls.length, 1)
  t.mock.timers.tick(30001)
  const data = await request
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.proc.killed))
  assert.match(data[0].status, /超时/)
  assert.match(data[1].status, /登录/)
  assert.ok(data.every((r) => !r.balances.length))
  assert.ok(!JSON.stringify(data).includes(secret))
})

test('输出超限、非 JSON 和非零退出均不写余额', async (t) => {
  const callbacks = [
    (p) => p.stdout.write('x'.repeat(256 * 1024 + 1)),
    (p) => {
      p.stdout.write(secret)
      p.finish()
    },
    (p) => p.finish(1),
  ]
  fixture(t, (p) => callbacks.shift()(p))
  for (let i = 0; i < 3; i++) {
    const [row] = await readNativeBalances([agyCLI])
    assert.equal(row.balances.length, 0)
    assert.ok(!JSON.stringify(row).includes(secret))
    if (i === 0) assert.match(row.status, /过大/)
  }
})
