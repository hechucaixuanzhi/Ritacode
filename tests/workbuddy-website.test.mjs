import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { transformSync } from 'esbuild'
import * as funds from '../src/budget.ts'
import * as wallets from '../src/walletSources.ts'
import * as desktopRouting from '../src/desktopRouting.ts'
import * as crypto from 'node:crypto'

// Keep Electron, the account store and all network calls out of this test.
function source(file, imports) {
  const ts = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  const { code } = transformSync(ts, { loader: 'ts', format: 'cjs', target: 'node24' })
  const mod = { exports: {} }
  new Function('module', 'require', code)(mod, (id) => {
    assert.ok(Object.hasOwn(imports, id), id)
    return imports[id]
  })
  return mod.exports
}
const { BudgetBook } = source('budgetBook.ts', {
  'node:crypto': crypto,
  './budget.ts': funds,
  './desktopRouting.ts': desktopRouting,
  './walletSources.ts': wallets,
  './accountUsage.ts': {},
  './quotaNative.ts': {},
})
const name = 'WorkBuddy'
const flag = 'workBuddyWallet'
const pack = (left) => ({
  CapacityUnit: 'credits',
  Kind: 'benefit',
  CycleRemainCapacity: left,
  CycleTotalCapacity: left,
})
const summary = (left) => Response.json({ code: 0, data: { Packages: [pack(left)] } })

function fixture(store = new Map()) {
  const db = {
    db: { exec() {}, prepare: () => ({ all: () => [] }) },
    get: (key, fallback) => store.get(key) ?? fallback,
    set: (key, value) => store.set(key, value),
  }
  const calls = []
  const targets = []
  const adapters = [{ name }, { name: 'MiniMax Code' }]
  const book = new BudgetBook(
    db,
    () => {},
    async (list) => {
      targets.push(list.map((a) => a.name))
      return list.map((a) => ({ name: a.name, status: 'cli', balances: [] }))
    },
  )
  let window
  class BrowserWindow extends EventEmitter {
    constructor() {
      super()
      window = this
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
    }
    async loadURL() {
      if (partition.openError) throw Object.assign(new Error(), { code: partition.openError })
    }
    isDestroyed() {
      return !!this.destroyed
    }
    destroy() {
      this.destroyed = true
      this.emit('closed')
    }
  }
  const partition = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    async clearStorageData() {},
    async clearCache() {},
    async fetch(url, options) {
      calls.push({ url, options })
      if (url.endsWith('summary')) return this.summary()
      return Response.json({ code: 0, data: { Accounts: [] } })
    },
    summary: () => summary(7),
  }
  const { workBuddyWeb, readWorkBuddySite } = source('workBuddyWeb.ts', {
    './walletSources.ts': wallets,
    electron: { BrowserWindow, session: { fromPartition: () => partition } },
  })
  const action = workBuddyWeb({ book, db, adapters }, (session, signal) =>
    wallets.workBuddyUsage((url, init) => {
      signal.throwIfAborted()
      return session.fetch(url, { ...init, signal })
    }),
  )
  return {
    readWorkBuddySite,
    book,
    calls,
    targets,
    partition,
    store,
    get window() {
      return window
    },
    open: () => action({}, false),
    close: () => window.destroy(),
    disconnect: () => action({}, true),
    refresh: () => book.refresh(adapters, false),
    view: () => book.snapshot([]),
  }
}

const usagePage = 'https://www.workbuddy.cn/profile/plans-usage'
test('真实读取路径只在 WorkBuddy 用量页的独立环境查询三种额度，站外和取消时停用', async () => {
  const f = fixture()
  await f.open()
  loadPage(f, usagePage)
  await tick()
  const requests = []
  const web = f.window.webContents
  web.executeJavaScriptInIsolatedWorld = async (world, [{ code }]) => {
    assert.equal(world, 1024)
    const request = async (path, options) => {
      requests.push(path)
      assert.equal(options.mode, 'same-origin')
      assert.equal(options.credentials, 'same-origin')
      assert.equal(options.redirect, 'error')
      assert.equal(options.method, 'POST')
      return path.endsWith('summary') ? summary(9) : Response.json({ code: 0, data: { Accounts: [] } })
    }
    return new Function('location', 'fetch', 'return ' + code)(new URL(web.getURL()), request)
  }
  const c = new AbortController()
  const read = () => f.readWorkBuddySite(f.partition, c.signal, f.window)
  const r = await read()
  assert.equal(r.balances[0].left, 9)
  assert.deepEqual(
    requests,
    ['summary', 'free-packages', 'paid-packages'].map((s) => '/billing/meter/get-user-resource-' + s),
  )
  web.getURL = () => usagePage + '.invalid'
  assert.equal((await read()).balances.length, 0)
  web.getURL = () => usagePage
  c.abort()
  assert.equal((await read()).balances.length, 0)
  assert.equal(requests.length, 3)
})

test('空的专属额度不掩盖真实套餐，免费基础包提供重置时间，奖励分批单列到期', async () => {
  const group = (Kind, total, left) => ({ ...pack(left), Kind, CycleTotalCapacity: total })
  const groups = [
    group('plan_base', 500, 500),
    group('plan_bonus', 0, 0),
    group('addon', 0, 0),
    group('benefit', 100, 48.43000002),
    group('model_exclusive', 0, 0),
  ]
  const body = {
    Packages: [group(undefined, 600, 548.43000002)],
    CreditGroups: groups,
    IsPaidUser: false,
  }
  const result = await wallets.workBuddyUsage(async (url) => {
    if (url.endsWith('summary')) return Response.json({ code: 0, data: body })
    const items = [
      {
        CapacityUnit: 'credits',
        PackageCode: 'TCACA_code_007_nzdH5h4Nl0',
        CycleCapacitySizePrecise: '100',
        CycleCapacityRemainPrecise: '48.43000002',
        CycleEndTime: '2090-12-17 23:14:56',
        Status: 0,
      },
      {
        CapacityUnit: 'credits',
        PackageCode: 'base',
        CycleCapacitySize: 500,
        CycleCapacityRemain: 500,
        CycleEndTime: '2090-12-31 23:59:59',
        Status: 0,
      },
    ]
    return Response.json({ code: 0, data: { Accounts: url.endsWith('free-packages') ? items : [] } })
  })
  assert.deepEqual(
    result.balances.map((b) => [b.plan, b.source, b.left, b.total]),
    [
      ['平台赠送', '免费积分', 48.43000002, 100],
      ['套餐积分', '免费积分', 500, 500],
      ['购买积分', '付费余额', 0, 0],
    ],
  )
  assert.equal(result.balances[0].expires, Date.parse('2090-12-17T23:14:57+08:00'))
  assert.equal(result.balances[1].reset, Date.parse('2091-01-01T00:00:00+08:00'))
  groups.at(-1).CycleTotalCapacity = 10
  assert.equal(wallets.workBuddyBalances(body).length, 1)
})
function loadPage(f, url) {
  const web = f.window.webContents
  web.getURL = () => url
  web.emit('did-finish-load')
}

test('用量页加载即核验，重复导航和关闭窗口不会重复读取或清除已同步的余额', async () => {
  const f = fixture()
  await f.open()
  loadPage(f, usagePage)
  assert.equal(f.view().workBuddyLinked, false)
  await tick()
  assert.equal(f.view().workBuddyLinked, true)
  assert.equal(f.view().balances[0].left, 7)
  assert.equal(f.store.get(flag), 'verified-v1')
  const web = f.window.webContents
  web.emit('did-navigate-in-page', {}, usagePage + '#history', true)
  loadPage(f, usagePage + '?tab=usage')
  f.close()
  await tick()
  assert.deepEqual(f.targets, [[name]])
  assert.equal(f.view().workBuddyLinked, true)
  assert.equal(f.view().balances[0].left, 7)
})

test('登录后站内导航到用量页才触发，忽略子框架和相似路径，核验未成功时关闭可补查一次', async () => {
  const f = fixture()
  f.partition.openError = 'ERR_ABORTED'
  await f.open()
  const web = f.window.webContents
  loadPage(f, 'https://www.workbuddy.cn/login/')
  web.emit('did-navigate-in-page', {}, usagePage, false)
  web.emit('did-navigate-in-page', {}, usagePage + '-test', true)
  web.emit('did-navigate-in-page', {}, 'https://test.workbuddy.cn/profile/plans-usage', true)
  await tick()
  assert.equal(f.calls.length, 0)
  f.partition.summary = () => new Response('', { status: 401 })
  web.emit('did-navigate-in-page', {}, usagePage + '/?from=login', true)
  await tick()
  assert.equal(f.calls.length, 1)
  assert.equal(f.view().workBuddyLinked, false)
  await f.refresh()
  assert.equal(f.calls.length, 1)
  f.partition.summary = () => summary(55)
  f.close()
  await tick()
  assert.equal(f.view().balances[0].left, 55)
})

test('跳回登录页会中止旧读取，旧账号迟到的结果不能覆盖新账号', async () => {
  const f = fixture()
  const gate = Promise.withResolvers()
  f.partition.summary = () => gate.promise
  await f.open()
  loadPage(f, usagePage)
  await tick()
  assert.equal(f.calls.length, 1)
  const web = f.window.webContents
  web.emit('did-start-navigation', { isMainFrame: true, url: 'https://www.workbuddy.cn/login' })
  assert.equal(f.calls[0].options.signal.aborted, true)
  assert.equal(f.view().workBuddyLinked, false)
  f.partition.summary = () => summary(44)
  web.emit('did-navigate-in-page', {}, usagePage, true)
  gate.resolve(summary(23))
  await tick()
  assert.equal(f.view().balances[0].left, 44)
  assert.equal(f.calls.length, 4)
  web.emit('did-navigate-in-page', {}, 'https://www.workbuddy.cn/login/', true)
  assert.deepEqual(f.view().balances, [])
  assert.equal(f.store.get(flag), 'pending-v1')
})

test('自动核验未完成就关闭只等待同一查询，断开后不会触发补查', async () => {
  for (const disconnect of [false, true]) {
    const f = fixture()
    const gate = Promise.withResolvers()
    f.partition.summary = () => gate.promise
    await f.open()
    loadPage(f, usagePage)
    await tick()
    assert.equal(f.calls.length, 1)
    f.close()
    if (disconnect) await f.disconnect()
    gate.resolve(summary(41))
    await tick()
    assert.equal(f.calls.length, disconnect ? 1 : 3)
    assert.equal(f.view().workBuddyLinked, !disconnect)
    assert.equal(f.store.get(flag), disconnect ? false : 'verified-v1')
  }
})

test('WorkBuddy 登录跳转中止初始加载时保留窗口，官网载入且用户关闭后再核验', async () => {
  const f = fixture()
  f.partition.openError = 'ERR_ABORTED'
  await f.open()
  assert.equal(f.window.isDestroyed(), false)
  f.window.webContents.getURL = () => 'https://www.workbuddy.cn/login/'
  f.window.webContents.emit('did-finish-load')
  assert.equal(f.calls.length, 0)
  assert.equal(f.view().workBuddyLinked, false)
  f.close()
  await tick()
  assert.equal(f.view().workBuddyLinked, true)
  const early = fixture()
  early.partition.openError = 'ERR_ABORTED'
  await early.open()
  early.close()
  await tick()
  assert.equal(early.calls.length, 0)
  const failed = fixture()
  failed.partition.openError = 'ERR_NAME_NOT_RESOLVED'
  await assert.rejects(failed.open(), /未能打开/)
  assert.equal(failed.window.isDestroyed(), true)
  assert.equal(failed.calls.length, 0)
})

test('an old opened-window flag or expired login never authorizes automatic balance reads', async () => {
  const f = fixture(new Map([[flag, true]]))
  await f.refresh()
  assert.equal(f.view().workBuddyLinked, false)
  assert.equal(f.view().workBuddyPending, true)
  assert.equal(f.calls.length, 0)
  f.partition.summary = () => new Response('denied', { status: 401 })
  await f.open()
  assert.equal(f.calls.length, 0)
  f.close()
  await tick()
  assert.equal(f.view().workBuddyLinked, false)
  assert.equal(f.view().workBuddyPending, true)
  assert.match(f.view().reads.find((r) => r.name === name).status, /登录/)
  await f.refresh()
  assert.equal(f.calls.length, 1)
  const restarted = fixture(f.store)
  await restarted.refresh()
  assert.equal(restarted.calls.length, 0)
  await restarted.disconnect()
  assert.equal(restarted.view().workBuddyPending, false)
})

test('first verification follows any in-flight refresh, reads only WorkBuddy, accepts an explicit zero', async () => {
  const f = fixture()
  const gate = Promise.withResolvers()
  const previous = f.book.read
  f.book.read = async (list) => {
    await gate.promise
    return previous(list)
  }
  const other = f.refresh()
  await f.open()
  f.partition.summary = () => summary(0)
  f.close()
  assert.equal(f.view().workBuddyLinked, false)
  gate.resolve()
  await other
  await tick()
  assert.deepEqual(f.targets, [[name, 'MiniMax Code'], [name]])
  assert.equal(f.view().workBuddyLinked, true)
  assert.equal(f.view().workBuddyPending, false)
  assert.equal(f.view().balances[0].left, 0)
  assert.ok(funds.unavailableFunds(f.view().balances, name, 'hy4flash-free', '原生默认'))
  const restarted = fixture(f.store)
  await restarted.refresh()
  assert.equal(restarted.view().workBuddyLinked, true)
  assert.equal(restarted.view().balances[0].left, 7)
  assert.ok(!funds.unavailableFunds(restarted.view().balances, name, 'hy4flash-free', '原生默认'))
  restarted.partition.summary = () => new Response('', { status: 403 })
  await restarted.refresh()
  assert.equal(restarted.view().workBuddyLinked, false)
  assert.equal(restarted.view().workBuddyPending, true)
  assert.deepEqual(restarted.view().balances, [])
  const before = restarted.calls.length
  await restarted.refresh()
  assert.equal(restarted.calls.length, before)
})

test('revocation aborts a pending website read and ignores its late response', async () => {
  const f = fixture()
  const gate = Promise.withResolvers()
  f.partition.summary = () => gate.promise
  await f.open()
  f.close()
  await tick()
  assert.equal(f.calls.length, 1)
  await f.disconnect()
  assert.ok(f.calls[0].options.signal.aborted)
  gate.resolve(summary(22))
  await tick()
  assert.equal(f.calls.length, 1)
  assert.equal(f.view().workBuddyLinked, false)
  assert.equal(f.view().workBuddyPending, false)
  assert.deepEqual(f.view().balances, [])
  assert.equal(f.store.get(flag), false)
})

test('failed cleanup drops balances immediately and prevents reopening until cleared', async () => {
  const f = fixture()
  await f.open()
  f.close()
  await tick()
  assert.equal(f.view().balances[0].left, 7)
  const gate = Promise.withResolvers()
  f.partition.clearStorageData = () => gate.promise
  const cleanup = f.disconnect()
  assert.deepEqual(f.view().balances, [])
  await assert.rejects(f.open(), /正在断开/)
  gate.reject(Error('unavailable'))
  await assert.rejects(cleanup, /再次断开/)
  const restarted = fixture(f.store)
  await restarted.refresh()
  assert.equal(restarted.calls.length, 0)
  await assert.rejects(restarted.open(), /再次断开/)
  await restarted.disconnect()
  assert.equal(restarted.view().workBuddyPending, false)
})

test('empty data stays unknown, split zeros are valid and larger near-expiry grants are chosen first', () => {
  assert.deepEqual(wallets.workBuddyBalances({ Packages: [] }), [])
  assert.deepEqual(wallets.workBuddyBalances({ Packages: [pack(null)] }), [])
  const rows = wallets.workBuddyBalances({ Packages: [pack(0)], CreditGroups: [pack(0)] })
  assert.equal(rows[0].left, 0)
  const later = { ...rows[0], left: 2, expires: Date.now() + 600000 }
  const earlier = { ...rows[0], left: 9, expires: Date.now() + 300000 }
  const expired = { ...rows[0], left: 1, expires: Date.now() - 1000 }
  assert.equal(
    funds.matchBalance([later, expired, earlier], name, 'hy4flash', '免费积分', '到期与成本优先'),
    earlier,
  )
})
