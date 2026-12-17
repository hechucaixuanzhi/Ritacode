import { compareDeadline, compareRemaining, usable, type Balance, type DesktopName } from './budget.ts'

export type DesktopRoute = {
  name: DesktopName
  source: Balance['source']
  left: number
  unit: string
  expires?: number
  // Local calendar day (YYYYMMDD) for ordering only. Never a timestamp.
  priorityDay?: number
  label: string
}

function calendarDay(at: number) {
  const d = new Date(at)
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()
}

function labelDay(b: Balance) {
  const match = /^(?:(20\d\d)年)?(\d{1,2})月(\d{1,2})日$/.exec(b.expiresLabel ?? '')
  if (!match || (!match[1] && b.name !== 'ZCode')) return
  // Bind a trial card to the year it was actually read. Never roll an old
  // month/day forward to next year, even when comparing across New Year.
  const year = match[1] ? Number(match[1]) : new Date(b.at).getFullYear()
  const month = Number(match[2])
  const day = Number(match[3])
  const key = year * 10000 + month * 100 + day
  if (calendarDay(new Date(year, month - 1, day).getTime()) === key) return key
}

export function compareDesktopRoutes(a: DesktopRoute, b: DesktopRoute) {
  const day = (r: DesktopRoute) =>
    r.expires == null ? (r.priorityDay ?? Infinity) : calendarDay(r.expires)
  return (
    day(a) - day(b) ||
    (a.expires != null && b.expires != null ? compareDeadline(a, b) : 0) ||
    (a.unit === b.unit ? compareRemaining(a, b) : 0)
  )
}

function fromPage(b: Balance) {
  return b.desktopPage === true && b.origin === 'native' && b.displayOnly === true
}

function valid(b: Balance, now: number) {
  return (
    !b.model &&
    !b.modelPrefix &&
    usable(b, now) &&
    (!b.expiresLabel || (labelDay(b) ?? 0) >= calendarDay(now)) &&
    (b.expires == null || Number.isFinite(calendarDay(b.expires))) &&
    (b.reset == null || Number.isFinite(b.reset))
  )
}

function earliestDeadline(rows: Balance[]) {
  const expires = Math.min(...rows.map((b) => b.expires ?? Infinity))
  const priorityDay = Math.min(...rows.map((b) => labelDay(b) ?? Infinity))
  if (Number.isFinite(expires) && calendarDay(expires) <= priorityDay) return { expires }
  return Number.isFinite(priorityDay) ? { priorityDay } : {}
}

// Match only programming windows emitted by parseVisibleQuota. A plan key may
// belong to another account, and MCP capacity says nothing about text requests.
const zcodeWindow =
  /^(GLM Coding Plan 体验卡|StartPlan|编程套餐|个人套餐|团队套餐|CodingPlan) · (5 小时|每周)$/i

function zcodeRoute(rows: Balance[], now: number): DesktopRoute | undefined {
  const windows = rows.filter((b) => b.name === 'ZCode' && fromPage(b) && zcodeWindow.test(b.plan))
  // Reject ambiguous or partial samples before filtering for usable balances.
  // Otherwise a second exhausted bar could silently disappear.
  if (windows.length !== 2) return
  const short = windows.find((b) => b.plan.endsWith(' · 5 小时'))
  const week = windows.find((b) => b.plan.endsWith(' · 每周'))
  if (!short || !week) return
  const plan = short.plan.split(' · ')[0]
  const source = /体验卡|StartPlan/i.test(plan) ? '免费积分' : '订阅额度'
  if (
    week.plan !== plan + ' · 每周' ||
    short.at !== week.at ||
    short.account !== week.account ||
    short.expiresLabel !== week.expiresLabel ||
    windows.some(
      (b) =>
        b.source !== source ||
        b.unit !== '%' ||
        (b.total != null && b.total !== 100) ||
        b.left! > 100 ||
        !valid(b, now),
    )
  )
    return

  // A bare month/day is a label, not an absolute deadline. A reset is not
  // an expiry either. Both windows constrain the same call, so never add them.
  const deadline = earliestDeadline(windows)
  const hint = 'priorityDay' in deadline ? ' · 到期 ' + short.expiresLabel : ''
  return {
    name: 'ZCode',
    source,
    left: Math.min(short.left!, week.left!),
    unit: '%',
    ...deadline,
    label: `${plan} · 5 小时 ${short.left}% · 每周 ${week.left}%${hint}`,
  }
}

function doubaoRoute(rows: Balance[], now: number): DesktopRoute | undefined {
  // These are the two disjoint subtotals checked against the headline by
  // parseVisibleQuota. Never include the headline or overlapping grant details.
  const gifts = rows.filter(
    (b) =>
      b.name === '豆包工作' &&
      fromPage(b) &&
      b.source === '活动赠送' &&
      b.unit === '额度' &&
      (b.plan === '获赠套餐' || b.plan === '赠送'),
  )
  if (
    new Set(gifts.map((b) => b.plan)).size !== gifts.length ||
    gifts.some((b) => b.at !== gifts[0].at || b.account !== gifts[0].account)
  )
    return
  const live = gifts.filter((b) => {
    if (!valid(b, now) || !Number.isSafeInteger(b.left)) return false
    if (b.total != null && (!Number.isSafeInteger(b.total) || b.left! > b.total)) return false
    return b.plan === '赠送' || b.expires != null || !!b.expiresLabel
  })
  const left = live.reduce((sum, b) => sum + b.left!, 0)
  if (!left || !Number.isSafeInteger(left)) return
  return {
    name: '豆包工作',
    source: '活动赠送',
    left,
    unit: '额度',
    ...earliestDeadline(live),
    label: live
      .map(
        (b) =>
          b.plan + ' ' + b.left + ' 额度' + (b.expiresLabel ? '（' + b.expiresLabel + '到期）' : ''),
      )
      .join(' · '),
  }
}

export function desktopRoutes(rows: Balance[], now = Date.now()): DesktopRoute[] {
  const routes: DesktopRoute[] = []
  const zcode = zcodeRoute(rows, now)
  if (zcode) routes.push(zcode)
  const doubao = doubaoRoute(rows, now)
  if (doubao) routes.push(doubao)
  return routes.sort(compareDesktopRoutes)
}
