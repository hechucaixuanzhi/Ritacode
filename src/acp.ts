import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Command } from './adapters.ts'
import { launchFailed, spawnAgent, stopAgent } from './processHost.ts'
import type { Ask, Model } from './types.ts'
import { clean } from './clean.ts'
export { clean }

// ACP often wraps provider errors in -32603. Classify only diagnostic fields,
// never echo provider payloads, account details, request bodies or tool output.
function providerError(error: unknown) {
  const fields: string[] = []
  let remaining = 48
  function visit(v: unknown, depth: number) {
    if (depth > 5 || --remaining < 0 || v == null) return
    if (typeof v === 'string' || typeof v === 'number') {
      fields.push(String(v).slice(0, 768))
      return
    }
    if (typeof v !== 'object') return
    if (Array.isArray(v)) {
      for (const entry of v.slice(0, 4)) visit(entry, depth + 1)
      return
    }
    for (const key of [
      'code',
      'type',
      'status',
      'statusCode',
      'status_code',
      'message',
      'reason',
      'error',
      'cause',
      'data',
      'details',
      'response',
    ]) {
      if (Object.hasOwn(v, key)) visit((v as Record<string, unknown>)[key], depth + 1)
    }
  }
  visit(error, 0)
  const text = fields
    .join('\n')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]/g, ' ')
  if (/content filter|safety policy|refused by user|安全策略|用户拒绝/i.test(text))
    return '原生安全策略或用户拒绝了本次请求'
  if (/real name required|实名认证/i.test(text))
    return '原生服务要求实名认证，请在原应用完成验证（real_name_required）'
  if (
    /unsupported (?:country|region|territory)|(?:country|region|location).{0,48}(?:not supported|restricted|unavailable)|(?:地区|区域).{0,12}(?:不支持|受限|不可用)|不支持当前地区/i.test(
      text,
    )
  )
    return '原生服务暂不支持当前地区'
  if (
    /(?:^|(?:http|status(?: code)?)[: ]+)401\b|unauthenticated|unauthorized|invalid api key|auth(?:entication|orization)? (?:required|failed)|login required|not (?:logged|signed) in|(?:登录|授权)已过期|认证失败/im.test(
      text,
    )
  )
    return '需要登录，请核对原生授权和认证配置'
  if (
    /insufficient (?:quota|balance)|(?:quota|credits) exhausted|(?:账户余额|积分|可用额度|套餐额度)(?:已耗尽|已用完|不足)/i.test(
      text,
    )
  )
    return '原生服务可用额度不足，请核对余额或切换模型'
  if (
    /(?:^|(?:http|status(?: code)?)[: ]+)429\b|rate limit|too many requests|限流|请求过于频繁/im.test(
      text,
    )
  )
    return '原生服务临时限流，请稍后重试'
  if (
    /(?:^|(?:http|status(?: code)?)[: ]+)403\b|forbidden|permission denied|access denied|no access to|无权访问|权限不足/im.test(
      text,
    )
  )
    return '当前账号权限不足，请核对模型访问权限'
  if (
    /invalid model|unsupported model|model.{0,100}(?:not found|unavailable|not (?:available|supported)|does not exist|no longer available|retired)|模型.{0,24}(?:下线|不存在|不可用|不支持|已失效)/i.test(
      text,
    )
  )
    return '所选模型不可用，请刷新列表后切换模型'
  return '原生服务内部错误 (-32603)，请核对网络、登录和模型配置'
}

export function describeError(e: any) {
  if (e?.code === -32603) return providerError(e)
  const message = clean(e?.message || e, 500)
  if (e?.code === -32000 || /auth.*required|not logged in/i.test(message))
    return '需要登录，请先完成原生授权'
  return message
}
export function modelsOf(s: any) {
  const option = Array.isArray(s?.configOptions)
    ? s.configOptions.find((v: any) => v?.category === 'model' && v.type !== 'boolean')
    : undefined
  const models: Model[] = []
  const seen = new Set<string>()
  function walk(options: any) {
    for (const v of Array.isArray(options) ? options : []) {
      if (Array.isArray(v?.options)) {
        walk(v.options)
        continue
      }
      const id = v?.value ?? v?.modelId
      // WorkBuddy can give separate free and paid IDs the same display name.
      if (typeof id !== 'string' || !id.trim() || seen.has(id)) continue
      seen.add(id)
      models.push({ id, name: clean(v.name || id, 160) })
    }
  }
  walk(option?.options)
  if (!models.length) walk(s?.models?.availableModels)
  return {
    models,
    current: String(option?.currentValue ?? s?.models?.currentModelId ?? ''),
    config: typeof option?.id === 'string' ? option.id : '',
  }
}
export type Events = { update: (v: any) => void; ask: (v: Ask) => void; exit: (reason: string) => void }
export class Client {
  child: ChildProcessWithoutNullStreams
  pending = new Map<
    number,
    { method: string; resolve: (x: any) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }
  >()
  approvals = new Map<string, { id: string | number; once?: string; deny?: string }>()
  askMode = false
  seq = 0
  closed = false
  session = ''
  config = ''
  loading = false
  info: any
  constructor(
    cmd: Command,
    cwd: string,
    private events: Events,
  ) {
    const child = (this.child = spawnAgent(cmd, cwd))
    // Detect authentication failures emitted before an ACP handshake. Never
    // keep or relay raw stderr, which can contain account-specific data.
    let needsLogin = false
    child.stderr.on('data', (chunk) => {
      if (
        /GitHub credential authority error|GitHub CLI could not provide (?:a )?token|authentication required|not logged in/i.test(
          String(chunk),
        )
      )
        needsLogin = true
    })
    child.on('error', (e) => this.close(clean(e.message)))
    child.stdin.on('error', () => this.close('连接中断'))
    child.on('close', (code) =>
      this.close(
        needsLogin
          ? '需要登录，请先在原生终端完成授权'
          : launchFailed(code)
            ? '无法启动受管进程，请检查程序路径和系统权限'
            : '原生进程退出 ' + (code ?? ''),
      ),
    )
    let buffer = ''
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      if (this.closed) return
      buffer += part
      let idx
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 1)
        let m
        try {
          m = JSON.parse(line)
        } catch {
          continue
        }
        if (!m || m.jsonrpc !== '2.0') continue
        try {
          this.receive(m)
        } catch {
          this.close('ACP 返回格式无效')
          return
        }
      }
      if (buffer.length > 8_000_000) this.close('ACP 数据包过大')
    })
  }
  receive(m: any) {
    if (!m.method) {
      const p = this.pending.get(m.id)
      if (!p) return
      this.pending.delete(m.id)
      clearTimeout(p.timer)
      if (m.error) p.reject(Error(describeError(m.error)))
      else p.resolve(m.result)
      return
    }
    const valid = this.session && m.params?.sessionId === this.session
    if (m.method === 'session/update' && valid && !this.loading) {
      this.events.update(m.params.update)
      return
    }
    if (m.id == null) return
    if (m.method === 'session/request_permission') {
      // Inspect the wire request, not just UI busy state. Multiple frames can
      // arrive together, even after a prompt result and before its await resumes.
      const prompting = [...this.pending.values()].some((p) => p.method === 'session/prompt')
      if (!valid || this.loading || !prompting || !m.params.toolCall) {
        this.send({ id: m.id, result: { outcome: { outcome: 'cancelled' } } })
        return
      }
      const { toolCall, options } = m.params
      const find = (kind: string) => {
        if (!Array.isArray(options)) return
        const matches = options.filter((v) => v?.kind === kind)
        const id = matches[0]?.optionId
        // An ambiguous identifier could refer to a permanent grant.
        if (
          matches.length === 1 &&
          typeof id === 'string' &&
          id.trim() &&
          options.filter((v) => v?.optionId === id).length === 1
        )
          return id
      }
      const key = randomUUID(),
        once = find('allow_once')
      this.approvals.set(key, { id: m.id, once, deny: find('reject_once') })
      this.events.ask({
        key,
        title: clean(toolCall?.title || '工具请求'),
        detail: clean(
          JSON.stringify(
            { input: toolCall?.rawInput, locations: toolCall?.locations, content: toolCall?.content },
            null,
            2,
          ),
          16000,
        ),
        allow: !!once,
        kind: typeof toolCall?.kind === 'string' ? toolCall.kind : undefined,
      })
    } else this.send({ id: m.id, error: { code: -32601, message: 'Unsupported client method' } })
  }
  send(packet: any) {
    if (!this.closed && this.child.stdin.writable)
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
  }
  request(method: string, params: any, ms = 45000) {
    return new Promise<any>((resolve, reject) => {
      if (this.closed) return reject(Error('已断开'))
      const id = ++this.seq
      const timer = ms
        ? setTimeout(() => {
            this.pending.delete(id)
            reject(Error(method + ' 超时'))
          }, ms)
        : undefined
      this.pending.set(id, { method, resolve, reject, timer })
      this.send({ method, id, params })
    })
  }
  async init() {
    this.info = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'Ritacode', version: '0.2.0' },
    })
    if (this.info?.protocolVersion !== 1) throw Error('ACP 协议版本不兼容')
    return this.info
  }
  async open(
    cwd: string,
    previous: string,
    mcpServers: {
      name: string
      command: string
      args: string[]
      env: { name: string; value: string }[]
    }[] = [],
  ) {
    if (previous && !this.info?.agentCapabilities?.loadSession)
      throw Error('此 Agent 不支持恢复原上下文，请新建会话')
    this.loading = !!previous
    this.session = previous
    const s = await this.request(
      previous ? 'session/load' : 'session/new',
      { cwd, mcpServers, ...(previous ? { sessionId: previous } : {}) },
      65000,
    )
    this.loading = false
    this.session = previous || s?.sessionId
    if (typeof this.session !== 'string' || !this.session) throw Error('没有取得原生会话 ID')
    const perm = s.configOptions?.find(
      (x: any) =>
        x.id === 'permissionMode' &&
        x.category === '_permission' &&
        x._meta?.['minimax-code/scope'] === 'process',
    )
    if (perm) {
      const applied =
        perm.currentValue === 'default'
          ? s
          : await this.request('session/set_config_option', {
              sessionId: this.session,
              configId: 'permissionMode',
              value: 'default',
            })
      this.askMode =
        applied?.configOptions?.some(
          (x: any) => x.id === 'permissionMode' && x.currentValue === 'default',
        ) === true
      if (!this.askMode) throw Error('原生权限模式未确认 Ask，已阻止连接')
    }
    const m = modelsOf(s)
    this.config = m.config
    return m
  }
  async setModel(value: string) {
    const configId = this.config
    const s = await this.request(configId ? 'session/set_config_option' : 'session/set_model', {
      sessionId: this.session,
      ...(configId ? { configId, value } : { modelId: value }),
    })
    const m = modelsOf(s)
    // Legacy set_model can succeed with an empty result, but never accept a conflicting ID.
    if ((configId || m.current) && m.current !== value) throw Error('Agent 未确认所选模型')
    if (m.models.length || m.config)
      this.events.update({
        sessionUpdate: 'config_option_update',
        configOptions: s.configOptions,
        models: s.models,
      })
  }
  prompt(text: string) {
    return this.request(
      'session/prompt',
      { sessionId: this.session, prompt: [{ type: 'text', text }] },
      0,
    )
  }
  decide(key: string, yes: boolean) {
    const p = this.approvals.get(key)
    if (!p || (yes && !p.once)) throw Error('审批已失效或不支持允许一次')
    const optionId = yes ? p.once : p.deny
    this.approvals.delete(key)
    this.send({
      id: p.id,
      result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } },
    })
  }
  cancel() {
    for (const k of this.approvals.keys()) this.decide(k, false)
    if (this.session) this.send({ method: 'session/cancel', params: { sessionId: this.session } })
  }
  close(reason = '已断开') {
    if (this.closed) return
    this.closed = true
    this.approvals.clear()
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(Error(reason))
    }
    this.pending.clear()
    stopAgent(this.child)
    this.events.exit(reason)
  }
}
