import { desktopPath } from './windowsInstalls.ts'
import cp from 'node:child_process'
import { nativeMiMoKey } from './mimoProfile.ts'
import { dirname, join, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { nativeEnv, type Adapter, type Name } from './adapters.ts'
import { claudeDeepSeekKey, officialClaudeCommand } from './claudeModels.ts'
import { qwenQuota } from './qwenQuota.ts'
import { zcodeQuota } from './zcodeQuota.ts'
import type { Balance, NativeRead } from './budget.ts'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const nonnegative = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
const percent = (n: unknown): n is number => nonnegative(n) && n <= 100
const rounded = (n: number) => Math.round(n * 1e6) / 1e6
const reset = (t: unknown) => {
  if (typeof t !== 'string' || !/^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/.test(t)) return
  const n = Date.parse(t)
  if (Number.isFinite(n) && n > 0) return n
}
const rows = (name: Name, status: string, balances: Balance[] = []): NativeRead => ({
  name,
  status,
  balances,
})
const names: Name[] = [
  'GitHub Copilot',
  'Claude Code',
  'DSH',
  'Pi Agent Desktop',
  'MiMo Code',
  'OpenCode',
  'Qwen Code',
  'ZCode',
]
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const local = () => process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local')
const npm = () => join(process.env.APPDATA || join(homedir(), 'AppData/Roaming'), 'npm/node_modules')
function official(a: Adapter) {
  const c = a.cmd
  if (!c || a.launcherOnly || a.custom || a.version === 'Demo' || !isAbsolute(a.entry)) return false
  if (a.name === 'DSH')
    return c.node && same(join(c.exe), desktopPath('DSH')) && c.exe === a.entry
  if (a.name === 'Pi Agent Desktop')
    return (
      c.rpc === 'pi' &&
      !c.node &&
      c.args[0] === a.entry &&
      same(c.exe, join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs/node.exe')) &&
      same(a.entry, join(npm(), '@earendil-works/pi-coding-agent/dist/bundle/cli.js'))
    )
  if (c.exe !== a.entry || c.node) return false
  if (a.name === 'MiMo Code')
    return same(c.exe, join(npm(), '@mimo-ai/cli/vendor/mimo.exe')) && c.args[0] === 'acp'
  if (a.name === 'OpenCode')
    return (
      same(c.exe, join(desktopPath('OpenCode'),'../resources/opencode-cli.exe')) &&
      c.args[0] === 'acp'
    )
  if (a.name === 'GitHub Copilot')
    return same(c.exe, join(local(), 'GitHubCopilotCLI/copilot.exe')) && c.args[0] === '--acp'
  if (a.name === 'Claude Code') return officialClaudeCommand(c)
  return false
}

// A dedicated SDK control channel, never a model prompt or an interactive slash command.
// Copilot uses framed JSON-RPC, Claude uses stream-json and skips local transcript scans.
function rpc(a: Adapter): Promise<Json> {
  const gh = a.name === 'GitHub Copilot'
  const c = a.cmd!
  const args = gh
    ? ['--headless', '--no-auto-update', '--stdio']
    : [
        '-p',
        '--verbose',
        '--output-format',
        'stream-json',
        '--input-format',
        'stream-json',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--permission-mode',
        'dontAsk',
        '--tools',
        '',
        '--setting-sources',
        '',
        '--settings',
        '{"disableAllHooks":true}',
      ]
  return new Promise((resolve, reject) => {
    const p = cp.spawn(c.exe, args, {
      cwd: dirname(c.exe),
      env: { ...nativeEnv(c), DISABLE_AUTOUPDATER: '1' },
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let done = false,
      expectedId = 1,
      bytes = 0
    let quota: Json | undefined
    let data: Buffer = Buffer.alloc(0)
    const timeout = setTimeout(() => finish(), 14000)
    function finish(result = quota) {
      if (done) return
      done = true
      clearTimeout(timeout)
      if (!p.stdin.writableEnded) p.stdin.end()
      if (p.exitCode === null && !p.killed) p.kill()
      if (result) resolve(result)
      else reject(Error('额度读取失败'))
    }
    const send = (v: Json) => {
      const text = JSON.stringify(v)
      p.stdin.write(gh ? 'Content-Length: ' + Buffer.byteLength(text) + '\r\n\r\n' + text : text + '\n')
    }
    p.on('error', () => finish())
    p.stdin.on('error', () => finish())
    p.stdout.on('error', () => finish())
    p.on('close', () => finish())
    p.stdout.on('data', (chunk: Buffer) => {
      if (done) return
      bytes += chunk.length
      if (bytes > 256 * 1024) return finish()
      data = Buffer.concat([data, chunk])
      try {
        while (!done) {
          const end = data.indexOf(gh ? '\r\n\r\n' : '\n')
          if (end < 0) return
          let text = data.subarray(0, end).toString('utf8')
          if (gh) {
            const len = Number(text.match(/^Content-Length:\s*(\d+)\s*$/im)?.[1])
            if (!Number.isSafeInteger(len) || len < 1 || len > 256 * 1024) return finish()
            const start = end + 4
            if (data.length < start + len) return
            text = data.subarray(start, start + len).toString('utf8')
            data = data.subarray(start + len)
          } else data = data.subarray(end + 1)
          if (!text.trim()) continue
          const m = obj(JSON.parse(text))
          if (gh) {
            if (m.method || m.id !== expectedId) continue
            if (m.error || !m.result) return finish()
            if (expectedId === 3) return finish({ ...quota, identity: obj(m.result) })
            if (expectedId === 2) quota = obj(m.result)
            expectedId++
            send({
              id: expectedId,
              jsonrpc: '2.0',
              method: quota ? 'auth.getStatus' : 'account.getQuota',
              params: {},
            })
          } else {
            const r = obj(m.response)
            if (m.type !== 'control_response' || r.request_id !== 'quota') continue
            return finish(r.subtype === 'success' ? obj(r.response) : undefined)
          }
        }
      } catch {
        finish()
      }
    })
    if (gh) send({ jsonrpc: '2.0', id: 1, method: 'connect', params: { supportedTaskKinds: [] } })
    else
      send({
        type: 'control_request',
        request_id: 'quota',
        request: { subtype: 'get_usage', skip_behaviors: true },
      })
  })
}

// The account SDK returns quantities but not the plan. Verify the optional
// GitHub CLI's SKU against this same GitHub.com user and credit snapshot.
async function copilotFree(a: Adapter, data: Json, left: number) {
  const identity = obj(data.identity)
  const login = identity.login
  if (
    identity.isAuthenticated !== true ||
    typeof login !== 'string' ||
    !login ||
    !/^(https:\/\/)?github\.com\/?$/i.test(String(identity.host))
  )
    return false
  const gh = join(process.env.ProgramFiles || 'C:/Program Files', 'GitHub CLI/gh.exe')
  const env = { ...nativeEnv(a.cmd!), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
  return new Promise<boolean>((resolve) => {
    try {
      cp.execFile(
        gh,
        [
          'api',
          '--hostname',
          'github.com',
          '/copilot_internal/user',
          '--jq',
          '[.login,.access_type_sku,.quota_snapshots.chat.quota_remaining]',
        ],
        {
          cwd: dirname(gh),
          env,
          windowsHide: true,
          shell: false,
          timeout: 4500,
          encoding: 'utf8',
          maxBuffer: 2048,
        },
        (err, stdout) => {
          if (err) return resolve(false)
          try {
            const [user, sku, remaining] = JSON.parse(stdout)
            resolve(
              typeof user === 'string' &&
                same(user, login) &&
                sku === 'free_limited_copilot' &&
                nonnegative(remaining) &&
                rounded(remaining) === left,
            )
          } catch {
            resolve(false)
          }
        },
      )
    } catch {
      resolve(false)
    }
  })
}
async function copilot(a: Adapter, data: Json, at: number) {
  const name = 'GitHub Copilot'
  const q = obj(data.quotaSnapshots)
  const balances: Balance[] = []
  for (const [key, label] of [
    ['chat', '聊天'],
    ['premium_interactions', '高级请求'],
    ['completions', '代码补全'],
  ]) {
    const x = obj(q[key])
    if (x.hasQuota !== true || x.isUnlimitedEntitlement === true) continue
    const total = x.entitlementRequests,
      used = x.usedRequests,
      p = x.remainingPercentage
    if (!nonnegative(total) || !total) continue
    // Token-billed accounts can have fractional credits even when usedRequests is rounded to zero.
    const left = percent(p)
      ? rounded((total * p) / 100)
      : nonnegative(used)
        ? Math.max(0, total - used)
        : undefined
    if (left == null) continue
    balances.push({
      name,
      source: '未知',
      plan: label,
      unit: key === 'chat' && x.tokenBasedBilling === true ? 'AIC' : '次',
      left,
      total,
      at,
      origin: 'native',
      reset: reset(x.resetDate),
      displayOnly:
        key === 'completions' || (key === 'premium_interactions' && obj(q.chat).hasQuota === true),
    })
  }
  const chat = balances.find((b) => b.plan === '聊天')
  if (chat?.left != null && (await copilotFree(a, data, chat.left))) {
    for (const b of balances) b.source = '免费积分'
    return rows(name, 'Copilot Free · 已核对当前账户与套餐', balances)
  }
  return rows(
    name,
    balances.length ? 'Copilot 账户限额 · 套餐类型未返回' : 'Copilot 未返回有限的账户额度',
    balances,
  )
}

function claude(data: Json, at: number) {
  const name = 'Claude Code'
  const limits = obj(data.rate_limits)
  const balances: Balance[] = []
  if (data.rate_limits_available === true) {
    for (const [key, title, model] of [
      ['five_hour', '5 小时'],
      ['seven_day', '每周'],
      ['seven_day_opus', 'Opus 每周', 'opus'],
      ['seven_day_sonnet', 'Sonnet 每周', 'sonnet'],
      ['seven_day_oauth_apps', 'OAuth 应用每周'],
    ]) {
      const w = obj(limits[key])
      if (!percent(w.utilization)) continue
      const used =
        w.utilization === 100 || !percent(w.utilization_precise) ? w.utilization : w.utilization_precise
      balances.push({
        name,
        source: data.subscription_type === 'free' ? '免费积分' : '订阅额度',
        plan: title,
        unit: '%',
        total: 100,
        left: rounded(100 - used),
        reset: reset(w.resets_at),
        model,
        origin: 'native',
        at,
        displayOnly: key === 'seven_day_oauth_apps',
      })
    }
  }
  return rows(name, balances.length ? 'Claude 官方限额' : 'Claude 当前授权未返回套餐限额', balances)
}

// Provider and endpoint are never taken from the caller, custom agents, or a project.
const wallets = {
  deepseek: 'https://api.deepseek.com/user/balance',
  mimo: 'https://api.xiaomimimo.com/v1/platform/balance',
  mimoPlan: 'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan',
  go: 'https://opencode.ai/inference/go/v1/usage',
  legacyGo: 'https://opencode.ai/zen/go/v1/usage',
}
async function deepSeek() {
  const key = process.env.DEEPSEEK_API_KEY
  const base = process.env.DEEPSEEK_BASE_URL || process.env.DEEPSEEK_API_BASE
  if (base && !/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(base)) return
  if (!key || !/^sk-[\w-]{16,160}$/.test(key)) return
  return query('deepseek', key)
}
async function query(provider: keyof typeof wallets, key: string) {
  const res = await fetch(wallets[provider], {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
  })
  if (!res.ok) throw Error('余额查询不可用')
  const text = await res.text()
  if (text.length > 8192) throw Error('额度响应过大')
  return obj(JSON.parse(text))
}

// The isolated agent may use a different account than the native configuration.
// A platform balance alone never authorizes API charges or disables that agent.
async function mimo() {
  const name = 'MiMo Code'
  const bases = [process.env.MIMO_BASE_URL, process.env.MIMO_API_BASE].filter(Boolean)
  const fromConfig = !process.env.MIMO_API_KEY && !bases.length
  const key = fromConfig ? nativeMiMoKey() : process.env.MIMO_API_KEY
  const plan = key?.startsWith('tp-')
  const wallet = plan ? 'mimoPlan' : 'mimo'
  if (
    !key ||
    !/^(?:sk|tp)-[\w-]{16,160}$/.test(key) ||
    bases.some((base) => new URL(base!).origin !== new URL(wallets[wallet]).origin)
  )
    return rows(name, 'MiMo CLI 仅报告用量，尚无可核实的小米平台授权')
  const data = await query(wallet, key)
  const common = { name, origin: 'native', displayOnly: true, at: Date.now() } as const
  const balances: Balance[] = []
  if (plan && data.object === 'token_plan') {
    const quota = obj(data.quota),
      total = quota.total_credits,
      left = quota.remaining_credits
    const end = obj(data.period).end_at
    const expires =
      typeof end === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(end)
        ? reset(end.replace(' ', 'T') + 'Z')
        : reset(end)
    if (nonnegative(total) && total > 0 && nonnegative(left) && left <= total)
      balances.push({
        ...common,
        source: '订阅额度',
        plan: 'MiMo Token Plan',
        unit: '积分',
        total,
        left,
        expires,
      })
  } else if (!plan && data.object === 'balance' && Array.isArray(data.balance_infos)) {
    const info = obj(data.balance_infos[0])
    const available = decimal(info.total_available),
      frozen = decimal(info.frozen_balance)
    const currency = info.currency
    if ((currency === 'CNY' || currency === 'USD') && available != null && frozen != null) {
      const left = Math.max(0, rounded(available - frozen))
      if (data.is_available === left > 0) {
        balances.push({ ...common, unit: currency, source: 'API Key', plan: '小米平台可用余额', left })
        const gift = decimal(info.gift_balance)
        if (gift && gift <= left)
          balances.push({
            ...common,
            unit: currency,
            source: '活动赠送',
            plan: '其中赠送余额',
            left: gift,
          })
      }
    }
  }
  return rows(
    name,
    balances.length
      ? fromConfig
        ? '小米 API · MiMo 原生配置余额，仅展示，实际计费以所选模型为准'
        : '小米官方平台 · 未核实与 CLI 共用，单独展示'
      : '小米平台未返回可核实额度',
    balances,
  )
}
// Only the bundled, whitelisted OpenCode v2 CLI. Use its own workspace session
// without exporting credentials, asking a model or visiting a user's project.
function openCodeCommand(a: Adapter, kind: 'limits' | 'models') {
  const command = a.cmd!
  const args =
    kind === 'limits'
      ? ['api', '--standalone', 'GET', '/api/experimental/usage/limits']
      : ['models', '--standalone']
  const env = nativeEnv(command)
  for (const k of Object.keys(env)) if (/^OPENCODE_(?:SERVER|CONFIG)/i.test(k)) delete env[k]
  return new Promise<string>((resolve) => {
    cp.execFile(
      command.exe,
      args,
      {
        cwd: dirname(command.exe),
        env,
        windowsHide: true,
        shell: false,
        timeout: 9500,
        encoding: 'utf8',
        maxBuffer: 256 * 1024,
      },
      (error, stdout) => resolve(error ? '' : stdout),
    )
  })
}

function goMeters(data: unknown, native: boolean, at: number): Balance[] {
  const name = 'OpenCode'
  const usage = obj(data)
  const balances: Balance[] = []
  for (const [id, label] of [
    ['rolling', '5 小时'],
    ['weekly', '每周'],
    ['monthly', '每月'],
  ]) {
    const win = obj(usage[id])
    if (!percent(win.percent) || (native && typeof win.limited !== 'boolean')) continue
    if (native && (!nonnegative(win.resetsAt) || win.resetsAt < 1e12 || win.resetsAt > 1e13)) continue
    const seconds = win.resetInSec
    balances.push({
      name,
      origin: 'native',
      at,
      plan: 'Go · ' + label,
      source: '订阅额度',
      unit: '%',
      total: 100,
      left: win.limited === true || win.status === 'rate-limited' ? 0 : rounded(100 - win.percent),
      modelPrefix: 'opencode-go/',
      displayOnly: !native,
      reset:
        native && nonnegative(win.resetsAt)
          ? win.resetsAt
          : (reset(win.resetsAt) ??
            (nonnegative(seconds) && seconds <= 366 * 86400 ? at + seconds * 1000 : undefined)),
    })
  }
  return balances
}
async function openCode(a: Adapter): Promise<NativeRead> {
  const name = 'OpenCode'
  const [raw, list] = a.installed
    ? await Promise.all([openCodeCommand(a, 'limits'), openCodeCommand(a, 'models')])
    : ['', '']
  let usage: Json = {}
  try {
    usage = obj(obj(JSON.parse(raw)).data)
  } catch {
    /* Older versions may only support models. */
  }
  const at = Date.now()
  const models = [
    ...new Set(
      list
        .split(/\r?\n/)
        .map((m) => m.trim())
        .filter((m) => /^opencode\/[\w.-]{1,120}-free$/.test(m)),
    ),
  ].slice(0, 256)
  const freeCatalog = models.length ? { at, models } : undefined
  const balances = goMeters(usage.go, true, at)
  const status: string[] = []
  if (balances.length) status.push('已同步原生 Go 限额')
  else {
    const key = process.env.OPENCODE_API_KEY
    const base = process.env.OPENCODE_BASE_URL || process.env.OPENCODE_API_BASE
    if (
      key &&
      /^[\w.-]{16,256}$/.test(key) &&
      (!base || /^https:\/\/opencode\.ai(?:\/|$)/i.test(base))
    ) {
      const endpoint = base?.startsWith('https://opencode.ai/zen/') ? 'legacyGo' : 'go'
      const reported = await query(endpoint, key).catch(() => undefined)
      balances.push(...goMeters(reported?.usage, false, Date.now()))
      if (balances.length) status.push('Go 平台 · 未核实与 CLI 共用，单独展示')
    }
  }
  // Console spend caps are not cash, and may cover only a subset of models.
  if (Array.isArray(usage.budgets)) {
    for (const [i, value] of usage.budgets.slice(0, 32).entries()) {
      const b = obj(value)
      if (
        !nonnegative(b.limit) ||
        !nonnegative(b.spent) ||
        !nonnegative(b.resetsAt) ||
        b.resetsAt < 1e12 ||
        b.resetsAt > 1e13 ||
        b.per !== 'set'
      )
        continue
      balances.push({
        name,
        at,
        origin: 'native',
        source: '未知',
        unit: 'USD',
        displayOnly: true,
        plan:
          '工作区预算上限 ' +
          (i + 1) +
          (b.coverage === 'models' ? ' · 部分模型' : '') +
          (b.shared === true ? ' · 共享' : ''),
        total: b.limit,
        left: rounded(Math.max(0, b.limit - b.spent)),
        reset: b.resetsAt,
      })
    }
  }
  if (balances.some((b) => b.unit === 'USD')) status.push('支出预算单列，不计入预付余额')
  if (!balances.length) status.push('当前工作区未返回 Go 限额或支出预算')
  if (freeCatalog) status.push('原生列表有 ' + models.length + ' 款免费型号，未提供每日余量')
  return { name, status: status.join(' · '), balances, freeCatalog }
}

// Use Pi's read-only SDK in a short-lived child, with no shell, third-party
// extension or dynamic credential command. Its only response is a numeric whitelist.
const piProbe = String.raw`
import {pathToFileURL} from 'node:url'
try{
 const {readStoredCredential}=await import(pathToFileURL(process.argv[1]).href)
 const auth=readStoredCredential('deepseek')
 if(auth?.type!=='api_key'||typeof auth.key!=='string'||!/^sk-[\w-]{16,160}$/.test(auth.key))process.exit(2)
 const res=await fetch('https://api.deepseek.com/user/balance',{method:'GET',headers:{Authorization:'Bearer '+auth.key},redirect:'error',signal:AbortSignal.timeout(8500)})
 if(!res.ok)process.exit(3)
 const raw=await res.text()
 if(raw.length>8192)process.exit(3)
 const body=JSON.parse(raw)
 const amount=v=>typeof v==='string'&&/^\d{1,12}(?:\.\d{1,8})?$/.test(v)?v:null
 console.log(JSON.stringify({is_available:body.is_available===true,balance_infos:body.balance_infos.filter(x=>['CNY','USD'].includes(x.currency)).map(x=>({currency:x.currency,total_balance:amount(x.total_balance),topped_up_balance:amount(x.topped_up_balance),granted_balance:amount(x.granted_balance)}))}))
}catch{process.exit(3)}
`
function pi(a: Adapter): Promise<Json | undefined> {
  const c = a.cmd!
  const sdk = join(dirname(a.entry), '../core/auth-storage.js')
  return new Promise((resolve, reject) => {
    cp.execFile(
      c.exe,
      ['--input-type=module', '-e', piProbe, sdk],
      {
        cwd: dirname(c.exe),
        env: nativeEnv(c),
        windowsHide: true,
        shell: false,
        timeout: 11500,
        encoding: 'utf8',
        maxBuffer: 8192,
      },
      (err, stdout) => {
        if (err?.code === 2) return resolve(undefined)
        if (err) return reject(Error('Pi 额度查询失败'))
        try {
          resolve(obj(JSON.parse(stdout)))
        } catch {
          reject(Error('Pi 未返回有效额度'))
        }
      },
    )
  })
}
const decimal = (v: unknown) =>
  typeof v === 'string' && /^\d{1,12}(?:\.\d{1,8})?$/.test(v) ? Number(v) : undefined
function deepBalances(name: Name, data: Json | undefined, at: number): NativeRead {
  const localAccount = name === 'DSH'
  const claudeAccount = name === 'Claude Code'
  if (!data)
    return rows(
      name,
      localAccount ? '未匹配 DeepSeek 官方 API 环境配置' : 'Pi 未提供 DeepSeek 官方账户授权',
    )
  const balances: Balance[] = []
  const infos = Array.isArray(data.balance_infos) ? data.balance_infos.map(obj) : []
  const currencies = new Set<string>()
  const positive = infos.some((info) => Number(info.total_balance) > 0)
  for (const info of infos) {
    const unit = String(info.currency)
    if (!['USD', 'CNY'].includes(unit) || currencies.has(unit)) continue
    const left = decimal(info.total_balance)
    const gifted = decimal(info.granted_balance),
      paid = decimal(info.topped_up_balance)
    if (
      left === undefined ||
      gifted === undefined ||
      paid === undefined ||
      Math.abs(left - paid - gifted) > 1e-7
    )
      continue
    if (!left && (positive || balances.length)) continue
    currencies.add(unit)
    const scope = localAccount
      ? '本机 DeepSeek API'
      : claudeAccount
        ? 'Claude Code · DeepSeek API'
        : 'Pi · DeepSeek'
    for (const [source, value] of [
      ['活动赠送', gifted],
      ['付费余额', paid],
    ] as const) {
      if (!value && (left > 0 || source === '活动赠送')) continue
      const item = {
        name,
        source: !localAccount && source === '付费余额' ? 'API Key' : source,
        unit,
        left: value,
        plan: scope + (source === '活动赠送' ? ' · 赠送' : ' · 充值'),
        origin: 'native' as const,
        at,
        modelPrefix: localAccount ? '["deepseek-official",' : claudeAccount ? undefined : 'deepseek/',
        displayOnly: localAccount || claudeAccount,
        stale: data.is_available !== true && value > 0,
      }
      balances.push(item)
    }
  }
  return rows(
    name,
    !balances.length
      ? '未返回可核实的 DeepSeek 余额'
      : localAccount
        ? '本机 DeepSeek API · 未核实与 DSH 共用，单独展示'
        : claudeAccount
          ? 'Claude Code 用户配置中的 DeepSeek API 余额 · 单独展示，不计入 Claude 订阅'
          : 'Pi 的 DeepSeek 官方余额',
    balances,
  )
}
async function read(a: Adapter): Promise<NativeRead> {
  const { name } = a
  if (name === 'ZCode') return zcodeQuota(a)
  if (!a.cmd || a.custom || a.launcherOnly || a.version === 'Demo')
    return rows(name, '未查询自定义、缺失或模拟入口')
  if (name === 'Qwen Code') return qwenQuota(a)
  if (!official(a)) return rows(name, '未匹配到内置官方入口')
  try {
    if (name === 'GitHub Copilot') return await copilot(a, await rpc(a), Date.now())
    if (name === 'Claude Code') {
      const key = claudeDeepSeekKey()
      if (key) {
        const data = await query('deepseek', key)
        return deepBalances(name, data, Date.now())
      }
      return claude(await rpc(a), Date.now())
    }
    if (name === 'Pi Agent Desktop') return deepBalances(name, await pi(a), Date.now())
    if (name === 'DSH') return deepBalances(name, await deepSeek(), Date.now())
    if (name === 'MiMo Code') return await mimo()
    if (name === 'OpenCode') return await openCode(a)
  } catch {
    return rows(name, '原生额度读取失败，请检查连接与授权')
  }
  return rows(name, '尚无可核实的原生额度')
}

export async function accountUsage(adapters: Adapter[]): Promise<NativeRead[]> {
  const unique = new Map(adapters.filter((a) => names.includes(a.name)).map((a) => [a.name, a]))
  return Promise.all(Array.from(unique.values(), read))
}
