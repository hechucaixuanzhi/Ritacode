import { spawnAgent, stopAgent, launchFailed } from './processHost.ts'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { clean, type Events } from './acp.ts'
import type { Command } from './adapters.ts'
import { zcodeModel, zcodeReply } from './zcodeSession.ts'
import { claudeDeepSeekCatalog, isClaudeDeepSeek, isDeepSeekModelId } from './claudeModels.ts'

type Result = { stopReason: string; usage?: { totalTokens: number } }
const nativeDefault = { id: 'default', name: '原生默认' }
const claudeModels = [nativeDefault, { id: 'sonnet', name: 'Sonnet' }, { id: 'opus', name: 'Opus' }]
function codexModels() {
  const models = [nativeDefault]
  // Read the host CLI's cache, never the task directory or the isolated child HOME.
  // Keep account data, instructions and other cache fields out of the session.
  try {
    const home = process.env.CODEX_HOME || join(homedir(), '.codex')
    if (!isAbsolute(home)) return models
    const file = join(home, 'models_cache.json')
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 8_000_000) return models
    const entries = JSON.parse(readFileSync(file, 'utf8'))?.models
    if (!Array.isArray(entries)) return models
    const seen = new Set([nativeDefault.id])
    for (const entry of entries) {
      const id = entry?.slug
      if (
        entry?.visibility !== 'list' ||
        typeof id !== 'string' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) ||
        seen.has(id)
      )
        continue
      seen.add(id)
      const label = typeof entry.display_name === 'string' ? entry.display_name.trim() : ''
      const name = label && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) ? clean(label, 160) : id
      models.push({ id, name })
      if (models.length >= 128) break
    }
  } catch {
    // A missing, unreadable or partially refreshed cache still permits native defaults.
  }
  return models
}
const tools = new Map([
  ['command_execution', ['执行命令', 'execute']],
  ['file_change', ['修改文件', 'edit']],
  ['mcp_tool_call', ['调用 MCP 工具', 'other']],
  ['collab_tool_call', ['调用原生助手', 'other']],
  ['web_search', ['网页搜索', 'search']],
])
const invalid = '原生 CLI 返回格式无效，未采用本次结果'
function failure(diagnostic: unknown) {
  // Never include stderr, command lines, raw JSON, or native error text in a reply.
  if (typeof diagnostic === 'string') {
    if (
      /not (?:logged|signed) in|auth(?:entication|orization)? (?:required|failed)|login required|please (?:run .?login|log in|sign in)|unauthorized|invalid api key|\b401\b/i.test(
        diagnostic,
      )
    )
      return '需要登录，请先完成原生授权'
    if (/rate limit|out of credits|quota exceeded|usage limit|\b429\b/i.test(diagnostic))
      return '原生端用量受限，请核对额度和重置时间'
    if (/workspace routing discovery failed/i.test(diagnostic))
      return 'Codex CLI 未能获取工作区路由，请检查原生网络连接与账号状态'
    if (
      /failed to initialize in-process app-server client|attempt to write a readonly database/i.test(
        diagnostic,
      )
    )
      return '原生 CLI 启动失败，请核对隔离目录写入权限与磁盘空间'
  }
  return '原生 CLI 未成功完成任务，请检查登录、模型和网络'
}
function count(usage: any, claude: boolean) {
  if (usage == null) return
  if (typeof usage !== 'object' || Array.isArray(usage)) throw Error(invalid)
  // Codex includes cache hits in input_tokens. Claude reports cache reads and
  // writes separately. Reasoning tokens are already counted as output tokens.
  const parts = [usage.input_tokens, usage.output_tokens]
  if (claude) parts.push(usage.cache_creation_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0)
  if (!parts.every((n) => Number.isSafeInteger(n) && n >= 0)) throw Error(invalid)
  const totalTokens = parts.reduce((a, b) => a + b, 0)
  if (!Number.isSafeInteger(totalTokens)) throw Error(invalid)
  return { totalTokens }
}
function parse(text: string): any {
  try {
    const v = JSON.parse(text)
    if (v && typeof v === 'object' && typeof v.type === 'string') return v
  } catch {}
  throw Error(invalid)
}

// Only commit a final answer after a complete success packet AND a clean exit.
// Tool activity can be surfaced in real time, without commands, inputs or output.
class Output {
  private started = false
  private complete = false
  private answer = ''
  private usage?: Result['usage']
  constructor(private events: Events) {}
  line(text: string) {
    if (!text.trim()) return
    if (this.complete) throw Error(invalid)
    const v = parse(text)
    switch (v.type) {
      case 'thread.started':
        if (this.started) throw Error(invalid)
        return
      case 'turn.started':
        if (this.started) throw Error(invalid)
        this.started = true
        return
      case 'error':
        // Codex emits recoverable transport progress as an error packet.
        // Wait for the terminal turn event without resending the prompt.
        if (
          this.started &&
          typeof v.message === 'string' &&
          /^Reconnecting\.\.\. \d+\/\d+(?:\s|$)/.test(v.message)
        )
          return
        throw Error(failure(v.error?.message ?? v.message))
      case 'turn.failed':
        throw Error(failure(v.error?.message ?? v.message))
      case 'turn.completed':
        if (!this.started) throw Error(invalid)
        this.usage = count(v.usage, false)
        this.complete = true
        return
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const item = v.item
        if (typeof item?.type !== 'string') throw Error(invalid)
        // The CLI marks model metadata notices and HTTPS fallback as errors.
        // Neither one concludes the turn. All other errors remain terminal.
        if (
          item.type === 'error' &&
          v.type === 'item.completed' &&
          typeof item.message === 'string' &&
          (/^Model metadata for .+ not found\. Defaulting to fallback metadata/.test(item.message) ||
            (this.started && /^Falling back from WebSockets to HTTPS transport\./.test(item.message)))
        )
          return
        if (item.type === 'error') throw Error(failure(item.message))
        if (!this.started) throw Error(invalid)
        if (
          item.type === 'agent_message' &&
          v.type === 'item.completed' &&
          item.phase !== 'commentary'
        ) {
          if (typeof item.text !== 'string') throw Error(invalid)
          this.answer = item.text
        }
        const tool = tools.get(item.type)
        if (tool)
          this.events.update({
            sessionUpdate: v.type === 'item.started' ? 'tool_call' : 'tool_call_update',
            title: tool[0],
            kind: tool[1],
            status:
              v.type !== 'item.completed'
                ? 'in_progress'
                : item.status === 'failed' || item.status === 'declined'
                  ? 'failed'
                  : 'completed',
          })
        return
      }
      default:
        throw Error(invalid)
    }
  }
  finish(claude: boolean, buffer: string, success: boolean, stderr: string): Result {
    let cost: unknown
    if (claude) {
      if (!buffer.trim()) throw Error(failure(stderr))
      const v = parse(buffer)
      if (v.type !== 'result' || typeof v.subtype !== 'string' || typeof v.is_error !== 'boolean')
        throw Error(invalid)
      if (v.is_error || v.subtype !== 'success') throw Error(failure(v.result))
      if (typeof v.result !== 'string') throw Error(invalid)
      if (v.permission_denials?.length) throw Error('工具操作被拒绝，请核对任务范围')
      this.answer = v.result
      this.usage = count(v.usage, true)
      this.complete = true
      cost = v.total_cost_usd
    } else this.line(buffer)
    if (!success) throw Error(failure(stderr))
    if (!this.complete) throw Error('未收到原生完成标志，未采用本次结果')
    if (!this.answer.trim()) throw Error('原生 CLI 未返回正文')
    if (this.answer.length > 150000) throw Error('原生回复过长，未采用本次结果')
    this.events.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: clean(this.answer, 150000) },
    })
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)
      this.events.update({ sessionUpdate: 'usage_update', cost: { amount: cost, currency: 'USD' } })
    return { stopReason: 'end_turn', usage: this.usage }
  }
}

export class PrintClient {
  closed = false
  session = ''
  askMode = false
  approvals = new Map<string, never>()
  private current = 'default'
  private readonly available = new Set<string>()
  private stop?: (message: string) => void
  private readonly claude: boolean
  constructor(
    private cmd: Command,
    private cwd: string,
    private events: Events,
  ) {
    if (cmd.print !== 'claude' && cmd.print !== 'codex' && cmd.print !== 'zcode')
      throw Error('不支持的单次调用方式')
    this.claude = cmd.print === 'claude'
  }
  async init() {
    if (this.closed) throw Error('已断开')
    return {
      agentCapabilities: { loadSession: false },
      agentInfo: { version: '' },
      authMethods: [] as any[],
    }
  }
  async open(cwd: string, previous: string) {
    if (this.closed || this.session || previous || this.cwd !== cwd) throw Error('此入口只支持新会话')
    const deepSeek = this.claude ? await claudeDeepSeekCatalog(this.cmd) : undefined
    if (this.closed || this.session) throw Error('会话已关闭或已连接')
    const active = this.cmd.print === 'zcode' ? await zcodeModel(this.cmd) : undefined
    if (this.closed || this.session) throw Error('会话已关闭或已连接')
    const models = active
      ? [{ id: active, name: active }]
      : (deepSeek?.models ?? (this.claude ? claudeModels : codexModels()))
    if (active) this.current = active
    if (deepSeek) this.current = deepSeek.current
    for (const model of models) this.available.add(model.id)
    this.session = randomUUID()
    return { current: this.current, models: models.map((m) => ({ ...m })) }
  }
  async setModel(value: string) {
    if (!this.session || this.closed || this.stop || !this.available.has(value))
      throw Error('模型不可用')
    this.current = value
  }
  async request(_type: string, _fields: object, _ms?: number): Promise<never> {
    throw Error('此入口不支持原生 RPC 操作')
  }
  decide(_key: string, _yes: boolean) {
    throw Error('此入口不支持工具审批')
  }
  validate(text: string) {
    if (!this.session || this.closed) throw Error('请先连接会话')
    if (typeof text !== 'string' || !text.trim() || text.includes('\0')) throw Error('无效的任务文本')
  }
  async prompt(text: string) {
    this.validate(text)
    if (this.stop) throw Error('任务尚未结束')
    if (this.cmd.print === 'zcode') {
      const controller = new AbortController()
      this.stop = () => controller.abort()
      try {
        const answer = await zcodeReply(
          this.cmd,
          this.current,
          text,
          controller.signal,
          (attempt, guard) =>
            this.events.update({ sessionUpdate: 'zcode_window_retry', attempt, guard }),
        )
        if (controller.signal.aborted || this.closed) throw Error('ZCode 任务已取消')
        this.events.update({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: answer },
        })
        return { stopReason: 'end_turn' } as Result
      } finally {
        this.stop = undefined
      }
    }
    const deepSeek = this.claude && isDeepSeekModelId(this.current)
    if (this.claude && deepSeek !== isClaudeDeepSeek(this.cmd))
      throw Error('Claude Code 配置已变化，请重新连接')
    const model = this.current === 'default' ? [] : ['--model', this.current]
    const args = this.claude
      ? [
          '-p',
          '--output-format',
          'json',
          '--input-format',
          'text',
          '--no-session-persistence',
          '--tools',
          '',
          '--strict-mcp-config',
          '--disable-slash-commands',
          '--permission-mode',
          'dontAsk',
          ...(deepSeek ? ['--setting-sources', 'user', '--safe-mode'] : []),
          ...model,
        ]
      : [
          'exec',
          '--json',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '--skip-git-repo-check',
          '--ignore-user-config',
          ...(this.cmd.sandbox?.filesOnly
            ? ['--disable', 'shell_tool', '-c', 'web_search="disabled"']
            : []),
          '--color',
          'never',
          ...model,
          '-',
        ]
    return new Promise<Result>((resolve, reject) => {
      const child = spawnAgent(this.cmd, this.cwd, args)
      const output = new Output(this.events)
      let buffer = '',
        stderr = '',
        bytes = 0
      const done = () => {
        clearTimeout(timer)
        this.stop = undefined
      }
      const stop = (message: string) => {
        if (this.stop !== stop) return
        done()
        stopAgent(child)
        reject(Error(message))
      }
      this.stop = stop
      const timer = setTimeout(() => stop('原生 CLI 调用超时，已停止'), 600000)
      timer.unref()
      child.on('error', () => stop('无法启动原生 CLI，请检查程序路径'))
      child.stdin.on('error', () => stop('原生 CLI 输入中断'))
      child.stderr.setEncoding('utf8').on('data', (data: string) => {
        if (stderr.length < 4096) stderr += data.slice(0, 4096 - stderr.length)
      })
      child.stdout.setEncoding('utf8').on('data', (data: string) => {
        if (this.stop !== stop) return
        bytes += Buffer.byteLength(data)
        if (bytes > 8_000_000) return stop('原生 CLI 数据包过大')
        buffer += data
        if (this.claude) return
        try {
          const lines = buffer.split('\n')
          buffer = lines.pop()!
          for (const line of lines) output.line(line)
        } catch (e: any) {
          stop(e.message)
        }
      })
      child.once('close', (code) => {
        if (this.stop !== stop) return
        if (launchFailed(code)) return stop('无法启动受管进程，请检查程序路径和系统权限')
        done()
        try {
          resolve(output.finish(this.claude, buffer, code === 0, stderr))
        } catch (e) {
          reject(e)
        }
      })
      child.stdin.end(text, 'utf8')
    })
  }
  cancel() {
    this.stop?.('请求已取消')
  }
  close(reason = '已断开') {
    if (this.closed) return
    this.closed = true
    this.stop?.(reason)
    this.events.exit(reason)
  }
}
