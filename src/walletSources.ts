import cp from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs, { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nativeEnv, type Adapter, type Name } from './adapters.ts'
import type { Balance, NativeRead } from './budget.ts'

type Row = Record<string, unknown>
const obj = (x: unknown): Row => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Row) : {})
const num = (x: unknown) => {
  const v = typeof x === 'string' && /^-?\d+(?:\.\d+)?$/.test(x) ? Number(x) : x
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}
function timestamp(x: unknown) {
  const v = num(x)
  const time =
    v === undefined
      ? typeof x === 'string' && /^\d{4}-\d\d-\d\dT/.test(x)
        ? Date.parse(x)
        : NaN
      : v < 1e11
        ? v * 1000
        : v
  return Number.isFinite(time) && time > 1e12 && time < 1e14 ? time : undefined
}
const token = (x: unknown) =>
  typeof x === 'string' && x.length <= 16384 && /^[\w.~+/=-]+$/.test(x) ? x : undefined
const base = (name: Name, at: number) => ({ name, at, origin: 'native' as const })

// Open Platform balance is separate from Kimi Code membership. Cash and vouchers
// already contribute to available_balance, so dispatch only uses the latter.
export function moonshotBalances(data: unknown, at = Date.now()): Balance[] {
  const raw = obj(data),
    wallet = obj(raw.data),
    available = num(wallet.available_balance)
  if (raw.code !== 0 || available === undefined) return []
  const common = {
    ...base('Kimi Code', at),
    modelPrefix: 'moonshot-cn/',
    unit: 'CNY',
    source: 'API Key',
  }
  const rows: Balance[] = [{ ...common, plan: 'Moonshot 可用余额', left: Math.max(0, available) }]
  const voucher = num(wallet.voucher_balance),
    cash = num(wallet.cash_balance)
  if (voucher !== undefined && voucher > 0) {
    rows.push({ ...common, displayOnly: true, source: '活动赠送', left: voucher, plan: '其中代金券' })
    if (cash !== undefined && cash >= 0)
      rows.push({ ...common, displayOnly: true, left: cash, plan: '其中现金' })
  }
  return rows
}

export function kimiMemberBalances(data: unknown, at = Date.now()): Balance[] {
  const raw = obj(data)
  const rows: Balance[] = []
  function add(detail: Row, plan: string) {
    const total = num(detail.limit),
      used = num(detail.used)
    const left =
      num(detail.remaining) ?? (total != null && used != null && used >= 0 ? total - used : undefined)
    if (left == null || total == null || total <= 0 || left < 0 || left > total) return
    rows.push({
      ...base('Kimi Code', at),
      modelPrefix: 'kimi-code/',
      plan,
      source: '订阅额度',
      unit: '%',
      left: (left / total) * 100,
      total: 100,
      reset: timestamp(detail.resetTime ?? detail.reset_time),
    })
  }
  add(obj(raw.usage), 'Kimi Code 会员')
  for (const item of Array.isArray(raw.limits) ? raw.limits.slice(0, 8) : []) {
    const w = obj(obj(item).window),
      duration = num(w.duration),
      unit = String(w.timeUnit ?? w.time_unit ?? '')
    const label = /hour/i.test(unit)
      ? '小时'
      : /minute/i.test(unit)
        ? '分钟'
        : /day/i.test(unit)
          ? '天'
          : ''
    add(obj(obj(item).detail), 'Kimi Code ' + (duration && label ? duration + label : '用量窗口'))
  }
  return rows
}

export function minimaxBalances(state: unknown, raw: unknown, at = Date.now()): Balance[] {
  const right = obj(state),
    summary = obj(right.summary),
    account = obj(raw)
  const rows: Balance[] = []
  const common = base('MiniMax Code', at)
  if (obj(account.base_resp).status_code === 0) {
    const amounts = obj(account.op_credit_summary)
    const free = num(amounts.free_remaining_amount),
      paid = num(amounts.purchased_remaining_amount),
      available = num(amounts.total_remaining_amount)
    if (
      free != null &&
      paid != null &&
      free >= 0 &&
      paid >= 0 &&
      (available == null || Math.abs(available - free - paid) < 1e-6)
    ) {
      rows.push({ ...common, source: '免费积分', plan: 'MiniMax 赠送积分', unit: '积分', left: free })
      rows.push({ ...common, source: '付费余额', plan: 'MiniMax 购买积分', unit: '积分', left: paid })
    } else if (available != null && available >= 0)
      rows.push({ ...common, source: '未知', plan: 'MiniMax 积分余额', unit: '积分', left: available })
  }
  if (right.hasTokenPlan === true) {
    const expires = timestamp(summary.expiresAtMs)
    for (const [id, label] of [
      ['fiveHour', '5 小时'],
      ['weekly', '每周'],
    ]) {
      const window = obj(obj(right.quota)[id]),
        left = num(window.remainingPercent)
      if (left == null || left < 0 || left > 100 || window.unlimited === true) continue
      rows.push({
        ...common,
        source: '订阅额度',
        plan: 'Token Plan ' + label,
        unit: '%',
        left,
        total: 100,
        reset: timestamp(window.resetAtMs),
        expires,
      })
    }
    if (expires && !rows.some((b) => b.source === '订阅额度'))
      rows.push({
        ...common,
        source: '订阅额度',
        plan: 'Token Plan',
        unit: '%',
        expires,
        displayOnly: true,
      })
  }
  return rows
}

// A fixed, trusted per-user CLI configuration, never a project or a caller's path.
async function local(...parts: string[]) {
  const p = join(homedir(), ...parts)
  if ((await stat(p)).size > 512000) throw Error()
  return readFile(p, 'utf8')
}
async function bounded(response: Response) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw Error()
  }
  if (!response.body) throw Error()
  const r = response.body.getReader(),
    parts: Uint8Array[] = []
  try {
    let size = 0
    for (;;) {
      const { done, value } = await r.read()
      if (done) break
      size += value.length
      if (size > 1024 * 1024) throw Error()
      parts.push(value)
    }
    return Buffer.concat(parts).toString('utf8')
  } finally {
    await r.cancel().catch(() => {})
  }
}
async function kimi(signal: AbortSignal): Promise<NativeRead> {
  const name = 'Kimi Code'
  const config = await local('.kimi-code', 'config.toml')
  // This CLI writes one-line strings. Reject substitutions and other providers.
  const sections = config.split(/\r?\n(?=\[)/)
  const section = sections.find((x) => x.startsWith('[providers.moonshot-cn]')) ?? ''
  const endpoint = section.match(
    /^base_url\s*=\s*["'](https:\/\/api\.moonshot\.cn\/v1\/?)["']\s*$/m,
  )?.[1]
  const key = endpoint && token(section.match(/^api_key\s*=\s*["']([^"']+)["']\s*$/m)?.[1])
  const member = sections.find((x) => x.startsWith('[providers."managed:kimi-code"]')) ?? ''
  const secret = /^base_url\s*=\s*["']https:\/\/api\.kimi\.com\/coding\/v1\/?["']\s*$/m.test(member)
    ? await local('.kimi-code', 'credentials', 'kimi-code.json')
        .then((x) => token(obj(JSON.parse(x)).access_token))
        .catch(() => undefined)
    : undefined
  async function query(uri: string, credential: string) {
    const r = await fetch(uri, {
      headers: { Authorization: 'Bearer ' + credential, Accept: 'application/json' },
      signal,
      redirect: 'error',
    })
    return JSON.parse(await bounded(r))
  }
  const [api, plan] = await Promise.all([
    key
      ? query('https://api.moonshot.cn/v1/users/me/balance', key)
          .then((data) => moonshotBalances(data))
          .catch(() => [])
      : [],
    secret
      ? query('https://api.kimi.com/coding/v1/usages', secret)
          .then((data) => kimiMemberBalances(data))
          .catch(() => [])
      : [],
  ])
  return {
    name,
    balances: [...api, ...plan],
    unreadSources: [
      ...(key && !api.length ? ['API Key', '活动赠送'] : []),
      ...(secret && !plan.length ? ['订阅额度'] : []),
    ],
    status: [
      api.length ? '已同步 Moonshot API 余额' : 'API 余额未返回',
      plan.length ? '已同步会员额度' : '会员额度未返回',
    ].join(' · '),
  }
}

// Official @minimax-ai/code 0.8.8 account SDK bundled with Ritacode. The CLI
// resolves the personal group and applies its own native authentication. Do not
// reimplement signatures, use browser data, or load a user-selected module.
const sdkDigest = '96c45b985e9a6ee3d94ef22c29d1f74af0dd3b4ea008ec6d021b902b05c39a68'
const membershipURL = 'https://agent.minimaxi.com/matrix/api/v1/commerce/get_membership_info'
const allowed = new Map([
  ['https://agent.minimaxi.com/v1/api/user/info', 'GET'],
  ['https://agent.minimaxi.com/matrix/api/v1/user/get_user_extra_info', 'POST'],
  [membershipURL, 'POST'],
  ['https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains', 'GET'],
])
export function minimaxUnavailableModels(data: unknown): string[] {
  const account = obj(data)
  if (obj(account.base_resp).status_code !== 0) return []
  return Object.entries(obj(account.model_display))
    .filter(
      ([id, v]) => /^minimax\/[A-Za-z0-9._+-]{1,90}$/.test(id) && obj(v).access_state === 'upgrade',
    )
    .map(([id]) => id)
}
async function miniMax(a: Adapter, signal: AbortSignal): Promise<NativeRead> {
  const name = 'MiniMax Code'
  if (
    !/[\\/]native[\\/]node_modules[\\/]@minimax-ai[\\/]code[\\/]cli\.js$/i.test(a.entry) ||
    a.version !== '0.8.8'
  )
    return { name, status: '当前 CLI 版本未适配额度查询', balances: [] }
  const sdk = join(dirname(a.entry), 'chunks', 'chunk-4FC4RJSV.js')
  if (
    createHash('sha256')
      .update(await readFile(sdk))
      .digest('hex') !== sdkDigest
  )
    throw Error()
  const auth = async (file: string) =>
    obj(JSON.parse(await local('.minimax', 'auth', 'prod', 'cn', 'mcode-public', file)))
  const state = await auth('auth-state.json')
  if (
    state.status !== 'authenticated' ||
    state.region !== 'cn' ||
    state.buildEnv !== 'prod' ||
    state.storeKind !== 'file'
  )
    throw Error()
  const records = Object.values(obj((await auth('auth.json')).records))
    .map(obj)
    .filter(
      (r) =>
        r.clientId === state.clientId &&
        r.generation === state.generation &&
        r.expiresAtMs === state.expiresAtMs,
    )
  const accessToken = records.length === 1 && token(records[0].accessToken)
  if (!accessToken || (num(state.expiresAtMs) ?? 0) <= Date.now())
    return { name, status: '请先在 MiniMax Code 更新登录', balances: [] }
  const { oa: Client } = await import(pathToFileURL(sdk).href)
  let membership: unknown
  const client = new Client({
    region: 'cn',
    buildEnv: 'prod',
    timeoutMs: 6500,
    authContextGetter: () => ({ accessToken }),
    fetchImpl: async (uri: string, init: RequestInit) => {
      const url = new URL(uri),
        path = url.origin + url.pathname
      if (url.username || url.password || !allowed.has(path) || allowed.get(path) !== init.method)
        throw Error()
      const r = await fetch(url, { ...init, signal, redirect: 'error' })
      const text = await bounded(r)
      if (path === membershipURL) membership = JSON.parse(text)
      return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const info = await client.getTokenPlanAccountStatus(signal)
  const balances = minimaxBalances(info, membership)
  return {
    name,
    balances,
    unavailableModels: minimaxUnavailableModels(membership),
    unreadSources: [
      ...(!balances.some((b) => b.unit === '积分') ? ['免费积分', '付费余额', '未知'] : []),
      ...(info.hasTokenPlan !== false && !balances.some((b) => b.source === '订阅额度' && b.left != null)
        ? ['订阅额度']
        : []),
    ],
    status: balances.length
      ? info.hasTokenPlan === false
        ? '已同步积分 · 当前无 Token Plan'
        : info.quotaState === 'available'
          ? '已同步积分及订阅'
          : '已同步积分 · 订阅用量未返回'
      : '原生账号未返回余额',
  }
}

function objectRows(items: unknown) {
  return Array.isArray(items) ? items.slice(0, 128).map(obj) : []
}
export function stepCredits(data: unknown, at = Date.now()): Balance[] {
  const account = obj(data),
    summary = obj(account.total)
  const left = num(summary.credit_residual),
    total = num(summary.credit_total)
  if (left == null || total == null || left < 0 || total <= 0 || left > total) return []
  const common = { ...base('StepCode', at), source: '活动赠送', unit: '积分', plan: 'StepCode 活动积分' }
  const grants: Balance[] = []
  for (const grant of objectRows(account.grants)) {
    const available = num(grant.credit_residual),
      limit = num(grant.credit_total),
      expires = timestamp(grant.expire_at)
    if (grant.usable_now !== true || available == null || available <= 0 || (expires && expires <= at))
      continue
    grants.push({
      ...common,
      left: available,
      total: limit && limit >= available ? limit : undefined,
      expires,
    })
  }
  // Keep individual expiry times only when the grant list reconciles with the account.
  if (grants.length && Math.abs(grants.reduce((sum, b) => sum + b.left!, 0) - left) < 1e-6)
    return grants.sort((a, b) => (a.expires ?? Infinity) - (b.expires ?? Infinity))
  return [{ ...common, left, total }]
}
export function stepPlan(data: unknown, at = Date.now()): Balance[] {
  const raw = obj(data),
    quota = obj(raw.quota),
    subscription = obj(obj(raw.plan).subscription)
  if (quota.state !== 'known' || quota.reason === 'no_active_subscription') return []
  const rows: Balance[] = []
  const common = { ...base('StepCode', at), source: '订阅额度' }
  const expiry = timestamp(subscription.expires_at_ms)
  for (const w of objectRows(quota.windows)) {
    const used = num(w.used_percent),
      remaining = num(w.remaining),
      total = num(w.total)
    const left =
      remaining != null && total != null && total > 0
        ? (remaining / total) * 100
        : used != null
          ? 100 - used
          : undefined
    if (left == null || left < 0 || left > 100) continue
    const name = String(w.name ?? w.type ?? '')
    const label = /five_hour|5[ _-]*h/i.test(name)
      ? '5 小时'
      : /week|7[ _-]*d/i.test(name)
        ? '每周'
        : '用量窗口'
    rows.push({
      ...common,
      unit: '%',
      plan: 'Step Plan ' + label,
      left,
      total: 100,
      reset: timestamp(w.resets_at_ms),
      expires: expiry,
    })
  }
  for (const b of objectRows(quota.credit_buckets)) {
    const total = num(b.total),
      left = num(b.remaining),
      used = num(b.used_percent)
    const known = total != null && total > 0 && left != null && left >= 0 && left <= total
    if (!known && (used == null || used < 0 || used > 100)) continue
    const source = b.type === 'subscription' ? '订阅额度' : b.type === 'topup' ? '付费余额' : '未知'
    rows.push({
      ...common,
      source,
      plan:
        b.type === 'subscription'
          ? 'Step Plan 订阅积分'
          : b.type === 'topup'
            ? 'Step Plan 加油包'
            : 'Step Plan 积分',
      unit: known ? '积分' : '%',
      left: known ? left : 100 - used!,
      total: known ? total : 100,
      reset: timestamp(b.resets_at_ms),
      expires: timestamp(b.expires_at_ms) ?? (b.type === 'subscription' ? expiry : undefined),
    })
  }
  if (!rows.length && expiry)
    rows.push({ ...common, unit: '积分', plan: 'Step Plan', expires: expiry, displayOnly: true })
  return rows
}
async function step(signal: AbortSignal): Promise<NativeRead> {
  const name = 'StepCode'
  const session = obj(obj(JSON.parse(await local('.stepcode', 'auth.json'))).step)
  const profile = session.profile
  if (!['step_plan', 'step_plan_oversea', 'platform_cn', 'platform_oversea'].includes(String(profile)))
    throw Error()
  const oversea = profile === 'step_plan_oversea' || profile === 'platform_oversea'
  const api = oversea ? 'https://api.stepfun.ai' : 'https://api.stepfun.com'
  const platform = oversea ? 'https://platform.stepfun.ai' : 'https://platform.stepfun.com'
  const plan = profile === 'step_plan' || profile === 'step_plan_oversea'
  const access = plan ? token(session.access) : token(session.key)
  async function getPlan() {
    // Step CLI represents non-expiring API credentials with MAX_SAFE_INTEGER.
    if (
      !access ||
      (plan &&
        session.expires !== Number.MAX_SAFE_INTEGER &&
        (timestamp(session.expires) ?? 0) <= Date.now())
    )
      throw Error()
    const uri = api + (plan ? '/step_plan/v1/usage' : '/v1/accounts')
    const res = await fetch(uri, {
      signal,
      headers: { Authorization: 'Bearer ' + access },
      redirect: 'error',
    })
    return obj(JSON.parse(await bounded(res)))
  }
  if (!plan) {
    const amount = num((await getPlan()).balance)
    if (amount == null) throw Error()
    return {
      name,
      balances: [
        {
          ...base(name, Date.now()),
          unit: oversea ? 'USD' : 'CNY',
          source: 'API Key',
          left: Math.max(0, amount),
          plan: 'StepFun 按量账户',
        },
      ],
      status: '已同步 API 余额',
    }
  }
  let creditStatus = '活动积分未返回'
  async function grants() {
    // No refresh, password, browser cookie or login mutation. A short-lived
    // platform session is separate from the API token used above.
    const login = obj(JSON.parse(await local('.stepcode', 'step-login.json')))
    const credential = token(login.accessToken)
    if (!credential || login.profile !== profile) return []
    if ((timestamp(login.accessExpiresAt) ?? 0) <= Date.now()) {
      creditStatus = '活动积分授权已过期，请通过 Step CLI 重新登录'
      return []
    }
    const res = await fetch(platform + '/api/step.openapi.devcenter.Dashboard/ListMyCreditGrants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Oasis-Token': credential },
      body: '{}',
      redirect: 'error',
      signal,
    })
    return stepCredits(JSON.parse(await bounded(res)))
  }
  const [usage, campaign] = await Promise.all([
    getPlan().catch(() => undefined),
    grants().catch(() => []),
  ])
  const subscription = stepPlan(usage)
  const status = subscription.length
    ? '已同步 Step Plan'
    : obj(usage?.quota).reason === 'no_active_subscription'
      ? '当前无有效 Step Plan'
      : '订阅未返回'
  return {
    name,
    balances: [...campaign, ...subscription],
    unreadSources: [
      ...(!campaign.length ? ['活动赠送'] : []),
      ...(obj(usage?.quota).reason !== 'no_active_subscription' &&
      !subscription.some((b) => b.left != null)
        ? ['订阅额度']
        : []),
    ],
    status: status + ' · ' + (campaign.length ? '已同步活动积分' : creditStatus),
  }
}

export function qoderBalances(data: unknown, at = Date.now()): Balance[] {
  const payload = obj(data)
  const body = payload.data ? obj(payload.data) : payload
  const usage = body.qoderUsage ? obj(body.qoderUsage) : body
  const rows: Balance[] = []
  if (usage.usageType !== undefined && !/^credits?$/i.test(String(usage.usageType))) return []
  const trial = /^personal_(?:\w+_)?trial$/i.test(String(usage.userType))
  function add(item: unknown, plan: string, dedicated = false, personal = false) {
    const q = obj(item),
      total = num(q.total ?? q.cap),
      used = num(q.used)
    const remaining =
      num(q.remaining) ?? (total != null && used != null && used >= 0 ? total - used : undefined)
    if (remaining == null || remaining < 0 || (total != null && (total <= 0 || remaining > total)))
      return
    if (q.unit !== undefined && !/^credits?$/i.test(String(q.unit))) return
    // No evidence that an add-on, employer grant or specific package is free.
    // Package-restricted funds are informational until eligible models are known.
    const label = String(q.quotaType ?? q.type ?? (personal && trial ? 'free' : ''))
    const source = /^(?:free|gift)$/i.test(label)
      ? '免费积分'
      : /^(?:subscription|plan)$/i.test(label)
        ? '订阅额度'
        : /^(?:paid|purchased)$/i.test(label)
          ? '付费余额'
          : '未知'
    rows.push({
      ...base('千问办公', at),
      plan: q.available === false ? plan + '（当前不可用）' : plan,
      unit: '积分',
      source,
      left: remaining,
      total,
      // The plan's expiry does not apply to separately granted or purchased packs.
      expires: timestamp(q.expiresAt) ?? (personal ? timestamp(usage.expiresAt) : undefined),
      displayOnly: dedicated || q.available === false,
      ...(usage.isQuotaExceeded === true && remaining > 0 ? { stale: true } : {}),
    })
  }
  add(usage.userQuota, trial ? '个人试用额度' : '个人额度', false, true)
  add(usage.addOnQuota, '附加额度')
  add(usage.orgResourcePackage, '组织额度')
  for (const [i, p] of objectRows(usage.dedicatedResourcePackages).entries())
    add(p, '专属包 ' + (i + 1), true)
  return rows
}

// Qoder CN SDK getUsageInfo() speaks stream-json to the bundled CLI. The
// sole stdin frame is a control request. Do not use a prompt or TUI slash
// command, and never copy credentials out of the CLI's own login store.
async function qoderCliBalances(a: Adapter, signal: AbortSignal): Promise<Balance[]> {
  const c = a.cmd
  if (
    !c ||
    a.launcherOnly ||
    a.custom ||
    a.version === 'Demo' ||
    c.node ||
    c.exe !== a.entry ||
    c.args[0] !== '--acp' ||
    !/^D:[\\/]Apps[\\/]QwenWorkCN[\\/]\d+(?:\.\d+)+-\d+[\\/]resources[\\/]bin[\\/]qoderclicn\.exe$/i.test(
      c.exe,
    )
  )
    return []
  const actual = await fs.realpath(c.exe).catch(() => '')
  if (actual.toLowerCase() !== join(c.exe).toLowerCase() || signal.aborted) return []
  const id = randomUUID()
  const args = [
    '--print',
    '--output-format',
    'stream-json',
    '--input-format',
    'stream-json',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--disable-builtin-skills',
    '--setting-sources',
    '',
    '--tools',
    '',
    '--settings',
    '{"disableAllHooks":true}',
    '--permission-mode',
    'dont_ask',
    '--max-model-request-retries',
    '0',
  ]
  const out = await new Promise<string>((resolve) => {
    const child = cp.execFile(
      c.exe,
      args,
      {
        cwd: dirname(c.exe),
        env: nativeEnv(c),
        windowsHide: true,
        shell: false,
        signal,
        timeout: 9000,
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
      },
      (error, stdout) => resolve(error ? '' : stdout),
    )
    // execFile also reports early exits. Do not let EPIPE escape the child.
    child.stdin?.on('error', () => resolve(''))
    child.stdin?.end(
      JSON.stringify({
        type: 'control_request',
        request_id: id,
        request: { type: 'get_usage_info', subtype: 'get_usage_info' },
      }) + '\n',
    )
  })
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue
    const msg = obj(JSON.parse(line)),
      response = obj(msg.response)
    if (msg.type !== 'control_response' || response.request_id !== id) continue
    if (response.subtype !== 'success') return []
    const data = obj(response.response)
    if (data.usage_error || !data.usage) return []
    return qoderBalances(data.usage)
  }
  return []
}

async function qoder(a: Adapter, signal: AbortSignal): Promise<NativeRead> {
  const name = '千问办公'
  // Native Qoder CN job credentials and the usage monitor's dedicated OAuth
  // token only. Never decrypt desktop storage, or submit PATs to the usage API.
  const key = token(process.env.QODER_ENV_JOB_TOKEN) ?? token(process.env.QODER_USAGE_TOKEN)
  if (!key || !/^(?:jt|dt)-/.test(key)) {
    const balances = await qoderCliBalances(a, signal)
    return {
      name,
      balances,
      status: balances.length
        ? '已同步 Qoder CN 原生额度'
        : 'Qoder CN 未返回可核实额度，请检查 CLI 登录和连接',
    }
  }
  if (!/[\\/]qoderclicn\.exe$/i.test(a.entry))
    return { name, status: '未识别 Qoder CN 入口', balances: [] }
  const uri = 'https://openapi.qoder.com.cn/sash/api/v2/me/usage'
  const result = await fetch(uri, {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    signal,
    redirect: 'error',
  })
  const balances = qoderBalances(JSON.parse(await bounded(result)))
  return { name, balances, status: balances.length ? '已同步 Qoder CN 额度' : '用量服务未返回账户额度' }
}

// Website-only WorkBuddy response. Its optional CreditGroups describe the same
// credits as Packages. Use the split only when both totals reconcile.
export function workBuddyBalances(data: unknown, at = Date.now()): Balance[] {
  const root = obj(data)
  if (root.code !== undefined && num(root.code) !== 0) return []
  const payload = root.data ? obj(root.data) : root
  const common = { ...base('WorkBuddy', at), unit: '积分' }
  const kinds: Record<string, [string, string]> = {
    plan_base: ['套餐积分', payload.IsPaidUser === false ? '免费积分' : '订阅额度'],
    plan_bonus: ['套餐赠送', '活动赠送'],
    addon: ['购买积分', '付费余额'],
    benefit: ['平台赠送', '免费积分'],
  }
  function parse(row: Row): Balance | undefined {
    const total = num(row.CycleTotalCapacity),
      left = num(row.CycleRemainCapacity)
    if (total == null || left == null || total < 0 || left < 0) return
    const code = String(row.SubProductCode ?? '')
    const kind = String(
      row.Kind ?? (/bonus_pack/i.test(code) || row.PackageCode === rewardCode ? 'benefit' : ''),
    )
    const [plan, source] = Object.hasOwn(kinds, kind) ? kinds[kind] : ['账户积分', '未知']
    const end = workBuddyEnd(row.CycleEndTime)
    return {
      ...common,
      source,
      plan,
      left,
      total,
      expires: workBuddyEnd(row.ExpireTime ?? row.ExpiredTime) ?? (kind === 'benefit' ? end : undefined),
      reset: kind === 'benefit' ? undefined : end,
    }
  }
  if (!Array.isArray(payload.Packages) || payload.Packages.length > 128) return []
  const packs = objectRows(payload.Packages).filter(
    (p) => String(p.CapacityUnit).toLowerCase() === 'credits',
  )
  if (!packs.length) return []
  const rows: Balance[] = []
  for (const pack of packs) {
    const item = parse(pack)
    if (!item) return []
    // A numeric 0/0 is a verified exhausted wallet. Missing rows, malformed
    // responses and failed authentication remain unknown.
    rows.push(item)
  }
  const groups = objectRows(payload.CreditGroups)
    .filter((g) => !g.CapacityUnit || g.CapacityUnit === 'credits')
    .map((g) => parse(g))
    // Empty model-specific placeholders must not invalidate a reconciled
    // breakdown. Non-zero unrecognized entitlements still require fallback.
    .filter(
      (g) => !(g && (g.source === '未知' || g.plan === '套餐赠送') && g.total === 0 && g.left === 0),
    )
  if (
    groups.length &&
    groups.every((x): x is Balance => !!x && x.source !== '未知') &&
    (['left', 'total'] as const).every(
      (key) =>
        Math.abs(groups.reduce((n, g) => n + g[key]!, 0) - rows.reduce((n, g) => n + g[key]!, 0)) < 1e-6,
    )
  )
    return groups
  return rows
}

// Public package identifiers sent by the WorkBuddy plans page. No account IDs.
// See github.com/steipete/CodexBar/blob/main/docs/workbuddy.md for the schema.
const rewardCode = 'TCACA_code_007_nzdH5h4Nl0'
const freeCodes = [
  'TCACA_code_001_PqouKr6QWV',
  'TCACA_code_008_cfWoLwvjU4',
  'TCACA_code_035_ArVxJcGDsm',
  'TCACA_code_006_DbXS0lrypC',
  'TCACA_code_039_KRcQj7wUat',
  'TCACA_code_040_mi9rCYg46x',
  rewardCode,
  'TCACA_code_028_NtpWi0jzXs',
  'TCACA_code_037_WxOD3MpI2o',
  'TCACA_code_029_6wCGEWquYy',
  'TCACA_code_030_BjSt89qTvr',
]
const paidCodes = [
  'TCACA_code_002_AkiJS3ZHF5',
  'TCACA_code_005_maRGyrHhw1',
  'TCACA_code_003_FAnt7lcmRT',
  'TCACA_code_023_4xbGhMrE6q',
  'TCACA_code_026_BaESVICNoi',
  'TCACA_code_027_0FCGVA6vSa',
  'TCACA_code_009_0XmEQc2xOf',
  'TCACA_code_038_OhvqZtiPKr',
  'TCACA_code_036_lupO5WgNdG',
]

function workBuddyEnd(raw: unknown) {
  // The website's unzoned cycle ends include the final second in UTC+8.
  if (typeof raw === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(raw)) {
    const t = Date.parse(raw.replace(' ', 'T') + '+08:00')
    return Number.isFinite(t) ? t + 1000 : undefined
  }
  return timestamp(raw)
}
function workBuddyDetails(rows: Balance[], free: Row[], paid: Row[], at: number): Balance[] {
  const grants: Balance[] = []
  const resets = new Set<number>()
  const freeResets = new Set<number>()
  for (const entry of [...paid, ...free]) {
    const expires = workBuddyEnd(entry.CycleEndTime)
    const left = num(entry.CycleCapacityRemainPrecise) ?? num(entry.CycleCapacityRemain)
    if (
      entry.CapacityUnit !== 'credits' ||
      !expires ||
      expires <= at ||
      left == null ||
      left <= 0 ||
      num(entry.Status) === 3
    )
      continue
    const total =
      num(entry.CycleCapacitySizePrecise) ??
      num(entry.CycleCapacitySize) ??
      num(entry.CycleTotalCapacity) ??
      num(entry.CycleCapacity)
    if (entry.PackageCode === rewardCode || /bonus_pack/i.test(String(entry.SubProductCode))) {
      grants.push({
        ...base('WorkBuddy', at),
        unit: '积分',
        plan: '平台赠送',
        source: '免费积分',
        left,
        total,
        expires,
      })
    } else if (paid.includes(entry)) resets.add(expires)
    else if (
      total != null &&
      rows.some((r) => r.plan === '套餐积分' && r.total === total && r.left === left)
    )
      freeResets.add(expires)
  }
  const candidates = resets.size ? resets : freeResets
  if (candidates.size === 1) {
    const [reset] = candidates
    rows = rows.map((r) => (r.plan === '套餐积分' && r.reset == null ? { ...r, reset } : r))
  }
  if (!grants.length) return rows
  // Do not add the listings to the summary. Only replace matching reward
  // balances, leaving a reconciled remainder if the API returns fewer grants.
  const selected = rows.filter((b) => b.plan === '平台赠送')
  if (!selected.length && rows.length === 1 && rows[0].source === '未知') selected.push(rows[0])
  if (!selected.length) return rows
  const left = selected.reduce((n, b) => n + b.left!, 0),
    total = selected.reduce((n, b) => n + (b.total ?? 0), 0)
  const detail = grants.reduce((n, b) => n + b.left!, 0)
  if (detail > left + 1e-6) return rows
  const rest = rows.filter((b) => !selected.includes(b))
  const allocated = grants.every((g) => g.total != null)
    ? grants.reduce((n, b) => n + b.total!, 0)
    : undefined
  if (left - detail > 1e-6) {
    rest.push({
      ...selected[0],
      left: Number((left - detail).toFixed(8)),
      total: allocated != null && allocated <= total ? total - allocated : undefined,
    })
  }
  return [...grants.sort((a, b) => a.expires! - b.expires!), ...rest]
}

export async function workBuddyUsage(request: typeof fetch): Promise<NativeRead> {
  const name = 'WorkBuddy'
  const origin = 'https://www.workbuddy.cn'
  // The first request may also initialize the website's network session.
  // Give the two independent package lists a fresh, bounded time budget.
  let signal = AbortSignal.timeout(18000)
  let reason = '暂时无法读取官网积分'
  let loginRequired = false
  async function post(route: 'summary' | 'paid-packages' | 'free-packages', body: Row) {
    const response = await request(origin + '/billing/meter/get-user-resource-' + route, {
      method: 'POST',
      signal,
      credentials: 'include',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Origin: origin,
        Referer: origin + '/profile/plans-usage',
      },
      body: JSON.stringify(body),
    })
    if (route === 'summary') {
      if (response.status === 401 || response.status === 403) {
        reason = '请在官网用量页登录 WorkBuddy'
        loginRequired = true
      }
      if (response.status === 429) reason = '官网查询频繁，请稍后再试'
    }
    const result = obj(JSON.parse(await bounded(response)))
    if (result.code != null && num(result.code) !== 0) throw Error()
    return obj(result.data)
  }
  async function list(free: boolean): Promise<Row[]> {
    const result: Row[] = []
    for (let page = 1; page <= 3; page++) {
      const data = await post(free ? 'free-packages' : 'paid-packages', {
        PageNumber: page,
        PageSize: 100,
        PackageCodes: free ? freeCodes : paidCodes,
        Status: [0, 3],
      })
      const chunk = objectRows(data.Accounts)
      result.push(...chunk)
      if (chunk.length < 100 || result.length >= (num(data.TotalCount) ?? Infinity)) break
    }
    return result
  }
  try {
    const data = await post('summary', {}),
      at = Date.now()
    const summary = workBuddyBalances(data, at)
    if (!summary.length) return { name, status: '官网未返回积分', balances: [] }
    signal = AbortSignal.timeout(10000)
    const [free, paid] = await Promise.all([list(true).catch(() => []), list(false).catch(() => [])])
    const balances = workBuddyDetails(summary, free, paid, at)
    return {
      name,
      status: balances.some((b) => b.expires || b.reset)
        ? '已同步官网额度和期限'
        : '已同步官网额度 · 未返回期限',
      balances,
    }
  } catch {
    return {
      name,
      status: signal.aborted ? '官网查询超时' : reason,
      balances: [],
      loginRequired,
      ...(signal.aborted && { timedOut: true }),
    }
  }
}

const hints: Partial<Record<Name, string>> = {
  WorkBuddy: '原生 CLI 仅报告单次消耗，余额见套餐与用量',
  豆包工作: '使用桌面额度监测',
}

export async function walletSources(adapters: Adapter[]): Promise<NativeRead[]> {
  const supported = adapters.filter(
    (a) =>
      !a.custom &&
      a.version !== 'Demo' &&
      a.installed &&
      (a.name === '千问办公' ||
        a.name === 'Kimi Code' ||
        a.name === 'StepCode' ||
        a.name === 'MiniMax Code' ||
        Object.hasOwn(hints, a.name)),
  )
  const unique = new Map(supported.map((a) => [a.name, a]))
  return Promise.all(
    Array.from(unique.values(), async (a) => {
      const name = a.name
      if (hints[name]) return { name, status: hints[name]!, balances: [] }
      const signal = AbortSignal.timeout(9500)
      try {
        if (name === '千问办公') return await qoder(a, signal)
        return await (name === 'Kimi Code'
          ? kimi(signal)
          : name === 'StepCode'
            ? step(signal)
            : miniMax(a, signal))
      } catch {
        // SDK errors can contain URLs, headers, or provider account data.
        return {
          name,
          status: signal.aborted ? '查询超时' : '未能读取原生额度，检查 CLI 登录',
          ...(signal.aborted && { timedOut: true }),
          balances: [],
        }
      }
    }),
  )
}
