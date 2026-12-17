import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { openPicker, pickChoice, selected } from './picker.mjs'

// Run only with desktop-test approval. --demo has its own DB and fake agents.
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/compact-ui-'))
const env = { ...process.env, RITACODE_TEST_DIR: join(dir, 'data') }
delete env.ELECTRON_RUN_AS_NODE
console.log(dir)
const instance = await electron.launch({ args: ['.', '--simple', '--demo'], env, timeout: 30000 })
const child = instance.process()
let page
try {
  page = await instance.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  assert.equal(await instance.evaluate(({ app }) => app.getPath('userData')), env.RITACODE_TEST_DIR)
  page.setDefaultTimeout(18000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const label = (name) => page.getByLabel(name, { exact: true })
  const shot = async (name) => {
    const overflow = await page
      .locator(
        'main,aside,.workbar,.quick-composer,.task-tools,.session-tools,.room-chat,.room-tools,.room-stage-line,.bot-turn',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
          .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
      )
    assert.deepEqual(overflow, [], name)
    const spill = await page.locator('.pick-strip:popover-open').evaluateAll((nodes) =>
      nodes.some((node) => {
        const box = node.getBoundingClientRect(),
          main = document.querySelector('main').getBoundingClientRect()
        const composer = node.closest('.quick-composer,.task-composer')?.getBoundingClientRect()
        return (
          box.left < main.left - 1 ||
          box.right > main.right + 1 ||
          (composer && composer.top > 120 && box.bottom > composer.top)
        )
      }),
    )
    assert.ok(!spill, 'popover extends outside chat column on ' + name)
    await page.screenshot({ path: join(dir, name + '.png'), timeout: 5000, animations: 'disabled' })
  }
  await page.getByText('演示模式 · 模拟回复').waitFor()
  assert.equal(await page.locator('.history-search,.desk-launch,.session-tools select').count(), 0)
  await button('搜索会话').click()
  await label('搜索会话和消息').fill('报表')
  await label('搜索会话和消息').press('Escape')
  await page.locator('.history-search').waitFor({ state: 'detached' })
  await page.keyboard.press('Control+k')
  await label('搜索会话和消息').waitFor()
  await button('关闭搜索').click()
  const access = button('访问权限，逐次询问')
  await access.click()
  await label('工作目录写入隔离').waitFor()
  await button('取消').click()
  const app = button('会话应用'),
    model = button('原生模型')
  await label('新对话内容').fill('这条草稿应该保留')
  const strip = await openPicker(app)
  assert.ok((await strip.getByText('CLI', { exact: true }).count()) > 0)
  assert.equal(await strip.locator('button[value="豆包工作"]').count(), 0)
  assert.match(await strip.locator('button[value="ZCode"]').getAttribute('title'), /空闲窗口/)
  assert.ok(await strip.locator('.pick-row').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await shot('01-apps')
  await strip.locator('button[value="OpenCode"]').click()
  await page.waitForFunction(
    () => document.querySelector('.picker-button.session-app')?.value === 'OpenCode',
  )
  const models = await openPicker(model)
  await shot('02-models')
  await models.locator('button[value="demo-large"]').click()
  assert.equal(await label('新对话内容').inputValue(), '这条草稿应该保留')
  await button('发送').click()
  await page.locator('.msg.answer').filter({ hasText: '这条草稿应该保留' }).first().waitFor()
  assert.equal(await selected(model), 'demo-large')
  await label('输入任务').fill('等待')
  await label('输入任务').press('Enter')
  await button('暂停').waitFor()
  await pickChoice(app, 'Claude Code')
  await shot('03-handoff')
  await button('现在接手').click()
  await page.locator('.next-choice').waitFor({ state: 'detached' })
  await page.locator('.turn-line').filter({ hasText: 'Claude Code · 执行中' }).waitFor()
  await button('终止本轮').click()
  await button('继续任务').waitFor()
  await button('新建 Bot 群').click()
  const modal = page.getByRole('dialog')
  assert.equal(await modal.locator('.room-editor-grid,.bot-pick').count(), 0)
  await label('群名称').fill('自动分工')
  await button('创建群聊').click()
  const task = label('群任务')
  await task.waitFor()
  await task.fill('精简一份演示报告')
  await task.press('Enter')
  const feed = page.locator('.room-feed')
  await feed.locator('.msg.answer').filter({ hasText: '模拟验收通过' }).last().waitFor()
  assert.ok((await feed.locator('.bot-turn').count()) >= 5)
  assert.doesNotMatch(await feed.innerText(), /"steps"|"decision"|RITA_REVIEW/)
  await shot('04-room')
  await button('群设置').click()
  await label('修改群名').waitFor()
  assert.doesNotMatch(await modal.innerText(), /成员模型|模型与分工|接力顺序/)
  await button('关闭').click()
  await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await page.waitForFunction(() => innerWidth <= 1010)
  await button('展开右栏').click()
  await shot('05-room-small')
  await button('新对话').click()
  await openPicker(app)
  await shot('06-small-strip')
  assert.deepEqual(errors, [])
  console.log(
    'PASS compact search, access, application/model strips, handoff, managed group, narrow layout',
  )
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(dir, 'failed.png'), timeout: 4500 }).catch(() => {})
    console.error(
      await page
        .locator('main')
        .innerText({ timeout: 1000 })
        .then((s) => s.slice(-700))
        .catch(() => ''),
    )
  }
  throw e
} finally {
  await instance.close()
  assert.ok(!page || page.isClosed())
  assert.ok(child.exitCode !== null || child.signalCode !== null)
  console.log('Closed isolated demo window and process')
}
