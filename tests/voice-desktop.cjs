const fs = require('fs'),
  p = require('path'),
  assert = require('assert/strict')
const { chromium } = require(require.resolve('playwright-core', { paths: [process.cwd()] }))
const { Service } = require(p.resolve('dist/service.cjs'))
// Run from the repository root with permission for an isolated headless Edge test.
fs.mkdirSync('.local', { recursive: true })
const dir = fs.mkdtempSync(p.resolve('.local/voice-'))
const svc = new Service(process.cwd(), dir, true)
;(async () => {
  let browser, page
  try {
    await svc.warm()
    const [sid] = await svc.action({ op: 'start', names: ['OpenCode'], cwd: svc.cwd })
    const gid = await svc.action({
      op: 'room',
      command: {
        kind: 'create',
        cwd: svc.cwd,
        title: '测试协作群',
        members: ['WorkBuddy', 'MiniMax Code', 'MiMo Code'].map((name) => ({ name, role: '复核' })),
      },
    })
    await new Promise((r) => setTimeout(r, 800))
    const snapshot = await svc.action({ op: 'read' })
    snapshot.prefs.theme = 'dark'
    snapshot.threads.find((t) => t.id === sid).title = '测试单聊'
    snapshot.rooms.find((t) => t.id === gid).title = '测试协作群'
    browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
      chromiumSandbox: true,
      args: ['--disable-background-networking'],
    })
    const ctx = await browser.newContext({
      offline: true,
      serviceWorkers: 'block',
      viewport: { width: 1200, height: 800 },
    })
    page = await ctx.newPage()
    const errors = [],
      ops = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(3000)
    await page.exposeFunction('mock', (a) => {
      ops.push(a.op)
      if (a.op === 'voice') return a.mode === 'stop' ? '语音文字' : undefined
      return a.op === 'read' ? snapshot : a.op === 'files' ? [] : undefined
    })
    await page.addInitScript(() => {
      window.rita = { listen: () => () => {}, invoke: (a) => window.mock(a) }
    })
    await page.goto(require('url').pathToFileURL(p.resolve('dist/index.html')).href + '?simple=1')
    const mic = page.locator('.voice-toggle')
    for (const [name, selector] of [
      ['', '.quick-composer'],
      ['测试单聊', '.task-composer'],
      ['测试协作群', '.room-compose'],
    ]) {
      if (name) await page.getByText(name, { exact: true }).first().click()
      const box = page.locator(selector + ' textarea')
      await box.fill('前后')
      await box.evaluate((el) => el.setSelectionRange(1, 1))
      await mic.click()
      await page.getByLabel('停止并转录').waitFor()
      assert.equal(
        await page
          .locator(selector + ' .primary')
          .last()
          .isDisabled(),
        true,
      )
      await page.keyboard.press('Escape')
      assert.equal(await box.inputValue(), '前后')
      await mic.click()
      await page.getByLabel('停止并转录').click()
      await page.waitForFunction(
        (s) => document.querySelector(s + ' textarea')?.value === '前语音文字后',
        selector,
      )
      console.log(selector, 'OK')
    }
    assert.equal(ops.includes('send') || ops.includes('room'), false)
    assert.deepEqual(errors, [])
  } catch (e) {
    console.error(e.message)
    if (page) console.log((await page.locator('body').innerText()).slice(0, 270))
    process.exitCode = 1
  } finally {
    if (browser) await browser.close()
    svc.close()
  }
})()
