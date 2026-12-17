import type { Name, Quota } from './types.ts'
export const policies = ['到期与成本优先', '免费优先', '临期优先', '订阅优先', '付费优先'] as const
export type BudgetPolicy = (typeof policies)[number]
export interface Balance {
  name: Name
  source: string
  plan: string
  unit: string
  model?: string
  modelPrefix?: string
  account?: string
  left?: number
  total?: number
  expires?: number
  // Display a partial date from a quota page without inventing a cutoff time.
  expiresLabel?: string
  reset?: number
  at: number
  origin: 'native' | 'manual'
  stale?: boolean
  displayOnly?: boolean
  desktopPage?: boolean
  pool?: string
  blocked?: boolean
}
export interface CallRecord {
  id: string
  entryHash?: string
  name: Name
  model: string
  source: string
  isolated?: boolean
  tier?: string
  at: number
  end?: number
  state: string
  tokens?: number
  context?: number
  amount?: number
  currency?: string
  expires?: number
  reset?: number
  left?: number
  unit?: string
  balanceAt?: number
  plan?: string
}
export interface NativeRead {
  name: Name
  status: string
  balances: Balance[]
  loginRequired?: boolean
  regionRestricted?: boolean
  timedOut?: boolean
  unavailableModels?: string[]
  // Independent subqueries that failed while another wallet succeeded.
  unreadSources?: string[]
  // A listed free model is evidence of pricing, never a remaining request count.
  freeCatalog?: { at: number; models: string[] }
}
export type DesktopName = 'ZCode' | '豆包工作'
export type DesktopCheck = { at: number; status: string; checking?: boolean }
export interface BudgetView {
  desktop?: Partial<Record<DesktopName, DesktopCheck>>
  workBuddyLinked?: boolean
  workBuddyPending?: boolean
  balances: Balance[]
  reads: NativeRead[]
  calls: CallRecord[]
  policy: BudgetPolicy
  refreshedAt: number
  refreshing: boolean
}
export const instant = (value?: string) => {
  if (!value) return undefined
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : undefined
}
export function expiration(q: Quota) {
  return q.date ? instant(q.date + 'T' + (q.expiryTime || '23:59:59.999')) : undefined
}
export function resetTime(q: Quota) {
  if (q.resetAt) return instant(q.resetAt)
  if (!q.daily || !/^\d\d:\d\d$/.test(q.daily)) return
  const d = new Date(q.at)
  const [h, m] = q.daily.split(':').map(Number)
  d.setHours(h, m, 0, 0)
  if (d.getTime() <= q.at) d.setDate(d.getDate() + 1)
  return d.getTime()
}
export function manualBalances(history: Quota[]): Balance[] {
  const seen = new Set<string>(),
    rows: Balance[] = []
  for (const q of history) {
    const key = JSON.stringify([
      q.name,
      q.account || '',
      q.source || '未知',
      q.plan || '',
      q.model || '',
    ])
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({
      name: q.name,
      source: q.source || '未知',
      plan: q.plan || '',
      unit: q.unit || '',
      account: q.account,
      model: q.model || undefined,
      at: q.at,
      origin: 'manual',
      left: q.left ? Number(q.left) : undefined,
      total: q.total ? Number(q.total) : undefined,
      expires: expiration(q),
      reset: resetTime(q),
    })
  }
  return rows
}
export const quotaPollMs = 3 * 60_000
export const dispatchAgeMs = 60_000
export const nativeMaxAgeMs = 5 * 60_000
export function nativeStale(b: Balance, now = Date.now()) {
  return (
    b.origin === 'native' &&
    (!!b.stale ||
      !Number.isFinite(b.at) ||
      b.at > now ||
      now - b.at >= nativeMaxAgeMs ||
      (b.reset != null && b.reset <= now))
  )
}
export function usable(b: Balance, now = Date.now()) {
  return (
    !b.stale &&
    !nativeStale(b, now) &&
    !b.blocked &&
    b.left != null &&
    Number.isFinite(b.left) &&
    b.left > 0 &&
    b.at <= now &&
    now - b.at < 86400000 &&
    (b.expires == null || b.expires > now) &&
    (b.reset == null || b.reset > now)
  )
}
// A spent wallet stays unavailable until a fresh positive reading. A reset
// timestamp is a reminder to refresh, never evidence that funds were added.
export function exhausted(rows: Balance[], now = Date.now()) {
  if (!rows.length) return false
  const unavailable = (b: Balance) =>
    b.blocked || b.left === 0 || (b.expires != null && b.expires <= now)
  if (rows.every(unavailable)) return true
  const limits = rows.filter(
    (b) => b.unit === '%' && !b.displayOnly && b.origin === 'native' && !b.model && !b.modelPrefix,
  )
  // Multiple windows of one subscription (e.g. 5 hours AND a week).
  return limits.some((l) => unavailable(l) && rows.every((b) => unavailable(b) || b.source === l.source))
}
type Deadline = { source?: string; expires?: number; reset?: number }
export function compareDeadline(a: Deadline, b: Deadline) {
  const when = (v: Deadline) => Math.min(v.expires ?? Infinity, v.reset ?? Infinity)
  return when(a) - when(b) || 0
}
export function compareFunds(policy: BudgetPolicy, a: Deadline, b: Deadline) {
  const group = (v: typeof a) =>
    v.source === '活动赠送' || v.source === '免费积分'
      ? 0
      : v.source === '订阅额度'
        ? 1
        : v.source === 'API Key'
          ? 2
          : v.source === '付费余额'
            ? 3
            : v.source === '自费 API'
              ? 5
              : 4
  if (policy === '到期与成本优先') return group(a) - group(b) || compareDeadline(a, b)
  return (
    (policy === '临期优先' ? compareDeadline(a, b) : 0) ||
    orderSource(policy, a.source) - orderSource(policy, b.source) ||
    compareDeadline(a, b)
  )
}
type Remaining = {
  name: Name
  unit?: string
  source?: string
  left?: number | string
  total?: number | string
  limitRatio?: number
}
function fraction(row: Remaining) {
  if (row.limitRatio != null) return row.limitRatio
  const left = Number(row.left)
  const total = row.unit === '%' ? 100 : Number(row.total)
  return Number.isFinite(total) && total > 0 && left >= 0 && left <= total ? left / total : undefined
}
// A 5h and a weekly window must both allow the call. Keep the selected lot's
// original label and times for display, carrying the tightest ratio for ranking.
export function constrainedBalance(ordered: Balance[]): (Balance & { limitRatio?: number }) | undefined {
  const first = ordered[0]
  if (!first || first.origin !== 'native') return first
  const limits = ordered
    .filter((b) => b === first || (b.origin === 'native' && b.source === first.source && b.unit === '%'))
    .map(fraction)
    .filter((x): x is number => x != null)
  return limits.length ? { ...first, limitRatio: Math.min(...limits) } : first
}
// Compare capacity only *between* candidates, never to select a wallet within
// the same account. One vendor's point cannot be valued in another's points.
export function compareRemaining(a: Remaining, b: Remaining) {
  const x = fraction(a),
    y = fraction(b)
  if (x != null && y != null) return y - x
  if (a.name === b.name && a.unit && a.unit === b.unit && a.source === b.source)
    return Number(b.left) - Number(a.left) || 0
  return 0
}
export function relevantBalances(rows: Balance[], name: Name, model: string) {
  const list = rows.filter(
    (b) =>
      b.name === name &&
      !b.displayOnly &&
      (!b.model || b.model === model) &&
      (!b.modelPrefix || model.startsWith(b.modelPrefix)),
  )
  const account = list.find((b) => b.origin === 'manual')?.account
  const updated = list.filter(
    (b) =>
      !b.blocked ||
      !list.some(
        (n) =>
          n.origin === 'manual' &&
          n.account === account &&
          n.at > b.at &&
          usable(n) &&
          (!n.model || n.model === b.model) &&
          (n.source === b.source || b.source === '原生默认'),
      ),
  )
  return updated.filter(
    (b) =>
      b.origin === 'native' ||
      (b.account === account &&
        !updated.some(
          (n) => n.origin === 'native' && n.source === b.source && n.model === b.model && n.at >= b.at,
        )),
  )
}
// Automatic dispatch must not silently turn an outdated reading into an
// unmetered route. A provider that never supplied balances stays usable.
export function staleFunds(rows: Balance[], name: Name, model: string, source: string) {
  const now = Date.now()
  const target = relevantBalances(rows, name, model).filter(
    (b) =>
      b.source === source ||
      source === '原生默认' ||
      b.source === '未知' ||
      (source === 'API Key' && b.source === '活动赠送' && b.origin === 'native'),
  )
  const stale = target.filter((b) => nativeStale(b, now) && b.left != null && b.left > 0)
  if (!stale.length) return false
  const explicit = source !== '未知' && stale.some((b) => b.source === source)
  const live = target.filter((b) => usable(b, now) && (!explicit || b.source !== '未知'))
  if (!live.length) return true
  return stale.some(
    (b) =>
      b.unit === '%' &&
      live.every((n) => n.origin === 'native' && (b.source === n.source || b.source === '未知')),
  )
}
export function unavailableFunds(rows: Balance[], name: Name, model: string, source: string) {
  const applicable = relevantBalances(rows, name, model)
  const specific = applicable.filter((b) => (b.model === model && !!model) || b.modelPrefix)
  const target = specific.length ? specific : applicable
  const same = applicable.filter((b) => b.source === source)
  // Account-wide AND model-specific time windows are simultaneous restrictions.
  if (
    applicable.some(
      (b) =>
        (b.source === source || source === '原生默认' || b.source === '未知') &&
        (b.blocked || (b.origin === 'native' && b.unit === '%' && exhausted([b]))),
    )
  )
    return true
  if (
    specific.length &&
    specific.some((b) => b.source === source) &&
    exhausted(specific.filter((b) => b.source === source))
  )
    return true
  if (same.length) return exhausted(same)
  if (source === 'API Key') return exhausted(specific)
  if (
    name === 'OpenCode' &&
    model &&
    !model.endsWith('-free') &&
    target.every((b) => b.source === '免费积分')
  )
    return false
  if (source === '订阅额度' && target.every((b) => b.source === '免费积分' || b.source === '活动赠送'))
    return false
  return exhausted(target)
}
export function orderSource(p: BudgetPolicy, source?: string) {
  const order =
    p === '订阅优先'
      ? ['订阅额度', '免费积分', '活动赠送', '付费余额', 'API Key']
      : p === '付费优先'
        ? ['付费余额', '订阅额度', 'API Key', '免费积分', '活动赠送']
        : ['免费积分', '活动赠送', '订阅额度', '付费余额', 'API Key']
  const i = order.findIndex((x) => x === source)
  return i < 0 ? Infinity : i
}
export function matchBalance(
  rows: Balance[],
  name: Name,
  model: string,
  source: string,
  policy: BudgetPolicy,
) {
  const applicable = relevantBalances(rows, name, model)
  const current = applicable.find((b) => b.origin === 'manual')?.account
  const list = applicable.filter(
    (b) =>
      (b.origin === 'native' || b.account === current) &&
      (b.source === source || source === '原生默认' || b.source === '未知'),
  )
  const matches = list.filter((b) => b.source === source)
  // Never guess which unrelated wallet paid for a native-default call.
  const pool = (matches.length ? matches : list.length === 1 ? list : []).filter((b) => usable(b))
  return pool.sort(
    (a, b) =>
      Number(!!b.model) - Number(!!a.model) ||
      Number(b.origin === 'native') - Number(a.origin === 'native') ||
      // WorkBuddy grants are separate lots. Pick the earliest one before
      // comparing sizes, unlike concurrent time limits on a subscription.
      (name === 'WorkBuddy' ? compareFunds(policy, a, b) : 0) ||
      (a.origin === 'native' && a.unit === b.unit ? a.left! - b.left! : 0) ||
      compareFunds(policy, a, b) ||
      b.at - a.at,
  )[0]
}
