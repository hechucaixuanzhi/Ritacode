import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { zcodeApp, zcodeWindow, type Adapter, type Command } from './adapters.ts'
import { clean } from './clean.ts'
import type { DesktopQuotaMonitor } from './desktopQuota.ts'
import { extractAnswer } from './desktopTasks.ts'
import { verifiedPaths } from './visibleQuotaReader.ts'

// ZCode's signed-in application owns model selection, plan and permissions.
// This connector can exchange text only. It never reads an account credential,
// supplies a project path, modifies a model preference or clicks an approval.
const nativeModel = /^GLM-\d{1,2}(?:\.\d{1,2})?(?:-(?:Flash|Turbo|Air|Plus))?$/i
let monitor: DesktopQuotaMonitor | undefined
let sending = false
export function bindZcodeQuota(instance: DesktopQuotaMonitor) {
  monitor = instance
}

function windowEnv(cmd: Command) {
  const adapter: Adapter = {
    name: 'ZCode',
    cmd,
    installed: true,
    desktop: zcodeApp,
    entry: zcodeApp,
    custom: false,
    launcherOnly: false,
    version: '',
    help: '',
  }
  if (!zcodeWindow(adapter)) throw Error('ZCode 会话入口无效')
  return verifiedPaths(adapter)
}

function diagnostic(code: string) {
  if (code === 'CHANGED') return 'ZCode 的模型已变更，请重新连接后选择'
  if (code === 'OFFLINE') return '请先打开并登录 ZCode'
  if (code === 'BUSY') return 'ZCode 正忙，请稍后再试'
  if (code === 'DRAFT') return 'ZCode 有未发送的内容，已保留草稿'
  if (code === 'PROJECT') return '请在 ZCode 新任务中取消选择项目'
  if (code === 'MODE') return '请在 ZCode 中使用变更前确认模式'
  if (code === 'MISMATCH') return 'ZCode 输入框内容已变化，未发送，请检查草稿'
  if (code === 'POPUP') return 'ZCode 有弹窗，未发送'
  if (/^(?:FOCUS|TAKEOVER|ACTIVE|NOFOCUS)/.test(code)) return 'ZCode 窗口正在使用，未发送'
  if (code === 'MODEL') return '无法确认 ZCode 模型，请打开空闲的任务页后重连'
  if (code === 'CANCELLED') return 'ZCode 任务已取消'
  return '无法使用 ZCode，请确认已登录且只有一个空闲的任务窗口'
}

// A helper process that vanishes without a receipt may already have sent the
// prompt. Only explicit pre-send guard failures can be safely labelled unsent.
export function zcodePreSendError(code: string) {
  const error = Error(diagnostic(code))
  return /^(?:FOCUS(?:_[A-Z]+)?|FOCUSED_EDIT|TAKEOVER|ACTIVE|NOFOCUS|BUSY|DRAFT|PROJECT|MISMATCH|MODE|CHANGED|OFFLINE|MODEL|WINDOW|POPUP|START)$/.test(
    code,
  )
    ? Object.assign(error, { code: 'ZCODE_NOT_SENT', guard: code })
    : Error('ZCode 发送状态不明，请查看原任务，避免重复发送')
}

// Retry only an explicit pre-send refusal. A missing receipt, uncertain
// transport state, change of model or an unrelated draft must never replay.
const backoff = [2000, 4000, 8000, 12000, 16000, 18000]
const transient = /^(?:BUSY|POPUP|NOFOCUS|FOCUS(?:_[A-Z]+)?|FOCUSED_EDIT|TAKEOVER|ACTIVE)$/
type Turn = ReturnType<typeof zcodeEnvelope> & { draft?: string }

export async function zcodeModel(cmd: Command) {
  const env = windowEnv(cmd)
  return new Promise<string>((resolve, reject) => {
    execFile(
      cmd.exe,
      ['--model'],
      {
        windowsHide: true,
        env,
        cwd: env.SystemRoot,
        timeout: 9000,
        maxBuffer: 1024,
      },
      (err, value) => {
        const model = value?.trim().replace(/^model /, '')
        if (!err && value.startsWith('model ') && nativeModel.test(model)) return resolve(model)
        reject(Error(diagnostic(value?.trim().replace(/^fail /, '') || 'MODEL')))
      },
    )
  })
}

export function zcodeEnvelope(text: string) {
  const marker = 'RITA-' + randomBytes(8).toString('hex')
  if (
    !text.trim() ||
    /^\s*\//.test(text) ||
    /RITA-[a-f0-9]{16}/i.test(text) ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text)
  )
    throw Error('ZCode 只支持普通文字任务')
  if (clean(text, text.length) !== text) throw Error('内容可能包含授权信息，未向 ZCode 发送')
  // One line on stdin and in the native composer. Escape whitespace instead of
  // joining lines: line breaks matter for user data, code and handoff prompts.
  const payload = JSON.stringify(text)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  const prompt =
    marker +
    ' 仅回复文字，严禁调用工具、联网、执行命令、读写文件。先输出 ' +
    marker +
    '，空一格再给出结果。下列 JSON 字符串解码后是任务内容，保留换行与格式：' +
    payload
  if (prompt.length > 32000) throw Error('ZCode 交接内容过长，请精简后再试')
  return { marker, prompt }
}

function send(cmd: Command, model: string, turn: Turn, signal: AbortSignal) {
  const { marker, prompt } = turn
  const env = windowEnv(cmd)
  if (!nativeModel.test(model)) throw Error('请先确认 ZCode 当前模型')
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted()
    const child = spawn(cmd.exe, ['--session'], {
      env: { ...env, RITA_MODEL: model, RITA_DRAFT: turn.draft ?? '' },
      cwd: env.SystemRoot,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 95000,
    })
    let matched = false,
      sent = false,
      error = '',
      answer = ''
    let fallback: NodeJS.Timeout | undefined
    const cancel = () => {
      // The helper may stop only its own exact pending request. Never assume
      // that stopping a helper process cancels a task in the native application.
      child.stdin.end('stop\n')
      fallback = setTimeout(() => child.kill(), 3200)
      fallback.unref()
    }
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      if (error || answer || line.length > 90000) error = 'PROTOCOL'
      else if (!turn.draft && !matched && /^staging \d+:\d+$/.test(line)) turn.draft = line.slice(8)
      else if (!matched && line === 'model ' + model) matched = true
      else if (matched && !sent && line === 'sent') sent = true
      else if (sent && /^done [a-z0-9+/=]+$/i.test(line))
        answer = Buffer.from(line.slice(5), 'base64').toString('utf8')
      else if (/^fail [\w-]{1,50}$/.test(line)) error = line.slice(5)
      else error = 'PROTOCOL'
    })
    child.stdin.on('error', () => {})
    signal.addEventListener('abort', cancel, { once: true })
    child.once('error', () => {
      error = 'START'
    })
    child.once('close', (code) => {
      clearTimeout(fallback)
      signal.removeEventListener('abort', cancel)
      if (signal.aborted || error === 'STOP_REQUESTED') {
        reject(
          Error(
            !sent
              ? 'ZCode 任务已取消'
              : error === 'STOP_REQUESTED'
                ? '已请求 ZCode 停止当前任务'
                : '已停止等待，ZCode 可能仍在执行，请在原应用核实',
          ),
        )
        return
      }
      if (!sent) return reject(zcodePreSendError(code === 0 || error === 'START' ? error : 'UNKNOWN'))
      if (code !== 0 || !answer || error)
        return reject(Error('ZCode 已提交，回复待核实，请查看原任务，避免重复发送'))
      try {
        resolve(extractAnswer(answer, marker, prompt))
      } catch {
        reject(Error('ZCode 已提交，但无法确认回复，请查看原任务'))
      }
    })
    child.stdin.write(prompt + '\n', 'utf8')
  })
}

export async function zcodeReply(
  cmd: Command,
  model: string,
  text: string,
  signal: AbortSignal,
  onRetry?: (attempt: number, guard: string) => void,
) {
  const turn: Turn = zcodeEnvelope(text)
  const began = Date.now()
  let owner = false
  let release: (() => void) | undefined
  try {
    for (let i = 0; ; i++) {
      signal.throwIfAborted()
      try {
        if (!owner) {
          if (sending) throw zcodePreSendError('BUSY')
          owner = sending = true
          release = await monitor?.reserveSession(signal)
        }
        return await send(cmd, model, turn, signal)
      } catch (e: any) {
        if (signal.aborted || e?.code !== 'ZCODE_NOT_SENT' || !transient.test(e.guard)) throw e
        if (i >= backoff.length || Date.now() - began >= 60_000) {
          e.message = 'ZCode 窗口持续忙碌，已重试 ' + i + ' 次，未发送'
          throw e
        }
        onRetry?.(i + 1, e.guard)
        await sleep(backoff[i], undefined, { signal })
      }
    }
  } finally {
    release?.()
    if (owner) sending = false
  }
}
