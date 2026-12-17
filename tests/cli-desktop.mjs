import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/cli-ui-'))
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
  const shot = (name) =>
    page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled', timeout: 5000 })
  const modal = page.locator('dialog:has(.cli-manager)')
  const inside = (name) => modal.getByRole('button', { name, exact: true })
  const check = async () => {
    const overflow = await page
      .locator('dialog,.cli-manager,.cli-body,.cli-list,.cli-detail,.cli-info,.cli-bar,.cli-help')
      .evaluateAll((els) =>
        els.filter((x) => x.clientWidth + 2 < x.scrollWidth).map((x) => x.className || x.tagName),
      )
    assert.deepEqual(overflow, [])
    assert.equal(await modal.locator('[role=alert]').count(), 0)
  }
  const show = async () => {
    if (!(await button('Agent CLI').isVisible())) await button('设置').click()
    await button('Agent CLI').click()
    await modal.locator('.cli-item').first().waitFor()
  }
  const query = field('搜索 Agent CLI')
  const auto = field('启动时自动连接')
  const appSelect = field('会话应用')
  await page.getByText('演示模式 · 模拟回复').waitFor()
  await appSelect.selectOption('MiniMax Code')
  const draft = field('新对话内容')
  await draft.fill('保留这份草稿')
  await show()
  await check()
  await shot('manager')
  await inside('仅终端').click()
  await modal.locator('.cli-item').first().waitFor()
  assert.equal(await inside('用于对话').count(), 0)
  assert.equal(await auto.count(), 0)
  await inside('打开终端').waitFor()
  await inside('已接入').click()
  await query.fill('opencode')
  await modal.locator('.cli-detail h3').filter({ hasText: 'OpenCode' }).waitFor()
  assert.ok(await auto.isChecked())
  await auto.click()
  await modal.locator('.cli-auto input:not(:checked)').waitFor()
  await inside('收藏此助手').click()
  await inside('取消收藏').waitFor()
  await inside('收藏').click()
  assert.equal(await modal.locator('.cli-item').count(), 1)
  await inside('检查连接').click()
  await modal.getByText(/连接可用 · /).waitFor()
  await inside('检查版本').click()
  await modal.getByText('版本检查通过').waitFor()
  await inside('查看帮助').click()
  await modal.locator('.cli-help pre').waitFor()
  assert.ok((await modal.locator('.cli-help pre').innerText()).trim())
  await check()
  await inside('收起帮助').click()
  await inside('隐藏').click()
  await modal.locator('.cli-none').waitFor()
  await inside('已隐藏').click()
  await inside('恢复显示').click()
  await modal.locator('.cli-none').waitFor()
  await inside('全部').click()
  await inside('重新扫描').click()
  await modal.getByText('已重新扫描').waitFor()
  await inside('关闭').click()
  await show()
  await query.fill('opencode')
  await inside('取消收藏').waitFor()
  assert.equal(await auto.isChecked(), false)
  await auto.click()
  await modal.locator('.cli-auto input:checked').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await page.waitForFunction(() => innerWidth <= 1010)
  await check()
  await shot('narrow')
  await inside('用于对话').click()
  await modal.waitFor({ state: 'detached' })
  assert.equal(await appSelect.inputValue(), 'OpenCode')
  assert.equal(await draft.inputValue(), '保留这份草稿')
  assert.equal(await page.locator('.msg.user').count(), 0)
  await draft.press('Enter')
  const body = field('输入任务')
  await page.getByText('模拟回复 · 保留这份草稿').waitFor()
  await body.fill('切换后继续这条消息')
  await show()
  await query.fill('MiniMax')
  await modal.locator('.cli-detail h3').filter({ hasText: 'MiniMax' }).waitFor()
  await inside('用于对话').click()
  await modal.waitFor({ state: 'detached' })
  await page.waitForFunction(
    () => document.querySelector('[aria-label="会话应用"]')?.value === 'MiniMax Code',
  )
  assert.equal(await body.inputValue(), '切换后继续这条消息')
  assert.equal(await page.locator('.msg.user').count(), 1)
  assert.deepEqual(errors, [])
  console.log(
    'PASS Agent CLI search, terminal-only boundary, favorite, hidden, startup settings, version, help, rescan and in-thread selection',
  )
} catch (e) {
  await page?.screenshot({ path: join(dir, 'failure.png'), timeout: 2500 }).catch(() => {})
  throw e
} finally {
  await app.close()
}
