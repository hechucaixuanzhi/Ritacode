import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'

async function until(check) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 9000) throw Error('room timed out')
    await new Promise((done) => setTimeout(done, 25))
  }
}
const names = ['OpenCode', 'Kimi Code', 'DSH']
async function setup(ctx) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/team-'))
  const service = new Service(process.cwd(), dir, true)
  ctx.after(() => service.close())
  const command = (body) => service.action({ op: 'room', command: body })
  const id = await command({
    kind: 'create',
    title: '研发群',
    members: names.map((name, i) => ({ name, role: ['设计', '实现', '检查'][i] })),
    cwd: service.cwd,
  })
  const room = service.snapshot().rooms[0]
  const members = room.members.map((m) => service.thread(m.id))
  await until(() => members.every((t) => t.online))
  const calls = []
  for (const t of members) {
    const c = service.clients.get(t.id)
    const prompt = c.prompt.bind(c)
    c.prompt = (text) => {
      calls.push({ name: t.name, text })
      return prompt(text)
    }
  }
  const action = (kind, extras = {}) => command({ kind, id, ...extras })
  const task = (text, target = 'all', options = {}) =>
    action('task', {
      task: text,
      target,
      choices: members
        .filter((t) => target === 'all' || t.id === target)
        .map((t) => ({ id: t.id, model: t.model, source: '未知' })),
      ...options,
    })
  return { service, id, room, members, task, calls, action, dir }
}
test('room executes each member once in order, passes public answers, supports targeting and survives restart', async (ctx) => {
  const { service: s, id, room, members, task, calls, dir } = await setup(ctx)
  assert.equal(calls.length, 0)
  s.add(members[0], 'tool', 'private-tool-log')
  await task('检查报告')
  await assert.rejects(task('重复'), /停止本轮/)
  await until(() => room.rounds[0].state === '完成')
  assert.deepEqual(
    calls.map((x) => x.name),
    names,
  )
  assert.match(calls[0].text, /分工是 设计/)
  assert.doesNotMatch(calls[0].text, /已完成分工/)
  assert.match(calls[1].text, /已完成分工并交接/)
  assert.match(calls[2].text, /最后一位/)
  assert.match(calls[2].text, /Kimi Code/)
  assert.ok(calls.every((c) => !c.text.includes('private-tool-log')))
  assert.deepEqual(
    room.rounds[0].steps.map((x) => x.state),
    ['完成', '完成', '完成'],
  )
  await task('补充结论', members[0].id)
  await until(() => room.rounds[1].state === '完成')
  assert.equal(calls.length, 4)
  assert.match(calls[3].text, /已复核队友结果并汇总/)
  assert.equal(members[0].items.filter((x) => x.kind === 'user').at(-1).value, '补充结论')
  s.close()
  const restored = new Service(process.cwd(), dir, true)
  ctx.after(() => restored.close())
  const snap = restored.snapshot()
  assert.equal(snap.rooms[0].rounds.length, 2)
  assert.equal(restored.clients.size, 0)
  await restored.action({ op: 'room', command: { kind: 'connect', id } })
  await until(() => restored.threads.every((t) => t.online))
  assert.equal(restored.threads.flatMap((t) => t.items).filter((i) => i.kind === 'user').length, 4)
  await restored.action({ op: 'room', command: { kind: 'archive', id } })
  assert.equal(restored.snapshot().rooms[0].archived, true)
  assert.equal(restored.clients.size, 0)
  await restored.action({ op: 'room', command: { kind: 'delete', id } })
  assert.equal(restored.snapshot().rooms.length, 0)
  assert.equal(restored.threads.length, 0)
})
test('room approvals block handoff, rejection stays local, stop cancels the queue', async (ctx) => {
  const { service: s, members, task, room, action, calls } = await setup(ctx)
  await task('审批')
  await until(() => members[0].asks.length)
  assert.equal(calls.length, 1)
  await s.action({ op: 'approve', id: members[0].id, key: members[0].asks[0].key, yes: false })
  await until(() => members[1].asks.length)
  assert.equal(calls.length, 2)
  assert.match(calls[1].text, /已拒绝/)
  assert.doesNotMatch(calls[1].text, /sample\.txt|模拟修改/)
  await action('stop')
  assert.deepEqual(
    room.rounds[0].steps.map((x) => x.state),
    ['完成', '已停止', '已跳过'],
  )
  assert.equal(members[1].online, false)
  assert.equal(members[2].online, true)
  assert.equal(calls.length, 2)
})
test('empty replies exhaust available workers without using the reserved reviewer or auto-restarting', async (ctx) => {
  const { service: s, id, task, members, room, calls, dir } = await setup(ctx)
  await task('空回复')
  await until(() => room.rounds[0].state === '失败')
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map((x) => x.name),
    names.slice(0, 2),
  )
  assert.equal(room.rounds[0].steps[0].actorId, members[1].id)
  assert.equal(room.rounds[0].steps[0].attempts.length, 1)
  assert.equal(room.rounds[0].steps[1].state, '已跳过')
  await task('等待')
  await until(() => members[0].busy)
  const stale = structuredClone(s.snapshot().rooms)
  s.close()
  const reopened = new Service(process.cwd(), dir, true)
  reopened.db.set('botRooms', stale)
  reopened.close()
  const fresh = new Service(process.cwd(), dir, true)
  ctx.after(() => fresh.close())
  assert.equal(
    fresh
      .snapshot()
      .rooms.find((r) => r.id === id)
      .rounds.at(-1).state,
    '已停止',
  )
  assert.equal(fresh.clients.size, 0)
  assert.equal(calls.length, 3)
})
test('room rejects mixed recipients, stale models, unknown quota, paid API and direct sends to dedicated threads', async (ctx) => {
  const { service: s, task, members, calls } = await setup(ctx)
  const choices = members.map((t) => ({ id: t.id, model: t.model, source: '免费积分' }))
  // Already running fixture processes only, apply the real billing validation.
  s.demo = false
  await assert.rejects(task('bad'), /阻止发送/)
  await assert.rejects(task('bad', 'all', { choices: [...choices].reverse() }), /成员不匹配/)
  await assert.rejects(
    task('bad', 'all', { choices: choices.map((v, i) => (i === 2 ? { ...v, source: 'API Key' } : v)) }),
    /阻止发送/,
  )
  await assert.rejects(
    task('bad', 'all', { choices: choices.map((v) => ({ ...v, model: 'changed' })) }),
    /模型已变化/,
  )
  await assert.rejects(
    s.action({ op: 'send', parallel: false, jobs: [{ ...choices[0], text: 'bad' }] }),
    /群内/,
  )
  await assert.rejects(s.action({ op: 'delete', id: choices[0].id }), /群内/)
  assert.equal(calls.length, 0)
})

test('stop during billing preflight prevents dispatch, even after a new round starts', async (ctx) => {
  const { service: s, task, action, members, room, calls } = await setup(ctx)
  let release
  const gate = new Promise((done) => {
    release = done
  })
  const preflight = s.preflight.bind(s)
  s.preflight = () => gate
  await task('不要派发')
  await action('stop')
  assert.equal(room.rounds[0].state, '已停止')
  s.preflight = preflight
  await task('点名检查', members[1].id)
  release()
  await until(() => room.rounds[1].state === '完成')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, members[1].name)
  assert.doesNotMatch(calls[0].text, /不要派发/)
})
test('later member changing model during relay stops handoff without a second request', async (ctx) => {
  const { service: s, task, members, room, calls } = await setup(ctx)
  await task('复核')
  await until(() => calls.length === 1)
  s.observe(members[1], { sessionUpdate: 'config_option_update', models: { currentModelId: 'other' } })
  await until(() => room.rounds[0].state === '失败')
  assert.match(room.rounds[0].reason, /模型已变化/)
  assert.equal(calls.length, 1)
  assert.deepEqual(
    room.rounds[0].steps.map((step) => step.state),
    ['完成', '失败', '已跳过'],
  )
})
