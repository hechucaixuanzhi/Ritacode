import { sendMode } from '../src/types.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Service, clean, days, recommend, reminders } from '../dist/service.cjs'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const root = process.cwd()
mkdirSync('.local', { recursive: true })
const make = (ctx) => {
  const dir = mkdtempSync(join(root, '.local/unit-')),
    svc = new Service(root, dir, true)
  ctx.after(() => svc.close())
  return svc
}
async function until(fn) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > 15000) throw Error('timed out')
    await new Promise((r) => setTimeout(r, 40))
  }
}
async function connect(s, names = ['OpenCode']) {
  const ids = await s.action({ op: 'start', names, cwd: s.cwd })
  const ts = ids.map((id) => s.thread(id))
  await until(() => ts.every((t) => !t.busy))
  assert.ok(
    ts.every((t) => t.online),
    JSON.stringify(ts),
  )
  return ts
}
const job = (t, text) => ({ id: t.id, text, model: t.model, source: '未知' })
test('independent approval, streamed output, diff, conflict and scoped usage', async (ctx) => {
  const s = make(ctx),
    ts = await connect(s, ['WorkBuddy', 'MiniMax Code'])
  const p = { op: 'send', jobs: ts.map((t) => job(t, '审批')) }
  await assert.rejects(s.action(p), /冲突/)
  await s.action({ ...p, parallel: true })
  await until(() => ts.every((t) => t.asks.length))
  await assert.rejects(
    s.action({ op: 'approve', id: ts[0].id, key: ts[1].asks[0].key, yes: true }),
    /结束/,
  )
  for (const t of ts) await s.action({ op: 'approve', id: t.id, key: t.asks[0].key, yes: t === ts[0] })
  await until(() => ts.every((t) => !t.busy))
  assert.deepEqual(
    ts.map((t) => t.items.find((x) => x.kind === 'answer').value),
    ['模拟回复 · 已允许', '模拟回复 · 已拒绝'],
  )
  assert.ok(ts[0].items.some((x) => x.kind === 'diff'))
  assert.ok(!ts[1].items.some((x) => x.kind === 'diff'))
  assert.equal(s.usage.WorkBuddy.used, 12)
  assert.equal(s.history.length, 0)
})
test('two threads of one agent, stop one, change model, recover without duplicate transcript', async (ctx) => {
  const s = make(ctx),
    [a] = await connect(s),
    [b] = await connect(s)
  assert.notEqual(a.session, b.session)
  await s.action({ op: 'model', id: b.id, value: 'demo-large' })
  assert.equal(b.model, 'demo-large')
  await s.action({ op: 'send', jobs: [job(a, '等待'), job(b, '第二条')], parallel: true })
  await s.action({ op: 'stop', id: a.id })
  await until(() => !b.busy)
  assert.equal(a.online, false)
  assert.equal(b.online, true)
  await s.action({ op: 'rename', id: b.id, value: '恢复测试' })
  const before = b.items.length,
    session = b.session
  s.close()
  const restored = new Service(root, s.dir, true)
  ctx.after(() => restored.close())
  const t = restored.thread(b.id)
  assert.equal(t.title, '恢复测试')
  assert.ok(!t.online)
  await restored.action({ op: 'restart', id: t.id })
  await until(() => !t.busy)
  assert.equal(t.session, session)
  assert.equal(t.items.length, before)
  assert.ok(t.online)
  await restored.action({ op: 'archive', id: t.id })
  assert.equal(t.archived, true)
  await restored.action({ op: 'delete', id: t.id })
  assert.throws(() => restored.thread(t.id))
})
test('real mode preflight rejects unknown, unverified paid, API, mismatched model, duplicate, unsupported restore', async (ctx) => {
  const s = make(ctx),
    [t] = await connect(s)
  s.demo = false
  for (const source of ['未知', 'API Key', '付费余额', undefined])
    await assert.rejects(s.action({ op: 'send', jobs: [{ ...job(t, 'no'), source }] }), /阻止发送/)
  assert.equal(t.items.length, 0)
  const j = { ...job(t, 'no'), source: '订阅额度' }
  assert.throws(() => s.validate([{ ...j, model: 'x' }], true), /变化/)
  assert.throws(() => s.validate([j, j], true))
  t.items.push({ kind: 'user', value: 'history', at: Date.now() })
  t.load = false
  await s.action({ op: 'stop', id: t.id })
  await assert.rejects(s.connect(t), /不支持/)
})
test('manual balance history, stale and expired recommendations, idle and redaction', async (ctx) => {
  const s = make(ctx),
    name = 'MiniMax Code'
  await s.action({ op: 'quota', quota: { name, left: '35', source: '活动赠送' } })
  assert.equal(recommend(s.snapshot().agents, 7).name, name)
  await assert.rejects(s.action({ op: 'quota', quota: { name, left: '-40' } }))
  await s.action({ op: 'quota', quota: { name, left: '42', source: '免费积分', date: '2000-01-01' } })
  assert.equal(recommend(s.snapshot().agents, 7).quota.source, '活动赠送')
  await s.action({ op: 'quota', quota: { name, left: '35', source: '活动赠送', date: '2000-01-01' } })
  assert.equal(recommend(s.snapshot().agents, 7), undefined)
  assert.equal(days('2026-12-16', new Date(2026, 11, 15, 23, 59)), 1)
  assert.ok(reminders({ last: Date.now() - 9 * 86400000 }, 7).length)
  assert.ok(!clean('Bearer abcdefghi api_key=abcde').includes('abcde'))
  s.close()
  const fresh = new Service(root, s.dir, true)
  ctx.after(() => fresh.close())
  assert.equal(fresh.history.length, 3)
  assert.equal(fresh.history[1].left, '42')
})
test('native process drop and invalid paths do not leave live sessions', async (ctx) => {
  const s = make(ctx)
  await assert.rejects(s.action({ op: 'start', names: ['DSH'], cwd: 'relative' }))
  const [a] = await connect(s)
  await s.action({ op: 'send', jobs: [job(a, '退出进程')] })
  await until(() => !a.busy)
  assert.equal(a.online, false)
  assert.equal(a.state, '已断开')
  assert.equal(s.clients.size, 0)
})

test('Antigravity eligibility warning never counts as a model reply', async (ctx) => {
  const s = make(ctx)
  const [a] = await connect(s, ['Antigravity CLI'])
  s.clients.get(a.id).prompt = async () => {
    s.add(
      a,
      'answer',
      '⚠ Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location.',
    )
    return { stopReason: 'end_turn' }
  }
  await s.action({ op: 'send', jobs: [job(a, 'hello')] })
  await until(() => !a.busy)
  assert.equal(s.book.page(0)[0].state, '失败')
  assert.ok(a.items.some((i) => i.kind === 'note' && i.value.includes('当前地区')))
})
test('empty end_turn must show warning, explicit zero is distinct from missing data', async (ctx) => {
  const { tokenWindows } = await import('../src/types.ts')
  const s = make(ctx),
    [a] = await connect(s, ['MiMo Code'])
  await s.action({ op: 'send', jobs: [job(a, '空回复')] })
  await until(() => !a.busy)
  assert.ok(a.items.some((i) => i.kind === 'note' && i.value.includes('没有返回正文')))
  assert.deepEqual(tokenWindows([a]), [0, 0, 0])
  assert.deepEqual(tokenWindows([]), [undefined, undefined, undefined])
  const d = new Date(2026, 11, 15, 10)
  const items = [14, 15, 5].map((n) => ({
    kind: 'usage',
    at: new Date(2026, 11, n, 8).getTime(),
    tokens: 10,
  }))
  assert.deepEqual(tokenWindows([{ items }], d), [10, 20, 30])
})
test('provider classifier, secret environment filter, MiMo-only loopback and no global proxy change', async () => {
  const { nativeEnv, minimaxChannel } = await import('../src/adapters.ts')
  const env = {
    OPENAI_API_KEY: 'not-a-key',
    NO_PROXY: 'example.local',
    HTTPS_PROXY: 'http://localhost:8000',
  }
  const filtered = nativeEnv({ loopback: true }, env)
  assert.equal(filtered.OPENAI_API_KEY, undefined)
  assert.equal(filtered.NO_PROXY, 'example.local,localhost,127.0.0.1,::1')
  assert.equal(env.NO_PROXY, 'example.local')
  assert.equal(nativeEnv({}, env).NO_PROXY, env.NO_PROXY)
  const provider = (providerId) =>
    JSON.stringify({ minimaxModelSource: 'token_plan', providers: [{ providerId, active: true }] })
  assert.equal(minimaxChannel(provider('minimax_oauth')), 'OAuth Token Plan')
  assert.equal(minimaxChannel(provider('minimax_api')), 'API Key 或其他供应商')
  assert.equal(minimaxChannel('bad'), '未识别')
})
test('reconnect on old history fails safely if the selected executable changed', async (ctx) => {
  const s = make(ctx),
    [a] = await connect(s)
  await s.action({ op: 'stop', id: a.id })
  a.origin = 'some other path'
  await assert.rejects(s.action({ op: 'restart', id: a.id }), /变更/)
  assert.equal(a.online, false)
})
test('WorkBuddy auth metadata only produces a masked nickname', async () => {
  const { workBuddyAlias } = await import('../src/adapters.ts')
  assert.equal(
    workBuddyAlias({
      _meta: { 'codebuddy.ai/userinfo': { userNickname: '测试昵称', userId: 'not-stored' } },
    }),
    ' · 测***',
  )
  assert.equal(workBuddyAlias({ _meta: { 'codebuddy.ai/userinfo': { userName: 'private' } } }), '')
})

test('one source choice per live connection, model and manual quota record', async (ctx) => {
  const s = make(ctx)
  const [t] = await connect(s)
  const [other] = await connect(s)
  // Clients were launched as test doubles. Exercise real-mode validation on these clients only.
  s.demo = false
  const view = (id = t.id) => s.snapshot().threads.find((x) => x.id === id)
  const send = (reuse = false, source = '免费积分', text = 'hello') =>
    s.action({ op: 'send', parallel: false, jobs: [{ ...job(t, text), source, reuse }] })
  const done = () => until(() => !t.busy)
  assert.equal(sendMode([view()], false), 'direct')
  await assert.rejects(send(true), /失效/)
  await send()
  await done()
  assert.equal(view().sendSource, '免费积分')
  assert.equal(view(other.id).sendSource, undefined)
  assert.equal(sendMode([view()], false), 'direct')
  assert.equal(sendMode([view(), view(other.id)], false), 'confirm')
  assert.equal(
    s.db.db.prepare('SELECT data FROM sessions WHERE id=?').get(t.id).data.includes('sendSource'),
    false,
  )
  await assert.rejects(send(true, '订阅额度'), /失效/)
  await assert.rejects(send(true, 'API Key'), /阻止发送/)
  await send(true)
  await done()
  assert.equal(t.items.filter((i) => i.kind === 'user').length, 2)
  assert.match(t.items.filter((i) => i.kind === 'user').at(-1).detail, /沿用本会话/)
  await s.action({ op: 'forgetSource', id: t.id })
  await assert.rejects(send(true), /失效/)
  await send()
  await done()
  await s.action({ op: 'model', id: t.id, value: 'demo-large' })
  await s.action({ op: 'model', id: t.id, value: 'demo-small' })
  await assert.rejects(send(true), /失效/)
  await send()
  await done()
  await s.action({ op: 'quota', quota: { name: t.name, source: '订阅额度' } })
  assert.equal(view().sendSource, undefined)
  await send(false, '订阅额度')
  await done()
  await s.action({ op: 'stop', id: t.id })
  await s.action({ op: 'restart', id: t.id })
  await done()
  assert.ok(t.online)
  await assert.rejects(send(true, '订阅额度'), /失效/)
  await send(false, '免费积分', '空回复')
  await done()
  assert.equal(view().sendSource, undefined)
})
test('remembered choice cannot bypass conflict or tool review and is lost on native model change', async (ctx) => {
  const s = make(ctx)
  const [t, b] = await connect(s, ['OpenCode', 'DSH'])
  s.demo = false
  const view = () => s.snapshot().threads.find((x) => x.id === t.id)
  const send = (target, text, reuse = false, parallel = false) =>
    s.action({ op: 'send', parallel, jobs: [{ ...job(target, text), source: '活动赠送', reuse }] })
  await send(t, 'test')
  await until(() => !t.busy)
  await send(b, '等待')
  assert.equal(sendMode([view()], false), 'confirm')
  await assert.rejects(send(t, 'test', true), /冲突/)
  await s.action({ op: 'stop', id: b.id })
  assert.equal(sendMode([view()], false), 'direct')
  await send(t, '审批', true)
  await until(() => t.asks.length)
  assert.equal(t.state, '待审批')
  await s.action({ op: 'approve', id: t.id, key: t.asks[0].key, yes: false })
  await until(() => !t.busy)
  assert.equal(view().sendSource, '活动赠送')
  s.observe(t, { sessionUpdate: 'config_option_update', models: { currentModelId: 'different' } })
  assert.equal(view().sendSource, undefined)
})
