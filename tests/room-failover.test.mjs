import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'

const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code', 'DSH', 'OpenCode', 'StepCode']
async function until(check) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 15000) throw Error('relay timed out')
    await sleep(15)
  }
}

async function group(ctx, roles, options = {}) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/room-failover-'))
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  const id = await s.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '容错验证',
      cwd: s.cwd,
      members: roles.map((role, i) => ({ name: names[i], role })),
      ...options,
    },
  })
  const room = s.rooms.list.find((x) => x.id === id)
  const team = room.members.map((m) => s.thread(m.id))
  await until(() => team.every((t) => t.online))
  const choices = team.map((t) => ({ id: t.id, model: t.model, source: '未知' }))
  const action = (kind, options = {}) => s.action({ op: 'room', command: { kind, id, ...options } })
  const task = (options = {}) => action('task', { task: '接力验证', target: 'all', choices, ...options })
  const current = () => room.rounds.at(-1)
  const done = async () => {
    await until(() => current().state !== '执行中')
    return current()
  }
  const calls = []
  const script = (respond) => {
    for (const [i, t] of team.entries()) {
      const c = s.clients.get(t.id)
      if (!c) continue
      c.prompt = async (text) => {
        calls.push({ i, text, planOnly: s.rooms.planOnly(t) })
        const value = await respond(i, text, t)
        if (value) s.add(t, 'answer', value)
        return { stopReason: 'end_turn' }
      }
    }
  }
  return { s, room, team, calls, current, choices, script, action, task, done, dir }
}

test('six participants absorb two native failures, retain original roles, independently verify and recover the transcript', async (ctx) => {
  const { s, room, team, calls, script, task, done, dir } = await group(ctx, [
    '产品',
    'UI',
    '架构',
    '数据方案',
    '实现',
    '独立复核',
  ])
  assert.equal(room.autoTakeover, true)
  assert.ok(room.isolated && team.every((t) => t.isolated))
  script((i, text, t) => {
    if (i === 3) {
      s.add(t, 'answer', '部分结果 271828')
      s.add(t, 'tool', 'private-tool-content')
      throw Error('需要登录，服务不可用 sk-123456789')
    }
    if (i === 4) {
      writeFileSync(join(t.cwd, 'index.html'), '<p>demo</p>')
      return '已完成页面，供复核'
    }
    if (i === 5) throw Error('403 Identity verification required')
    if (text.includes('本次接手第 4 位')) return '数据方案已补齐'
    if (text.includes('本次接手第 6 位')) return '完成独立复核'
    return '正常结果-' + i
  })
  await task({ task: '前四位只输出方案。\n最终生成 index.html', files: ['index.html'] })
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 1, 2, 3, 0, 4, 5, 0],
  )
  assert.deepEqual(
    round.steps.map((x) => x.id),
    team.map((t) => t.id),
  )
  assert.ok(round.steps.every((x) => x.state === '完成'))
  assert.equal(round.steps[3].actorId, team[0].id)
  assert.equal(round.steps[5].actorId, team[0].id)
  assert.equal(round.steps[3].attempts[0].id, team[3].id)
  assert.match(round.steps[3].attempts[0].reason, /需要登录/)
  assert.doesNotMatch(round.steps[3].attempts[0].reason, /sk-123456789/)
  assert.match(round.steps[5].attempts[0].reason, /403/)
  assert.match(calls[4].text, /分工是 数据方案/)
  assert.match(calls[4].text, /部分结果 271828/)
  assert.match(calls[5].text, /数据方案已补齐/)
  assert.doesNotMatch(calls[5].text, /部分结果 271828/)
  assert.ok(calls.every((x) => !x.text.includes('private-tool-content')))
  assert.match(calls[7].text, /已完成页面，供复核/)
  assert.match(calls[7].text, /你是最后一位/)
  assert.deepEqual(
    calls.map((x) => x.planOnly),
    [true, true, true, true, true, false, false, true],
  )
  assert.match(round.verification, /已检查文件更新/)
  assert.ok(round.steps[0].end <= round.steps[3].from)
  assert.ok(round.steps[3].end <= round.steps[5].from)
  s.close()
  const restored = new Service(process.cwd(), dir, true)
  ctx.after(() => restored.close())
  const saved = restored.rooms.list[0].rounds[0]
  assert.deepEqual(saved, round)
  const last = saved.steps[5]
  assert.equal(
    restored.thread(last.actorId).items.slice(last.from, last.end).at(-1).value,
    '完成独立复核',
  )
  assert.equal(restored.clients.size, 0)
})

test('a failed substitute is not retried even for its own later role, and an unavailable member is never sent a request', async (ctx) => {
  const { s, team, calls, choices, script, task, done } = await group(ctx, [
    '方案',
    '交互',
    '执行',
    '交付',
    '验收',
  ])
  s.disconnect(team[0])
  s.add(team[0], 'note', '登录过期')
  choices[2].unavailable = true
  script((i, text) => {
    if (i === 1) return ''
    return text.includes('本次接手') ? '补上原分工' : '已交付'
  })
  await task()
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.deepEqual(
    calls.map((x) => x.i),
    [1, 3, 3, 3, 3, 4],
  )
  assert.deepEqual(
    round.steps[0].attempts.map((x) => x.id),
    [team[0].id, team[1].id],
  )
  assert.match(round.steps[0].attempts[0].reason, /登录过期/)
  assert.match(round.steps[1].attempts[0].reason, /未重复调用/)
  assert.match(calls[1].text, /分工是 方案/)
  assert.match(calls[2].text, /分工是 交互/)
  assert.match(calls[3].text, /分工是 执行/)
  assert.ok(
    round.steps[0].end <= round.steps[1].from &&
      round.steps[1].end <= round.steps[2].from &&
      round.steps[2].end <= round.steps[3].from,
  )
})

test('a hung worker is stopped before takeover, and a late answer cannot trigger another dispatch', async (ctx) => {
  const { s, team, calls, script, task, done } = await group(ctx, ['方案', '执行', '复核'])
  s.rooms.idleMs = 350
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const old = s.clients.get(team[0].id)
  const closed = []
  script((i) => {
    if (i === 0) return gate
    closed.push(!team[0].online && !team[0].busy && old.closed)
    return '接续完成'
  })
  await task()
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.ok(closed.length && closed.every(Boolean))
  assert.match(round.steps[0].attempts[0].reason, /无进展/)
  release()
  await sleep(40)
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 1, 1, 2],
  )
  assert.equal(round.state, '完成')
})

test('auth preflight and a dying connection transfer only to eligible members without changing the recorded source', async (ctx) => {
  const { s, team, calls, script, task, done, choices } = await group(ctx, [
    '设计',
    '实现',
    '说明',
    '独立复核',
  ])
  choices[1].source = '订阅额度'
  choices[2].source = '免费积分'
  const seen = []
  s.preflight = async ([job]) => {
    seen.push([team.findIndex((t) => t.id === job.id), job.source])
    if (job.id === team[0].id) throw Error('请先在 Agent CLI 终端完成登录')
    if (job.id === team[1].id) s.disconnect(team[1])
  }
  script(() => '已完成')
  await task()
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.deepEqual(
    calls.map((x) => x.i),
    [2, 2, 2, 3],
  )
  assert.deepEqual(seen, [
    [0, '未知'],
    [2, '免费积分'],
    [1, '订阅额度'],
    [2, '免费积分'],
    [2, '免费积分'],
    [3, '未知'],
  ])
  assert.match(round.steps[0].attempts[0].reason, /终端完成登录/)
  assert.match(round.steps[1].attempts[0].reason, /连接中断/)
})

test('a substitute can be paused by actual actor and explicitly resumed by original role', async (ctx) => {
  const { s, team, calls, script, action, choices, task, done, current } = await group(ctx, [
    '方案',
    '实现',
    '复核',
  ])
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  script((i, text, t) => {
    if (i === 0) throw Error('quota exhausted')
    if (i === 1) {
      s.add(t, 'answer', '已做第一部分')
      return gate
    }
    return '完成'
  })
  await task()
  await until(() => team[1].busy)
  await assert.rejects(action('pause', { expected: team[0].id }), /成员已变化/)
  await action('pause', { expected: team[1].id })
  assert.equal(current().state, '已暂停')
  assert.equal(current().steps[0].actorId, team[1].id)
  release()
  await action('connect')
  await until(() => team.every((t) => t.online))
  script(() => '已完成')
  await action('resume', { from: team[0].id, choices })
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.equal(round.steps[0].actorId, undefined)
  assert.match(calls[2].text, /已做第一部分/)
  assert.deepEqual(
    round.steps[0].attempts.map((a) => a.id),
    [team[0].id, team[1].id],
  )
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 1, 0, 1, 2],
  )
})

test('resume can replace a final offline reviewer using an earlier non-writer without replaying earlier roles', async (ctx) => {
  const { s, team, calls, script, action, choices, task, done } = await group(ctx, [
    '设计',
    '实现',
    '复核',
  ])
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  script((i) => (i === 2 ? gate : '已交付'))
  await task()
  await until(() => team[2].busy)
  await action('pause')
  release()
  await action('resume', { from: team[2].id, choices: choices.slice(2) })
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.equal(round.steps[2].actorId, team[0].id)
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 1, 2, 0],
  )
  assert.match(calls[3].text, /分工是 复核/)
})

test('declared failures transfer, but no extra API calls, access escalation, single mentions or disabled transfers', async (ctx) => {
  const { room, team, calls, choices, script, task, done } = await group(ctx, [
    '开发',
    '执行',
    '执行',
    '验收',
  ])
  choices[1].source = 'API Key'
  script((i) => (i === 0 ? '未完成，模型额度不足' : '已完成'))
  await task()
  assert.equal((await done()).state, '完成')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 2, 1, 2, 3],
  )
  calls.length = 0
  await task({ target: team[0].id, choices: [choices[0]] })
  assert.equal((await done()).state, '失败')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0],
  )
  room.members[2].planOnly = true
  await task()
  assert.equal((await done()).state, '失败')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 0],
  )
  room.autoTakeover = false
  room.members[2].planOnly = false
  await task()
  assert.equal((await done()).state, '失败')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 0, 0],
  )
})

test('failed requests after a denied approval, workspace isolation failure or manual stop cannot transfer', async (ctx) => {
  const { s, team, calls, script, task, done, action } = await group(ctx, ['方案', '执行', '验收'])
  const first = team[0]
  const c = s.clients.get(first.id)
  const realPrompt = c.prompt.bind(c)
  script(async (i) => {
    if (i === 0) {
      await realPrompt('审批')
      throw Error('incomplete')
    }
    return '完成'
  })
  await task()
  await until(() => first.asks.length)
  await s.action({ op: 'approve', id: first.id, key: first.asks[0].key, yes: false })
  assert.equal((await done()).state, '失败')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0],
  )
  script(() => {
    throw Error('工作目录隔离 · 无法安全同步')
  })
  await task()
  assert.equal((await done()).state, '失败')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 0],
  )
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  script(() => gate)
  await task()
  await until(() => first.busy)
  await action('stop')
  release()
  await sleep(40)
  assert.equal((await done()).state, '已停止')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 0, 0],
  )
})

test('all alternate requests fail at most once per actor; the last response cannot start a cycle', async (ctx) => {
  const { team, calls, script, task, done } = await group(ctx, ['1', '2', '3', '4', '5', '6'])
  script(() => {
    throw Error('原生端 403')
  })
  await task()
  const round = await done()
  assert.equal(round.state, '失败')
  assert.deepEqual(
    calls.map((x) => x.i),
    [0, 1, 2, 3, 4, 5],
  )
  assert.equal(round.steps[0].attempts.length, team.length - 1)
  assert.equal(round.steps[0].actorId, team.at(-1).id)
  assert.ok(round.steps.slice(1).every((x) => x.state === '已跳过'))
})

test('text-only handoff keeps a later free writer on its own assignment', async (ctx) => {
  const { calls, choices, script, task, done } = await group(ctx, [
    '产品',
    '设计',
    '核算',
    '评审',
    '写入',
    '验收',
  ])
  choices[1].source = '订阅额度'
  choices[4].source = '免费积分'
  script((i) => (i === 2 || i === 3 ? '' : 'ok'))
  await task({
    task: '前四位只输出方案。\n第三位 MiMo Code：只心算\n第四位 DSH：独立核算第三步。\n第五位 OpenCode：仅写入。',
    choices,
  })
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.deepEqual(
    calls.map((c) => c.i),
    [0, 1, 2, 1, 3, 0, 4, 5],
  )
  assert.equal(calls[3].planOnly, true)
  assert.match(
    calls[3].text,
    /【本次接手范围】仅执行第3位 MiMo Code 的分工。[^\n]*\n第三位 MiMo Code：只心算$/,
  )
  assert.equal(calls[5].planOnly, true)
  assert.match(calls[5].text, /第四位 DSH：独立核算第三步。$/)
  assert.equal(calls[6].planOnly, false)
})
