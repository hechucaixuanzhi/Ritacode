import cp from 'node:child_process'
import fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { zcodeWindow, type Adapter } from './adapters.ts'
import type { Balance } from './budget.ts'
import type { PageMode, PageSample } from './desktopQuota.ts'
import { parseVisibleQuota } from './visibleQuota.ts'

// One explicit click reads accessibility labels from one known installed app.
// Never request edit values, clipboard contents, screenshots or focus.
const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$matchesApp = @(Get-Process -Name $env:RITA_PAGE_NAME -ErrorAction SilentlyContinue | Where-Object {
  $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.Path -and (
    $_.Path -eq $env:RITA_EXPECTED_PATH -or $_.Path -eq $env:RITA_PHYSICAL_PATH -or
    ($env:RITA_CHILD_PATH -and ($_.Path -eq $env:RITA_CHILD_PATH -or $_.Path -eq $env:RITA_CHILD_PHYSICAL_PATH))
  )
})
if ($matchesApp.Count -ne 1) { exit 3 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($matchesApp[0].MainWindowHandle)
if (!$root -or $root.Current.ProcessId -ne $matchesApp[0].Id -or $root.Current.IsOffscreen) { exit 3 }
$scope = [System.Windows.Automation.TreeScope]::Descendants
$label = [System.Windows.Automation.AutomationElement]::NameProperty
$anchors = if ($env:RITA_PAGE_NAME -eq 'DoubaoWork') {
  @('订阅与额度管理','额度管理','我的额度','使用额度')
} else {
  @('今日余额','剩余额度','套餐用量','体验套餐','编程套餐','Start Plan')
}
$found = $false
foreach ($h in $anchors) {
  $condition = [System.Windows.Automation.PropertyCondition]::new($label, $h)
  $title = $root.FindFirst($scope, $condition)
  if ($title -and !$title.Current.IsOffscreen -and !$title.Current.IsPassword -and $title.Current.ControlType.ProgrammaticName -ne 'ControlType.Edit') {
    $found = $true
    break
  }
}
if (!$found) { exit 4 }
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
$nodes = $root.FindAll($scope, $condition)
if ($nodes.Count -gt 2500) { exit 5 }
$labels = [System.Collections.Generic.List[string]]::new()
foreach ($n in $nodes) {
  $c = $n.Current
  if ($c.IsPassword -or $c.ControlType.ProgrammaticName -notmatch '^ControlType\.(Text|Group|ListItem|Button|ProgressBar|TabItem|HeaderItem|Custom|DataItem)$') { continue }
  $text = ([string]$c.Name).Trim()
  if (!$text -or $text.Length -gt 96 -or $text -match '[@\\]|https?:|[a-z0-9_]{15}|密钥|密码|验证|手机号|账号') { continue }
  if ($text -notmatch '额度|积分|余额|用量|已用|消耗|已使用|剩余|可用|总量|套餐|订阅|使用统计|模型设置|到期|有效|过期|刷新|重置|免费|赠送|活动|加油包|附加包|会员|体验|工具调用|^GLM[- ]|^ZCode|^(Start|Coding) Plan|^(个人|团队|MCP|tokens?)$|^[\d,./\s]+tokens?$|^(每日|每周|每月|周限额|本周|本月|今天|明天|今日)|^[0-9,.:/\s%％年月日时分秒小时天周次万点个起至剩余（()）-]+$') { continue }
  if ($labels.Count -ge 160) { exit 5 }
  $labels.Add($text)
}
ConvertTo-Json -InputObject @($labels.ToArray()) -Compress
`

export function verifiedPaths(a: Adapter) {
  const { name } = a
  if (
    process.platform !== 'win32' ||
    (name !== 'ZCode' && name !== '豆包工作') ||
    !a.installed ||
    a.custom ||
    ((!a.launcherOnly || a.entry || a.cmd) && !zcodeWindow(a)) ||
    a.version === 'Demo'
  )
    throw Error('当前入口不支持读取额度页')
  const { SystemRoot, LOCALAPPDATA, TEMP, TMP } = process.env
  if (!SystemRoot || !LOCALAPPDATA) throw Error('缺少本机系统路径')
  const file =
    name === 'ZCode'
      ? resolve('D:/Apps/ZCode/ZCode.exe')
      : join(LOCALAPPDATA, 'DoubaoWork/Application/DoubaoWork.exe')
  if (resolve(a.desktop).toLowerCase() !== file.toLowerCase()) throw Error('原应用路径不匹配')
  const physical = fs.realpathSync.native(file)
  // DoubaoWork's signed-in window belongs to Application/app/DoubaoWork.exe.
  // Windows can report either the original path or its resolved junction path.
  const childPaths: Record<string, string> = {}
  if (name === '豆包工作') {
    const child = join(dirname(file), 'app', 'DoubaoWork.exe')
    const expected = join(dirname(physical), 'app', 'DoubaoWork.exe')
    try {
      if (fs.realpathSync.native(child).toLowerCase() === expected.toLowerCase()) {
        childPaths.RITA_CHILD_PATH = child
        childPaths.RITA_CHILD_PHYSICAL_PATH = expected
      }
    } catch {
      // Older releases have no nested executable. Keep their launcher match.
    }
  }
  return {
    SystemRoot,
    WINDIR: SystemRoot,
    TEMP,
    TMP,
    RITA_EXPECTED_PATH: file,
    RITA_PHYSICAL_PATH: physical,
    ...childPaths,
    RITA_PAGE_NAME: name === 'ZCode' ? 'ZCode' : 'DoubaoWork',
  }
}

export async function readVisibleQuota(a: Adapter): Promise<Balance[]> {
  const env = verifiedPaths(a)
  const { SystemRoot } = env
  const name = a.name as 'ZCode' | '豆包工作'
  const at = Date.now()
  const data = await new Promise<string>((done) => {
    cp.execFile(
      join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      {
        env,
        cwd: SystemRoot,
        windowsHide: true,
        timeout: 8000,
        shell: false,
        encoding: 'utf8',
        maxBuffer: 65536,
      },
      (err, out) => done(err ? '' : out),
    )
  })
  if (!data) return []
  const labels: unknown = JSON.parse(data.replace(/^\uFEFF/, ''))
  if (
    !Array.isArray(labels) ||
    labels.length > 160 ||
    labels.some((x) => typeof x !== 'string' || x.length > 96)
  )
    return []
  return parseVisibleQuota(name, labels, at)
}

export async function inspectDesktop(
  root: string,
  a: Adapter,
  mode: PageMode,
  signal: AbortSignal,
): Promise<PageSample> {
  signal.throwIfAborted()
  const env = verifiedPaths(a)
  const at = Date.now()
  const text = await new Promise<string>((done) => {
    cp.execFile(
      join(root, 'dist', 'quotaWindow.exe'),
      [],
      {
        env,
        cwd: env.SystemRoot,
        signal,
        windowsHide: true,
        timeout: 16000,
        shell: false,
        encoding: 'utf8',
        maxBuffer: 65536,
      },
      (err, out) => done(err ? (err.killed ? 'timeout' : 'unknown') : out),
    )
  })
  signal.throwIfAborted()
  const [status, ...labels] = text.trim().split(/\r?\n/)
  switch (status) {
    case 'access':
    case 'static': {
      if (labels.length > 160 || labels.some((x) => x.length > 96)) break
      const name = a.name as 'ZCode' | '豆包工作'
      const rows = parseVisibleQuota(name, labels, at)
      if (!rows.length) return { result: 'partial', rows: [] }
      return { result: status, rows }
    }
    case 'notopen':
    case 'busy':
    case 'open':
    case 'account':
    case 'menu':
    case 'option':
    case 'offline':
    case 'timeout':
    case 'unsupported':
    case 'partial':
      return { result: status, rows: [] }
  }
  return { result: 'unknown', rows: [] }
}
