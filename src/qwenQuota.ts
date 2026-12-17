import { toolModules } from './windowsInstalls.ts'
import cp from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import type { Adapter } from './adapters.ts'
import type { Balance, NativeRead } from './budget.ts'

type Row = Record<string, unknown>
const obj = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {})
const name = 'Qwen Code'
const read = (status: string, balances: Balance[] = []): NativeRead => ({ name, status, balances })
const consoleLogin = '百炼标准 API · 需单独登录百炼控制台（ritacode），API Key 不提供免费额度明细'
const node = join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs/node.exe')
let selectedModules: string | undefined
function bailianTools() {
  const modules = (selectedModules ??= toolModules())
  const script = join(modules, 'bailian-cli/dist/bailian.mjs')
  // Fixed, project-managed Bailian CLI 2.23.0. Do not execute PATH, npm shims,
  // project plugins, or pass Qwen's inference credentials to this subprocess.
  const digest = new Map([
    [script, '2621bfdb5067cd16d8bd5c96914e88b288a3dfaf75555722b806dc7e091c01c3'],
    [
      join(modules, 'bailian-cli-commands/dist/index.mjs'),
      'd72385ffd20adbb74f37a0031f748d056216095821bd26ecef1658b7bd18d089',
    ],
    [
      join(modules, 'bailian-cli-core/dist/index.mjs'),
      'd961cdd5540be05161d1c5af0e29174255dab0984ca38c9f22658f621817d041',
    ],
    [
      join(modules, 'bailian-cli-runtime/dist/index.mjs'),
      '6cef1da55bd2e2a01834f5abe946df06093b28dae0921a6fb582e73571400ba6',
    ],
  ])
  return { script, digest }
}
const equal = (x: string, y: string) => x.toLowerCase() === y.toLowerCase()
async function trusted() {
  const { digest } = bailianTools()
  if (!equal(await fs.realpath(node), node)) return false
  for (const [file, expected] of digest) {
    if (!equal(await fs.realpath(file), file) || (await fs.stat(file)).size > 4 * 1024 * 1024)
      return false
    if (
      createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex') !== expected
    )
      return false
  }
  return true
}
function official(a: Adapter) {
  const c = a.cmd
  if (!c || a.name !== name || a.custom || a.launcherOnly || a.version === 'Demo' || c.node) return false
  const root = join(
    process.env.APPDATA || join(homedir(), 'AppData/Roaming'),
    'npm/node_modules/@qwen-code/qwen-code',
  )
  return (
    (equal(c.exe, node) &&
      c.args[0] === a.entry &&
      c.args[1] === '--acp' &&
      ['cli-entry.js', 'cli.js'].some((f) => equal(join(root, f), a.entry))) ||
    (c.args[0] === '--acp' &&
      c.exe === a.entry &&
      equal(
        a.entry,
        join(process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), 'qwen-code/bin/qwen.exe'),
      ))
  )
}
const standard = (v: unknown) =>
  typeof v === 'string' && /^https:\/\/dashscope\.aliyuncs\.com\/compatible-mode\/v1\/?$/.test(v)
const allowedModel = /^(?:qwen|glm-|deepseek-|kimi-|minimax-)[a-z0-9._-]{1,60}$/
export function qwenPlan(input: unknown): string | string[] {
  const q = obj(input)
  const auth = obj(obj(q.security).auth).selectedType
  if (auth === 'qwen-oauth') return 'Qwen OAuth 独立额度，与百炼标准 API 分开'
  const configured = obj(q.model)
  const providers = obj(q.modelProviders).openai
  if (auth !== 'openai' || !Array.isArray(providers)) return '未识别百炼标准 API 渠道'
  const models = providers.map(obj)
  const chosen = models.find((p) => p.id === configured.name)
  const selected = String(configured.baseUrl || chosen?.baseUrl || '')
  const secret = obj(q.env).DASHSCOPE_API_KEY
  if (
    /^https:\/\/coding\.dashscope\.aliyuncs\.com\//.test(selected) ||
    (typeof secret === 'string' && /^sk-(?:sp|cp)-/.test(secret))
  )
    return '百炼套餐专属 API · 不能套用标准 API 免费额度'
  if (!standard(selected)) return '当前模型未使用百炼中国站标准 API'
  const codes = new Set<string>()
  for (const p of models) {
    if (
      typeof p.id === 'string' &&
      allowedModel.test(p.id) &&
      standard(p.baseUrl) &&
      p.envKey === 'DASHSCOPE_API_KEY' &&
      p.name === '[ModelStudio Standard] ' + p.id
    )
      codes.add(p.id)
  }
  return codes.has(String(configured.name)) && codes.size <= 64
    ? [...codes]
    : '未匹配 Qwen Code 的百炼标准模型'
}

async function configuration() {
  const file = join(homedir(), '.qwen', 'settings.json')
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || !equal(await fs.realpath(file), file))
    return '未识别 Qwen Code 个人设置'
  const errors: ParseError[] = []
  const input = parse(await fs.readFile(file, 'utf8'), errors, { allowTrailingComma: true })
  return errors.length ? '无法解析 Qwen Code 个人设置' : qwenPlan(input)
}

const profile = 'ritacode'
// bl activates an explicitly named profile on login. Isolate the directory as
// well as the name so that the user's native bl default is never switched.
const profileDir = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), 'Ritacode/bailian')
const domestic = ['--console-region', 'cn-beijing', '--console-site', 'domestic']
const loginTimeout = 5 * 60_000
let loginPending = false
function command(args: string[], signal: AbortSignal): Promise<unknown> {
  const { script } = bailianTools()
  const login = args[0] === 'auth' && args[1] === 'login'
  const catalog = args[0] === 'usage' && args[1] === 'free'
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1', BAILIAN_CONFIG_DIR: profileDir }
  for (const k of [
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'HOMEDRIVE',
    'HOMEPATH',
    'USERNAME',
    'ProgramData',
    'ProgramFiles',
  ]) {
    if (process.env[k]) env[k] = process.env[k]
  }
  if (login) {
    // bl opens the default browser through Windows start. Use only system
    // directories, never a user-provided browser, shell, PATH or Node flags.
    const win = env.SystemRoot || 'C:/Windows'
    env.PATH = [join(win, 'System32'), win, join(win, 'System32/WindowsPowerShell/v1.0')].join(';')
    env.ComSpec = join(win, 'System32/cmd.exe')
    env.PATHEXT = '.COM;.EXE;.BAT;.CMD'
  } else env.CI = '1'
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('百炼查询失败'))
    const child = cp.execFile(
      node,
      [
        script,
        ...args,
        '--config',
        profile,
        '--output',
        'json',
        '--timeout',
        login ? '30' : catalog ? '20' : '15',
      ],
      {
        env,
        cwd: dirname(script),
        windowsHide: true,
        shell: false,
        signal,
        timeout: login ? loginTimeout + 5000 : catalog ? 22000 : 18000,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error) return fail()
        try {
          resolve(JSON.parse(stdout))
        } catch {
          fail()
        }
      },
    )
    child.stdin?.on('error', fail)
    child.stdin?.end()
  })
}

// Explicit UI action only. The CLI owns the loopback callback and its profile.
// Periodic reads never invoke this function or parse login URLs or tokens.
export async function loginBailian(a: Adapter, signal: AbortSignal): Promise<void> {
  if (!official(a)) throw Error('未匹配内置 Qwen Code 入口')
  if (signal.aborted) throw Error('百炼登录已取消')
  if (loginPending) throw Error('正在等待百炼控制台授权')
  const timeout = AbortSignal.timeout(loginTimeout)
  const active = AbortSignal.any([signal, timeout])
  function check() {
    if (signal.aborted) throw Error('百炼登录已取消')
    if (timeout.aborted) throw Error('百炼登录超时，请重新授权')
  }
  loginPending = true
  try {
    const models = await configuration().catch(() => '未能读取 Qwen Code 个人设置')
    if (typeof models === 'string') throw Error(models)
    if (!(await trusted().catch(() => false))) throw Error('百炼查询组件缺失或版本未核验')
    check()
    const login = obj(
      await command(['auth', 'login', '--oauth', ...domestic], active).catch(() => undefined),
    )
    check()
    // auth login returns a boolean console flag, unlike auth status below.
    if (
      login?.authenticated !== true ||
      login.method !== 'aliyun' ||
      login.config !== profile ||
      login.console !== true
    )
      throw Error('未完成百炼控制台授权，请重新登录')
  } finally {
    loginPending = false
  }
}

// Same read-only Commerce API as "bl usage free". The CLI's summary converts
// the actual deadline to just YYYY-MM-DD and requests the entire model catalog.
// Keep the millisecond timestamp and request only the client's model codes.
const freeQuota = 'zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuota'
export function qwenBalances(result: unknown, models: string[], at = Date.now()): Balance[] {
  const data = obj(obj(result).data)
  const direct = data.DataV2 ? obj(obj(obj(data.DataV2).data).data) : obj(data.data)
  const entries = direct.freeTierQuotas
  if (!Array.isArray(entries)) throw Error('未返回模型免费额度明细')
  const rows = new Map<string, Balance>()
  for (const entry of entries) {
    const {
      model,
      quotaInitTotal: total,
      quotaTotal: left,
      quotaValidityPeriod: expires,
      quotaStatus: status,
    } = obj(entry)
    if (typeof model !== 'string' || !models.includes(model) || !allowedModel.test(model)) continue
    if (
      typeof total !== 'number' ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      typeof left !== 'number' ||
      !Number.isSafeInteger(left) ||
      left < 0 ||
      left > total
    )
      continue
    if (
      expires != null &&
      expires !== 0 &&
      (typeof expires !== 'number' ||
        !Number.isSafeInteger(expires) ||
        expires < 1e12 ||
        expires >= 1e14)
    )
      continue
    const deadline = typeof expires === 'number' && expires > 0 ? expires : undefined
    if (status !== 'VALID' && !(status === 'EXPIRED' && deadline && deadline <= at)) continue
    if (rows.has(model)) throw Error('模型免费额度重复')
    rows.set(model, {
      name,
      model: model + '(openai)',
      plan: '百炼 · ' + model,
      origin: 'native',
      source: '免费积分',
      left,
      total,
      unit: 'tokens',
      expires: deadline,
      at,
      displayOnly: true,
    })
  }
  return [...rows.values()]
}

async function configured() {
  // Check only file presence, leaving all console credential handling to bl.
  return fs
    .stat(join(profileDir, 'config.json'))
    .then((s) => s.isFile())
    .catch(() => false)
}

async function authorizationIssue(signal: AbortSignal) {
  const status = obj(await command(['auth', 'status'], signal))
  const auth = obj(status.console)
  if (
    status.authenticated !== true ||
    status.config !== profile ||
    auth.source !== 'config' ||
    (auth.method === 'aliyun' && obj(status.aliyun_oauth).console_enabled === false)
  )
    return consoleLogin
  if ((auth.site && auth.site !== 'domestic') || (auth.region && auth.region !== 'cn-beijing'))
    return '百炼登录区域与中国站标准 API 不一致'
}

type CatalogItem = {
  model: string
  kind: string
  left: number
  total: number
  expires?: string
  autoStop?: boolean
}
const categories = new Set(['Text', 'Vision', 'Audio', 'Multimodal', 'Embedding', '-'])
const catalogName =
  /^(?:qwen|qwq|qvq|bge-|gte-|text-embedding-|tongyi-|wan|cosyvoice-|fun-|sambert-|decision-|paraformer|glm-|deepseek-|kimi-|minimax-)[a-z0-9._-]{1,85}$/i
function catalogItems(raw: unknown): CatalogItem[] {
  if (!Array.isArray(raw) || raw.length > 2000) throw Error('百炼目录格式异常')
  const seen = new Set<string>()
  return raw.map((row) => {
    const { model, type, remaining: left, total, expires, autoStop } = obj(row)
    const kind = type ?? '-'
    if (
      typeof model !== 'string' ||
      !catalogName.test(model) ||
      seen.has(model) ||
      typeof kind !== 'string' ||
      !categories.has(kind) ||
      typeof total !== 'number' ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      typeof left !== 'number' ||
      !Number.isSafeInteger(left) ||
      left < 0 ||
      left > total ||
      (autoStop != null && typeof autoStop !== 'boolean' && autoStop !== 'unsupported') ||
      (expires != null &&
        (typeof expires !== 'string' ||
          !/^20\d{2}-\d\d-\d\d$/.test(expires) ||
          !Number.isFinite(Date.parse(expires)) ||
          new Date(expires).toISOString().slice(0, 10) !== expires))
    )
      throw Error('百炼目录条目异常')
    seen.add(model)
    const item: CatalogItem = { model, kind, left, total }
    if (typeof expires === 'string') item.expires = expires
    if (typeof autoStop === 'boolean') item.autoStop = autoStop
    return item
  })
}

// Only for the expanded account view. This data cannot establish which account
// owns the Qwen Code API key, so it never enters the scheduling balance list.
export async function qwenCatalog(a: Adapter): Promise<{ at: number; items: CatalogItem[] }> {
  const signal = AbortSignal.timeout(22000)
  try {
    if (
      !official(a) ||
      loginPending ||
      !(await configured()) ||
      !(await trusted()) ||
      (await authorizationIssue(signal)) ||
      loginPending
    )
      throw Error('百炼未授权')
    const raw = await command(['usage', 'free', '--all', ...domestic], signal)
    const items = catalogItems(raw)
    return { at: Date.now(), items }
  } catch {
    throw Error(
      signal.aborted ? '查询百炼免费额度目录超时' : '无法读取百炼免费额度目录，请检查授权和网络',
    )
  }
}

export async function qwenQuota(a: Adapter): Promise<NativeRead> {
  if (!official(a)) return read('未匹配内置 Qwen Code 入口')
  if (loginPending) return read('正在等待百炼控制台授权')
  const models = await configuration().catch(() => '未能读取 Qwen Code 个人设置')
  if (typeof models === 'string') return read(models)
  if (!(await configured())) return read(consoleLogin)
  if (!(await trusted().catch(() => false))) return read('百炼查询组件缺失或版本未核验')
  const signal = AbortSignal.timeout(18000)
  try {
    const issue = await authorizationIssue(signal)
    if (issue) return read(issue)
    const data = JSON.stringify({ queryFreeTierQuotaRequest: { models } })
    const result = await command(
      ['console', 'call', '--api', freeQuota, '--data', data, ...domestic],
      signal,
    )
    const balances = qwenBalances(result, models)
    return read(
      balances.length
        ? '百炼标准 API 免费额度 · 尚未核实与当前 Key 共用，仅展示'
        : '百炼未返回本机模型的免费额度，标准 API 可能按量计费',
      balances,
    )
  } catch {
    if (signal.aborted) return { ...read('查询百炼额度超时'), timedOut: true }
    return read('无法查询百炼免费额度，请检查控制台授权和网络')
  }
}
