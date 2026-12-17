import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import { autoJob } from '../src/types.ts'

const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code', 'DSH', 'OpenCode', 'StepCode']
async function until(check) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 15000) throw Error('restore timed out')
    await new Promise((done) => setTimeout(done, 25))
  }
}
function profile(ctx) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/reconnect-'))
  return () => {
    const s = new Service(process.cwd(), dir, true)
    ctx.after(() => s.close())
    return s
  }
}
const create = (s, title = '', group = names) =>
  s.action({
    op: 'room',
    command: {
      kind: 'create',
      cwd: s.cwd,
      title,
      members: group.map((name) => ({ name, role: 'review' })),
    },
  })
const job = (s, t) =>
  autoJob(
    t,
    s.snapshot().agents.find((a) => a.name === t.name),
    s.prefs,
  )
test('opening a saved group during startup reuses clients, keeps models and never resends', async (ctx) => {
  const boot = profile(ctx),
    seed = boot()
  const id = await create(seed)
  await until(() => seed.threads.every((t) => t.online))
  const ids = seed.rooms.list[0].members.map((m) => m.id)
  await seed.action({ op: 'model', id: ids[0], value: 'demo-large' })
  seed.close()
  const s = boot()
  assert.equal(s.prefs.autoConnect, true)
  const warming = s.warm()
  await s.action({ op: 'enter', id })
  await s.action({ op: 'enter', id })
  await warming
  await until(() => ids.every((id) => s.thread(id).online && !s.thread(id).busy))
  assert.equal(s.clients.size, s.adapters.filter((a) => a.cmd).length)
  assert.deepEqual(
    ids.map((id) => s.thread(id).name),
    names,
  )
  assert.equal(s.thread(ids[0]).model, 'demo-large')
  assert.equal(s.threads.length, 6)
  assert.equal(s.rooms.list[0].title, '协作群聊')
  assert.equal(s.threads.flatMap((t) => t.items).filter((i) => i.kind === 'user').length, 0)
  await s.action({ op: 'room', command: { kind: 'disconnect', id } })
  await s.action({ op: 'enter', id })
  assert.equal(s.activeCount, 0)
})
test('automatic group recovery honors disabled and archived states and uses only requested available members', async (ctx) => {
  const boot = profile(ctx),
    seed = boot()
  const id = await create(seed, 'my group', names.slice(0, 3))
  await until(() => seed.threads.every((t) => t.online))
  const ids = seed.rooms.list[0].members.map((m) => m.id)
  await seed.action({ op: 'prefs', prefs: { ...seed.prefs, autoConnect: false } })
  seed.close()
  const s = boot()
  await s.action({ op: 'enter', id })
  assert.equal(s.clients.size, 0)
  await s.action({ op: 'room', command: { id, kind: 'connect' } })
  await until(() => s.threads.every((t) => t.online))
  s.disconnect(s.thread(ids[1]))
  const picks = [ids[0], ids[2]]
  const command = {
    id,
    kind: 'task',
    task: 'draft',
    target: 'online',
    choices: picks.map((id) => job(s, s.thread(id))),
  }
  await assert.rejects(s.action({ op: 'room', command: { ...command, target: 'all' } }), /核对/)
  await s.action({ op: 'room', command })
  const room = s.rooms.list[0]
  await until(() => room.rounds[0].state === '完成')
  assert.equal(room.title, 'my group')
  assert.deepEqual(
    room.rounds[0].steps.map((step) => step.id),
    picks,
  )
  assert.equal(
    s.thread(ids[1]).items.some((i) => i.kind === 'user'),
    false,
  )
  await s.action({ op: 'room', command: { kind: 'archive', id } })
  s.close()
  const again = boot()
  again.prefs.autoConnect = true
  await again.action({ op: 'enter', id })
  assert.equal(again.clients.size, 0)
})
test('manual restart restores the chosen model before a new message and never repeats the old turn', async (ctx) => {
  const s = profile(ctx)()
  const [id] = s.start(['OpenCode'], s.cwd)
  const t = s.thread(id)
  await until(() => t.online)
  await s.action({ op: 'model', id, value: 'demo-large' })
  await s.action({ op: 'send', jobs: [{ ...job(s, t), text: 'sample' }] })
  await until(() => !t.busy)
  await s.action({ op: 'stop', id })
  assert.ok(!t.online)
  await s.action({ op: 'restart', id })
  await until(() => t.online)
  assert.equal(t.model, 'demo-large')
  assert.equal(t.items.filter((m) => m.kind === 'user').length, 1)
})
test('enter restores native session and model without replay, even with a spare warm client', async (ctx) => {
  const boot = profile(ctx),
    s = boot()
  const [id] = s.start(['OpenCode'], s.cwd)
  const t = s.thread(id)
  await until(() => t.online)
  await s.action({ op: 'model', id, value: 'demo-large' })
  await s.action({ op: 'send', jobs: [{ ...job(s, t), text: 'sample' }] })
  await until(() => !t.busy)
  const before = JSON.parse(JSON.stringify(t.items))
  s.close()
  const again = boot()
  await again.warm(t.name)
  await again.action({ op: 'enter', id })
  await until(() => again.thread(id).online)
  assert.equal(again.clients.size, 1)
  assert.equal(again.thread(id).session, t.session)
  assert.equal(again.thread(id).model, 'demo-large')
  assert.deepEqual(again.thread(id).items, before)
})
