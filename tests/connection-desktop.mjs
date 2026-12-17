import { _electron as electron } from 'playwright-core'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { Service } from '../dist/service.cjs'

// Deliberately delay the mock handshake. Enter must work while a cold session is loading.
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/slow-connect-'))
const runtime = join(dir, 'runtime')
const data = join(dir, 'data')
const dist = join(runtime, 'dist')
mkdirSync(dist, { recursive: true })
mkdirSync(data)
copyFileSync('package.json', join(runtime, 'package.json'))
for (const file of readdirSync('dist', { withFileTypes: true })) {
  if (file.isFile()) copyFileSync(join('dist', file.name), join(dist, file.name))
}
const fake = join(dist, 'fake.mjs')
writeFileSync(fake, 'await new Promise(done => setTimeout(done, 2000))\n' + readFileSync(fake, 'utf8'))
const seed = new Service(runtime, data, true)
try {
  await seed.action({ op: 'prefs', prefs: { ...seed.prefs, autoConnect: false, theme: 'dark' } })
} finally {
  seed.close()
}
console.log(dir)
const env = { ...process.env, RITACODE_TEST_DIR: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: [runtime, '--simple', '--demo'], env, timeout: 30000 })
let page
try {
  page = await app.firstWindow()
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data)
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
  const input = page.getByLabel('输入任务', { exact: true })
  const model = page.getByLabel('原生模型', { exact: true })
  const replies = page.locator('.msg.answer')
  const disconnect = async () => {
    await button('会话操作').click()
    await button('断开').click()
    await button('连接并发送').waitFor()
  }
  await button('新对话').waitFor()
  assert.equal(await page.locator('aside .settings').count(), 1)
  assert.equal(await page.locator('.inspector').count(), 0)
  await shot('home')
  await button('协作方式').click()
  for (const name of ['任务接力', '三档执行', '自动协作']) await button(name).waitFor()
  await shot('menu')
  await page.keyboard.press('Escape')
  await button('连接').click()
  await input.fill('连接时按回车')
  await input.press('Enter')
  await button('取消发送').waitFor()
  await button('设置').click()
  assert.equal(await page.locator('.preferences .setting:visible').count(), 1)
  for (const name of ['额度中心', '模型分档', '记忆']) {
    await button(name).click()
    await page.locator('dialog[open]').waitFor()
    await page.locator('dialog[open]').getByRole('button', { name: '关闭', exact: true }).first().click()
  }
  await button('返回工作区').click()
  await replies.filter({ hasText: '连接时按回车' }).waitFor()
  assert.equal(await page.locator('.msg.user').count(), 1)
  await model.selectOption('demo-large')
  await page.waitForFunction(
    () => document.querySelector('[aria-label="原生模型"]')?.value === 'demo-large',
  )
  await disconnect()
  await input.fill('断线时保留草稿')
  await button('连接并发送').click()
  await button('取消发送').click()
  await button('发送').waitFor()
  assert.equal(await input.inputValue(), '断线时保留草稿')
  assert.equal(await model.inputValue(), 'demo-large')
  assert.equal(await replies.count(), 1)
  await disconnect()
  await input.press('Enter')
  await replies.filter({ hasText: '断线时保留草稿' }).waitFor()
  await button('会话操作').waitFor()
  assert.equal(await model.inputValue(), 'demo-large')
  assert.equal(await page.locator('.msg.user').count(), 2)
  assert.equal(await replies.count(), 2)
  const positions = await page
    .locator('.response .message-actions')
    .first()
    .evaluate((el) => ({
      speaker: el.querySelector('.reply-agent').getBoundingClientRect().left,
      start: el.getBoundingClientRect().left,
    }))
  assert.ok(Math.abs(positions.start - positions.speaker) < 2)
  assert.equal(await input.inputValue(), '')
  await shot('reconnected')
  assert.deepEqual(errors, [])
  console.log(
    'PASS slow connect, settings roundtrip, exactly once, cancel, model restore and offline send',
  )
} catch (e) {
  await page?.screenshot({ path: join(dir, 'failure.png') }).catch(() => {})
  throw e
} finally {
  await app.close()
  assert.ok(!page || page.isClosed())
}
