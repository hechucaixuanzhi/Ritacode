import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
mkdirSync('.local', { recursive: true })

const testDir = mkdtempSync(resolve('.local/desktop-'))
const env = { ...process.env, RITACODE_TEST_DIR: testDir }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--demo'], env, timeout: 30000 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const shot = async (tag) => {
    await page.screenshot({ path: testDir + '/' + tag + '.png' })
  }
  const check = async () =>
    assert.equal(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  await page.getByText('演示模式 · 模拟回复').waitFor()
  await btn('设置').click()
  await btn('浅色').click()
  await btn('总览').click()
  await page.locator('.avatar').first().waitFor()
  await check()
  await shot('overview')
  await btn('记录').first().click()
  await page.getByLabel('剩余', { exact: true }).fill('45')
  await btn('保存记录').click()
  await page.getByText('45 积分', { exact: false }).first().waitFor()
  await btn('新建会话').click()
  await page.locator('dialog label').filter({ hasText: 'WorkBuddy' }).click()
  await page.locator('dialog label').filter({ hasText: 'MiniMax' }).click()
  await btn('连接 2 个').click()
  await page.locator('.tabs button').filter({ hasText: '已连接' }).nth(1).waitFor()
  await page.getByLabel('输入任务').fill('审批')
  await page.getByLabel(/同发/).check()
  await btn('发送').click()
  await page.locator('.job textarea').nth(1).fill('等待')
  await btn('确认发送').click()
  await btn('允许一次').waitFor()
  await shot('approval')
  await btn('允许一次').click()
  await page.getByText(/模拟回复 · 已允许/).waitFor()
  await page.locator('.tabs button').nth(1).click()
  await btn('停止').click()
  await btn('恢复会话').click()
  await page.getByLabel('输入任务').fill('测试\n\n' + '~~~js\nconst score = 3\n~~~')
  await btn('发送').click()
  await btn('复制代码').waitFor()
  await shot('workspace')
  await btn('设置').click()
  await btn('深色').click()
  await btn('用量统计').click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await shot('usage')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await btn('Agent 管理').click()
  await check()
  await shot('agents')
  await btn('总览').click()
  await check()
  assert.deepEqual(errors, [])
  console.log(
    'PASS Electron renderer, IPC, quota record, concurrent approval, stop, restore, markdown, themes, layout',
  )
} finally {
  await app.close()
}
