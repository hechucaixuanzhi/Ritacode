import { BrowserWindow, session } from 'electron'
import { workBuddyUsage } from './walletSources.ts'
import type { NativeRead } from './budget.ts'
import type { Service } from './service.ts'

const homepage = 'https://www.workbuddy.cn/profile/plans-usage'
const flag = 'workBuddyWallet'
type WebsiteState = boolean | 'verified-v1' | 'pending-v1' | 'clearing-v1'
const profile = 'persist:ritacode-workbuddy-usage'
const retryDisconnect = '官网登录数据尚未清除，请再次断开'
const loginHint = '请在官网登录，进入套餐与积分页后自动核验'
function usagePage(url: string) {
  return trusted(url) && new URL(url).href.split(/[?#]/, 1)[0].replace(/\/$/, '') === homepage
}
function trusted(url: string) {
  try {
    const u = new URL(url)
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      (/^(?:[a-z0-9-]+\.)*workbuddy\.cn$/.test(u.hostname) ||
        [
          'open.weixin.qq.com',
          'login.weixin.qq.com',
          'passport.qq.com',
          'graph.qq.com',
          'accounts.tencent.com',
          'cloud.tencent.com',
          'www.codebuddy.cn',
          'auth.cloud.tencent.com',
        ].includes(u.hostname))
    )
  } catch {
    return false
  }
}
// Some signed-in accounts reject a main-process request even though the same
// website profile is authorized. Query only these fixed, same-origin resources
// from a sandboxed site context. Never export a cookie or site's storage.
export async function readWorkBuddySite(
  profileSession: Electron.Session,
  signal: AbortSignal,
  active?: BrowserWindow,
): Promise<NativeRead> {
  const failed: NativeRead = { name: 'WorkBuddy', status: '官网用量页暂时无法核验', balances: [] }
  const login = { ...failed, status: '请在官网用量页登录 WorkBuddy', loginRequired: true }
  let background: BrowserWindow | undefined
  const close = () => {
    if (background && !background.isDestroyed()) background.destroy()
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  deadline.addEventListener('abort', close, { once: true })
  try {
    deadline.throwIfAborted()
    if (!active || active.isDestroyed()) {
      background = new BrowserWindow({
        show: false,
        focusable: false,
        skipTaskbar: true,
        webPreferences: {
          disableDialogs: true,
          session: profileSession,
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          devTools: false,
          webSecurity: true,
          webviewTag: false,
          backgroundThrottling: false,
        },
      })
      const contents = background.webContents
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      let redirected = false
      const restrict = (e: Electron.Event, url: string) => {
        if (!usagePage(url)) {
          redirected = true
          e.preventDefault()
        }
      }
      contents.on('will-navigate', restrict)
      contents.on('will-redirect', restrict)
      try {
        await background.loadURL(homepage)
      } catch {
        return redirected ? login : failed
      }
      if (redirected) return login
      active = background
    }
    const web = active.webContents
    if (!usagePage(web.getURL())) return login
    return await workBuddyUsage(async (url, init) => {
      deadline.throwIfAborted()
      const path = new URL(String(url))
      if (
        !usagePage(web.getURL()) ||
        !/^https:\/\/www\.workbuddy\.cn\/billing\/meter\/get-user-resource-(?:summary|free-packages|paid-packages)$/.test(
          path.href,
        ) ||
        init?.method !== 'POST' ||
        typeof init.body !== 'string'
      )
        throw Error('非用量请求')
      // Only literal app-generated package filters cross into an isolated world.
      const code = `(async()=>{
        if(location.origin!=='https://www.workbuddy.cn'||!['/profile/plans-usage','/profile/plans-usage/'].includes(location.pathname))return null
        const r=await fetch(${JSON.stringify(path.pathname)},{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:${JSON.stringify(init.body)},mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(9500)})
        if(!r.ok)return {status:r.status}
        const reader=r.body.getReader(),decoder=new TextDecoder()
        let size=0,body=''
        for(;;){
          const {done,value}=await reader.read()
          if(done)break
          size+=value.byteLength
          if(size>1048576){await reader.cancel();return null}
          body+=decoder.decode(value,{stream:true})
        }
        return {status:r.status,body:body+decoder.decode()}
      })()`
      const result = await web.executeJavaScriptInIsolatedWorld(1024, [{ code }])
      deadline.throwIfAborted()
      if (!result || !usagePage(web.getURL())) throw Error('用量页已改变')
      return new Response(result.body ?? null, { status: result.status })
    })
  } catch {
    return failed
  } finally {
    deadline.removeEventListener('abort', close)
    close()
  }
}

// Only the user's separate Ritacode website session can authorize balance reads.
// No access to a system browser profile, the CLI's credentials or renderer IPC.
export function workBuddyWeb(s: Service, query = readWorkBuddySite) {
  let win: BrowserWindow | undefined
  let controller = new AbortController()
  let clearing = false
  function partition() {
    const p = session.fromPartition(profile)
    p.setPermissionRequestHandler((_web, _permission, callback) => callback(false))
    p.setPermissionCheckHandler(() => false)
    return p
  }
  function pending(status: string) {
    s.db.set(flag, 'pending-v1')
    s.book.clearWebsite(status)
  }
  function connect(verified: boolean, signal = controller.signal) {
    const read = async () => {
      const result = await query(partition(), signal, win)
      if (!signal.aborted && !s.closed && s.book.workBuddyRead === read) {
        if (result.balances.length) {
          if (!verified) s.db.set(flag, 'verified-v1')
          verified = true
        } else if (result.loginRequired || !verified) {
          // No scheduled reads after a cancelled login or rejected session.
          pending(result.status)
        }
      }
      return result
    }
    s.book.workBuddyRead = read
    return read
  }
  // Older true flags were set when a window closed, even without login.
  // Do not silently reuse those sessions.
  const saved = s.db.get<WebsiteState>(flag, false)
  if (saved === 'verified-v1') connect(true)
  else if (saved === 'clearing-v1') s.book.clearWebsite(retryDisconnect)
  else if (saved) pending('请重新连接 WorkBuddy 官网核验额度')
  return async (parent: BrowserWindow, logout: boolean) => {
    if (clearing) throw Error('正在断开 WorkBuddy 官网')
    if (logout) {
      clearing = true
      try {
        controller.abort()
        win?.destroy()
        s.db.set(flag, 'clearing-v1')
        s.book.clearWebsite('正在断开 WorkBuddy 官网')
        const p = partition()
        const results = await Promise.allSettled([p.clearStorageData(), p.clearCache()])
        if (s.closed) return
        if (results.some((result) => result.status === 'rejected')) throw Error(retryDisconnect)
        s.db.set(flag, false)
        s.book.clearWebsite()
      } catch {
        if (!s.closed) s.book.clearWebsite(retryDisconnect)
        throw Error(retryDisconnect)
      } finally {
        clearing = false
      }
      return
    }
    if (s.db.get<WebsiteState>(flag, false) === 'clearing-v1') throw Error(retryDisconnect)
    if (win && !win.isDestroyed()) {
      win.show()
      win.focus()
      return
    }
    controller.abort()
    controller = new AbortController()
    const { signal } = controller
    pending(loginHint)
    const w = new BrowserWindow({
      parent,
      width: 1080,
      height: 790,
      autoHideMenuBar: true,
      title: 'WorkBuddy · 登录与 CLI 相同的账号，进入套餐与积分页后自动同步',
      webPreferences: {
        session: partition(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        devTools: false,
      },
    })
    win = w
    w.on('page-title-updated', (ev) => ev.preventDefault())
    w.webContents.on('will-navigate', (ev, url) => {
      if (!trusted(url)) ev.preventDefault()
    })
    w.webContents.on('will-redirect', (ev, url) => {
      if (!trusted(url)) ev.preventDefault()
    })
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (trusted(url)) void w.loadURL(url).catch(() => {})
      return { action: 'deny' }
    })
    let opened = false
    let attempt: Promise<void> | undefined
    let page = new AbortController()
    async function verify() {
      pending('正在核验 WorkBuddy 官网额度')
      const read = connect(false, AbortSignal.any([signal, page.signal]))
      try {
        await s.book.refreshWebsite(s.adapters, read)
      } catch {
        if (!signal.aborted && !s.closed && s.book.workBuddyRead === read)
          pending('暂时无法核验官网额度，请再次连接')
      }
    }
    function leavePage() {
      if (!attempt || signal.aborted || s.closed || win !== w) return
      page.abort()
      page = new AbortController()
      attempt = undefined
      pending(loginHint)
    }
    function loaded(url: string) {
      if (signal.aborted || s.closed || win !== w) return
      if (trusted(url)) opened = true
      if (!usagePage(url)) return leavePage()
      // A trusted URL permits one probe. Only a valid balance verifies a session.
      attempt ??= verify()
    }
    w.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument, url }) => {
      if (isMainFrame && (!isSameDocument || !usagePage(url))) leavePage()
    })
    w.webContents.on('did-finish-load', () => loaded(w.webContents.getURL()))
    w.webContents.on('did-navigate-in-page', (_ev, url, main) => {
      if (main) loaded(url)
    })
    w.on('closed', async () => {
      if (win === w) win = undefined
      if (signal.aborted || s.closed) return
      if (!opened) return pending('未能完成官网登录，请再次连接')
      if (attempt) await attempt
      if (!signal.aborted && !s.closed && !s.book.workBuddyRead) await verify()
    })
    try {
      await w.loadURL(homepage)
      opened = true
    } catch (e) {
      if (signal.aborted || s.closed || w.isDestroyed()) return
      // The plans page starts a new /login navigation before its first load
      // finishes. Let the new trusted page settle without closing its window.
      if ((e as NodeJS.ErrnoException)?.code === 'ERR_ABORTED') return
      w.destroy()
      throw Error('WorkBuddy 用量页未能打开')
    }
  }
}
