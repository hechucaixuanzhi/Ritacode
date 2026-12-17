import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { Service } from '../dist/service.cjs'

const day = 24 * 60 * 60 * 1000
const now = Date.now()
const entry = resolve('.local/fixture-model-checks.exe')
const name = 'OpenCode'
const model = 'provider/flash'
const row = { name, model, at: now - 100, ok: true, entry }

function fixture(t, data, demo = false) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/model-checks-test-'))
  const file = join(dir, 'model-checks.json')
  const save = (value) => writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  if (data !== undefined) save(data)
  const service = new Service(process.cwd(), dir, demo)
  t.after(() => service.close())
  const agent = service.adapter(name)
  Object.assign(agent, { entry, custom: false, version: 'fixture' })
  const checks = () => service.snapshot().agents.find((a) => a.name === name).modelChecks
  const call = (state, overrides = {}) => {
    const thread = { id: 'synthetic', origin: entry, model, name, ...overrides }
    const record = service.book.start(thread, { source: 'test' }, [])
    if (state === '已中断') service.book.stop(thread.id)
    else if (state) service.book.finish(thread, record, state)
    return record
  }
  return { service, agent, save, checks, call }
}

test('model checks match entry, app and model, use only fresh values, and read once at startup', (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  const jsonId = '["deepseek-official","deepseek-v4-flash"]'
  const { checks, save, agent } = fixture(t, [
    row,
    { ...row, model: jsonId, ok: false },
    { ...row, ok: false, at: now - 200 },
    { ...row, name: 'MiMo Code', ok: false, at: now },
    { ...row, entry: entry + '.other', ok: false, at: now },
    { ...row, model: 'stale', at: now - day },
    { ...row, model: 'future', at: now + 1 },
    { ...row, model: 'not-boolean', ok: 1 },
    { ...row, model: '__proto__' },
    { ...row, model: 'x\nother' },
    null,
    {},
  ])
  const expected = { [model]: { at: row.at, ok: true }, [jsonId]: { at: row.at, ok: false } }
  assert.deepEqual({ ...checks() }, expected)
  save([])
  assert.deepEqual({ ...checks() }, expected)
  agent.custom = true
  assert.equal(checks(), undefined)
  agent.custom = false
  agent.entry = entry + '.replaced'
  assert.equal(checks(), undefined)
  agent.entry = entry
  clock += day
  assert.equal(checks(), undefined)
})

test('real completed calls supersede probes, omit private paths and survive restart; interruptions do not count', (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock++)
  const { service, agent, checks, call } = fixture(t, [row])
  const first = call('失败')
  assert.deepEqual(checks()?.[model], { at: first.end, ok: false })
  assert.ok(!JSON.stringify(first).includes('fixture-model-checks'))
  for (const state of ['已停止', '已中断']) call(state)
  call('成功', { origin: entry + '.other' })
  agent.custom = true
  call('成功')
  agent.custom = false
  assert.deepEqual(checks()?.[model], { at: first.end, ok: false })
  const empty = call('空回复')
  assert.deepEqual(checks()?.[model], { at: empty.end, ok: false })
  const last = call('成功')
  assert.deepEqual(checks()?.[model], { at: last.end, ok: true })
  const legacy = { id: 'legacy', name, model, at: clock++, end: clock++, state: '失败', source: 'test' }
  service.book.desktopCall(legacy)
  call(null)
  assert.deepEqual(checks()?.[model], { at: last.end, ok: true })
  service.close()
  const reopened = new Service(process.cwd(), service.dir, false)
  t.after(() => reopened.close())
  Object.assign(reopened.adapter(name), { entry, custom: false })
  assert.deepEqual(reopened.snapshot().agents.find((a) => a.name === name).modelChecks?.[model], {
    at: last.end,
    ok: true,
  })
})

test('demo never imports probes or attributes simulated calls', (t) => {
  const { checks, call } = fixture(t, [row], true)
  call('成功')
  assert.equal(checks(), undefined)
})

test('missing, malformed, oversized or non-array checks do not block startup', (t) => {
  for (const data of [undefined, 'bad json', row, ' '.repeat(1024 * 1024) + JSON.stringify([row])])
    assert.equal(fixture(t, data).checks(), undefined)
})
