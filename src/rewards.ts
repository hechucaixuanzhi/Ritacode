import { execFile } from 'node:child_process'
import { existsSync, realpathSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Adapter } from './adapters.ts'
import { verifiedPaths } from './visibleQuotaReader.ts'

export const rewardApps = ['WorkBuddy', 'MiniMax Code', '豆包工作', 'ZCode', 'Kimi Code'] as const
type Target = (typeof rewardApps)[number]
export type RewardResult = { name: Target; status: string; claimed: boolean }
export function rewardStatus(name: Target, raw: string): RewardResult {
  const [code, extra] = raw.trim().split('+')
  const labels: Record<string, string> = {
    claimed: '领取成功',
    already: '今日已领',
    ended: '活动已结束',
    missing: '未识别到福利入口',
    pending: '已尝试，待核实到账',
    sleeping: '等待后台页面响应',
    external: '需打开活动页，已跳过',
    inactive: '活动尚未开放',
    receipt: '已有领取成功提示',
    unconfirmed: '今日签到未确认',
    none: '未识别到可领奖励',
    busy: '窗口占用，等待空闲',
    offline: '等待应用运行',
    unknown: '未确认，稍后检查',
  }
  if (
    !/^(claimed|already|ended|missing|pending|sleeping|external|inactive|receipt|unconfirmed|none|busy|offline|unknown)(?:\+(?:200|500|700|1300|1500|1800|2000))?$/.test(
      raw.trim(),
    ) ||
    (extra && name !== '豆包工作')
  )
    return { name, status: labels.unknown, claimed: false }
  return {
    name,
    status:
      (extra && code === 'none' ? '每日签到未确认' : labels[code]) +
      (extra ? ' · 额外 +' + extra + ' 点' : ''),
    claimed: code === 'claimed' || !!extra,
  }
}
function environment(a: Adapter) {
  if (process.platform !== 'win32' || a.custom || a.version === 'Demo' || !existsSync(a.desktop))
    throw Error()
  // Doubao is excluded from task dispatch. Reward access does not register an agent.
  if (a.name === '豆包工作' || a.name === 'ZCode') return verifiedPaths({ ...a, installed: true })
  const { SystemRoot, LOCALAPPDATA, TEMP, TMP } = process.env
  if (!SystemRoot || !LOCALAPPDATA || !['WorkBuddy', 'MiniMax Code', 'Kimi Code'].includes(a.name))
    throw Error()
  const file =
    a.name === 'Kimi Code'
      ? resolve('D:/Apps/KimiCode/Kimi Code.exe')
      : join(LOCALAPPDATA, 'Programs', a.name, a.name + '.exe')
  if (resolve(a.desktop).toLowerCase() !== file.toLowerCase()) throw Error()
  const real = realpathSync.native(file)
  const paths: Record<string, string> = {}
  if (a.name === 'WorkBuddy') {
    const dir = dirname(real)
    const versions = readdirSync(join(dir, 'versions'))
      .filter((n) => /^\d+(?:\.\d+){2,3}$/.test(n))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    for (const v of versions) {
      const child = join(dir, 'versions', v, 'WorkBuddy-app.exe')
      if (!existsSync(child) || realpathSync.native(child).toLowerCase() !== child.toLowerCase())
        continue
      paths.RITA_CHILD_PHYSICAL_PATH = child
      paths.RITA_CHILD_PATH = join(dirname(file), 'versions', v, 'WorkBuddy-app.exe')
      break
    }
  }
  return {
    SystemRoot,
    TEMP,
    TMP,
    WINDIR: SystemRoot,
    ...paths,
    RITA_PAGE_NAME: a.name === 'WorkBuddy' ? 'WorkBuddy-app' : a.name,
    RITA_EXPECTED_PATH: file,
    RITA_PHYSICAL_PATH: real,
  }
}
export async function rewardProbe(root: string, a: Adapter, verifyOnly = false, signal?: AbortSignal) {
  const env = { ...environment(a), RITA_REWARD: 'daily', RITA_VERIFY_ONLY: verifyOnly ? 'yes' : 'no' }
  const probe = () =>
    new Promise<string>((done) =>
      execFile(
        join(root, 'dist', 'quotaWindow.exe'),
        [],
        { env, signal, windowsHide: true, timeout: 17000, encoding: 'utf8', maxBuffer: 512 },
        (err, out) => done(err ? (err.killed || signal?.aborted ? 'pending' : 'unknown') : out.trim()),
      ),
    )
  return probe()
}
type Entry = {
  raw: string
  checked: number
  due: number
  attempts: number
  verifyOnly: boolean
  extra?: string
}
export type RewardState = {
  day: string
  automatic: boolean
  active: boolean
  entries: Partial<Record<Target, Entry>>
}
export type RewardView = {
  automatic: boolean
  active: boolean
  checking?: Target
  rows: (RewardResult & { checked: number; due: number })[]
}
function day(at: number) {
  const d = new Date(at)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-')
}
export function rewardDelay(raw: string, n: number) {
  const code = raw.split('+')[0]
  if (
    ['claimed', 'already'].includes(raw) ||
    /^(claimed|already)\+(200|500|700|1300|1500|1800|2000)$/.test(raw)
  )
    return 0
  if (code === 'busy') return [30, 60, 120, 300][Math.min(3, n - 1)] * 1000
  if (code === 'sleeping' || code === 'offline')
    return [60, 120, 180][Math.min(2, n - 1)] * 1000
  if (code === 'inactive' || code === 'ended' || code === 'external') return 3 * 3600000
  if (code === 'missing') return [5, 15, 30, 60][Math.min(3, n - 1)] * 60000
  if (code === 'none') return 3600000
  return Math.min(30, 2 ** Math.min(n, 5)) * 60000
}
// One serial worker across renderer reloads. Successful receipts expire at local midnight.
export function rewardQueue(
  probe: (name: Target, verifyOnly: boolean, signal: AbortSignal) => Promise<string>,
  save: (state: RewardState) => void,
  initial?: RewardState,
  now: () => number = Date.now,
) {
  let state: RewardState = initial ?? { day: day(now()), automatic: false, active: false, entries: {} }
  let checking: Target | undefined
  let flight: Promise<void> | undefined
  let controller: AbortController | undefined
  function roll() {
    const today = day(now())
    if (today !== state.day) {
      state = { day: today, automatic: state.automatic, active: state.automatic, entries: {} }
      save(state)
    }
  }
  function view(): RewardView {
    roll()
    return {
      active: state.active,
      automatic: state.automatic,
      checking,
      rows: rewardApps.map((name) => {
        const e = state.entries[name]
        const result = e
          ? rewardStatus(name, e.raw)
          : { name, claimed: false, status: state.active ? '等待检查' : '尚未检查' }
        if (e?.extra && !e.raw.includes('+')) {
          result.status += ' · 额外 +' + e.extra + ' 点'
          result.claimed = true
        }
        if (checking === name) result.status = '检查中…'
        return { ...result, checked: e?.checked || 0, due: state.active ? e?.due || 0 : 0 }
      }),
    }
  }
  function change(mode: 'start' | 'pause' | 'enable' | 'disable') {
    roll()
    if (mode === 'enable' || mode === 'disable') state.automatic = mode === 'enable'
    if (mode === 'pause') {
      state.active = false
      controller?.abort()
    }
    if (mode === 'start' || mode === 'enable') {
      state.active = true
      for (const name of rewardApps) {
        const e = state.entries[name]
        if (e?.due && checking !== name && now() - e.checked >= 30000) e.due = now()
      }
    }
    save(state)
  }
  async function run(signal: AbortSignal) {
    roll()
    const started = state.day
    for (const name of rewardApps) {
      if (!state.active || signal.aborted || day(now()) !== started) return
      const e = state.entries[name]
      if (e && (!e.due || e.due > now())) continue
      checking = name
      // Persist before crossing the process boundary. A crash may occur after the click.
      save({
        ...state,
        entries: {
          ...state.entries,
          [name]: {
            ...e,
            raw: 'pending',
            checked: now(),
            due: now() + 120000,
            attempts: 1,
            verifyOnly: true,
          },
        },
      })
      let raw = 'unknown'
      try {
        raw = await probe(name, !!e?.verifyOnly, signal)
      } catch {}
      if (day(now()) !== started || state.day !== started) return
      if (signal.aborted) raw = 'pending'
      const checked = now()
      const attempts = e?.raw === raw ? e.attempts + 1 : 1
      if (rewardStatus(name, raw).status === rewardStatus(name, 'unknown').status) raw = 'unknown'
      const delay = rewardDelay(raw, attempts)
      const extra = rewardStatus(name, raw).claimed ? raw.split('+')[1] : undefined
      state.entries[name] = {
        raw,
        attempts,
        checked,
        due: delay ? checked + delay : 0,
        verifyOnly: !!e?.verifyOnly || raw.startsWith('pending'),
        extra: extra || e?.extra,
      }
      save(state)
    }
  }
  function tick() {
    if (!flight) {
      controller = new AbortController()
      flight = run(controller.signal).finally(() => {
        checking = undefined
        controller = undefined
        flight = undefined
      })
    }
    return flight
  }
  return { view, change, tick, interrupt: () => controller?.abort() }
}
