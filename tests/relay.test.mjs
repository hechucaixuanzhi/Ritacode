import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import { autoJob, billing, preferredQuota } from '../src/types.ts'
mkdirSync('.local', { recursive: true })
async function until(f) {
  const start = Date.now()
  while (!f()) {
    if (Date.now() - start > 16000) throw Error('timeout')
    await new Promise((done) => setTimeout(done, 30))
  }
}
async function setup(ctx) {
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/relay-')), true)
  ctx.after(() => s.close())
  const [id] = s.start(['OpenCode'], s.cwd)
  const steps = [
    { name: 'OpenCode', model: 'demo-small', role: 'draft' },
    { name: 'MiniMax Code', model: 'demo-large', role: 'review' },
    { name: 'MiniMax Code', model: 'demo-small', role: 'final' },
  ]
  await until(() => s.thread(id).online)
  return {
    s,
    id,
    steps,
    start: (text = 'task') => s.action({ op: 'relay', id, steps, text }),
    done: () => until(() => !s.relays.has(id)),
  }
}
test('one thread relays across apps and models, with one user request, ordered output and persistent provenance', async (ctx) => {
  const { s, id, start, done } = await setup(ctx)
  const catalog = await s.action({ op: 'catalog', name: 'MiniMax Code' })
  assert.equal(catalog.models.length, 2)
  const log = []
  const run = s.run.bind(s)
  s.run = (t, c, j, ...rest) => {
    log.push([t.name, t.model, j.text])
    c.prompt = async () => {
      s.add(t, 'answer', 'result-' + log.length)
      return { stopReason: 'end_turn' }
    }
    return run(t, c, j, ...rest)
  }
  await start()
  await done()
  const t = s.thread(id)
  assert.equal(s.threads.length, 1)
  assert.equal(s.rooms.list.length, 0)
  assert.equal(t.items.filter((i) => i.kind === 'user').length, 1)
  assert.equal(log.length, 3)
  assert.match(log[1][2], /result-1/)
  assert.match(log[2][2], /result-2/)
  assert.deepEqual(
    t.items.filter((i) => i.kind === 'answer').map((i) => [i.agent, i.model]),
    [
      ['OpenCode', 'demo-small'],
      ['MiniMax Code', 'demo-large'],
      ['MiniMax Code', 'demo-small'],
    ],
  )
  assert.equal(t.name, 'MiniMax Code')
  assert.equal(t.title, 'task')
  s.close()
  const reopened = new Service(process.cwd(), s.dir, true)
  ctx.after(() => reopened.close())
  assert.deepEqual(
    reopened.thread(id).items,
    t.items.map((i) => JSON.parse(JSON.stringify(i))),
  )
})
test('with takeover off, relay stops on empty reply and does not send later steps', async (ctx) => {
  const { s, id, steps, done } = await setup(ctx)
  s.clients.get(id).prompt = async () => ({ stopReason: 'end_turn' })
  await s.action({ op: 'relay', id, steps, text: 'task', autoTakeover: false })
  await done()
  assert.equal(s.thread(id).name, 'OpenCode')
  assert.match(s.thread(id).items.at(-1).value, /停在第 1 步/)
})
test('stop during relay preflight blocks concurrent changes and prevents dispatch', async (ctx) => {
  const { s, id, start, done } = await setup(ctx)
  let release
  s.preflight = () => new Promise((ok) => (release = ok))
  let sent = 0
  s.clients.get(id).prompt = () => sent++
  await start()
  assert.equal(s.snapshot().threads[0].relay.total, 3)
  await assert.rejects(start(), /接力|连接/)
  await assert.rejects(s.action({ op: 'switch', id, name: 'DSH' }), /接力/)
  await s.action({ op: 'stop', id })
  release()
  await done()
  assert.equal(sent, 0)
  assert.match(s.thread(id).items.at(-1).value, /已停止接力/)
})
test('per-app priorities persist and respect empty balances, source changes and native model limits', async (ctx) => {
  const { s, id } = await setup(ctx)
  const record = (name, source, left) => s.action({ op: 'quota', quota: { name, source, left } })
  for (const name of ['OpenCode', 'DSH']) {
    await record(name, '免费积分', '10')
    await record(name, '订阅额度', '3')
  }
  const source = (name) => s.snapshot().agents.find((a) => a.name === name).quota.source
  assert.equal(source('OpenCode'), '免费积分')
  const app = () => s.snapshot().agents.find((a) => a.name === 'OpenCode')
  const old = autoJob(s.thread(id), app(), s.prefs)
  await s.action({ op: 'prefs', prefs: { ...s.prefs, priorities: { OpenCode: '订阅额度' } } })
  assert.equal(source('OpenCode'), '订阅额度')
  assert.equal(source('DSH'), '免费积分')
  await assert.rejects(
    s.action({ op: 'send', jobs: [{ ...old, text: 'test' }], parallel: false }),
    /来源已变化/,
  )
  assert.equal(billing(app(), 'opencode/example-free', s.prefs), '免费积分')
  await record('OpenCode', '订阅额度', '0')
  assert.equal(source('OpenCode'), '免费积分')
  await record('OpenCode', '免费积分', '0')
  assert.equal(billing(app(), 'demo-small', s.prefs), '原生默认')
  assert.equal(preferredQuota(s.history, 'OpenCode', '订阅额度').left, '0')
  s.close()
  const reopened = new Service(process.cwd(), s.dir, true)
  ctx.after(() => reopened.close())
  assert.equal(reopened.prefs.priorities.OpenCode, '订阅额度')
})
test('default native channel sends without a picker, never upgrades to API on its own', async (ctx) => {
  const { s, id } = await setup(ctx)
  s.demo = false
  const app = () => s.snapshot().agents.find((a) => a.name === 'OpenCode')
  const job = () => ({ ...autoJob(s.thread(id), app(), s.prefs), text: 'hello' })
  assert.equal(job().source, '原生默认')
  await s.action({ op: 'send', jobs: [job()], parallel: false })
  await until(() => !s.thread(id).busy)
  await s.action({ op: 'quota', quota: { name: 'OpenCode', source: 'API Key', left: '3' } })
  await assert.rejects(s.action({ op: 'send', jobs: [job()], parallel: false }), /API/)
  assert.equal(s.thread(id).items.filter((i) => i.kind === 'user').length, 1)
  await s.action({
    op: 'prefs',
    prefs: { ...s.prefs, allowApi: true, priorities: { OpenCode: 'API Key' } },
  })
  assert.equal(job().source, 'API Key')
  await s.action({ op: 'send', jobs: [job()], parallel: false })
  await until(() => !s.thread(id).busy)
  assert.equal(s.thread(id).items.filter((i) => i.kind === 'user').length, 2)
})

test('single-thread relay automatically reassigns a failed role to a selected app and keeps later steps', async (ctx) => {
  const { s, id, start, done } = await setup(ctx)
  const log = []
  const run = s.run.bind(s)
  s.run = (t, c, j, ...rest) => {
    log.push([t.name, t.model, j.text])
    c.prompt = async () => {
      if (t.name === 'OpenCode') throw Error('403 real_name_required')
      s.add(t, 'answer', 'ok-' + log.length)
      return { stopReason: 'end_turn' }
    }
    return run(t, c, j, ...rest)
  }
  await start()
  await done()
  assert.deepEqual(
    log.map((x) => x.slice(0, 2)),
    [
      ['OpenCode', 'demo-small'],
      ['MiniMax Code', 'demo-large'],
      ['MiniMax Code', 'demo-large'],
      ['MiniMax Code', 'demo-small'],
    ],
  )
  assert.match(log[1][2], /draft.*接手 OpenCode/)
  assert.match(log[2][2], /ok-2/)
  assert.equal(s.thread(id).items.filter((x) => x.kind === 'user').length, 1)
  assert.match(s.thread(id).items.at(-1).value, /接力完成/)
})

test('an explicit refusal or isolation failure stops automatic single-thread reassignment', async (ctx) => {
  for (const reason of ['refusal', 'cancelled', '工作目录隔离 · 原文件已变化']) {
    const { s, id, start, done } = await setup(ctx)
    s.clients.get(id).prompt = async () => {
      if (reason.includes('隔离')) throw Error(reason)
      return { stopReason: reason }
    }
    await start()
    await done()
    assert.equal(s.thread(id).name, 'OpenCode')
    assert.match(s.thread(id).items.at(-1).value, /停在第 1 步/)
    assert.ok(s.thread(id).checkpoint.relay.autoTakeover)
  }
})
