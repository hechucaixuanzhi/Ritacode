// Only server rendering. No Electron, account, service, or network is needed.
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

mkdirSync('.local', { recursive: true })
const file = join(mkdtempSync(resolve('.local/room-members-ui-')), 'room.mjs')
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { RoomChat,queuedMember } from './ui/rooms.tsx'
      export { reorder, roomModels } from './ui/roomMembers.tsx'
    `,
  },
  outfile: file,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
})
const { RoomChat, reorder, roomModels, queuedMember } = await import(pathToFileURL(file).href)

function fixture() {
  const names = [
    'WorkBuddy',
    'MiniMax Code',
    'MiMo Code',
    'DSH',
    'OpenCode',
    'StepCode',
    'Pi Agent Desktop',
    'Claude Code',
  ]
  const agents = names.map((name, i) => ({ name, entry: 'app-' + i, ready: true }))
  const threads = agents.map(({ name, entry }, i) => ({
    id: String(i),
    name,
    origin: entry,
    roomId: 'group',
    online: true,
    state: '已连接',
    cwd: 'project',
    model: 'id-' + i,
    models: [
      { id: 'id-' + i, name: '模型 ' + i },
      { id: 'other-' + i, name: '备选 ' + i },
    ],
    items: [],
    asks: [],
  }))
  const room = {
    id: 'group',
    title: '测试群聊',
    rounds: [],
    members: threads.map((t) => ({ id: t.id, role: '角色 ' + t.id, planOnly: t.id === '2' })),
  }
  const s = { agents, threads, rooms: [room], prefs: {}, cwd: 'project', outbox: {} }
  return {
    s,
    room,
    threads,
    render: (details = false, value = '任务') =>
      renderToStaticMarkup(createElement(RoomChat, { s, room, details, value })),
  }
}

test('旧群直接交任务，无需配置分工、模型和顺序', () => {
  const { render } = fixture()
  assert.match(render(true), /修改群名/)
  assert.match(render(true), /归档群聊/)
  assert.match(render(false), /SOTA 负责分工和复审/)
  assert.doesNotMatch(render(true), /接力模型|上移 |下移 |指定分工|接力顺序|成员模型|保存分工/)
})

test('群偏好只在设置里显示，重新派单的旧失败记录折叠保留', () => {
  const { render, room, threads } = fixture()
  room.managed = true
  room.preference = {
    mode: 'only',
    choices: [{ name: 'WorkBuddy' }, { name: 'MiMo Code', model: 'mimo-fast' }],
  }
  assert.match(render(true), /子任务只用 WorkBuddy、MiMo Code · mimo-fast/)
  assert.doesNotMatch(render(), /清除长期偏好/)
  room.rounds.push({
    managed: true,
    state: '完成',
    task: '任务',
    at: 1,
    steps: [
      {
        node: 'a',
        id: '0',
        tier: '快速任务',
        model: 'fast',
        from: 0,
        end: 0,
        state: '失败',
        error: '离线',
      },
      { node: 'a', id: '2', tier: '快速任务', model: 'mimo-fast', from: 0, end: 1, state: '完成' },
    ],
  })
  threads[2].items = [{ kind: 'answer', value: '第二次成功' }]
  assert.match(render(), /<details class="step-retries">.*离线.*<\/details>.*第二次成功/s)
})

test('SOTA 返回的机器计划不可见，同时展示并行任务，结束后仍保留验收凭据', () => {
  const { render, room, threads } = fixture()
  room.managed = true
  const round = { managed: true, state: '执行中', task: '运行测试', at: 1, steps: [] }
  room.rounds.push(round)
  assert.match(render(), /SOTA 正在准备任务/)
  threads[0].items = [{ kind: 'answer', value: 'internal-plan-json' }]
  threads[1].items = [
    { kind: 'answer', value: '模块报告' },
    { kind: 'tool', value: '终端调用' },
  ]
  threads[2].items = [{ kind: 'answer', value: '快速报告' }]
  round.steps.push(
    {
      id: '0',
      from: 0,
      end: 1,
      model: 'sota1',
      tier: 'SOTA',
      state: '完成',
      summary: '两项可以同时执行',
    },
    { id: '1', from: 0, end: 2, model: 'module', tier: '模块执行', state: '执行中' },
    { id: '2', from: 0, end: 1, model: 'quick', tier: '快速任务', state: '执行中' },
  )
  const html = render()
  assert.doesNotMatch(html, /internal-plan-json|跳过|全群接力|成员模型/)
  assert.match(html, /两项可以同时执行/)
  assert.match(html, /2 项并行执行/)
  assert.match(html, /模块报告.*快速报告/s)
  assert.match(html, /<details class="step-info">.*终端调用.*<\/details>/s)
  round.state = '已暂停'
  for (const step of round.steps.slice(1)) step.state = '已暂停'
  assert.match(render(), /继续任务/)
  assert.doesNotMatch(render(), /接力起点/)
})

test('上下移动只改变顺序，保留原成员、分工及仅方案设置', () => {
  const { room } = fixture()
  const before = structuredClone(room.members)
  const moved = reorder(room.members, 2, -1)
  assert.deepEqual(moved[1], before[2])
  assert.deepEqual(reorder(moved, 1, 1), before)
  assert.deepEqual(room.members, before)
  assert.equal(reorder(room.members, 0, -1), room.members)
  assert.equal(reorder(room.members, 7, 1), room.members)
})

test('新群模型按工作目录、写入隔离、实际应用入口和可用状态区分', () => {
  const { s, threads } = fixture()
  const t = threads[0]
  const models = (cwd = 'project', isolated = true, loaded) =>
    roomModels(s, t.name, cwd, isolated, loaded)
  assert.equal(models(), t.models)
  assert.equal(models('other'), undefined)
  assert.equal(models('project', false), undefined)
  t.origin = 'other-app'
  assert.equal(models(), undefined)
  const preview = [{ id: 'preview', name: '原生预览' }]
  s.agents[0].preview = { models: preview }
  assert.equal(models(), preview)
  assert.equal(models('other'), undefined)
  assert.equal(models('project', false), undefined)
  assert.equal(models('other', false, t.models), t.models)
  s.agents[0].auth = '需登录'
  assert.equal(models('project', true, t.models), undefined)
})

test('历史任务保留原分工、实际接手者和当时的模型，不混入当前模型', () => {
  const { threads, room, render } = fixture()
  room.rounds.push({
    task: '交付',
    state: '完成',
    at: 1,
    steps: [
      { id: '0', actorId: '1', role: '检查旧版页面', state: '完成', from: 0, end: 1 },
      { id: '1', state: '完成', from: 1, end: 2 },
    ],
  })
  threads[1].items.push(
    { kind: 'answer', value: '已经检查', model: 'previous-model' },
    { kind: 'answer', value: '复核完成' },
  )
  const html = render()
  assert.ok(html.includes('接手 WorkBuddy · 检查旧版页面'))
  assert.ok(html.includes('title="previous-model"'))
  assert.doesNotMatch(html, /value="id-1" selected=""/)
  assert.equal(html.split('已经检查').length, 2)
  assert.equal(html.split('复核完成').length, 2)
})

test('仅对可恢复的原生断线放行发送，点名不改发他人，排队保留原有条件', () => {
  const { s, room, threads, render } = fixture()
  const t = threads[0]
  Object.assign(t, { online: false, state: '已断开', reconnectable: true })
  const mention = () => render(false, '@WorkBuddy 交付')
  assert.match(mention(), /按原模型重连一次/)
  assert.doesNotMatch(mention(), /<button class="primary" disabled/)
  t.reconnectable = false
  assert.match(mention(), /<button class="primary" disabled/)
  t.reconnectable = true
  s.outbox[room.id] = {
    entries: [{ key: 'test', text: '排队任务', targets: [{ name: 'StepCode', model: 'demo' }] }],
  }
  assert.match(mention(), /<button class="primary" disabled/)
  assert.doesNotMatch(mention(), /按原模型重连一次/)
})

test('a drop between selecting a next model and enqueue never reverts to the previous model', () => {
  const { threads } = fixture()
  const t = threads[0]
  const choice = t.models[1].id
  t.online = false
  t.models = []
  assert.deepEqual(queuedMember(t, choice, true), { name: t.name, model: choice })
  t.online = true
  assert.deepEqual(queuedMember(t, choice, true), { name: t.name, model: choice, unavailable: true })
  assert.notEqual(queuedMember(t, choice, true).model, t.model)
})
