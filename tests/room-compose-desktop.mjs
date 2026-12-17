import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { Service } from '../dist/service.cjs'

mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/room-compose-'))
console.log(dir)
const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code', 'DSH', 'OpenCode', 'StepCode']
const firstReply = '方案确认，项目代号 COFFER'
const partialReply = '已经完成界面草稿，尚需测试'
const seed = new Service(process.cwd(), dir, true)
let id, ids
try {
  await seed.warm()
  await seed.action({ op: 'prefs', prefs: { ...seed.prefs, theme: 'dark' } })
  id = await seed.action({
    op: 'room',
    command: {
      kind: 'create',
      title: '小金库协作组',
      cwd: seed.cwd,
      members: names.map((name) => ({ name, role: '执行任务' })),
    },
  })
  const room = seed.rooms.list.find((r) => r.id === id)
  ids = room.members.map((m) => m.id)
  const task = '继续核对小金库的界面设计'
  // Pre-upgrade shape: the second member was interrupted and the remaining
  // four steps were marked skipped without the newer explicit-skip flag.
  for (const [index, text] of [firstReply, partialReply].entries()) {
    const t = seed.thread(ids[index])
    seed.add(t, 'user', task)
    seed.add(t, 'answer', text)
    seed.flush(t)
  }
  room.rounds.push({
    at: Date.now(),
    task,
    state: '已停止',
    reason: '已停止，不再派发后续任务。',
    steps: ids.map((id, i) => ({
      id,
      from: 0,
      ...(i < 2 ? { end: 2 } : {}),
      state: i === 0 ? '完成' : i === 1 ? '已停止' : '已跳过',
    })),
  })
  seed.db.set('botRooms', [room])
} finally {
  seed.close()
}

const env = { ...process.env, RITACODE_TEST_DIR: dir }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--simple', '--demo'], env, timeout: 30000 })
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  assert.equal(await page.evaluate(async () => (await window.rita.invoke({ op: 'read' })).demo), true)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const label = (name) => page.getByLabel(name, { exact: true })
  const shot = (name) =>
    page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled', timeout: 5000 })
  const state = () =>
    page.evaluate(async (id) => {
      const s = await window.rita.invoke({ op: 'read' })
      const room = s.rooms.find((r) => r.id === id)
      return {
        room,
        threads: room.members.map((m) => s.threads.find((t) => t.id === m.id)),
        pending: s.outbox[id],
      }
    }, id)
  const layout = async () => {
    const overflow = await page
      .locator(
        'main,.workbar,.chat,.room-roster,.room-people,.room-person,.room-member-editor,.room-editor-actions,.room-compose,.room-stage-line,.room-tools,.queued-list,.queued-head',
      )
      .evaluateAll((items) =>
        items.filter((el) => el.scrollWidth > el.clientWidth + 2).map((el) => el.className),
      )
    assert.deepEqual(overflow, [])
    const clipped = await page
      .locator(
        '.room-stage-line button,.room-tools button,.queued-head button,.room-editor-actions button',
      )
      .evaluateAll((items) =>
        items
          .filter((el) => {
            const r = el.getBoundingClientRect()
            return (
              r.width > 0 &&
              (r.x < 0 ||
                r.right > innerWidth + 1 ||
                r.bottom > innerHeight + 1 ||
                r.width < 20 ||
                r.height < 20 ||
                el.scrollWidth > el.clientWidth + 2)
            )
          })
          .map((el) => el.innerText || el.title),
      )
    assert.deepEqual(clipped, [])
  }
  const input = label('群任务')
  const submit = async (text) => {
    await input.fill(text)
    await input.press('Enter')
  }
  const stage = (text) => page.locator('.room-stage-state').filter({ hasText: text }).waitFor()
  const active = (name) =>
    page
      .locator('.room-active')
      .filter({ hasText: name + ' 待审批' })
      .waitFor()
  const allOnline = () => page.getByText('6/6 在线', { exact: true }).waitFor()
  await page.locator('.room-link').filter({ hasText: '小金库协作组' }).click()
  await allOnline()
  await stage('已停止')
  assert.equal(await label('接力起点').inputValue(), ids[1])
  assert.equal(await label('接力起点').locator('option').count(), 5)
  assert.ok(await page.locator('.room-compose').evaluate((el) => el.clientHeight < 80))
  await layout()
  await shot('legacy')
  assert.equal(await page.locator('.room-people select').count(), names.length)
  for (const name of names) {
    await label(name + ' 接力模型').selectOption('demo-large')
    await page.waitForFunction(
      (name) => document.querySelector('[aria-label="' + name + ' 接力模型"]')?.value === 'demo-large',
      name,
    )
  }
  assert.deepEqual(
    (await state()).threads.map((t) => t.model),
    names.map(() => 'demo-large'),
  )
  await shot('six-models')
  for (const name of names) {
    await label(name + ' 接力模型').selectOption('demo-small')
    await page.waitForFunction(
      (name) => document.querySelector('[aria-label="' + name + ' 接力模型"]')?.value === 'demo-small',
      name,
    )
  }
  await input.fill('保留点名草稿')
  await button('点名 MiMo Code').click()
  assert.equal(await label('派发对象').inputValue(), ids[2])
  await button('取消点名 MiMo Code').click()
  await button('收起成员').click()
  assert.equal(await page.locator('.room-people select').count(), 0)
  await button('展开成员').click()
  assert.equal(await input.inputValue(), '保留点名草稿')
  await input.fill('')
  await button('编辑分工').click()
  await label('MiMo Code 分工').fill('核对核心流程')
  await button('下移 MiMo Code').click()
  await label('StepCode 仅方案').check()
  await layout()
  await shot('members-reordered')
  await button('保存分工').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  const reordered = (await state()).room.members
  assert.deepEqual(
    reordered.map((m) => m.id),
    [ids[0], ids[1], ids[3], ids[2], ids[4], ids[5]],
  )
  assert.equal(reordered[3].role, '核对核心流程')
  assert.equal(reordered[5].planOnly, true)
  await button('群设置').click()
  assert.equal(await label('MiMo Code 分工').inputValue(), '核对核心流程')
  await button('上移 MiMo Code').click()
  await button('保存分工').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.deepEqual(
    (await state()).room.members.map((m) => m.id),
    ids,
  )
  await button('成员模型').click()
  await label('MiniMax Code 下一条模型').selectOption('demo-large')
  await page.locator('dialog').getByRole('button', { name: '完成', exact: true }).click()
  await button('补充说明').click()
  await label('接力补充说明').fill('保留第一位的方案和已有草稿')
  await button('继续接力').click()
  await page.locator('.round-status').filter({ hasText: '6/6 完成' }).waitFor()
  let v = await state()
  assert.equal(v.room.rounds.length, 1)
  assert.equal(v.room.rounds[0].note, '保留第一位的方案和已有草稿')
  assert.equal(v.threads[1].model, 'demo-large')
  assert.equal(v.threads[0].items.filter((x) => x.kind === 'user').length, 1)
  assert.equal(v.threads[1].items.filter((x) => x.kind === 'user').length, 2)
  for (const text of [firstReply, partialReply])
    assert.equal(await page.getByText(text, { exact: true }).count(), 1)
  assert.equal(await page.locator('.msg.user').count(), 1)

  // Approval requests make a deterministic rendezvous for pause, skip and stop.
  // The entire chain is local, no real agent is used.
  await submit('审批')
  await active('WorkBuddy')
  await label('派发对象').selectOption(ids[4])
  await label('群聊模型').selectOption('demo-large')
  await submit('复核已有页面')
  await page.locator('.queued-head').filter({ hasText: '已排队 1' }).waitFor()
  v = await state()
  assert.deepEqual(v.pending.entries[0].targets, [{ name: 'OpenCode', model: 'demo-large' }])
  assert.equal(v.threads[4].model, 'demo-small')
  await layout()
  await shot('running')
  await button('暂停').click()
  await stage('已暂停')
  await submit('@StepCode 整理交付清单')
  await page.locator('.queued-head').filter({ hasText: '已排队 2' }).waitFor()
  v = await state()
  assert.ok(v.pending.held)
  assert.equal(v.pending.entries[1].targets[0].name, 'StepCode')
  assert.equal(v.room.rounds.length, 2)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await page.waitForFunction(() => innerWidth <= 1010)
  await layout()
  await shot('paused-compact')
  await button('编辑分工').click()
  await layout()
  assert.ok(
    await label('失败后自动接手').evaluate((el) => {
      const box = el.getBoundingClientRect()
      return (
        box.top >= 0 &&
        box.bottom < innerHeight &&
        document.elementFromPoint(box.x + 3, box.y + 3) === el
      )
    }),
  )
  await shot('members-compact')
  await button('关闭').click()
  await button('重连成员').click()
  await allOnline()
  await button('继续接力').click()
  await active('WorkBuddy')
  await button('跳过').click()
  await active('MiniMax Code')
  await button('终止本轮').click()
  await stage('已停止')
  v = await state()
  assert.equal(v.room.rounds[1].steps[0].skipped, true)
  assert.equal(v.room.rounds[1].steps[1].state, '已停止')
  assert.equal(v.room.rounds[1].steps[2].state, '已跳过')
  assert.equal(v.pending.entries.length, 2)
  assert.ok(v.pending.held)
  // The explicitly skipped member cannot re-enter. Continue from StepCode
  // without reconnecting earlier members, then release only the held queue.
  assert.equal(await label('接力起点').inputValue(), ids[1])
  await label('接力起点').selectOption(ids[5])
  await button('继续接力').click()
  await page.locator('.round-status').filter({ hasText: '1/6 完成回复 · 已跳过 5 人' }).waitFor()
  await page.locator('.bot-turn .msg.answer').filter({ hasText: '已拒绝' }).waitFor()
  v = await state()
  assert.equal(v.room.rounds[1].state, '完成')
  assert.equal(v.pending.entries.length, 2)
  await button('继续队列').click()
  await page.locator('.round-status').filter({ hasText: '1/1 完成' }).nth(1).waitFor()
  v = await state()
  assert.deepEqual(
    v.room.rounds.slice(2).map((r) => r.task),
    ['复核已有页面', '整理交付清单'],
  )
  assert.equal(v.threads[4].model, 'demo-large')
  assert.ok(!v.pending?.entries?.length)
  // A new group has its own model preferences, even for an existing member.
  await button('新建 Bot 群').click()
  await label('群名称').fill('模型预选')
  for (const name of ['OpenCode', 'StepCode']) {
    await page.locator('.bot-pick button').filter({ hasText: name }).click()
    const read = button('读取 ' + name + ' 模型')
    if (await read.count()) await read.click()
    await label(name + ' 初始模型').selectOption(name === 'StepCode' ? 'demo-large' : 'demo-small')
  }
  await label('StepCode 分工').fill('检查表单')
  await button('上移 StepCode').click()
  await shot('new-group')
  await button('创建并连接 · 2').click()
  await page.getByText('2/2 在线', { exact: true }).waitFor()
  await page.waitForFunction(
    () => document.querySelector('[aria-label="StepCode 接力模型"]')?.value === 'demo-large',
  )
  assert.equal(await label('OpenCode 接力模型').inputValue(), 'demo-small')
  assert.equal((await state()).threads[4].model, 'demo-large')
  await layout()
  await shot('prefilled-models')
  assert.deepEqual(errors, [])
  console.log(
    'PASS group legacy resume, member models, pause/skip/stop, held queue, plan-only and compact layout',
  )
} catch (error) {
  await page?.screenshot({ path: join(dir, 'failure.png'), timeout: 4000 }).catch(() => {})
  throw error
} finally {
  const child = app.process()
  await app.close()
  console.log('isolated app closed', child.exitCode)
}
