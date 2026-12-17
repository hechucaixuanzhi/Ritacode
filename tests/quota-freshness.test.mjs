import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import {
  quotaPollMs,
  dispatchAgeMs,
  nativeStale,
  relevantBalances,
  usable,
  staleFunds,
  unavailableFunds,
} from '../src/budget.ts'

const name = 'WorkBuddy',
  other = 'MiMo Code'
const row = (app, overrides = {}) => ({
  name: app,
  source: '免费积分',
  unit: '积分',
  left: 10,
  total: 30,
  origin: 'native',
  plan: '测试',
  at: Date.now(),
  ...overrides,
})
const read = (app, overrides) => ({ name: app, status: '测试', balances: [row(app, overrides)] })
function fixture(t) {
  mkdirSync('.local', { recursive: true })
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/quota-fresh-')), true)
  t.after(() => s.close())
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const book = s.book,
    apps = s.adapters.filter((a) => [name, other].includes(a.name))
  assert.equal(apps.length, 2)
  const queries = []
  book.read = async (list) => {
    queries.push(list.map((a) => a.name))
    return list.map((a) => read(a.name, { displayOnly: a.name === other }))
  }
  const poll = (age = quotaPollMs) => book.ensureFresh(apps, age)
  const balances = () => s.snapshot().budget.balances
  return { s, book, apps, queries, poll, balances }
}

test('原应用页面读数仅本次显示，定时查询不伪造更新时间，不进入调度', async (t) => {
  const { book, poll, balances } = fixture(t)
  const page = () => balances().filter((b) => b.name === 'ZCode')
  const display = row('ZCode', { displayOnly: true })
  book.rememberVisible('ZCode', [row('ZCode'), row('豆包工作', { displayOnly: true })])
  assert.deepEqual(page(), [])
  book.rememberVisible('ZCode', [display])
  await poll()
  assert.deepEqual(page(), [display])
  t.mock.timers.tick(300001)
  await poll()
  assert.equal(nativeStale(page()[0]), true)
  book.rememberVisible('ZCode', [{ ...display, at: Date.now(), left: 0 }])
  assert.equal(page().length, 1)
  assert.equal(page()[0].left, 0)
  assert.equal(
    book.snapshot([]).reads.some((r) => r.name === 'ZCode'),
    false,
  )
})

test('桌面监控结果仅在内存显示，失败不会更新原读数时间，能够从过期或耗尽恢复', async (t) => {
  const { s, book, poll, balances } = fixture(t)
  const page = () => balances().filter((b) => b.name === '豆包工作')
  const at = Date.now()
  const read = (left) => row('豆包工作', { displayOnly: true, left, plan: '获赠套餐', unit: '额度' })
  book.recordDesktop('豆包工作', { at, status: '已读取' }, [read(0)])
  assert.equal(page()[0].desktopPage, true)
  await poll()
  assert.equal(page().length, 1)
  assert.equal(page()[0].left, 0)
  assert.doesNotMatch(JSON.stringify(s.db.get('nativeBalances', [])), /获赠套餐/)
  t.mock.timers.tick(180000)
  book.recordDesktop('豆包工作', { at: Date.now(), status: '失败' }, [])
  assert.equal(page()[0].at, at)
  assert.ok(nativeStale(page()[0]))
  assert.equal(book.snapshot([]).desktop.豆包工作.at, at + 180000)
  book.recordDesktop('豆包工作', { at: Date.now(), status: '已读取' }, [read(15)])
  assert.equal(page().length, 1)
  assert.equal(page()[0].left, 15)
  assert.equal(nativeStale(page()[0]), false)
  assert.equal(usable(page()[0]), true)
  assert.deepEqual(relevantBalances(page(), '豆包工作', ''), [])
})

test('轮询每三分钟，派单最多用一分钟的快照，单独刷新不推迟其他账户', async (t) => {
  const { s, book, apps, queries, poll } = fixture(t)
  assert.equal(quotaPollMs, 180000)
  assert.equal(dispatchAgeMs, 60000)
  assert.equal(s.refreshForDispatch(), undefined)
  await poll(0)
  assert.equal(queries.length, 0)
  await Promise.all([poll(), poll(), poll(dispatchAgeMs)])
  const last = s.snapshot().budget.refreshedAt
  assert.equal(queries.length, 1)
  t.mock.timers.tick(dispatchAgeMs - 1)
  await poll(dispatchAgeMs)
  assert.equal(queries.length, 1)
  t.mock.timers.tick(1)
  await book.ensureFresh(apps, dispatchAgeMs, other)
  assert.deepEqual(queries[1], [other])
  assert.equal(s.snapshot().budget.refreshedAt, last)
  await Promise.all([poll(dispatchAgeMs), poll(dispatchAgeMs)])
  assert.equal(queries.length, 3)
  t.mock.timers.tick(quotaPollMs - 1)
  await poll()
  assert.equal(queries.length, 3)
  t.mock.timers.tick(1)
  await poll()
  assert.equal(queries.length, 4)
  t.mock.timers.setTime(last - 100)
  await poll()
  assert.equal(queries.length, 5)
})
test('到期、重置分别触发即时复查，旧时间戳不导致每次心跳重复请求', async (t) => {
  const { book, poll } = fixture(t)
  let count = 0
  const expires = Date.now() + 10_000,
    reset = expires + 10_000
  book.read = async () => {
    count++
    return [read(name, { expires }), read(other, { reset, displayOnly: true })]
  }
  await poll()
  t.mock.timers.tick(10_000)
  await Promise.all([poll(), poll(dispatchAgeMs)])
  assert.equal(count, 2)
  t.mock.timers.tick(10_000)
  await poll()
  await poll()
  assert.equal(count, 3)
})
test('更新失败保留历史时间和归零信息，重置本身不恢复额度，真实读数恢复后重新可用', async (t) => {
  const { book, poll, balances } = fixture(t)
  const start = Date.now()
  book.read = async () => [read(name), read(other, { left: 0, reset: start + 5000 })]
  await poll()
  t.mock.timers.tick(5001)
  book.read = async () => {
    throw Error('offline')
  }
  await poll()
  const old = balances().find((b) => b.name === name)
  assert.equal(old.at, start)
  assert.equal(old.left, 10)
  assert.equal(nativeStale(old), true)
  assert.equal(staleFunds(balances(), name, '', '免费积分'), true)
  assert.ok(unavailableFunds(balances(), other, '', '免费积分'))
  t.mock.timers.tick(dispatchAgeMs)
  book.read = async () => [read(name), read(other)]
  await poll(dispatchAgeMs)
  assert.ok(balances().every((b) => usable(b)))
  assert.ok(!unavailableFunds(balances(), other, '', '免费积分'))
})
test('并发调用结束后合并同账户补查，自动派单等到展示型钱包和在途查询完成', async (t) => {
  const { book, poll, queries, apps, balances } = fixture(t)
  await poll()
  const { promise, resolve: release } = Promise.withResolvers()
  const { promise: started, resolve: signal } = Promise.withResolvers()
  book.read = async (list) => {
    queries.push(list.map((a) => a.name))
    if (list.length === 2) {
      signal()
      await promise
    }
    return list.map((a) =>
      read(a.name, { left: list.length === 2 ? 10 : 3, displayOnly: a.name === other }),
    )
  }
  const full = book.refresh(apps, false)
  await started
  const a = book.afterCall(apps, other),
    b = book.afterCall(apps, other)
  const next = poll(dispatchAgeMs).then(() => balances().find((b) => b.name === other).left)
  release()
  assert.equal(await next, 3)
  await Promise.all([a, b, full])
  assert.equal(queries.length, 3)
  assert.deepEqual(queries[2], [other])
})
test('单独刷新受限入口保留其他读数和全量时间，只有成功取得新读数才解除限制', async (t) => {
  const { s, book } = fixture(t)
  const agy = 'Antigravity CLI'
  const apps = s.adapters.filter((a) => [agy, other].includes(a.name))
  const state = () => s.snapshot().agents.find((a) => a.name === agy).regionRestricted
  const start = Date.now()
  book.read = async () => [read(agy), read(other)]
  await book.refresh(apps, false)
  t.mock.timers.tick(2000)
  book.read = async (list) => {
    assert.deepEqual(
      list.map((a) => a.name),
      [agy],
    )
    return [{ name: agy, status: '服务暂不支持当前地区（403）', regionRestricted: true, balances: [] }]
  }
  await book.refreshAuthorized(apps, agy)
  assert.equal(state(), true)
  assert.equal(book.snapshot([]).refreshedAt, start)
  assert.equal(book.snapshot([]).balances.find((b) => b.name === other).at, start)
  assert.equal(book.snapshot([]).balances.find((b) => b.name === agy).stale, true)
  book.read = async () => []
  await book.refreshAuthorized(apps, agy)
  assert.equal(state(), true)
  book.read = async () => [read(agy, { left: 0 })]
  await book.refreshAuthorized(apps, agy)
  assert.equal(state(), false)
  assert.equal(book.snapshot([]).balances.find((b) => b.name === agy).left, 0)
})

test('只有超时入口在 30 秒后补查一次，重试失败不循环，也不推迟全量查询', async (t) => {
  const { book, queries, poll } = fixture(t)
  const initial = Date.now()
  book.read = async (list) => {
    queries.push(list.map((a) => a.name))
    return list.map((a) => ({
      name: a.name,
      balances: [],
      status: '测试',
      timedOut: true,
      loginRequired: a.name === other,
    }))
  }
  await poll()
  t.mock.timers.tick(29999)
  await poll()
  assert.equal(queries.length, 1)
  t.mock.timers.tick(1)
  await Promise.all([poll(), poll()])
  assert.equal(queries.length, 2)
  assert.deepEqual(queries[1], [name])
  assert.equal(book.snapshot([]).refreshedAt, initial)
  t.mock.timers.tick(quotaPollMs - 30001)
  await poll()
  assert.equal(queries.length, 2)
  t.mock.timers.tick(1)
  await poll()
  assert.equal(queries.length, 3)
  assert.equal(queries[2].length, 2)
})

test('冷启动后的调用如果跨过重置边界，立即在派单前补读', async (t) => {
  const { book, poll } = fixture(t)
  let count = 0
  const reset = Date.now() + 2_000
  book.read = async () => {
    count++
    const account = read(name, { reset })
    t.mock.timers.tick(3_000)
    return [account]
  }
  await poll()
  await poll(dispatchAgeMs)
  await poll(dispatchAgeMs)
  assert.equal(count, 2)
})

test('一个钱包更新成功不会清空同一账户另一个钱包的耗尽状态和采样时间', async (t) => {
  const { book, apps, balances } = fixture(t)
  const sub = '订阅额度'
  const at = Date.now()
  book.read = async () => [
    { ...read(name), balances: [row(name), row(name, { source: sub, unit: '%', left: 0 })] },
  ]
  await book.refresh(apps, false)
  t.mock.timers.tick(20_000)
  book.read = async () => [{ ...read(name, { left: 8 }), unreadSources: [sub] }]
  await book.afterCall(apps, name)
  await book.afterCall(apps, name)
  const old = balances().filter((b) => b.source === sub)
  assert.equal(old.length, 1)
  assert.equal(old[0].at, at)
  assert.equal(old[0].stale, true)
  assert.ok(unavailableFunds(balances(), name, '', sub))
  assert.equal(balances().find((b) => b.source === '免费积分').left, 8)
  book.read = async () => [read(name, { source: sub, unit: '%', left: 50 })]
  await book.afterCall(apps, name)
  assert.ok(!unavailableFunds(balances(), name, '', sub))
  assert.equal(balances().length, 1)
})
