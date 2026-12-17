import { execFile } from 'node:child_process'
import { mkdtemp, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import type { Page } from 'playwright-core'
import { clean } from './clean.ts'
import { fileIssues } from './reviewLoop.ts'

type FileData = { path: string; content: string }
const root = typeof __dirname === 'string' ? __dirname : join(process.cwd(), 'dist')
const tools = join(root, 'validation')
const check = (ok: unknown, reason: string) => {
  if (!ok) throw Error(reason)
}
export function failureLine(line: string) {
  const l = line.trim().replace(/\x1b\[[0-9;]*m/g, '')
  return (
    /^(?:FAIL(?:ED)?\b|AssertionError|error:|✗|✖|失败)(?![ :：=]*0\b)/i.test(l) ||
    /(?:^|[\s,;，])(?:[1-9]\d*\s+(?:tests? )?failed\b|(?:失败|failed|failures?|fail)\s*[:：=]?\s*[1-9]\d*\b)/i.test(
      l,
    )
  )
}
async function runTests(content: string, required: boolean, signal: AbortSignal) {
  // Windows TEMP can use an 8.3 user alias. Deno checks the expanded path.
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'rita-verify-'))
  try {
    const input = join(dir, 'entry.cjs')
    await writeFile(input, content, { flag: 'wx' })
    const log = await new Promise<string>((resolve, reject) => {
      execFile(
        join(tools, 'deno.exe'),
        [
          'run',
          '--no-prompt',
          '--no-config',
          '--no-npm',
          '--cached-only',
          '--no-lock',
          '--v8-flags=--max-old-space-size=128',
          '--allow-read=' + input,
          input,
        ],
        {
          cwd: dir,
          env: {
            SystemRoot: process.env.SystemRoot,
            TEMP: dir,
            TMP: dir,
            DENO_DIR: dir,
            DENO_NO_UPDATE_CHECK: '1',
            NO_COLOR: '1',
          },
          timeout: 15000,
          signal,
          windowsHide: true,
          maxBuffer: 131072,
          encoding: 'utf8',
        },
        (err, out, stderr) => {
          const text = (stderr + '\n' + out).replaceAll(dir, '<验收目录>').trim()
          const lines = text.split('\n').filter(failureLine)
          if (err || lines.length)
            reject(
              Error(
                'CommonJS 自测失败 ' +
                  (err?.killed ? '超时' : String(err?.code ?? '')) +
                  ' ' +
                  lines.slice(0, 6).join(' ').slice(0, 320) +
                  ' ' +
                  text.slice(0, 370),
              ),
            )
          else resolve(text.slice(-180))
        },
      )
    })
    if (required)
      check(
        /assert|throw\s+|\.test\s*\(|expect\s*\(/.test(content) && !!log,
        '要求内置自测，入口必须实际运行断言并打印结果',
      )
    return 'Deno 兼容 CommonJS 入口正常退出 ' + log
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}
async function interact(page: Page, task: string) {
  const notes: string[] = []
  const find = (re: RegExp) => page.getByRole('button', { name: re }).first()
  const toggle = find(/播放|暂停|继续|启动|运行|play|pause|▶|⏸/i)
  if (/暂停|播放|重播|回放/.test(task)) {
    check(await toggle.isVisible(), '未找到可操作的播放或暂停按钮，请使用有名称的按钮')
    const playbackState = () =>
      page.evaluate(() =>
        JSON.stringify([
          ...Array.from(document.querySelectorAll('button,[role=button]'), (el) => [
            el.textContent,
            el.getAttribute('aria-label'),
            el.getAttribute('aria-pressed'),
            el.getAttribute('title'),
            el.getAttribute('data-state'),
          ]),
          ...Array.from(
            document.querySelectorAll('video,audio'),
            (el) => (el as HTMLMediaElement).paused,
          ),
          ...document.getAnimations().map((a) => a.playState),
        ]),
      )
    const before = await playbackState()
    await toggle.click()
    await page.mouse.move(0, 0)
    await page.waitForTimeout(350)
    if (before === (await playbackState())) {
      const frame = await page.screenshot()
      await page.waitForTimeout(400)
      const moving = !frame.equals(await page.screenshot())
      await toggle.click()
      await page.mouse.move(0, 0)
      await page.waitForTimeout(350)
      const next = await page.screenshot()
      await page.waitForTimeout(400)
      check(
        moving !== !next.equals(await page.screenshot()) || before !== (await playbackState()),
        '播放与暂停切换后未检测到状态或运动变化',
      )
    } else await toggle.click()
    notes.push('播放控件发生状态或运动变化')
  }
  if (/拖.{0,3}进度|进度条/.test(task)) {
    const seek = page.locator('input[type=range]:visible').first()
    const box = await seek.boundingBox()
    check(box && box.width > 10, '没有可拖动的进度条')
    if (box) {
      const y = box.y + box.height / 2
      await page.mouse.move(box.x + box.width * 0.15, y)
      await page.mouse.down()
      const before = await seek.inputValue()
      await page.mouse.move(box.x + box.width * 0.72, y, { steps: 10 })
      await page.mouse.up()
      check(before !== (await seek.inputValue()), '进度拖动无响应')
      notes.push('拖动进度')
    }
  }
  if (/重播/.test(task)) {
    await find(/重播|从头|重新播放|重放|replay|↻/i).click()
    if (/拖.{0,3}进度|进度条/.test(task)) {
      const seek = page.locator('input[type=range]:visible').first()
      await page.waitForTimeout(150)
      const start = await seek.evaluate((e) => {
        const s = e as HTMLInputElement
        return (Number(s.value) - Number(s.min || 0)) / (Number(s.max || 100) - Number(s.min || 0))
      })
      check(start < 0.25, '重播后进度没有回到起点')
      const before = await seek.inputValue()
      await page.waitForTimeout(1200)
      check(before !== (await seek.inputValue()), '重播后时间轴没有前进')
    }
    notes.push('重播')
  }
  if (/回放/.test(task)) {
    const step = find(/单步|步进|下一步/)
    if (await step.isEnabled({ timeout: 500 }).catch(() => false)) await step.click()
    await page.waitForTimeout(1100)
    const replay = find(/回放|历史/)
    const before = await page.screenshot()
    if (await replay.isVisible()) {
      await replay.click()
    } else {
      const history = page.getByRole('slider', { name: /回放|历史|replay|history/i }).first()
      check(await history.isVisible(), '未找到回放按钮或历史滑杆')
      await history.press('End')
      const last = await history.inputValue()
      await history.press('Home')
      check(last !== (await history.inputValue()), '回放滑杆无法定位到更早记录')
      const live = find(/返回实时|退出回放|回到实时/)
      if (await live.isVisible()) check(await live.isEnabled(), '滑动后没有进入可退出的回放状态')
      notes.push('历史滑杆定位')
    }
    await page.waitForTimeout(200)
    check(!before.equals(await page.screenshot()), '回放入口点击无变化')
    notes.push('进入回放')
  }
  return notes.join('、')
}
async function render(svg: boolean, body: string, task: string, signal: AbortSignal) {
  const pw: typeof import('playwright-core') = createRequire(join(root, 'runtime.cjs'))(
    join(tools, 'playwright-core'),
  )
  const browser = await pw.chromium.launch({
    channel: 'msedge',
    headless: true,
    chromiumSandbox: true,
    timeout: 15000,
    args: ['--disable-background-networking', '--disable-sync'],
  })
  const close = () => {
    void browser.close().catch(() => {})
  }
  signal.addEventListener('abort', close, { once: true })
  const timer = setTimeout(close, 22000)
  try {
    signal.throwIfAborted()
    const ctx = await browser.newContext({
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      viewport: { width: 1280, height: 800 },
    })
    const errors: string[] = []
    const url = 'https://offline.invalid/artifact.' + (svg ? 'svg' : 'html')
    await ctx.route('**/*', (r) =>
      r.request().url() === url
        ? r.fulfill({
            body,
            contentType: (svg ? 'image/svg+xml' : 'text/html') + ';charset=utf-8',
            headers: {
              'Content-Security-Policy':
                "default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';img-src data: blob:;media-src data: blob:;font-src data:;connect-src 'none';form-action 'none';base-uri 'none'",
            },
          })
        : r.abort(),
    )
    const page = await ctx.newPage()
    page.setDefaultTimeout(2800)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => void d.dismiss().catch(() => {}))
    await page.goto(url, { timeout: 6500 })
    await page.waitForTimeout(450)
    const parser = await page
      .locator('parsererror')
      .first()
      .textContent({ timeout: 180 })
      .catch(() => null)
    if (parser) throw Error('浏览器解析错误 ' + parser.slice(0, 390))
    check(!errors.length, '启动错误 ' + errors[0])
    const a = await page.screenshot()
    let feedback = ''
    if (svg) {
      const rect = await page.locator('svg').first().boundingBox()
      check(rect && rect.width > 0 && rect.height > 0, 'SVG 无可见区域')
      if (/动画|联动|转动/.test(task)) {
        await page.waitForTimeout(520)
        check(!a.equals(await page.screenshot()), '动画两次渲染画面完全相同')
        feedback = '动画帧发生变化'
      }
    } else {
      check(
        await page.locator('body').evaluate(
          (e) =>
            !!(e as HTMLElement).innerText.trim() ||
            Array.from(e.querySelectorAll('canvas,svg,video,img')).some((el) => {
              const rect = el.getBoundingClientRect()
              return (
                rect.width > 0 &&
                rect.height > 0 &&
                el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
                (!(el instanceof HTMLImageElement) || el.naturalWidth > 0)
              )
            }),
        ),
        '页面无内容',
      )
      feedback = await interact(page, task)
    }
    check(!errors.length, '交互错误 ' + errors[0])
    check(page.url() === url, '页面跳离离线环境')
    return 'Edge 离线渲染成功 ' + feedback
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    await browser.close()
  }
}

export async function runtimeReview(files: FileData[], task: string, signal: AbortSignal) {
  const checks: string[] = [],
    defects: string[] = []
  for (const f of files) {
    signal.throwIfAborted()
    const hash = createHash('sha256').update(f.content).digest('hex').slice(0, 12)
    const prefix = f.path + ' · '
    try {
      const issues = fileIssues(f.path, f.content, /封闭|闭合/.test(task), /CommonJS/i.test(task))
      if (issues.length) throw Error(issues.join(' '))
      let result = ''
      if (/\.(?:svg|html?)$/i.test(f.path))
        result = await render(/\.svg$/i.test(f.path), f.content, task, signal)
      else if (/\.cjs$/i.test(f.path) || (/\.js$/i.test(f.path) && /CommonJS/i.test(task)))
        result = await runTests(f.content, /自测/.test(task), signal)
      else if (/\.obj$/i.test(f.path) && /封闭|闭合/.test(task))
        result = '网格顶点、面、边闭合与绕序检查通过'
      if (result) checks.push(prefix + hash + ' ' + clean(result, 300))
    } catch (e) {
      signal.throwIfAborted()
      const error = prefix + clean((e as Error).message, 820)
      defects.push(error)
      checks.push(prefix + hash + ' 失败 ' + error)
    }
  }
  return { checks, defects }
}
