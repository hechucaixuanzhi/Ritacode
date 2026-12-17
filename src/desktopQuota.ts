import {
  nativeMaxAgeMs,
  quotaPollMs,
  type Balance,
  type DesktopCheck,
  type DesktopName,
} from './budget.ts'
import { zcodeWindow, type Adapter } from './adapters.ts'

export type PageMode = 'watch' | 'refresh' | 'read'
export type PageSample = {
  result:
    | 'access'
    | 'static'
    | 'notopen'
    | 'busy'
    | 'offline'
    | 'unknown'
    | 'timeout'
    | 'unsupported'
    | 'partial'
    | 'open'
    | 'account'
    | 'menu'
    | 'option'
  rows: Balance[]
}
type Publish = (name: DesktopName, check: DesktopCheck, rows?: Balance[]) => void
type Inspect = (a: Adapter, mode: PageMode, signal: AbortSignal) => Promise<PageSample>
type Flight = { promise: Promise<number>; cancel: AbortController; automatic: boolean }
const timeHints = {
  notopen: '后台暂无额度页，等待下次检查',
  busy: '正在使用原应用，稍后再查',
  offline: '等待原应用运行',
  unknown: '未能核实桌面额度',
  timeout: '读取超时，稍后再查',
  unsupported: '当前窗口无法安全打开额度面板',
  partial: '额度信息不完整，稍后再查',
  account: '暂未找到已登录的账户入口',
  open: '账户菜单未就绪',
  menu: '账户菜单中暂未显示可用额度',
  option: '无法展开可用额度详情',
}
const failed: PageSample = { result: 'unknown', rows: [] }
function sameReading(old: Balance[], rows: Balance[]) {
  return (
    old.length === rows.length &&
    rows.every((b) => {
      const x = old.find((item) => item.plan === b.plan)
      return (
        !!x &&
        b.source === x.source &&
        b.left === x.left &&
        b.total === x.total &&
        b.unit === x.unit &&
        b.reset === x.reset &&
        b.expires === x.expires &&
        b.expiresLabel === x.expiresLabel
      )
    })
  )
}
// Both a ZCode session and a quota probe can need the same signed-in window.
export class DesktopQuotaMonitor {
  private reserved?: DesktopName
  async reserveSession(signal: AbortSignal) {
    signal.throwIfAborted()
    const ongoing = this.running.get('ZCode')
    if (ongoing) {
      // Stopping a queued message must not wait on (or cancel) a shared probe.
      await new Promise<void>((resolve, reject) => {
        const stop = () => reject(signal.reason)
        signal.addEventListener('abort', stop, { once: true })
        void ongoing.promise
          .then(() => resolve(), reject)
          .finally(() => signal.removeEventListener('abort', stop))
      })
    }
    signal.throwIfAborted()
    return this.reserve('ZCode')
  }
  reserve(name: DesktopName, refreshOnRelease = true) {
    if (this.closed || this.reserved || this.running.has(name)) throw Error('额度窗口正忙，请稍后再试')
    this.reserved = name
    return () => {
      this.reserved = undefined
      if (refreshOnRelease) this.due.delete(name)
    }
  }
  private due = new Map<DesktopName, number>()
  private running = new Map<DesktopName, Flight>()
  private samples = new Map<DesktopName, Balance[]>()
  private checks = new Map<DesktopName, DesktopCheck>()
  private closed = false
  private readonly inspect: Inspect
  private readonly publish: Publish
  constructor(inspect: Inspect, publish: Publish) {
    this.inspect = inspect
    this.publish = publish
  }
  private report(name: DesktopName, check: DesktopCheck, rows?: Balance[]) {
    this.checks.set(name, check)
    this.publish(name, check, rows)
  }
  async tick(adapters: Adapter[], resume = false) {
    if (this.closed) return
    const now = Date.now()
    await Promise.all(
      adapters
        .filter((a) => a.name === 'ZCode' || a.name === '豆包工作')
        .map((a) => {
          const name = a.name as DesktopName
          const next = this.due.get(name) ?? 0
          if (!resume && now < next && next <= now + quotaPollMs) return
          return this.check(a, 'watch')
        }),
    )
  }
  check(a: Adapter, mode: PageMode): Promise<number> {
    const { name } = a
    if (
      this.closed ||
      this.reserved === name ||
      (name !== 'ZCode' && name !== '豆包工作') ||
      !a.installed ||
      a.custom ||
      a.version === 'Demo' ||
      ((!a.launcherOnly || a.cmd || a.entry) && !zcodeWindow(a))
    )
      return Promise.resolve(0)
    const current = this.running.get(name)
    if (current) return current.promise
    const cancel = new AbortController()
    const began = Date.now()
    const run = async () => {
      if (cancel.signal.aborted || this.closed) return 0
      this.publish(name, { ...(this.checks.get(name) ?? { at: 0, status: '' }), checking: true })
      let s: PageSample
      try {
        s = await this.inspect(a, mode, cancel.signal)
      } catch {
        s = failed
      }
      if (cancel.signal.aborted || this.closed) return 0
      const at = Date.now()
      const old = this.samples.get(name)
      const next = (delay = quotaPollMs) => this.due.set(name, began + delay)
      if (
        (s.result === 'access' || s.result === 'static') &&
        s.rows.length &&
        new Set(s.rows.map((b) => b.plan)).size === s.rows.length &&
        s.rows.every(
          (b) =>
            b.name === name &&
            b.origin === 'native' &&
            b.displayOnly === true &&
            !b.stale &&
            (b.total == null || (Number.isFinite(b.total) && b.left! <= b.total)) &&
            Number.isFinite(b.left) &&
            b.left! >= 0 &&
            Number.isFinite(b.at) &&
            b.at >= began &&
            b.at <= at,
        )
      ) {
        if (old && s.result === 'static' && sameReading(old, s.rows)) {
          next()
          const expired = old.some((b) => at - b.at >= nativeMaxAgeMs || b.at > at)
          this.report(name, {
            at,
            status: expired ? '页面没有新数据，等原应用更新' : '页面未变化，沿用原读数时间',
          })
          return s.rows.length
        }
        this.samples.set(name, s.rows)
        next()
        this.report(
          name,
          { at, status: s.result === 'access' ? '已重新打开额度并读取' : '已读取当前页面快照' },
          s.rows,
        )
        return s.rows.length
      }
      const reason = s.result === 'access' || s.result === 'static' ? 'unknown' : s.result
      next(reason === 'busy' ? 30_000 : reason === 'offline' ? 60_000 : quotaPollMs)
      this.report(name, { at, status: timeHints[reason] }, reason === 'busy' || reason === 'notopen' ? undefined : [])
      return 0
    }
    const promise = Promise.resolve()
      .then(run)
      .finally(() => {
        if (this.running.get(name)?.cancel === cancel) this.running.delete(name)
      })
    this.running.set(name, { promise, cancel, automatic: mode === 'watch' })
    return promise
  }
  pause() {
    this.due.clear()
    for (const [name, f] of this.running)
      if (f.automatic) {
        f.cancel.abort()
        this.report(name, this.checks.get(name) ?? { at: 0, status: '后台检查已暂停' })
      }
  }
  close() {
    this.closed = true
    for (const f of this.running.values()) f.cancel.abort()
  }
}
