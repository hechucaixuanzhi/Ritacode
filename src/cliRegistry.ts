import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import type { Adapter, Name } from './adapters.ts'
import type { Store } from './store.ts'
import type { CliAction, CliCandidate, CliCatalog, CliEntry, CliReport } from './cliSpec.ts'
import { discoverClis, customCli } from './cliDiscovery.ts'
import { executable, fileStamp, probe, terminal } from './cliRuntime.ts'

type Settings = {
  manual: CliCandidate[]
  favorites: string[]
  hidden: string[]
  manualStart: Name[]
}
type Host = {
  pick: () => Promise<string>
  confirm: (path: string) => Promise<boolean>
  launch: typeof terminal
}
const idOf = (file: string) => createHash('sha256').update(resolve(file).toLowerCase()).digest('hex')
const toggle = <T>(list: T[], v: T, on: boolean) =>
  on ? [...new Set([...list, v])] : list.filter((x) => x !== v)
function demoEntries(agents: Adapter[]): CliCandidate[] {
  const names: Partial<Record<Name, string>> = {
    'Codex CLI': 'codex',
    'Claude Code': 'claude',
    'Qwen Code': 'qwen',
    'GitHub Copilot': 'copilot',
    'Antigravity CLI': 'agy',
    'MiniMax Code': 'mcode',
    WorkBuddy: 'codebuddy',
  }
  const list = agents
    .filter((a) => !a.launcherOnly)
    .map((a) => {
      const name = names[a.name] || a.name.toLowerCase().replaceAll(' ', '-')
      return {
        name,
        displayName: a.name,
        path: resolve('demo-agents', name + '.exe'),
        source: '演示入口',
        category: 'AI 助手' as const,
        agent: a.name,
      }
    })
  return [
    ...list,
    {
      name: 'other-agent',
      displayName: 'Other Agent',
      category: 'AI 助手',
      path: resolve('demo-agents/other-agent.exe'),
      source: '演示入口',
    },
  ]
}

export class CliRegistry {
  private settings: Settings
  private entries = new Map<string, CliEntry>()
  private stamps = new Map<string, string>()
  private trusted = new Map<string, string>()
  private checks = new Map<string, { stamp: string; result: CliReport }>()
  private at = 0
  private scanning?: Promise<void>
  private active = new Map<string, AbortController>()
  private closed = false
  host: Host = { pick: async () => '', confirm: async () => false, launch: terminal }
  constructor(
    private db: Store,
    private dir: string,
    private demo: boolean,
    private adapters: () => Adapter[],
  ) {
    this.settings = db.get('agentCli', { manual: [], favorites: [], hidden: [], manualStart: [] })
  }
  auto(name: Name) {
    return !this.settings.manualStart.includes(name)
  }
  private save() {
    if (this.closed) throw Error('程序正在退出')
    this.db.set('agentCli', this.settings)
  }
  private view(): CliCatalog {
    return {
      entries: [...this.entries.values()].map((e) => ({
        ...e,
        favorite: this.settings.favorites.includes(e.id),
        hidden: this.settings.hidden.includes(e.id),
        autoConnect: e.agent ? this.auto(e.agent) : undefined,
      })),
      scannedAt: this.at,
      demo: this.demo,
    }
  }
  private async scan() {
    if (!this.scanning)
      this.scanning = this.discover().finally(() => {
        this.scanning = undefined
      })
    await this.scanning
  }
  private async discover() {
    const candidates = this.demo ? demoEntries(this.adapters()) : await discoverClis(this.adapters())
    const entries = new Map<string, CliEntry>(),
      stamps = new Map<string, string>()
    const add = (item: CliCandidate, custom: boolean) => {
      const id = idOf(item.path)
      if (entries.has(id)) return
      const stamp = this.demo ? 'demo' : fileStamp(item.path)
      const agent = custom
        ? undefined
        : this.adapters().find(
            (a) => a.name === item.agent && a.cmd && (this.demo || (a.entry && idOf(a.entry) === id)),
          )?.name
      const check = this.checks.get(id)
      entries.set(id, {
        ...item,
        agent,
        id,
        available: !!stamp,
        executable: !!stamp && (this.demo || executable(item)),
        custom,
        favorite: false,
        hidden: false,
        check: check?.stamp === stamp ? check.result : undefined,
      })
      stamps.set(id, stamp)
    }
    for (const item of candidates) add(item, false)
    for (const item of this.settings.manual) add(item, true)
    this.entries = entries
    this.stamps = stamps
    this.at = Date.now()
  }
  private current(item: CliEntry, stamp: string) {
    if (
      this.closed ||
      !stamp ||
      this.stamps.get(item.id) !== stamp ||
      (!this.demo && fileStamp(item.path) !== stamp)
    )
      throw Error('入口已更改或失效，请重新扫描')
  }
  async action(p: CliAction): Promise<CliCatalog | CliReport | true> {
    if (this.closed) throw Error('程序正在退出')
    if (!this.at || p.op === 'cliScan' || p.op === 'cliList') await this.scan()
    if (p.op === 'cliList' || p.op === 'cliScan') return this.view()
    const prefs = this.settings
    if (p.op === 'cliAdd') {
      if (this.demo) throw Error('演示模式不能添加真实程序')
      const path = await this.host.pick()
      if (!path) return this.view()
      const item = customCli(path)
      if (
        this.entries.has(idOf(item.path)) ||
        prefs.manual.some((e) => idOf(e.path) === idOf(item.path))
      )
        throw Error('该入口已存在，请检查列表或已隐藏项')
      prefs.manual.push(item)
      this.save()
      await this.scan()
      return this.view()
    }
    const item = 'id' in p ? this.entries.get(p.id) : undefined
    if (!item) throw Error('未找到该 Agent CLI，请重新扫描')
    const id = item.id
    if (this.active.has(id)) throw Error('此入口正在检查，请稍候')
    if (p.op === 'cliRemove') {
      if (!item.custom) throw Error('自动发现的入口可隐藏，不能移除')
      prefs.manual = prefs.manual.filter((e) => idOf(e.path) !== id)
      prefs.hidden = toggle(prefs.hidden, id, false)
      prefs.favorites = toggle(prefs.favorites, id, false)
      this.trusted.delete(id)
      this.checks.delete(id)
      this.stamps.delete(id)
      this.entries.delete(id)
      this.save()
      return this.view()
    }
    if (p.op === 'cliFavorite' || p.op === 'cliHide' || p.op === 'cliAuto') {
      if (typeof p.value !== 'boolean') throw Error('请使用有效的开关值')
      if (p.op === 'cliAuto') {
        if (!item.agent) throw Error('该入口尚无会话适配器')
        prefs.manualStart = toggle(prefs.manualStart, item.agent, !p.value)
      } else if (p.op === 'cliFavorite') prefs.favorites = toggle(prefs.favorites, id, p.value)
      else prefs.hidden = toggle(prefs.hidden, id, p.value)
      this.save()
      return this.view()
    }
    if (p.op !== 'cliCheck' && p.op !== 'cliHelp' && p.op !== 'cliTerminal') throw Error('未知 CLI 操作')
    if (!item.executable) throw Error('此入口不支持直接启动')
    const stamp = this.stamps.get(id) || ''
    this.current(item, stamp)
    const ctl = new AbortController()
    this.active.set(id, ctl)
    try {
      // Standard adapters have already been explicitly installed or approved.
      // Never auto-execute additional executables discovered on PATH.
      if (!this.demo && !item.agent && this.trusted.get(id) !== stamp) {
        if (!(await this.host.confirm(item.path))) throw Error('未运行该入口')
        this.current(item, stamp)
        this.trusted.set(id, stamp)
      }
      if (p.op === 'cliTerminal') return this.demo ? true : await this.host.launch(item, p.cwd)
      const help = p.op === 'cliHelp'
      const folder = join(this.dir, 'cli-checks')
      if (!this.demo) mkdirSync(folder, { recursive: true })
      const result = this.demo
        ? {
            ok: true,
            at: Date.now(),
            text: help ? 'Usage: ' + item.name + ' --help' : item.name + ' 1.0.0',
          }
        : await probe(item, folder, help, ctl.signal)
      this.current(item, stamp)
      if (help) return result
      this.checks.set(id, { stamp, result })
      this.entries.get(id)!.check = result
      return this.view()
    } finally {
      this.active.delete(id)
    }
  }
  close() {
    this.closed = true
    for (const ctl of this.active.values()) ctl.abort()
  }
}
