import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePending } from '../ui/pending.ts'

const request = { id: 'new', name: 'OpenCode', text: '检查清单', model: 'small', relay: false }
const ready = {
  id: 'new',
  name: 'OpenCode',
  busy: false,
  online: true,
  state: '已连接',
  model: 'small',
  models: [{ id: 'small' }, { id: 'large' }],
}
const resolve = (item, view = {}, action = request) =>
  resolvePending(action, { item, focus: 'new', visible: true, draft: '检查清单', ...view })

test('first send survives connecting and a settings page or modal opening before readiness', () => {
  const connecting = { ...ready, busy: true, online: false, state: '连接中', model: '' }
  assert.equal(resolve(connecting).kind, 'wait')
  assert.equal(resolve(ready, { visible: false }).kind, 'wait')
  assert.equal(resolve(ready).kind, 'send')
})

test('a relay editor without text waits for the conversation to be visible', () => {
  const relay = { ...request, text: '', relay: true }
  assert.equal(resolve(ready, { visible: false, draft: '' }, relay).kind, 'wait')
  assert.equal(resolve(ready, { draft: '' }, relay).kind, 'relay')
})

test('changing conversations or editing the draft cancels even during connection', () => {
  const connecting = { ...ready, busy: true, online: false, state: '连接中' }
  for (const view of [{ focus: 'other' }, { draft: '已编辑' }]) {
    const outcome = resolve(connecting, view)
    assert.equal(outcome.kind, 'cancel')
    assert.ok(outcome.reason)
  }
})

test('missing, archived, failed and replaced conversations release the send lock with feedback', () => {
  for (const item of [
    undefined,
    { ...ready, archived: true },
    { ...ready, busy: true, state: '执行中' },
    { ...ready, online: false, state: '失败' },
    { ...ready, name: 'Kimi Code' },
    { ...ready, model: 'large' },
    { ...ready, models: [{ id: 'large' }] },
  ]) {
    const outcome = resolve(item)
    assert.equal(outcome.kind, 'cancel')
    assert.ok(outcome.reason)
  }
})

test('native defaults do not require a model catalog', () => {
  assert.equal(
    resolve({ ...ready, models: [], model: '' }, {}, { ...request, model: undefined }).kind,
    'send',
  )
})

test('a disconnected snapshot after restart needs a single fresh read, never a second restart', () => {
  const offline = { ...ready, online: false, state: '已断开' }
  assert.equal(resolve(offline).kind, 'refresh')
  const checking = { ...request, checked: 'checking' }
  assert.equal(resolve(offline, {}, checking).kind, 'wait')
  assert.equal(resolve(ready, {}, checking).kind, 'send')
  const checked = { ...request, checked: true }
  assert.equal(resolve(offline, {}, checked).kind, 'cancel')
  assert.equal(resolve({ ...offline, busy: true, state: '连接中' }, {}, checked).kind, 'wait')
  assert.equal(resolve(ready, {}, checked).kind, 'send')
})
