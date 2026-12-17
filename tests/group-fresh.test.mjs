import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { setImmediate, setTimeout as sleep } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'

async function until(ready) {
  const start = Date.now()
  while (!ready()) {
    if (Date.now() - start > 15_000) throw Error('group test timed out')
    await sleep(10)
  }
}

async function setup(ctx, count = 2) {
  mkdirSync('.local', { recursive: true })
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/group-fresh-')), true)
  ctx.after(() => s.close())
  const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code', 'DSH'].slice(0, count)
  const id = await s.action({
    op: 'room',
    command: {
      kind: 'create',
      cwd: s.cwd,
      title: '额度切换',
      members: names.map((name) => ({ name, role: '执行任务' })),
    },
  })
  const room = s.rooms.list.find((r) => r.id === id)
  const team = room.members.map((m) => s.thread(m.id))
  await until(() => team.every((t) => t.online))
  const calls = []
  const run = (fail) => {
    for (const [i, t] of team.entries()) {
      s.clients.get(t.id).prompt = async () => {
        calls.push(i)
        if (!i && fail) throw Error('模拟任务失败')
        s.add(t, 'answer', '模拟成功')
        return { stopReason: 'end_turn' }
      }
    }
    return s.action({
      op: 'room',
      command: {
        kind: 'task',
        id,
        task: '接力',
        target: 'all',
        choices: team.map(({ id, model }) => ({ id, model, source: '免费积分' })),
      },
    })
  }
  const update = (balances) => {
    s.book.read = async () =>
      balances.map((data, i) => ({
        name: names[i],
        status: '模拟',
        balances: [
          {
            name: names[i],
            origin: 'native',
            at: Date.now(),
            unit: '积分',
            source: '免费积分',
            plan: '测试',
            left: 1,
            total: 100,
            ...data,
          },
        ],
      }))
    return s.book.refresh(s.adapters, false)
  }
  return { s, id, room, team, calls, run, update }
}

test('失败后先等余额回查，接手优先使用临期且剩余比例更高的成员', async (ctx) => {
  const { s, room, calls, run, update, team } = await setup(ctx, 4)
  const soon = Date.now() + 300_000
  await update([{}, { left: 99, expires: soon }, {}, {}])
  let refreshed = false
  s.refreshForDispatch = () => {
    if (calls.length !== 1 || refreshed) return
    refreshed = true
    return update([
      {},
      { left: 99, expires: soon + 60_000 },
      { left: 20, expires: soon },
      { left: 70, expires: soon },
    ])
  }
  await run(true)
  const round = room.rounds[0]
  await until(() => round.state !== '执行中')
  assert.equal(round.state, '完成', round.reason)
  assert.equal(round.steps[0].actorId, team[3].id)
  assert.deepEqual(calls, [0, 3, 1, 2, 3])
})

test('读数过时的唯一备选不能接手，即使原先已经允许这一来源', async (ctx) => {
  const { s, room, calls, run, update } = await setup(ctx)
  await update([{}, {}])
  s.refreshForDispatch = () => (calls.length ? update([{}, { at: Date.now() - 360_000 }]) : undefined)
  await run(true)
  const round = room.rounds[0]
  await until(() => round.state !== '执行中')
  assert.equal(round.state, '失败')
  assert.deepEqual(calls, [0])
})

test('首位成员等待读数时可直接停止，查询完成后不会发出首条消息', async (ctx) => {
  const { s, id, room, calls, run } = await setup(ctx)
  const gate = Promise.withResolvers()
  let waiting = false
  s.refreshForDispatch = () => {
    waiting = true
    return gate.promise
  }
  const started = run(false)
  await until(() => waiting)
  await s.action({ op: 'room', command: { id, kind: 'stop' } })
  gate.resolve()
  await started
  await setImmediate()
  assert.equal(room.rounds[0].state, '已停止')
  assert.deepEqual(calls, [])
})

for (const fail of [false, true]) {
  test((fail ? '换人' : '交接') + '等待读数时停止，不再派发旧轮次', async (ctx) => {
    const { s, id, room, calls, run } = await setup(ctx)
    const gate = Promise.withResolvers()
    let waiting = false
    s.refreshForDispatch = () => {
      if (!calls.length) return
      waiting = true
      return gate.promise
    }
    await run(fail)
    await until(() => waiting)
    await s.action({ op: 'room', command: { id, kind: 'stop' } })
    gate.resolve()
    await setImmediate()
    assert.deepEqual(calls, [0])
    assert.equal(room.rounds[0].state, '已停止')
  })
}

test('队列等待读数时暂停，不能消耗排队条目或创建群任务', async (ctx) => {
  const { s, id, room, team } = await setup(ctx)
  const gate = Promise.withResolvers()
  let waiting = false
  s.refreshForDispatch = () => {
    waiting = true
    return gate.promise
  }
  const targets = team.map(({ name, model }) => ({ name, model }))
  await s.action({ op: 'enqueue', id, text: '排队', targets })
  await until(() => waiting)
  await s.action({ op: 'queue', kind: 'hold', id })
  gate.resolve()
  await setImmediate()
  assert.ok(s.outbox.view()[id].held)
  assert.equal(s.outbox.view()[id].entries.length, 1)
  assert.equal(room.rounds.length, 0)
})
