import test from 'node:test'
import assert from 'node:assert/strict'
import { DesktopTasks, extractAnswer, taskPrompt } from '../src/desktopTasks.ts'
import { dispatchAgeMs } from '../src/budget.ts'

const name = 'ZCode'
const other = '豆包工作'
const settle = () => new Promise((resolve) => setImmediate(resolve))
function page(at = Date.now()) {
  return ['5 小时', '每周'].map((period, i) => ({
    name,
    plan: 'GLM Coding Plan 体验卡 · ' + period,
    source: '免费积分',
    unit: '%',
    total: 100,
    left: i ? 63 : 95,
    at,
    origin: 'native',
    displayOnly: true,
    desktopPage: true,
  }))
}

// No real storage, timers, processes or UI. Each invocation is explicitly settled by the test.
function setup(t, saved = []) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16) })
  const state = {
    page: page(),
    checking: false,
    saved: structuredClone(saved),
    invocations: [],
    calls: new Map(),
    writes: [],
    checks: [],
    invalidations: [],
    reserved: 0,
    released: 0,
  }
  const service = {
    demo: false,
    root: 'mock',
    history: [],
    changed() {},
    adapter: (app) => ({
      name: app,
      installed: app === name || app === other,
      launcherOnly: true,
      version: '4',
      entry: '',
      custom: false,
      cmd: null,
    }),
    db: {
      get: (key, otherwise) => (key === 'desktopTasks' ? structuredClone(state.saved) : otherwise),
      set: (key, items) => {
        assert.equal(key, 'desktopTasks')
        state.saved = structuredClone(items)
      },
    },
    book: {
      balances: () => state.page,
      snapshot: () => ({
        desktop: { [name]: { checking: state.checking } },
        calls: [...state.calls.values()],
      }),
      desktopCall(call) {
        state.writes.push(structuredClone(call))
        state.calls.set(call.id, structuredClone(call))
      },
      recordDesktop(app, check, rows) {
        state.invalidations.push({ app, check, rows })
        if (rows?.length === 0)
          state.page = state.page.map((b) => (b.name === app ? { ...b, stale: true } : b))
      },
    },
  }
  const monitor = {
    async check(a, mode) {
      state.checks.push([a.name, mode])
      if (state.refresh) return state.refresh()
      state.page = page()
      return state.page.length
    },
    reserve(app) {
      assert.ok([name, other].includes(app))
      state.reservedName = app
      state.reserved++
      return () => {
        state.released++
      }
    },
  }
  const run = (_root, a, prompt, signal, progress, collect = false) => {
    const gate = Promise.withResolvers()
    const marker = prompt.split(' ')[0]
    state.invocations.push({ name: a.name, prompt, marker, signal, progress, collect, ...gate })
    return gate.promise
  }
  const controller = () => new DesktopTasks(service, monitor, run)
  const tasks = controller()
  t.after(() => tasks.close())
  return Object.assign(state, {
    tasks,
    controller,
    service,
    dispatch: (text = '2+3 等于几？') => tasks.dispatch(text, [name]),
  })
}

test('恢复仅读取原会话，拒绝串单并更新同一笔调用', async (t) => {
  const f = setup(t)
  const id = await f.dispatch()
  const [turn] = f.invocations
  turn.progress('sent')
  turn.reject(new Error('timeout'))
  await settle()
  assert.equal(f.calls.get(id).state, '待核实')
  const retry = f.tasks.collect(id)
  assert.equal(f.invocations[1].collect, true)
  f.invocations[1].resolve('RITA-ffffffffffffffff 6')
  await assert.rejects(retry, /未匹配/)
  assert.equal(f.calls.get(id).state, '待核实')
  const read = f.tasks.collect(id)
  assert.equal(f.invocations[2].prompt, turn.prompt)
  f.invocations[2].resolve(turn.marker + ' 5')
  await read
  assert.equal(f.calls.size, 1)
  assert.equal(f.calls.get(id).state, '成功')
  assert.equal(f.saved[0].answer, '5')
  assert.equal(f.saved[0].error, undefined)
  assert.equal(f.invocations.filter((x) => !x.collect).length, 1)
  await assert.rejects(f.tasks.collect(id), /没有可核对/)
})

test('阻止密钥进入桌面任务或本地明文记录', async (t) => {
  const f = setup(t)
  await assert.rejects(f.dispatch('API_KEY=example-do-not-send'), /密钥/)
  assert.equal(f.saved.length, 0)
  assert.equal(f.invocations.length, 0)
})

test('仅 sent 开始记账，一次派单保留同一调用 ID；正确标识回复完成并持久化', async (t) => {
  const f = setup(t)
  const readingAt = f.page[0].at
  f.page.unshift({
    ...f.page[0],
    plan: 'GLM Coding Plan 体验卡 · ZCode MCP',
    at: readingAt - 1000,
    left: 1,
  })
  const id = await f.dispatch('  2+3\n等于几？ ')
  const [turn] = f.invocations
  assert.equal(f.reserved, 1)
  assert.equal(f.checks.length, 0)
  assert.match(turn.marker, /^RITA-[a-f0-9]{16}$/)
  assert.equal(turn.prompt, taskPrompt(turn.marker, '2+3 等于几？'))
  assert.equal(f.saved[0].state, '准备发送')
  turn.progress('model GLM-5.3-Flash')
  assert.equal(f.calls.size, 0)
  turn.progress('sent')
  turn.progress('sent')
  turn.progress('model 其他模型')
  assert.equal(f.writes.length, 1)
  assert.equal(f.saved[0].state, '等待回复')
  assert.equal(f.calls.get(id).state, '进行中')
  assert.equal(f.calls.get(id).model, 'GLM-5.3-Flash')
  assert.equal(f.calls.get(id).left, 63)
  assert.equal(f.calls.get(id).balanceAt, readingAt)
  turn.resolve(turn.marker + '：5')
  await settle()
  assert.equal(f.saved[0].answer, '5')
  assert.equal(f.saved[0].state, '已完成')
  assert.equal(f.calls.size, 1)
  assert.equal(f.calls.get(id).state, '成功')
  assert.equal(f.calls.get(id).end, Date.now())
  assert.equal(f.released, 1)
  assert.equal(f.tasks.view().active, undefined)
  assert.deepEqual(
    f.invalidations.map((x) => [x.app, x.rows]),
    [[name, []]],
  )
  assert.equal(f.saved[0].marker, turn.marker)
  assert.ok(!JSON.stringify([f.saved[0].answer, f.writes]).includes(turn.marker))
  assert.deepEqual(f.controller().view().items, f.saved)
  assert.equal(f.invocations.length, 1)
})

test('两个入口都可选时只送到临期账户，不串用模型、额度、时间或下一题的回执', async (t) => {
  const f = setup(t)
  const gift = {
    name: other,
    unit: '额度',
    source: '活动赠送',
    origin: 'native',
    at: Date.now() - 3000,
    displayOnly: true,
    desktopPage: true,
  }
  f.page.push(
    { ...gift, plan: '获赠套餐', left: 7200, total: 7200, expires: Date.now() + 86400000 },
    { ...gift, plan: '赠送', left: 5388 },
  )
  const id = await f.tasks.dispatch('第一题', [name, other])
  const [first] = f.invocations
  assert.equal(first.name, other)
  assert.equal(f.reservedName, other)
  first.progress('sent')
  first.resolve(first.marker + ' 甲')
  await settle()
  assert.equal(f.calls.get(id).left, 12588)
  assert.equal(f.calls.get(id).balanceAt, gift.at)
  assert.equal(f.calls.get(id).model, '原生默认')
  assert.equal(f.invalidations[0].app, other)
  const next = await f.dispatch('第二题')
  const second = f.invocations[1]
  assert.equal(second.name, name)
  second.progress('sent')
  second.resolve(first.marker + ' 甲')
  await settle()
  assert.equal(f.calls.get(next).left, 63)
  assert.equal(f.calls.get(next).state, '待核实')
  assert.equal(f.saved[0].answer, undefined)
  assert.equal(f.saved[1].answer, '甲')
  assert.equal(f.invocations.length, 2)
  assert.equal(f.checks.length, 0)
})

test('页面在刷新时即使缓存仍新，也要等待本次结果才派单', async (t) => {
  const f = setup(t)
  f.checking = true
  const gate = Promise.withResolvers()
  f.refresh = () => gate.promise
  const pending = f.dispatch()
  assert.equal(f.checks.length, 1)
  assert.equal(f.invocations.length, 0)
  f.page[0].left = 2
  f.checking = false
  gate.resolve(2)
  const id = await pending
  const [turn] = f.invocations
  turn.progress('sent')
  assert.equal(f.calls.get(id).left, 2)
  turn.resolve(turn.marker + ' 5')
  await settle()
})

test('发送前异常或缺少 sent 的伪回执不记账，不使额度失效', async (t) => {
  const f = setup(t)
  for (const reject of [true, false]) {
    await f.dispatch()
    const turn = f.invocations.at(-1)
    if (reject) turn.reject(Error('DRAFT'))
    else turn.resolve(turn.marker + ' 5')
    await settle()
    assert.equal(f.saved[0].state, '未发送')
    assert.equal(f.saved[0].answer, undefined)
    assert.equal(f.tasks.view().active, undefined)
  }
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.invalidations, [])
  assert.equal(f.released, 2)
  assert.equal(f.invocations.length, 2)
})

test('满一分钟先检查额度，检查阶段拒绝重入，中断后忽略迟到的检查结果', async (t) => {
  const f = setup(t)
  t.mock.timers.tick(dispatchAgeMs)
  const gate = Promise.withResolvers()
  f.refresh = () => gate.promise
  const pending = f.dispatch()
  assert.deepEqual(f.checks, [[name, 'refresh']])
  await assert.rejects(f.dispatch(), /上一条/)
  f.tasks.stop(f.tasks.view().active)
  f.page = page()
  gate.resolve(2)
  await pending
  assert.equal(f.reserved, 0)
  assert.deepEqual(f.invocations, [])
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.saved, [])
})

test('刷新后仍过期、用尽或只有不完整的额度窗口时拒绝发送', async (t) => {
  const f = setup(t)
  f.refresh = () => 0
  for (const rows of [
    page(Date.now() - dispatchAgeMs),
    page().slice(0, 1),
    page().map((b) => ({ ...b, left: 0 })),
    [],
  ]) {
    f.page = rows
    await assert.rejects(f.dispatch(), /额度/)
    assert.equal(f.tasks.view().active, undefined)
  }
  assert.equal(f.checks.length, 4)
  assert.equal(f.reserved, 0)
  assert.deepEqual(f.invocations, [])
  assert.deepEqual(f.writes, [])
})

test('发送后先失效旧余额，下次检查通过才派单；失败和回显均不重发', async (t) => {
  const f = setup(t)
  for (const result of ['other', 'echo', 'empty', 'timeout']) {
    const id = await f.dispatch()
    const turn = f.invocations.at(-1)
    turn.progress('sent')
    await assert.rejects(f.dispatch(), /上一条/)
    if (result === 'timeout') turn.reject(Error('timeout'))
    else
      turn.resolve(
        result === 'echo'
          ? turn.prompt
          : result === 'empty'
            ? turn.marker
            : 'RITA-1111111111111111 错误回复',
      )
    await settle()
    assert.equal(f.saved[0].state, '待核实')
    assert.equal(f.saved[0].answer, undefined)
    assert.equal(f.calls.get(id).state, '待核实')
    assert.equal(f.released, f.invocations.length)
  }
  assert.equal(f.calls.size, 4)
  assert.equal(f.checks.length, 3)
  assert.equal(f.invocations.length, 4)
  assert.equal(f.invalidations.length, 4)
})

test('按 ID 中断，忽略旧任务的延迟事件和回执，不污染正在执行的第二条', async (t) => {
  const f = setup(t)
  const old = await f.dispatch('第一题')
  const first = f.invocations[0]
  first.progress('sent')
  f.tasks.stop('other-id')
  assert.equal(first.signal.aborted, false)
  f.tasks.stop(old)
  assert.equal(first.signal.aborted, true)
  assert.equal(f.calls.get(old).state, '已停止跟踪')
  const next = await f.dispatch('第二题')
  const second = f.invocations[1]
  assert.notEqual(second.marker, first.marker)
  first.progress('model 不应写入')
  first.progress('sent')
  first.resolve(first.marker + ' 过时答案')
  await settle()
  assert.equal(f.tasks.view().active, next)
  assert.equal(f.saved[0].state, '准备发送')
  assert.equal(f.saved[0].model, undefined)
  second.progress('sent')
  second.resolve(second.marker + ' 正确答案')
  await settle()
  assert.equal(f.saved[0].answer, '正确答案')
  assert.equal(f.saved[1].answer, undefined)
  assert.equal(f.saved[1].state, '已停止跟踪')
  assert.equal(f.invocations.length, 2)
  assert.equal(f.released, 2)
  assert.equal(f.calls.size, 2)
})

test('关闭后丢弃迟到回执，不再接受新任务或自动恢复发送', async (t) => {
  const f = setup(t)
  await f.dispatch()
  const [turn] = f.invocations
  f.tasks.close()
  assert.equal(turn.signal.aborted, true)
  turn.progress('sent')
  turn.resolve(turn.marker + ' 5')
  await settle()
  await assert.rejects(f.dispatch())
  assert.equal(f.saved[0].state, '已停止跟踪')
  assert.equal(f.writes.length, 0)
  assert.equal(f.invocations.length, 1)
})

test('重启仅恢复最近 50 条，中断未完条目，不重发、不重复记账', async (t) => {
  const saved = Array.from({ length: 54 }, (_, i) => ({
    id: String(i),
    name,
    state: i ? '已完成' : '等待回复',
    end: i || undefined,
  }))
  const f = setup(t, saved)
  assert.equal(f.saved.length, 50)
  assert.equal(f.saved[0].state, '已中断')
  assert.equal(f.saved[0].end, Date.now())
  assert.equal(f.saved[1].state, '已完成')
  assert.equal(f.saved[49].id, '49')
  assert.deepEqual(f.controller().view().items, f.saved)
  assert.equal(f.tasks.view().active, undefined)
  assert.equal(f.writes.length + f.invocations.length + f.checks.length, 0)
})

test('拒绝标识注入、命令、控制字符、不支持的入口和演示环境', async (t) => {
  const f = setup(t)
  for (const text of [
    '',
    '  ',
    '/login',
    '题目\n/logout',
    '题目\u202e',
    '文字 RITA-0123456789abcdef',
    '甲'.repeat(1101),
  ]) {
    await assert.rejects(f.dispatch(text))
  }
  for (const names of [[], [name, name], ['WorkBuddy']])
    await assert.rejects(f.tasks.dispatch('测试', names))
  f.service.demo = true
  await assert.rejects(f.dispatch())
  assert.equal(f.invocations.length + f.checks.length + f.writes.length, 0)
})

test('回复必须来自本轮，不能返回提示词、标识本身或超长内容', () => {
  const marker = 'RITA-0123456789abcdef'
  const prompt = taskPrompt(marker, '5+6')
  for (const raw of [
    prompt,
    marker,
    '无标识',
    marker + '1 旧消息',
    marker + ' RITA-1123456789abcdef 另一条消息',
    marker + ' ' + marker,
    marker + ' ' + '一'.repeat(16000),
  ])
    assert.throws(() => extractAnswer(raw, marker, prompt))
  assert.equal(extractAnswer(marker + ' 11', marker, prompt), '11')
})
