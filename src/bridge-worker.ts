import { createConnection } from 'node:net'
import { readFrames, validBridgePath, validCall } from './bridge.ts'

const pipe = process.env.RITACODE_BRIDGE_PIPE || ''
const token = process.env.RITACODE_BRIDGE_TOKEN || ''
delete process.env.RITACODE_BRIDGE_PIPE
delete process.env.RITACODE_BRIDGE_TOKEN
if (!validBridgePath(pipe) || !/^[0-9a-f]{64}$/.test(token)) process.exit(1)

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['agent', 'task'],
  properties: {
    agent: {
      type: 'string',
      minLength: 1,
      maxLength: 100,
      description: 'list_agents 返回的应用完整名称',
    },
    task: {
      type: 'string',
      minLength: 1,
      maxLength: 12000,
      description: '本轮的一项具体任务，包含必要上下文与验收标准，禁止包含凭据',
    },
  },
}
const tools = [
  {
    name: 'list_agents',
    description: '查看当前 Ritacode 会话可以委派的应用。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'delegate_task',
    description: '把一项子任务交给其他应用，在当前项目执行并等待其结果，可能消耗该应用额度。',
    inputSchema: schema,
  },
  {
    name: 'request_review',
    description: '请其他应用复核成果并等待其反馈，可能消耗该应用额度。',
    inputSchema: schema,
  },
]
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
type Id = string | number
const emit = (message: object) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const reply = (id: Id, result: object) => emit({ id, result })
const error = (id: Id, code: number, message: string) => emit({ id, error: { code, message } })
const answer = (id: Id, text: string, isError = false) =>
  reply(id, { isError, content: [{ type: 'text', text }] })
let ready = false
let initialized = false
let serial = 0
let pending: { id: Id; timer?: NodeJS.Timeout; cancelled?: boolean } | undefined
function request(message: any) {
  const { id, method, params } = message
  if (message.jsonrpc !== '2.0') return
  if (method === 'notifications/cancelled' && pending && params?.requestId === pending.id) {
    pending.cancelled = true
    clearInterval(pending.timer)
    return
  }
  if (typeof id !== 'number' && typeof id !== 'string') return
  if (method === 'ping') return reply(id, {})
  if (method === 'initialize') {
    initialized = true
    return reply(id, {
      protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'rita', version: '1.0.0' },
    })
  }
  if (!initialized) return error(id, -32002, '尚未初始化')
  if (method === 'tools/list') return reply(id, { tools })
  if (method !== 'tools/call') return error(id, -32601, '不支持的方法')
  const name = params?.name,
    args = params?.arguments === undefined ? {} : params.arguments
  if (!validCall(name, args)) return error(id, -32602, '工具名或参数无效')
  if (pending) return answer(id, '正在执行另一项委派，请等待其结束', true)
  pending = { id }
  const progressToken = params?._meta?.progressToken
  if (typeof progressToken === 'number' || typeof progressToken === 'string') {
    let progress = 0
    pending.timer = setInterval(
      () =>
        emit({
          method: 'notifications/progress',
          params: { progressToken, progress: ++progress, message: '等待协作应用返回' },
        }),
      12000,
    )
  }
  socket.write(JSON.stringify({ id: ++serial, name, args }) + '\n')
}

const socket = createConnection(pipe, () => socket.write(JSON.stringify({ token }) + '\n'))
const stop = () => process.exit(0)
socket.on('error', stop)
socket.on('close', stop)
process.stdin.on('error', stop)
process.stdin.on('end', stop)
process.stdout.on('error', stop)
readFrames(
  socket,
  (message) => {
    if (!ready) {
      if (!message.ready) return stop()
      ready = true
      readFrames(process.stdin, request, stop)
      return
    }
    if (!pending || message.id !== serial) return stop()
    clearInterval(pending.timer)
    if (!pending.cancelled) answer(pending.id, message.error || message.text, !!message.error)
    pending = undefined
  },
  stop,
)
