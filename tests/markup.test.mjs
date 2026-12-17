import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { Service } from '../dist/service.cjs'
import test from 'node:test'
import assert from 'node:assert/strict'
test('generate static markup for all React pages without launching a window or controlling a desktop', async (ctx) => {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/static-'))
  const file = join(dir, 'view.mjs')
  await build({
    entryPoints: ['ui/app.tsx'],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  })
  const { App } = await import(pathToFileURL(file).href)
  const svc = new Service(process.cwd(), dir, true)
  ctx.after(() => svc.close())
  const initial = structuredClone(svc.snapshot())
  for (const a of initial.agents)
    if (['ZCode', '豆包工作'].includes(a.name)) {
      a.ready = false
      a.installed = true
    }
  const simple = renderToStaticMarkup(createElement(App, { initial, simpleStart: true }))
  assert.match(simple, /新对话/)
  const aside = simple.match(/<aside>(.*?)<\/aside>/s)[1]
  assert.equal((aside.match(/class="settings\b/g) || []).length, 1)
  assert.doesNotMatch(aside, /Agent CLI|记忆|额度中心|模型分档|完整界面/)
  assert.match(aside, /设置/)
  assert.ok(!simple.includes('右侧栏') && simple.includes('展开右栏'))
  const preferences = renderToStaticMarkup(
    createElement(App, { initial, simpleStart: true, section: 4 }),
  )
  for (const label of ['Agent CLI', '记忆', '模型分档', '额度中心', '完整界面', '返回工作区'])
    assert.ok(preferences.includes(label), label)
  assert.equal((preferences.match(/<section [^>]*hidden/g) || []).length, 3)
  const expanded = renderToStaticMarkup(
    createElement(App, { initial, simpleStart: true, inspectorOpen: true }),
  )
  for (const name of ['Codex CLI', 'Claude Code', 'Qwen Code', 'GitHub Copilot', 'Antigravity CLI'])
    assert.ok(expanded.includes(name))
  assert.match(simple, /新建 Bot 群/)
  assert.match(simple, /发消息给 MiniMax Code/)
  assert.ok(simple.includes('协作方式') && simple.includes('popover="auto"'))
  const noDefault = structuredClone(initial)
  for (const a of noDefault.agents) a.ready = a.name === 'OpenCode'
  const fallbackHome = renderToStaticMarkup(
    createElement(App, { initial: noDefault, simpleStart: true }),
  )
  assert.ok(fallbackHome.includes('发消息给 OpenCode') && fallbackHome.includes('会话应用'))
  assert.match(simple, /选择工作目录/)
  assert.doesNotMatch(simple, /Agent 与额度|用量统计|<header>/)
  const railCount = initial.agents.filter((a) => a.name !== '豆包工作').length
  assert.equal((expanded.match(/class="rail-select"/g) || []).length, railCount)
  assert.equal((expanded.match(/仅启动/g) || []).length, 1)
  assert.doesNotMatch(expanded, /豆包工作|>桌面派单<|history-search|desk-launch/)
  assert.match(aside, /class="brand".+aria-label="搜索会话"/s)
  assert.match(simple, /quick-composer.+aria-label="访问权限，逐次询问"/s)
  assert.match(expanded, /右侧栏/)
  assert.match(simple, /自动调度/)
  assert.match(simple, /设置/)
  for (const n of ['StepCode', 'Kimi Code', 'Pi Agent Desktop', '千问办公', 'Qoder', 'ZCode'])
    assert.ok(expanded.includes(n), n)
  assert.equal((expanded.match(/class="rail-select" aria-pressed="true"/g) || []).length, 1)
  const free = initial.agents.find((a) => a.name === 'OpenCode')
  free.nativeFree = true
  assert.match(
    renderToStaticMarkup(createElement(App, { initial, simpleStart: true })),
    /发消息给 OpenCode/,
  )
  free.nativeFree = false
  initial.threads.push({
    id: '1',
    name: 'OpenCode',
    cwd: dir,
    state: '已连接',
    online: true,
    title: '模拟测试',
    models: [],
    items: [
      {
        kind: 'answer',
        value:
          '**验证**\n\n~~~js\nconst n = 1\n~~~\n\n<script>window.example=1</script>\n\n![remote](https://example.invalid/a)',
      },
    ],
    asks: [],
  })
  initial.demo = false
  const chat = () => renderToStaticMarkup(createElement(App, { initial, section: 1, selected: '1' }))
  assert.match(chat(), /会话应用/)
  assert.match(chat(), /原生模型/)
  assert.match(chat(), /任务接力/)
  initial.threads[0].online = false
  initial.threads[0].state = '已断开'
  assert.ok(chat().includes('输入任务') && chat().includes('连接并发送'))
  initial.threads[0].online = true
  initial.threads[0].state = '已连接'
  initial.threads[0].model = 'openai/gpt-6-luna'
  assert.match(chat(), /原生计费 · 可能收费/)
  assert.doesNotMatch(chat(), /请使用免费模型或登记额度|付费余额未启用/)
  const settings = renderToStaticMarkup(createElement(App, { initial, section: 4 }))
  assert.match(settings, /付费余额优先/)
  initial.threads[0].sendSource = '订阅额度'
  assert.doesNotMatch(chat(), /清除额度选择|选择额度并发送/)
  assert.doesNotMatch(chat(), /发送时选择额度/)
  const log = initial.threads[0].items
  log.push(
    { kind: 'note', value: '已切换至 DSH · 下次发送将带上近期对话' },
    { kind: 'user', value: '这是问题', detail: '额度信息仅在详情可见', at: 1 },
    { kind: 'note', value: '原生服务内部错误 (-32603)', at: 2 },
    { kind: 'usage', value: '本轮原生报告 413 tokens', at: 3 },
  )
  const transcript = chat()
  assert.match(transcript, /原生服务内部错误/)
  for (const name of ['复制消息', '复制回复', '编辑消息', '引用回复', '消息详情', '重试', '复制代码'])
    assert.ok(transcript.includes(name))
  assert.doesNotMatch(transcript, /已切换至 DSH|额度信息仅在详情可见|本轮原生报告 413/)
  log.splice(1)
  const roomView = structuredClone(initial)
  roomView.threads[0].roomId = 'r'
  roomView.threads.push({ ...roomView.threads[0], id: '2', name: 'DSH', items: [] })
  roomView.rooms = [
    {
      id: 'r',
      title: '协作测试',
      members: [
        { id: '1', role: '执行任务' },
        { id: '2', role: '复核并汇总' },
      ],
      archived: false,
      rounds: [
        {
          task: '请检查文件',
          at: 1,
          state: '执行中',
          steps: [
            { id: '1', state: '完成', from: 0, end: 1 },
            { id: '2', state: '执行中', from: 0 },
          ],
        },
      ],
    },
  ]
  for (const simpleStart of [true, false]) {
    const room = renderToStaticMarkup(
      createElement(App, { initial: roomView, simpleStart, section: 1, selected: 'r' }),
    )
    for (const word of [
      '协作测试',
      '群设置',
      '停止接力',
      '请检查文件',
      '群任务',
      'room-tools',
      'hljs-keyword',
    ])
      assert.ok(room.includes(word), word)
    assert.doesNotMatch(room, /<script|example\.invalid|window\.example=/)
  }
  roomView.rooms[0].rounds = []
  const ui = join(dir, 'room.mjs')
  await build({
    entryPoints: ['ui/rooms.tsx'],
    outfile: ui,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  })
  const { RoomChat, CreateRoom } = await import(pathToFileURL(ui).href)
  const renderRoom = (value) =>
    renderToStaticMarkup(createElement(RoomChat, { room: roomView.rooms[0], s: roomView, value }))
  assert.match(renderRoom('一起来做'), /SOTA 负责分工和复审/)
  const targeted = renderRoom('@OpenCode 先检查')
  assert.match(targeted, /发送/)
  assert.doesNotMatch(targeted, /选择额度/)
  assert.doesNotMatch(targeted, /room-billing|relay-strip|chathead|费用未核实/)
  assert.doesNotMatch(targeted, /DSH 额度/)
  assert.match(renderRoom('@未知成员 别发'), /请在 @ 后输入群成员全名/)
  roomView.threads[1].online = false
  roomView.threads[1].state = '已断开'
  roomView.rooms[0].autoTakeover = false
  const partial = renderRoom('检查')
  // A disconnected historical participant cannot block a fresh SOTA job.
  assert.doesNotMatch(partial, /<button class="primary" disabled/)
  assert.match(renderRoom('@DSH 检查'), /<button class="primary" disabled/)
  assert.doesNotMatch(renderRoom('@全群 检查'), /<button class="primary" disabled/)
  const creator = renderToStaticMarkup(createElement(CreateRoom, { s: roomView, cwd: dir }))
  assert.match(creator, /创建群聊/)
  assert.doesNotMatch(creator, /ZCode|豆包工作/)
  for (const [section, expected] of [
    'Agent 与额度',
    'hljs-keyword',
    '指定入口',
    '会话 Token 统计',
    '关闭窗口时最小化至托盘',
  ].entries()) {
    const html = renderToStaticMarkup(createElement(App, { initial, section, selected: '1' }))
    assert.ok(html.includes(expected), expected)
    assert.doesNotMatch(html, /<script|example\.invalid|window\.example=/)
  }
})
