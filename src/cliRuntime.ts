import { execFile } from 'node:child_process'
import { isAbsolute, join, extname } from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { clean } from './acp.ts'
import { nativeEnv } from './adapters.ts'
import type { CliCandidate, CliReport } from './cliSpec.ts'

const win = process.platform === 'win32'
const powershell = join(
  process.env.SystemRoot || 'C:/Windows',
  'System32/WindowsPowerShell/v1.0/powershell.exe',
)
const node = win
  ? join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs/node.exe')
  : process.execPath
export function localPath(value: string) {
  return (
    typeof value === 'string' &&
    isAbsolute(value) &&
    !/[\0-\x1f]/.test(value) &&
    (!win || /^[a-z]:[\\/][^:]+$/i.test(value))
  )
}
// A registration refers to the exact local file inspected by the user. A refresh
// can discover a replacement, but must not let it inherit a previous approval.
export function fileStamp(path: string) {
  try {
    if (!localPath(path)) return ''
    const target = realpathSync.native(path)
    if (!localPath(target)) return ''
    const stat = statSync(target, { bigint: true })
    if (stat.isFile())
      return [target, stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('|')
  } catch {}
  return ''
}
function argMode(path: string) {
  if (!localPath(path)) return
  const ext = extname(path).toLowerCase()
  if (ext === '.exe') return 'exe'
  if ((/^\.[cm]?js$/i.test(ext) || /[\\/]codebuddy$/i.test(path)) && fileStamp(node)) return 'node'
  if (win && /\.(?:bat|cmd|ps1)$/i.test(path) && !/[&|<>!%^"]/g.test(path)) return 'script'
}
export function executable(item: CliCandidate) {
  // The desktop DSH executable needs Electron-specific bootstrap arguments.
  return !/DeepSeek Harness\.exe$/i.test(item.path) && !!argMode(item.path)
}
function flags(help: boolean) {
  return help ? '--help' : '--version'
}
const initScript = [
  '$global:RitaCliFile=$env:RITACODE_CLI_FILE',
  '$global:RitaCliNode=$env:RITACODE_CLI_NODE',
  '$env:RITACODE_CLI_FILE=$null',
  '$env:RITACODE_CLI_NODE=$null',
  'function global:Invoke-RitaCli { if($global:RitaCliNode){ & $global:RitaCliNode $global:RitaCliFile @args } else { & $global:RitaCliFile @args } }',
].join('; ')

export function invocation(item: CliCandidate, mode: 'check' | 'help' | 'terminal') {
  if (!executable(item)) throw Error('此入口仅支持查看或通过原生会话使用')
  const kind = argMode(item.path)
  const env = nativeEnv({ exe: '', args: [] })
  // Do not pass through parent hooks or package manager mutation settings.
  for (const k of Object.keys(env))
    if (
      /^(?:PYTHONPATH|PYTHONSTARTUP|BASH_ENV|ENV|GIT_CONFIG_.+|npm_config_(?:script_shell|node_options))$/i.test(
        k,
      )
    )
      delete env[k]
  if (mode === 'terminal' || kind === 'script') {
    if (!win || !fileStamp(powershell)) throw Error('需要 Windows PowerShell')
    env.RITACODE_CLI_FILE = item.path
    if (kind === 'node') env.RITACODE_CLI_NODE = node
    // Paths are data in the environment. No renderer-supplied shell text,
    // flags, working directories, or file names are interpolated here.
    const interactive = mode === 'terminal'
    const script =
      initScript +
      '; ' +
      (interactive
        ? "Write-Host 'Ritacode | Run Invoke-RitaCli again to reuse this entry.'; Invoke-RitaCli"
        : "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Invoke-RitaCli " +
          flags(mode === 'help') +
          '; exit $LASTEXITCODE')
    return {
      exe: powershell,
      args: ['-NoLogo', '-NoProfile', interactive ? '-NoExit' : '-NonInteractive', '-Command', script],
      env,
    }
  }
  return {
    exe: kind === 'node' ? node : item.path,
    args: [...(kind === 'node' ? [item.path] : []), flags(mode === 'help')],
    env,
  }
}
export function terminal(item: CliCandidate, cwd: string) {
  if (
    !localPath(cwd) ||
    !statSync(cwd, { throwIfNoEntry: false })?.isDirectory() ||
    !localPath(realpathSync.native(cwd))
  )
    throw Error('请指定有效的本机工作目录')
  const { exe, args, env } = invocation(item, 'terminal')
  return new Promise<true>((resolve, reject) => {
    // A detached Electron child with ignored stdio has no interactive console
    // on Windows. Ask PowerShell to create the requested user-facing console.
    // The only script text is the fixed bootstrap built above.
    const fixed = args.join(' ').replaceAll("'", "''")
    const launch =
      "$ErrorActionPreference='Stop'; Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -WorkingDirectory $PWD.Path -WindowStyle Normal -ArgumentList '" +
      fixed +
      "'"
    execFile(
      exe,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launch],
      { cwd, env, windowsHide: true, shell: false, timeout: 12000 },
      (err) => (err ? reject(Error('无法打开终端，请检查 PowerShell 和工作目录')) : resolve(true)),
    )
  })
}
export async function probe(item: CliCandidate, cwd: string, help: boolean, signal: AbortSignal) {
  const { exe, args, env } = invocation(item, help ? 'help' : 'check')
  return new Promise<CliReport>((resolve) => {
    const end = (ok: boolean, text: string) => resolve({ ok, text, at: Date.now() })
    const child = execFile(
      exe,
      args,
      {
        env,
        cwd,
        signal,
        windowsHide: true,
        shell: false,
        maxBuffer: 512 * 1024,
        timeout: 18000,
        encoding: 'utf8',
      },
      (err, out, stderr) => {
        if (err?.killed || signal.aborted) return end(false, '已超时或取消，不会自动重试')
        const body = clean(
          stripVTControlCharacters(out.trim() || stderr.trim())
            .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
            .trim(),
          32000,
        )
        if (err) return end(false, body.slice(0, 350) || '命令未正常退出，请在终端检查')
        if (!body) return end(false, help ? '未返回帮助文本' : '未返回版本信息')
        if (help) return end(true, body)
        const version = body
          .split(/\r?\n/)
          .find((line) => /\bv?\d+\.\d+/i.test(line) && line.length < 200)
        if (!version) return end(false, '未识别版本号，可查看帮助或打开终端')
        end(true, version.trim())
      },
    )
    child.stdin?.end()
  })
}
