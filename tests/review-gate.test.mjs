import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'
import { defaultRequirements, hintLimit } from '../src/tiers.ts'

const lead = 'OpenCode',
  worker = 'MiniMax Code',
  quick = 'MiMo Code',
  reviewer = 'WorkBuddy',
  alternate = 'DSH'
const standard = [lead, worker, quick, reviewer]
const assignment = '模块接口按月汇总\nRITA_MODULE 汇总甲乙两列\nRITA_QUICK 逐项核对税率'
const accepted = '已复核汇总和税率，符合交付要求。\nRITA_REVIEW PASS'
const rework = (target) => '请补充边界样例 Q17\nRITA_REVIEW ' + target

// Keep the service, transports, budget ledger, model changes and relay state machine.
// Replace only the simulated provider's answer, including on reconnected clients.
async function scenario(
  ctx,
  { plan = assignment, reviews = [accepted], interrupt, selfReview = false, updateFunds } = {},
) {
  mkdirSync('.local', { recursive: true })
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/review-gate-')), true)
  ctx.after(() => s.close())
  const choice = (name) => ({
    name,
    model: name === lead || name === reviewer ? 'demo-large' : 'demo-small',
  })
  const tiers = {
    sota: (selfReview ? [lead] : [lead, reviewer]).map(choice),
    module: (interrupt || updateFunds ? [worker, alternate] : [worker]).map(choice),
    quick: [choice(quick)],
  }
  for (const { name } of Object.values(tiers).flat()) await s.action({ op: 'catalog', name })
  await s.action({ op: 'tiersSave', tiers })
  const prompts = []
  if (updateFunds) {
    s.book.read = async () =>
      [worker, alternate].map((name) => ({
        name,
        status: '测试',
        balances: [
          {
            name,
            left: updateFunds(name, prompts.length),
            total: 100,
            unit: '积分',
            origin: 'native',
            source: '免费积分',
            plan: '测试',
            at: Date.now(),
          },
        ],
      }))
    s.refreshForDispatch = () => s.book.refresh(s.adapters, false)
  }
  let round = 0
  const invoke = s.invoke.bind(s)
  s.invoke = (t, c, ...args) => {
    c.prompt = async (text) => {
      prompts.push({ name: t.name, model: t.model, text })
      if (t.name === worker && interrupt) {
        if (interrupt === 'edit') {
          s.observe(t, {
            sessionUpdate: 'tool_call',
            toolCallId: 'test-edit',
            kind: 'edit',
            title: '模拟写入',
            status: 'in_progress',
          })
          c.close('原生进程退出 2')
          throw Error('原生进程退出 2')
        }
        throw Error('provider unavailable')
      }
      let answer
      if (prompts.length === 1) answer = plan
      else if (t.name === reviewer || t.name === lead) answer = reviews[round++] ?? '意外的额外复审'
      else if (prompts.length === 5) answer = '已经补充样例 Q17，验证正确'
      else answer = t.name === quick ? '税率核对一致' : '甲乙合计 123'
      s.add(t, 'answer', answer)
      return { stopReason: 'end_turn', usage: { totalTokens: 17 } }
    }
    return invoke(t, c, ...args)
  }
  const id = await s.action({
    op: 'tiersDispatch',
    cwd: s.cwd,
    task: { automatic: true, mode: 'chain', text: '汇总表内数据并核对税率' },
  })
  const end = Date.now() + 20000
  while (s.inFlight(id)) {
    if (Date.now() > end) assert.fail('模拟串联超时 ' + JSON.stringify(prompts.map((p) => p.name)))
    await wait(20)
  }
  const t = s.thread(id)
  const names = prompts.map((p) => p.name)
  const calls = s.snapshot().budget.calls.slice().reverse()
  const notes = t.items
    .filter((i) => i.kind === 'note')
    .map((i) => i.value)
    .join('\n')
  const user = t.items.filter((i) => i.kind === 'user')
  assert.equal(user.length, 1)
  assert.deepEqual(
    calls.map((c) => [c.name, c.model]),
    prompts.map((p) => [p.name, p.model]),
  )
  assert.ok(calls.every((c) => c.end >= c.at))
  return { t, prompts, names, calls, notes, verification: user[0].verification || '' }
}

function finished(result) {
  assert.match(result.verification, /SOTA 复审通过/)
  assert.match(result.notes, /接力完成/)
  assert.ok(!result.t.checkpoint)
}
function stopped(result, index) {
  assert.doesNotMatch(result.verification, /SOTA 复审通过/)
  assert.doesNotMatch(result.notes, /接力完成/)
  assert.equal(result.t.checkpoint?.relay?.index, index, result.notes)
}

test('主控回复后重新比较模块档余量，同期限下改派给剩余比例更高的成员', async (ctx) => {
  const result = await scenario(ctx, {
    updateFunds: (name, count) => (name === worker ? (count ? 5 : 95) : 50),
  })
  assert.deepEqual(result.names, [lead, alternate, quick, reviewer])
  finished(result)
})
test('交接时本档成员均已耗尽，保留断点且不调用原成员', async (ctx) => {
  const result = await scenario(ctx, { updateFunds: (_, count) => (count ? 0 : 100) })
  assert.deepEqual(result.names, [lead])
  stopped(result, 1)
})
test('主控分工各自写入当步任务，模块和快速档的成果均交给另一位 SOTA 复核', async (ctx) => {
  const result = await scenario(ctx)
  for (const [i, band] of ['sota', 'module', 'quick', 'sota'].entries()) {
    const section = result.prompts[i].text.split('本档执行要求').at(-1).split('\n\n')[0]
    assert.ok(section.includes(defaultRequirements[band]))
    assert.equal(Object.values(defaultRequirements).filter((x) => section.includes(x)).length, 1)
  }
  assert.deepEqual(result.names, standard)
  const [, module, small, review] = result.prompts
  assert.match(module.text, /本步分工[^\n]*\n汇总甲乙两列/)
  assert.match(small.text, /本步分工[^\n]*\n逐项核对税率/)
  assert.match(review.text, /甲乙合计 123/)
  assert.match(review.text, /税率核对一致/)
  assert.deepEqual(
    result.calls.map((c) => c.tier),
    ['SOTA', '模块执行', '快速任务', 'SOTA'],
  )
  assert.ok(result.calls.every((c) => c.state === '成功' && c.tokens === 17))
  finished(result)
})
test('仅一位 SOTA 时由主控复审，完成前必须返回明确通过标记', async (ctx) => {
  const result = await scenario(ctx, { selfReview: true })
  assert.deepEqual(result.names, [lead, worker, quick, lead])
  assert.match(result.prompts[3].text, /主控验收/)
  finished(result)
})
for (const [target, agent] of [
  ['MODULE', worker],
  ['QUICK', quick],
]) {
  test(target + ' 只退回指定档一次，携带复审意见，第二次复审通过才完成', async (ctx) => {
    const result = await scenario(ctx, { reviews: [rework(target), accepted] })
    assert.deepEqual(result.names, [...standard, agent, reviewer])
    assert.match(result.prompts[4].text, /复审意见[^\n]*\n请补充边界样例 Q17/)
    assert.match(result.prompts[5].text, /已经补充样例 Q17/)
    assert.ok(result.prompts[4].text.includes(defaultRequirements[target.toLowerCase()]))
    assert.ok(result.prompts[5].text.includes(defaultRequirements.sota))
    finished(result)
  })
}
test('第二次复审又退回时暂停，不能再派第七次调用', async (ctx) => {
  const result = await scenario(ctx, { reviews: [rework('MODULE'), rework('QUICK')] })
  assert.deepEqual(result.names, [...standard, worker, reviewer])
  stopped(result, 5)
})
for (const review of [
  '结论看起来没问题',
  '核对未通过\nRITA_REVIEW FAIL',
  'RITA_REVIEW FAIL\nRITA_REVIEW PASS',
]) {
  test('拒绝没有唯一明确通过结论的复审 ' + review.replaceAll('\n', ' / '), async (ctx) => {
    const result = await scenario(ctx, { reviews: [review] })
    assert.deepEqual(result.names, standard)
    stopped(result, 3)
  })
}
test('缺少快速档分工即停止，不发送给下一位或自动换主控重做', async (ctx) => {
  const result = await scenario(ctx, { plan: 'RITA_MODULE 汇总甲乙两列' })
  assert.deepEqual(result.names, [lead])
  stopped(result, 0)
})
test('无副作用的模块失败由同档备选接手，交付仍需复审', async (ctx) => {
  const result = await scenario(ctx, { interrupt: 'provider' })
  assert.deepEqual(result.names, [lead, worker, alternate, quick, reviewer])
  assert.ok(result.prompts[2].text.includes(defaultRequirements.module))
  assert.equal(result.calls[1].state, '失败')
  finished(result)
})
test('写入工具已启动后连接中断时保留断点，既不重发也不自动交给备选', async (ctx) => {
  const result = await scenario(ctx, { interrupt: 'edit' })
  assert.deepEqual(result.names, [lead, worker])
  assert.notEqual(result.calls[1].state, '成功')
  stopped(result, 1)
})
test('三档要求单独保存，模型绑定不变，重开后普通快捷分发沿用，本次修改不持久化', async (ctx) => {
  const dir = mkdtempSync(resolve('.local/tier-requirement-'))
  const a = new Service(process.cwd(), dir, true)
  const pins = { sota: [{ name: lead, model: 'demo-large' }], module: [], quick: [] }
  const expected = { sota: '确认接口及交付', module: defaultRequirements.module, quick: '核对两位小数' }
  try {
    await a.action({ op: 'catalog', name: lead })
    await a.action({ op: 'tiersSave', tiers: pins })
    await a.action({ op: 'tierRequirementsSave', requirements: { ...expected, module: '  ' } })
    assert.deepEqual(a.snapshot().tiers, pins)
    for (const value of [null, {}, 'bad', { ...expected, sota: 'x'.repeat(hintLimit + 1) }]) {
      await assert.rejects(a.action({ op: 'tierRequirementsSave', requirements: value }))
    }
  } finally {
    a.close()
  }
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  assert.deepEqual(s.snapshot().tierRequirements, expected)
  assert.deepEqual(s.snapshot().tiers, pins)
  await s.action({ op: 'catalog', name: lead })
  const prompts = []
  const run = s.run.bind(s)
  s.run = (t, c, j, ...args) => {
    prompts.push(j.text)
    return run(t, c, j, ...args)
  }
  for (const override of [{ ...expected, sota: '只在本次核对预算' }, undefined]) {
    const id = await s.action({
      op: 'tiersDispatch',
      cwd: s.cwd,
      task: { automatic: true, mode: 'sota', text: '验证分工', requirements: override },
    })
    const until = Date.now() + 10000
    while (s.inFlight(id) && Date.now() < until) await wait(25)
    assert.equal(!!s.inFlight(id), false)
    assert.ok(prompts.at(-1).includes((override ?? expected).sota))
    assert.ok(!prompts.at(-1).includes(expected.quick))
  }
  assert.equal(prompts.length, 2)
  assert.deepEqual(s.snapshot().tierRequirements, expected)
})
