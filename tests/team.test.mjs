import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
mkdirSync('.local', { recursive: true })
async function wait(f) {
  const start = Date.now()
  while (!f()) {
    if (Date.now() - start > 14000) throw Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}
function issue(prompt, value) {
  const id = prompt.match(/RITA_CALL \{"requestId":"([a-f0-9]{16})"/)?.[1]
  return id ? value.replace('RITA_CALL {"tool"', 'RITA_CALL {"requestId":"' + id + '","tool"') : value
}
async function setup(ctx, name = 'OpenCode') {
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/team-test-')), true)
  ctx.after(() => s.close())
  const [id] = s.start([name], s.cwd)
  const t = s.thread(id)
  await wait(() => t.online)
  const team = { agents: ['MiniMax Code'], files: [] }
  const send = (text, request = team) =>
    s.action({
      op: 'send',
      parallel: false,
      jobs: [{ id, model: t.model, source: '未知', text, team: request }],
    })
  const seen = []
  function simulate(fn) {
    const connect = s.connect.bind(s)
    s.connect = async (m, ...args) => {
      await connect(m, ...args)
      if (!s.members.has(m.id) || !s.clients.get(m.id)) return
      s.clients.get(m.id).prompt = async (prompt) => {
        seen.push({ app: m.name, prompt })
        const answer = issue(prompt, await fn(m.name, prompt))
        s.add(m, 'answer', answer)
        return { stopReason: 'end_turn' }
      }
    }
  }
  return { s, t, id, team, send, simulate, seen, done: () => wait(() => !t.busy) }
}
const call = (task, agent = 'MiniMax Code') =>
  'RITA_CALL ' + JSON.stringify({ tool: 'delegate_task', agent, task })
test('lead delegates on demand in one thread with consent, scoped history and file verification', async (ctx) => {
  const { s, t, send, simulate, seen, done } = await setup(ctx)
  await s.action({ op: 'remember', cwd: t.cwd, text: '记住：scope-sentinel' })
  s.add(t, 'user', 'prior-visible')
  simulate((name, prompt) => {
    if (name === 'MiniMax Code') return 'unique-result-582'
    if (prompt.includes('【Rita 协作结果】')) {
      writeFileSync(join(t.cwd, 'result.json'), '{"code":582}')
      return '已生成 result.json'
    }
    return call('核对数据')
  })
  await send('请复核后交付', { agents: ['MiniMax Code'], files: ['result.json'] })
  await done()
  assert.deepEqual(
    seen.map((r) => r.app),
    ['OpenCode', 'MiniMax Code', 'OpenCode'],
  )
  assert.match(seen[0].prompt, /prior-visible/)
  assert.doesNotMatch(seen[1].prompt, /prior-visible/)
  assert.match(seen[2].prompt, /unique-result-582/)
  assert.ok(seen.every((r) => r.prompt.includes('scope-sentinel')))
  assert.equal(t.team.state, '已验收')
  assert.equal(t.team.steps[0].result, 'unique-result-582')
  assert.deepEqual(
    t.items.filter((i) => i.kind === 'answer').map((i) => i.value),
    ['已生成 result.json'],
  )
  assert.equal(t.items[t.team.userIndex].value, '请复核后交付')
  assert.equal(s.clients.size, 1)
  assert.equal(s.members.size, 0)
  assert.equal(s.threads.length, 1)
  assert.equal(s.db.load().length, 1)
  assert.doesNotMatch(JSON.stringify(s.db.load()), /scope-sentinel/)
})
test('dropped history, paused memory, child output cannot command another agent, missing file fails', async (ctx) => {
  const { s, t, send, simulate, seen, done } = await setup(ctx, 'MiMo Code')
  await s.action({ op: 'remember', cwd: t.cwd, text: '记住：private-memory' })
  s.add(t, 'answer', 'prior-secret')
  await s.action({ op: 'dropContext', id: t.id })
  await s.action({ op: 'memoryScope', id: t.id, skip: true })
  simulate((name) =>
    name === 'MiniMax Code' ? call('nested', 'DSH') : seen.length === 1 ? call('检查') : '已完成。',
  )
  await send('请生成 missing.json')
  await done()
  assert.equal(t.team.state, '失败')
  assert.match(t.team.summary, /未找到交付文件/)
  assert.equal(t.team.steps.length, 1)
  assert.ok(
    seen.every((r) => !r.prompt.includes('private-memory') && !r.prompt.includes('prior-secret')),
  )
  assert.ok(!seen.some((r) => r.app === 'DSH'))
})
test('reject unapproved, repeated, over-budget and invalid tool dispatch; no implicit retry', async (ctx) => {
  const { s, t, team, send, simulate, seen, done } = await setup(ctx)
  await assert.rejects(send('x', { ...team, files: ['../unsafe.json'] }), /相对路径/)
  await assert.rejects(send('x', { ...team, agents: ['OpenCode'] }))
  await assert.rejects(send('x', { ...team, agents: ['豆包工作'] }))
  await assert.rejects(send('x', { ...team, agents: ['MiniMax Code', 'MiniMax Code'] }))
  assert.equal(t.items.length, 0)
  let next = () => call('任务', 'DSH')
  simulate((name) => (name === 'MiniMax Code' ? '反馈' : next()))
  await send('委派')
  await done()
  assert.equal(t.team.state, '失败')
  assert.equal(seen.length, 1)
  next = () => call('相同请求')
  await send('再委派')
  await done()
  assert.equal(t.team.steps.length, 1)
  assert.match(t.team.summary, /重复/)
  let n = 0
  next = () => call('different ' + ++n)
  await send('超过预算')
  await done()
  assert.equal(t.team.steps.length, 2)
  assert.equal(t.team.state, '失败')
  assert.equal(seen.filter((x) => x.app === 'MiniMax Code').length, 3)
  assert.equal(s.clients.size, 1)
})
test('failed participant cannot be overridden by a positive lead response', async (ctx) => {
  const { t, send, simulate, seen, done } = await setup(ctx)
  simulate((name) =>
    name === 'MiniMax Code' ? '未完成，找不到文件。' : seen.length === 1 ? call('请求') : '已完成。',
  )
  await send('核对数据')
  await done()
  assert.equal(t.team.state, '失败')
  assert.equal(t.team.steps[0].state, '失败')
})
test('automatic review keeps role, switches to an approved free partner and consumes the second delegation', async (ctx) => {
  const { s, t, send, simulate, seen, done } = await setup(ctx)
  const partners = s.partners.bind(s)
  s.partners = (req) =>
    partners(req).map((a) => ({ ...a, source: a.name === 'MiMo Code' ? '免费积分' : '订阅额度' }))
  simulate((name, prompt) => {
    if (name === 'OpenCode')
      return prompt.includes('【Rita 协作结果】')
        ? '复核结束'
        : call('复核清单').replace('delegate_task', 'request_review')
    if (name === 'MiniMax Code') throw Error('额度已用完')
    return '已独立核对'
  })
  await send('请伙伴独立复核', { agents: ['MiniMax Code', 'DSH', 'MiMo Code'], files: [] })
  await done()
  assert.deepEqual(
    seen.map((x) => x.app),
    ['OpenCode', 'MiniMax Code', 'MiMo Code', 'OpenCode'],
  )
  assert.equal(t.team.state, '待核对')
  assert.deepEqual(
    t.team.steps.map((step) => step.state),
    ['已转交', '已回复'],
  )
  assert.ok(t.team.steps.every((step) => step.review && step.task === '复核清单'))
  assert.match(t.team.steps[0].result, /额度已用完/)
  assert.match(seen[2].prompt, /只读检查/)
  assert.match(seen[2].prompt, /接手/)
  assert.match(seen[3].prompt, /已独立核对/)
  assert.match(seen[3].prompt, /剩余委派次数 0/)
  assert.doesNotMatch(seen[3].prompt, /RITA_CALL/)
  assert.equal(s.members.size, 0)
  assert.equal(s.clients.size, 1)
})
test('automatic collaboration cannot bypass refusal, isolation, review restrictions or the two-call budget', async (ctx) => {
  const { t, send, simulate, seen, done } = await setup(ctx)
  const request = { agents: ['MiniMax Code', 'MiMo Code', 'DSH'], files: [] }
  let error
  simulate((name, prompt) => {
    if (name === 'OpenCode')
      return prompt.includes('【Rita 协作结果】') ? '汇总完毕' : call('执行子任务')
    if (error) throw Error(error)
    return '未完成，服务暂不可用。'
  })
  for (error of [
    '用户已拒绝',
    '工作目录隔离 · 写入被阻止',
    '复核过程检测到非只读操作',
    '未授权，取消请求',
  ]) {
    seen.length = 0
    await send('协作处理', request)
    await done()
    assert.deepEqual(
      seen.map((x) => x.app),
      ['OpenCode', 'MiniMax Code', 'OpenCode'],
    )
    assert.equal(t.team.state, '失败')
    assert.equal(t.team.steps[0].state, '失败')
  }
  error = undefined
  seen.length = 0
  await send('协作重试', request)
  await done()
  assert.deepEqual(
    seen.map((x) => x.app),
    ['OpenCode', 'MiniMax Code', 'MiMo Code', 'OpenCode'],
  )
  assert.deepEqual(
    t.team.steps.map((x) => x.state),
    ['已转交', '失败'],
  )
  assert.equal(t.team.state, '失败')
})
test('approval is routed only to waiting partner; cancel releases all children and blocks concurrent writes', async (ctx) => {
  const { s, t, id, send, done } = await setup(ctx)
  const [other] = s.start(['DSH'], t.cwd)
  await wait(() => s.thread(other).online)
  await send('审批')
  await wait(() => t.asks.length)
  assert.match(t.asks[0].title, /MiniMax Code/)
  await s.action({ op: 'approve', id, key: t.asks[0].key, yes: true })
  await done()
  assert.match(t.team.steps[0].result, /已允许/)
  assert.equal(t.asks.length, 0)
  await send('等待')
  await wait(() => t.team?.state === '协作中' && s.members.size === 2)
  await assert.rejects(
    s.action({
      op: 'send',
      parallel: true,
      jobs: [{ id: other, text: 'new', model: s.thread(other).model, source: '未知' }],
    }),
    /协作任务/,
  )
  await s.action({ op: 'stop', id })
  assert.equal(t.team.state, '已停止')
  assert.equal(s.members.size, 0)
  assert.equal(s.teams.size, 0)
  assert.equal(s.clients.size, 1)
  assert.equal(t.busy, false)
})
test('manual relay rejects missing output even with two confident responses', async (ctx) => {
  const { s, t, id, done } = await setup(ctx)
  const step = { name: 'OpenCode', model: t.model, role: '核对' }
  await s.action({ op: 'relay', id, text: '生成 summary.json', steps: [step, step] })
  await wait(() => !s.relays.has(id))
  await done()
  assert.match(t.items.at(-1).value, /未找到交付文件/)
  assert.ok(!t.items.some((i) => i.value.startsWith('接力完成')))
})
test('a review cannot authorize a write; a quoted example cannot trigger dispatch', async (ctx) => {
  const { s, t, send, done, seen, simulate } = await setup(ctx)
  await send('复核审批')
  await done()
  assert.equal(t.team.state, '失败')
  assert.equal(t.asks.length, 0)
  assert.match(t.team.steps[0].result, /复核过程/)
  simulate(() => '\x60\x60\x60\n' + call('示例') + '\n\x60\x60\x60')
  await send('只给示例')
  await done()
  assert.equal(seen.length, 1)
  assert.equal(t.team.steps.length, 0)
  assert.equal(s.clients.size, 1)
})
test('handoff control messages do not leak into normal chats; native chunks without token events remain separate', async (ctx) => {
  const { s, t, send, done } = await setup(ctx)
  const connect = s.connect.bind(s)
  let n = 0
  s.connect = async (m, ...args) => {
    await connect(m, ...args)
    if (!s.members.has(m.id)) return
    s.clients.get(m.id).prompt = async (prompt) => {
      const value =
        m.name === 'MiniMax Code' ? 'ok' : ++n === 1 ? issue(prompt, call('测试')) : '最终结果'
      s.observe(m, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } })
      return { stopReason: 'end_turn' }
    }
  }
  await send('复核')
  await done()
  assert.equal(t.team.state, '待核对')
  assert.equal(t.items.at(-1).value, '最终结果')
  assert.equal(t.team.steps[0].result, 'ok')
  assert.equal(t.handoff, true)
  const parent = s.clients.get(t.id)
  parent.prompt = async (text) => {
    assert.match(text, /最终结果/)
    assert.doesNotMatch(text, /RITA_CALL/)
    s.add(t, 'answer', 'ok')
    return { stopReason: 'end_turn' }
  }
  await s.action({
    op: 'send',
    jobs: [{ id: t.id, text: '继续', model: t.model, source: '未知' }],
    parallel: false,
  })
  await done()
  assert.equal(t.handoff, false)
})

test('history keeps each delegation and an unrequested native edit invalidates review', async (ctx) => {
  const { s, t, send, simulate, seen, done } = await setup(ctx)
  simulate((name, prompt) => {
    if (name === 'MiniMax Code') {
      const reviewer = [...s.members.values()].find((entry) => entry.step)
      s.observe(reviewer.t, {
        sessionUpdate: 'tool_call',
        kind: 'edit',
        title: '原生修改',
        status: 'completed',
      })
      return '复核通过'
    }
    if (seen.length === 1) return call('核对').replace('delegate_task', 'request_review')
    if (prompt.includes('【用户任务】')) writeFileSync(join(t.cwd, 'report.txt'), 'success')
    return '已交付'
  })
  await send('请伙伴复核')
  await done()
  assert.equal(t.team.state, '失败')
  assert.match(t.team.steps[0].result, /非只读/)
  const index = t.team.userIndex
  await send('请 MiniMax Code 复核后创建 report.txt')
  await done()
  assert.equal(t.team.state, '待核对')
  assert.match(t.team.summary, /没有实际委派/)
  const saved = s.db.load()[0]
  assert.equal(saved.items[index].collaboration.state, '失败')
  assert.equal(saved.items[index].collaboration.steps[0].agent, 'MiniMax Code')
  assert.equal(saved.team.userIndex, t.team.userIndex)
})

test('one progress line may precede an identified call, stale and quoted turns never dispatch', async (ctx) => {
  const { t, send, seen, simulate, done } = await setup(ctx)
  let cached,
    mode = 'live'
  simulate((name, prompt) => {
    if (name === 'MiniMax Code') return 'OK'
    if (mode === 'quote') return '我举一个示例：\n' + call('不要执行')
    if (mode === 'old') return cached
    if (prompt.includes('【Rita 协作结果】')) return '复核完毕'
    cached = issue(prompt, call('核算与核对码'))
    return '我把核算与核对码交给 MiniMax Code 伙伴处理，稍等它返回真实结果。\n' + cached
  })
  await send('请复核')
  await done()
  assert.equal(t.team.steps[0].result, 'OK')
  assert.equal(t.items.at(-1).value, '复核完毕')
  mode = 'quote'
  await send('只给委派示例')
  await done()
  assert.equal(t.team.steps.length, 0)
  mode = 'old'
  await send('另一轮委派')
  await done()
  assert.equal(t.team.state, '失败')
  assert.match(t.team.summary, /编号/)
  assert.equal(seen.filter((x) => x.app === 'MiniMax Code').length, 1)
})
