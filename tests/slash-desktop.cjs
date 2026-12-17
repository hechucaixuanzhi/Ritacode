const fs = require('fs'),
  p = require('path'),
  assert = require('assert/strict')
const { chromium } = require(require.resolve('playwright-core', { paths: [process.cwd()] }))
const { Service } = require(p.resolve('dist/service.cjs'))
// Run from the repository root with permission for an isolated headless Edge test.
fs.mkdirSync('.local', { recursive: true })
const dir = fs.mkdtempSync(p.resolve('.local/slash-'))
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
      return a.op === 'read' ? snapshot : a.op === 'files' ? [] : undefined
    })
    await page.addInitScript(() => {
      window.rita = { listen: () => () => {}, invoke: (a) => window.mock(a) }
    })
    await page.goto(require('url').pathToFileURL(p.resolve('dist/index.html')).href + '?simple=1')
    let box = page.locator('.quick-composer textarea')
    const press = async (s) => {
      await box.fill(s)
      await box.press('Enter')
    }
    const menu = page.locator('.rita-slash')
    await press('/badcmd')
    assert.match(await menu.innerText(), /没有匹配/)
    assert.equal(await box.inputValue(), '/badcmd')
    await box.fill('/')
    await menu.waitFor()
    await page.screenshot({ path: p.join(dir, 'home.png') })
    await box.press('ArrowDown')
    assert.match(await menu.locator('[aria-selected=true]').innerText(), /模型/)
    await box.press('Escape')
    assert.equal(await menu.count(), 0)
    await press('原稿\n/app')
    await page.locator('.pick-strip:popover-open').waitFor()
    assert.equal(await box.inputValue(), '原稿')
    await page.keyboard.press('Escape')
    await press('/进度')
    await page.locator('.rail-tabs .active').getByText('进度').waitFor()
    await box.fill('/quota')
    await page.locator('.quick-actions .primary').click()
    await page.getByText('额度中心', { exact: true }).first().waitFor()
    assert.equal(await box.inputValue(), '')
    await page.keyboard.press('Escape')
    await page.getByText('测试单聊', { exact: true }).first().click()
    box = page.locator('.task-composer textarea')
    await press('/model')
    await page.locator('.pick-strip:popover-open').waitFor()
    await page.keyboard.press('Escape')
    await box.fill('/review')
    await menu.getByRole('option').first().click()
    assert.match(await box.inputValue(), /独立复审/)
    await press('/verify')
    assert.match(await box.inputValue(), /请实际运行/)
    await page.getByText('测试协作群', { exact: true }).first().click()
    box = page.locator('.room-compose textarea')
    await page.setViewportSize({ width: 830, height: 610 })
    await box.fill('检查项目\n/')
    await menu.waitFor()
    await page.screenshot({ path: p.join(dir, 'room.png') })
    assert.ok(await menu.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await press('检查项目\n/prefer')
    assert.ok(await menu.getByRole('option').count())
    await box.press('Enter')
    assert.match(await box.inputValue(), /^本次优先用.+执行。\n检查项目/)
    await press('/only WorkBuddy')
    assert.match(await box.inputValue(), /^本次只用WorkBuddy执行/)
    await press('/only fakezzz')
    assert.match(await menu.innerText(), /没有匹配/)
    await press('/files')
    await page.locator('.rail-tabs .active').getByText('文件').waitFor()
    assert.equal(ops.includes('send') || ops.includes('room'), false)
    assert.deepEqual(errors, [])
    console.log('OK', ops.slice(0, 12))
  } catch (e) {
    console.error(e.message)
    if (page) console.log((await page.locator('body').innerText()).slice(0, 270))
    process.exitCode = 1
  } finally {
    if (browser) await browser.close()
    svc.close()
  }
})()
