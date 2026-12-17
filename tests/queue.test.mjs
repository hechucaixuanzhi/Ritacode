import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import { compactHistory } from '../ui/traces.ts'

mkdirSync('.local', { recursive: true })
const until = async (f) => {
  const start = Date.now()
  while (!f()) {
    if (Date.now() - start > 12000) throw Error('timeout ' + String(f))
    await new Promise((ok) => setTimeout(ok, 20))
  }
}
async function setup(ctx) {
  const dir = mkdtempSync(resolve('.local/order-'))
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => {
    if (!s.closed) s.close()
  })
  const [id] = await s.action({ op: 'start', names: ['OpenCode'], cwd: s.cwd })
  const t = () => s.thread(id)
  await until(() => t().online)
  const send = (text) =>
    s.action({ op: 'send', parallel: false, jobs: [{ text, id, source: '未知', model: t().model }] })
  const queue = (text, name = 'OpenCode', model = 'demo-small') =>
    s.action({ op: 'enqueue', id, text, targets: [{ name, model }] })
  const pending = () => s.snapshot().outbox[id]
  return { s, id, t, send, queue, pending }
}
async function setupRoom(ctx) {
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/queue-room-')), true)
  ctx.after(() => s.close())
  const id = await s.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '排队验证',
      cwd: s.cwd,
      members: ['OpenCode', 'StepCode'].map((name) => ({ name, role: '执行任务' })),
    },
  })
  const room = s.rooms.list.find((r) => r.id === id)
  const team = room.members.map((m) => s.thread(m.id))
  await until(() => team.every((t) => t.online))
  const pending = () => s.snapshot().outbox[id]
  const enqueue = (targets) => s.action({ op: 'enqueue', id, text: '整理工作计划', targets })
  return { s, id, team, room, enqueue, pending }
}
test('a queued group model survives a transport drop without sending on the old model', async (ctx) => {
  const { s, id, team, room, enqueue, pending } = await setupRoom(ctx)
  const [first, second] = team
  assert.equal(first.model, 'demo-small')
  const targets = [
    { name: first.name, model: 'demo-large' },
    { name: second.name, model: second.model },
  ]
  await enqueue(targets)
  // Drop the client after the route was recorded but before the scheduled dispatch.
  s.clients.get(first.id).close('RPC 连接中断')
  assert.ok(s.snapshot().threads.find((t) => t.id === first.id).reconnectable)
  await until(() => pending()?.held || room.rounds.length)
  assert.equal(room.rounds.length, 0)
  assert.match(pending().held, /OpenCode.*模型.*demo-large.*暂停/)
  assert.deepEqual(pending().entries[0].targets, targets)
  assert.equal(pending().entries[0].text, '整理工作计划')
  assert.ok(team.every((t) => !t.items.some((item) => item.kind === 'user')))
  await s.action({ op: 'room', command: { kind: 'connect', id } })
  await until(() => s.thread(first.id).online)
  await s.action({ op: 'queue', kind: 'resume', id })
  await until(() => room.rounds[0]?.state === '完成')
  assert.equal(pending(), undefined)
  assert.deepEqual(
    room.rounds[0].steps.map((step) => {
      const t = s.thread(step.id)
      return { name: t.name, model: t.items.find((item) => item.kind === 'answer')?.model }
    }),
    targets,
  )
})
for (const change of ['order', 'model']) {
  test('group queue rechecks ' + change + ' after preparing the final member', async (ctx) => {
    const { s, id, team, room, enqueue, pending } = await setupRoom(ctx)
    const [first, second] = team
    const targets = [
      { name: first.name, model: first.model },
      { name: second.name, model: 'demo-large' },
    ]
    const client = s.clients.get(second.id)
    const setModel = client.setModel.bind(client)
    client.setModel = async (model) => {
      await setModel(model)
      if (change === 'order')
        await s.action({ op: 'roomEdit', id, title: room.title, members: [...room.members].reverse() })
      else await s.action({ op: 'model', id: first.id, value: 'demo-large' })
    }
    await enqueue(targets)
    await until(() => pending()?.held || room.rounds.length)
    assert.equal(room.rounds.length, 0)
    assert.match(pending().held, change === 'order' ? /顺序/ : /OpenCode.*模型.*demo-small.*暂停/)
    assert.deepEqual(pending().entries[0].targets, targets)
    assert.ok(team.every((t) => !t.items.some((item) => item.kind === 'user')))
  })
}
test('single chat: switch next message to another agent and model, keep current call unchanged, FIFO', async (ctx) => {
  const { s, t, id, send, queue, pending } = await setup(ctx)
  await send('审批')
  await until(() => t().asks.length)
  await queue('下一条', 'MiniMax Code', 'demo-large')
  await queue('再一条', 'MiniMax Code', 'demo-large')
  assert.equal(t().name, 'OpenCode')
  assert.equal(t().model, 'demo-small')
  assert.equal(pending().entries.length, 2)
  await s.action({ op: 'approve', id, key: t().asks[0].key, yes: true })
  // A newly selected app gets an excerpt of the previous turn, including the word 审批.
  await until(() => t().name === 'MiniMax Code' && t().asks.length)
  await s.action({ op: 'approve', id, key: t().asks[0].key, yes: false })
  await until(() => !pending() && !t().busy)
  assert.equal(t().model, 'demo-large')
  assert.deepEqual(
    t()
      .items.filter((i) => i.kind === 'user')
      .map((i) => i.value),
    ['审批', '下一条', '再一条'],
  )
})
test('pause interrupts, restart holds pending messages, resume keeps previous conversation and controls queue', async (ctx) => {
  const { s, t, id, send, queue, pending } = await setup(ctx)
  await send('审批')
  await until(() => t().asks.length)
  await queue('first')
  await queue('second')
  const key = pending().entries[1].key
  await s.action({ op: 'queue', kind: 'first', id, key })
  await s.action({ op: 'queue', kind: 'edit', id, key, text: 'edited' })
  await s.action({ op: 'pause', id })
  assert.equal(t().online, false)
  assert.equal(t().checkpoint.mode, '暂停')
  assert.ok(pending().held)
  s.close()
  const b = new Service(process.cwd(), s.dir, true)
  ctx.after(() => b.close())
  assert.ok(b.snapshot().outbox[id].held)
  assert.equal(b.thread(id).busy, false)
  await b.action({ op: 'continue', id, note: '只做余下部分' })
  await until(() => b.thread(id).asks.length)
  await b.action({ op: 'approve', id, key: b.thread(id).asks[0].key, yes: true })
  await until(() => !b.thread(id).busy)
  assert.equal(b.thread(id).checkpoint, undefined)
  assert.equal(b.snapshot().outbox[id].entries.length, 2)
  await b.action({ op: 'queue', kind: 'remove', id, key: b.snapshot().outbox[id].entries[1].key })
  await b.action({ op: 'queue', kind: 'resume', id })
  await until(() => !b.snapshot().outbox[id] && !b.thread(id).busy)
  assert.equal(
    b
      .thread(id)
      .items.filter((i) => i.kind === 'user')
      .at(-1).value,
    'edited',
  )
})
test('no auto-retry on empty results; unknown queued model held; hold during preflight prevents dispatch', async (ctx) => {
  const { s, t, id, send, queue, pending } = await setup(ctx)
  await send('空回复')
  await queue('do not send')
  await until(() => pending()?.held)
  assert.equal(t().items.filter((i) => i.kind === 'user').length, 1)
  const key = pending().entries[0].key
  await s.action({ op: 'queue', id, kind: 'remove', key })
  await queue('bad', 'MiniMax Code', 'missing')
  await until(() => pending()?.held)
  assert.match(pending().held, /模型/)
  await s.action({ op: 'queue', id, kind: 'remove', key: pending().entries[0].key })
  let release
  s.preflight = () => new Promise((ok) => (release = ok))
  await queue('do not run', 'MiniMax Code')
  await until(() => !!release)
  await s.action({ op: 'queue', id, kind: 'hold' })
  release()
  await new Promise((ok) => setTimeout(ok, 80))
  assert.ok(pending().held)
  assert.equal(t().items.filter((i) => i.kind === 'user').length, 1)
  await assert.rejects(queue('记住：do not send'), /记忆/)
})
test('manual relay interruption resumes the current step, without replaying a completed step', async (ctx) => {
  const { s, t, id } = await setup(ctx)
  const steps = [
    { name: 'OpenCode', model: 'demo-small', role: '先分析' },
    { name: 'MiniMax Code', model: 'demo-large', role: '需要审批' },
  ]
  await s.action({ op: 'relay', id, text: '创建 demo.html', steps })
  await until(() => t().asks.length)
  writeFileSync(resolve(t().cwd, 'demo.html'), '<main>demo</main>')
  const saved = JSON.parse(s.db.db.prepare('SELECT data FROM sessions WHERE id=?').get(id).data)
  assert.equal(saved.checkpoint.relay.index, 1)
  await s.action({ op: 'stop', id })
  assert.equal(t().checkpoint.relay.index, 1)
  await s.action({ op: 'continue', id })
  await until(() => t().asks.length)
  await s.action({ op: 'approve', id, key: t().asks[0].key, yes: true })
  await until(() => !s.inFlight(id))
  assert.equal(t().items.filter((x) => x.kind === 'answer' && x.agent === 'OpenCode').length, 1)
  assert.equal(t().items.filter((x) => x.kind === 'user').length, 1)
  assert.match(t().items.at(-1).value, /接力完成/)
})
test('a stream of 985 tool packets is one row; keep inputs, output and diff; older transcript indices stay intact', async (ctx) => {
  const { s, t } = await setup(ctx)
  const thread = t()
  const update = (data) =>
    s.observe(thread, { sessionUpdate: 'tool_call_update', toolCallId: 'call_ID', ...data })
  update({ sessionUpdate: 'tool_call', title: '写入', kind: 'edit', rawInput: { path: 'draft.txt' } })
  for (let i = 0; i < 983; i++) update({})
  update({
    status: 'completed',
    rawOutput: '成功',
    content: [{ type: 'diff', path: 'draft.txt', newText: '新内容' }],
  })
  const tools = thread.items.filter((x) => x.kind === 'tool')
  assert.equal(tools.length, 1)
  assert.equal(tools[0].updates, 985)
  assert.match(tools[0].value, /写入.*completed/)
  assert.match(tools[0].detail, /draft.txt/)
  assert.match(tools[0].detail, /成功/)
  assert.equal(thread.items.filter((x) => x.kind === 'diff').length, 1)
  const old = Array.from({ length: 984 }, () => ({ kind: 'tool', value: 'call_X', detail: '{}', at: 2 }))
  old.push({ kind: 'tool', value: 'call_X · completed', detail: 'done', at: 4 })
  const result = compactHistory(old)
  assert.equal(result.length, 1)
  assert.match(result[0].value, /completed/)
  assert.equal(result[0].updates, 985)
  assert.equal(old.length, 985)
  assert.equal(old[0].value, 'call_X')
})

test('continuing a stopped turn retains file changes before the stop, and does not resend the queue on a negative answer', async (ctx) => {
  const { s, t, id, send, queue, pending } = await setup(ctx)
  await send('创建 demo.html，审批')
  await until(() => t().asks.length)
  writeFileSync(resolve(t().cwd, 'demo.html'), '<main>demo</main>')
  await s.action({ op: 'pause', id })
  assert.match(t().items.find((i) => i.kind === 'tool').value, /跟踪已中断/)
  await s.action({ op: 'continue', id })
  await until(() => t().asks.length)
  await s.action({ op: 'approve', id, key: t().asks[0].key, yes: true })
  await until(() => !t().busy)
  assert.match(
    t()
      .items.filter((i) => i.kind === 'user')
      .at(-1).verification,
    /已检查文件更新/,
  )
  const client = s.clients.get(id)
  let release
  client.prompt = () =>
    new Promise(
      (ok) =>
        (release = () => {
          s.add(t(), 'answer', '未完成。')
          ok({ stopReason: 'end_turn' })
        }),
    )
  await send('下一题')
  await queue('仅上一题成功后发送')
  release()
  await until(() => pending()?.held)
  assert.ok(t().items.at(-1).value.includes('交付未通过'))
})
