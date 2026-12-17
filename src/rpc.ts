import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Command } from './adapters.ts'
import { launchFailed, spawnAgent, stopAgent } from './processHost.ts'
import { clean, type Events } from './acp.ts'

// Pi and Step speak line-delimited RPC. Acceptance and completion are separate events.
type Result = { stopReason: string; usage?: { totalTokens: number } }
type Turn = {
  resolve: (result: Result) => void
  reject: (e: Error) => void
  failure?: string
  tokens?: number
}
function modelId(m: any) {
  return typeof m?.provider === 'string' && typeof m.id === 'string' && m.provider && m.id
    ? m.provider + '/' + m.id
    : ''
}
export class RpcClient {
  child: ChildProcessWithoutNullStreams
  session = ''
  closed = false
  askMode = false
  approvals = new Map<string, never>()
  private current = ''
  private models = new Map<string, { provider: string; modelId: string; name: string }>()
  private seq = 0
  private turn?: Turn
  private pending = new Map<
    string,
    { resolve: (x: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; type: string }
  >()
  constructor(
    cmd: Command,
    cwd: string,
    private events: Events,
  ) {
    const child = (this.child = spawnAgent(cmd, cwd))
    child.stderr.resume()
    child.on('error', (e) => this.close(clean(e.message)))
    child.stdin.on('error', () => this.close('RPC 连接中断'))
    child.on('close', (code) =>
      this.close(
        launchFailed(code) ? '无法启动受管进程，请检查程序路径和系统权限' : '原生 RPC 进程退出',
      ),
    )
    let buffer = ''
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      buffer += part
      let i
      while (!this.closed && (i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i)
        buffer = buffer.slice(i + 1)
        let v
        try {
          v = JSON.parse(line)
        } catch {
          continue
        }
        if (v?.type) this.receive(v)
      }
      if (buffer.length > 8_000_000) this.close('RPC 数据包过大')
    })
  }
  private write(packet: object) {
    if (!this.closed && this.child.stdin.writable) this.child.stdin.write(JSON.stringify(packet) + '\n')
  }
  private failure(message: unknown) {
    const safe = clean(String(message), 400)
    if (/\breal_name_required\b/i.test(safe) && /\b403\b/.test(safe))
      return '403 · 原生服务要求实名认证，请在原应用的账号安全设置中完成验证（real_name_required）'
    if (/\b400\b/.test(safe) && /\bno active step plan subscription\b/i.test(safe))
      return '400 · StepCode 当前账号没有有效的 Step Plan 订阅，请在原应用检查账号和套餐'
    return safe
  }
  private receive(v: any) {
    if (v.type === 'response') {
      const p = this.pending.get(v.id)
      if (!p || p.type !== v.command) return
      this.pending.delete(v.id)
      clearTimeout(p.timer)
      if (v.success === true) p.resolve(v.data)
      else p.reject(Error(this.failure(v.error || '原生 RPC 请求失败')))
      return
    }
    if (v.type === 'extension_ui_request') {
      if (v.id && ['confirm', 'input', 'select', 'editor', 'custom'].includes(v.method))
        this.write({ type: 'extension_ui_response', id: v.id, cancelled: true, confirmed: false })
      return
    }
    const t = this.turn
    if (!t) return
    const e = v.assistantMessageEvent
    if (v.type === 'message_update' && e?.type === 'text_delta' && typeof e.delta === 'string')
      this.events.update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: e.delta },
      })
    if (v.type === 'message_end' && v.message?.role === 'assistant') {
      const m = v.message
      t.failure =
        m.stopReason === 'error'
          ? this.failure(m.errorMessage || '原生模型请求失败')
          : m.stopReason === 'aborted'
            ? '请求已取消'
            : undefined
      if (Number.isSafeInteger(m.usage?.totalTokens) && m.usage.totalTokens >= 0)
        t.tokens = (t.tokens ?? 0) + m.usage.totalTokens
    }
    if (v.type === 'agent_settled') {
      this.turn = undefined
      const reason = v.failure ? this.failure(v.failure.message || '原生任务未完成') : t.failure
      if (reason) t.reject(Error(reason))
      else
        t.resolve({
          stopReason: 'end_turn',
          usage: t.tokens === undefined ? undefined : { totalTokens: t.tokens },
        })
    }
  }
  request(type: string, fields: object = {}, ms = 45000) {
    return new Promise<any>((resolve, reject) => {
      if (this.closed) return reject(Error('RPC 已断开'))
      const id = 'rita-' + ++this.seq
      const timer = setTimeout(() => this.close(type + ' 超时'), ms)
      this.pending.set(id, { resolve, reject, timer, type })
      this.write({ ...fields, id, type })
    })
  }
  async init() {
    const state = await this.request('get_state')
    if (!state?.sessionId || typeof state.sessionId !== 'string') throw Error('原生 RPC 未返回会话')
    this.session = state.sessionId
    this.current = modelId(state.model)
    return {
      agentCapabilities: { loadSession: false },
      agentInfo: { version: '' },
      authMethods: [] as any[],
    }
  }
  async open(_cwd: string, previous: string) {
    if (previous) throw Error('此入口只支持新会话')
    const data = await this.request('get_available_models')
    for (const m of Array.isArray(data?.models) ? data.models : []) {
      const id = modelId(m)
      if (id)
        this.models.set(id, {
          provider: m.provider,
          modelId: m.id,
          name: clean(m.name || m.id, 160) + ' · ' + m.provider,
        })
    }
    if (!this.models.size) throw Error('原生配置没有可用模型，请先在原应用中核对账户和模型')
    if (!this.models.has(this.current)) this.current = ''
    return {
      current: this.current,
      models: Array.from(this.models, ([id, m]) => ({ id, name: m.name })),
    }
  }
  async setModel(id: string) {
    const m = this.models.get(id)
    if (!m) throw Error('模型不可用')
    await this.request('set_model', { provider: m.provider, modelId: m.modelId })
    if (modelId((await this.request('get_state'))?.model) !== id) throw Error('原生端未确认模型')
    this.current = id
  }
  validate(text: string) {
    if (!this.current) throw Error('请先选择可用的原生模型')
    if (/^\s*[!/]/.test(text)) throw Error('此入口仅支持聊天，不执行命令')
  }
  async prompt(text: string) {
    this.validate(text)
    if (this.turn) throw Error('任务尚未结束')
    if (modelId((await this.request('get_state'))?.model) !== this.current)
      throw Error('原生模型已变化，请重新连接')
    return new Promise<Result>((resolve, reject) => {
      const t = (this.turn = { resolve, reject })
      this.request('prompt', { message: text }).then(
        (data) => {
          if (this.turn === t && data?.disposition === 'handled') {
            this.turn = undefined
            resolve({ stopReason: '原生端已处理，未发起模型请求' })
          }
        },
        (e) => {
          if (this.turn === t) {
            this.turn = undefined
            reject(e)
          }
        },
      )
    })
  }
  decide(_key: string, _yes: boolean) {
    throw Error('聊天接口不支持工具审批')
  }
  cancel() {
    if (this.turn) this.write({ type: 'abort' })
  }
  close(reason = '已断开') {
    if (this.closed) return
    this.closed = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(Error(reason))
    }
    this.pending.clear()
    this.turn?.reject(Error(reason))
    this.turn = undefined
    stopAgent(this.child)
    this.events.exit(reason)
  }
}
