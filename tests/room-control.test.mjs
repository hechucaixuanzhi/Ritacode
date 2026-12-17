import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'

async function until(done) {
  const start = Date.now()
  while (!done()) {
    if (Date.now() - start > 15000) throw Error('group timed out')
    await sleep(20)
  }
}

function host(ctx, dir) {
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  return s
}

async function fixture(ctx, names = ['OpenCode', 'Kimi Code', 'DSH']) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/room-control-'))
  const s = host(ctx, dir)
  const id = await s.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '研发协作',
      cwd: s.cwd,
      members: names.map((name) => ({ name, role: '执行任务' })),
    },
  })
  await until(() => s.threads.every((t) => t.online))
  return { dir, id, s, ...session(s, id) }
}

function session(s, id) {
  const room = s.rooms.list.find((r) => r.id === id)
  const state = () => room.rounds.at(-1)
  const step = (i) => s.thread(room.members[i].id)
  const choices = (from = 0) =>
    room.members.slice(from).map(({ id }) => ({ id, model: s.thread(id).model, source: '未知' }))
  const action = (kind, options = {}) => s.action({ op: 'room', command: { kind, id, ...options } })
  const start = (task = '交接工作', extras = {}) =>
    action('task', { task, target: 'all', choices: choices(), ...extras })
  const calls = []
  const record = (waitFor = -1) => {
    for (const [i, m] of room.members.entries()) {
      const c = s.clients.get(m.id)
      if (!c) continue
      const prompt = c.prompt.bind(c)
      c.prompt = (text) => {
        calls.push({ i, text })
        return prompt(i === waitFor ? '等待' : text)
      }
    }
  }
  return { room, state, step, choices, action, start, calls, record }
}

test('legacy six-member stop continues from a later member without replay or original baseline', async (ctx) => {
  const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code', 'DSH', 'OpenCode', 'StepCode']
  const before = await fixture(ctx, names)
  const { s, dir, id } = before
  before.record(1)
  await before.start('创建 index.html')
  await until(() => before.step(1).busy)
  s.add(before.step(1), 'answer', '已完成初稿，待测试')
  s.add(before.step(1), 'tool', 'private-report')
  writeFileSync(join(s.cwd, 'index.html'), '<p>已有初稿</p>')
  await before.action('stop')
  assert.deepEqual(
    names.map((_, i) => before.step(i).online),
    [false, false, true, true, true, true],
  )
  const old = structuredClone(before.room)
  delete old.rounds[0].files
  delete old.rounds[0].baseline
  s.db.set('botRooms', [old])
  s.close()
  const restored = host(ctx, dir)
  const { room, action, state, choices, step, calls, record } = session(restored, id)
  assert.equal(state().state, '已停止')
  assert.equal(restored.clients.size, 0)
  await action('connect')
  await until(() => restored.threads.every((x) => x.online))
  record()
  await assert.rejects(action('resume', { from: step(0).id, choices: choices() }), /尚未完成/)
  await assert.rejects(action('resume', { from: step(2).id, choices: choices(2).reverse() }), /不匹配/)
  await assert.rejects(
    action('resume', { from: step(2).id, choices: choices(2), note: '字'.repeat(2001) }),
    /2000/,
  )
  assert.deepEqual(state(), old.rounds[0])
  assert.equal(calls.length, 0)
  await action('resume', { from: step(2).id, note: '先看现有初稿', choices: choices(2) })
  await until(() => state().state === '完成')
  assert.equal(room.rounds.length, 1)
  assert.deepEqual(
    calls.map((x) => x.i),
    [2, 3, 4, 5],
  )
  assert.match(calls[0].text, /已完成分工并交接/)
  assert.match(calls[0].text, /已完成初稿，待测试/)
  assert.match(calls[0].text, /先看现有初稿/)
  assert.doesNotMatch(calls[0].text, /private-report/)
  assert.match(state().verification, /旧记录.*人工核对/)
  assert.equal(state().steps[1].skipped, true)
  assert.equal(state().steps[1].end, old.rounds[0].steps[1].end)
})

test('pause persists the file baseline, original ranges and interrupted answer across restart', async (ctx) => {
  const before = await fixture(ctx)
  const { s, dir, id } = before
  before.record(1)
  await before.start('交接已有成果', { files: ['output.json'] })
  await until(() => before.step(1).busy)
  writeFileSync(join(s.cwd, 'output.json'), '{"ok":true}')
  s.add(before.step(1), 'answer', '未完成，已做前半段')
  await before.action('pause')
  const paused = structuredClone(before.state())
  assert.equal(paused.state, '已暂停')
  assert.equal(before.step(0).online, true)
  assert.equal(before.step(1).online, false)
  assert.equal(before.step(2).online, true)
  assert.deepEqual(
    paused.steps.map((step) => step.state),
    ['完成', '已暂停', '等待中'],
  )
  s.close()
  const restored = host(ctx, dir)
  const { action, record, state, calls, choices, step } = session(restored, id)
  await action('connect')
  await until(() => restored.threads.every((x) => x.online))
  record()
  assert.deepEqual(state(), paused)
  await action('resume', { choices: choices(1) })
  await until(() => state().state === '完成')
  assert.deepEqual(
    calls.map((x) => x.i),
    [1, 2],
  )
  assert.match(calls[0].text, /上次中断前.*已做前半段/)
  assert.doesNotMatch(calls[1].text, /已做前半段/)
  assert.match(state().verification, /已检查文件更新.*output\.json/)
  assert.equal(state().steps[1].from, paused.steps[1].from)
  assert.ok(state().steps[1].end > paused.steps[1].end)
  assert.equal(step(1).items.filter((x) => x.kind === 'answer' && x.value.includes('前半段')).length, 1)
  await assert.rejects(action('resume', { choices: choices(1) }), /没有可以继续/)
})

test('skipping or pausing during preflight invalidates the pending dispatch, including same-step retry', async (ctx) => {
  const { s, start, record, calls, state, step, action, choices } = await fixture(ctx)
  record()
  const gates = []
  s.preflight = () => new Promise((resolve) => gates.push(resolve))
  await start()
  await action('pause')
  await action('resume', { choices: choices() })
  await action('skip', { expected: step(0).id })
  await assert.rejects(action('skip', { expected: step(0).id }), /成员已变化/)
  s.preflight = async () => {}
  assert.equal(gates.length, 3)
  gates[0]()
  gates[1]()
  await sleep(40)
  assert.equal(calls.length, 0)
  gates[2]()
  await until(() => state().state === '完成')
  assert.deepEqual(
    calls.map((x) => x.i),
    [1, 2],
  )
  assert.equal(state().steps[0].skipped, true)
  assert.equal(step(0).items.length, 0)
})

test('with takeover disabled idle timeout pauses, excludes approval waits and skip cancels only the active approval', async (ctx) => {
  const { s, start, record, calls, state, step, action, room } = await fixture(ctx)
  room.autoTakeover = false
  s.rooms.idleMs = 450
  record(1)
  await start('审批')
  await until(() => step(0).asks.length)
  await sleep(550)
  assert.equal(state().state, '执行中')
  await action('skip')
  await until(() => step(1).busy)
  assert.equal(step(0).asks.length, 0)
  assert.equal(step(0).online, false)
  await until(() => state().state === '已暂停')
  assert.match(state().reason, /无进展/)
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 1],
  )
  assert.deepEqual(
    state().steps.map((x) => x.state),
    ['已跳过', '已暂停', '等待中'],
  )
  assert.equal(step(2).online, true)
})

test('explicit and numbered planning-only rules override full approval for those members', async (ctx) => {
  const { s, id, room, start, record, calls, state, step } = await fixture(ctx)
  await s.action({
    op: 'roomEdit',
    id,
    title: room.title,
    members: room.members.map((m, i) => ({ ...m, planOnly: i === 1 })),
  })
  await s.action({ op: 'access', id, mode: 'full' })
  record()
  await start('审批\n- 前一位只输出方案，由最后一位执行。')
  await until(() => state().state === '完成')
  for (const i of [0, 1]) {
    assert.match(calls[i].text, /禁止调用工具/)
    assert.ok(step(i).items.some((x) => x.kind === 'answer' && x.value.includes('已拒绝')))
    assert.ok(!step(i).items.some((x) => x.kind === 'diff'))
  }
  assert.doesNotMatch(calls[2].text, /禁止调用工具/)
  assert.ok(step(2).items.some((x) => x.kind === 'diff'))
})

test('a failed final delivery retries only the last member and still checks for a valid file', async (ctx) => {
  const { s, start, record, calls, state, step, action, choices } = await fixture(ctx)
  record()
  await start('创建 summary.json')
  await until(() => state().state === '失败')
  assert.match(state().reason, /未找到/)
  await action('resume', { from: step(2).id, choices: choices(2) })
  writeFileSync(join(s.cwd, 'summary.json'), 'invalid')
  await until(() => state().state === '失败')
  assert.match(state().reason, /JSON/)
  await action('resume', { choices: choices(2) })
  writeFileSync(join(s.cwd, 'summary.json'), '{"valid":true}')
  await until(() => state().state === '完成')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 1, 2, 2, 2],
  )
})
