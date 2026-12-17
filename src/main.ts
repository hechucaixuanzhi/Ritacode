import { refreshInstalls } from './windowsInstalls.ts'
import { dictation } from './dictation.ts'
import { execFile } from 'node:child_process'
import {
  app,
  BrowserWindow,
  clipboard,
  Menu,
  Tray,
  Notification,
  dialog,
  shell,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
} from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, mkdirSync, appendFileSync, existsSync, mkdtempSync } from 'node:fs'
import { names } from './adapters.ts'
import { rewardQueue, rewardProbe, type RewardState } from './rewards.ts'
import { Service } from './service.ts'
import { bindZcodeQuota } from './zcodeSession.ts'
import { quotaPollMs, dispatchAgeMs, nativeStale } from './budget.ts'
import { workBuddyWeb } from './workBuddyWeb.ts'
import { loginBailian, qwenCatalog } from './qwenQuota.ts'
import { inspectDesktop } from './visibleQuotaReader.ts'
import { DesktopQuotaMonitor } from './desktopQuota.ts'
import { waitForWorkspaces } from './workspaceScope.ts'
import { clean } from './acp.ts'
import { reminders, type Action } from './types.ts'
const root = app.getAppPath(),
  demo = process.argv.includes('--demo')
const diagnostic = process.argv.includes('--check')
const testing = !app.isPackaged && !!process.env.RITACODE_TEST_DIR
const dir = diagnostic
  ? mkdtempSync(join(app.getPath('temp'), 'ritacode-check-'))
  : testing
    ? resolve(process.env.RITACODE_TEST_DIR!)
    : join(app.getPath('appData'), 'Ritacode', demo ? 'Demo' : 'Local')
mkdirSync(dir, { recursive: true })
app.setName('Ritacode')
app.setPath('userData', dir)
app.setAppUserModelId('local.ritacode.desktop')
const simpleStart = process.argv.includes('--simple') || (!demo && !process.argv.includes('--full'))
const uiURL = pathToFileURL(join(root, 'dist/index.html')).href + (simpleStart ? '?simple=1' : '')
let website: ReturnType<typeof workBuddyWeb> | undefined
let bailian: AbortController | undefined
let catalogRequest: ReturnType<typeof qwenCatalog> | undefined
let desktop: DesktopQuotaMonitor | undefined
const voice = dictation(root)
let suspended = false
let win: BrowserWindow,
  tray: Tray | undefined,
  service: Service,
  quitting = false,
  tick: NodeJS.Timeout | undefined,
  lastCheck = 0
function log(tag: string, e: any) {
  appendFileSync(
    join(dir, 'events.log'),
    new Date().toISOString() + ' ' + tag + ' ' + clean(e?.message || e, 350) + '\n',
  )
}
function display() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
function inform(body: string) {
  if (testing || demo || !service?.prefs.notifications || !Notification.isSupported()) return
  const n = new Notification({ title: 'Ritacode', body, silent: true })
  n.on('click', display)
  n.show()
}
function push() {
  if (tick || quitting) return
  tick = setTimeout(() => {
    tick = undefined
    if (win && !win.isDestroyed() && !quitting)
      win.webContents.send('ritacode:state', service.snapshot())
  }, 70)
}
function pollBalances(maxAge = quotaPollMs) {
  if (quitting || demo || testing || !service.prefs.refresh) return
  if (!suspended && service.prefs.desktopQuota !== false)
    void desktop
      ?.tick(
        service.adapters.filter((a) => a.name !== '豆包工作'),
        maxAge === dispatchAgeMs,
      )
      .catch(() => log('desktop', '暂时无法检查桌面额度'))
  void service.book
    .ensureFresh(service.adapters, Math.min(maxAge, service.prefs.refresh * 60_000))
    .catch(() => log('budget', '额度查询暂不可用'))
}
function refresh() {
  if (quitting) return
  const s = service.snapshot()
  if (s.prefs.refresh && Date.now() - lastCheck >= s.prefs.refresh * 60000) {
    lastCheck = Date.now()
    void service.action({ op: 'refresh' }).catch((e) => log('refresh', e))
  }
  if (!s.prefs.notifications || demo || testing) return
  for (const a of s.agents) {
    const notes = reminders(a, s.prefs.idle)
    const balances = s.budget.balances.filter(
      (b) =>
        b.name === a.name &&
        !nativeStale(b) &&
        !b.desktopPage &&
        b.expires != null &&
        b.expires > Date.now() &&
        b.expires - Date.now() <= 3 * 86400000 &&
        b.left !== 0,
    )
    for (const b of balances)
      notes.push(
        (b.plan || b.source) + ' 将于 ' + new Date(b.expires!).toLocaleString('zh-CN') + ' 到期',
      )
    if (!notes.length) continue
    const k = 'reminder:' + a.name,
      tag = new Date().toDateString() + notes.join()
    if (service.db.get(k, '') !== tag) {
      inform(a.name + ' · ' + notes.join(' · '))
      service.db.set(k, tag)
    }
  }
}
async function confirm(title: string, detail: string) {
  return (
    (
      await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Ritacode',
        message: title,
        detail,
        buttons: ['返回', '确认'],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
      })
    ).response === 1
  )
}
let rewards: ReturnType<typeof rewardQueue> | undefined
function dailyRewards() {
  return (rewards ??= rewardQueue(
    async (name, verifyOnly, signal) => {
      if (!desktop || quitting || suspended || testing || demo) return 'unknown'
      if (service.threads.some((t) => t.name === name && (t.busy || t.asks.length))) return 'busy'
      const a = service.adapter(name)
      let release
      try {
        release = name === 'ZCode' || name === '豆包工作' ? desktop.reserve(name, false) : undefined
      } catch {
        return 'busy'
      }
      try {
        const outcome = await rewardProbe(root, a, verifyOnly, signal)
        if (
          !quitting &&
          !signal.aborted &&
          outcome.startsWith('claimed') &&
          (name === 'WorkBuddy' || name === 'MiniMax Code')
        )
          void service.book.refreshAuthorized(service.adapters, name).catch(() => {})
        return outcome
      } finally {
        release?.()
      }
    },
    (state) => {
      if (!quitting) service.db.set('rewardScheduleV1', state)
    },
    service.db.get<RewardState | undefined>('rewardScheduleV1', undefined),
  ))
}
function checkRewards() {
  if (!quitting && !suspended && !demo && !testing && desktop)
    void dailyRewards()
      .tick()
      .catch((e) => log('rewards', e))
}
async function route(p: Action) {
  if (!p || typeof p.op !== 'string') throw Error('无效请求')
  if ((p.op === 'refresh' || p.op === 'cliScan') && !demo && !testing) await refreshInstalls()
  if (p.op === 'voice') {
    if (demo || testing || process.platform !== 'win32') throw Error('请在 Windows 正式版使用语音输入')
    if (p.mode === 'start' && (quitting || suspended || !win.isFocused() || !win.isVisible()))
      throw Error('请在当前窗口启动语音输入')
    return voice.run(p.mode, p.id)
  }
  if (p.op === 'dailyRewards') {
    if (demo || testing || quitting || suspended || !desktop) throw Error('请在正式版使用签到')
    const queue = dailyRewards()
    const mode = p.mode ?? 'start'
    if (mode !== 'read') {
      if (!['start', 'pause', 'enable', 'disable'].includes(mode)) throw Error('不支持此签到操作')
      queue.change(mode)
      if (mode === 'start' || mode === 'enable') checkRewards()
    }
    return queue.view()
  }
  if (p.op === 'desktopDispatch' || p.op === 'desktopCollect' || p.op === 'desktopStop')
    throw Error('请从会话内选择应用')
  if (p.op === 'workBuddyWallet') {
    if (!website || typeof p.logout !== 'boolean') throw Error('当前环境不可用')
    return website(win, p.logout)
  }
  if (p.op === 'readQuotaPage') {
    if (quitting || !desktop || suspended || p.name !== 'ZCode') throw Error('当前无法读取额度页')
    return desktop.check(service.adapter(p.name), 'read')
  }
  if (p.op === 'prefs') {
    const old = service.prefs.refresh && service.prefs.desktopQuota !== false
    const value = await service.action(p)
    if (!service.prefs.refresh || service.prefs.desktopQuota === false) desktop?.pause()
    else if (!old) pollBalances(dispatchAgeMs)
    return value
  }
  if (
    !quitting &&
    desktop &&
    !suspended &&
    ((p.op === 'budgetRefresh' && service.prefs.desktopQuota !== false) ||
      (p.op === 'refreshOneBalance' && p.name === 'ZCode'))
  ) {
    const targets =
      p.op === 'budgetRefresh'
        ? service.adapters.filter((a) => a.name === 'ZCode')
        : [service.adapter(p.name)]
    await Promise.all([service.action(p), ...targets.map((a) => desktop!.check(a, 'refresh'))])
    return
  }
  if (p.op === 'bailianCatalog') {
    if (quitting || demo || testing || bailian) throw Error('当前无法查询百炼账号')
    catalogRequest ??= qwenCatalog(service.adapter('Qwen Code')).finally(() => {
      catalogRequest = undefined
    })
    return catalogRequest
  }
  if (p.op === 'bailianLogin') {
    if (quitting || demo || testing || bailian) throw Error('当前无法发起百炼授权')
    const controller = new AbortController()
    bailian = controller
    try {
      await loginBailian(service.adapter('Qwen Code'), controller.signal)
      if (!quitting) await service.book.refreshAuthorized(service.adapters, 'Qwen Code')
      return true
    } finally {
      bailian = undefined
    }
  }
  if (p.op === 'copy') {
    if (typeof p.text !== 'string' || p.text.length > 600000) throw Error('复制内容无效')
    clipboard.writeText(p.text)
    return true
  }
  if (p.op === 'pickCLI' || p.op === 'pickDir' || p.op === 'pickFile') {
    const selected = await dialog.showOpenDialog(win, {
      properties: p.op === 'pickDir' ? ['openDirectory'] : ['openFile'],
      filters: p.op === 'pickCLI' ? [{ name: 'CLI', extensions: ['exe', 'js', 'mjs', 'cjs'] }] : [],
    })
    return selected.filePaths[0] || ''
  }
  if (p.op === 'launch') {
    const a = service.adapter(p.name)
    if (demo || !a.installed) throw Error('原应用不可用')
    const target =
      a.name === 'Pi Agent Desktop' ? join(app.getPath('desktop'), 'Pi Agent Desktop.lnk') : a.desktop
    const error = await shell.openPath(target)
    if (error) throw Error('无法打开原应用，请检查安装路径')
    return true
  }
  if (p.op === 'openData') {
    await shell.openPath(dir)
    return
  }
  if (
    p.op === 'path' &&
    p.value &&
    !(await confirm('仅运行可信的本地 CLI', p.value + '\n该程序将以当前 Windows 用户身份执行。'))
  )
    throw Error('未更改入口')
  if (
    p.op === 'login' &&
    !(await confirm(
      '使用 WorkBuddy 官方微信登录？',
      '由原生 CLI 处理授权。请在官方页面完成，不要把验证码或凭据输入聊天。',
    ))
  )
    throw Error('登录已取消')
  return service.action(p)
}
async function loadIcons(svc: Service) {
  const paths = svc.adapters.map((a) => {
    const ico = join(a.desktop, '../icon.ico')
    return { path: a.desktop, icon: a.name === '豆包工作' && existsSync(ico) ? ico : a.desktop }
  })
  await new Promise<void>((done) =>
    execFile(
      join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        readFileSync(join(root, 'dist/app-icons.ps1'), 'utf8'),
      ],
      {
        windowsHide: true,
        timeout: 20000,
        maxBuffer: 2_000_000,
        env: { ...process.env, RITA_EXES: JSON.stringify(paths) },
      },
      (error, out) => {
        try {
          if (error) return
          const rows = JSON.parse(out)
          svc.adapters.forEach((a, i) => {
            if (rows[i]?.data)
              svc.metadata[a.name] = {
                desktopVersion: rows[i].version,
                icon: 'data:image/png;base64,' + rows[i].data,
              }
          })
        } catch {
        } finally {
          done()
        }
      },
    ),
  )
  await Promise.all(
    svc.adapters
      .filter((a) => a.installed)
      .map(async (a) => {
        const meta = (svc.metadata[a.name] ??= {})
        if (meta.icon) return
        const ico = join(a.desktop, '../icon.ico')
        const file = a.name === '豆包工作' && existsSync(ico) ? ico : a.desktop
        for (const size of ['large', 'normal'] as const) {
          try {
            const icon = await app.getFileIcon(file, { size })
            if (!icon.isEmpty()) {
              meta.icon = icon.resize({ width: 64, height: 64, quality: 'best' }).toDataURL()
              return
            }
          } catch {}
        }
      }),
  )
}
async function open() {
  if (!demo && !testing) await refreshInstalls()
  service = new Service(root, dir, demo, push, inform, (detail) =>
    confirm(
      '本次使用 API 额度？',
      detail + '\n由原应用的供应商计费，可能产生额外费用。仅允许这一次，取消将不发送。',
    ),
  )
  if (!demo && !testing) {
    website = workBuddyWeb(service)
    if (process.platform === 'win32') {
      // Serialize passive desktop snapshots independently of native API calls.
      let idle = Promise.resolve()
      desktop = new DesktopQuotaMonitor(
        (a, mode, signal) => {
          const task = idle.then(() => {
            signal.throwIfAborted()
            return inspectDesktop(root, a, mode, signal)
          })
          idle = task.then(
            () => {},
            () => {},
          )
          return task
        },
        (name, check, rows) => service.book.recordDesktop(name, check, rows),
      )
      bindZcodeQuota(desktop)
      service.refreshZcode = async () => {
        if (desktop && !suspended && !quitting && service.prefs.desktopQuota !== false)
          await desktop.check(service.adapter('ZCode'), 'refresh')
      }
    }
  }
  service.cli.host.pick = async () => {
    const selected = await dialog.showOpenDialog(win, {
      title: '选择可信的 AI Agent CLI',
      properties: ['openFile'],
      filters: [{ name: 'AI Agent CLI', extensions: ['exe', 'js', 'mjs', 'cjs', 'cmd', 'bat', 'ps1'] }],
    })
    return selected.filePaths[0] || ''
  }
  service.cli.host.confirm = (path) =>
    confirm(
      '运行这个本机 Agent CLI？',
      path + '\n仅在信任该程序时继续。确认后本次启动期间可检查版本、读取帮助和打开终端。',
    )
  if (!testing && !demo) service.rooms.recoverReviews()
  void loadIcons(service).then(push)
  if (service.prefs.autoConnect && (!testing || demo))
    void service.warm().catch((e) => log('autoconnect', e))
  const saved = service.db.get<Electron.Rectangle | null>('bounds', null)
  const onScreen =
    saved &&
    screen
      .getAllDisplays()
      .some(
        ({ workArea: r }) =>
          saved.x + 100 >= r.x &&
          saved.y >= r.y &&
          saved.x + 100 < r.x + r.width &&
          saved.y + 50 < r.y + r.height,
      )
  const icon = nativeImage.createFromPath(join(root, 'dist/icon.png'))
  win = new BrowserWindow({
    ...(onScreen ? saved : { width: 1280, height: 820 }),
    minWidth: 1000,
    minHeight: 670,
    title: 'Ritacode',
    show: false,
    icon,
    backgroundColor: '#f8f9fc',
    autoHideMenuBar: true,
    webPreferences: {
      backgroundThrottling: !testing,
      preload: join(root, 'dist/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  })
  Menu.setApplicationMenu(null)
  win.webContents.on('context-menu', (_event, params) => {
    const { isEditable, editFlags: f } = params
    if (!isEditable && !params.selectionText) return
    const options: Electron.MenuItemConstructorOptions[] = []
    if (isEditable)
      options.push(
        { role: 'undo', label: '撤销', enabled: f.canUndo },
        { role: 'redo', label: '重做', enabled: f.canRedo },
        { type: 'separator' },
        { role: 'cut', label: '剪切', enabled: f.canCut },
      )
    options.push({ role: 'copy', label: '复制', enabled: f.canCopy })
    if (isEditable)
      options.push(
        { role: 'paste', label: '粘贴', enabled: f.canPaste },
        { type: 'separator' },
        { role: 'selectAll', label: '全选' },
      )
    Menu.buildFromTemplate(options).popup({ window: win })
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (ev) => ev.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  win.on('hide', voice.cancel)
  win.on('minimize', voice.cancel)
  win.on('closed', voice.cancel)
  win.webContents.on('did-start-loading', voice.cancel)
  win.webContents.on('render-process-gone', (_ev, d) => {
    voice.cancel()
    log('renderer', d.reason)
    if (!quitting) win.reload()
  })
  ipcMain.handle('ritacode:action', async (ev, p: Action) => {
    if (
      ev.sender !== win.webContents ||
      ev.senderFrame !== win.webContents.mainFrame ||
      ev.senderFrame?.url !== uiURL
    )
      return { error: '拒绝访问' }
    try {
      return { value: await route(p) }
    } catch (e: any) {
      return { error: clean(e.message, 500) }
    }
  })
  win.once('ready-to-show', () => {
    if (!testing) win.show()
  })
  win.on('close', (ev) => {
    if (quitting) return
    if (service.prefs.tray && tray) {
      ev.preventDefault()
      win.hide()
    } else {
      ev.preventDefault()
      app.quit()
    }
  })
  if (!testing) {
    tray = new Tray(icon)
    tray.setToolTip('Ritacode')
    tray.on('click', display)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开 Ritacode', click: display },
        { label: '退出并停止任务', click: () => app.quit() },
      ]),
    )
  }
  void win.loadURL(uiURL)
  setInterval(refresh, 60000).unref()
  setTimeout(refresh, 3000).unref()
  if (!demo && !testing) {
    // The short tick only checks the clock, including individual expiry and
    // reset boundaries. Network requests are throttled inside BudgetBook.
    setInterval(checkRewards, 15000).unref()
    setTimeout(checkRewards, 6000).unref()
    setInterval(pollBalances, 10_000).unref()
    setTimeout(() => pollBalances(dispatchAgeMs), 3_000).unref()
    powerMonitor.on('resume', () => pollBalances(dispatchAgeMs))
    powerMonitor.on('suspend', voice.cancel)
    powerMonitor.on('lock-screen', () => {
      voice.cancel()
      suspended = true
      rewards?.interrupt()
      desktop?.pause()
    })
    powerMonitor.on('unlock-screen', () => {
      suspended = false
      checkRewards()
      pollBalances(dispatchAgeMs)
    })
  }
}
if (diagnostic) {
  app
    .whenReady()
    .then(async () => {
      await refreshInstalls()
      const svc = new Service(root, dir, false)
      await loadIcons(svc)
      const view = svc.snapshot()
      for (const file of [
        'index.html',
        'app.css',
        'app.js',
        'preload.cjs',
        ...(process.platform === 'win32'
          ? ['processHost.exe', 'quotaWindow.exe', 'desktopTask.exe', 'dictation.exe']
          : []),
        'icon.svg',
        'icon.png',
        'fake.mjs',
        'app-icons.ps1',
      ]) {
        if (!existsSync(join(root, 'dist', file))) throw Error('Missing ' + file)
      }
      const icon = nativeImage.createFromPath(join(root, 'dist/icon.png'))
      if (icon.isEmpty()) throw Error('Invalid icon')
      if (view.agents.length !== names.length) throw Error('Missing adapters')
      const catalog = await svc.cli.action({ op: 'cliList' })
      if (typeof catalog !== 'object' || !('entries' in catalog)) throw Error('CLI catalog unavailable')
      const info = {
        cliCount: catalog.entries.length,
        linkedClis: catalog.entries.filter((e) => e.agent).length,
        name: app.getName(),
        version: app.getVersion(),
        packaged: app.isPackaged,
        simple: uiURL.endsWith('?simple=1'),
        node: process.versions.node,
        electron: process.versions.electron,
        icons: new Set(view.agents.map((a) => a.icon).filter(Boolean)).size,
        agents: view.agents.map((a) => ({
          name: a.name,
          icon: !!a.icon,
          ready: a.ready,
          desktop: a.installed,
          cli: a.version,
        })),
      }
      svc.close()
      console.log(JSON.stringify(info))
      app.exit(0)
    })
    .catch((e) => {
      console.error(clean(e.message))
      app.exit(1)
    })
} else if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', display)
  let cleaning = false
  app.on('before-quit', (event) => {
    if (cleaning) return event.preventDefault()
    if (quitting) return
    quitting = true
    voice.cancel()
    rewards?.interrupt()
    desktop?.close()
    bailian?.abort()
    if (win && !win.isDestroyed()) service.db.set('bounds', win.getNormalBounds())
    service?.close()
    tray?.destroy()
    const pending = waitForWorkspaces()
    if (pending) {
      event.preventDefault()
      cleaning = true
      void pending.finally(() => {
        cleaning = false
        app.quit()
      })
    }
  })
  app
    .whenReady()
    .then(open)
    .catch((e) => {
      log('startup', e)
      app.exit(1)
    })
}
