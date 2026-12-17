import { _electron as electron } from 'playwright-core'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

// Keep the real build untouched. The ordinary demo has two entries. This copy
// only expands the fake catalog so the packaged search and native selection
// paths can be exercised together without contacting any providers.
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/settings-demo-'))
const runtime = join(dir, 'runtime'),
  dist = join(runtime, 'dist')
mkdirSync(dist, { recursive: true })
copyFileSync('package.json', join(runtime, 'package.json'))
for (const name of readdirSync('dist', { withFileTypes: true })) {
  if (name.isFile() && name.name !== 'fake.mjs')
    copyFileSync(join('dist', name.name), join(dist, name.name))
}
const fixture = readFileSync('dist/fake.mjs', 'utf8')
const ids = [
  'demo-small',
  'demo-large',
  ...Array.from({ length: 8 }, (_, n) => 'demo-provider/model-' + (n + 1)),
]
const expanded = fixture.replace(/\['demo-small',\s*'demo-large'\]/, JSON.stringify(ids))
assert.notEqual(expanded, fixture, 'update demo model fixture')
writeFileSync(join(dist, 'fake.mjs'), expanded)
console.log(dir)
const env = { ...process.env, RITACODE_TEST_DIR: join(dir, 'data') }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: [runtime, '--simple', '--demo'], env, timeout: 30000 })
const child = app.process()
let page
try {
  page = await app.firstWindow()
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), env.RITACODE_TEST_DIR)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const shot = async (name) =>
    page.screenshot({ path: join(dir, name + '.png'), timeout: 5000, animations: 'disabled' })
  const check = async () => {
    const problems = await page
      .locator(
        'main,aside,.workbar,.chat,.quick-inner,.quick-composer,.task-composer,.task-tools,.session-tools,.preferences,.preferences nav,.pref-row,.model-results',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((el) => el.scrollWidth > el.clientWidth + 2)
          .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
      )
    assert.deepEqual(problems, [])
  }
  const selected = async (value) =>
    page.waitForFunction((value) => {
      const field = document.querySelector('[aria-label="原生模型"]')
      return field?.value === value && !field.disabled
    }, value)
  const section = async (label, heading) => {
    await page
      .getByRole('navigation', { name: '设置分区' })
      .getByRole('button', { name: label, exact: true })
      .click()
    await page.waitForFunction((label) => {
      const h = Array.from(document.querySelectorAll('.preferences h2')).find(
        (n) => n.textContent === label,
      )
      const nav = document.querySelector('.preferences nav')
      const box = h.getBoundingClientRect()
      return box.top >= nav.getBoundingClientRect().bottom - 1 && box.bottom <= window.innerHeight
    }, heading)
    assert.ok(
      await page
        .locator('.preferences nav')
        .evaluate(
          (nav) =>
            Math.abs(nav.getBoundingClientRect().top - nav.parentElement.getBoundingClientRect().top) <
            2,
        ),
      'settings navigation must cover the top of the scroll area',
    )
    await check()
  }

  await page.getByText('演示模式 · 模拟回复').waitFor()
  await button('展开右栏').click()
  await page.getByText('14 个在线').waitFor()
  await button('隐藏右栏').click()
  await field('会话应用').selectOption('OpenCode')
  await selected('demo-small')
  const draft = '在隔离项目中创建一个简单的记账页面'
  await field('新对话内容').fill(draft)
  await button('搜索模型').click()
  await field('筛选模型').fill('model-7')
  assert.equal(await page.locator('.model-results button').count(), 1)
  await check()
  await shot('model-picker')
  await page.locator('.model-results button').click()
  await selected('demo-provider/model-7')
  assert.equal(await field('新对话内容').inputValue(), draft)
  await button('发送').click()
  await page.locator('.msg.answer').filter({ hasText: draft }).first().waitFor()
  await selected('demo-provider/model-7')
  await field('输入任务').fill('请保留草稿')
  await field('会话应用').selectOption('Kimi Code')
  await button('不共享').waitFor()
  await field('原生模型').selectOption('demo-large')
  await selected('demo-large')
  assert.equal(await field('输入任务').inputValue(), '请保留草稿')
  await check()
  await shot('thread-wide')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await page.waitForFunction(() => innerWidth <= 1010)
  await check()
  await shot('thread-narrow')
  await button('搜索模型').click()
  await field('筛选模型').fill('no-match')
  await page.getByText('没有匹配的模型').waitFor()
  await field('筛选模型').fill('model-6')
  await field('筛选模型').press('Enter')
  await selected('demo-provider/model-6')
  await button('设置').click()
  await button('深色').click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await check()
  await shot('settings-general')
  await section('连接', '应用与连接')
  await field('刷新本机入口与记录').selectOption('30')
  await page.waitForFunction(
    () => document.querySelector('[aria-label="刷新本机入口与记录"]')?.value === '30',
  )
  await section('额度', '应用额度偏好')
  await field('查找应用或 CLI').fill('opencode')
  assert.equal(await page.locator('.app-billing').count(), 1)
  await field('OpenCode 额度优先级').selectOption('订阅额度')
  await page.waitForFunction(
    () => document.querySelector('[aria-label="OpenCode 额度优先级"]')?.value === '订阅额度',
  )
  await check()
  await shot('settings-quota')
  await field('查找应用或 CLI').fill('')
  await section('权限与数据', '权限与本地数据')
  await shot('settings-data')
  await section('常规', '外观与运行')
  await button('浅色').click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  await check()
  await shot('settings-light')
  await button('返回工作区').click()
  await selected('demo-provider/model-6')
  assert.equal(await field('输入任务').inputValue(), '请保留草稿')
  await check()
  await button('设置').click()
  await button('完整界面').click()
  await button('新建会话').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('.options label').filter({ hasText: 'Claude Code' }).click()
  await dialog.getByLabel('原生模型', { exact: true }).selectOption('demo-provider/model-8')
  await shot('new-cli-model')
  await dialog.getByRole('button', { name: '连接', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await selected('demo-provider/model-8')
  assert.equal(await field('会话应用').inputValue(), 'Claude Code')
  await check()
  assert.deepEqual(errors, [])
  console.log(
    'PASS demo model search, startup choice, app switch, scoped draft, settings navigation, quotas, narrow layout',
  )
} catch (e) {
  if (page && !page.isClosed())
    await page.screenshot({ path: join(dir, 'failed.png'), timeout: 4000 }).catch(() => {})
  throw e
} finally {
  await app.close()
  assert.ok(!page || page.isClosed())
  assert.ok(child.exitCode !== null || child.signalCode !== null)
  console.log('Closed isolated test window and process')
}
