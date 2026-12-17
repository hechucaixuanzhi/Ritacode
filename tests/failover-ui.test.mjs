// Render the desktop components without opening Electron or calling a native agent.
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

mkdirSync('.local', { recursive: true })
const file = join(mkdtempSync(resolve('.local/failover-ui-')), 'view.mjs')
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { App } from './ui/app.tsx'
      export { CreateRoom, RoomChat } from './ui/rooms.tsx'
      export { RelayEditor } from './ui/session.tsx'
    `,
  },
  outfile: file,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
})
const { App, CreateRoom, RoomChat, RelayEditor } = await import(pathToFileURL(file).href)
const render = (component, props) => renderToStaticMarkup(createElement(component, props))

function fixture() {
  const agents = ['MiniMax Code', 'OpenCode'].map((name) => ({
    name,
    ready: true,
    preview: { model: 'demo', models: [{ id: 'demo', name: 'demo' }] },
  }))
  const threads = agents.map((a, i) => ({
    id: String(i),
    roomId: 'room',
    cwd: process.cwd(),
    name: a.name,
    state: '已连接',
    online: true,
    asks: [],
    items: [],
    ...a.preview,
  }))
  const room = {
    id: 'room',
    title: '交接',
    rounds: [],
    archived: false,
    members: [
      { id: '0', role: '生成报告' },
      { id: '1', role: '复核报告' },
    ],
  }
  const s = {
    agents,
    threads,
    rooms: [room],
    outbox: {},
    projects: [],
    history: [],
    prefs: { idle: 30 },
    cwd: process.cwd(),
    directory: process.cwd(),
  }
  return {
    s,
    room,
    threads,
    chat: (value = '执行任务', details = false) => render(RoomChat, { room, s, value, details }),
  }
}

test('新建群和群设置不再要求配置分工，手动单聊接力保留自动接手选项', () => {
  const { s, threads, chat } = fixture()
  const creator = render(CreateRoom, { s, cwd: s.cwd })
  assert.match(creator, /SOTA 自动拆解、派单和复审/)
  assert.match(creator, /aria-label="访问权限，无人值守"/)
  assert.match(creator, /data-mode="auto" data-isolated="true"/)
  for (const html of [creator, chat('', true)])
    assert.doesNotMatch(html, /失败后自动接手|上移 |下移 |接力顺序|编辑分工/)
  const relay = render(RelayEditor, { s, t: threads[0], draft: '检查报告' })
  assert.match(relay, /aria-label="失败后自动接手"[^>]*checked/)
  assert.match(relay, /只用本轮选中的应用和模型/)
})

test('群聊不因历史成员离线而阻断自动编排，明确点名不可用成员时不会扩散', () => {
  const { threads, room, chat } = fixture()
  const blocked = /<button class="primary" disabled/
  threads[0].online = false
  threads[0].state = '失败'
  threads[0].items = [{ kind: 'note', value: '需要登录' }]
  for (const value of ['生成报告', '@全群 生成报告']) {
    assert.doesNotMatch(chat(value), /尝试自动转交分工|可用成员/)
    assert.doesNotMatch(chat(value), blocked)
  }
  assert.match(chat('@MiniMax Code 生成报告'), blocked)
  assert.match(chat('@MiniMax Code 生成报告'), /需要登录/)
  room.autoTakeover = false
  assert.doesNotMatch(chat('@全群 生成报告'), blocked)
  threads[0].items = [{ kind: 'note', value: '工作目录隔离 · 拒绝使用重定向目录' }]
  assert.match(chat('@MiniMax Code 生成报告'), blocked)
  assert.match(chat('@MiniMax Code 生成报告'), /拒绝使用重定向目录/)
})

test('换人后用实际执行者的正文、审批、跳过和状态，失败历史独立折叠', () => {
  const { room, threads, chat } = fixture()
  threads[0].items = [
    { kind: 'answer', value: '历史轮不应出现' },
    { kind: 'answer', value: '失败前的部分输出' },
    { kind: 'note', value: '连接中断' },
  ]
  threads[1].items = [
    { kind: 'answer', value: '另一轮不应出现' },
    { kind: 'answer', value: '接手人完成报告' },
    { kind: 'answer', value: '原有分工的答复' },
  ]
  threads[0].asks = [{ key: 'a', title: '旧审批' }]
  threads[1].asks = [{ key: 'b', title: '接手人审批', allow: true }]
  const round = {
    task: '接力生成报告',
    at: 1,
    state: '执行中',
    steps: [
      {
        id: '0',
        actorId: '1',
        state: '执行中',
        from: 1,
        end: 2,
        attempts: [{ id: '0', from: 1, end: 3, reason: 'MiniMax Code · 连接中断' }],
      },
      { id: '1', state: '等待中', from: 0 },
    ],
  }
  room.rounds.push(round)
  const working = chat()
  assert.match(
    working,
    /<details class="room-attempt">.*MiniMax Code 失败.*连接中断.*失败前的部分输出.*<\/details>/s,
  )
  assert.match(working, /接手 MiniMax Code · 生成报告/)
  assert.match(working, /接手人完成报告/)
  assert.match(working, /接手人审批/)
  assert.equal(working.split('连接中断').length, 2)
  assert.match(working, /停止 OpenCode 并交给下一位/)
  assert.match(working, /1\/2 · OpenCode 待审批/)
  assert.doesNotMatch(working, /不应出现|原有分工的答复|旧审批/)
  round.steps[0].state = '完成'
  round.steps[1] = { id: '1', state: '完成', from: 2, end: 3 }
  round.state = '完成'
  const done = chat()
  assert.match(done, /2\/2 完成回复 · 1 项已转交/)
  assert.equal(done.split('接手人完成报告').length, 2)
  assert.equal(done.split('原有分工的答复').length, 2)
  assert.doesNotMatch(done, /接手人审批/)
})

test('中断后按原分工继续，已完成成员能接手同一轮最后一项', () => {
  const { room, threads, chat } = fixture()
  room.rounds.push({
    at: 1,
    task: '检查报告',
    state: '失败',
    steps: [
      { id: '0', state: '完成', from: 0, end: 0 },
      { id: '1', actorId: '0', state: '失败', from: 0, end: 0 },
    ],
  })
  threads[1].online = false
  threads[1].state = '已断开'
  assert.match(chat(), /从 OpenCode 继续/)
  assert.doesNotMatch(chat(), /class="room-go" disabled/)
  room.autoTakeover = false
  assert.match(chat(), /class="room-go" disabled/)
})

test('工作目录隔离默认开启，与完全访问和自动拒绝相互独立', () => {
  const { s, room } = fixture()
  const desktop = () => render(App, { initial: s, simpleStart: true, selected: room.id })
  room.access = 'full'
  assert.match(desktop(), /data-mode="full" data-isolated="true"/)
  room.isolated = false
  room.access = 'deny'
  assert.match(desktop(), /data-mode="deny" data-isolated="false"/)
  assert.match(desktop(), /工作目录写入隔离已关闭/)
  assert.match(render(App, { initial: s, section: 4 }), /仍可能读取目录外文件或联网/)
})

test('旧单聊未存隔离选项时默认开启，连接失败展示原生握手返回的原因', () => {
  const { s, threads } = fixture()
  const thread = threads[0]
  delete thread.roomId
  thread.title = '历史会话'
  thread.state = '失败'
  thread.online = false
  thread.items = [{ kind: 'note', value: '工作目录隔离 · 拒绝目录重定向或共享文件' }]
  s.rooms = []
  s.threads = [thread]
  const page = render(App, { initial: s, simpleStart: true, selected: thread.id })
  assert.match(page, /data-mode="ask" data-isolated="true"/)
  assert.match(page, /工作目录隔离 · 拒绝目录重定向或共享文件/)
  assert.doesNotMatch(page, /未隔离/)
})

test('active step time ignores previous messages and gives way to real output and approval state', () => {
  const { room, threads, chat } = fixture()
  const startedAt = Date.now() - 65000
  const step = { id: '0', startedAt, from: 0, state: '执行中' }
  room.rounds.push({ at: startedAt, task: '静态复核', state: '执行中', steps: [step] })
  threads[0].items.push({ kind: 'answer', value: '上次进度', at: startedAt - 2 })
  assert.match(chat(), /等待响应/)
  assert.match(chat(), /<details class="step-info">.*role="timer".*1分0\d秒.*<\/details>/s)
  threads[0].items.push({ kind: 'answer', value: '正在复核', at: Date.now() })
  assert.doesNotMatch(chat(), /等待响应/)
  step.finishedAt = startedAt + 75000
  step.state = room.rounds[0].state = '完成'
  assert.match(chat(), /完成 · 1分15秒/)
  assert.doesNotMatch(chat(), /role="timer"/)
})
