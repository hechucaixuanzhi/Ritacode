import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { Service } from '../dist/service.cjs'

mkdirSync('.local', { recursive: true })
function fixture(ctx, dir = mkdtempSync(resolve('.local/access-'))) {
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  return s
}
async function until(done) {
  const start = Date.now()
  while (!done()) {
    if (Date.now() - start > 15000) throw Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
async function start(s, access, cwd = s.cwd) {
  const [id] = await s.action({ op: 'start', names: ['OpenCode'], cwd, access })
  await until(() => s.thread(id).online)
  return s.thread(id)
}
const change = (s, id, mode) => s.action({ op: 'access', id, mode })
const job = (t, text, team) => ({ id: t.id, model: t.model, source: '未知', text, team })
const send = (s, t, text, team) => s.action({ op: 'send', parallel: false, jobs: [job(t, text, team)] })
const notes = (t) =>
  t.items
    .filter((x) => x.kind === 'note')
    .map((x) => x.value)
    .join('\n')

test('default ask, deny and full stay independent on concurrent sessions of one agent', async (ctx) => {
  const s = fixture(ctx)
  await assert.rejects(start(s, 'always'), /访问模式/)
  assert.equal(s.threads.length, 0)
  const manual = await start(s)
  const full = await start(s, 'full')
  const deny = await start(s)
  await change(s, deny.id, 'deny')
  assert.equal(manual.access, 'ask')
  await assert.rejects(change(s, manual.id, true), /访问模式/)
  const jobs = [manual, full, deny].map((t) => job(t, '审批'))
  await s.action({ op: 'send', jobs, parallel: true })
  await until(() => manual.asks.length && !full.busy && !deny.busy)
  assert.equal(full.asks.length + deny.asks.length, 0)
  assert.match(notes(full), /已自动允许一次/)
  assert.match(notes(deny), /已自动拒绝/)
  assert.ok(full.items.some((x) => x.kind === 'diff'))
  assert.ok(!deny.items.some((x) => x.kind === 'diff'))
  await assert.rejects(change(s, manual.id, 'full'), /审批/)
  await s.action({ op: 'approve', id: manual.id, key: manual.asks[0].key, yes: false })
  await until(() => !manual.busy)
  assert.equal(manual.access, 'ask')
  assert.doesNotMatch(JSON.stringify(s.db.load()), /模拟写入 sample/)
})

test('policy is locked during preflight and cannot approve stale or ambiguous ACP options', async (ctx) => {
  const s = fixture(ctx)
  const t = await start(s, 'full')
  const c = s.clients.get(t.id)
  let resume
  s.preflight = () =>
    new Promise((resolve) => {
      resume = resolve
    })
  const pending = send(s, t, '等待')
  await assert.rejects(change(s, t.id, 'deny'), /审批/)
  resume()
  await pending
  const packets = []
  const sendPacket = c.send.bind(c)
  c.send = (p) => (p.result ? packets.push(p.result.outcome) : sendPacket(p))
  const once = { optionId: 'yes', kind: 'allow_once' }
  const always = { optionId: 'always', kind: 'allow_always' }
  const ask = (...options) => {
    c.receive({
      id: 100 + packets.length,
      method: 'session/request_permission',
      params: { sessionId: c.session, toolCall: { title: '模拟编辑' }, options },
    })
    return packets.at(-1)
  }
  assert.equal(ask(always).outcome, 'cancelled')
  assert.equal(ask(once, { ...always, optionId: 'yes' }).outcome, 'cancelled')
  assert.equal(ask({ ...once, optionId: 1 }).outcome, 'cancelled')
  assert.equal(ask(once, always).optionId, 'yes')
  const id = [...c.pending.entries()].find(([, p]) => p.method === 'session/prompt')[0]
  c.receive({ id, result: { stopReason: 'end_turn' } })
  // Same stdout buffer, before run() can clear t.busy.
  assert.equal(t.busy, true)
  assert.equal(ask(once).outcome, 'cancelled')
  assert.equal(packets.length, 5)
  await until(() => !t.busy)
  assert.equal(t.asks.length, 0)
})

test('pinned single keeps its mode across warm resume, relay, app switch and archive', async (ctx) => {
  const s = fixture(ctx)
  const { id, model } = await start(s)
  await change(s, id, 'full')
  await s.action({ op: 'pin', id })
  s.close()
  const restored = fixture(ctx, s.dir)
  await restored.warm('OpenCode')
  await restored.action({ op: 'enter', id })
  const t = restored.thread(id)
  assert.equal(t.access, 'full')
  assert.ok(t.online && t.pinned)
  await restored.action({
    op: 'relay',
    id,
    text: '审批',
    steps: ['OpenCode', 'MiniMax Code'].map((name) => ({ name, model, role: '复核' })),
  })
  await assert.rejects(change(restored, id, 'deny'), /审批/)
  await until(() => !restored.relays.has(id))
  const after = restored.thread(id)
  assert.equal(after.name, 'MiniMax Code')
  assert.equal(after.access, 'full')
  assert.match(notes(after), /接力完成/)
  assert.equal(after.items.filter((i) => i.kind === 'diff').length, 2)
  await restored.action({ op: 'archive', id })
  await assert.rejects(change(restored, id, 'ask'), /取消归档/)
  await restored.action({ op: 'archive', id })
  await restored.action({ op: 'enter', id })
  await until(() => restored.thread(id).online)
  assert.ok(restored.thread(id).pinned)
  await change(restored, id, 'ask')
  assert.equal(restored.thread(id).access, 'ask')
})

test('Bot group pin works during a round; mode changes apply atomically to the entire group', async (ctx) => {
  const s = fixture(ctx)
  const roomAction = (command) => s.action({ op: 'room', command })
  const id = await roomAction({
    kind: 'create',
    cwd: s.cwd,
    title: '权限测试群',
    members: ['OpenCode', 'MiMo Code'].map((name) => ({ name, role: '执行' })),
    access: 'full',
  })
  const room = s.rooms.list[0]
  const members = room.members.map((m) => s.thread(m.id))
  await until(() => members.every((t) => t.online))
  await assert.rejects(change(s, members[0].id, 'deny'), /Bot 群/)
  await roomAction({
    kind: 'task',
    id,
    task: '审批',
    target: 'all',
    choices: members.map((t) => ({ id: t.id, model: t.model, source: '未知' })),
  })
  await roomAction({ kind: 'pin', id })
  assert.ok(room.pinned)
  await assert.rejects(change(s, id, 'deny'), /审批/)
  await until(() => room.rounds[0].state === '完成')
  assert.ok(members.every((t) => /已自动允许一次/.test(notes(t))))
  await change(s, id, 'deny')
  const original = s.db.save.bind(s.db)
  s.db.save = (t) => {
    if (t.id === members[1].id) throw Error('mock write failed')
    original(t)
  }
  await assert.rejects(change(s, id, 'full'), /mock write failed/)
  s.db.save = original
  assert.equal(room.access, 'deny')
  assert.ok(members.every((t) => t.access === 'deny'))
  assert.equal(s.db.get('botRooms')[0].access, 'deny')
  assert.ok(s.db.load().every((t) => t.access === 'deny'))
  await roomAction({ kind: 'archive', id })
  assert.ok(room.archived)
  await roomAction({ kind: 'archive', id })
  await s.action({ op: 'enter', id })
  await until(() => members.every((t) => t.online))
  s.close()
  const restored = fixture(ctx, s.dir)
  assert.ok(restored.snapshot().rooms[0].pinned)
  assert.equal(restored.snapshot().rooms[0].access, 'deny')
  assert.ok(restored.threads.every((t) => t.access === 'deny'))
  await restored.action({ op: 'room', command: { kind: 'pin', id } })
  assert.equal(restored.snapshot().rooms[0].pinned, false)
})

test('temporary teammates inherit the parent policy but review cannot authorize a write', async (ctx) => {
  const s = fixture(ctx)
  const t = await start(s, 'full')
  const team = { agents: ['MiniMax Code'], files: [] }
  await send(s, t, '审批', team)
  await until(() => !t.busy)
  assert.match(t.team.steps[0].result, /已允许/)
  assert.match(notes(t), /MiniMax Code · 完全访问/)
  await send(s, t, '复核审批', team)
  await until(() => !t.busy)
  assert.equal(t.team.state, '失败')
  assert.match(notes(t), /复核限制/)
  await change(s, t.id, 'deny')
  await send(s, t, '审批', team)
  await until(() => !t.busy)
  assert.match(t.team.steps[0].result, /已拒绝/)
  assert.equal(s.clients.size, 1)
  assert.equal(t.asks.length, 0)
})

test('project shortcuts are canonical, persistent and removable without touching files or chats', async (ctx) => {
  const s = fixture(ctx)
  const project = (cwd, remove) => s.action({ op: 'project', cwd, remove })
  const cwd = join(s.dir, '中文 项目')
  mkdirSync(cwd)
  const marker = join(cwd, 'mark.txt')
  writeFileSync(marker, 'kept')
  await assert.rejects(project(marker))
  await assert.rejects(project('.'))
  await assert.rejects(project(join(cwd, 'missing')))
  const canonical = realpathSync.native(cwd)
  assert.equal(await project(cwd), canonical)
  await project(cwd + '/.')
  assert.deepEqual(s.snapshot().projects, [canonical])
  const t = await start(s, 'deny', cwd)
  s.close()
  const restored = fixture(ctx, s.dir)
  assert.deepEqual(restored.snapshot().projects, [canonical])
  await restored.action({ op: 'project', cwd: canonical, remove: true })
  assert.equal(readFileSync(marker, 'utf8'), 'kept')
  assert.equal(restored.thread(t.id).cwd, canonical)
  assert.deepEqual(restored.snapshot().projects, [])
  const stale = join(s.dir, 'offline')
  mkdirSync(stale)
  await restored.action({ op: 'project', cwd: stale })
  renameSync(stale, join(s.dir, 'renamed'))
  await restored.action({ op: 'project', cwd: stale, remove: true })
  assert.deepEqual(restored.snapshot().projects, [])
})
