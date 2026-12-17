import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
function setup(ctx) {
  fs.mkdirSync('.local', { recursive: true })
  const dir = fs.mkdtempSync(resolve('.local/settings-'))
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  return s
}
async function ready(f) {
  for (let n = 0; n < 500; n++) {
    if (f()) return
    await new Promise((r) => setTimeout(r, 24))
  }
  throw Error('startup timed out')
}
test('past roles and order survive an edit, new messages use updated assignments', async (ctx) => {
  const s = setup(ctx)
  const id = await s.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '分工测试',
      cwd: s.cwd,
      members: [
        { name: 'OpenCode', role: '原记录员', planOnly: true },
        { name: 'MiniMax Code', role: '审核' },
      ],
    },
  })
  const room = s.rooms.list[0]
  await ready(() => room.members.every((m) => s.thread(m.id).online))
  const send = async () => {
    await s.action({
      op: 'room',
      command: {
        kind: 'task',
        target: 'all',
        id,
        task: '提取行动项',
        choices: room.members.map((m) => ({ id: m.id, model: s.thread(m.id).model, source: '未知' })),
      },
    })
    await ready(() => room.rounds.at(-1).state === '完成')
  }
  await send()
  const prev = structuredClone(room.rounds[0])
  const prompt = (i) => s.rooms.prompt(room, prev, s.thread(prev.steps[i].id), i, [])
  assert.match(prompt(0), /仅在确有阻碍/)
  const bounded = { ...prev, task: '第一位只输出方案，第二位只新建 ledger.js，不运行命令。' }
  const handoff = (i) => s.rooms.prompt(room, bounded, s.thread(prev.steps[i].id), i, ['ledger.js'])
  assert.doesNotMatch(handoff(0), /直接用原生文件工具/)
  assert.match(handoff(0), /本轮用户任务[\s\S]+【当前岗位限制】第1位[\s\S]+不得查看目录、读取文件/)
  assert.doesNotMatch(handoff(1).split('本轮用户任务').at(-1), /【当前岗位限制】/)
  assert.match(handoff(1), /直接用原生文件工具/)
  bounded.steps[0].role = '手机录入与导出流程，限100字'
  assert.match(handoff(0), /【当前岗位限制】[\s\S]*本岗位回复上限为100字/)
  assert.doesNotMatch(handoff(1), /本岗位回复上限/)
  bounded.steps[0].role = '至少100字'
  assert.doesNotMatch(handoff(0), /本岗位回复上限/)
  bounded.steps[0].role = '原记录员'
  bounded.task = '只新建 expenses.csv，使用 UTF-8、英文逗号和标准 CSV 引号，禁止命令。'
  assert.match(handoff(1), /直接用原生文件工具/)
  bounded.task = '只新建 help.md，说明如何禁止命令行自动补全。'
  assert.doesNotMatch(handoff(1), /直接用原生文件工具/)
  assert.match(prompt(1), /按用户格式直接给出最终答复/)
  assert.doesNotMatch(prompt(1), /汇总最终答复、已完成的工作与未解决的问题/)
  await s.action({
    op: 'roomEdit',
    id,
    title: room.title,
    members: [
      { ...room.members[1], role: '初稿' },
      { ...room.members[0], role: '终审', planOnly: false },
    ],
  })
  await send()
  assert.deepEqual(room.rounds[0], prev)
  assert.deepEqual(
    room.rounds[0].steps.map((x) => x.role),
    ['原记录员', '审核'],
  )
  assert.deepEqual(
    room.rounds[1].steps.map((x) => x.role),
    ['初稿', '终审'],
  )
  assert.equal(room.rounds[0].steps[0].planOnly, true)
})

test('single and multi-agent model choices respect the selected workspace including warm connections', async (ctx) => {
  const s = setup(ctx)
  const other = join(s.cwd, 'other')
  fs.mkdirSync(other)
  const catalog = await s.action({ op: 'catalog', name: 'OpenCode', cwd: other, isolated: true })
  assert.ok(catalog.models.some((m) => m.id === 'demo-large'))
  assert.equal(s.snapshot().agents.find((a) => a.name === 'OpenCode').preview, undefined)
  const [id] = await s.action({ op: 'start', names: ['OpenCode'], cwd: other, model: 'demo-large' })
  await ready(() => !s.thread(id).busy)
  assert.equal(s.thread(id).model, 'demo-large')
  assert.equal(s.thread(id).cwd, other)
  await s.action({ op: 'catalog', name: 'OpenCode', cwd: s.cwd, isolated: false })
  assert.equal(s.snapshot().agents.find((a) => a.name === 'OpenCode').preview, undefined)
  await s.action({ op: 'catalog', name: 'OpenCode', cwd: s.cwd, isolated: true })
  await s.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '预选',
      cwd: s.cwd,
      members: [
        { name: 'OpenCode', role: '分析', model: 'demo-large' },
        { name: 'MiniMax Code', role: '复核', model: 'demo-large' },
      ],
    },
  })
  const room = s.rooms.list[0]
  await ready(() => room.members.every((m) => s.thread(m.id).online && !s.thread(m.id).busy))
  for (const m of room.members) assert.equal(s.thread(m.id).model, 'demo-large')
  const [invalid] = await s.action({ op: 'start', names: ['DSH'], cwd: s.cwd, model: 'gone' })
  await ready(() => !s.thread(invalid).busy)
  assert.equal(s.thread(invalid).online, false)
  assert.match(s.thread(invalid).items.at(-1).value, /预选模型不可用/)
})
test('预连接不复用已有会话，连续选取只准备一个新客户端，首发沿用所选模型', async (ctx) => {
  const s = setup(ctx)
  const name = 'OpenCode'
  await s.warm(name)
  const [first] = s.start([name], s.cwd)
  const action = { op: 'catalog', name, cwd: s.cwd, isolated: true, prepare: true }
  const [a, b] = await Promise.all([s.action(action), s.action(action)])
  assert.deepEqual(a, b)
  assert.equal(s.snapshot().threads.length, 1)
  const idle = [...s.idle].filter((t) => t.name === name)
  assert.equal(idle.length, 1)
  assert.notEqual(idle[0].id, first)
  assert.ok(idle[0].online)
  const [id] = await s.action({ op: 'start', names: [name], cwd: s.cwd, model: 'demo-large' })
  assert.equal(id, idle[0].id)
  await ready(() => !s.thread(id).busy)
  assert.equal(s.thread(id).model, 'demo-large')
  assert.equal(s.thread(first).model, 'demo-small')
  assert.ok(s.thread(first).online)
})
