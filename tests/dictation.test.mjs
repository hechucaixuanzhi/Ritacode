import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { dictation } from '../src/dictation.ts'

function mock() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    exitCode: null,
    killed: false,
    kill() {
      this.killed = true
    },
  })
  const api = dictation(process.cwd(), (exe, args, options) => {
    assert.match(exe, /dictation\.exe$/)
    assert.deepEqual(args, [])
    assert.equal(options.windowsHide, true)
    assert.equal(options.shell, false)
    return child
  })
  return { child, api, id: randomUUID() }
}

test('voice waits for readiness, isolates sessions and returns only recognized text', async () => {
  const { child, api, id } = mock()
  const ready = api.run('start', id)
  child.stdout.write('rea')
  child.stdout.write('dy\r\n')
  await ready
  await assert.rejects(api.run('start', randomUUID()), /已有/)
  await api.run('cancel', randomUUID())
  assert.equal(child.killed, false)
  const result = api.run('stop', id)
  assert.equal(child.stdin.read().toString(), 'stop\n')
  child.stdout.write('你好，今天天气怎么样\r\n')
  child.emit('close', 0)
  assert.equal(await result, '你好，今天天气怎么样')
})
test('voice cancel on teardown, late result cannot be collected', async () => {
  const { child, api, id } = mock()
  const ready = api.run('start', id)
  api.cancel()
  await assert.rejects(ready, /取消/)
  assert.equal(child.killed, true)
  child.stdout.write('ready\n不应插入')
  child.emit('close', 0)
  await assert.rejects(api.run('stop', id), /已结束/)
})
test('voice distinguishes a missing microphone and silence', async () => {
  const { child, api, id } = mock()
  const started = api.run('start', id)
  child.emit('close', 1)
  await assert.rejects(started, /麦克风/)
  const second = mock()
  const ready = second.api.run('start', second.id)
  second.child.stdout.write('ready\n')
  await ready
  const stopped = second.api.run('stop', second.id)
  second.child.emit('close', 0)
  await assert.rejects(stopped, /没听清/)
})
