import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/team-ui-'))
console.log(dir)
const env = { ...process.env, RITACODE_TEST_DIR: dir }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--simple', '--demo'], env, timeout: 30000 })
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
  const checkOverflow = async () => {
    const overflow = await page
      .locator('main,.chat,.compose,.session-tools,.team-setup,dialog,.team-progress')
      .evaluateAll((els) => els.filter((x) => x.clientWidth + 2 < x.scrollWidth).map((x) => x.className))
    assert.deepEqual(overflow, [])
  }
  await button('展开右栏').click()
  await page.getByText('14 个在线').waitFor()
  await button('隐藏右栏').click()
  await field('会话应用').selectOption('OpenCode')
  const task = '请同伴复核排期'
  const home = field('新对话内容')
  await home.fill(task)
  const openActions = async () => {
    if (!(await button('自动协作').isVisible())) await button('协作方式').click()
  }
  const team = {
    click: async () => {
      await openActions()
      await button('自动协作').click()
    },
  }
  await team.click()
  const files = field('交付文件')
  await files.waitFor()
  assert.ok(await field('允许调用 MiniMax Code').isChecked())
  for (const name of ['OpenCode', '豆包工作', 'ZCode'])
    assert.equal(await field('允许调用 ' + name).count(), 0)
  await checkOverflow()
  await shot('setup')
  await files.fill('../outside.json')
  assert.ok(await button('本次启用').isDisabled())
  await files.fill('reports/summary.json')
  await button('本次启用').click()
  await openActions()
  assert.ok(await button('任务接力').isDisabled())
  assert.equal(await home.inputValue(), task)
  await team.click()
  assert.equal(await files.inputValue(), 'reports/summary.json')
  await files.fill('')
  await button('保存设置').click()
  await home.press('Enter')
  const progress = page.locator('.team-progress')
  await page.locator('.team-progress[data-state="待核对"]').waitFor()
  await progress.locator('summary').click()
  await progress.locator('section b').filter({ hasText: 'MiniMax Code' }).first().waitFor()
  await checkOverflow()
  await shot('collaboration')
  assert.equal(await page.locator('.msg.user').count(), 1)
  await openActions()
  assert.ok(await button('任务接力').isEnabled())
  const input = field('输入任务')
  await input.fill('这是保留的草稿')
  await team.click()
  await button('本次启用').click()
  await team.click()
  await button('关闭协作').click()
  assert.equal(await input.inputValue(), '这是保留的草稿')
  await openActions()
  assert.ok(await button('任务接力').isEnabled())
  await input.fill(task)
  await team.click()
  await button('本次启用').click()
  await button('发送').click()
  await page.locator('.msg.user').nth(1).waitFor()
  await page.locator('.team-progress[data-state="待核对"]').nth(1).waitFor()
  assert.equal(await progress.count(), 2)
  assert.ok((await progress.first().textContent()).includes('MiniMax Code'))
  await checkOverflow()
  assert.deepEqual(errors, [])
  console.log('PASS scoped team setup, task submission, result, draft recovery, mutual exclusion')
} catch (e) {
  await page?.screenshot({ path: join(dir, 'failure.png') }).catch(() => {})
  throw e
} finally {
  await app.close()
}
