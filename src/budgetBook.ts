import { randomUUID } from 'node:crypto'
import { desktopRoutes } from './desktopRouting.ts'
import type { Store } from './store.ts'
import type { Adapter } from './adapters.ts'
import type { Thread, Job, Quota, Observed } from './types.ts'
import {
  manualBalances,
  matchBalance,
  policies,
  type Balance,
  type BudgetView,
  type BudgetPolicy,
  type CallRecord,
  type NativeRead,
  type DesktopName,
  type DesktopCheck,
  nativeStale,
  usable,
} from './budget.ts'
import { readNativeBalances } from './quotaNative.ts'
import { walletSources } from './walletSources.ts'
import { accountUsage } from './accountUsage.ts'

type Reader = (adapters: Adapter[]) => Promise<NativeRead[]>
const readAll: Reader = async (adapters) => {
  const builtins = adapters.filter((a) => !a.custom)
  const result = await Promise.allSettled([
    walletSources(builtins),
    accountUsage(builtins),
    ...adapters
      .filter((a) => a.custom || a.name === 'Codex CLI' || a.name === 'Antigravity CLI')
      .map((a) => readNativeBalances([a])),
  ])
  return result.flatMap((row) => (row.status === 'fulfilled' ? row.value : []))
}
export class BudgetBook {
  zcodeWindow = false
  private history?: Quota[]
  private rows: Balance[] = []
  private visible: Balance[] = []
  private desktop: Partial<Record<DesktopName, DesktopCheck>> = {}
  private calls: CallRecord[]
  private reads: NativeRead[]
  private refreshedAt: number
  // Only the start of a read proves it took place after an expiry or a debit.
  private attemptedAt: number
  private partialAt = new Map<Adapter['name'], number>()
  private retryAt = new Map<Adapter['name'], number>()
  private pending = new Map<Adapter['name'], Promise<void>>()
  private running?: Promise<void>
  private active = new Map<string, CallRecord>()
  private closed = false
  policy: BudgetPolicy
  modelEntryHash?: (thread: Thread) => string | undefined
  workBuddyRead?: () => Promise<NativeRead>
  private websitePending = false
  clearWebsite(status = '') {
    this.workBuddyRead = undefined
    this.websitePending = !!status
    this.reads = this.reads.filter((r) => r.name !== 'WorkBuddy')
    if (status) this.reads.push({ name: 'WorkBuddy', status, balances: [] })
    this.history = undefined
    this.db.set('nativeBalances', this.reads)
    this.changed()
  }
  constructor(
    private db: Store,
    private changed: () => void,
    private read: Reader = readAll,
  ) {
    this.db.db.exec(
      'CREATE TABLE IF NOT EXISTS agent_calls (id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS calls_at ON agent_calls(at DESC)',
    )
    this.calls = this.page(0)
    for (const c of this.calls.filter((c) => !c.end)) {
      c.end = Date.now()
      c.state = '已中断'
      this.save(c)
    }
    this.policy = db.get<BudgetPolicy>('budgetPolicy', '到期与成本优先')
    this.reads = db.get('nativeBalances', [])
    this.refreshedAt = db.get('balanceRefresh', 0)
    this.attemptedAt = db.get('balanceAttempt', 0)
  }
  page(offset: number) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('无效记录位置')
    return this.db.db
      .prepare('SELECT data FROM agent_calls ORDER BY at DESC, rowid DESC LIMIT 500 OFFSET ?')
      .all(offset)
      .map((x) => JSON.parse(String(x.data)) as CallRecord)
  }
  private save(c: CallRecord) {
    this.db.db
      .prepare(
        'INSERT INTO agent_calls(id,at,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
      )
      .run(c.id, c.at, JSON.stringify(c))
  }
  setPolicy(p: BudgetPolicy) {
    if (!policies.includes(p)) throw Error('未知额度策略')
    this.db.set('budgetPolicy', p)
    this.policy = p
    this.changed()
  }
  // Desktop monitoring has a separate clock. Only normalized snapshots and
  // fixed status messages are sent to the renderer; neither is persisted.
  recordDesktop(name: DesktopName, check: DesktopCheck, rows?: Balance[]) {
    if (this.closed) return
    this.desktop = { ...this.desktop, [name]: check }
    if (rows?.length) {
      this.rememberVisible(
        name,
        rows.map((b) => ({ ...b, desktopPage: true })),
      )
      return
    }
    if (rows) {
      this.visible = this.visible.map((b) => (b.name === name ? { ...b, stale: true } : b))
      this.history = undefined
    }
    this.changed()
  }
  // Only the verified ZCode window uses the programming limits from this
  // exact window. A separate API plan and MCP calls use different wallets.
  rememberVisible(name: 'ZCode' | '豆包工作', rows: Balance[]) {
    if (this.closed) return
    const fresh = rows.filter((b) => b.name === name && b.origin === 'native' && b.displayOnly === true)
    if (!fresh.length) return
    this.visible = [...this.visible.filter((b) => b.name !== name), ...fresh]
    this.history = undefined
    this.changed()
  }
  balances(history: Quota[]) {
    if (this.history !== history) {
      this.history = history
      const native = this.reads.flatMap((r) => r.balances)
      const pages = this.visible.filter(
        (b) =>
          !native.some(
            (n) =>
              n.name === b.name &&
              n.origin === 'native' &&
              n.plan === b.plan &&
              n.unit === b.unit &&
              !n.stale &&
              n.at >= b.at,
          ),
      )
      this.rows = [
        ...native.filter(
          (n) =>
            !pages.some(
              (b) =>
                b.name === n.name && b.plan === n.plan && b.unit === n.unit && !b.stale && n.displayOnly,
            ),
        ),
        ...pages,
        ...manualBalances(history),
      ]
    }
    if (!this.zcodeWindow) return this.rows
    const windows = this.visible.filter(
      (b) => b.name === 'ZCode' && b.desktopPage && / · (5 小时|每周)$/.test(b.plan),
    )
    if (!windows.length) return this.rows
    const valid = desktopRoutes(windows).length === 1
    return [
      ...this.rows.filter(
        (b) => b.name !== 'ZCode' || b.blocked || (b.displayOnly && !windows.includes(b)),
      ),
      ...windows.map((b) => ({ ...b, displayOnly: false, blocked: b.blocked || (!valid && !b.stale) })),
    ]
  }
  snapshot(history: Quota[]): BudgetView {
    const linked =
      !!this.workBuddyRead &&
      !!this.reads
        .find((r) => r.name === 'WorkBuddy')
        ?.balances.some((b) => !nativeStale(b) && !b.blocked && b.origin === 'native' && b.left != null)
    return {
      balances: this.balances(history),
      desktop: this.desktop,
      workBuddyLinked: linked,
      workBuddyPending: !linked && (!!this.workBuddyRead || this.websitePending),
      reads: this.reads,
      calls: this.calls,
      policy: this.policy,
      refreshedAt: this.refreshedAt,
      refreshing: !!this.running,
    }
  }
  private subset = false
  // A request started before the login callback cannot verify its new account.
  async refreshAuthorized(adapters: Adapter[], name: Adapter['name']) {
    while (this.running) await this.running.catch(() => {})
    if (!this.closed) await this.refresh(adapters, false, name)
  }
  async refreshWebsite(adapters: Adapter[], reader: NonNullable<BudgetBook['workBuddyRead']>) {
    // A refresh that began before the login window closed has no reader for
    // the new session. Wait, then read only this website if still authorized.
    while (this.running) await this.running.catch(() => {})
    if (this.closed || reader !== this.workBuddyRead) return
    await this.refresh(adapters, false, 'WorkBuddy')
  }
  // Dispatch and the background timer share a flight. A failed read counts
  // for throttling only; it never advances the timestamp of the actual funds.
  async ensureFresh(adapters: Adapter[], maxAge: number, only?: Adapter['name']) {
    if (this.closed || maxAge <= 0) return
    while (this.running || this.pending.size) await Promise.all([this.running, ...this.pending.values()])
    if (this.closed) return
    const now = Date.now()
    const since = (name: Adapter['name']) => this.partialAt.get(name) ?? this.attemptedAt
    const last = only ? since(only) : this.attemptedAt
    const due =
      !last ||
      last > now ||
      now - last >= maxAge ||
      this.reads.some((row) => {
        if (only && only !== row.name) return false
        const start = since(row.name)
        return row.balances.some(
          (b) =>
            b.origin === 'native' &&
            !b.blocked &&
            [b.reset, b.expires].some(
              (deadline) => deadline != null && deadline > start && deadline <= now,
            ),
        )
      })
    if (due) return this.refresh(adapters, false, only)
    // A single delayed retry per timed-out source, without shifting the full
    // poll clock. Never retry an authorization or regional refusal this way.
    for (const [name, at] of this.retryAt) {
      if (at > now || (only && only !== name)) continue
      this.retryAt.delete(name)
      if (adapters.some((a) => a.name === name && !a.custom))
        return this.refresh(adapters, false, name, true)
    }
  }
  async afterCall(adapters: Adapter[], name: Adapter['name']) {
    const read = this.reads.find((r) => r.name === name)
    if (this.closed || (!read?.balances.length && !read?.freeCatalog)) return
    const queued = this.pending.get(name)
    if (queued) return queued
    // A call finishing during a read needs one newer sample. Other calls
    // finishing before that sample starts can share it.
    const next = Promise.resolve().then(async () => {
      try {
        while (this.running) await this.running
      } finally {
        this.pending.delete(name)
      }
      if (!this.closed) await this.refresh(adapters, false, name)
    })
    this.pending.set(name, next)
    return next
  }
  block(name: Adapter['name'], model: string, source: string) {
    if (this.closed) return
    const entry = this.reads.find((r) => r.name === name) ?? { name, status: '', balances: [] }
    const rejected: Balance = {
      name,
      model,
      source,
      plan: '原生端报告额度不足',
      unit: '',
      at: Date.now(),
      origin: 'native',
      blocked: true,
    }
    const balances = [
      ...entry.balances.filter((b) => !(b.blocked && b.model === model && b.source === source)),
      rejected,
    ]
    this.reads = [
      ...this.reads.filter((r) => r.name !== name),
      { ...entry, name, status: '此模型额度不足，等待新读数', balances },
    ]
    this.history = undefined
    this.db.set('nativeBalances', this.reads)
    this.changed()
  }
  refresh(adapters: Adapter[], demo: boolean, only?: Adapter['name'], retry = false): Promise<void> {
    if (this.running)
      return this.subset && !only ? this.running.then(() => this.refresh(adapters, demo)) : this.running
    if (this.closed) return Promise.resolve()
    this.subset = !!only
    const refresh = async () => {
      const started = Date.now()
      const targets = only ? adapters.filter((a) => a.name === only) : adapters
      const website =
        !demo && targets.some((a) => a.name === 'WorkBuddy' && !a.custom)
          ? this.workBuddyRead
          : undefined
      const [data, online] = await Promise.all([
        demo ? Promise.resolve([] as NativeRead[]) : this.read(targets).catch(() => [] as NativeRead[]),
        website?.().catch(() => ({
          name: 'WorkBuddy' as const,
          status: '官网授权失效或用量暂不可用',
          balances: [],
        })),
      ])
      if (online && website === this.workBuddyRead && !this.closed) data.unshift(online)
      if (this.closed) return
      this.reads = adapters.map((a) => {
        const row = data.find((v) => v.name === a.name)
        const last = this.reads.find((v) => v.name === a.name)
        if (only && a.name !== only) return last ?? { name: a.name, status: '未刷新', balances: [] }
        this.retryAt.delete(a.name)
        if (
          a.name === 'WorkBuddy' &&
          !demo &&
          !a.custom &&
          (website !== this.workBuddyRead || (!website && this.websitePending))
        )
          return last ?? { name: a.name, status: '未连接官网', balances: [] }
        if (
          !demo &&
          !a.custom &&
          !retry &&
          row?.timedOut &&
          !row.loginRequired &&
          !row.regionRestricted &&
          !last?.regionRestricted
        )
          this.retryAt.set(a.name, Date.now() + 30_000)
        if (row?.balances.length) {
          const remaining =
            last?.balances.filter(
              (b) =>
                b.blocked &&
                !row.balances.some(
                  (n) =>
                    started >= b.at &&
                    !n.displayOnly &&
                    usable(n) &&
                    (!n.model || n.model === b.model) &&
                    (!n.modelPrefix || b.model?.startsWith(n.modelPrefix)) &&
                    (n.source === b.source || b.source === '原生默认' || n.source === '未知'),
                ),
            ) ?? []
          const history =
            last?.balances
              .filter((b) => !b.blocked && b.left != null && row.unreadSources?.includes(b.source))
              .map((b) => ({ ...b, stale: true })) ?? []
          return { ...row, balances: [...row.balances, ...history, ...remaining] }
        }
        const restricted = !demo && !a.custom && !!(row?.regionRestricted || last?.regionRestricted)
        const reason = demo
          ? '模拟环境不读取真实账户'
          : row?.status ||
            (a.launcherOnly
              ? '可从原应用已打开的额度页读取'
              : a.cmd
                ? '原生端未提供可核实的余额'
                : '未找到命令行入口')
        if (!demo && !a.custom && last?.balances.length)
          return {
            name: a.name,
            freeCatalog: row?.freeCatalog,
            ...(restricted && { regionRestricted: true }),
            unavailableModels: last.unavailableModels,
            status: reason + ' · 下方为上次读数',
            balances: last.balances.map((b) => ({ ...b, stale: true })),
          }
        return {
          name: a.name,
          status: reason,
          balances: [],
          ...(row?.freeCatalog && { freeCatalog: row.freeCatalog }),
          ...(restricted && { regionRestricted: true }),
        }
      })
      if (only) this.partialAt.set(only, started)
      else {
        this.partialAt.clear()
        this.attemptedAt = started
        this.refreshedAt = Date.now()
        this.db.set('balanceAttempt', started)
      }
      this.history = undefined
      this.db.set('nativeBalances', this.reads)
      this.db.set('balanceRefresh', this.refreshedAt)
    }
    this.running = Promise.resolve()
      .then(refresh)
      .finally(() => {
        this.running = undefined
        if (!this.closed) this.changed()
      })
    this.changed()
    return this.running
  }
  desktopCall(c: CallRecord) {
    if (this.closed) return
    this.save(c)
    this.calls = [c, ...this.calls.filter((x) => x.id !== c.id).slice(0, 499)]
    this.changed()
  }
  start(t: Thread, j: Job, history: Quota[]) {
    const bal = matchBalance(this.balances(history), t.name, t.model, j.source, this.policy)
    const c: CallRecord = {
      id: randomUUID(),
      entryHash: this.modelEntryHash?.(t),
      at: Date.now(),
      name: t.name,
      model: t.model,
      source: j.source,
      isolated: t.isolated !== false,
      state: '进行中',
      tier: j.tier,
      left: bal?.left,
      unit: bal?.unit,
      expires: bal?.expires,
      reset: bal?.reset,
      balanceAt: bal?.at,
      plan: bal?.plan,
    }
    this.save(c)
    this.active.set(t.id, c)
    this.calls = [c, ...this.calls.slice(0, 499)]
    this.changed()
    return c
  }
  observe(t: Thread, rec: Observed) {
    const c = this.active.get(t.id)
    if (!c || c.name !== t.name) return
    if (rec.used != null) c.context = rec.used
    if (rec.amount != null) {
      c.amount = rec.amount
      c.currency = rec.currency
    }
    this.save(c)
  }
  finish(t: Thread, c: CallRecord, state: string, tokens?: number) {
    if (this.closed || c.end) return
    c.state = state
    c.end = Date.now()
    if (tokens != null && Number.isSafeInteger(tokens) && tokens >= 0) c.tokens = tokens
    if (this.active.get(t.id) === c) this.active.delete(t.id)
    this.save(c)
    this.changed()
  }
  stop(id: string) {
    const c = this.active.get(id)
    if (!c) return
    c.state = '已中断'
    c.end = Date.now()
    this.save(c)
    this.active.delete(id)
  }
  close() {
    for (const id of this.active.keys()) this.stop(id)
    this.closed = true
  }
}
