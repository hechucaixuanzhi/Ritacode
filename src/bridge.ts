import { randomBytes, timingSafeEqual } from 'node:crypto'
import { statSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Readable } from 'node:stream'
import { clean } from './acp.ts'

const file = (p: string) => isAbsolute(p) && statSync(p, { throwIfNoEntry: false })?.isFile()
const windows = process.platform === 'win32'
const pipePrefix = windows ? '\\\\.\\pipe\\ritacode-' : join(tmpdir(), 'ritacode-')
export function validBridgePath(path: string) {
  return path.startsWith(pipePrefix) && /^[a-f0-9]{40}$/.test(path.slice(pipePrefix.length))
}

// Shared by both ends. Limit each line before parsing, even if no newline arrives.
export function readFrames(stream: Readable, onFrame: (v: any) => void, fail: () => void) {
  let buffer = ''
  let failed = false
  stream.setEncoding('utf8')
  stream.on('data', (part: string) => {
    if (failed) return
    const parts = part.split('\n')
    try {
      for (const [i, value] of parts.entries()) {
        buffer += value
        if (Buffer.byteLength(buffer) > 128 * 1024) throw Error()
        if (i === parts.length - 1) break
        if (buffer.trim()) onFrame(JSON.parse(buffer))
        buffer = ''
      }
    } catch {
      failed = true
      fail()
    }
  })
}
type Handler = (name: string, args: Record<string, unknown>) => Promise<unknown>
export function validCall(name: unknown, args: any): name is string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  if (name === 'list_agents') return !Object.keys(args).length
  return (
    (name === 'delegate_task' || name === 'request_review') &&
    Object.keys(args).length === 2 &&
    typeof args.agent === 'string' &&
    args.agent.length <= 100 &&
    !!args.agent.trim() &&
    typeof args.task === 'string' &&
    args.task.length <= 12000 &&
    !!args.task.trim()
  )
}

// One capability bound to one ACP connection. The app, not this transport, checks
// the current task, selected agents and any remaining delegation budget.
export class RitaBridge {
  private readonly address = pipePrefix + randomBytes(20).toString('hex')
  private readonly secret = randomBytes(32).toString('hex')
  private readonly sockets = new Set<Socket>()
  private readonly server = createServer((s) => this.accept(s))
  private closed = false
  private busy = false
  constructor(
    private root: string,
    private onCall: Handler,
  ) {}
  async start() {
    if (this.closed || this.server.listening) throw Error('协作服务状态异常')
    const command = [
      ...(!process.versions.electron ? [process.execPath] : []),
      join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs/node.exe'),
      ...(process.env.PATH || '')
        .split(windows ? ';' : ':')
        .map((p) => join(p, windows ? 'node.exe' : 'node')),
    ].find((p) => /(?:^|[\\/])node(?:\.exe)?$/i.test(p) && file(p))
    const worker = join(this.root, 'dist', 'bridge-worker.cjs')
    if (!command || !file(worker)) throw Error('未找到协作工具或 Node.js')
    await new Promise<void>((resolve, reject) => {
      const stopped = () => reject(Error('协作服务已关闭'))
      this.server.once('close', stopped)
      this.server.once('error', () => {
        this.close()
        reject(Error('协作服务不可用'))
      })
      this.server.listen(this.address, () => {
        this.server.off('close', stopped)
        resolve()
      })
    })
    if (this.closed) throw Error('协作服务已关闭')
    this.server.unref()
    return {
      name: 'rita',
      command,
      args: [worker],
      env: [
        { name: 'RITACODE_BRIDGE_PIPE', value: this.address },
        { name: 'RITACODE_BRIDGE_TOKEN', value: this.secret },
      ],
    }
  }
  private accept(s: Socket) {
    s.on('error', () => s.destroy())
    if (this.closed || this.sockets.size >= 4) {
      s.destroy()
      return
    }
    this.sockets.add(s)
    s.on('close', () => this.sockets.delete(s))
    s.setTimeout(8000, () => s.destroy())
    let authorized = false
    readFrames(
      s,
      (message) => {
        if (s.destroyed || this.closed) return
        if (s.writableLength > 128 * 1024) return s.destroy()
        if (!authorized) {
          const key = message?.token
          if (
            typeof key !== 'string' ||
            !/^[0-9a-f]{64}$/.test(key) ||
            !timingSafeEqual(Buffer.from(key), Buffer.from(this.secret))
          )
            return s.destroy()
          authorized = true
          s.setTimeout(0)
          s.write('{"ready":true}\n')
          return
        }
        const { id, name, args } = message
        if (!Number.isSafeInteger(id) || !validCall(name, args)) return s.destroy()
        if (this.busy) {
          s.write(JSON.stringify({ id, error: '正在处理其他协作请求，请等待其结束' }) + '\n')
          return
        }
        void this.dispatch(s, id, name, args)
      },
      () => s.destroy(),
    )
  }
  private async dispatch(s: Socket, id: number, name: string, args: Record<string, unknown>) {
    this.busy = true
    try {
      const result = await this.onCall(name, args)
      const text = clean(typeof result === 'string' ? result : JSON.stringify(result ?? null), 20000)
      if (!s.destroyed) s.write(JSON.stringify({ id, text }) + '\n')
    } catch (e) {
      const error = clean(e instanceof Error ? e.message : '协作调用失败', 600) || '协作调用失败'
      if (!s.destroyed) s.write(JSON.stringify({ id, error }) + '\n')
    } finally {
      this.busy = false
    }
  }
  close() {
    if (this.closed) return
    this.closed = true
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    this.server.close()
  }
}
