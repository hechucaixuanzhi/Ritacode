import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'
import { WorkspaceScope } from '../src/workspaceScope.ts'
test('无人值守群使用私有副本写入，复审收到成品，审批请求不会滞留', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rita-unattended-'))
  const s = new Service(process.cwd(), dir, true)
  t.after(() => s.close())
  s.prefs.autoConnect = false
  const names = ['WorkBuddy', 'MiniMax Code']
  await Promise.all(names.map((n) => s.warm(n)))
  await s.action({
    op: 'tiersSave',
    tiers: { sota: names.map((name) => ({ name, model: 'demo-large' })), quick: [], module: [] },
  })
  const act = (command) => s.action({ op: 'room', command })
  const id = await act({
    kind: 'create',
    managed: true,
    title: '',
    members: [],
    cwd: s.cwd,
    skipMemory: true,
  })
  const room = s.rooms.list.find((r) => r.id === id)
  assert.equal(room.access, 'auto')
  await assert.rejects(
    Promise.resolve().then(() => s.action({ op: 'access', id, mode: 'auto', isolated: false })),
  )
  const old = s.connectGroup.bind(s)
  let seen = false,
    blocked = false,
    writes = 0,
    restored = false
  s.connectGroup = async (th, ...args) => {
    await old(th, ...args)
    const c = s.clients.get(th.id)
    s.scopes.set(c, new WorkspaceScope(dir, th.cwd))
    c.prompt = async (body) => {
      const key = s.rooms.managed.slot(th).step.node
      if (key === '$lead')
        s.add(
          th,
          'answer',
          JSON.stringify({
            steps: [{ id: 'make', tier: 'quick', files: ['out.json'], task: '写入指定结果' }],
          }),
        )
      else if (key === 'make') {
        if (!body.includes('<<<RITA_FILE out.json>>>')) throw Error('缺失文件协议')
        c.decide = (_key, yes) => {
          blocked = !yes
        }
        c.events.ask({
          key: 'not-a-grant',
          title: 'echo skip',
          kind: 'execute',
          allow: true,
          detail: '{}',
        })
        writes++
        const first = writes === 1
        if (!first) restored = body.includes('4728') && readdirSync(s.cwd).length === 0
        s.add(
          th,
          'answer',
          first
            ? '<<<RITA_FILE out.json>>>\n{"testTag":4728}\n<<<RITA_END>>>\n<<<RITA_FILE other.json>>>\n{}\n<<<RITA_END>>>'
            : '<<<RITA_FILE out.json>>>\n{"testTag":4739}\n<<<RITA_END>>>\n完成静态检查',
        )
      } else if (key === '$review') {
        seen = body.includes('4739') && body.includes('out.json')
        s.add(
          th,
          'answer',
          JSON.stringify({ decision: seen ? 'pass' : 'fail', summary: '读回了指定值' }),
        )
      }
      return { stopReason: 'end_turn' }
    }
  }
  await act({
    kind: 'task',
    id,
    target: 'all',
    task: '创建 out.json。仅使用文件读写工具，不执行命令。',
    files: ['out.json'],
    choices: [],
  })
  const r = room.rounds[0]
  const until = Date.now() + 32000
  while (r.state === '执行中' && Date.now() < until) await wait(100)
  assert.equal(r.state, '完成', JSON.stringify([r.reason, r.steps.map((x) => [x.node, x.error])]))
  assert.ok(blocked && seen && restored)
  assert.ok(s.threads.every((x) => !x.asks.length))
  assert.deepEqual(readdirSync(s.cwd), ['out.json'])
  assert.equal(JSON.parse(readFileSync(join(s.cwd, 'out.json'))).testTag, 4739)
  assert.equal(r.steps.length, 4)
})
test('无人值守禁止绕过总控派单，初次派单与继续均不能扩大指定清单', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rita-boundary-'))
  const s = new Service(process.cwd(), dir, true)
  t.after(() => s.close())
  s.prefs.autoConnect = false
  const names = ['WorkBuddy', 'MiniMax Code']
  await Promise.all(names.map((n) => s.warm(n)))
  await s.action({
    op: 'tiersSave',
    tiers: { sota: names.map((name) => ({ name, model: 'demo-large' })), quick: [], module: [] },
  })
  const act = (command) => s.action({ op: 'room', command })
  const id = await act({
    kind: 'create',
    managed: true,
    title: '',
    members: [],
    cwd: s.cwd,
    skipMemory: true,
  })
  const room = s.rooms.list.find((x) => x.id === id)
  const request = {
    kind: 'task',
    id,
    task: '请写 out.json',
    target: 'all',
    files: ['out.json'],
    choices: [],
  }
  const plan = [
    { id: 'make', tier: 'quick', files: ['out.json', 'notes.md'], task: '写文件', dependsOn: [] },
  ]
  const started = []
  const old = s.connectGroup.bind(s)
  s.connectGroup = async (th, ...args) => {
    started.push(s.rooms.managed.slot(th)?.step.node)
    await old(th, ...args)
    s.clients.get(th.id).prompt = async () => {
      s.add(th, 'answer', JSON.stringify({ steps: plan }))
      return { stopReason: 'end_turn' }
    }
  }
  await act(request)
  const r = room.rounds[0]
  const until = Date.now() + 20000
  while (r.state === '执行中' && Date.now() < until) await wait(50)
  assert.ok(started.length && started.every((x) => x === '$lead'), JSON.stringify(started))
  assert.match(r.reason, /超出用户指定/)
  r.schedule.plan = plan
  await assert.rejects(async () => act({ id, kind: 'resume', choices: [] }), /超出用户指定/)
  await assert.rejects(async () => act({ ...request, target: room.members[0].id }), /无人值守/)
  assert.deepEqual(readdirSync(s.cwd), [])
})
