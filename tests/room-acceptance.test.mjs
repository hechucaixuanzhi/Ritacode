import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Service } from '../dist/service.cjs'

async function until(check) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 10000) throw Error('room acceptance timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

async function setup(ctx) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/room-accept-'))
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  const act = (command) => s.action({ op: 'room', command })
  const id = await act({
    kind: 'create',
    title: '订单测试',
    cwd: s.cwd,
    members: [
      { name: 'OpenCode', role: '汇总订单' },
      { name: 'MiniMax Code', role: '复核交付' },
    ],
  })
  const room = s.rooms.list.find((r) => r.id === id)
  const members = room.members.map((m) => s.thread(m.id))
  await until(() => members.every((t) => t.online))
  async function dispatch(task, replies, files) {
    const calls = []
    for (const [i, t] of members.entries()) {
      const c = s.clients.get(t.id)
      c.prompt = async (text) => {
        calls.push(text)
        const reply = replies[i]
        s.add(t, 'answer', typeof reply === 'function' ? reply() : reply)
        return { stopReason: 'end_turn' }
      }
    }
    await act({
      kind: 'task',
      id,
      task,
      files,
      target: 'all',
      choices: members.map((t) => ({ id: t.id, model: t.model, source: '未知' })),
    })
    const round = room.rounds.at(-1)
    await until(() => round.state !== '执行中')
    return { round, calls }
  }
  return { s, dispatch }
}

test('room stops on a reported failure even if the transport returned normally', async (ctx) => {
  const { dispatch } = await setup(ctx)
  const replies = [
    '未完成，找不到 orders.csv，未生成 summary.json。',
    '核查失败，未找到交付文件，无法验收。',
  ]
  const { round, calls } = await dispatch('生成 summary.json 并复核', replies)
  assert.equal(round.state, '失败')
  assert.deepEqual(
    round.steps.map((x) => x.state),
    ['失败', '已跳过'],
  )
  assert.equal(calls.length, 1)
  assert.match(round.reason, /OpenCode/)
  const final = await dispatch('核查订单合计', ['结果交给下一位。', replies[1]])
  assert.deepEqual(
    final.round.steps.map((x) => x.state),
    ['完成', '失败'],
  )
  assert.equal(final.round.state, '失败')
  assert.match(final.round.reason, /MiniMax Code/)
})

test('room only accepts fresh deliverables and preserves the evidence after restart', async (ctx) => {
  const { s, dispatch } = await setup(ctx)
  const file = join(s.cwd, 'summary.json')
  const task = '读取 orders.csv 并生成 summary.json'
  const replies = ['已完成汇总', '已核查结果']
  const missing = await dispatch(task, replies)
  assert.equal(missing.calls.length, 2)
  assert.equal(missing.round.state, '失败')
  assert.match(missing.round.reason, /summary\.json/)
  writeFileSync(file, '{"count":4}')
  const stale = await dispatch(task, replies)
  assert.equal(stale.round.state, '失败')
  const done = await dispatch(
    '执行订单任务',
    [
      () => {
        writeFileSync(file, '{"count":5}')
        return '已写出文件'
      },
      replies[1],
    ],
    ['summary.json'],
  )
  assert.equal(done.round.state, '完成')
  assert.match(done.round.verification, /summary\.json/)
  assert.doesNotMatch(done.round.verification, /count/)
  const text = await dispatch('解释订单规则', replies)
  assert.match(text.round.verification, /待核对|待复核/)
  s.close()
  const restored = new Service(process.cwd(), s.dir, true)
  ctx.after(() => restored.close())
  assert.equal(restored.rooms.list[0].rounds[2].verification, done.round.verification)
})
