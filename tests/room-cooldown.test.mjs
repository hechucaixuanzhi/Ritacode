import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'
import { mimoCoolingDown } from '../src/mimoCooldown.ts'

const mimo = 'MiMo Code'
async function until(ready) {
  const start = Date.now()
  while (!ready()) {
    if (Date.now() - start > 15_000) throw Error('room timed out')
    await sleep(10)
  }
}

async function setup(ctx, names = [mimo, 'WorkBuddy', 'DSH'], options = {}) {
  mkdirSync('.local', { recursive: true })
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/room-cooldown-')), true)
  ctx.after(() => s.close())
  const id = await s.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '连续空回复',
      cwd: s.cwd,
      members: names.map((name) => ({ name, role: '执行任务' })),
      ...options,
    },
  })
  const room = s.rooms.list.find((r) => r.id === id)
  const team = room.members.map((m) => s.thread(m.id))
  await until(() => team.every((t) => t.online))
  const member = team.find((t) => t.name === mimo)
  const run = async (target = 'all', otherSource = '原生默认') => {
    const choices = team
      .filter((t) => target === 'all' || t.id === target)
      .map(({ id, model }) => ({ id, model, source: id === member.id ? '原生默认' : otherSource }))
    await s.action({
      op: 'room',
      command: { kind: 'task', id, target, task: '接力验证', choices },
    })
    const round = room.rounds.at(-1)
    await until(() => round.state !== '执行中')
    return round
  }
  const client = s.clients.get(member.id)
  const original = client.prompt.bind(client)
  client.prompt = async () => ({ stopReason: 'end_turn', usage: { totalTokens: 0 } })
  for (let i = 0; i < 2; i++) assert.equal((await run(member.id)).state, '失败')
  client.prompt = original
  return { s, team, member, run }
}

test('隔离 MiMo 连续零 token 空回复后，群内自动接手且不再发一次，单独点名成功立即恢复', async (ctx) => {
  const { s, member, run } = await setup(ctx)
  const round = await run()
  assert.equal(round.state, '完成', round.reason)
  assert.ok(round.steps[0].actorId)
  assert.match(round.steps[0].attempts[0].reason, /连续.*空回复/)
  const calls = s.book.page(0).filter((x) => x.name === mimo)
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.isolated && c.tokens === 0 && c.state === '空回复'))
  assert.equal((await run(member.id)).state, '完成')
  const next = await run()
  assert.equal(next.state, '完成', next.reason)
  assert.equal(next.steps[0].actorId, undefined)
})

test('其他成员失败时不会让冷却中的 MiMo 接手', async (ctx) => {
  const { s, member, team, run } = await setup(ctx, ['WorkBuddy', mimo, 'MiniMax Code', 'DSH'])
  s.clients.get(team[0].id).prompt = async () => {
    throw Error('原生服务报错')
  }
  const round = await run()
  assert.equal(round.state, '完成', round.reason)
  assert.ok(round.steps[0].actorId && round.steps[0].actorId !== member.id)
  assert.equal(s.book.page(0).filter((c) => c.name === mimo).length, 2)
})

test('冷却不允许用需确认的 API 接手，也不会悄悄发第三次', async (ctx) => {
  const { s, run } = await setup(ctx, [mimo, 'DSH'])
  const round = await run('all', 'API Key')
  assert.equal(round.state, '失败')
  assert.match(round.reason, /连续.*空回复/)
  assert.equal(s.book.page(0).length, 2)
})

test('关闭自动接手后保留用户指定的原成员和顺序', async (ctx) => {
  const { s, run } = await setup(ctx, [mimo, 'DSH'], { autoTakeover: false })
  const round = await run()
  assert.equal(round.state, '完成', round.reason)
  assert.equal(round.steps[0].actorId, undefined)
  assert.deepEqual(
    s.book.page(0).map((c) => c.name),
    ['DSH', mimo, mimo, mimo],
  )
})

const now = 1_800_000_000_000
const route = { name: mimo, model: 'xiaomi/mimo-v2.6-flash', isolated: true }
const source = '原生默认'
const recent = { ...route, source, state: '空回复', tokens: 0, end: now - 10_000 }
const previous = { ...recent, end: now - 20_000 }
const records = [recent, previous]

test('只冷却隔离下同应用、同型号、同额度的连续失败，原生调用不参与判定', () => {
  assert.equal(mimoCoolingDown(records, route, source, now), true)
  assert.equal(mimoCoolingDown(records, { ...route, isolated: false }, source, now), false)
  assert.equal(mimoCoolingDown(records, { ...route, name: 'DSH' }, source, now), false)
  assert.equal(mimoCoolingDown(records, { ...route, model: 'xiaomi/mimo-v2.6-pro' }, source, now), false)
  assert.equal(mimoCoolingDown(records, route, 'API Key', now), false)
  assert.equal(mimoCoolingDown([{ ...recent, isolated: false }, previous], route, source, now), false)
  const native = { ...recent, isolated: false, state: '成功', tokens: 50, end: now }
  assert.equal(mimoCoolingDown([native, ...records], route, source, now), true)
})

test('老记录、未知额度、无 token 报告或中间有其他结果均不应触发冷却', () => {
  for (const invalid of [
    { isolated: undefined },
    { tokens: undefined },
    { tokens: 8 },
    { state: '已中断' },
    { state: '成功' },
    { state: '失败' },
    { end: now + 1 },
  ])
    assert.equal(mimoCoolingDown([{ ...recent, ...invalid }, ...records], route, source, now), false)
  assert.equal(
    mimoCoolingDown(
      records.map((c) => ({ ...c, source: '未知' })),
      route,
      '未知',
      now,
    ),
    false,
  )
})

test('失败过于分散不冷却，距末次失败满五分钟自动恢复', () => {
  const old = { ...recent, end: recent.end - 300_000 }
  assert.equal(mimoCoolingDown([recent, old], route, source, now), false)
  assert.equal(mimoCoolingDown(records, route, source, recent.end + 299_999), true)
  assert.equal(mimoCoolingDown(records, route, source, recent.end + 300_000), false)
})
