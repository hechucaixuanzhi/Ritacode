import { desktopPath } from '../src/windowsInstalls.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DesktopQuotaMonitor } from '../src/desktopQuota.ts'
import { nativeStale, quotaPollMs } from '../src/budget.ts'

const z = {
  name: 'ZCode',
  installed: true,
  version: '4.2.1',
  desktop: desktopPath('ZCode'),
  entry: '',
  launcherOnly: true,
  custom: false,
  cmd: null,
  help: '',
}
const doubao = { ...z, name: '豆包工作', desktop: 'D:/Mock/DoubaoWork/Application/DoubaoWork.exe' }
function row(a, patch = {}) {
  return {
    name: a.name,
    origin: 'native',
    displayOnly: true,
    source: '免费积分',
    plan: 'GLM Coding Plan 体验卡 · 每周',
    unit: '%',
    left: 99,
    total: 100,
    at: Date.now(),
    ...patch,
  }
}
const sample = (a, result = 'static', patch) => ({ result, rows: [row(a, patch)] })

function setup(t, read = (a) => sample(a)) {
  const timer = t.mock.timers
  timer.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16) })
  const calls = [],
    events = []
  const m = new DesktopQuotaMonitor(
    async (a, mode, signal) => {
      calls.push({ name: a.name, mode, signal, at: Date.now() })
      return read(a, mode, signal)
    },
    (name, check, rows) => events.push({ name, check, rows }),
  )
  t.after(() => m.close())
  const readings = () => events.filter((e) => e.rows?.length).flatMap((e) => e.rows)
  return { m, calls, events, readings, timer }
}

test('启动立即检查且只检查已安装的内置桌面入口', async (t) => {
  const { m, calls, events } = setup(t)
  const excluded = [
    { name: 'WorkBuddy' },
    { installed: false },
    { launcherOnly: false },
    { custom: true },
    { entry: 'extra.js' },
    { cmd: { exe: 'other', args: [] } },
    { version: 'Demo' },
  ].map((patch) => ({ ...z, ...patch }))
  await m.tick(excluded)
  for (const a of excluded) assert.equal(await m.check(a, 'refresh'), 0)
  assert.equal(events.length, 0)
  await m.tick([z, doubao])
  assert.deepEqual(
    calls.map((c) => [c.name, c.mode]),
    [
      ['ZCode', 'watch'],
      ['豆包工作', 'watch'],
    ],
  )
  for (const a of [z, doubao]) {
    const app = events.filter((e) => e.name === a.name)
    assert.equal(app[0].check.checking, true)
    assert.equal(app[0].check.at, 0)
    assert.ok(!app.at(-1).check.checking)
    assert.equal(app.at(-1).rows[0].name, a.name)
  }
})

test('同一入口自动和手动检查并发合并，另一入口独立完成', async (t) => {
  const gate = Promise.withResolvers()
  const { m, calls, readings } = setup(t, (a) => (a === z ? gate.promise : sample(a)))
  const auto = m.tick([z, doubao, z])
  const manual = [m.check(z, 'read'), m.check(z, 'refresh')]
  assert.equal(await m.check(doubao, 'read'), 1)
  assert.equal(calls.length, 2)
  assert.deepEqual(
    readings().map((x) => x.name),
    [doubao.name],
  )
  gate.resolve(sample(z))
  await auto
  assert.deepEqual(await Promise.all(manual), [1, 1])
  assert.equal(readings().length, 2)
})

test('正常读数三分钟到点检查，恢复时立即检查，系统时间回拨不长时间停滞', async (t) => {
  const { m, calls, timer } = setup(t)
  assert.equal(quotaPollMs, 180000)
  await m.tick([z])
  timer.tick(179999)
  await m.tick([z])
  assert.equal(calls.length, 1)
  timer.tick(1)
  await m.tick([z])
  assert.equal(calls.length, 2)
  timer.tick(1)
  await m.tick([z], true)
  assert.equal(calls.length, 3)
  timer.setTime(Date.now() - 60000)
  await m.tick([z])
  assert.equal(calls.length, 4)
})

test('原应用占用 30 秒重试，离线 60 秒重试，分别独立计时', async (t) => {
  const { m, timer, calls, events } = setup(t, (a) => ({
    result: a === z ? 'busy' : 'offline',
    rows: [],
  }))
  const tick = () => m.tick([z, doubao])
  await tick()
  assert.equal(events.find((e) => e.name === z.name && !e.check.checking).rows, undefined)
  assert.deepEqual(events.find((e) => e.name === doubao.name && !e.check.checking).rows, [])
  timer.tick(29999)
  await tick()
  assert.equal(calls.length, 2)
  timer.tick(1)
  await tick()
  assert.deepEqual(
    calls.map((c) => c.name),
    [z.name, doubao.name, z.name],
  )
  timer.tick(29999)
  await tick()
  assert.equal(calls.length, 3)
  timer.tick(1)
  await tick()
  assert.equal(calls.filter((c) => c.name === z.name).length, 3)
  assert.equal(calls.filter((c) => c.name === doubao.name).length, 2)
})

test('静态重复读数只更新检查时间，超过五分钟不能把旧余额刷新成新余额', async (t) => {
  const { m, timer, events, readings } = setup(t)
  await m.tick([z])
  const first = Date.now()
  for (const expired of [false, true, true]) {
    timer.tick(quotaPollMs)
    await m.tick([z])
    assert.equal(events.at(-1).check.at, Date.now())
    assert.equal(readings().length, 1)
    assert.equal(readings()[0].at, first)
    assert.equal(nativeStale(readings()[0]), expired)
  }
})

test('同一页面只调整展示顺序时不复活过时的多条读数', async (t) => {
  const plans = ['每周', '5 小时', 'ZCode MCP']
  const { m, timer, readings } = setup(t, (a) => ({
    result: 'static',
    rows: plans.map((plan) => row(a, { plan })),
  }))
  await m.tick([z])
  timer.tick(2 * quotaPollMs)
  plans.reverse()
  await m.tick([z])
  assert.equal(readings().length, 3)
  assert.ok(readings().every((r) => nativeStale(r)))
})

test('静态额度、到期提示变化或真实重新打开后可替换快照，允许余额降为零', async (t) => {
  let left = 99,
    expiresLabel = '12月22日'
  const { m, timer, readings } = setup(t, (a, mode) =>
    sample(a, mode === 'refresh' ? 'access' : 'static', { left, expiresLabel }),
  )
  await m.tick([z])
  timer.tick(100)
  left = 0
  await m.check(z, 'read')
  timer.tick(100)
  expiresLabel = '12月23日'
  await m.check(z, 'read')
  timer.tick(100)
  await m.check(z, 'refresh')
  assert.deepEqual(
    readings().map((r) => r.left),
    [99, 0, 0, 0],
  )
  assert.equal(readings()[2].expiresLabel, '12月23日')
  assert.equal(readings()[3].at, Date.now())
})

test('不完整或失败的读数不发布余额，异常内容不传出，下一轮可以恢复', async (t) => {
  let result
  const { m, events, readings } = setup(t, (a) => {
    if (result === 'throw') throw Error('原始页面错误不应透传')
    return sample(a, result)
  })
  for (result of ['partial', 'unknown', 'timeout', 'unsupported', 'throw']) {
    assert.equal(await m.check(z, 'refresh'), 0)
    assert.deepEqual(events.at(-1).rows, [])
    assert.ok(!events.at(-1).check.checking)
    assert.doesNotMatch(events.at(-1).check.status, /原始页面错误/)
  }
  assert.deepEqual(readings(), [])
  result = 'access'
  assert.equal(await m.check(z, 'refresh'), 1)
})

test('不安全、混入其他入口、时间超界及同计划读数冲突时拒绝整批', async (t) => {
  let rows = []
  const { m, readings } = setup(t, () => ({ result: 'access', rows }))
  assert.equal(await m.check(z, 'read'), 0)
  for (const invalid of [
    { name: doubao.name },
    { displayOnly: false },
    { stale: true },
    { origin: 'manual' },
    { at: Date.now() - 1 },
    { at: Date.now() + 1 },
    { at: String(Date.now()) },
    { left: NaN },
    { left: Infinity },
    { left: -1 },
    { left: 101 },
    { total: NaN },
    { left: 5, plan: '正常' },
  ]) {
    rows = [row(z, { plan: '正常' }), row(z, invalid)]
    assert.equal(await m.check(z, 'refresh'), 0, Object.keys(invalid).join(','))
  }
  assert.deepEqual(readings(), [])
})

test('刚启动即被暂停或停止时，不打开任何检查入口', async (t) => {
  const { m, calls, readings } = setup(t)
  const beforePause = m.tick([z])
  m.pause()
  await beforePause
  const beforeClose = m.check(doubao, 'read')
  m.close()
  assert.equal(await beforeClose, 0)
  assert.deepEqual(calls, [])
  assert.deepEqual(readings(), [])
})

test('暂停撤销后台检查并忽略迟到响应，手动读取继续完成', async (t) => {
  const gate = Promise.withResolvers()
  const { m, calls, readings, events } = setup(t, async (a) => {
    await gate.promise
    return sample(a)
  })
  const watch = m.tick([z])
  const manual = m.check(doubao, 'read')
  await Promise.resolve()
  m.pause()
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(calls[1].signal.aborted, false)
  gate.resolve()
  await watch
  assert.equal(await manual, 1)
  assert.deepEqual(
    readings().map((b) => b.name),
    [doubao.name],
  )
  assert.ok(!events.filter((e) => e.name === z.name).at(-1).check.checking)
  await m.tick([z], true)
  assert.equal(readings().at(-1).name, z.name)
})

test('停止后撤销全部进行中的读取，不再发布结果或接受新检查', async (t) => {
  const gate = Promise.withResolvers()
  const { m, calls, events } = setup(t, async (a) => {
    await gate.promise
    return sample(a)
  })
  const watch = m.tick([z])
  const manual = m.check(doubao, 'refresh')
  await Promise.resolve()
  m.close()
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.signal.aborted))
  const count = events.length
  gate.resolve()
  await watch
  assert.equal(await manual, 0)
  await m.tick([z, doubao], true)
  assert.equal(await m.check(z, 'read'), 0)
  assert.equal(calls.length, 2)
  assert.equal(events.length, count)
})
