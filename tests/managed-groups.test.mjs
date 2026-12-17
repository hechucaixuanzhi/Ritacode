import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'

const agents = ['OpenCode', 'WorkBuddy', 'MiMo Code', 'Kimi Code']
async function until(ok, reason = () => '未达到预期状态') {
  const end = Date.now() + 30000
  while (!ok()) {
    if (Date.now() > end) throw Error(reason())
    await wait(20)
  }
}

async function fixture(ctx, dir) {
  mkdirSync('.local', { recursive: true })
  const restore = !!dir
  dir ??= mkdtempSync(resolve('.local/managed-group-'))
  const s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  // Keep isolated demo processes and catalogues, never discover user credentials.
  s.prefs.autoConnect = false
  await Promise.all(agents.map((name) => s.warm(name)))
  const roomAction = (command) => s.action({ op: 'room', command })
  let id = s.rooms.list[0]?.id
  if (!restore) {
    await s.action({
      op: 'tiersSave',
      tiers: {
        sota: agents.slice(0, 2).map((name) => ({ name, model: 'demo-large' })),
        quick: [],
        module: [],
      },
    })
    id = await roomAction({
      kind: 'create',
      managed: true,
      members: [],
      cwd: s.cwd,
      skipMemory: true,
      title: '',
    })
  }
  const room = s.rooms.list.find((r) => r.id === id)
  const action = (kind, more = {}) => roomAction({ id, kind, ...more })
  const task = (text) => action('task', { task: text, target: 'all', choices: [] })
  const enqueue = (text) => s.action({ op: 'enqueue', id, targets: [], text })
  const pending = () => s.snapshot().outbox[id]
  const latest = () => room.rounds.at(-1)
  const diagnostic = () =>
    JSON.stringify({
      state: latest()?.state,
      error: latest()?.reason,
      steps: latest()?.steps.map((x) => [x.node, x.state, x.error]),
      queue: pending()?.held,
    })
  const stopped = async (state = '完成', n = 1) => {
    await until(() => room.rounds.length === n && latest().state !== '执行中', diagnostic)
    assert.equal(latest().state, state, diagnostic())
    return latest()
  }
  return { s, dir, id, room, action, task, enqueue, pending, latest, stopped, diagnostic }
}

const worker = (job, id) => job.text.includes('当前步骤 ' + id + '\n')
const nodes = (r) => r.steps.map((x) => x.node)
test('本地验收不通过时总控口头放行无效，必须修复并重新验收', async (ctx) => {
  const f = await fixture(ctx)
  const { s } = f
  let attempts = 0
  s.run = async (t, c, j) => {
    const slot = s.rooms.managed.slot(t)
    let answer
    if (slot.step.node === '$lead')
      answer = JSON.stringify({
        steps: [{ id: 'work', tier: 'quick', task: '生成文件', files: ['report.txt'] }],
      })
    else if (slot.step.node === '$review') {
      slot.defects = attempts === 1 ? ['report.txt · 断言失败'] : []
      answer = JSON.stringify({ decision: 'pass', summary: '通过' })
    } else {
      if (attempts) assert.match(j.text, /断言失败/)
      writeFileSync(join(s.cwd, 'report.txt'), 'version ' + ++attempts)
      answer = '已写入报告'
    }
    s.add(t, 'answer', answer)
    return true
  }
  await f.task('做一份工作报告')
  const r = await f.stopped()
  assert.equal(attempts, 2)
  assert.equal(r.schedule.revision, 1)
  assert.deepEqual(nodes(r), ['$lead', 'work', '$review', 'work', '$review'])
})

for (const stuck of [true, false]) {
  test(
    stuck ? '重复同一文件三次不通过时保留进度' : '连续四次修订后仍由总控复审，独立步骤只做一次',
    async (ctx) => {
      const f = await fixture(ctx)
      const { s } = f
      let reviews = 0,
        writes = 0,
        other = 0
      s.run = async (t, c, j) => {
        let answer
        if (j.text.startsWith('你是群聊的 SOTA 总控')) {
          answer = JSON.stringify({
            steps: [
              { id: 'a', tier: 'quick', task: '编写成果', files: ['done.txt'] },
              { id: 'b', tier: 'quick', task: '独立检查' },
            ],
          })
        } else if (worker(j, 'a')) {
          writes++
          writeFileSync(join(s.cwd, 'done.txt'), '版本' + (stuck ? 1 : writes))
          answer = '已写入 done.txt'
        } else if (worker(j, 'b')) {
          other++
          answer = '已核对独立事项'
        } else {
          reviews++
          answer = JSON.stringify(
            reviews > 4
              ? { decision: 'pass', summary: '交付和核查通过' }
              : { decision: 'redo', ids: ['a'], summary: '补齐第' + reviews + '项' },
          )
        }
        s.add(t, 'answer', answer)
        return true
      }
      await f.task('按要求制作清单')
      const r = await f.stopped(stuck ? '已暂停' : '完成')
      assert.equal(other, 1)
      assert.equal(writes, stuck ? 3 : 5)
      assert.equal(r.schedule.revision, stuck ? 3 : 4)
      assert.equal(reviews, writes)
      if (stuck) assert.match(r.reason, /重复出现/)
      else assert.equal(nodes(r).at(-1), '$review')
    },
  )
}

test('自动群由优先主控拆解，独立应用并行执行，复审只退回指定步骤及其下游', async (ctx) => {
  const f = await fixture(ctx)
  const { s, room } = f
  assert.equal(room.managed, true)
  const calls = []
  const base = s.run.bind(s)
  let running = 0,
    peak = 0
  const arrived = new Set()
  s.run = async (t, c, j, ...rest) => {
    calls.push({ name: t.name, text: j.text, model: t.model, restricted: s.rooms.planOnly(t) })
    peak = Math.max(peak, ++running)
    try {
      // The two demo processes may start at very different speeds in the full
      // suite. Hold the first until the other reaches the native call boundary.
      if (worker(j, 'a') || worker(j, 'b')) {
        arrived.add(worker(j, 'a') ? 'a' : 'b')
        await until(() => arrived.size === 2, f.diagnostic)
      }
      return await base(t, c, j, ...rest)
    } finally {
      running--
    }
  }
  await f.task('测试返工')
  const r = await f.stopped()
  assert.equal(peak, 2)
  assert.deepEqual(nodes(r), ['$lead', 'a', 'b', 'c', '$review', 'a', 'c', '$review'])
  assert.equal(r.schedule.revision, 1)
  assert.deepEqual(r.schedule.lead, { name: 'OpenCode', model: 'demo-large' })
  assert.deepEqual(
    calls.filter((x) => x.model === 'demo-large').map((x) => [x.name, x.restricted]),
    [
      ['OpenCode', true],
      ['WorkBuddy', true],
      ['WorkBuddy', true],
    ],
  )
  const [a, b] = r.steps.slice(1, 3)
  assert.notEqual(a.id, b.id)
  assert.ok(a.startedAt < b.finishedAt && b.startedAt < a.finishedAt)
  assert.ok(r.steps[3].startedAt >= Math.max(a.finishedAt, b.finishedAt))
  assert.match(calls[3].text, /已交付 a/)
  assert.match(calls[3].text, /已交付 b/)
  assert.match(calls[5].text, /补充第一项/)
  assert.match(calls[6].text, /完成修订/)
  assert.match(calls[6].text, /已交付 b/)
  assert.equal(r.steps.at(-1).summary, '模拟验收通过')
  assert.equal(s.activeCount, 0)
})

test('某模块执行出错时只让其他可用成员接手该模块，已完成和并行进度不重发', async (ctx) => {
  const f = await fixture(ctx)
  const { s } = f
  const base = s.run.bind(s)
  let failed
  s.run = async (t, c, j, ...rest) => {
    if (worker(j, 'a') && !failed) {
      failed = t.name
      throw Error('测试执行故障')
    }
    return base(t, c, j, ...rest)
  }
  await f.task('处理三步任务')
  const r = await f.stopped()
  const attempts = r.steps.filter((x) => x.node === 'a')
  assert.deepEqual(
    attempts.map((x) => x.state),
    ['失败', '完成'],
  )
  assert.notEqual(s.thread(attempts[1].id).name, failed)
  assert.match(attempts[0].error, /测试执行故障/)
  for (const node of ['$lead', 'b', 'c', '$review'])
    assert.equal(nodes(r).filter((n) => n === node).length, 1)
  assert.equal(r.schedule.results.a, r.steps.indexOf(attempts[1]))
})

test('单独发送以后都这样和清除偏好只修改当前群，不新建任务或消耗额度', async (ctx) => {
  const f = await fixture(ctx)
  await f.task('这次多用 WorkBuddy 和 MiMo Code，整理以下说明')
  const r = await f.stopped()
  const calls = f.s.snapshot().budget.calls.length
  assert.equal(f.room.preference, undefined)
  await f.task('以后都这样。')
  assert.deepEqual(f.room.preference, r.schedule.preference)
  assert.equal(f.room.preference?.choices.length, 2)
  await f.task('清除长期偏好')
  assert.equal(f.room.preference, undefined)
  assert.equal(f.room.rounds.length, 1)
  assert.equal(f.s.snapshot().budget.calls.length, calls)
})

test('硬性名单耗尽时暂停并保留偏好，不擅自切到其他执行端', async (ctx) => {
  const f = await fixture(ctx)
  const { s, room } = f
  const base = s.run.bind(s)
  const workers = []
  s.run = async (t, c, j, ...rest) => {
    if (t.model === 'demo-small') {
      workers.push(t.name)
      throw Error('测试额度耗尽')
    }
    return base(t, c, j, ...rest)
  }
  await f.task('以后都只用 WorkBuddy，整理这条通知')
  const r = await f.stopped('已暂停')
  assert.deepEqual(workers, ['WorkBuddy'])
  assert.deepEqual(room.preference, { mode: 'only', choices: [{ name: 'WorkBuddy' }] })
  assert.equal(
    r.steps.some((x) => x.node === '$review'),
    false,
  )
  assert.equal(s.activeCount, 0)
})

test('权限拒绝阻止自动改派，未通过的任务不自动启动队列', async (ctx) => {
  const f = await fixture(ctx)
  const { s } = f
  const base = s.run.bind(s)
  s.run = async (t, c, j, ...rest) => {
    if (worker(j, 'a')) {
      s.rooms.blockTakeover(t)
      return false
    }
    return base(t, c, j, ...rest)
  }
  await f.task('审查结果')
  await f.enqueue('下一条消息')
  const r = await f.stopped('已暂停')
  assert.equal(r.steps.filter((x) => x.node === 'a').length, 1)
  assert.match(r.reason, /拒绝/)
  assert.ok(f.pending()?.held)
  assert.equal(f.pending().entries.length, 1)
})

test('执行中停止后重启不自动发送，继续时保留已完成的并行步骤', async (ctx) => {
  const f = await fixture(ctx)
  const { s, id } = f
  const base = s.run.bind(s)
  const gate = Promise.withResolvers()
  let waiting = false
  s.run = async (t, c, j, ...rest) => {
    if (worker(j, 'c')) {
      waiting = true
      return gate.promise
    }
    return base(t, c, j, ...rest)
  }
  await f.task('分三个模块')
  await until(() => waiting || f.latest().state !== '执行中', f.diagnostic)
  assert.equal(waiting, true, f.diagnostic())
  await f.action('stop')
  gate.resolve(false)
  const stopped = await f.stopped('已停止')
  assert.equal(s.activeCount, 0)
  assert.equal(stopped.steps.at(-1).state, '已停止')
  assert.deepEqual(Object.keys(stopped.schedule.results).sort(), ['a', 'b'])
  s.close()
  const fresh = await fixture(ctx, f.dir)
  assert.equal(fresh.id, id)
  assert.equal(fresh.latest().state, '已停止')
  assert.equal(fresh.s.activeCount, 0)
  await fresh.action('resume', { choices: [] })
  const r = await fresh.stopped()
  assert.deepEqual(nodes(r), ['$lead', 'a', 'b', 'c', 'c', '$review'])
  assert.equal(r.steps[3].state, '已停止')
  assert.equal(r.steps[4].state, '完成')
})

test('群聊队列在复审结束后自动派发，无需成员配置，本轮偏好不影响下一轮', async (ctx) => {
  const f = await fixture(ctx)
  const { s } = f
  await f.task('这次只用 MiMo，核对三项')
  await f.enqueue('第二轮整理')
  const second = await f.stopped('完成', 2)
  const first = f.room.rounds[0]
  assert.equal(first.state, '完成')
  assert.ok(second.at >= first.steps.at(-1).finishedAt)
  assert.equal(f.pending(), undefined)
  assert.deepEqual(
    first.steps.filter((x) => x.tier !== 'SOTA').map((x) => s.thread(x.id).name),
    Array(3).fill('MiMo Code'),
  )
  assert.equal(second.schedule.preference, undefined)
  assert.notEqual(second.steps[1].id, second.steps[2].id)
})

test('已有明确通过回执且仅需重做本地检查，原断点恢复不再扣一次复审额度', async (ctx) => {
  const f = await fixture(ctx)
  await f.task('整理小结')
  const r = await f.stopped()
  const count = r.steps.length
  r.state = '已暂停'
  delete r.verification
  await f.action('resume', { choices: [] })
  assert.equal((await f.stopped()).steps.length, count)
  assert.match(r.verification, /SOTA 复审通过/)
})
test('续跑时重新核对文件指纹，交付物缺失后只补做相关步骤', async (ctx) => {
  const f = await fixture(ctx)
  const { s } = f
  const out = join(s.cwd, 'result.txt')
  let reviews = 0,
    writes = 0
  const base = s.run.bind(s)
  s.run = async (t, c, j, ...rest) => {
    if (j.text.startsWith('你是群聊的 SOTA 总控')) {
      s.add(
        t,
        'answer',
        JSON.stringify({
          steps: [
            { id: 'a', tier: 'quick', task: '写入结果', files: ['result.txt'] },
            { id: 'b', tier: 'quick', task: '独立验证' },
          ],
        }),
      )
      return true
    }
    if (worker(j, 'a')) {
      assert.deepEqual(s.rooms.expectedFiles(t), ['result.txt'])
      writeFileSync(out, '已写入' + ++writes)
      s.add(
        t,
        'answer',
        '已创建 result.txt。独立清单（快速档）不在本步范围，未处理。仅使用文件读写工具，未运行命令。',
      )
      return true
    }
    if (j.text.startsWith('你是本轮的 SOTA 复审') && !reviews++) {
      s.add(t, 'answer', JSON.stringify({ decision: 'fail', ids: [], summary: '需要核对输入' }))
      return true
    }
    return base(t, c, j, ...rest)
  }
  await f.task('写入 result.txt 并核对，仅使用文件读写工具，不运行命令。')
  const paused = await f.stopped('已暂停')
  assert.match(paused.reason, /核对输入/)
  assert.equal(readFileSync(out, 'utf8'), '已写入1')
  unlinkSync(out)
  await f.action('resume', { choices: [] })
  const r = await f.stopped()
  assert.equal(readFileSync(out, 'utf8'), '已写入2')
  assert.deepEqual(nodes(r), ['$lead', 'a', 'b', '$review', 'a', '$review'])
})
