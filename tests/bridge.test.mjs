import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { RitaBridge } from '../dist/bridge.cjs'

function startWorker(ctx, spec, override = {}) {
  const env = {
    ...process.env,
    ...Object.fromEntries(spec.env.map(({ name, value }) => [name, value])),
    ...override,
  }
  const child = spawn(spec.command, spec.args, { env, windowsHide: true })
  ctx.after(() => {
    if (child.exitCode === null) child.kill()
  })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const write = (id, method, params = {}) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  async function next() {
    const { value, done } = await lines.next()
    assert.equal(done, false, 'MCP worker exited unexpectedly')
    return JSON.parse(value)
  }
  async function call(id, method, params) {
    write(id, method, params)
    const message = await next()
    assert.equal(message.id, id)
    return message
  }
  async function init() {
    const { result } = await call(0, 'initialize', { protocolVersion: '2025-06-18' })
    assert.equal(result.protocolVersion, '2025-06-18')
    assert.ok(result.capabilities.tools)
    write(undefined, 'notifications/initialized')
  }
  return { closed, init, write, next, call, stdin: child.stdin }
}
test(
  'MCP bridge provides three scoped tools, rejects invalid calls, and exits with its parent pipe',
  { timeout: 12000 },
  async (ctx) => {
    const calls = []
    const bridge = new RitaBridge(resolve('.'), async (name, args) => {
      calls.push([name, args])
      if (name === 'request_review') throw Error('本轮不可复核')
      return name === 'list_agents' ? ['MiniMax Code', '千问办公'] : '结果\n第二行'
    })
    ctx.after(() => bridge.close())
    const spec = await bridge.start()
    assert.equal(spec.env.length, 2)
    assert.ok(!spec.args.join(' ').includes(spec.env[1].value))
    const w = startWorker(ctx, spec)
    assert.equal((await w.call(1, 'tools/call', { name: 'list_agents' })).error.code, -32002)
    await w.init()
    const tools = (await w.call(2, 'tools/list')).result.tools
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['list_agents', 'delegate_task', 'request_review'],
    )
    const invoke = (name, args) => w.call('task', 'tools/call', { name, arguments: args })
    assert.equal((await invoke('shell', {})).error.code, -32602)
    assert.equal((await invoke('list_agents', { cwd: 'outside' })).error.code, -32602)
    assert.equal((await invoke('delegate_task', { agent: 'x', task: ' ' })).error.code, -32602)
    assert.equal(
      (await invoke('delegate_task', { agent: 'x', task: 'x'.repeat(12001) })).error.code,
      -32602,
    )
    assert.deepEqual(calls, [])
    assert.deepEqual(JSON.parse((await invoke('list_agents')).result.content[0].text), [
      'MiniMax Code',
      '千问办公',
    ])
    const payload = { agent: 'MiniMax Code', task: '提取\n摘要' }
    assert.equal((await invoke('delegate_task', payload)).result.content[0].text, '结果\n第二行')
    const denied = (await invoke('request_review', payload)).result
    assert.equal(denied.isError, true)
    assert.equal(denied.content[0].text, '本轮不可复核')
    assert.deepEqual(calls, [
      ['list_agents', {}],
      ['delegate_task', payload],
      ['request_review', payload],
    ])
    bridge.close()
    assert.equal((await w.closed)[0], 0)
  },
)
test(
  'MCP bridge rejects stale tokens, overlapping workers and oversized lines',
  { timeout: 12000 },
  async (ctx) => {
    let release, notify
    const running = new Promise((r) => {
      notify = r
    })
    const hold = new Promise((r) => {
      release = r
    })
    let count = 0
    const bridge = new RitaBridge(resolve('.'), async () => {
      count++
      notify()
      await hold
      return 'ok'
    })
    ctx.after(() => bridge.close())
    const spec = await bridge.start()
    const bad = startWorker(ctx, spec, { RITACODE_BRIDGE_TOKEN: '0'.repeat(64) })
    await bad.closed
    assert.equal(count, 0)
    const worker = startWorker(ctx, spec)
    const other = startWorker(ctx, spec)
    await Promise.all([worker.init(), other.init()])
    worker.write(1, 'tools/call', { name: 'list_agents' })
    await running
    const second = await other.call(2, 'tools/call', { name: 'list_agents' })
    assert.equal(second.result.isError, true)
    assert.equal(count, 1)
    release()
    assert.equal((await worker.next()).result.content[0].text, 'ok')
    worker.stdin.end()
    await worker.closed
    other.stdin.on('error', () => {})
    other.stdin.write('x'.repeat(132000))
    await other.closed
    assert.equal(count, 1)
  },
)
test(
  'stopping during startup settles the pending bridge without issuing credentials',
  { timeout: 3000 },
  async () => {
    const bridge = new RitaBridge(resolve('.'), async () => {})
    const pending = bridge.start()
    bridge.close()
    await assert.rejects(pending, /已关闭/)
    await assert.rejects(bridge.start(), /状态异常/)
  },
)
