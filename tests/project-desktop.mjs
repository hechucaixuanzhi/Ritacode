import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { Service } from '../dist/service.cjs'

mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/projects-'))
const project = join(dir, '小金库')
mkdirSync(project)
console.log(dir)
const seed = new Service(process.cwd(), dir, true)
await seed.action({ op: 'prefs', prefs: { ...seed.prefs, theme: 'dark' } })
seed.close()

const env = { ...process.env, RITACODE_TEST_DIR: dir }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--simple', '--demo'], env, timeout: 30000 })
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(13000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), timeout: 5000 })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const menu = async (label, action) => {
    await button(label).click()
    await page
      .locator('.tree-popup:popover-open')
      .getByRole('button', { name: action, exact: true })
      .click()
  }
  const mode = async (value, scope = page) => {
    await scope.locator('.access-trigger').click()
    await page.getByRole('radio', { name: value, exact: true }).check()
    if (value === '完全访问') await page.locator('.access-warning').waitFor()
    await page
      .locator('.access-panel')
      .getByRole('button', { name: value === '完全访问' ? '确认开启完全访问' : '保存', exact: true })
      .click()
    await page.locator('.access-panel').waitFor({ state: 'detached' })
    await scope.locator('.access-trigger[aria-label="访问权限，' + value + '"]').waitFor()
  }
  const title = (text) => page.locator('.conversation-title').filter({ hasText: text }).waitFor()
  const draft = page.getByLabel('新对话内容', { exact: true })
  const check = async () => {
    const overflow = await page
      .locator('aside, .history,.tree-group,.chat-row,main,.workbar,.inspector,.compose')
      .evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth + 2).map((el) => el.className),
      )
    assert.deepEqual(overflow, [])
  }
  await draft.fill('默认目录的草稿')
  await mode('完全访问')
  // Shim only the isolated demo file picker. No OS dialog or real account is used.
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ filePaths: [folder], canceled: false })
  }, project)
  await button('添加项目').click()
  await button('在小金库新建对话').waitFor()
  await page.locator('.quick-dir').filter({ hasText: '小金库' }).waitFor()
  assert.equal(await draft.inputValue(), '')
  await button('访问权限，逐次询问').waitFor()
  await page.locator('.history-search').fill('小金库')
  await button('在小金库新建对话').waitFor()
  assert.equal(await button('在默认工作区新建对话').count(), 0)
  await button('清空搜索').click()
  await draft.fill('单聊审批测试')
  await button('在默认工作区新建对话').click()
  assert.equal(await draft.inputValue(), '默认目录的草稿')
  await button('在小金库新建对话').click()
  assert.equal(await draft.inputValue(), '单聊审批测试')
  await mode('完全访问')
  await draft.press('Enter')
  await page.getByText('模拟回复 · 已允许', { exact: true }).waitFor()
  await menu('单聊审批测试 的操作', '置顶')
  await page.locator('.tree-pinned .tree-chat').filter({ hasText: '单聊审批测试' }).waitFor()
  await menu('单聊审批测试 的操作', '重命名')
  const edit = page.getByLabel('会话新名称')
  await edit.fill('实现记账页面')
  await edit.press('Enter')
  await title('实现记账页面')
  await menu('小金库 的项目操作', '在此新建 Bot 群')
  const creator = page.locator('dialog:has(.room-create)')
  await creator.locator('code').filter({ hasText: '小金库' }).waitFor()
  await page.getByLabel('群名称').fill('研发协作')
  for (const name of ['WorkBuddy', 'MiniMax Code'])
    await page.locator('.bot-pick button').filter({ hasText: name }).click()
  await mode('自动拒绝', creator)
  await button('创建并连接 · 2').click()
  await page.getByText('2/2 在线', { exact: true }).waitFor()
  await button('访问权限，自动拒绝').waitFor()
  const input = page.getByLabel('群任务', { exact: true })
  await input.fill('审批')
  await input.press('Enter')
  await page.getByText(/2\/2 完成/).waitFor()
  assert.equal(await page.locator('.msg.answer').filter({ hasText: '已拒绝' }).count(), 2)
  await page.getByTitle('置顶会话').click()
  await page.locator('.tree-pinned .room-link').waitFor()
  await mode('完全访问')
  await check()
  await shot('pinned')
  await input.fill('审批')
  await input.press('Enter')
  await page
    .getByText(/2\/2 完成/)
    .nth(1)
    .waitFor()
  assert.equal(await page.locator('.msg.answer').filter({ hasText: '已允许' }).count(), 2)
  await page.locator('.room-link').click({ button: 'right' })
  await page
    .locator('.tree-popup:popover-open')
    .getByRole('button', { name: '归档', exact: true })
    .click()
  await title('新对话')
  await button('显示归档').click()
  await page.locator('.room-link').click()
  await title('研发协作')
  await menu('研发协作 的操作', '取消归档')
  await page.getByText('2/2 在线', { exact: true }).waitFor()
  await page.locator('.tree-pinned .room-link').waitFor()
  await button('访问权限，完全访问').waitFor()
  await menu('研发协作 的操作', '取消置顶')
  await page.locator('.tree-project .room-link').waitFor()
  await menu('实现记账页面 的操作', '归档')
  await button('显示归档').click()
  await menu('实现记账页面 的操作', '取消归档')
  await button('返回项目').click()
  await page.locator('.tree-pinned .tree-chat').waitFor()
  await page.locator('.tree-folder').filter({ hasText: '小金库' }).click()
  assert.equal(await page.locator('.room-link').count(), 0)
  await page.locator('.history-search').fill('审批')
  await page.locator('.room-link').waitFor()
  await page.locator('.tree-pinned .tree-chat').waitFor()
  await button('清空搜索').click()
  await page.locator('.tree-folder').filter({ hasText: '小金库' }).click()
  await page.locator('.room-link').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await page.waitForFunction(() => innerWidth <= 1010)
  await check()
  await button('展开右栏').click()
  await check()
  await shot('compact')
  await button('隐藏右栏').click()
  await button('收起左栏').click()
  await page.locator('.workbar .access-trigger').click()
  await page.getByRole('radio', { name: '完全访问' }).waitFor()
  await shot('access')
  await page.locator('.access-panel').getByRole('button', { name: '取消' }).click()
  assert.deepEqual(errors, [])
  console.log(
    'PASS project drafts, single and room access, pins, rename, archive/restore, search, compact mode',
  )
} catch (e) {
  if (page) await page.screenshot({ path: join(dir, 'failure.png'), timeout: 4000 }).catch(() => {})
  throw e
} finally {
  await app.close()
}
