// Requires permission for offline Edge UI acceptance; Service runs only fake adapters.
const fs = require('fs'),
  p = require('path'),
  assert = require('assert/strict')
const { chromium } = require('playwright-core')
const { Service } = require('../dist/service.cjs')
fs.mkdirSync('.local', { recursive: true })
const dir = fs.mkdtempSync(p.resolve('.local/panel-'))
console.log(dir)
const svc = new Service(process.cwd(), dir, true)
;(async () => {
  let browser, page
  try {
    const read = () => {
      const s = svc.snapshot()
      s.prefs.theme = 'dark'
      const agent = (n) => s.agents.find((a) => a.name === n)
      agent('StepCode').auth = '需登录'
      agent('WorkBuddy').unavailableModels = ['blocked']
      if (agent('WorkBuddy').preview)
        agent('WorkBuddy').preview.models = [
          ...agent('WorkBuddy').preview.models,
          { id: 'blocked', name: 'Demo restricted' },
        ]
      return s
    }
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
    page.setDefaultTimeout(6500)
    await page.exposeFunction('mock', (a) => {
      ops.push(a)
      return a.op === 'read' ? read() : svc.action(a)
    })
    svc.changed = () => page.evaluate((s) => window.accept?.(s), read()).catch(() => {})
    await page.addInitScript(() => {
      window.rita = {
        listen: (f) => {
          window.accept = f
          return () => {}
        },
        invoke: (a) => window.mock(a),
      }
    })
    await page.goto(require('url').pathToFileURL(p.resolve('dist/index.html')).href + '?simple=1')
    const box = page.locator('.quick-composer textarea'),
      panel = page.locator('.pick-strip:popover-open')
    const app = page.locator('.session-app'),
      model = page.locator('.pick-model')
    const shot = async (n) => {
      await panel.waitFor()
      await page.waitForTimeout(180)
      const bounds = await panel.boundingBox()
      assert.ok(
        bounds.y >= 0 &&
          bounds.height > 118 &&
          bounds.x >= 0 &&
          bounds.x + bounds.width <= page.viewportSize().width,
      )
      assert.ok(await panel.locator('.pick-row').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
      await page.screenshot({ path: p.join(dir, n + '.png') })
    }
    await box.waitFor()
    assert.ok(await page.locator('.quick-send').isDisabled())
    await box.press('Enter')
    assert.equal(ops.filter((a) => a.op === 'start').length, 0)
    await app.click()
    await shot('app')
    assert.ok(await panel.locator('[value="StepCode"]').isDisabled())
    await panel.locator('.pick-nav button').last().click()
    await shot('cli')
    assert.equal(await panel.locator('[value="WorkBuddy"]').count(), 0)
    await panel.locator('input').fill('codex')
    assert.equal(await panel.locator('.app-choice').count(), 1)
    await panel.locator('.pick-nav button').first().click()
    await panel.locator('input').fill('work')
    await panel.locator('input').press('Enter')
    await model.locator('.model-caption').filter({ hasText: 'demo-small' }).waitFor()
    assert.ok(ops.some((a) => a.op === 'catalog' && a.name === 'WorkBuddy' && a.prepare))
    assert.equal(svc.snapshot().threads.length, 0)
    await model.click()
    await shot('models')
    assert.ok(await panel.locator('[value="blocked"]').isDisabled())
    await panel.locator('input').fill('large')
    await panel.locator('input').press('Enter')
    await box.fill('仅模拟发送一次')
    await page.locator('.quick-send').click()
    await page.locator('.msg.answer').first().waitFor()
    assert.equal(ops.filter((a) => a.op === 'send').length, 1)
    assert.equal(svc.snapshot().threads[0].model, 'demo-large')
    assert.equal(svc.snapshot().threads[0].name, 'WorkBuddy')
    await page.setViewportSize({ width: 780, height: 590 })
    await page.locator('.task-composer textarea').fill('继续之前的工作')
    await app.click()
    await shot('narrow')
    await panel.locator('button[value="MiMo Code"]').click()
    await page.waitForFunction(() => document.querySelector('.session-app')?.value === 'MiMo Code')
    assert.equal(await page.locator('.task-composer textarea').inputValue(), '继续之前的工作')
    assert.equal(ops.filter((a) => a.op === 'send').length, 1)
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      ops.map((a) => a.op),
    )
  } catch (e) {
    console.error(e.stack)
    if (page) console.log((await page.locator('body').innerText()).slice(-300))
    process.exitCode = 1
  } finally {
    svc.changed = () => {}
    if (browser) await browser.close()
    svc.close()
  }
})()
