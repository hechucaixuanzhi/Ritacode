import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { Service } from '../dist/service.cjs'
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/transcript-'))
console.log(dir)
const seed = new Service(process.cwd(), dir, true)
const title = '整理工作计划'
const question = '把今天的工作按优先级排一下，给我一个清晰的计划。'
const answer = [
  '建议先完成 **登录修复**，确认回归通过后再发布。其余两项可以并行准备。',
  '',
  '## 今天的安排',
  '',
  '| 时间 | 任务 | 完成标准 |',
  '| --- | --- | --- |',
  '| 09:30 | 修复登录 | 重新打开后保持登录状态 |',
  '| 11:00 | 核对文档 | 安装说明与当前版本一致 |',
  '| 15:00 | 发布预览版 | 验证下载和启动 |',
  '',
  '发布前运行 `npm test`，确认所有检查通过。',
].join('\n')
const code = 'const total = tasks.filter(task => task.done).length'
try {
  await seed.warm('OpenCode')
  const [id] = seed.start(['OpenCode'], seed.cwd)
  const t = seed.thread(id)
  t.title = title
  seed.add(t, 'note', '已切换至 OpenCode · 下次发送将带上近期对话')
  seed.add(t, 'user', question, '订阅额度 · 自动 · test')
  seed.add(t, 'answer', answer)
  seed.add(t, 'usage', '上下文 220 / 2048 tokens · 原生报告费用 0 USD')
  seed.add(t, 'usage', '本轮原生报告 90 tokens')
  seed.flush(t)
  await seed.action({ op: 'prefs', prefs: { ...seed.prefs, theme: 'dark' } })
} finally {
  seed.close()
}
const env = { ...process.env, RITACODE_TEST_DIR: dir }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--simple', '--demo'], env, timeout: 30000 })
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(12500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = page.getByLabel('输入任务', { exact: true })
  const editor = page.getByLabel('编辑消息内容')
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png') })
  // Exercise the complete IPC route without replacing the desktop clipboard.
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => {
      globalThis.copiedText = text
    }
  })
  const copy = async (name, text) => {
    await button(name).first().click()
    await button(name).first().getByText('已复制').waitFor()
    assert.equal(await app.evaluate(() => globalThis.copiedText), text)
  }
  await page.locator('.history button').filter({ hasText: title }).click()
  await field.waitFor()
  await button('展开右栏').waitFor()
  await page.locator('.prose table').waitFor()
  assert.doesNotMatch(await page.locator('.feed').innerText(), /上下文|原生报告|已切换至|订阅额度/)
  assert.equal(
    await page.locator('.prose code').evaluate((el) => getComputedStyle(el).display),
    'inline',
  )
  await shot('reading')
  await copy('复制消息', question)
  await copy('复制回复', answer)
  await page.locator('.response').getByRole('button', { name: '消息详情' }).click()
  await page
    .locator('dialog')
    .getByText(/上下文 220/)
    .waitFor()
  await page
    .locator('dialog')
    .getByText(/90 tokens/)
    .waitFor()
  await button('关闭').click()
  await page.locator('.prose strong').evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    const s = window.getSelection()
    s.removeAllRanges()
    s.addRange(r)
  })
  await button('引用回复').click()
  assert.equal(await field.inputValue(), '> 登录修复\n\n')
  await field.fill('保留我的草稿')
  await button('编辑消息').click()
  assert.equal(await editor.inputValue(), question)
  await editor.fill('取消本次编辑')
  await editor.press('Escape')
  assert.equal(await page.locator('.msg.user').innerText(), question)
  await button('编辑消息').click()
  await editor.fill('写一行统计已完成任务的代码。')
  await shot('edit')
  await editor.press('Shift+Enter')
  assert.match(await editor.inputValue(), /\n$/)
  await editor.fill('示例\n\n~~~js\n' + code + '\n~~~')
  await button('重新发送').click()
  await button('复制代码').waitFor()
  await copy('复制代码', code)
  await button('自动换行').click()
  await page.locator('pre.wrapped').waitFor()
  assert.equal(await field.inputValue(), '保留我的草稿')
  assert.equal(await page.locator('.msg.user').first().innerText(), question)
  await button('引用回复').last().click()
  assert.ok((await field.inputValue()).includes('> ' + code))
  await button('重新生成').click()
  await page.locator('.response').nth(2).locator('pre').waitFor()
  assert.equal(await page.locator('.msg.user').count(), 3)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1010, 690))
  await button('展开右栏').click()
  await page.waitForFunction(() => innerWidth <= 1010)
  await page.locator('.feed').evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 75))
  await button('回到最新消息').waitFor({ timeout: 2000 })
  await page.locator('.feed').evaluate((el) => (el.scrollTop = 0))
  await button('回到最新消息').waitFor()
  await button('回到最新消息').click()
  await page.waitForFunction(() => {
    const el = document.querySelector('.feed')
    return el.scrollHeight - el.scrollTop - el.clientHeight < 5
  })
  await shot('narrow')
  assert.equal(await page.locator('.feed').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  assert.deepEqual(errors, [])
  console.log(
    'PASS copy message/reply/code, details, edit, cancel, resend, keep draft, quote, regenerate, wrap, jump, narrow',
  )
} catch (e) {
  await page?.screenshot({ path: join(dir, 'failure.png') }).catch(() => {})
  throw e
} finally {
  const child = app.process()
  await app.close()
  console.log('isolated app closed', child.exitCode)
}
