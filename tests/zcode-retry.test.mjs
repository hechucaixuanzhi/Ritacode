import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { buildSync } from 'esbuild'

// Keep the real adapter, validation, nonce generation, line protocol and receipt
// matching. Only the native process, its location and the clock are simulated.
const bundle = buildSync({
  entryPoints: ['src/zcodeSession.ts'],
  platform: 'node',
  mainFields: ['module', 'main'],
  format: 'cjs',
  bundle: true,
  write: false,
  external: ['*visibleQuotaReader.ts'],
}).outputFiles[0].text
const load = new Function('module', 'require', bundle)
const nativeRequire = createRequire(import.meta.url)
const cmd = { print: 'zcode', exe: resolve('dist/desktopTask.exe'), args: [] }
const model = 'GLM-5.4'

function fixture(script, pause, exitCode = 0) {
  const attempts = [],
    waits = [],
    retries = [],
    reservations = []
  const controller = new AbortController()
  function spawn(exe, args, opts) {
    assert.equal(exe, cmd.exe)
    assert.deepEqual(args, ['--session'])
    assert.equal(opts.env.RITA_MODEL, model)
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
    })
    child.stdin.once('data', (data) => {
      const prompt = data.toString().trimEnd()
      const marker = prompt.split(' ')[0]
      const reply = script[attempts.length]
      attempts.push({ prompt, draft: opts.env.RITA_DRAFT })
      const receipt = Buffer.from(marker + ' 106').toString('base64')
      const lines = reply === 'ok' ? ['model ' + model, 'sent', 'done ' + receipt] : reply
      queueMicrotask(() => {
        child.stdout.end((lines ?? ['fail UNEXPECTED']).map((s) => s + '\n').join(''))
        setImmediate(() => child.emit('close', exitCode))
      })
    })
    return child
  }
  async function sleep(ms, _, { signal }) {
    assert.ok(ms > 0)
    assert.equal(signal, controller.signal)
    waits.push(ms)
    await pause?.(signal)
    signal.throwIfAborted()
  }
  const mod = { exports: {} }
  load(mod, (id) => {
    if (id === 'node:child_process' || id === 'child_process') return { spawn }
    if (id === 'node:timers/promises') return { setTimeout: sleep }
    if (id.endsWith('visibleQuotaReader.ts')) return { verifiedPaths: () => ({}) }
    return nativeRequire(id)
  })
  mod.exports.bindZcodeQuota({
    async reserveSession(signal) {
      assert.equal(signal, controller.signal)
      reservations.push('acquire')
      return () => reservations.push('release')
    },
  })
  const run = () =>
    mod.exports.zcodeReply(cmd, model, '座椅核算', controller.signal, (...args) => retries.push(args))
  return { run, attempts, waits, controller, retries, reservations }
}

test('ZCode 短暂忙碌时自动退避，始终复用同一条任务和回执标记', async () => {
  const guards = ['FOCUS_PREPARE', 'BUSY', 'NOFOCUS', 'TAKEOVER', 'POPUP']
  const f = fixture([...guards.map((code) => ['fail ' + code]), 'ok'])
  assert.equal(await f.run(), '106')
  assert.equal(f.waits.length, guards.length)
  assert.deepEqual(f.retries, guards.map((guard, i) => [i + 1, guard]))
  assert.deepEqual(f.reservations, ['acquire', 'release'])
  assert.equal(f.attempts.length, guards.length + 1)
  assert.equal(new Set(f.attempts.map((x) => x.prompt)).size, 1)
  assert.ok(f.attempts.every((x) => !x.draft))
})

test('ZCode 填写期间失焦，仅把同一任务的草稿窗口标记带入下一次尝试', async () => {
  const f = fixture([['staging 123:456', 'fail FOCUS_VALUE'], 'ok', 'ok'])
  assert.equal(await f.run(), '106')
  assert.equal(f.attempts[1].draft, '123:456')
  assert.equal(f.attempts[1].prompt, f.attempts[0].prompt)
  assert.equal(await f.run(), '106')
  assert.ok(!f.attempts[2].draft)
  assert.notEqual(f.attempts[2].prompt, f.attempts[0].prompt)
})

test('ZCode 已发送、状态不明或存在草稿及权限冲突时均不重发', async () => {
  for (const lines of [
    ['model ' + model, 'sent', 'fail BUSY'],
    ['model ' + model, 'sent'],
    ['model ' + model, 'sent', 'done ' + Buffer.from('错误回执').toString('base64')],
    [],
    ['unexpected response'],
    ['staging invalid', 'fail BUSY'],
    ...['DRAFT', 'MISMATCH', 'MODE', 'PROJECT', 'CHANGED', 'DENIED', 'TIMEOUT', 'PROTOCOL', 'UNKNOWN'].map(
      (code) => ['fail ' + code],
    ),
  ]) {
    const f = fixture([lines, 'ok'])
    await assert.rejects(f.run(), JSON.stringify(lines))
    assert.equal(f.attempts.length, 1, JSON.stringify(lines))
    assert.deepEqual(f.waits, [])
  }
  const crashed = fixture([['fail BUSY'], 'ok'], undefined, 1)
  await assert.rejects(crashed.run(), /发送状态不明/)
  assert.equal(crashed.attempts.length, 1)
})

test('ZCode 在退避期间取消会立即退出，不再启动辅助进程', { timeout: 1500 }, async () => {
  const waiting = Promise.withResolvers()
  const f = fixture([['fail BUSY'], 'ok'], (signal) => {
    waiting.resolve()
    return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
  })
  const pending = assert.rejects(f.run())
  await Promise.race([waiting.promise, pending])
  assert.deepEqual(f.reservations, ['acquire'])
  f.controller.abort()
  await pending
  assert.deepEqual(f.reservations, ['acquire', 'release'])
  assert.equal(f.waits.length, 1)
  assert.equal(f.attempts.length, 1)
})

test('ZCode 连续占用只重试六次，保留未发送状态', async () => {
  const f = fixture(Array.from({ length: 8 }, () => ['fail FOCUS_PREPARE']))
  await assert.rejects(f.run(), { code: 'ZCODE_NOT_SENT' })
  assert.equal(f.attempts.length, 7)
  assert.equal(f.waits.length, 6)
  assert.equal(f.retries.length, 6)
})
