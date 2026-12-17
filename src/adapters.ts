import { desktopPath, cliDirs } from './windowsInstalls.ts'
import { execFile } from 'node:child_process'
import { isClaudeDeepSeek } from './claudeModels.ts'
import { isMiMoApi } from './mimoProfile.ts'
import { join, dirname, isAbsolute, extname } from 'node:path'
import { readFileSync, statSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
export const names = [
  'WorkBuddy',
  'MiniMax Code',
  'MiMo Code',
  'DSH',
  'OpenCode',
  'Kimi Code',
  'StepCode',
  'Pi Agent Desktop',
  '千问办公',
  'Codex CLI',
  'Claude Code',
  'Qwen Code',
  'GitHub Copilot',
  'Antigravity CLI',
  'ZCode',
  '豆包工作',
] as const
export type Name = (typeof names)[number]
export interface Command {
  custom?: boolean
  sandbox?: { root: string; readOnly?: boolean; native?: Name; filesOnly?: boolean }
  exe: string
  args: string[]
  node?: boolean
  loopback?: boolean
  rpc?: 'pi' | 'step'
  print?: 'codex' | 'claude' | 'zcode'
}
export interface Adapter {
  name: Name
  desktop: string
  installed: boolean
  entry: string
  version: string
  cmd: Command | null
  launcherOnly: boolean
  custom: boolean
  help: string
}
// The signed-in ZCode desktop window is the transport. Its bundled CLI cannot
// choose the trial model. Never replace this fixed route with an executable
// chosen in Settings, or use the window as a generic CLI.
export let zcodeApp = desktopPath('ZCode')
export function zcodeWindow(a: Adapter) {
  return (
    a.name === 'ZCode' &&
    a.installed &&
    !a.custom &&
    !a.launcherOnly &&
    a.version !== 'Demo' &&
    a.desktop === zcodeApp &&
    a.entry === zcodeApp &&
    a.cmd?.print === 'zcode' &&
    !a.cmd.custom &&
    !a.cmd.node &&
    !a.cmd.rpc &&
    a.cmd.args.length === 0 &&
    isAbsolute(a.cmd.exe) &&
    /[\\/]dist[\\/]desktopTask\.exe$/i.test(a.cmd.exe)
  )
}
export function nativeEnv(command: Command, base = process.env) {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (
      !/(?:API_?KEY|_TOKEN|SECRET|PASSWORD|COOKIE|AUTHORIZATION|_CREDENTIALS|^ELECTRON_|^NODE_OPTIONS|^NODE_PATH|^RITACODE_)/i.test(
        k,
      )
    )
      env[k] = v
  }
  if (command.print) {
    for (const k of Object.keys(env))
      if (
        /^(?:CODEX_THREAD_ID|CODEX_INTERNAL_.*|CODEX_SHELL.*|CODEX_CI|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SESSION_ID)$/i.test(
          k,
        )
      )
        delete env[k]
  }
  if (command.loopback) {
    const bypass = [env.NO_PROXY || env.no_proxy, 'localhost', '127.0.0.1', '::1']
      .filter(Boolean)
      .join(',')
    env.NO_PROXY = env.no_proxy = bypass
  }
  if (command.rpc === 'pi') {
    const profile = join(env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), 'PiDesktopProfile')
    env.PI_CODING_AGENT_DIR = join(profile, 'agent')
    env.PI_CODING_AGENT_SESSION_DIR = join(profile, 'sessions')
  }
  if (command.node) env.ELECTRON_RUN_AS_NODE = '1'
  return env
}
function file(p: string) {
  try {
    return !!(p && isAbsolute(p) && statSync(p, { throwIfNoEntry: false })?.isFile())
  } catch {
    return false
  }
}
function version(path: string) {
  try {
    return String(JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).version)
  } catch {
    return ''
  }
}
function qoderPaths(base: string) {
  try {
    return readdirSync(base)
      .filter((d) => /^\d+(?:\.\d+)+-\d+$/.test(d))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((d) => join(base, d, 'resources/bin/qoderclicn.exe'))
  } catch {
    return []
  }
}
function isPackagePrefix(dir: string) {
  return (
    /[\\/](?:npm|pnpm|pnpm-global)$/i.test(dir) ||
    dir === process.env.npm_config_prefix ||
    dir === process.env.NPM_CONFIG_PREFIX
  )
}
export function codexEntries(
  user = homedir(),
  roaming = process.env.APPDATA || join(user, 'AppData/Roaming'),
) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const vendor = join(
    roaming,
    'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-' + arch,
    'vendor',
    (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc',
  )
  return [
    join(vendor, 'bin/codex.exe'),
    join(vendor, 'codex/codex.exe'),
    join(user, '.local/bin/codex.exe'),
  ]
}
export function discover(
  root: string,
  overrides: Partial<Record<Name, string>> = {},
  demo = false,
): Adapter[] {
  if (!demo) zcodeApp = desktopPath('ZCode')
  const dirs = cliDirs()
  const user = homedir(),
    npm = join(process.env.APPDATA || join(user, 'AppData/Roaming'), 'npm/node_modules')
  const native = join(root, 'native/node_modules'),
    wb = join(native, '@tencent-ai/codebuddy-code'),
    mm = join(native, '@minimax-ai/code'),
    mi = join(npm, '@mimo-ai/cli')
  const dsh = desktopPath('DSH'),
    oc = dirname(desktopPath('OpenCode'))
  const node = [
    join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs/node.exe'),
    ...dirs.map((p) => join(p, 'node.exe')),
  ].find(file)
  const pi = join(npm, '@earendil-works/pi-coding-agent'),
    step = join(root, 'native/step')
  const local = process.env.LOCALAPPDATA || join(user, 'AppData/Local')
  const codex = join(npm, '@openai/codex'),
    claude = join(npm, '@anthropic-ai/claude-code'),
    qwen = join(npm, '@qwen-code/qwen-code')
  const rpcArgs = [
    '--mode',
    'rpc',
    '--no-session',
    '--no-tools',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
  ]
  const config: Record<
    Name,
    { desktop: string; list: string[]; args: string[]; bin?: string; pkg?: string; help: string }
  > = {
    'Codex CLI': {
      bin: 'codex',
      desktop: '',
      pkg: codex,
      list: codexEntries(),
      args: [],
      help: '使用 Codex CLI 的 ChatGPT 登录。临时只读任务，近期对话由 Rita 传递。',
    },
    'Claude Code': {
      bin: 'claude',
      desktop: '',
      pkg: claude,
      list: [join(claude, 'bin/claude.exe'), join(user, '.local/bin/claude.exe')],
      args: [],
      help: '按 Claude Code 用户配置使用 DeepSeek API 或原生 OAuth，仅用于文本对话和复核。',
    },
    'Qwen Code': {
      bin: 'qwen',
      desktop: '',
      pkg: qwen,
      list: [join(qwen, 'cli-entry.js'), join(qwen, 'cli.js'), join(local, 'qwen-code/bin/qwen.exe')],
      args: ['--acp', '--approval-mode', 'default'],
      help: '独立 Qwen Code CLI，使用本机原生登录和模型配置，与千问办公分开管理。',
    },
    'GitHub Copilot': {
      bin: 'copilot',
      desktop: '',
      list: [join(local, 'GitHubCopilotCLI/copilot.exe')],
      args: ['--acp', '--no-auto-update'],
      help: '使用 GitHub Copilot CLI，需在原生终端中登录并具有可用权益。',
    },
    'Antigravity CLI': {
      bin: 'agy',
      desktop: '',
      list: [join(local, 'agy/bin/agy.exe')],
      args: ['acp'],
      help: '使用 agy 的 ACP 会话，实际可用模型和额度取决于原生登录。',
    },
    'Kimi Code': {
      desktop: desktopPath('Kimi Code'),
      list: [join(user, '.kimi-code/bin/kimi.exe')],
      args: ['acp'],
      bin: 'kimi',
      help: '请在 Kimi CLI 中登录，选择 kimi-code/ 会员模型。空会话不代表授权有效。',
    },
    千问办公: {
      desktop: desktopPath('千问办公'),
      list: qoderPaths(dirname(desktopPath('千问办公'))),
      args: ['--acp', '--permission-mode', 'default'],
      help: '使用千问办公内置 Qoder CLI 国内版，需单独核对登录与权益。',
    },
    'Pi Agent Desktop': {
      bin: 'pi',
      desktop: desktopPath('Pi Agent Desktop'),
      list: [join(pi, 'dist/bundle/cli.js')],
      pkg: pi,
      args: rpcArgs,
      help: 'Pi CLI · 使用桌面专用配置目录，仅聊天。请核对模型与费用来源。',
    },
    StepCode: {
      bin: 'step',
      desktop: desktopPath('StepCode'),
      list: [join(step, 'step.exe')],
      pkg: step,
      args: [
        ...rpcArgs,
        '--no-update-check',
        '--approval-mode',
        'confirm',
        '--non-interactive-approval',
        'deny',
      ],
      help: '使用独立 Step CLI，仅聊天。桌面登录与额度共享情况待核对。',
    },
    ZCode: {
      desktop: zcodeApp,
      list: [zcodeApp],
      args: [],
      help: '使用已登录的 ZCode 窗口，每轮新建任务并带入对话。仅文字，需保持窗口空闲、变更前确认，不选择项目。',
    },
    豆包工作: {
      desktop: desktopPath('豆包工作'),
      list: [],
      args: [],
      help: '历史记录保留，未连接原生会话接口。',
    },
    WorkBuddy: {
      bin: 'codebuddy',
      desktop: desktopPath('WorkBuddy'),
      list: [
        join(wb, 'bin/codebuddy'),
        join(npm, '@tencent-ai/codebuddy-code/bin/codebuddy'),
        join(user, '.local/bin/codebuddy.exe'),
      ],
      args: ['--acp', '--permission-mode', 'default'],
      pkg: wb,
      help: '使用国内个人账号。体验版可能没有 CLI 权益，需核对套餐与积分。',
    },
    'MiniMax Code': {
      bin: 'mcode',
      desktop: desktopPath('MiniMax Code'),
      list: [
        join(mm, 'cli.js'),
        join(npm, '@minimax-ai/code/cli.js'),
        join(user, '.local/bin/mcode.exe'),
      ],
      args: ['acp'],
      pkg: mm,
      help: '使用 MiniMax 官方 CLI，需核对登录区域和 Token Plan。',
    },
    'MiMo Code': {
      bin: 'mimo',
      desktop: desktopPath('MiMo Code'),
      list: [join(mi, 'vendor/mimo.exe')],
      args: ['acp'],
      pkg: mi,
      help: '使用 MiMo 原生模型。已识别的官方小米 API 配置按 API 额度计费。',
    },
    DSH: {
      bin: 'dsh',
      desktop: dsh,
      list: [dsh],
      args: ['--profile', 'acp'],
      help: '使用桌面版内置启动器，隔离连接使用独立的 DSH_HOME。',
    },
    OpenCode: {
      bin: 'opencode',
      desktop: desktopPath('OpenCode'),
      list: [join(oc, 'resources/opencode-cli.exe')],
      args: ['acp'],
      help: '原生供应商可能使用付费 API，发送前请核对模型。',
    },
  }
  return names.map((name) => {
    const c = config[name],
      launcherOnly = name === '豆包工作',
      custom = !launcherOnly && name !== 'ZCode' && !!overrides[name]
    const entry =
      (custom ? overrides[name] : undefined) ||
      [
        ...c.list,
        ...dirs.flatMap((dir) => {
          const candidates = c.bin ? [join(dir, c.bin + '.exe')] : []
          if (!isPackagePrefix(dir)) return candidates
          const modules = join(dir, 'node_modules')
          for (const target of c.list) {
            if (target.startsWith(npm + '\\'))
              candidates.push(join(modules, target.slice(npm.length + 1)))
          }
          if (name === 'OpenCode')
            candidates.push(
              join(modules, 'opencode-windows-x64/bin/opencode.exe'),
              join(modules, 'opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe'),
            )
          return candidates
        }),
      ].find(file) ||
      ''
    let cmd: Command | null = null
    if (file(entry)) {
      if (name === 'ZCode') {
        const helper = join(root, 'dist', 'desktopTask.exe')
        if (file(helper)) cmd = { exe: helper, args: [], print: 'zcode' }
      } else if (name === 'DSH' && /DeepSeek Harness\.exe$/i.test(entry))
        cmd = {
          exe: entry,
          node: true,
          args: [
            '--expose-internals',
            join(
              dirname(entry),
              'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js',
            ),
            ...c.args,
          ],
        }
      else if (extname(entry).toLowerCase() === '.exe') cmd = { exe: entry, args: c.args }
      else if (node && /(\.[cm]?js|[\\/]codebuddy)$/i.test(entry))
        cmd = { exe: node, args: [entry, ...c.args] }
    }
    if (cmd && name === 'Codex CLI') cmd.print = 'codex'
    if (cmd && name === 'Claude Code') {
      cmd.print = 'claude'
      if (custom) cmd.custom = true
    }
    if (cmd && name === 'MiMo Code') {
      cmd.loopback = true
      if (custom) cmd.custom = true
    }
    if (cmd && name === 'StepCode') cmd.rpc = 'step'
    if (cmd && name === 'Pi Agent Desktop') cmd.rpc = 'pi'
    if (demo && !launcherOnly)
      cmd = { exe: process.execPath, node: true, args: [join(root, 'dist/fake.mjs')] }
    return {
      name,
      desktop: c.desktop,
      installed: !launcherOnly && file(c.desktop),
      entry,
      custom,
      launcherOnly,
      version: demo ? 'Demo' : !custom && c.pkg && entry.startsWith(c.pkg) ? version(c.pkg) : '',
      cmd,
      help: c.help,
    }
  })
}

export function kimiOAuth(raw: string) {
  const rows = raw.split(/\r?\n/).filter((line) => /^(?:managed:)?kimi-code\s/i.test(line.trim()))
  return (
    rows.length === 1 &&
    /^managed:kimi-code\s+type=kimi\s+models=[1-9]\d*\s+source=oauth\s*$/i.test(rows[0].trim())
  )
}
export type Channel =
  | '检测到 Kimi Code OAuth 配置'
  | 'OAuth Token Plan'
  | 'API Key 或其他供应商'
  | '未识别'
  | 'ChatGPT 登录'
  | 'Claude 原生 OAuth'
  | 'DeepSeek API'
  | '小米 API'
  | 'ZCode 原生套餐'
  | '需登录'
export function minimaxChannel(raw: string): Channel {
  try {
    const data = JSON.parse(raw)
    const active = data.providers.filter((p: any) => p.active)
    if (
      active.length === 1 &&
      active[0].providerId === 'minimax_oauth' &&
      data.minimaxModelSource === 'token_plan'
    )
      return 'OAuth Token Plan'
    if (active.length) return 'API Key 或其他供应商'
  } catch {}
  return '未识别'
}
export function channel(a: Adapter): Promise<Channel | undefined> {
  if (a.cmd?.print === 'zcode') return Promise.resolve(zcodeWindow(a) ? 'ZCode 原生套餐' : '未识别')
  if (a.name === 'MiMo Code' && a.cmd && !a.custom && isMiMoApi(a.cmd))
    return Promise.resolve('小米 API')
  if (a.cmd?.print) {
    const cmd = a.cmd
    if (!a.custom && isClaudeDeepSeek(cmd)) return Promise.resolve('DeepSeek API')
    const codex = cmd.print === 'codex'
    return new Promise((resolve) =>
      execFile(
        cmd.exe,
        [...cmd.args, ...(codex ? ['login', 'status'] : ['auth', 'status', '--json'])],
        { windowsHide: true, env: nativeEnv(cmd), timeout: 15000, maxBuffer: 32000 },
        (err, out, stderr) => {
          if (codex) {
            const result = out + '\n' + stderr
            if (!err && /logged in (?:with|via|using) chatgpt\b/i.test(result))
              return resolve('ChatGPT 登录')
            if (/not logged in/i.test(result)) return resolve('需登录')
            return resolve(/api key/i.test(result) ? 'API Key 或其他供应商' : '未识别')
          }
          try {
            const data = JSON.parse(out)
            if (data.loggedIn === false) return resolve('需登录')
            if (
              !err &&
              data.loggedIn === true &&
              ['oauth_token', 'claude.ai'].includes(data.authMethod) &&
              data.apiProvider === 'firstParty'
            )
              return resolve('Claude 原生 OAuth')
            if (data.loggedIn === true) return resolve('API Key 或其他供应商')
          } catch {}
          resolve('未识别')
        },
      ),
    )
  }
  if (a.name === 'Kimi Code' && a.cmd && !a.custom) {
    const cmd = a.cmd
    return new Promise((resolve) =>
      execFile(
        cmd.exe,
        ['provider', 'list'],
        { windowsHide: true, env: nativeEnv(cmd), timeout: 15000, maxBuffer: 32000 },
        (err, out) => resolve(!err && kimiOAuth(out) ? '检测到 Kimi Code OAuth 配置' : '未识别'),
      ),
    )
  }
  if (a.name !== 'MiniMax Code' || a.custom || !a.cmd || !a.entry.endsWith('cli.js'))
    return Promise.resolve(undefined)
  const cmd = a.cmd
  return new Promise((resolve) =>
    execFile(
      cmd.exe,
      [a.entry, 'provider', 'list', '--json'],
      { windowsHide: true, env: nativeEnv(cmd), timeout: 20000, maxBuffer: 512 * 1024 },
      (err, out) => resolve(err ? '未识别' : minimaxChannel(out)),
    ),
  )
}

// Restrict the authentication response to a masked display name, never the full metadata.
export function workBuddyAlias(response: any): string {
  const nickname = response?._meta?.['codebuddy.ai/userinfo']?.userNickname
  if (typeof nickname !== 'string' || !nickname.trim()) return ''
  const first = [...nickname.trim()][0]
  return /^[\p{L}\p{N}]$/u.test(first) ? ' · ' + first + '***' : ''
}
