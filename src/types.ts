import type { Adapter, Name } from './adapters.ts'
import {
  expiration,
  resetTime,
  orderSource,
  compareFunds,
  compareDeadline,
  compareRemaining,
  nativeMaxAgeMs,
  type BudgetPolicy,
  type BudgetView,
  type DesktopName,
} from './budget.ts'
import type { Tiers, TierTask, TierRequirements } from './tiers.ts'
export type { Name, Adapter }
export type State = '连接中' | '已连接' | '执行中' | '待审批' | '已停止' | '已断开' | '失败' | '切换中'
// Applies only to tool requests forwarded by native agents to Rita.
export type AccessMode = 'ask' | 'deny' | 'full' | 'auto'
export interface OutboxEntry {
  key: string
  text: string
  targets: { name: Name; model: string; unavailable?: boolean }[]
}
export interface OutboxState {
  entries: OutboxEntry[]
  held?: string
  preparing?: boolean
}
export type QueueAction =
  | { op: 'enqueue'; id: string; text: string; targets: OutboxEntry['targets'] }
  | {
      op: 'queue'
      id: string
      kind: 'hold' | 'resume' | 'remove' | 'first' | 'edit'
      key?: string
      text?: string
    }
export interface Checkpoint {
  draft?: import('./workspaceScope.ts').WorkDraft
  at: number
  userIndex: number
  mode: '暂停' | '停止' | '中断'
  relay?: {
    previousActor?: Name
    autoTakeover?: boolean
    steps: RelayStep[]
    index: number
    files?: string[]
    previous: string
  }
}
export interface Item {
  artifacts?: string[]
  delivery?: { files: string[]; baseline: (string | null)[] }
  continuedFrom?: number
  toolId?: string
  updates?: number
  agent?: Name
  model?: string
  kind: 'user' | 'answer' | 'note' | 'plan' | 'tool' | 'diff' | 'usage'
  value: string
  detail?: string
  at: number
  tokens?: number
  memoryLabels?: string[]
  verification?: string
  collaboration?: TeamProgress
}
export interface Ask {
  key: string
  title: string
  detail: string
  allow: boolean
  kind?: string
}
export interface Model {
  id: string
  name: string
}
export interface TeamRequest {
  agents: Name[]
  files: string[]
}
export interface TeamProgress {
  userIndex?: number
  state: '调度中' | '协作中' | '汇总中' | '待核对' | '已验收' | '失败' | '已停止'
  summary: string
  steps: {
    agent: Name
    task: string
    review?: boolean
    state: string
    model?: string
    source?: string
    result?: string
  }[]
}
export interface Thread {
  isolated?: boolean
  checkpoint?: Checkpoint
  team?: TeamProgress
  roomId?: string
  pinned?: boolean
  access?: AccessMode
  handoff?: boolean
  contextStart?: number
  skipMemory?: boolean
  autoRoute?: boolean
  id: string
  name: Name
  cwd: string
  title: string
  state: State
  at: number
  archived: boolean
  items: Item[]
  asks: Ask[]
  session: string
  load: boolean
  model: string
  models: Model[]
  origin: string
  busy: boolean
  online: boolean
}
export const fields = {
  account: '账户别名',
  plan: '订阅方案',
  model: '适用模型（可选）',
  left: '剩余',
  total: '总量',
  unit: '单位',
  day: '今日消耗',
  week: '本周消耗',
  month: '本月消耗',
  daily: '每日重置',
  weekly: '每周重置',
  monthly: '每月重置',
  date: '到期日',
  expiryTime: '到期时刻（本地）',
  resetAt: '下次重置（本地）',
  source: '消费来源',
} as const
export const sources = ['未知', '免费积分', '活动赠送', '订阅额度', '付费余额', 'API Key'] as const
export const priorities = ['免费积分', '活动赠送', '订阅额度', '付费余额', 'API Key'] as const
export type Priority = (typeof priorities)[number]
export function sourceRank(source?: string, priority?: Priority) {
  const index = priorities.findIndex((x) => x === source)
  if (index < 0) return Infinity
  if (priority && source === priority) return -1
  return index < 2 ? 0 : index
}
export type Quota = Partial<Record<keyof typeof fields, string>> & {
  at: number
  name: Name
  native?: boolean
  expires?: number
  limitRatio?: number
}
export interface Observed {
  at: number
  used?: number
  size?: number
  amount?: number
  currency?: string
}
export interface AgentView extends Omit<Adapter, 'cmd'> {
  modelChecks?: Record<string, { at: number; ok: boolean }>
  unavailableModels?: string[]
  regionRestricted?: boolean
  policy?: BudgetPolicy
  nativeFree?: boolean
  preview?: { model: string; models: Model[] }
  warm?: '连接中' | '在线'
  icon?: string
  desktopVersion?: string
  channel?: string
  ready: boolean
  auth: string
  version: string
  agentVersion?: string
  quota?: Quota
  nonFreeQuota?: Quota
  nativeApi?: boolean
  modelQuotas?: { model: string; quota?: Quota; nonFreeQuota?: Quota; nativeApi?: boolean }[]
  last?: number
  usage?: Observed
  open: number
  busy: number
  error?: string
}
export interface Preferences {
  autoConnect: boolean
  desktopQuota?: boolean
  useMemory: boolean
  allowApi: boolean
  priorities?: Partial<Record<Name, Priority>>
  theme: 'system' | 'light' | 'dark'
  notifications: boolean
  tray: boolean
  idle: number
  refresh: number
}
export interface RelayStep {
  requirement?: string
  tier?: string
  assignment?: string
  reviewRound?: number
  alternatives?: { name: Name; model: string }[]
  name: Name
  model: string
  role: string
}
export interface ThreadView extends Thread {
  reconnectable?: boolean
  relay?: { index: number; total: number; name: Name }
  sendSource?: string
  sharedDirectory?: boolean
}
export function sendMode(targets: ThreadView[], _demo?: boolean) {
  if (targets.length !== 1 || targets[0].sharedDirectory) return 'confirm'
  return 'direct'
}
export interface BotMember {
  planOnly?: boolean
  id: string
  role: string
}
export interface BotStep {
  runtimeChecks?: string[]
  model?: string
  tier?: string
  node?: string
  summary?: string
  error?: string
  startedAt?: number
  finishedAt?: number
  role?: string
  planOnly?: boolean
  actorId?: string
  attempts?: { id: string; from: number; end: number; reason: string }[]
  skipped?: boolean
  id: string
  state: '等待中' | '执行中' | '完成' | '失败' | '已停止' | '已暂停' | '已跳过'
  from: number
  end?: number
}
export interface BotRound {
  managed?: boolean
  schedule?: import('./groupRun.ts').GroupSchedule
  files?: string[]
  note?: string
  resumedAt?: number
  baseline?: (string | null)[]
  verification?: string
  at: number
  task: string
  partial?: boolean
  steps: BotStep[]
  state: '执行中' | '完成' | '已暂停' | '已停止' | '失败'
  reason?: string
}
export interface BotRoom {
  managed?: boolean
  preference?: import('./groupPlan.ts').GroupPreference
  isolated?: boolean
  autoTakeover?: boolean
  id: string
  title: string
  pinned?: boolean
  access?: AccessMode
  members: BotMember[]
  rounds: BotRound[]
  archived: boolean
  autoTitle?: boolean
}
export type RoomCommand =
  | { kind: 'pause' | 'skip'; id: string; expected?: string }
  | { kind: 'resume'; id: string; from?: string; note?: string; choices: Omit<Job, 'text'>[] }
  | {
      kind: 'create'
      managed?: boolean
      isolated?: boolean
      autoTakeover?: boolean
      skipMemory?: boolean
      access?: AccessMode
      title: string
      members: { name: Name; role: string; planOnly?: boolean; model?: string }[]
      cwd: string
    }
  | {
      kind: 'task'
      id: string
      task: string
      files?: string[]
      target: string
      choices: Omit<Job, 'text'>[]
    }
  | { kind: 'connect'; id: string; automatic?: boolean }
  | { kind: 'stop' | 'disconnect' | 'archive' | 'delete' | 'pin'; id: string }
export type DesktopItem = {
  marker?: string
  id: string
  at: number
  name: DesktopName
  text: string
  state: string
  answer?: string
  error?: string
  end?: number
  model?: string
  quota?: string
}
export interface Snapshot {
  desktopTasks?: { supported: DesktopName[]; active?: string; items: DesktopItem[] }
  budget: BudgetView
  tiers: Tiers
  tierRequirements?: TierRequirements
  outbox: Record<string, OutboxState>
  projects: string[]
  rooms: BotRoom[]
  agents: AgentView[]
  threads: ThreadView[]
  prefs: Preferences
  history: Quota[]
  demo: boolean
  cwd: string
  directory: string
}
export interface Job {
  tier?: string
  unavailable?: boolean
  team?: TeamRequest
  id: string
  text: string
  model: string
  source: string
  reuse?: boolean
  automatic?: Name
}
export type Action =
  | { op: 'voice'; mode: 'start' | 'stop' | 'cancel'; id: string }
  | { op: 'desktopDispatch'; text: string; names: DesktopName[] }
  | { op: 'desktopStop'; id: string }
  | { op: 'desktopCollect'; id: string; marker?: string }
  | { op: 'budgetRefresh' }
  | { op: 'dailyRewards'; mode?:'read'|'start'|'pause'|'enable'|'disable' }
  | { op: 'refreshOneBalance'; name: Name }
  | { op: 'bailianCatalog' }
  | { op: 'workBuddyWallet'; logout: boolean }
  | { op: 'bailianLogin' }
  | { op: 'readQuotaPage'; name: 'ZCode' | '豆包工作' }
  | { op: 'budgetPolicy'; policy: BudgetPolicy }
  | { op: 'budgetPage'; offset: number }
  | { op: 'tiersSave'; tiers: Tiers }
  | { op: 'tierRequirementsSave'; requirements: TierRequirements }
  | { op: 'tiersDispatch'; task: TierTask; cwd: string; skipMemory?: boolean; access?: AccessMode }
  | QueueAction
  | { op: 'pause' | 'continue'; id: string; note?: string }
  | import('./memorySpec.ts').MemoryAction
  | import('./cliSpec.ts').CliAction
  | { op: 'copy'; text: string }
  | { op: 'enter'; id: string }
  | { op: 'catalog'; name: Name; cwd?: string; isolated?: boolean; prepare?: boolean }
  | {
      op: 'relay'
      autoTakeover?: boolean
      id: string
      steps: RelayStep[]
      text: string
      files?: string[]
    }
  | { op: 'warm'; name?: Name }
  | { op: 'switch'; id: string; name: Name; auto?: boolean; model?: string }
  | { op: 'pin' | 'dropContext' | 'manual'; id: string }
  | { op: 'access'; id: string; mode: AccessMode; isolated?: boolean }
  | { op: 'project'; cwd: string; remove?: boolean }
  | { op: 'files'; cwd: string; sub: string }
  | { op: 'roomEdit'; id: string; title: string; members: BotMember[]; autoTakeover?: boolean }
  | { op: 'room'; command: RoomCommand }
  | { op: 'read' | 'refresh' | 'pickDir' | 'pickFile' | 'pickCLI' | 'openData' }
  | {
      op: 'start'
      model?: string
      isolated?: boolean
      names: Name[]
      cwd: string
      auto?: boolean
      skipMemory?: boolean
      access?: AccessMode
    }
  | { op: 'send'; jobs: Job[]; parallel: boolean }
  | { op: 'forgetSource' | 'cancel' | 'stop' | 'restart' | 'delete' | 'archive'; id: string }
  | { op: 'approve'; id: string; key: string; yes: boolean }
  | { op: 'model' | 'rename'; id: string; value: string }
  | { op: 'quota'; quota: Quota }
  | { op: 'prefs'; prefs: Preferences }
  | { op: 'path'; name: Name; value: string }
  | { op: 'login' | 'launch'; name: Name }
export interface Bridge {
  invoke: (a: Action) => Promise<any>
  listen: (f: (s: Snapshot) => void) => () => void
}
export function days(date?: string, now = new Date()) {
  if (!date) return null
  const t = Date.parse(date + 'T00:00:00Z')
  return Number.isFinite(t)
    ? Math.round((t - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000)
    : null
}
export function reminders(a: AgentView, idle: number) {
  const d = days(a.quota?.date),
    list: string[] = []
  if (d !== null && d <= 3) list.push(d < 0 ? '已到期' : d === 0 ? '今天到期' : d + ' 天后到期')
  if (a.last && Date.now() - a.last >= idle * 86400000)
    list.push('已闲置 ' + Math.floor((Date.now() - a.last) / 86400000) + ' 天')
  return list
}
export function validQuota(q?: Quota) {
  const now = Date.now()
  return (
    !!q &&
    Number(q.left) > 0 &&
    (!q.date || (expiration(q) ?? -1) > now) &&
    (q.expires == null || q.expires > now) &&
    (resetTime(q) ?? Infinity) > now &&
    now - q.at < (q.native ? nativeMaxAgeMs : 86400000) &&
    q.at <= now
  )
}
function modelSource(a: AgentView, model?: string) {
  const match =
    model === undefined
      ? undefined
      : (a.modelQuotas?.find((row) => row.model === model) ?? a.modelQuotas?.find((row) => !row.model))
  if (match) return match
  return {
    quota: !model || !a.quota?.model || a.quota.model === model ? a.quota : undefined,
    nonFreeQuota:
      !model || !a.nonFreeQuota?.model || a.nonFreeQuota.model === model ? a.nonFreeQuota : undefined,
  }
}
export function isDeepSeekModelId(id: string) {
  return (
    typeof id === 'string' &&
    id.length <= 80 &&
    /^deepseek-(?:v\d+(?:\.\d+)?-)?(?:flash|pro|chat|reasoner)(?:-\d{4,8})?$/.test(id)
  )
}
export function apiEligible(a: AgentView, model?: string) {
  const { quota } = modelSource(a, model)
  return (
    !['MiniMax Code', 'Codex CLI'].includes(a.name) &&
    (a.name !== 'Claude Code' || nativeApiModel(a, model ?? a.preview?.model ?? '')) &&
    quota?.source === 'API Key' &&
    validQuota(quota)
  )
}
// Only these built-in CLI routes use an already configured native API model.
// A model name is not proof of a remaining balance or subscription.
export function nativeApiModel(a: AgentView, model: string) {
  if (a.custom || !model || model.startsWith('demo-') || a.auth === '模拟环境') return false
  if (a.name === 'Claude Code') return a.channel === 'DeepSeek API' && isDeepSeekModelId(model)
  if (a.name === 'MiMo Code')
    return a.channel === '小米 API' && /^xiaomi\/mimo-[\w.-]{1,80}$/.test(model)
  if (a.name === 'Kimi Code') return model.includes('/') && !model.startsWith('kimi-code/')
  if (a.name === 'Pi Agent Desktop' && model.startsWith('deepseek/'))
    return !!(a.modelQuotas?.find((m) => m.model === model)?.nativeApi ?? a.nativeApi)
  return a.name === 'Qwen Code' && /\((openai(?:-responses)?|anthropic|gemini|vertex-ai)\)$/i.test(model)
}
export function openCodeFree(model: string) {
  return /^opencode\/[^/]+-free$/.test(model)
}
// One current record per source within the latest account. Never revive an older
// positive balance when the latest update says that the source is exhausted.
export function preferredQuota(
  history: Quota[],
  name: Name,
  priority?: Priority,
  excludeFree = false,
  policy: BudgetPolicy = '免费优先',
  model?: string,
) {
  const rows = history.filter((q) => q.name === name && (!q.model || q.model === model))
  const first = rows[0]
  if (!first || !Number.isFinite(sourceRank(first.source)) || first.source === 'API Key') return first
  const latest = new Map<string, Quota>()
  for (const q of rows) {
    if (q.account !== first.account || q.source === 'API Key' || !Number.isFinite(sourceRank(q.source)))
      break
    const key = JSON.stringify([q.source, q.plan || '', q.model || ''])
    if (!latest.has(key)) latest.set(key, q)
  }
  return (
    [...latest.values()]
      .filter((q) => validQuota(q) && (!excludeFree || q.source !== '免费积分'))
      .sort(
        (a, b) =>
          Number(b.source === priority) - Number(a.source === priority) ||
          compareFunds(policy, quotaOrder(a), quotaOrder(b)) ||
          (policy === '免费优先'
            ? sourceRank(a.source) - sourceRank(b.source)
            : orderSource(policy, a.source) - orderSource(policy, b.source)),
      )[0] || (excludeFree ? undefined : first)
  )
}
export function billing(a: AgentView, model: string, prefs: Preferences) {
  if (!a.custom && a.unavailableModels?.includes(model)) return '当前套餐不支持此型号'
  if (a.name === 'Claude Code' && a.channel === 'DeepSeek API' && !nativeApiModel(a, model))
    return '请重新选择 DeepSeek 模型'
  const { quota: q, nonFreeQuota } = modelSource(a, model)
  if (!a.custom && a.name === 'WorkBuddy' && model === 'hy4flash-free' && q?.source !== 'API Key')
    return '免费积分'
  if (nativeApiModel(a, model)) {
    if (!prefs.allowApi) return '请在设置中启用原生 API 额度'
    if (q?.source === 'API Key' && !validQuota(q)) return 'API 额度已失效，请更新额度'
    return 'API Key'
  }
  if (q?.source === 'API Key')
    return prefs.allowApi && apiEligible(a, model) ? 'API Key' : 'API 未启用或额度无效'
  // Only OpenCode's explicit -free models can be attributed to free credits.
  // A selected provider model may use its own subscription or native billing.
  if (a.name === 'OpenCode' && !a.custom && model && !model.startsWith('demo-')) {
    if (openCodeFree(model)) return '免费积分'
    if (q?.source === '免费积分') {
      const alt = nonFreeQuota
      return validQuota(alt) && alt?.source && alt.source !== 'API Key' ? alt.source : '原生默认'
    }
  }
  if (a.name === 'MiniMax Code' && !a.custom && a.channel === 'OAuth Token Plan' && !q?.native)
    return '订阅额度'
  if (a.name === 'Kimi Code' && !a.custom && model.startsWith('kimi-code/')) return '订阅额度'
  if (validQuota(q) && Number.isFinite(sourceRank(q?.source))) return q!.source!
  return '原生默认'
}
export function billingLabel(source: string) {
  return source === '原生默认' ? '原生计费 · 可能收费' : source === 'API Key' ? 'API 额度' : source
}
export function autoJob(t: Thread, a: AgentView, prefs: Preferences) {
  return { id: t.id, model: t.model, automatic: t.name, source: billing(a, t.model, prefs) }
}
export function recentModelFailure(a: AgentView, id: string) {
  const last = a.modelChecks?.[id]
  return last?.ok === false && last.at > Date.now() - 30 * 60 * 1000
}
export function quotaOrder(q: Quota) {
  return {
    source: q.source === 'API Key' && !q.native ? '自费 API' : q.source,
    expires: q.expires ?? expiration(q),
    reset: resetTime(q),
  }
}
export function ranked(agents: AgentView[], allowApi = false, current?: Name) {
  const cost = (a: AgentView) =>
    !a.policy || a.policy === '免费优先'
      ? sourceRank(a.quota?.source)
      : orderSource(a.policy, a.quota?.source)
  return agents
    .filter(
      (a) =>
        a.ready &&
        !a.launcherOnly &&
        !a.regionRestricted &&
        !recentModelFailure(a, a.preview?.model ?? '') &&
        !a.unavailableModels?.includes(a.preview?.model ?? '') &&
        a.auth !== '需登录' &&
        (!a.preview?.model ||
          !nativeApiModel(a, a.preview.model) ||
          (allowApi && apiEligible(a, a.preview.model))) &&
        !a.busy &&
        !a.error &&
        validQuota(a.quota) &&
        (a.quota?.source === 'API Key' ? allowApi && apiEligible(a) : Number.isFinite(cost(a))),
    )
    .sort(
      (a, b) =>
        (a.policy === '到期与成本优先' || a.policy === '临期优先'
          ? compareFunds(a.policy, quotaOrder(a.quota!), quotaOrder(b.quota!))
          : cost(a) - cost(b) || compareDeadline(quotaOrder(a.quota!), quotaOrder(b.quota!))) ||
        compareRemaining(a.quota!, b.quota!) ||
        Number(b.name === current) - Number(a.name === current) ||
        (a.last || 0) - (b.last || 0),
    )
}
export function recommend(agents: AgentView[], _idle: number, allowApi = false, current?: Name) {
  return ranked(agents, allowApi, current)[0]
}

export function tokenWindows(threads: Thread[], now = new Date(), agent?: Name) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const week = new Date(day)
  week.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  const month = new Date(now.getFullYear(), now.getMonth(), 1)
  const visits = threads.flatMap((t) =>
    t.items.filter(
      (i) => i.kind === 'usage' && i.tokens != null && (!agent || (i.agent || t.name) === agent),
    ),
  )
  return [day, week, month].map((start) => {
    const matches = visits.filter((i) => i.at >= start.getTime() && i.at <= now.getTime())
    return matches.length ? matches.reduce((total, i) => total + (i.tokens ?? 0), 0) : undefined
  })
}

export function contextExcerpt(items: Item[]) {
  const entries: string[] = []
  let remaining = 16000
  for (const i of [...items].reverse()) {
    if (!['answer', 'user'].includes(i.kind) || !i.value.trim()) continue
    const label = i.kind === 'user' ? '用户' : i.agent || '助手'
    const text = label + ' · ' + i.value.slice(0, Math.min(4000, remaining))
    entries.unshift(text)
    remaining -= text.length
    if (remaining <= 0 || entries.length >= 16) break
  }
  return entries.join('\n\n')
}
