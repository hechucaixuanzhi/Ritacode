import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { win32 as p } from 'node:path'

// Only known product names. Never treat a shortcut's arguments or an
// uninstall command as an executable. Keep CLI discovery separate from login.
const products = {
  WorkBuddy: ['WorkBuddy', 'WorkBuddy.exe'],
  'MiniMax Code': ['MiniMax Code', 'MiniMax Code.exe'],
  'MiMo Code': ['Xiaomi MiMo', 'Xiaomi MiMo.exe', 'MiMo Code'],
  DSH: ['deepseek', 'DeepSeek Harness.exe', 'DeepSeek Harness'],
  OpenCode: ['@opencode-aidesktop', 'OpenCode.exe', 'OpenCode'],
  'Kimi Code': ['KimiCode', 'Kimi Code.exe', 'Kimi Code'],
  'Pi Agent Desktop': ['PiAgentDesktop', 'Pi Agent Desktop.exe', 'Pi Agent Desktop'],
  千问办公: ['QwenWorkCN', 'Launcher.exe', '千问办公'],
  StepCode: ['StepCode', 'StepCode.exe', 'Step Code'],
  ZCode: ['ZCode', 'ZCode.exe'],
  豆包工作: ['DoubaoWork/Application', 'DoubaoWork.exe', '豆包工作'],
} as const
type Inventory = { drives?: string[]; paths?: string[] }
let inventory: Inventory = {}
const local = (x: string) =>
  typeof x === 'string' &&
  /^[A-Za-z]:[\\/]/.test(x) &&
  !/[\x00-\x1f"<>|*?]|:/.test(x.slice(2)) &&
  !/(^|[\\/])\.\.?([\\/]|$)/.test(x)
const file = (x: string) => {
  try {
    return local(x) && statSync(x, { throwIfNoEntry: false })?.isFile()
  } catch {
    return false
  }
}
const script = String.raw`
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$ErrorActionPreference='SilentlyContinue'
$names='WorkBuddy|MiniMax Code|Xiaomi MiMo|MiMo Code|DeepSeek Harness|OpenCode|Kimi Code|Pi Agent Desktop|QwenWorkCN|千问办公|Step ?Code|ZCode|DoubaoWork|豆包工作'
$paths=@(
 foreach($base in 'HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node'){
  $v="$base\Microsoft\Windows\CurrentVersion"
  Get-ItemProperty "$v\Uninstall\*" | Where-Object DisplayName -Match $names | ForEach-Object {
   if($_.InstallLocation){$_.InstallLocation.Trim('"')}
   if($_.DisplayIcon){($_.DisplayIcon -replace ',\s*-?\d+$','').Trim('"')}
  }
  Get-ChildItem "$v\App Paths" | Where-Object PSChildName -Match $names | ForEach-Object { $_.GetValue('') }
 }
 $shell=New-Object -ComObject WScript.Shell
 foreach($place in 'DesktopDirectory','CommonDesktopDirectory','Programs','CommonPrograms'){
  $dir=[Environment]::GetFolderPath($place)
  if(!$dir){continue}
  $files=if($place -like '*Programs'){Get-ChildItem -LiteralPath $dir -Depth 2 -File -Filter '*.lnk'}else{Get-ChildItem -LiteralPath $dir -File -Filter '*.lnk'}
  $files|Where-Object BaseName -Match $names|ForEach-Object {$shell.CreateShortcut($_.FullName).TargetPath}
 }
)
[pscustomobject]@{paths=@($paths|Where-Object {$_}|Select-Object -Unique -First 160);drives=@([IO.DriveInfo]::GetDrives()|Where-Object DriveType -eq 'Fixed'|ForEach-Object {$_.Name})}|ConvertTo-Json -Compress
`
let pending: Promise<void> | undefined
export function refreshInstalls() {
  if (process.platform !== 'win32') return Promise.resolve()
  return (pending ??= new Promise<void>((resolve) => {
    execFile(
      p.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, timeout: 6000, maxBuffer: 131072 },
      (err, stdout) => {
        try {
          if (!err) {
            const data = JSON.parse(stdout)
            if (Array.isArray(data.paths) && Array.isArray(data.drives)) inventory = data
          }
        } catch {}
        resolve()
      },
    )
  }).finally(() => {
    pending = undefined
  }))
}
export function installCandidates(
  name: keyof typeof products,
  env = process.env,
  info = inventory,
  user = homedir(),
) {
  const [folder, exe, alt] = products[name]
  const appData = env.LOCALAPPDATA || p.join(homedir(), 'AppData/Local')
  const roots = [
    p.join(appData, 'Programs'),
    appData,
    env.ProgramW6432,
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    p.join(user, 'scoop/apps', folder, 'current'),
  ]
  const paths: string[] = []
  for (const root of roots)
    if (root && local(root)) {
      for (const dir of [folder, alt]) if (dir) paths.push(p.join(root, dir, exe))
      if (root.endsWith('\\current')) paths.push(p.join(root, exe))
    }
  for (const hint of info.paths || []) {
    if (!local(hint)) continue
    const base = p.basename(hint).toLowerCase()
    if (
      base === exe.toLowerCase() &&
      (exe !== 'Launcher.exe' || p.basename(p.dirname(hint)).toLowerCase() === 'qwenworkcn')
    )
      paths.push(p.normalize(hint))
    if ([folder, alt].some((x) => x && base === p.basename(x).toLowerCase()))
      paths.push(p.join(hint, exe))
  }
  for (const drive of info.drives || [])
    if (/^[a-z]:\\$/i.test(drive)) {
      for (const dir of [folder, alt])
        if (dir)
          paths.push(
            p.join(drive, 'Apps', dir, exe),
            p.join(drive, dir, exe),
            p.join(drive, 'Program Files', dir, exe),
          )
    }
  return [...new Set(paths)]
}
export function desktopPath(name: keyof typeof products) {
  const paths = installCandidates(name)
  return (
    paths.find(file) ||
    (name === '豆包工作' ? paths[1] : paths[0]) ||
    p.join(homedir(), products[name][1])
  )
}
export function qoderEntry(path: string) {
  return (
    local(path) &&
    /^\d+(?:\.\d+)+-\d+[\\/]resources[\\/]bin[\\/]qoderclicn\.exe$/i.test(
      p.relative(p.dirname(desktopPath('千问办公')), path),
    )
  )
}
export function cliDirs(env = process.env, user = homedir()) {
  const localData = env.LOCALAPPDATA || p.join(user, 'AppData/Local')
  return [
    ...new Set(
      [
        env.npm_config_prefix,
        env.NPM_CONFIG_PREFIX,
        env.PNPM_HOME,
        p.join(user, '.local/bin'),
        p.join(user, '.opencode/bin'),
        p.join(user, '.cargo/bin'),
        p.join(user, '.bun/bin'),
        p.join(user, 'scoop/shims'),
        p.join(localData, 'Microsoft/WinGet/Links'),
        p.join(localData, 'pnpm'),
        ...(env.PATH || env.Path || '').split(';').map((x) => x.trim().replace(/^"(.+)"$/, '$1')),
      ].filter(
        (x): x is string =>
          !!x &&
          local(x) &&
          !/[\\/](?:windowsapps|system32|syswow64|\.codex[\\/]tmp|node_modules[\\/]\.bin)(?:[\\/]|$)/i.test(
            x,
          ),
      ),
    ),
  ].slice(0, 96)
}
export function toolModules() {
  const rel = 'Ritacode/tools/bailian/node_modules'
  const user = p.join(process.env.LOCALAPPDATA || p.join(homedir(), 'AppData/Local'), rel)
  return (
    [
      user,
      p.join(process.env.ProgramFiles || 'C:/Program Files', rel),
      ...(inventory.drives || []).map((d) => p.join(d, 'Apps', rel)),
    ].find((x) => existsSync(p.join(x, 'bailian-cli/dist/bailian.mjs'))) || user
  )
}
