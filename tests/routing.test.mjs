import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { Service } from '../dist/service.cjs'
import { ranked, contextExcerpt } from '../src/types.ts'
mkdirSync('.local', { recursive: true })
function make(ctx, confirm) {
  const s = new Service(
    process.cwd(),
    mkdtempSync(resolve('.local/routing-')),
    true,
    undefined,
    undefined,
    confirm,
  )
  ctx.after(() => s.close())
  return s
}
async function until(f) {
  const start = Date.now()
  while (!f()) {
    if (Date.now() - start > 16000) throw Error('timeout')
    await new Promise((r) => setTimeout(r, 25))
  }
}
async function submit(s, id, text, source = '未知') {
  const t = s.thread(id)
  await s.action({ op: 'send', jobs: [{ id, text, model: t.model, source }], parallel: false })
  await until(() => !t.busy)
}
test('warm all fifteen transports without history, adopt one blank without extra process and release on disable', async (ctx) => {
  const s = make(ctx)
  await Promise.all([s.warm(), s.warm()])
  assert.equal(s.snapshot().agents.filter((a) => a.warm === '在线').length, 15)
  assert.equal(s.clients.size, 15)
  assert.equal(s.activeCount, 0)
  assert.deepEqual(s.db.load(), [])
  const [id] = s.start(['OpenCode'], s.cwd)
  assert.equal(s.clients.size, 15)
  assert.equal(s.thread(id).online, true)
  assert.equal(s.activeCount, 1)
  await s.action({ op: 'prefs', prefs: { ...s.prefs, autoConnect: false } })
  assert.equal(s.clients.size, 1)
  assert.equal(s.thread(id).online, true)
  s.close()
  assert.equal(s.clients.size, 0)
})
test('switch in place sends only this conversation once, keeps attributed history and allows opt-out', async (ctx) => {
  const s = make(ctx)
  const [id, other] = s.start(['OpenCode', 'DSH'], s.cwd)
  await until(() => s.threads.every((x) => x.online))
  await submit(s, other, 'second-thread-only')
  await submit(s, id, 'alpha-42')
  s.add(s.thread(id), 'tool', 'tool-only')
  s.add(s.thread(id), 'note', 'notes-only')
  await s.action({ op: 'pin', id })
  await s.action({ op: 'switch', id, name: 'Kimi Code' })
  const t = s.thread(id)
  assert.equal(t.handoff, true)
  assert.equal(t.pinned, true)
  assert.equal(t.items.find((i) => i.kind === 'answer').agent, 'OpenCode')
  assert.equal(t.name, 'Kimi Code')
  assert.equal(s.threads.length, 2)
  const c = s.clients.get(id),
    calls = [],
    prompt = c.prompt.bind(c)
  c.prompt = (text) => {
    calls.push(text)
    return prompt(text)
  }
  await submit(s, id, 'next')
  await submit(s, id, 'last')
  assert.match(calls[0], /alpha-42/)
  assert.doesNotMatch(calls[0], /second-thread-only|tool-only|notes-only/)
  assert.equal(calls[1].split('【本轮请求】\n').at(-1), 'last')
  assert.doesNotMatch(calls[1], /alpha-42/)
  assert.equal(t.items.filter((i) => i.kind === 'answer').at(-1).agent, 'Kimi Code')
  await s.action({ op: 'switch', id, name: 'OpenCode' })
  await s.action({ op: 'dropContext', id })
  const otherClient = s.clients.get(id),
    otherPrompt = otherClient.prompt.bind(otherClient)
  otherClient.prompt = (text) => {
    calls.push(text)
    return otherPrompt(text)
  }
  await submit(s, id, 'fresh')
  assert.equal(calls.at(-1).split('【本轮请求】\n').at(-1), 'fresh')
  assert.doesNotMatch(calls.at(-1), /alpha-42/)
  assert.ok(
    contextExcerpt(Array.from({ length: 20 }, () => ({ kind: 'answer', value: 'a'.repeat(6000) })))
      .length < 16100,
  )
  s.close()
  const restored = new Service(process.cwd(), s.dir, true)
  ctx.after(() => restored.close())
  assert.equal(restored.thread(id).pinned, true)
  assert.equal(restored.thread(id).items.filter((i) => i.kind === 'user').length, 4)
})
test('failed switch leaves old connection usable', async (ctx) => {
  const s = make(ctx)
  const [id] = s.start(['OpenCode'], s.cwd)
  await until(() => s.thread(id).online)
  s.adapter('Kimi Code').cmd = { exe: process.execPath, args: ['-e', 'process.exit(1)'] }
  await assert.rejects(s.action({ op: 'switch', id, name: 'Kimi Code' }))
  assert.equal(s.thread(id).name, 'OpenCode')
  assert.ok(s.thread(id).online && !s.thread(id).busy)
  await submit(s, id, 'still working')
})
test('routing excludes stale, depleted and unverified sources then ranks free before plan before opted-in API', async (ctx) => {
  const s = make(ctx)
  const record = (name, source, left) => s.action({ op: 'quota', quota: { name, source, left } })
  await record('Kimi Code', '订阅额度', '50')
  await record('OpenCode', '免费积分', '10')
  await record('DSH', 'API Key', '90')
  await record('MiMo Code', '活动赠送', '0')
  const names = () => ranked(s.snapshot().agents, s.prefs.allowApi).map((a) => a.name)
  assert.deepEqual(names(), ['OpenCode', 'Kimi Code'])
  await s.action({ op: 'prefs', prefs: { ...s.prefs, allowApi: true } })
  assert.deepEqual(names(), ['OpenCode', 'Kimi Code', 'DSH'])
  const [id] = await s.action({ op: 'start', names: ['OpenCode'], cwd: s.cwd, auto: true })
  await until(() => s.thread(id).online)
  await record('OpenCode', '免费积分', '0')
  await s.action({ op: 'switch', id, name: 'Kimi Code', auto: true })
  assert.equal(s.thread(id).autoRoute, true)
  s.history.find((q) => q.name === 'Kimi Code').at -= 86400001
  assert.deepEqual(names(), ['DSH'])
  await assert.rejects(s.action({ op: 'switch', id, name: 'OpenCode', auto: true }), /推荐顺序/)
})
test('API requires opt-in, valid API balance and fresh confirmation every time; credentials never submitted', async (ctx) => {
  let calls = 0
  const s = make(ctx, async () => ++calls === 2)
  const [id] = s.start(['OpenCode'], s.cwd)
  await until(() => s.thread(id).online)
  s.demo = false // keep fixture subprocess and use real validation only
  await s.action({ op: 'quota', quota: { name: 'OpenCode', source: 'API Key', left: '5' } })
  await assert.rejects(submit(s, id, 'no', '免费积分'), /API 渠道/)
  await assert.rejects(submit(s, id, 'no', 'API Key'), /阻止/)
  await s.action({ op: 'prefs', prefs: { ...s.prefs, allowApi: true } })
  await assert.rejects(submit(s, id, 'no', 'API Key'), /取消/)
  assert.equal(s.thread(id).items.length, 0)
  await submit(s, id, 'approved', 'API Key')
  assert.equal(s.snapshot().threads[0].sendSource, undefined)
  await assert.rejects(submit(s, id, 'no', 'API Key'), /取消/)
  assert.equal(calls, 3)
  assert.equal(s.thread(id).items.filter((i) => i.kind === 'user').length, 1)
})
test('workspace files never follow relative escapes or list excluded folders', async (ctx) => {
  const s = make(ctx)
  writeFileSync(join(s.cwd, 'welcome.md'), 'ok')
  mkdirSync(join(s.cwd, '.git'))
  const files = (sub) => s.action({ op: 'files', cwd: s.cwd, sub })
  assert.deepEqual(await files(''), [{ name: 'welcome.md', dir: false }])
  await assert.rejects(files('..'), /超出/)
})

test('Kimi requires exactly one managed OAuth entry and never treats inline keys as OAuth', async () => {
  const { kimiOAuth } = await import('../src/adapters.ts')
  const yes = 'managed:kimi-code type=kimi models=6 source=oauth'
  assert.ok(kimiOAuth('moonshot-cn type=kimi models=2 source=inline\n' + yes))
  for (const row of [
    yes + '\n' + yes,
    yes.replace('oauth', 'inline'),
    yes.replace('managed:', ''),
    yes.replace('6', '0'),
    yes + ' unknown',
  ])
    assert.equal(kimiOAuth(row), false)
})
test('auth failure on a connected transport disqualifies it until a successful manual reply', async (ctx) => {
  const s = make(ctx)
  const [id] = s.start(['Kimi Code'], s.cwd)
  await until(() => s.thread(id).online)
  await s.action({ op: 'quota', quota: { name: 'Kimi Code', source: '订阅额度', left: '1' } })
  const c = s.clients.get(id),
    prompt = c.prompt.bind(c)
  c.prompt = async () => {
    throw Error('需要登录，请先完成原生授权')
  }
  await submit(s, id, 'auth test')
  assert.equal(s.status['Kimi Code'].auth, '需登录')
  assert.equal(ranked(s.snapshot().agents).length, 0)
  c.prompt = prompt
  await submit(s, id, 'manual')
  assert.equal(ranked(s.snapshot().agents)[0]?.name, 'Kimi Code')
})
test('OpenCode rejects mislabeled native models before prompt, including stale API records', async (ctx) => {
  const s = make(ctx)
  const [id] = s.start(['OpenCode'], s.cwd)
  await until(() => s.thread(id).online)
  const t = s.thread(id)
  t.models = [{ id: 'opencode/example-free', name: 'Free' }, ...t.models]
  s.demo = false
  await assert.rejects(submit(s, id, 'no', '免费积分'), /-free/)
  t.model = 'opencode/example-free'
  await assert.rejects(submit(s, id, 'no', '订阅额度'), /免费模型/)
  await s.action({ op: 'quota', quota: { name: 'OpenCode', source: 'API Key', left: '2' } })
  s.history[0].at -= 86400001
  await assert.rejects(submit(s, id, 'no', '免费积分'), /API 渠道/)
  assert.equal(t.items.length, 0)
})
