import React, { useEffect, useState } from 'react'
import {
  ChartNoAxesColumn,
  History,
  Layers,
  ListFilter,
  PencilLine,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react'
import {
  billing,
  billingLabel,
  openCodeFree,
  priorities,
  type AgentView,
  type Name,
  type Priority,
  type Snapshot,
} from '../src/types.ts'
import {
  policies,
  exhausted,
  nativeMaxAgeMs,
  quotaPollMs,
  nativeStale,
  type Balance,
  type BudgetPolicy,
  type CallRecord,
  type DesktopCheck,
  type DesktopName,
} from '../src/budget.ts'
import { Avatar } from './chatParts.tsx'
import './budget.css'

interface Props {
  s: Snapshot
  onEdit: (a: AgentView, balance?: Balance) => void
  onRefresh: () => Promise<void>
  onPolicy: (p: BudgetPolicy) => Promise<void>
  onPriority: (name: Name, source: Priority | undefined) => Promise<void>
  onTiers: () => void
}

const tabs = [
  ['总览', ChartNoAxesColumn],
  ['应用额度', Wallet],
  ['调用明细', History],
] as const
const groups = [
  ['免费与活动', ['免费积分', '活动赠送']],
  ['预充 API 与余额', ['API Key', '付费余额']],
  ['订阅', ['订阅额度']],
] as const
const groupOf = (source: string) => groups.findIndex(([, sources]) => sources.some((s) => s === source))
const label = (source: string) => (source === 'API Key' ? 'API 额度' : source || '来源未知')
const known = (n?: number): n is number => typeof n === 'number' && Number.isFinite(n)
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 14 })
const pointFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const amount = (value?: number, unit?: string) =>
  known(value)
    ? (unit === '积分' || unit === '分'
        ? value > 0 && value < 0.01
          ? '<0.01'
          : pointFormat.format(value)
        : numberFormat.format(value)) + (unit ? ' ' + unit : '')
    : '未知'
const pads = (n: number) => String(n).padStart(2, '0')
function date(at?: number, seconds = false) {
  if (!known(at) || at <= 0) return '未知'
  const d = new Date(at)
  const day = [d.getFullYear(), pads(d.getMonth() + 1), pads(d.getDate())].join('/')
  const time = [pads(d.getHours()), pads(d.getMinutes())]
  if (seconds) time.push(pads(d.getSeconds()))
  return day + ' ' + time.join(':')
}
const day = 86400000
function dates(b: Balance) {
  return [b.expires || Infinity, b.reset || Infinity]
}
// WorkBuddy rewards are usable through the stated second. Scheduling stores
// the exclusive boundary while the visible detail matches the website.
function expiryText(b: Balance) {
  if (!b.expires && b.expiresLabel) return b.expiresLabel
  return b.name === 'WorkBuddy' && b.origin === 'native' && b.plan === '平台赠送' && b.expires
    ? date(b.expires - 1000, true)
    : date(b.expires)
}
const byDeadline = (a: Balance, b: Balance) => Math.min(...dates(a)) - Math.min(...dates(b))

function Usage({ b }: { b: Balance }) {
  const ratio =
    known(b.left) && known(b.total) && b.total > 0
      ? Math.max(0, Math.min(b.left / b.total, 1))
      : undefined
  return (
    <span className="budget-usage">
      <span>
        <strong>{amount(b.left, b.unit)}</strong>
        <small> / {amount(b.total, b.unit)}</small>
      </span>
      {known(ratio) ? (
        <progress aria-label={b.name + ' ' + b.plan + ' 剩余比例'} value={ratio} max={1} />
      ) : (
        <span className="budget-unknown" aria-label="剩余比例未知" />
      )}
    </span>
  )
}

function desktopStatus(check: DesktopCheck | undefined, auto: boolean) {
  const status = check?.checking ? '检查中…' : check?.status || '尚未检查'
  return [
    '桌面监测',
    auto ? status : status.replace(/，稍后(?:自动重试|再查)$/, ''),
    check?.at ? '上次检查 ' + date(check.at, true) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function appRows(s: Snapshot) {
  const { balances, reads } = s.budget
  return s.agents.map((a) => {
    const items = balances.filter((b) => b.name === a.name).sort(byDeadline)
    const read = reads.find((r) => r.name === a.name)
    const desktopName =
      (a.name === 'ZCode' || (a.name === '豆包工作' && a.launcherOnly)) &&
      a.installed &&
      !a.custom &&
      !s.demo
        ? a.name
        : undefined
    const desktop = desktopName ? s.budget.desktop?.[desktopName] : undefined
    // Window-backed entries can have page snapshots and a separate ZCode
    // API account. Old launcher hints must not override the desktop check.
    const status = !desktopName
      ? read?.status
      : desktopName === 'ZCode' &&
          read?.status &&
          /编程套餐/.test(read.status) &&
          !read.status.startsWith('未配置')
        ? '服务端 · ' + read.status.replace('，可在下方读取当前额度页', '')
        : ''
    const models = new Set(
      s.threads.filter((x) => x.name === a.name && x.online && x.model).map((x) => x.model),
    )
    if (a.preview?.model) models.add(a.preview.model)
    for (const m of a.preview?.models || []) models.add(m.id)
    const freeModels =
      a.name === 'OpenCode' && !a.custom && !s.demo
        ? new Set(
            Object.values(s.tiers ?? {})
              .flat()
              .filter((c) => c.name === a.name && openCodeFree(c.model))
              .map((c) => c.model),
          )
        : new Set<string>()
    const catalog = !a.custom && !s.demo ? read?.freeCatalog : undefined
    const current = catalog && catalog.at <= Date.now() && Date.now() - catalog.at < nativeMaxAgeMs
    const listed = current ? catalog.models.filter((m) => freeModels.has(m)).length : 0
    if (current) for (const model of catalog.models) models.add(model)
    const availability = current
      ? (freeModels.size
          ? '已选 ' + listed + '/' + freeModels.size + ' 款在列'
          : catalog.models.length + ' 款免费型号') + ' · 余量未知'
      : freeModels.size
        ? '已选 ' + freeModels.size + ' 款免费模型 · 剩余次数未知'
        : a.name === 'StepCode' && status?.includes('活动积分授权已过期')
          ? '活动积分授权已过期'
          : ''
    return {
      a,
      items,
      availability,
      desktopName,
      checking: desktop?.checking,
      models: [...models].map((model) => model + '（' + billingLabel(billing(a, model, s.prefs)) + '）'),
      reason:
        [
          desktopName
            ? desktopStatus(desktop, !!s.prefs.refresh && s.prefs.desktopQuota !== false)
            : a.error,
          status,
          freeModels.size ? availability : '',
          catalog && (current ? '列表核对 ' + date(catalog.at, true) : '列表待刷新'),
        ]
          .filter(Boolean)
          .join(' · ') || (!a.ready ? '没有可用的会话接口' : '原生端尚未提供额度'),
      unknown: !items.length || items.some((b) => !known(b.left)),
    }
  })
}
type Row = ReturnType<typeof appRows>[number]

function needsAttention(row: Row, now: number) {
  const readings = row.items.filter((b) => b.origin === 'native' && !b.blocked)
  return (
    !!row.a.regionRestricted ||
    !readings.some((b) => known(b.left) && !nativeStale(b, now)) ||
    readings.some((b) => nativeStale(b, now))
  )
}

const shortNames = ['免费', '余额', '订阅']
const compactPercent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const compactNumber = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumSignificantDigits: 4,
})
function compactAmount(b: Balance) {
  if (b.blocked) return '不足'
  if (!known(b.left)) return '未知'
  if (b.unit === '%') {
    if (b.left > 0 && b.left < 0.01) return '<0.01%'
    if (b.left < 100 && b.left > 99.99) return '>99.99%'
    return compactPercent.format(b.left) + '%'
  }
  if (b.left >= 10000 || amount(b.left, b.unit).length > 11)
    return compactNumber.format(b.left) + (b.unit ? ' ' + b.unit : '')
  return amount(b.left, b.unit)
}
function sourceName(b: Balance, repeat: boolean) {
  if (b.name === '豆包工作' && b.origin === 'native' && b.plan === '获赠套餐') return '套餐'
  if (b.name === 'ZCode' && b.origin === 'native' && /ZCode MCP$/.test(b.plan)) return 'MCP'
  if (b.name === 'Qwen Code' && b.model && b.origin === 'native') {
    const id = b.model.split('(')[0]
    if (id.startsWith('deepseek-')) return 'DeepSeek'
    if (id.startsWith('qwen')) return id.replace(/^qwen/i, 'Qwen').replace('-max', ' Max')
    return id.split('-')[0]
  }
  if (b.name === 'DSH' && b.displayOnly) return '本机 API'
  if (b.name === 'MiMo Code' && b.plan === '其中赠送余额') return '含赠金'
  if (b.name === 'WorkBuddy' && b.plan === '套餐积分') return '套餐'
  if (b.name === 'WorkBuddy' && b.plan === '平台赠送') return '奖励'
  if (b.name === 'GitHub Copilot' && ['聊天', '代码补全'].includes(b.plan))
    return b.plan === '聊天' ? '聊天' : '补全'
  if (repeat || b.source === '未知') {
    const period = b.plan?.match(/(?:每[周日月年]|\d+\s*(?:小时|分钟|天))$/)?.[0]
    if (period) return period
  }
  if (b.source === 'API Key') return 'API'
  if (b.source === '活动赠送') return '赠送'
  return shortNames[groupOf(b.source)] || '其他'
}
const balanceState = (b: Balance, now: number) => {
  if (b.blocked) return 'empty'
  if (b.expires != null && b.expires <= now) return 'expired'
  if (
    b.origin === 'native'
      ? nativeStale(b, now)
      : b.stale || !b.at || b.at > now || now - b.at >= day || (b.reset != null && b.reset <= now)
  )
    return 'stale'
  if (!known(b.left)) return 'unknown'
  return b.left <= 0 ? 'empty' : 'ready'
}
const stateLabel = {
  expired: '已到期',
  stale: '待刷新',
  unknown: '余量未知',
  empty: '已用完',
  ready: '',
}
function ringPercent(b: Balance) {
  const total = b.total ?? (b.unit === '%' ? 100 : undefined)
  if (!known(b.left) || !known(total) || total <= 0) return
  return Math.min(100, Math.max(0, (b.left / total) * 100))
}

function BalanceRing({ a, items, now }: { a: AgentView; items: Balance[]; now: number }) {
  // Each balance has its own circumference. Never add together points, percentages or currencies.
  return (
    <span className="balance-ring" aria-hidden="true">
      <svg viewBox="0 0 76 76" fill="none">
        {!items.length && <circle className="ring-unknown" cx="38" cy="38" r="35" />}
        {items.map((b, i) => {
          const status = balanceState(b, now)
          const r = 35 - i * 5
          const progress = ringPercent(b)
          const thickness = items.length === 1 ? 4.5 : 3.4
          return (
            <g
              key={i}
              data-group={groupOf(b.source)}
              data-base-plan={(b.name === 'WorkBuddy' && b.plan === '套餐积分') || undefined}
              data-state={status}
              strokeWidth={thickness}
            >
              {status === 'unknown' || status === 'stale' ? (
                <circle className="ring-unknown" cx="38" cy="38" r={r} />
              ) : (
                <>
                  <circle cx="38" cy="38" r={r} stroke="var(--ring-track)" />
                  {status === 'ready' && (
                    <circle
                      className="ring-value"
                      cx="38"
                      cy="38"
                      r={r}
                      pathLength={100}
                      strokeDasharray={known(progress) ? progress + ' 100' : '1.2 3.8'}
                      strokeLinecap={known(progress) ? 'round' : 'butt'}
                      stroke="var(--hue)"
                      transform="rotate(-90 38 38)"
                    />
                  )}
                </>
              )}
            </g>
          )
        })}
      </svg>
      <Avatar a={a} />
    </span>
  )
}

function balanceSummary(b: Balance, now: number) {
  const status = balanceState(b, now)
  return [
    b.plan,
    b.model,
    b.source === '未知' ? '来源未知' : label(b.source),
    b.desktopPage && '桌面快照',
    b.pool && '多入口共享，不重复计算',
    b.displayOnly && '仅供查看',
    stateLabel[status],
    (status === 'stale' ? '上次读数 ' : '') +
      amount(b.left, b.unit) +
      (known(b.total) ? ' / ' + amount(b.total, b.unit) : ''),
    b.origin === 'native' &&
      known(b.left) &&
      !b.blocked &&
      b.at > 0 &&
      (b.desktopPage ? '页面读取时间 ' : '上次成功读取 ') + date(b.at, true),
    (b.expires || b.expiresLabel) && expiryText(b) + ' 到期',
    b.reset && date(b.reset) + ' 重置',
  ]
    .filter(Boolean)
    .join(' · ')
}
function nextEvent(items: Balance[], now: number) {
  let result: { at: number; kind: '到期' | '重置' } | undefined
  for (const b of items) {
    const status = balanceState(b, now)
    if (status === 'expired' || status === 'stale') continue
    if (status !== 'empty' && b.expires && b.expires > now && (!result || b.expires < result.at))
      result = { at: b.expires, kind: '到期' }
    if (b.reset && b.reset > now && (!result || b.reset < result.at))
      result = { at: b.reset, kind: '重置' }
  }
  return result
}
function shortDate(at: number, now: number) {
  const d = new Date(at),
    today = new Date(now)
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  if (d.toDateString() === today.toDateString())
    return '今天 ' + pads(d.getHours()) + ':' + pads(d.getMinutes())
  if (d.toDateString() === tomorrow.toDateString())
    return '明天 ' + pads(d.getHours()) + ':' + pads(d.getMinutes())
  return (
    (today.getFullYear() === d.getFullYear() ? '' : d.getFullYear() + '/') +
    (d.getMonth() + 1) +
    '/' +
    d.getDate()
  )
}

function overviewRow({ a, items, availability }: Row, now: number) {
  const priority = { ready: 0, stale: 1, unknown: 2, empty: 3, expired: 4 }
  const sorted = items
    .slice()
    .sort(
      (x, y) =>
        priority[balanceState(x, now)] - priority[balanceState(y, now)] ||
        Number(!!x.displayOnly) - Number(!!y.displayOnly) ||
        byDeadline(x, y),
    )
  const usedByRouter = items.filter((b) => !b.displayOnly)
  const checked = usedByRouter.length ? usedByRouter : items
  const empty = exhausted(checked, now)
  const state: keyof typeof stateLabel = a.regionRestricted
    ? 'stale'
    : empty
      ? checked.some((b) => balanceState(b, now) === 'stale')
        ? 'stale'
        : checked.every((b) => balanceState(b, now) === 'expired')
          ? 'expired'
          : 'empty'
      : sorted.length
        ? balanceState(sorted[0], now)
        : 'unknown'
  return { a, items: sorted, state, soon: nextEvent(sorted, now), empty, availability }
}
// A single WorkBuddy reward wallet can contain many lots. Keep their individual
// dates for routing and details, but reserve room on the card for the plan.
function overviewWallets(items: Balance[], now: number) {
  const rewards = items.filter(
    (b) =>
      b.name === 'WorkBuddy' &&
      b.origin === 'native' &&
      b.source === '免费积分' &&
      b.unit === '积分' &&
      b.plan === '平台赠送' &&
      !b.displayOnly &&
      !b.account &&
      !b.model &&
      !b.modelPrefix &&
      balanceState(b, now) === 'ready',
  )
  if (rewards.length < 2) return items
  const sum = (field: 'left' | 'total') =>
    Math.round(rewards.reduce((v, b) => v + b[field]!, 0) * 1e6) / 1e6
  const combined: Balance = {
    ...rewards[0],
    left: sum('left'),
    total: rewards.every((b) => known(b.total)) ? sum('total') : undefined,
    expires: undefined,
  }
  return items.flatMap((b) => (b === rewards[0] ? [combined] : rewards.includes(b) ? [] : [b]))
}
function AgentBalance({
  row,
  now,
  open,
}: {
  row: ReturnType<typeof overviewRow>
  now: number
  open: () => void
}) {
  const { a, items, state, empty, soon } = row
  const wallets = overviewWallets(items, now)
  const visible = wallets.slice(0, 3)
  const doubaoPlan = visible.find(
    (b) =>
      b.name === '豆包工作' &&
      b.origin === 'native' &&
      b.plan === '获赠套餐' &&
      b.displayOnly &&
      b.expiresLabel &&
      balanceState(b, now) === 'ready',
  )
  const doubaoGift = visible.find(
    (b) =>
      b.name === '豆包工作' &&
      b.origin === 'native' &&
      b.plan === '赠送' &&
      b.displayOnly &&
      b.at === doubaoPlan?.at &&
      ['ready', 'empty'].includes(balanceState(b, now)),
  )
  const partialExpiry =
    !soon &&
    !doubaoPlan &&
    visible[0]?.expiresLabel &&
    visible.every((b) => b.expiresLabel === visible[0].expiresLabel && balanceState(b, now) !== 'stale')
      ? visible[0].expiresLabel
      : undefined
  const firstLot =
    wallets !== items && soon?.kind === '到期'
      ? items.find((b) => b.expires === soon.at && balanceState(b, now) === 'ready')
      : undefined
  const flags = [
    items.some((b) => b.pool) && '共享',
    items.some((b) => b.displayOnly) &&
      (a.name === 'DSH' && items.every((b) => b.displayOnly)
        ? '与 DSH 关联未核实'
        : items.every((b) => b.displayOnly)
          ? '仅供查看'
          : '部分仅供查看'),
  ].filter(Boolean)
  const title = [
    a.name,
    doubaoPlan &&
      known(doubaoPlan.left) &&
      known(doubaoGift?.left) &&
      '可用 ' + amount(doubaoPlan.left + doubaoGift.left, '额度'),
    a.name === 'WorkBuddy' &&
    wallets.length &&
    wallets.every(
      (b) =>
        b.origin === 'native' &&
        b.unit === '积分' &&
        !b.model &&
        !b.blocked &&
        known(b.left) &&
        ['ready', 'empty'].includes(balanceState(b, now)),
    )
      ? '可用 ' +
        amount(
          wallets.reduce((sum, b) => sum + b.left!, 0),
          '积分',
        ) +
        (wallets.every((b) => known(b.total))
          ? ' / ' +
            amount(
              wallets.reduce((sum, b) => sum + b.total!, 0),
              '积分',
            )
          : '')
      : '',
    ...wallets.map((b) => balanceSummary(b, now)),
    firstLot && '最先到期 · ' + balanceSummary(firstLot, now),
    !items.length && (row.availability || '余量未知'),
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <button
      className="agent-balance"
      data-state={state}
      data-exhausted={empty}
      onClick={open}
      title={title}
      aria-label={title + '\n查看额度详情'}
    >
      <BalanceRing a={a} items={visible} now={now} />
      <span className="agent-balance-info">
        <span className="agent-balance-name">
          <b>{a.name}</b>
          {wallets.length > visible.length && <small>+{wallets.length - visible.length}</small>}
        </span>
        {state === 'ready' ? (
          visible.map((b, i) => {
            const status = balanceState(b, now)
            return (
              <span
                key={i}
                className="agent-amount"
                data-state={status}
                data-group={groupOf(b.source)}
                data-base-plan={
                  (b.name === 'WorkBuddy' && b.plan === '套餐积分') || b === doubaoPlan || undefined
                }
              >
                <i />
                <small>
                  {sourceName(
                    b,
                    visible.some((x) => x !== b && x.source === b.source),
                  )}
                </small>
                <strong>
                  {status === 'ready' || status === 'empty' ? compactAmount(b) : stateLabel[status]}
                </strong>
              </span>
            )
          })
        ) : (
          <small className="agent-balance-state">
            {a.regionRestricted
              ? '服务地区受限'
              : (!items.length && row.availability) || stateLabel[state]}
          </small>
        )}
        {!!flags.length && <small>{flags.join(' · ')}</small>}
        {doubaoPlan && <small className="agent-deadline">套餐 {doubaoPlan.expiresLabel} 到期</small>}
        {partialExpiry && <small className="agent-deadline">{partialExpiry} 到期</small>}
        {soon && (
          <small className="agent-deadline" data-soon={soon.kind === '到期' && soon.at - now <= 3 * day}>
            {firstLot && amount(firstLot.left, '分') + ' · '}
            {shortDate(soon.at, now)} {soon.kind}
          </small>
        )}
      </span>
    </button>
  )
}

function Overview({
  s,
  rows,
  open,
  onPolicy,
  onTiers,
}: Pick<Props, 's' | 'onPolicy' | 'onTiers'> & {
  rows: Row[]
  open: (group: string, name?: Name) => void
}) {
  const { policy } = s.budget
  const [saving, setSaving] = useState(false)
  const now = Date.now()
  const apps = rows.map((row) => overviewRow(row, now))
  const rank = (row: ReturnType<typeof overviewRow>) => (row.empty ? 2 : row.state === 'ready' ? 0 : 1)
  apps.sort((a, b) => rank(a) - rank(b) || (a.soon?.at ?? Infinity) - (b.soon?.at ?? Infinity))
  return (
    <div className="budget-overview">
      <div className="budget-strategy">
        <label>
          <SlidersHorizontal />
          <select
            aria-label="全局使用策略"
            value={policy}
            disabled={saving}
            onChange={async (e) => {
              setSaving(true)
              try {
                await onPolicy(e.target.value as BudgetPolicy)
              } finally {
                setSaving(false)
              }
            }}
          >
            {policies.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <div className="budget-legend">
          {[
            [0, '免费与活动'],
            [2, '订阅'],
            [1, 'API 与余额'],
            [-1, '其他'],
          ].map(([key, title]) => (
            <button key={key} data-group={key} className="plain" onClick={() => open(String(key))}>
              <i />
              {title}
            </button>
          ))}
        </div>

        <button onClick={onTiers}>
          <Layers />
          模型档位
        </button>
      </div>
      <div className="balance-grid">
        {apps.map((row) => (
          <AgentBalance key={row.a.name} row={row} now={now} open={() => open('', row.a.name)} />
        ))}
      </div>
    </div>
  )
}

function SearchBox({ value, set, hint }: { value: string; set: (v: string) => void; hint: string }) {
  return (
    <label className="budget-search">
      <Search />
      <input
        type="search"
        aria-label={hint}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder={hint}
      />
    </label>
  )
}

function RecordLine({ b, edit }: { b: Balance; edit: () => void }) {
  const now = Date.now()
  const state = balanceState(b, now)
  const historical = state === 'stale' || state === 'expired'
  return (
    <div className="budget-balance" data-group={groupOf(b.source)} data-history={historical}>
      <div>
        <b>{b.plan || label(b.source)}</b>
        <small>
          {b.plan ? label(b.source) + ' · ' : ''}
          {b.origin === 'manual'
            ? '手动登记'
            : b.desktopPage
              ? '桌面快照'
              : b.name === 'ZCode'
                ? '服务端读取'
                : '原生读取'}
        </small>
        {b.displayOnly && <small>仅供查看，不参与调度</small>}
        {b.pool && <small>多入口共享，不重复计算</small>}
        {b.account && <small>账户 {b.account}</small>}
        {b.model && <small>限定模型 {b.model}</small>}
      </div>
      <div>
        <small>{historical ? '上次读数 / 总额' : '剩余 / 总额'}</small>
        <Usage b={b} />
      </div>
      <div>
        <span data-soon={!!b.expires && b.expires - now < 3 * day}>到期 {expiryText(b)}</span>
        <small>重置 {date(b.reset)}</small>
      </div>
      <div>
        <small>
          {b.origin === 'manual'
            ? '登记时间'
            : b.desktopPage
              ? '页面读取时间'
              : known(b.left) && !b.blocked
                ? '上次成功读取'
                : '记录时间'}
        </small>
        <span>{date(b.at, true)}</span>
        <small data-soon={historical}>{stateLabel[state] || '已记录'}</small>
      </div>
      {b.origin === 'manual' && (
        <button
          className="plain"
          aria-label={'更新 ' + b.name + ' ' + (b.plan || label(b.source))}
          onClick={edit}
        >
          <PencilLine />
          更新
        </button>
      )}
    </div>
  )
}

type Catalog = Awaited<ReturnType<typeof import('../src/qwenQuota.ts').qwenCatalog>>
const kindNames: Record<string, string> = {
  Text: '文本',
  Audio: '音频',
  Vision: '视觉',
  Multimodal: '多模态',
  Embedding: '向量',
}

export function CatalogRows({
  data,
  filter,
  linked,
}: {
  data: Catalog
  filter: string
  linked: string[]
}) {
  const items = data.items
    .filter((x) =>
      [x.model, kindNames[x.kind] || '其他', x.expires]
        .join(' ')
        .toLowerCase()
        .includes(filter.toLowerCase().trim()),
    )
    .sort((a, b) => (a.expires || '~').localeCompare(b.expires || '~') || a.model.localeCompare(b.model))
  if (!items.length)
    return <div className="budget-empty">{filter ? '未找到匹配的额度' : '未返回免费额度明细'}</div>
  return (
    <div className="catalog-scroll">
      <table>
        <thead>
          <tr>
            <th>模型</th>
            <th>类型</th>
            <th>剩余 / 总额</th>
            <th>到期日</th>
            <th>用完即停</th>
          </tr>
        </thead>
        <tbody>
          {items.map((x) => (
            <tr key={x.model}>
              <td>
                {x.model}
                {linked.includes(x.model) && <small> · 已匹配</small>}
              </td>
              <td>{kindNames[x.kind] || '其他'}</td>
              <td>
                {amount(x.left)} / {amount(x.total)}
                {x.kind === 'Text' ? ' tokens' : ''}
              </td>
              <td>{x.expires || '未知'}</td>
              <td>{x.autoStop === true ? '开' : x.autoStop === false ? '关' : '未知'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function BailianCatalog({ auto, linked }: { auto: boolean; linked: string[] }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<Catalog>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [revision, force] = useState(0)
  useEffect(() => {
    if (!open) return
    let active = true,
      busy = false,
      last = 0
    async function fetchList() {
      if (!active || busy || document.hidden) return
      busy = true
      setLoading(true)
      try {
        const result: Catalog = await window.rita.invoke({ op: 'bailianCatalog' })
        if (active) {
          setData(result)
          setFailed(false)
        }
      } catch {
        if (active) setFailed(true)
      } finally {
        busy = false
        last = Date.now()
        if (active) setLoading(false)
      }
    }
    const refresh = () => {
      if (!last || (auto && Date.now() - last >= quotaPollMs)) void fetchList()
    }
    refresh()
    const timer = auto ? window.setInterval(refresh, 10000) : undefined
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [auto, open, revision])
  return (
    <details className="account-catalog" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>百炼账号全部免费额度{data ? ' · ' + data.items.length + ' 项' : ''}</summary>
      {open && (
        <>
          <div className="budget-note">
            <SearchBox value={query} set={setQuery} hint="搜索模型、类型、到期日" />
            <small role="status">
              {failed ? '本次读取失败。' : ''}
              {data
                ? (failed || Date.now() - data.at >= nativeMaxAgeMs ? '上次读数 ' : '读取于 ') +
                  date(data.at, true)
                : ''}
            </small>
            <button className="plain" disabled={loading} onClick={() => force((x) => x + 1)}>
              <RefreshCw />
              {loading ? '查询中…' : '更新清单'}
            </button>
          </div>
          <small>
            按到期日期排列。非文本额度按平台原单位展示，不合并计算。已匹配指本机型号相符，账号归属仍需核实。
            {auto ? '展开时每 3 分钟更新。' : '自动查询已关。'}
          </small>
          {data && <CatalogRows data={data} filter={query} linked={linked} />}
        </>
      )}
    </details>
  )
}

export function BudgetAccounts({
  s,
  onEdit,

  onPriority,
  calls,
  group = '',
  name,
}: Pick<Props, 's' | 'onEdit' | 'onPriority'> & {
  group?: string
  name?: Name
  calls: (name: Name) => void
}) {
  const [query, search] = useState<string>(name || '')
  const [siteError, showSiteError] = useState('')
  const [siteBusy, setSiteBusy] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [retrying, setRetrying] = useState<Name>()
  const [notice, notify] = useState<{ name: Name; text: string }>()
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => notify(undefined), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const [pageBusy, setPageBusy] = useState<DesktopName>()
  async function retryOne(name: Name) {
    if (retrying || s.budget.refreshing || pageBusy === name) return
    setRetrying(name)
    notify(undefined)
    try {
      await window.rita.invoke({ op: 'refreshOneBalance', name })
    } catch {
      notify({ name, text: '本次查询未完成，请稍后重试。' })
    } finally {
      setRetrying(undefined)
    }
  }
  async function handlePage(name: DesktopName) {
    if (pageBusy || retrying === name || s.budget.desktop?.[name]?.checking) return
    setPageBusy(name)
    notify(undefined)
    try {
      await window.rita.invoke({ op: 'readQuotaPage', name })
    } catch {
      notify({ name, text: '未能读取额度页。' })
    } finally {
      setPageBusy(undefined)
    }
  }
  async function connectBailian() {
    if (connecting) return
    setConnecting(true)
    setLoginError('')
    try {
      await window.rita.invoke({ op: 'bailianLogin' })
    } catch {
      setLoginError('未完成百炼授权，请重试。')
    } finally {
      setConnecting(false)
    }
  }
  const siteActive = s.budget.workBuddyLinked || s.budget.workBuddyPending
  const siteBalances = s.budget.balances.filter((b) => b.name === 'WorkBuddy' && b.origin === 'native')
  const siteCurrent = siteBalances.length > 0 && siteBalances.every((b) => !nativeStale(b))
  const linkSite = async (logout = false) => {
    if (siteBusy) return
    setSiteBusy(true)
    showSiteError('')
    try {
      await window.rita.invoke({ op: 'workBuddyWallet', logout })
    } catch {
      showSiteError(logout ? '未能断开，请重试。' : '未能打开官网，请稍后再试。')
    } finally {
      setSiteBusy(false)
    }
  }
  const [filter, choose] = useState(group)
  const [saving, save] = useState(false)
  const [order, sort] = useState('default')
  const text = query.trim().toLowerCase()
  const visible = appRows(s).flatMap((row) => {
    const { a, unknown, items, models, reason } = row
    if (name && query === name && a.name !== name) return []
    if (filter === 'unknown' && !unknown) return []
    const monitoring = filter === 'monitor'
    if (monitoring && !needsAttention(row, Date.now())) return []
    const matches = [a.name, a.name === 'DSH' ? 'DeepSeek Harness' : '', a.channel, ...models, reason]
      .join(' ')
      .toLowerCase()
      .includes(text)
    const list = items.filter(
      (b) =>
        (filter === '' || filter === 'unknown' || monitoring || String(groupOf(b.source)) === filter) &&
        (matches ||
          [b.model, b.plan, b.unit, b.account, b.source, label(b.source)]
            .join(' ')
            .toLowerCase()
            .includes(text)),
    )
    if (!list.length && (items.length || !matches || (filter && filter !== 'unknown' && !monitoring)))
      return []
    return [{ ...row, items: list }]
  })
  if (order !== 'default') {
    const rank = (b?: Balance) =>
      !b
        ? Infinity
        : order === 'update'
          ? -b.at
          : order === 'expiry'
            ? b.expires || Infinity
            : b.reset || Infinity
    for (const row of visible) row.items.sort((a, b) => rank(a) - rank(b))
    visible.sort((a, b) => rank(a.items[0]) - rank(b.items[0]))
  }
  return (
    <div className="budget-list">
      <div className="budget-filters">
        <SearchBox value={query} set={search} hint="搜索应用、模型、账户或方案" />
        <select aria-label="筛选额度类型" value={filter} onChange={(e) => choose(e.target.value)}>
          <option value="">全部额度</option>
          {groups.map(([name], i) => (
            <option key={i} value={i}>
              {name}
            </option>
          ))}
          <option value="-1">其他来源</option>
          <option value="unknown">余量待补充</option>
          <option value="monitor">监控待处理</option>
        </select>
        <select aria-label="额度排序" value={order} onChange={(e) => sort(e.target.value)}>
          <option value="default">应用顺序</option>
          <option value="expiry">最早到期</option>
          <option value="reset">最早重置</option>
          <option value="update">最近更新</option>
        </select>
        <button
          className="plain"
          onClick={() => {
            search('')
            choose('')
            sort('default')
          }}
        >
          重置筛选
        </button>
      </div>
      {s.prefs.allowApi && (
        <small className="budget-api-hint">
          设为 API 额度优先后，已登记有效额度的自动调用可直接计费。
        </small>
      )}
      {!visible.length && (
        <div className="budget-empty">
          {filter === 'monitor' && !text ? '当前没有待处理入口' : '没有匹配的应用或额度'}
        </div>
      )}
      {visible.map(({ a, items, models, reason, desktopName, checking }) => (
        <section key={a.name} className="budget-app">
          <div className="budget-app-head">
            <Avatar a={a} />
            <div>
              <b>{a.name}</b>
              <small>{a.channel || a.auth || '原生渠道未核验'}</small>
            </div>
            <select
              aria-label={a.name + ' 优先渠道'}
              value={s.prefs.priorities?.[a.name] || ''}
              disabled={saving}
              onChange={async (e) => {
                save(true)
                try {
                  await onPriority(a.name, (e.target.value || undefined) as Priority | undefined)
                } finally {
                  save(false)
                }
              }}
            >
              <option value="">跟随全局 · {s.budget.policy}</option>
              {priorities
                .filter(
                  (p) =>
                    p !== 'API Key' ||
                    (!['MiniMax Code', 'Codex CLI'].includes(a.name) &&
                      (a.name !== 'Claude Code' || a.channel === 'DeepSeek API')),
                )
                .map((p) => (
                  <option key={p} value={p} disabled={p === 'API Key' && !s.prefs.allowApi}>
                    {label(p)}优先
                  </option>
                ))}
            </select>
            {!s.demo && !a.custom && (a.ready || desktopName) && (
              <button
                className="plain"
                disabled={!!retrying || s.budget.refreshing || pageBusy === a.name || checking}
                title={
                  desktopName
                    ? '检查 ' + desktopName + '，仅后台读取，不切换窗口'
                    : '只刷新 ' + a.name + '，不发模型请求'
                }
                aria-label={'单独刷新 ' + a.name}
                onClick={() => retryOne(a.name)}
              >
                <RefreshCw />
                {retrying === a.name || checking ? '查询中' : '刷新'}
              </button>
            )}
            <button className="plain" onClick={() => calls(a.name)}>
              <History />
              明细
            </button>
            <button onClick={() => onEdit(a)} aria-label={'登记 ' + a.name + ' 额度'}>
              <PencilLine />
              登记额度
            </button>
          </div>
          <div className="budget-note">
            {!a.launcherOnly && (
              <details>
                <summary>原生模型与预计来源 · {models.length || '未读取'}</summary>
                {models.join('、')}
              </details>
            )}
            <span role={desktopName ? 'status' : undefined}>{reason}</span>
            {desktopName && (
              <small>
                {s.prefs.refresh && s.prefs.desktopQuota !== false
                  ? '原应用保持运行，后台每 ' + quotaPollMs / 60000 + ' 分钟检查，使用中延后。'
                  : '桌面自动检查已关闭，可手动刷新。'}
              </small>
            )}
            {notice?.name === a.name && <small role="status">{notice.text}</small>}
          </div>
          {a.name === 'Qwen Code' &&
            !s.demo &&
            !a.custom &&
            a.ready &&
            (connecting ||
              /百炼标准 API · 需单独登录|百炼标准 API 免费额度|百炼登录|百炼免费额度|查询百炼|百炼未返回|百炼控制台授权/.test(
                reason,
              )) && (
              <div className="budget-note">
                <button disabled={connecting} onClick={connectBailian}>
                  {connecting
                    ? '等待授权…'
                    : items.some((b) => b.origin === 'native')
                      ? '重新连接百炼'
                      : '连接百炼查额度'}
                </button>
                <small role="status">
                  {loginError ||
                    '请用 Qwen Code 对应账号授权百炼 CLI（控制台与 OpenAPI）。Ritacode 只查询模型免费额度。'}
                </small>
              </div>
            )}
          {a.name === 'Qwen Code' &&
            !s.demo &&
            !a.custom &&
            a.ready &&
            !connecting &&
            (/百炼标准 API 免费额度|百炼未返回/.test(reason) ||
              (/查询百炼额度超时|无法查询百炼免费额度/.test(reason) &&
                items.some((b) => b.origin === 'native' && b.plan.startsWith('百炼 · ')))) && (
              <BailianCatalog
                auto={!!s.prefs.refresh}
                linked={s.budget.balances
                  .filter(
                    (b) => b.name === 'Qwen Code' && b.origin === 'native' && !nativeStale(b) && b.model,
                  )
                  .map((b) => b.model!.split('(')[0])}
              />
            )}
          {desktopName && (
            <div className="budget-note">
              <button
                disabled={!!pageBusy || retrying === desktopName || checking}
                title="仅查看已展开的额度页，不切换页面"
                onClick={() => handlePage(desktopName)}
              >
                读取当前额度页
              </button>
              <small>
                {desktopName === 'ZCode'
                  ? '设置 → 模型设置 → BigModel 或 Start Plan'
                  : '左下角头像 → 可用额度，停在「订阅与额度管理」总览'}
              </small>
            </div>
          )}
          {a.name === 'WorkBuddy' && !s.demo && !a.custom && (
            <div className="budget-note">
              <button disabled={siteBusy} onClick={() => linkSite()}>
                {siteActive ? '重新连接用量页' : '连接官网同步额度'}
              </button>
              {siteActive && (
                <button disabled={siteBusy} className="plain" onClick={() => linkSite(true)}>
                  断开并清除授权
                </button>
              )}
              <small role="status">
                {siteError ||
                  (s.budget.workBuddyLinked && siteCurrent
                    ? '已从官网同步额度'
                    : siteActive && siteBalances.length > 0
                      ? '官网读数待刷新'
                      : '请用与 WorkBuddy CLI 相同的账号登录官网，进入套餐与积分页后自动同步。')}
              </small>
            </div>
          )}
          {items.map((b, i) => (
            <RecordLine b={b} edit={() => onEdit(a, b)} key={i} />
          ))}
          {!items.length && <div className="budget-unread">剩余额度未知</div>}
        </section>
      ))}
    </div>
  )
}

const fields = [
  ['name', '应用'],
  ['model', '模型'],
  ['tier', '档位'],
  ['source', '渠道'],
  ['state', '状态'],
] as const
type Filter = Partial<Record<(typeof fields)[number][0] | 'days' | 'query', string>>
const values = (c: CallRecord) => ({
  name: c.name,
  model: c.model || '原生默认',
  tier: c.tier || '未知',
  source: label(c.source),
  state: c.state || '未知',
})
export function filterCalls(calls: CallRecord[], filter: Filter, now = Date.now()) {
  const since = filter.days ? now - Number(filter.days) * day : -Infinity
  const query = filter.query?.trim().toLowerCase()
  return calls
    .filter((c) => {
      if (c.at < since) return false
      const fieldsOfCall = values(c)
      return (
        fields.every(([key]) => !filter[key] || fieldsOfCall[key] === filter[key]) &&
        (!query ||
          [...Object.values(fieldsOfCall), c.plan, c.currency, c.unit, c.source, date(c.at, true)]
            .join(' ')
            .toLowerCase()
            .includes(query))
      )
    })
    .sort((a, b) => b.at - a.at)
}

function elapsed(c: CallRecord) {
  if (!known(c.end) || c.end < c.at) return '未知'
  const ms = c.end - c.at
  if (ms < 1000) return ms + ' 毫秒'
  if (ms < 60000) return amount(ms / 1000, '秒')
  return Math.floor(ms / 60000) + ' 分 ' + Math.floor((ms / 1000) % 60) + ' 秒'
}
function CallLine({ c }: { c: CallRecord }) {
  const { model, tier, source, state } = values(c)
  const tone = /失败|空回复|取消|停止|中断|拒绝/.test(state)
    ? 'error'
    : /完成|成功/.test(state)
      ? 'ok'
      : 'pending'
  return (
    <div className="budget-call">
      <div>
        <span>{date(c.at, true)}</span>
        <small data-tone={tone}>
          {state} · {elapsed(c)}
        </small>
      </div>
      <div>
        <b>{c.name}</b>
        <small>{model}</small>
      </div>
      <div>
        <span>{source}</span>
        <small>档位 {tier}</small>
        {c.plan && <small>{c.plan}</small>}
      </div>
      <div>
        <span>{known(c.amount) ? amount(c.amount, c.currency || '单位未知') : '费用未知'}</span>
        <small>{known(c.tokens) ? amount(c.tokens, 'tokens') : 'Token 未返回'}</small>
      </div>
      <div>
        <span>余额 {amount(c.left, c.unit)}</span>
        <small>到期 {date(c.expires)}</small>
        <small>重置 {date(c.reset)}</small>
        {!!c.balanceAt && <small>记录于 {date(c.balanceAt)}</small>}
      </div>
    </div>
  )
}

// Live calls can move the server-side offset while an older page is loading.
// Keep a single entry for each request, favoring the newest snapshot.
export function mergeCalls(first: CallRecord[], older: CallRecord[]) {
  const merged = new Map(older.map((c) => [c.id, c]))
  for (const c of first) merged.set(c.id, c)
  return [...merged.values()].sort((a, b) => b.at - a.at)
}
const pageSize = 500
export function BudgetCalls({ calls, name }: { calls: CallRecord[]; name?: Name }) {
  const [filter, apply] = useState<Filter>({ name })
  const [limit, show] = useState(40)
  const [older, append] = useState<CallRecord[]>([])
  const [loading, load] = useState(false)
  const [done, end] = useState(false)
  const [failed, error] = useState(false)
  const records = mergeCalls(calls, older)
  async function more() {
    if (loading || done) return
    load(true)
    error(false)
    try {
      const page: CallRecord[] = await window.rita.invoke({ op: 'budgetPage', offset: records.length })
      const next = mergeCalls(records, page)
      append(next)
      end(page.length < pageSize || next.length === records.length)
    } catch {
      error(true)
    } finally {
      load(false)
    }
  }
  const set = (patch: Filter) => {
    apply(patch)
    show(40)
  }
  const rows = filterCalls(records, filter)
  const options = records.map(values)
  return (
    <div className="budget-log">
      <div className="budget-filters">
        <SearchBox
          value={filter.query || ''}
          set={(query) => set({ ...filter, query })}
          hint="搜索调用记录"
        />
        <select
          aria-label="筛选时间"
          value={filter.days || ''}
          onChange={(e) => set({ ...filter, days: e.target.value })}
        >
          <option value="">全部时间</option>
          <option value="1">近 24 小时</option>
          <option value="7">近 7 天</option>
          <option value="30">近 30 天</option>
        </select>
        {fields.map(([key, title]) => (
          <select
            key={key}
            aria-label={'筛选' + title}
            value={filter[key] || ''}
            onChange={(e) => set({ ...filter, [key]: e.target.value })}
          >
            <option value="">{'全部' + title}</option>
            {[...new Set([...options.map((x) => x[key]), filter[key]])].filter(Boolean).map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        ))}
        <button className="plain" onClick={() => set({})}>
          <ListFilter />
          重置
        </button>
      </div>
      <div className="budget-caption">
        <b>
          已载入 {records.length} 条 · 匹配 {rows.length} 条
        </b>
        <small>费用与 Token 仅展示本次原生返回值。余额取自调用时的记录。</small>
        {calls.length >= pageSize && !done && (
          <button className="plain" disabled={loading} onClick={more}>
            {loading ? '读取中…' : '载入更早记录'}
          </button>
        )}
        {failed && (
          <small role="alert" data-tone="error">
            读取失败，请重试
          </small>
        )}
      </div>
      {rows.length ? (
        <>
          <div className="budget-call budget-headings">
            <span>调用时间 / 状态</span>
            <span>应用 / 模型</span>
            <span>渠道 / 档位</span>
            <span>本次费用 / Token</span>
            <span>调用时额度</span>
          </div>
          {rows.slice(0, limit).map((c) => (
            <CallLine key={c.id} c={c} />
          ))}
          {rows.length > limit && (
            <button className="budget-more" onClick={() => show(limit + 40)}>
              加载更多 · 还有 {rows.length - limit} 条
            </button>
          )}
        </>
      ) : (
        <div className="budget-empty">{calls.length ? '没有符合筛选条件的调用' : '暂无调用记录'}</div>
      )}
    </div>
  )
}

// Keep the view honest while polling is off or in flight. No requests are made here.
function useBalanceClock(balances: Balance[]) {
  const [tick, setClock] = useState(0)
  const now = Date.now()
  let next = now + 30_000
  for (const b of balances) {
    const staleAt = b.at + (b.origin === 'native' ? nativeMaxAgeMs : day)
    for (const time of [staleAt, b.expires, b.reset]) {
      if (time && time > now && time < next) next = time
    }
  }
  useEffect(() => {
    const update = () => setClock((value) => value + 1)
    const timer = window.setTimeout(update, Math.max(1, next - Date.now()))
    window.addEventListener('focus', update)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', update)
    }
  }, [next, tick])
  return now
}

export function BudgetPanel({ s, onEdit, onRefresh, onPolicy, onPriority, onTiers }: Props) {
  const [tab, select] = useState(0)
  const [group, choose] = useState('')
  const [name, pick] = useState<Name>()
  const [refreshing, setRefreshing] = useState(false)
  const view = s.budget
  const busy = refreshing || view.refreshing
  const now = useBalanceClock(view.balances)
  const rows = appRows(s)
  const attention = rows.filter((r) => needsAttention(r, now)).length
  const current = rows.filter((r) =>
    r.items.some((b) => b.origin === 'native' && !b.blocked && known(b.left) && !nativeStale(b, now)),
  ).length
  const pending = new Set(
    view.balances
      .filter((b) => b.origin === 'native' && balanceState(b, now) === 'stale')
      .map((b) => b.name),
  ).size
  const lastQuery = date(view.refreshedAt, true)
  const displayTime = lastQuery.startsWith(date(now).slice(0, 10)) ? lastQuery.slice(11) : lastQuery
  function open(tab: number, filter = '', name?: Name) {
    select(tab)
    choose(filter)
    pick(name)
  }
  return (
    <div className="budget-panel">
      <div className="budget-toolbar">
        <nav aria-label="额度中心分区">
          {tabs.map(([title, Icon], i) => (
            <button key={title} className="plain" aria-pressed={tab === i} onClick={() => open(i)}>
              <Icon />
              {title}
            </button>
          ))}
        </nav>
        {!s.demo && (
          <button
            className="plain monitor-filter"
            aria-label="查看监控待处理入口"
            title="有近期余额的入口（包含只读），点击查看未读到余额或需要刷新的入口"
            onClick={() => open(1, 'monitor')}
          >
            已读 {current}/{rows.length}
            {attention > 0 && <small>待处理 {attention}</small>}
          </button>
        )}
        <small
          role="status"
          title={
            '每笔额度的上次成功读取时间见「应用额度」。原生读数满 ' +
            nativeMaxAgeMs / 60_000 +
            ' 分钟或查询失败时标为待刷新。'
          }
        >
          {busy
            ? '正在读取原生额度…'
            : view.refreshedAt
              ? '上次全量查询 ' + displayTime
              : '尚未全量查询'}
          {!busy && s.prefs.refresh === 0 && ' · 自动查询已关'}
          {pending > 0 && <span data-soon> · {pending} 家待刷新</span>}
        </small>
        <button
          aria-label="刷新额度"
          disabled={busy}
          onClick={async () => {
            setRefreshing(true)
            try {
              await onRefresh()
            } finally {
              setRefreshing(false)
            }
          }}
        >
          <RefreshCw />
          {busy ? '刷新中' : '刷新'}
        </button>
      </div>
      <div className="budget-scroll" key={tab}>
        {tab === 0 && (
          <Overview
            s={s}
            rows={rows}
            open={(filter, name) => open(1, filter, name)}
            onPolicy={onPolicy}
            onTiers={onTiers}
          />
        )}
        {tab === 1 && (
          <BudgetAccounts
            key={group + '-' + name}
            s={s}
            name={name}
            group={group}
            onEdit={onEdit}

            onPriority={onPriority}
            calls={(n) => open(2, '', n)}
          />
        )}
        {tab === 2 && <BudgetCalls calls={view.calls} name={name} />}
      </div>
    </div>
  )
}
