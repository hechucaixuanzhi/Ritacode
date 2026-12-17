import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'

const names = ['OpenCode', 'MiMo Code', 'StepCode']
async function until(condition) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > 15000) throw Error('transport recovery timed out')
    await sleep(15)
  }
}
function host(ctx) {
  mkdirSync('.local', { recursive: true })
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/drop-test-')), true)
  ctx.after(() => s.close())
  return s
}
function lose(c) {
  c.close('原生进程退出 2')
  throw Error('原生进程退出 2')
}
function observe(s, respond) {
  const calls = []
  const install = (t) => {
    const c = s.clients.get(t.id)
    if (!c) return
    c.prompt = async (prompt) => {
      calls.push({
        name: t.name,
        model: t.model,
        prompt,
        c,
        isolated: t.isolated,
        cwd: t.cwd,
        access: t.access,
      })
      const answer = await respond(t, c, calls)
      if (answer) s.add(t, 'answer', answer)
      return { stopReason: 'end_turn' }
    }
  }
  for (const t of s.threads) install(t)
  const connect = s.connect.bind(s)
  s.connect = async (t, ...args) => {
    await connect(t, ...args)
    install(t)
  }
  return calls
}
async function room(ctx) {
  const s = host(ctx)
  const id = await s.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '连接测试',
      cwd: s.cwd,
      members: names.map((name, i) => ({ name, role: ['设计', '执行', '独立复核'][i] })),
    },
  })
  const r = s.rooms.list[0]
  const team = r.members.map(({ id }) => s.thread(id))
  await until(() => team.every((t) => t.online))
  await s.action({ op: 'model', id: team[0].id, value: 'demo-large' })
  const action = (kind, options = {}) => s.action({ op: 'room', command: { kind, id, ...options } })
  const task = () =>
    action('task', {
      task: '跨应用交付',
      target: 'all',
      choices: team.map((t) => ({ id: t.id, model: t.model, source: '未知', unavailable: !t.online })),
    })
  const done = async () => {
    await until(() => r.rounds.at(-1)?.state !== '执行中')
    return r.rounds.at(-1)
  }
  return { s, r, team, action, task, done }
}
const attempts = (t) =>
  t.items.filter((i) => i.kind === 'note' && i.value.includes('尝试按原模型重连一次'))
test('a real transport exit before group dispatch reconnects the saved model, without replacing any role', async (ctx) => {
  const { s, team, task, done } = await room(ctx)
  const [first] = team
  s.clients.get(first.id).close('RPC 连接中断')
  assert.equal(s.snapshot().threads.find((x) => x.id === first.id).reconnectable, true)
  const calls = observe(s, () => '完成')
  await task()
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.deepEqual(
    calls.map((x) => x.name),
    names,
  )
  assert.ok(!s.snapshot().threads.find((x) => x.id === first.id).reconnectable)
  assert.equal(calls[0].model, 'demo-large')
  assert.equal(attempts(first).length, 1)
  assert.equal(first.items.filter((x) => x.kind === 'user').length, 1)
  assert.ok(round.steps.every((step) => !step.actorId && !step.attempts))
})

test('a clean transport loss replays the exact prompt once with the same access, directory and model', async (ctx) => {
  const { s, team, task, done } = await room(ctx)
  const calls = observe(s, (t, c, history) => (history.length === 1 ? lose(c) : '完成'))
  await task()
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.deepEqual(
    calls.map((x) => x.name),
    [names[0], ...names],
  )
  assert.notEqual(calls[0].c, calls[1].c)
  for (const key of ['model', 'prompt', 'cwd', 'access', 'isolated'])
    assert.equal(calls[0][key], calls[1][key])
  assert.equal(team[0].items.filter((x) => x.kind === 'user').length, 1)
  assert.equal(attempts(team[0]).length, 1)
  assert.equal(round.steps[0].actorId, undefined)
})

test('persistent network failure hands off after one reconnect, retaining both attempts in the original range', async (ctx) => {
  const { s, team, task, done } = await room(ctx)
  const calls = observe(s, (t) => {
    if (t === team[0]) throw Error('read ECONNRESET')
    return '完成'
  })
  await task()
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.deepEqual(
    calls.map((x) => x.name),
    [names[0], names[0], names[1], names[1], names[2]],
  )
  const step = round.steps[0]
  assert.equal(step.actorId, team[1].id)
  assert.equal(step.attempts.length, 1)
  const attempt = step.attempts[0]
  assert.equal(attempt.id, team[0].id)
  assert.match(attempt.reason, /ECONNRESET/)
  assert.equal(attempts({ items: team[0].items.slice(attempt.from, attempt.end) }).length, 1)
})

test('a detached member is tried only once even if its first request after reconnect drops', async (ctx) => {
  const { s, team, task, done } = await room(ctx)
  s.clients.get(team[0].id).close('连接中断')
  const calls = observe(s, (t, c) => (t === team[0] ? lose(c) : '完成'))
  await task()
  const round = await done()
  assert.equal(round.state, '完成', round.reason)
  assert.equal(attempts(team[0]).length, 1)
  assert.equal(calls.filter((x) => x.name === names[0]).length, 1)
  assert.equal(round.steps[0].actorId, team[1].id)
})

test('manual disconnect, HTTP errors, empty answers, approval or tool evidence never trigger a network retry', async (ctx) => {
  for (const mode of ['manual', '403', 'empty', 'approval', 'tools', 'partial']) {
    const { s, team, task, done } = await room(ctx)
    const [first] = team
    if (mode === 'manual') {
      s.disconnect(first)
      assert.ok(!s.snapshot().threads.find((x) => x.id === first.id).reconnectable)
    }
    const calls = observe(s, (t, c) => {
      if (t !== first) return '正常完成'
      if (mode === '403') throw Error('403 real_name_required')
      if (mode === 'empty') return ''
      if (mode === 'approval') s.rooms.blockTakeover(t)
      if (mode === 'tools')
        s.observe(t, {
          sessionUpdate: 'tool_call',
          toolCallId: 'a',
          kind: 'execute',
          title: '测试命令',
          status: 'in_progress',
        })
      if (mode === 'partial') s.add(t, 'answer', '已写入一部分')
      return lose(c)
    })
    await task()
    const round = await done()
    assert.equal(attempts(first).length, 0, mode)
    assert.equal(calls.filter((x) => x.name === names[0]).length, mode === 'manual' ? 0 : 1, mode)
    if (mode === 'approval') assert.equal(round.state, '失败')
  }
})

test('a user pause during reconnect invalidates the pending send and stops takeover', async (ctx) => {
  const { s, team, task, action, done } = await room(ctx)
  const calls = observe(s, (t, c) => lose(c))
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const preflight = s.preflight.bind(s)
  let count = 0
  s.preflight = async (jobs) => {
    if (++count === 2) await gate
    return preflight(jobs)
  }
  await task()
  await until(() => count === 2)
  await action('pause', { expected: team[0].id })
  release()
  await sleep(50)
  assert.equal((await done()).state, '已暂停')
  assert.equal(calls.length, 1)
  assert.equal(team[0].online, false)
})

test('a changed model, billing channel or workspace policy prevents reconnect and transfer', async (ctx) => {
  for (const mode of ['isolation', 'model', 'channel', 'access']) {
    const { s, task, done } = await room(ctx)
    const calls = observe(s, (t, c) => {
      if (mode === 'isolation') t.isolated = false
      if (mode === 'model') t.model = 'demo-small'
      if (mode === 'channel') s.status[t.name].channel = 'changed'
      if (mode === 'access') t.access = 'full'
      return lose(c)
    })
    await task()
    const round = await done()
    assert.equal(round.state, '失败', mode)
    assert.equal(calls.length, 1, mode)
  }
})

test('disconnecting a room also clears the retry eligibility of an already dropped member', async (ctx) => {
  const { s, team, action } = await room(ctx)
  s.clients.get(team[0].id).close('连接中断')
  assert.ok(s.snapshot().threads.some((t) => t.reconnectable))
  await action('disconnect')
  assert.ok(!s.snapshot().threads.some((t) => t.reconnectable))
})

test('ordinary chat and manual relay retain one user turn and no stale interruption after recovery', async (ctx) => {
  for (const relay of [false, true]) {
    const s = host(ctx)
    const [id] = s.start([names[0]], s.cwd)
    await until(() => s.thread(id).online)
    const calls = observe(s, (t, c, h) => (h.length === 1 ? lose(c) : '完成'))
    const text = '恢复当前任务'
    const model = s.thread(id).model
    if (relay)
      await s.action({
        op: 'relay',
        id,
        text,
        steps: [
          { name: names[0], model, role: '实现' },
          { name: names[0], model, role: '核对' },
        ],
      })
    else await s.action({ op: 'send', jobs: [{ id, text, model, source: '未知' }], parallel: false })
    await until(() => !s.thread(id).busy && !s.relays.has(id))
    const t = s.thread(id)
    assert.equal(calls.length, relay ? 3 : 2)
    assert.equal(t.items.filter((x) => x.kind === 'user').length, 1)
    assert.equal(attempts(t).length, 1)
    assert.ok(!t.checkpoint && t.online)
  }
})

test('a delegated review reconnects only the child and keeps the original two-call budget untouched', async (ctx) => {
  const s = host(ctx)
  const [id] = s.start([names[0]], s.cwd)
  await until(() => s.thread(id).online)
  let dropped = false
  const calls = observe(s, (t, c, history) => {
    if (t.name === names[1]) {
      if (!dropped) {
        dropped = true
        return lose(c)
      }
      return '复核完成'
    }
    if (history.length > 1) return '已汇总'
    const requestId = history[0].prompt.match(/RITA_CALL \{"requestId":"([a-f0-9]{16})"/)?.[1]
    return (
      'RITA_CALL ' +
      JSON.stringify({ requestId, tool: 'request_review', agent: names[1], task: '独立检查' })
    )
  })
  const t = s.thread(id)
  await s.action({
    op: 'send',
    jobs: [
      {
        id,
        text: '请伙伴复核',
        model: t.model,
        source: '未知',
        team: { agents: names.slice(1), files: [] },
      },
    ],
    parallel: false,
  })
  await until(() => !t.busy)
  assert.deepEqual(
    calls.map((x) => x.name),
    [names[0], names[1], names[1], names[0]],
  )
  assert.equal(t.team.steps.length, 1)
  assert.ok(t.team.steps[0].review)
  assert.equal(t.team.steps[0].state, '已回复')
  assert.equal(attempts(t).length, 1)
  assert.equal(s.members.size, 0)
})

test('a failed reconnect leaves a single recoverable checkpoint and no active client', async (ctx) => {
  const s = host(ctx)
  const [id] = s.start([names[0]], s.cwd)
  const t = s.thread(id)
  await until(() => t.online)
  const calls = observe(s, () => {
    throw Error('read ECONNRESET')
  })
  await s.action({
    op: 'send',
    jobs: [{ id, text: '重连失败后保留进度', model: t.model, source: '未知' }],
    parallel: false,
  })
  await until(() => !t.busy)
  assert.equal(calls.length, 2)
  assert.equal(t.checkpoint?.mode, '中断')
  assert.equal(t.checkpoint?.userIndex, 0)
  assert.equal(t.items.filter((x) => x.kind === 'user').length, 1)
  assert.equal(s.clients.size, 0)
})
