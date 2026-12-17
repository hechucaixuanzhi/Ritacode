import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { Service } from '../dist/service.cjs'
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/groups-'))
console.log(dir)
const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code', 'DSH', 'OpenCode', 'StepCode']
const seed = new Service(process.cwd(), dir, true)
try {
  await seed.warm()
  await seed.action({ op: 'prefs', prefs: { ...seed.prefs, theme: 'dark' } })
  const id = await seed.action({
    op: 'room',
    command: {
      kind: 'create',
      cwd: seed.cwd,
      title: '',
      members: names.map((name) => ({ name, role: '复核' })),
    },
  })
  const room = seed.rooms.list.find((r) => r.id === id)
  delete room.autoTitle
  room.title = names.join(' · ').slice(0, 48)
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
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.locator('.room-link').filter({ hasText: '协作群聊' }).click()
  await page.getByText('6/6 在线', { exact: true }).waitFor()
  await button('展开右栏').click()
  await button('隐藏右栏').click()
  const bar = page.locator('.workbar')
  assert.equal(
    await page.locator('.workbar img,.workbar .avatar,.chathead,.relay-strip,.room-billing').count(),
    0,
  )
  for (const name of names) assert.ok(!(await bar.innerText()).includes(name))
  const field = page.getByLabel('群任务', { exact: true })
  await field.fill('@StepCode 记进度：完成群聊测试准备')
  await button('本地记住').click()
  await page.getByText(/已保存到任务进度/).waitFor()
  assert.equal(await page.locator('.bot-turn').count(), 0)
  await button('会话记忆设置').click()
  await button('任务进度').click()
  assert.match(await page.getByLabel('任务进度内容').inputValue(), /完成群聊测试准备/)
  await button('关闭').click()
  await field.fill('一起整理本周计划')
  const height = await page.locator('.room-compose').evaluate((e) => e.clientHeight)
  assert.ok(height < 80)
  assert.equal(await button('发送').isEnabled(), true)
  await page.screenshot({ path: join(dir, 'group.png') })
  await button('群设置').click()
  await page.getByLabel('StepCode 分工').waitFor()
  await page.screenshot({ path: join(dir, 'members.png') })
  await button('关闭').click()
  await field.press('Enter')
  await page.getByText(/6\/6 完成/).waitFor()
  assert.equal(await page.locator('.conversation-title').innerText(), '一起整理本周计划')
  await field.fill('保留这条草稿')
  await button('存入记忆').last().click()
  await page.getByLabel('待保存内容').fill('六人已完成任务')
  await button('任务进度').click()
  await button('保存到任务进度').click()
  await page.getByText(/已保存到任务进度/).waitFor()
  await button('会话记忆设置').click()
  await button('任务进度').click()
  assert.match(await page.getByLabel('任务进度内容').inputValue(), /六人已完成任务/)
  await page.getByLabel('当前群聊不附加记忆与规则').click()
  await page.getByText(/已暂停附加/).waitFor()
  await button('关闭').click()
  await button('群设置').click()
  await button('断开全部').click()
  await button('关闭').click()
  await page.getByText('0/6 在线', { exact: true }).waitFor()
  await button('重连').click()
  await page.getByText('6/6 在线', { exact: true }).waitFor()
  assert.equal(await field.inputValue(), '保留这条草稿')
  assert.equal(await page.locator('.msg.user').count(), 1)
  await field.fill('@StepCode 单独检查')
  await field.press('Enter')
  await page.getByText(/1\/1 完成/).waitFor()
  await field.fill('新的草稿')
  await button('编辑消息').last().click()
  await page.getByLabel('编辑消息内容').fill('再次单独检查')
  await button('重新发送').click()
  await page
    .getByText(/1\/1 完成/)
    .nth(1)
    .waitFor()
  assert.equal(await page.locator('.bot-turn').count(), 8)
  assert.equal(await page.locator('.bot-turn').last().locator('.row b').first().innerText(), 'StepCode')
  assert.equal(await field.inputValue(), '新的草稿')
  await button('引用回复').last().click()
  assert.match(await field.inputValue(), /新的草稿[\s\S]*> .*再次单独检查/)
  assert.deepEqual(errors, [])
  console.log(
    'PASS legacy title, automatic reconnect, one-line composer',
    height,
    'px, six simulated replies, reconnect with draft',
  )
} catch (e) {
  await page?.screenshot({ path: join(dir, 'failure.png') }).catch(() => {})
  throw e
} finally {
  const child = app.process()
  await app.close()
  console.log('isolated app closed', child.exitCode)
}
