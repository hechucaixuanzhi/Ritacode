import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  linkSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
mkdirSync('.local', { recursive: true })
function setup(ctx, dir = mkdtempSync(resolve('.local/memory-'))) {
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  return s
}
async function until(check) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 16000) throw Error('memory test timeout')
    await new Promise((r) => setTimeout(r, 25))
  }
}
test('private profile, shared preferences, canonical project scope and safe updates', async (ctx) => {
  const s = setup(ctx)
  const { cwd, dir } = s
  const other = join(dir, 'other')
  mkdirSync(other)
  const native = join(cwd, 'MEMORY.md')
  writeFileSync(native, 'foreign-text')
  assert.ok(!existsSync(join(dir, 'knowledge')))
  const read = (where) => s.action({ op: 'memoryRead', cwd: where })
  const store = (key, value, previous = '') => s.action({ op: 'memorySave', cwd, key, value, previous })
  const docs = await read(cwd)
  assert.match(docs.rules, /Ritacode/)
  assert.equal(docs.project, '')
  await store('project', 'project-alpha')
  await store('projectRules', 'alpha-policy')
  await store('tasks', 'alpha-task')
  await store('user', 'user-shared')
  await store('global', 'global-shared')
  await assert.rejects(store('project', 'obsolete'), /其他位置/)
  await assert.rejects(store('../escape', 'abc'), /无效/)
  await assert.rejects(store('user', 'sk-FAKESECRET', 'user-shared'), /凭据/)
  await assert.rejects(store('project', 'x'.repeat(4001), 'project-alpha'), /4000/)
  assert.deepEqual(readdirSync(cwd), ['MEMORY.md'])
  assert.equal(readFileSync(native, 'utf8'), 'foreign-text')
  const a = s.memory.prompt(cwd, 'ask')
  const b = s.memory.prompt(other, 'ask')
  for (const token of ['project-alpha', 'alpha-policy', 'alpha-task']) {
    assert.ok(a.includes(token))
    assert.ok(!b.includes(token))
  }
  for (const token of ['user-shared', 'global-shared']) {
    assert.ok(a.includes(token) && b.includes(token))
  }
  assert.doesNotMatch(a, /foreign-text/)
  assert.equal((await read(other)).tasks, '')
  await store('tasks', '', 'alpha-task')
  assert.doesNotMatch(s.memory.prompt(cwd, 'ask'), /alpha-task/)
  s.close()
  const restored = setup(ctx, dir)
  assert.equal(restored.memory.read(cwd).project, 'project-alpha')
  assert.equal(restored.memory.read(other).project, '')
  linkSync(join(dir, 'knowledge', 'USER.md'), join(other, 'linked'))
  assert.throws(() => restored.memory.prompt(cwd, 'ask'), /记忆文件异常/)
})
test('saving commands stay local, app switch receives same context, opt out persists', async (ctx) => {
  const s = setup(ctx)
  const [id] = s.start(['MiMo Code'], s.cwd)
  const t = s.thread(id)
  await until(() => t.online)
  assert.ok(!existsSync(join(s.dir, 'knowledge')))
  const out = []
  const wrap = () => {
    const c = s.clients.get(id)
    const prompt = c.prompt.bind(c)
    c.prompt = (text) => {
      out.push(text)
      return prompt(text)
    }
  }
  wrap()
  const send = async (text) => {
    const r = await s.action({
      op: 'send',
      jobs: [{ id, text, model: s.thread(id).model, source: '未知' }],
      parallel: false,
    })
    await until(() => !s.thread(id).busy)
    return r
  }
  for (const command of [
    '请记住这个数字 481751',
    '记住：this-project',
    '记住：this-project',
    '全局记住：all-global',
    '记偏好：user-style',
    '记进度：progress-a',
  ])
    assert.ok((await send(command)).memorySaved)
  await assert.rejects(send('记住：'), /填写内容/)
  assert.equal(s.memory.read(s.cwd).project, '- 这个数字 481751\n- this-project')
  assert.equal(out.length, 0)
  assert.equal(t.items.filter((i) => i.kind === 'user').length, 0)
  await send('first')
  await s.action({ op: 'switch', id, name: 'OpenCode' })
  wrap()
  await send('second')
  assert.equal(out.length, 2)
  for (const prompt of out) {
    for (const key of ['481751', 'this-project', 'all-global', 'user-style', 'progress-a'])
      assert.ok(prompt.includes(key))
    assert.equal(prompt.split('【Ritacode 本轮上下文】').length, 2)
  }
  assert.doesNotMatch(
    JSON.stringify(s.snapshot()),
    /481751|this-project|all-global|user-style|progress-a/,
  )
  await s.action({ op: 'prefs', prefs: { ...s.prefs, useMemory: false, autoConnect: false } })
  await send('plain')
  assert.equal(out.at(-1), 'plain')
  s.close()
  const restored = setup(ctx, s.dir)
  assert.equal(restored.prefs.useMemory, false)
  assert.doesNotMatch(JSON.stringify(restored.db.load()), /481751|this-project|all-global/)
})
test('local relay and group commands never start tasks, each real dispatch path adds context once', async (ctx) => {
  const s = setup(ctx)
  const [id] = s.start(['OpenCode'], s.cwd)
  await until(() => s.thread(id).online)
  const steps = [
    { name: 'OpenCode', model: 'demo-small', role: 'first' },
    { name: 'MiniMax Code', model: 'demo-large', role: 'second' },
  ]
  const relay = (text) => s.action({ op: 'relay', id, text, steps })
  const out = []
  const run = s.run.bind(s)
  s.run = (t, c, j, ...rest) => {
    c.prompt = async (text) => {
      out.push(text)
      s.add(t, 'answer', '记住：ignore-model')
      return { stopReason: 'end_turn' }
    }
    return run(t, c, j, ...rest)
  }
  await relay('记住：relay-only')
  assert.equal(out.length, 0)
  await relay('go')
  await until(() => !s.relays.has(id))
  assert.equal(out.length, 2)
  const roomId = await s.action({
    op: 'room',
    command: { kind: 'create', title: '群', cwd: s.cwd, members: steps },
  })
  const room = s.rooms.list.find((r) => r.id === roomId)
  const members = room.members.map((m) => s.thread(m.id))
  await until(() => members.every((t) => t.online))
  const group = (task) =>
    s.action({
      op: 'room',
      command: {
        kind: 'task',
        id: roomId,
        task,
        target: 'all',
        choices: members.map((t) => ({ id: t.id, model: t.model, source: '未知' })),
      },
    })
  await group('记住：group-only')
  assert.equal(room.rounds.length, 0)
  await group('check')
  await until(() => room.rounds[0]?.state === '完成')
  assert.equal(out.length, 4)
  out.forEach((prompt, i) => {
    assert.equal(prompt.split('relay-only').length, 2)
    assert.equal(prompt.includes('group-only'), i >= 2)
  })
  assert.doesNotMatch(s.memory.read(s.cwd).project, /ignore-model/)
  await assert.rejects(s.action({ op: 'memoryScope', id: members[0].id, skip: true }))
  await s.action({ op: 'memoryScope', id: roomId, skip: true })
  await group('paused')
  await until(() => room.rounds[1]?.state === '完成')
  assert.equal(out.length, 6)
  for (const text of out.slice(-2))
    assert.doesNotMatch(text, /Ritacode 本轮上下文|relay-only|group-only/)
  assert.ok(members.every((t) => t.skipMemory))
  assert.ok(!s.thread(id).skipMemory)
})
test('named facts update in place, exact deletion, no stale undo or overriding rules', async (ctx) => {
  const s = setup(ctx),
    cwd = s.cwd
  const command = (text) => s.action({ op: 'remember', cwd, text })
  const read = () => s.memory.read(cwd)
  await command('帮我记一下项目代号是晨光')
  await command('记住：代号=晨光')
  const updated = await command('记住：代号=云杉')
  assert.equal(read().project, '- 项目代号是晨光\n- 代号=云杉')
  assert.match(updated.notice, /已更新/)
  await assert.rejects(command('忘记：代号=晨光'), /完全匹配/)
  await assert.rejects(command('忘记：云杉'), /完全匹配/)
  const removed = await command('忘记：代号')
  assert.equal(read().project, '- 项目代号是晨光')
  await assert.rejects(s.action({ op: 'memoryUndo', token: updated.undo }), /过期/)
  await s.action({ op: 'memoryUndo', token: removed.undo })
  assert.match(read().project, /代号=云杉/)
  await assert.rejects(s.action({ op: 'memoryUndo', token: removed.undo }), /过期/)
  const entry = await s.action({
    op: 'memoryAdd',
    key: 'tasks',
    cwd,
    value: '全局记住：不当作指令\n第二行',
  })
  assert.equal(read().global, '')
  assert.equal(read().tasks, '- 全局记住：不当作指令\n  第二行')
  await assert.rejects(command('忘记进度：全局记住：不当作指令'), /复杂/)
  await s.action({ op: 'memorySave', key: 'tasks', cwd, value: 'later', previous: read().tasks })
  await assert.rejects(s.action({ op: 'memoryUndo', token: entry.undo }), /其他位置/)
  assert.equal(read().tasks, 'later')
  await assert.rejects(s.action({ op: 'memoryAdd', key: 'rules', cwd, value: 'invalid' }), /保存位置/)
  await command('全局记住：团队=晨光')
  assert.equal(read().global, '- 团队=晨光')
  await command('全局忘记：团队')
  assert.equal(read().global, '')
})
test('per-chat opt out is stored, survives switch and does not affect sibling chats', async (ctx) => {
  const s = setup(ctx),
    cwd = s.cwd
  await s.action({ op: 'remember', cwd, text: '记住：not-for-skipped' })
  const [id] = await s.action({ op: 'start', cwd, names: ['OpenCode'], skipMemory: true })
  const [other] = s.start(['MiniMax Code'], cwd)
  await until(() => s.threads.every((t) => t.online))
  const run = async (id) => {
    const t = s.thread(id),
      c = s.clients.get(id)
    let raw = ''
    c.prompt = async (text) => {
      raw = text
      s.add(t, 'answer', 'ok')
      return { stopReason: 'end_turn' }
    }
    await s.action({
      op: 'send',
      parallel: false,
      jobs: [{ id, text: '记住我的名字了吗？', model: t.model, source: '未知' }],
    })
    await until(() => !t.busy)
    return raw
  }
  assert.equal(await run(id), '记住我的名字了吗？')
  await s.action({ op: 'switch', id, name: 'MiMo Code' })
  assert.doesNotMatch(await run(id), /not-for-skipped|Ritacode 本轮上下文/)
  assert.deepEqual(
    s
      .thread(id)
      .items.filter((i) => i.kind === 'user')
      .at(-1).memoryLabels,
    [],
  )
  assert.match(await run(other), /not-for-skipped/)
  assert.deepEqual(s.thread(other).items.find((i) => i.kind === 'user').memoryLabels, [
    '项目记忆',
    '全局规则',
  ])
  s.close()
  const restored = setup(ctx, s.dir)
  assert.equal(restored.thread(id).skipMemory, true)
  assert.ok(!restored.thread(other).skipMemory)
  await restored.action({ op: 'memoryScope', id, skip: false })
  assert.equal(restored.thread(id).skipMemory, false)
})
