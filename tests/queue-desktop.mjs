import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/queue-ui-'))
console.log(dir)
const env = { ...process.env, RITACODE_TEST_DIR: dir }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--simple', '--demo'], env, timeout: 30000 })
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const send = async (text) => {
    await field('输入任务').fill(text)
    await field('输入任务').press('Enter')
  }
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), timeout: 4000 })
  await page.getByText('演示模式 · 模拟回复').waitFor()
  await button('展开右栏').click()
  await page.getByText('14 个在线').waitFor()
  await button('隐藏右栏').click()
  await field('会话应用').selectOption('OpenCode')
  await button('连接').click()
  await send('审批')
  await button('允许一次').waitFor()
  const choice = field('会话应用')
  assert.deepEqual(
    await choice.locator('optgroup').evaluateAll((groups) => groups.map((g) => g.label)),
    ['应用内置助手', '独立 Agent CLI'],
  )
  await choice.selectOption('Claude Code')
  await field('原生模型').selectOption('demo-large')
  await send('请复核这份实现')
  await button('已排队 1').click()
  assert.match(await page.locator('.queued-row').innerText(), /Claude Code \/ demo-large/)
  assert.match(await page.locator('.turn-line').innerText(), /OpenCode/)
  assert.equal(await page.locator('.feed').count(), 1)
  assert.equal(await page.locator('.approval').count(), 1)
  await shot('running')
  await button('暂停').click()
  await button('继续任务').waitFor()
  await button('继续队列').waitFor()
  await send('再补一个例子')
  await button('已排队 2').waitFor()
  await page.getByTitle('移出队列').last().click()
  await button('已排队 1').waitFor()
  await page.getByTitle('修改消息并暂停队列').click()
  await field('编辑排队消息').fill('复核后给三条建议')
  await button('保存').click()
  await page.locator('.queued-row p').getByText('复核后给三条建议').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await page.waitForFunction(() => innerWidth <= 1010)
  const overflow = await page
    .locator('.chat,.task-composer,.task-tools,.queued-list,.turn-line')
    .evaluateAll((els) => els.filter((x) => x.scrollWidth > x.clientWidth + 2).map((x) => x.className))
  assert.deepEqual(overflow, [])
  assert.equal(await page.locator('.feed').count(), 1)
  assert.equal(await page.locator('.approval').count(), 0)
  await shot('paused')
  await button('继续任务').click()
  await button('允许一次').click()
  await button('暂停').waitFor({ state: 'hidden' })
  await button('继续队列').click()
  await button('允许一次').click()
  await button('暂停').waitFor({ state: 'hidden' })
  await page.locator('.queued-list').waitFor({ state: 'detached' })
  assert.equal(await choice.inputValue(), 'Claude Code')
  assert.equal(await field('原生模型').inputValue(), 'demo-large')
  await send('等待')
  await button('终止本轮').click()
  await button('继续任务').waitFor()
  assert.match(await page.locator('.checkpoint').innerText(), /已停止/)
  assert.deepEqual(errors, [])
  console.log(
    'PASS typed queue, switch app to CLI, edit after pause, continue original, dispatch held queue, stop, compact layout',
  )
} catch (e) {
  await page?.screenshot({ path: join(dir, 'failure.png'), timeout: 4000 }).catch(() => {})
  throw e
} finally {
  await app.close()
}
