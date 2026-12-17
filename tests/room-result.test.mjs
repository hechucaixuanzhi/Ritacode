import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { Store } from '../src/store.ts'
import { roomRevision, resultKey, appendKey } from '../src/roomResult.ts'

function setup(ctx) {
  mkdirSync('.local', { recursive: true })
  const store = new Store(mkdtempSync(resolve('.local/result-test-')))
  ctx.after(() => store.close())
  const step = { id: 'member', state: '已停止', from: 0, end: 1 }
  const round = { at: 1, state: '已停止', task: '续接', steps: [step] }
  const room = { id: 'room', members: [{ id: 'member', role: '检查' }], rounds: [round] }
  const thread = {
    id: 'member',
    roomId: room.id,
    name: 'OpenCode',
    at: 1,
    items: [{ kind: 'user', value: '续接', at: 1 }],
    session: 'old',
    model: 'model',
    title: '标题',
    access: 'ask',
  }
  store.save(thread)
  store.set('botRooms', [room])
  const addition = {
    id: thread.id,
    items: [{ kind: 'answer', value: '完成', at: 2 }],
    at: 2,
    session: 'next',
    load: true,
    model: 'model',
  }
  const result = {
    roomId: room.id,
    before: roomRevision(room, [thread]),
    round: { ...round, state: '完成', steps: [{ ...step, state: '完成', end: 2 }] },
    additions: [addition],
  }
  store.set(resultKey, result)
  return { store, thread, room, result }
}
test('offline result attaches once to original round after the previous writer exits, preserving title and access', (ctx) => {
  const { store, thread } = setup(ctx)
  store.save({ ...thread, online: false, state: '已断开', title: '新标题', access: 'deny' })
  for (let i = 0; i < 2; i++) {
    const [saved] = store.load()
    assert.equal(saved.title, '新标题')
    assert.equal(saved.access, 'deny')
    assert.equal(saved.items.length, 2)
    assert.equal(saved.session, 'next')
    assert.equal(saved.items[1].value, '完成')
    assert.equal(store.get('botRooms', [])[0].rounds[0].state, '完成')
    assert.equal(store.get(resultKey, null), null)
  }
})
test('a changed room, additional message, or mismatched transcript offset never gets overwritten', (ctx) => {
  for (const kind of ['room', 'message', 'offset', 'duplicate']) {
    const { store, thread, room, result } = setup(ctx)
    if (kind === 'room') room.rounds[0].task = '已重写'
    if (kind === 'message') thread.items.push({ kind: 'user', at: 3, value: '新的需求' })
    if (kind === 'offset') result.round.steps[0].end = 7
    if (kind === 'duplicate') result.additions.push(result.additions[0])
    store.set('botRooms', [room])
    store.save(thread)
    store.set(resultKey, result)
    const [saved] = store.load()
    assert.deepEqual(saved.items, thread.items)
    assert.deepEqual(store.get('botRooms', []), [room])
    assert.ok(store.get(resultKey, null))
  }
})

function staged(ctx) {
  const { store, thread, room, result } = setup(ctx)
  const other = {
    ...thread,
    id: 'other',
    name: 'MiMo Code',
    session: 'local',
    load: true,
    model: 'local-model',
  }
  room.members.push({ id: other.id, role: '补充' })
  store.set('botRooms', [room])
  store.save(other)
  result.before = roomRevision(room, [thread, other])
  store.set(resultKey, result)
  const updated = {
    ...thread,
    ...result.additions[0],
    items: thread.items.concat(result.additions[0].items),
  }
  const merged = { ...room, rounds: [result.round] }
  const message = (kind, value, at) => ({ kind, value, at })
  const append = {
    roomId: room.id,
    before: roomRevision(merged, [updated, other]),
    round: {
      at: 3,
      task: '另起一轮',
      state: '完成',
      steps: [
        {
          id: thread.id,
          actorId: other.id,
          state: '完成',
          from: 1,
          end: 3,
          attempts: [{ id: thread.id, from: 2, end: 2, reason: '离线' }],
        },
        { id: other.id, state: '完成', from: 3, end: 5 },
      ],
    },
    additions: [
      { id: thread.id, at: 100, items: [], session: 'unused', load: false, model: 'unused' },
      {
        id: other.id,
        at: 6,
        session: 'temporary',
        load: false,
        model: 'temp-model',
        items: [
          message('user', '另起一轮', 3),
          message('answer', '接手完成', 4),
          message('user', '另起一轮', 5),
          message('answer', '补充完成', 6),
        ],
      },
    ],
  }
  return { store, room, result, updated, merged, other, append }
}

test('import an older continuation then append a completed or failed relay exactly once without replacing local sessions', (ctx) => {
  for (const state of ['完成', '失败']) {
    const { store, updated, merged, other, append } = staged(ctx)
    append.round.state = state
    append.round.steps[1].state = state
    store.set(appendKey, append)
    for (let i = 0; i < 2; i++) {
      const members = store.load()
      const first = members.find((t) => t.id === updated.id)
      const second = members.find((t) => t.id === other.id)
      assert.deepEqual(first.items, updated.items)
      assert.deepEqual(second.items, other.items.concat(append.additions[1].items))
      assert.equal(first.at, updated.at)
      assert.equal(second.at, 6)
      for (const field of ['session', 'model', 'load']) {
        assert.equal(first[field], updated[field])
        assert.equal(second[field], other[field])
      }
      assert.deepEqual(store.get('botRooms', [])[0].rounds, [...merged.rounds, append.round])
      assert.equal(store.get(resultKey, null), null)
      assert.equal(store.get(appendKey, null), null)
    }
  }
})

test('a conflicting older pending result takes priority and prevents consuming even a matching append', (ctx) => {
  const { store, room, result, append } = staged(ctx)
  append.before = result.before
  result.before = 'stale'
  store.set(resultKey, result)
  store.set(appendKey, append)
  store.load()
  assert.deepEqual(store.get('botRooms', []), [room])
  assert.deepEqual(store.get(resultKey, null), result)
  assert.deepEqual(store.get(appendKey, null), append)
})

test('a newer chat or invalid actor, member set, timestamp or transcript range preserves the append for recovery', (ctx) => {
  for (const kind of [
    'chat',
    'room',
    'revision',
    'member',
    'actor',
    'attempt',
    'foreign',
    'duplicate',
    'start',
    'end',
    'overlap',
    'fraction',
    'prior',
    'running',
    'timestamp',
  ]) {
    const { store, other, append, merged, updated } = staged(ctx)
    const [first, last] = append.round.steps
    if (kind === 'chat') {
      store.load()
      other.items = [...other.items, { kind: 'user', value: '新聊天', at: 8 }]
      store.save(other)
    }
    if (kind === 'room') append.roomId = 'elsewhere'
    if (kind === 'revision') append.before = 'stale'
    if (kind === 'member') last.id = first.id
    if (kind === 'actor') first.actorId = 'outsider'
    if (kind === 'attempt') first.attempts[0].id = 'outsider'
    if (kind === 'foreign') append.additions[1].id = 'outsider'
    if (kind === 'duplicate') append.additions.push(append.additions[1])
    if (kind === 'start') first.from = 0
    if (kind === 'end') last.end = 6
    if (kind === 'overlap') last.from = 2
    if (kind === 'fraction') last.end = 4.25
    if (kind === 'prior') first.attempts[0].from = 1
    if (kind === 'running') append.round.state = '执行中'
    if (kind === 'timestamp') append.round.at = 1
    store.set(appendKey, append)
    const members = store.load()
    assert.deepEqual(members.find((x) => x.id === other.id).items, other.items, kind)
    assert.deepEqual(members.find((x) => x.id === updated.id).items, updated.items, kind)
    assert.deepEqual(store.get('botRooms', []), [merged], kind)
    assert.equal(store.get(resultKey, null), null)
    assert.deepEqual(store.get(appendKey, null), append, kind)
  }
})

test('multiple appends replay in order and roll back together if the later revision conflicts', (ctx) => {
  for (const stale of [true, false]) {
    const { store, updated, merged, other, append } = staged(ctx)
    const next = structuredClone(append)
    const after = { ...other, items: other.items.concat(append.additions[1].items), at: 6 }
    const rounds = [...merged.rounds, append.round]
    next.before = stale ? 'conflict' : roomRevision({ ...merged, rounds }, [updated, after])
    next.round.at = 7
    next.round.task = '再复核'
    next.additions[1].at = 10
    for (const m of next.additions[1].items) {
      m.at += 4
      if (m.kind === 'user') m.value = next.round.task
    }
    for (const step of next.round.steps) {
      step.from += 4
      step.end += 4
    }
    store.set(appendKey, [append, next])
    for (let i = 0; i < 2; i++) {
      const members = store.load()
      assert.deepEqual(
        store.get('botRooms', [])[0].rounds,
        stale ? merged.rounds : [...rounds, next.round],
      )
      assert.deepEqual(
        members.find((t) => t.id === other.id).items,
        stale ? other.items : after.items.concat(next.additions[1].items),
      )
      assert.deepEqual(store.get(appendKey, null), stale ? [append, next] : null)
    }
  }
})
