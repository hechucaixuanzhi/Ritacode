import { opendir, readFile, stat } from 'node:fs/promises'
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Adapter } from './adapters.ts'
import type { CliCandidate } from './cliSpec.ts'

// Discovery is passive. Match exact agent commands, never arbitrary executables,
// IDE helpers, MCP servers, API clients, or whatever happens to contain "ai".
const agents = new Map<string, [string, ...string[]]>([
  ['claude', ['Claude Code', '@anthropic-ai/claude-code']],
  ['codex', ['Codex CLI', '@openai/codex']],
  ['qwen', ['Qwen Code', '@qwen-code/qwen-code']],
  ['copilot', ['GitHub Copilot', '@github/copilot']],
  ['agy', ['Antigravity CLI']],
  ['gemini', ['Gemini CLI', '@google/gemini-cli']],
  ['opencode', ['OpenCode', 'opencode-ai']],
  ['codebuddy', ['CodeBuddy', '@tencent-ai/codebuddy-code']],
  ['mcode', ['MiniMax Code', '@minimax-ai/code']],
  ['mimo', ['MiMo Code', '@mimo-ai/cli']],
  ['pi', ['Pi', '@earendil-works/pi-coding-agent', '@mariozechner/pi-coding-agent']],
  ['qodercli', ['Qoder CLI']],
  ['qoderclicn', ['Qoder CLI 国内版']],
  ['kimi', ['Kimi Code']],
  ['step', ['StepCode']],
  ['dsh', ['DeepSeek Harness']],
  ['t3', ['T3 Code']],
  ['cursor-agent', ['Cursor Agent']],
  ['aider', ['Aider']],
  ['amp', ['Amp', '@sourcegraph/amp']],
  ['auggie', ['Augment CLI', '@augmentcode/auggie']],
  ['droid', ['Factory Droid']],
  ['cline', ['Cline', 'cline']],
  ['kilocode', ['Kilo Code', '@kilocode/cli']],
  ['kiro-cli', ['Kiro CLI']],
  ['goose', ['Goose']],
  ['crush', ['Crush']],
  ['vibe', ['Mistral Vibe']],
  ['openhands', ['OpenHands']],
  ['iflow', ['iFlow CLI', '@iflow-ai/iflow-cli']],
  ['llxprt', ['LLxprt Code', '@vybestack/llxprt-code']],
])
const registered: Record<string, string> = {
  WorkBuddy: 'codebuddy',
  'MiniMax Code': 'mcode',
  'MiMo Code': 'mimo',
  DSH: 'dsh',
  OpenCode: 'opencode',
  'Kimi Code': 'kimi',
  StepCode: 'step',
  'Pi Agent Desktop': 'pi',
  千问办公: 'qoderclicn',
  'Qwen Code': 'qwen',
  'GitHub Copilot': 'copilot',
  'GitHub Copilot CLI': 'copilot',
  'Claude Code': 'claude',
  'Codex CLI': 'codex',
  'Antigravity CLI': 'agy',
}

const blocked =
  /(?:^|[\\/])(?:xwh(?:\.[\w-]+)?|x\.?w-harness(?:[.-][\w.-]+)?|[^\\/]*[-.]mcp(?:[-.][^\\/]*)?|mcp(?:[.-][^\\/]*)?)(?:[\\/]|$)/i
const inactive =
  /(?:^|[\\/])(?:windowsapps|copilot-shim|system32|syswow64|\.codex[\\/]tmp|node_modules[\\/]\.bin)(?:[\\/]|$)/i
const extensions = ['.exe', '.mjs', '.cjs', '.js', '.cmd', '.bat', '.ps1']

function local(path: string) {
  return (
    typeof path === 'string' &&
    isAbsolute(path) &&
    !/[\0-\x1f]/.test(path) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/][^:]+$/i.test(path)) &&
    !blocked.test(path)
  )
}
function existing(path: string) {
  try {
    if (!local(path)) return
    const real = realpathSync.native(path)
    if (local(real) && !inactive.test(real) && statSync(real).isFile()) return real
  } catch {
    /* A missing, inaccessible or stale shim is not an installed CLI. */
  }
}

function candidate(name: string, path: string, source: string): CliCandidate {
  return {
    name,
    displayName: agents.get(name)?.[0] || name,
    path: resolve(path),
    source,
    category: 'AI 助手',
  }
}

export function customCli(path: string): CliCandidate {
  if (!local(path) || !extensions.includes(extname(path).toLowerCase()) || !existing(path))
    throw Error('请指定本机可用的 AI Agent CLI 文件')
  return candidate(basename(path, extname(path)).toLowerCase(), path, '手动添加')
}

function inside(root: string, path: string) {
  const tail = relative(root, path)
  return tail && !isAbsolute(tail) && tail !== '..' && !tail.startsWith('..' + sep)
}

// Only read manifests belonging to supported packages. Never inspect the
// contents of scripts, shell profiles, auth files, or arbitrary node_modules.
async function npmEntry(prefix: string, name: string, pkg: string, adapters: Adapter[]) {
  const root = join(prefix, 'node_modules', pkg)
  const file = join(root, 'package.json')
  try {
    const packageRoot = realpathSync.native(root)
    if (
      !local(packageRoot) ||
      inactive.test(packageRoot) ||
      !inside(packageRoot, realpathSync.native(file))
    )
      return
    const meta = await stat(file)
    if (!meta.isFile() || meta.size > 128 * 1024) return
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (data.name !== pkg) return
    const bin = typeof data.bin === 'string' ? data.bin : data.bin?.[name]
    if (typeof bin !== 'string' || isAbsolute(bin)) return
    const target = resolve(root, bin)
    if (!inside(root, target)) return
    // Some npm programs (notably Codex and MiMo) ship a JS shim around
    // the platform binary that Ritacode already runs directly.
    const native = adapters.find(
      (a) => registered[a.name] === name && !a.custom && a.entry && inside(root, a.entry),
    )
    const entry = native?.entry || target
    if (!extensions.includes(extname(entry).toLowerCase()) && basename(entry) !== 'codebuddy') return
    const real = existing(entry)
    if (!real || !inside(packageRoot, real)) return
    const version =
      typeof data.version === 'string' && /^[\w.+-]{1,80}$/.test(data.version) ? data.version : undefined
    return { ...candidate(name, entry, '全局 npm'), packageName: pkg, version }
  } catch {
    return
  }
}

async function scanDir(dir: string, source: string, npm: boolean, adapters: Adapter[]) {
  const rows: CliCandidate[] = []
  const files = new Map<string, string>()
  try {
    const canonical = realpathSync.native(dir)
    if (!local(canonical) || inactive.test(canonical)) return rows
    const handle = await opendir(dir)
    let count = 0
    for await (const f of handle) {
      if (++count > 1024) break
      if (!f.isFile() && !f.isSymbolicLink()) continue
      const ext = extname(f.name).toLowerCase()
      if (!extensions.includes(ext)) continue
      const name = basename(f.name, extname(f.name)).toLowerCase()
      if (!agents.has(name)) continue
      // A desktop T3 uninstall can leave its t3.cmd launcher behind.
      if (name === 't3' && ext !== '.exe') continue
      const prev = files.get(name)
      if (!prev || extensions.indexOf(ext) < extensions.indexOf(extname(prev).toLowerCase()))
        files.set(name, join(dir, f.name))
    }
  } catch {
    return rows
  }
  const work = []
  for (const [name, [, ...packages]] of agents) {
    const file = files.get(name)
    if (!file && !npm) continue
    work.push(
      (async () => {
        if (!file || !/\.exe$/i.test(file)) {
          for (const pkg of packages) {
            const found = await npmEntry(dir, name, pkg, adapters)
            if (found) {
              rows.push(source === '全局 pnpm' ? { ...found, source } : found)
              return
            }
          }
        }
        if (file) rows.push(candidate(name, file, source))
      })(),
    )
  }
  await Promise.all(work)
  return rows
}

export async function discoverClis(
  adapters: Adapter[],
  options: { home?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<CliCandidate[]> {
  const home = options.home ?? homedir(),
    env = options.env ?? process.env
  const localData = env.LOCALAPPDATA || join(home, 'AppData/Local')
  const roaming = env.APPDATA || join(home, 'AppData/Roaming')
  const dirs = new Map<string, { path: string; source: string; npm: boolean }>()
  const systemRoot = env.SystemRoot || env.SYSTEMROOT
  function add(path: string | undefined, source: string, npm = false) {
    if (!path || !local(path) || dirs.size >= 96) return
    const dir = resolve(path)
    if (
      inactive.test(dir) ||
      blocked.test(dir) ||
      (systemRoot && (relative(systemRoot, dir) === '' || inside(systemRoot, dir)))
    )
      return
    const key = dir.toLowerCase()
    if (!dirs.has(key)) dirs.set(key, { path: dir, source, npm })
  }
  add(join(roaming, 'npm'), '全局 npm', true)
  add(join(localData, 'pnpm-global'), '全局 pnpm', true)
  add(env.npm_config_prefix || env.NPM_CONFIG_PREFIX, '全局 npm', true)
  add(env.PNPM_HOME, '全局 pnpm')
  for (const leaf of [
    '.local/bin',
    '.cargo/bin',
    '.bun/bin',
    '.npm-global/bin',
    '.kimi-code/bin',
    '.opencode/bin',
    '.factory/bin',
    '.cursor/bin',
    'scoop/shims',
    'go/bin',
    'bin',
  ])
    add(join(home, leaf), '用户目录')
  for (const leaf of [
    'agy/bin',
    'GitHubCopilotCLI',
    'qwen-code/bin',
    'Microsoft/WinGet/Links',
    'pnpm/bin',
  ])
    add(join(localData, leaf), '用户安装')
  for (const part of (env.PATH || env.Path || '').split(delimiter))
    add(part.trim().replace(/^"(.+)"$/, '$1'), 'PATH')

  const found = new Map<string, CliCandidate>()
  function keep(row: CliCandidate) {
    const real = existing(row.path)?.toLowerCase()
    if (!real) return
    const previous = found.get(real)
    if (!previous) found.set(real, row)
    else if (row.packageName) {
      previous.packageName = row.packageName
      previous.version ||= row.version
    }
  }
  for (const a of adapters) {
    if (!a.cmd || a.cmd.print === 'zcode' || a.launcherOnly || !a.entry || !local(a.entry)) continue
    const name = registered[a.name] || basename(a.entry, extname(a.entry)).toLowerCase()
    keep({
      ...candidate(name, a.entry, '会话入口'),
      agent: a.name,
      displayName: a.name,
      version: a.version || undefined,
    })
  }
  const roots = [...dirs.values()]
  for (let i = 0; i < roots.length; i += 8) {
    const batch = await Promise.all(
      roots.slice(i, i + 8).map((d) => scanDir(d.path, d.source, d.npm, adapters)),
    )
    for (const rows of batch) for (const row of rows) keep(row)
  }
  return [...found.values()].sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      Number(!!b.agent) - Number(!!a.agent) ||
      a.path.localeCompare(b.path),
  )
}
