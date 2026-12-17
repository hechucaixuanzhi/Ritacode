import childProcess from 'node:child_process'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { type Adapter, type Command, nativeEnv, codexEntries } from './adapters.ts'
import type { NativeRead } from './budget.ts'

type Row = NativeRead['balances'][number]
type Json = Record<string, unknown>
const object = (value: unknown): Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
const numeric = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
const failed = '原生额度查询失败'
const unsupported = '原生端未返回可核实的余额'
const regionRestricted = '服务暂不支持当前地区（403）'
const forbidden = '原生额度查询被拒绝（403）'

function agyFailure(message: string) {
  if (!/\b403\b/.test(message) || !/\b(?:PERMISSION_DENIED|Forbidden)\b/i.test(message)) return failed
  return /\bnot (?:currently )?available in your (?:location|country|region)\b/i.test(message)
    ? regionRestricted
    : forbidden
}

// Never run a manually configured executable or pass through a prompt, wrapper or extra CLI arguments.
function official(a: Adapter, cmd: Command) {
  if (
    a.custom ||
    a.launcherOnly ||
    a.version === 'Demo' ||
    cmd.node ||
    cmd.exe !== a.entry ||
    !isAbsolute(a.entry)
  )
    return false
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local')
  const allowed =
    a.name === 'Codex CLI' && cmd.print === 'codex' && cmd.args.length === 0
      ? codexEntries()
      : a.name === 'Antigravity CLI' && cmd.args.length === 1 && cmd.args[0] === 'acp'
        ? [join(local, 'agy/bin/agy.exe')]
        : []
  return allowed.some((p) => p.toLowerCase() === a.entry.toLowerCase())
}

// No prompts or threads. The only Codex method after initialization is a quota read.
// Do not return, persist or log native error text, account metadata or other notifications.
function query(cmd: Command, codex: boolean): Promise<Json> {
  return new Promise((resolve, reject) => {
    const env = nativeEnv(cmd)
    const args = codex ? ['app-server', '--listen', 'stdio://'] : ['usage', '--json']
    const options = { cwd: dirname(cmd.exe), env, windowsHide: true, shell: false }
    const proc = codex
      ? childProcess.spawn(cmd.exe, args, { ...options, stdio: ['pipe', 'pipe', 'ignore'] })
      : childProcess.spawn(cmd.exe, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
    let pending = '',
      diagnostic = '',
      bytes = 0,
      initialized = false,
      done = false
    const timer = setTimeout(() => stop('原生额度查询超时'), codex ? 16000 : 30000)
    function stop(reason?: string, result?: Json) {
      if (done) return
      done = true
      clearTimeout(timer)
      if (!proc.stdin.writableEnded) proc.stdin.end()
      if (proc.exitCode === null && !proc.killed) proc.kill()
      if (reason) reject(new Error(reason))
      else resolve(result || {})
    }
    const send = (request: Json) => proc.stdin.write(JSON.stringify(request) + '\n')
    proc.on('error', () => stop(failed))
    proc.stdin.on('error', () => stop(failed))
    proc.stdout.on('error', () => stop(failed))
    // agy writes eligibility errors only to stderr and exits with no JSON.
    // Drain the pipe but keep only a bounded prefix for local classification.
    proc.stderr?.on('error', () => stop(failed))
    proc.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (!done && diagnostic.length < 8192) diagnostic += chunk.slice(0, 8192 - diagnostic.length)
    })
    proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (done) return
      bytes += Buffer.byteLength(chunk)
      if (bytes > 256 * 1024) return stop('额度数据过大')
      pending += chunk
      if (!codex) return
      let index
      while (!done && (index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index)
        pending = pending.slice(index + 1)
        if (!line.trim()) continue
        let msg: Json
        try {
          msg = object(JSON.parse(line))
        } catch {
          return stop(failed)
        }
        if (msg.method || msg.id !== (initialized ? 2 : 1)) continue
        if (msg.error || !msg.result) {
          const error = object(msg.error)
          return stop(
            error.code === -32000 &&
              typeof error.message === 'string' &&
              /login|not authenticated|sign in|requires chatgpt/i.test(error.message)
              ? '请检查原生登录'
              : failed,
          )
        }
        if (initialized) return stop(undefined, object(msg.result))
        initialized = true
        send({ method: 'initialized' })
        send({ id: 2, method: 'account/rateLimits/read', params: {} })
      }
    })
    proc.on('close', (code) => {
      if (done) return
      if (codex) return stop(failed)
      if (code !== 0) return stop(agyFailure(diagnostic))
      try {
        stop(undefined, object(JSON.parse(pending)))
      } catch {
        stop(failed)
      }
    })
    if (codex)
      send({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'ritacode_quota', title: 'Ritacode', version: '0.2.0' } },
      })
    else proc.stdin.end()
  })
}

function timestamp(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 1e11)
    return value * 1000
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    const time = Date.parse(value)
    if (Number.isFinite(time)) return time
  }
}

function duration(minutes: unknown) {
  if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0) return ''
  if (minutes === 10080) return '每周'
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天'
  if (minutes % 60 === 0) return minutes / 60 + ' 小时'
  return minutes + ' 分钟'
}
const percent = (p: number) => Math.round(p * 10000) / 10000

function codexRows(data: Json, at: number): Row[] {
  const result: Row[] = []
  const base = object(data.rateLimits)
  const limits = object(data.rateLimitsByLimitId)
  const snapshots = Object.entries(limits).map(
    ([key, value]) => ({ ...object(value), limitId: object(value).limitId ?? key }) as Json,
  )
  if (Object.keys(base).length && !snapshots.some((s) => s.limitId === (base.limitId || 'codex')))
    snapshots.unshift(base)
  const seen = new Set<unknown>()
  for (const snapshot of snapshots) {
    const id = snapshot.limitId || 'codex'
    if (seen.has(id)) continue
    seen.add(id)
    const plan = String(snapshot.planType ?? base.planType ?? '').toLowerCase()
    const source =
      plan === 'free'
        ? '免费积分'
        : /^(go|plus|pro|prolite|pro_lite|team|business|enterprise|edu)$/.test(plan)
          ? '订阅额度'
          : '未知'
    const product = source === '未知' ? 'Codex' : 'ChatGPT ' + plan
    const variant =
      id === 'codex'
        ? ''
        : typeof id === 'string' &&
            id.length <= 45 &&
            /^(?:codex[-_]spark|gpt-[\d.]+-codex(?:-spark)?)$/i.test(id)
          ? ' · ' + id
          : ' · 限额组 ' + seen.size
    for (const key of ['primary', 'secondary']) {
      const window = object(snapshot[key])
      const used = window.usedPercent
      if (!numeric(used) || used > 100) continue
      const label = duration(window.windowDurationMins) || (key === 'primary' ? '主窗口' : '次窗口')
      result.push({
        name: 'Codex CLI',
        origin: 'native',
        at,
        plan: product + variant + ' · ' + label,
        source,
        unit: '%',
        total: 100,
        left: percent(100 - used),
        reset: timestamp(window.resetsAt),
      })
    }
  }
  // An account's credit pool may be repeated for each model. Its purchase or grant source isn't reported.
  const credits = object(base.credits ?? object(limits.codex).credits)
  const balance = credits.balance
  const left = typeof balance === 'string' && /^\d+(?:\.\d+)?$/.test(balance) ? Number(balance) : balance
  if (credits.unlimited !== true && numeric(left) && !(credits.hasCredits === false && left > 0)) {
    result.push({
      name: 'Codex CLI',
      origin: 'native',
      at,
      plan: 'Codex 积分',
      unit: 'Credits',
      left,
      source: '未知',
    })
  }
  return result
}

function agyRows(data: Json, at: number): Row[] {
  const command = object(data.command)
  const groups = object(command.data).groups
  if (
    data.error ||
    /^(error|failed|cancelled)$/i.test(String(data.status)) ||
    command.name !== 'usage' ||
    !Array.isArray(groups)
  )
    return []
  const result: Row[] = []
  for (const [index, groupValue] of groups.entries()) {
    const group = object(groupValue)
    if (!Array.isArray(group.buckets)) continue
    const label =
      typeof group.name === 'string' &&
      group.name.length <= 70 &&
      /^(?:Gemini|Claude|GPT|Antigravity|All)(?: (?:Models|Pro|Flash|Opus|Sonnet|Ultra|Max|[\d.]+))*$/i.test(
        group.name,
      )
        ? group.name
        : '模型组 ' + (index + 1)
    for (const [i, value] of group.buckets.entries()) {
      const bucket = object(value)
      const fraction = bucket.remaining_fraction
      if (!numeric(fraction) || fraction > 1) continue
      const period =
        bucket.window === 'weekly'
          ? '每周'
          : bucket.window === 'daily'
            ? '每日'
            : bucket.window === 'hourly'
              ? '每小时'
              : bucket.window === 'monthly'
                ? '每月'
                : '限额 ' + (i + 1)
      result.push({
        name: 'Antigravity CLI',
        origin: 'native',
        at,
        plan: label + ' · ' + period,
        unit: '%',
        total: 100,
        left: percent(fraction * 100),
        reset: timestamp(bucket.reset_time),
        source: '未知',
      })
    }
  }
  return result
}

export async function readNativeBalances(adapters: Adapter[]): Promise<NativeRead[]> {
  const reads: NativeRead[] = []
  for (const adapter of adapters) {
    const { name, cmd } = adapter
    if (reads.some((r) => r.name === name)) continue
    const read: NativeRead = { name, status: unsupported, balances: [] }
    reads.push(read)
    if (adapter.launcherOnly) read.status = '仅启动应用，请手动记录'
    else if (!cmd) read.status = '未找到命令行入口'
    else if (adapter.custom || adapter.version === 'Demo') read.status = '未查询自定义或模拟入口'
    else if (name === 'MiniMax Code' || name === 'Claude Code' || name === 'GitHub Copilot')
      read.status = '请在原生端用 /usage 查看'
    else if (name === 'Codex CLI' || name === 'Antigravity CLI') {
      if (!official(adapter, cmd)) {
        read.status = '未识别官方入口'
        continue
      }
      try {
        const codex = name === 'Codex CLI'
        const data = await query(cmd, codex)
        read.balances = codex ? codexRows(data, Date.now()) : agyRows(data, Date.now())
        if (codex && data.ordinaryUsageAllowed === false) for (const b of read.balances) b.stale = true
        if (read.balances.length)
          read.status =
            codex && data.ordinaryUsageAllowed === false ? '原生端当前受限' : '已读取原生额度'
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        if (message === '原生额度查询超时') read.timedOut = true
        if (name === 'Antigravity CLI' && message === regionRestricted) read.regionRestricted = true
        read.status = [
          '原生额度查询超时',
          '额度数据过大',
          '请检查原生登录',
          forbidden,
          regionRestricted,
        ].includes(message)
          ? message
          : failed
      }
    }
  }
  return reads
}
