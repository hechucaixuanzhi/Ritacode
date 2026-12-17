import { discover, nativeEnv } from '../src/adapters.ts'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const root = process.cwd(),
  args = process.argv.slice(2)
const normal = args.includes('--native')
mkdirSync('.local', { recursive: true })
const base = mkdtempSync(join(root, '.local', 'probe-'))
async function probe(a) {
  const info = {
    name: a.name,
    cli: a.version,
    desktop: a.installed,
    profile: normal ? 'native' : 'isolated',
  }
  if (!a.cmd) return { ...info, error: a.installed ? 'launcher only' : 'missing CLI' }
  if (a.cmd.print) return { ...info, protocol: 'print', skipped: 'no resident ACP session' }
  if (a.cmd.rpc) return { ...info, protocol: 'RPC', skipped: 'use tests/native.mjs for RPC' }
  const home = join(base, a.name),
    cwd = join(home, 'workspace')
  mkdirSync(cwd, { recursive: true })
  const env = nativeEnv(a.cmd)
  if (!normal) {
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'Roaming'),
      LOCALAPPDATA: join(home, 'Local'),
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local/share'),
      XDG_STATE_HOME: join(home, '.local/state'),
      XDG_CACHE_HOME: join(home, '.cache'),
      DSH_HOME: join(home, 'dsh'),
      MINIMAX_DATA_DIR: join(home, '.minimax'),
      CODEBUDDY_CONFIG_DIR: join(home, '.codebuddy'),
      TEMP: join(home, 'tmp'),
      TMP: join(home, 'tmp'),
    })
    for (const key of ['APPDATA', 'LOCALAPPDATA', 'DSH_HOME', 'TEMP'])
      mkdirSync(env[key], { recursive: true })
  }
  const proc = spawn(a.cmd.exe, a.cmd.args, { env, cwd, windowsHide: true, stdio: 'pipe' })
  let err = '',
    seq = 0,
    resolve,
    waitId,
    timer
  proc.stderr.on('data', (b) => (err = (err + b).slice(-4000)))
  const send = (o) => {
    if (proc.stdin.writable) proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
  }
  proc.stdin.on('error', () => {})
  proc.on('error', () => resolve?.({ error: { message: 'spawn failed' } }))
  proc.on('exit', (code) => resolve?.({ error: { message: 'exit ' + code + ' ' + err } }))
  createInterface({ input: proc.stdout }).on('line', (l) => {
    let m
    try {
      m = JSON.parse(l)
    } catch {
      return
    }
    if (!m?.method && m?.id === waitId) resolve(m)
    else if (m?.method && m.id != null)
      send({ id: m.id, error: { code: -32601, message: 'Unsupported' } })
  })
  async function req(method, params) {
    info.stage = method
    const r = await new Promise((res) => {
      resolve = res
      timer = setTimeout(() => res({ error: { message: 'timeout ' + err } }), 35000)
      send({ id: (waitId = ++seq), method, params })
    })
    clearTimeout(timer)
    if (r.error) {
      const raw = JSON.stringify(r.error)
      const hints = raw.match(
        /unauthorized|not authenticated|auth(?:entication)?[_ ]required|sign in|login|未登录|请登录|Unable to connect|network|Cannot find module|MODULE_NOT_FOUND|database|certificate|ENOTFOUND|ECONNREFUSED|subscription|permission denied|timeout|exit \d+|spawn failed|invalid params|not supported|未授权|套餐|积分/gi,
      )
      throw Error([r.error.code, ...new Set(hints || ['unclassified'])].filter(Boolean).join(' '))
    }
    return r.result
  }
  try {
    const init = await req('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'Ritacode', version: '0.2.0' },
    })
    info.protocol = init.protocolVersion
    info.agentVersion = String(init.agentInfo?.version || '').slice(0, 40)
    info.load = !!init.agentCapabilities?.loadSession
    info.authMethods = init.authMethods?.length || 0
    const s = await req('session/new', { cwd, mcpServers: [] })
    info.session = !!s.sessionId
    const model = s.configOptions?.find((c) => c.category === 'model')
    info.models = s.models?.availableModels?.length ?? model?.options?.length ?? 0
    info.config = (s.configOptions || []).map((x) => x.category).filter(Boolean)
    if (s.sessionId && info.load && !normal) {
      const replay = await req('session/load', { cwd, sessionId: s.sessionId, mcpServers: [] })
      info.replay = !!replay
    }
  } catch (e) {
    info.error = e.message
  } finally {
    proc.stdin.end()
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill()
    }, 1800).unref()
  }
  return info
}
const results = []
for (const a of discover(root)) {
  if (args.some((x) => !x.startsWith('--')) && !args.includes(a.name)) continue
  const result = await probe(a)
  console.log(JSON.stringify(result))
  results.push(result)
  writeFileSync(join(base, 'results.json'), JSON.stringify(results, null, 2))
}
