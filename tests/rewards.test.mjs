import test from 'node:test'
import assert from 'node:assert/strict'
import { rewardStatus, rewardQueue, rewardApps, rewardDelay } from '../src/rewards.ts'
test('分开显示签到和累计奖励，不把未确认、跳转、活动未开当成领取', () => {
  for (const code of [
    'already',
    'receipt',
    'inactive',
    'none',
    'unknown',
    'busy',
    'menu',
    'offline',
    'claimed\nnone',
    'claimed+1',
    'to-invite',
  ])
    assert.equal(rewardStatus('WorkBuddy', code).claimed, false)
  assert.equal(rewardStatus('WorkBuddy', 'claimed').claimed, true)
  assert.match(rewardStatus('豆包工作', 'already+200').status, /今日已领.*200/)
  assert.match(rewardStatus('豆包工作', 'unconfirmed+500').status, /未确认.*500/)
})

test('一键只启动一批，五家分开重试，跨进程不重复领取', async () => {
  let at = new Date(2026, 11, 17, 10).getTime(),
    saved
  const calls = []
  const probe = async (n) => {
    calls.push(n)
    if (n === 'WorkBuddy') throw Error()
    if (n === 'ZCode' && calls.length <= 5) return 'busy'
    if (n === 'Kimi Code') return 'inactive'
    return 'claimed'
  }
  const create = () =>
    rewardQueue(
      probe,
      (x) => (saved = structuredClone(x)),
      saved,
      () => at,
    )
  let q = create()
  await q.tick()
  assert.equal(calls.length, 0)
  q.change('start')
  const one = q.tick()
  assert.equal(q.tick(), one)
  await one
  assert.deepEqual(calls, [...rewardApps])
  assert.equal(calls.length, 5)
  assert.match(q.view().rows[0].status, /未确认/)
  q = create()
  at += 29999
  await q.tick()
  assert.equal(calls.length, 5)
  at++
  await q.tick()
  assert.deepEqual(calls.slice(5), ['ZCode'])
  q.change('start')
  await q.tick()
  assert.equal(calls.filter((x) => x === 'MiniMax Code').length, 1)
  at += 86400000
  await q.tick()
  assert.equal(q.view().active, false)
  assert.ok(q.view().rows.every((r) => !r.claimed))
})
test('每日自动检查跨天重启，暂停不误领，未到账只核实', async () => {
  let at = new Date(2026, 11, 17, 9).getTime()
  const log = []
  const q = rewardQueue(
    async (n, verify) => {
      if (n === '豆包工作') {
        log.push(verify)
        return verify ? 'already' : 'pending+200'
      }
      return 'already'
    },
    () => {},
    undefined,
    () => at,
  )
  q.change('enable')
  await q.tick()
  assert.match(q.view().rows[2].status, /待核实.*200/)
  at += 120000
  await q.tick()
  assert.deepEqual(log, [false, true])
  assert.match(q.view().rows[2].status, /今日已领.*200/)
  q.change('pause')
  await q.tick()
  at += 86400000
  await q.tick()
  assert.deepEqual(log, [false, true, false])
  q.change('disable')
  at += 86400000
  await q.tick()
  assert.deepEqual(log, [false, true, false])
})
test('锁屏打断后不再操作其余应用', async () => {
  let n = 0
  const q = rewardQueue(
    async () => {
      n++
      q.interrupt()
      return 'busy'
    },
    () => {},
  )
  q.change('start')
  await q.tick()
  assert.equal(n, 1)
  assert.equal(q.view().checking, undefined)
})
test('后台助手无启动进程、窗口还原或激活调用', async () => {
  const { readFileSync } = await import('node:fs')
  const js = readFileSync('src/rewards.ts', 'utf8'),
    cs = readFileSync('src/quotaWindow.cs', 'utf8')
  assert.doesNotMatch(js, /spawn\(|shell\.open|launch\s*=/)
  assert.doesNotMatch(cs, /SetForegroundWindow|SendInput\(|\.SetFocus\(|\.Invoke\(/)
  assert.doesNotMatch(cs, /ShowWindow|SetWindowPos|BringWindowToTop|SetActiveWindow|SwitchToThisWindow/)
  assert.match(cs, /focus!=initialFocus/)
  assert.match(cs, /if\(!Rewards\(\)\|\|!Background\(\)\)return false/)
  assert.match(cs, /if\(!OnPlan\(\)\)return "notopen"/)
  assert.match(cs, /if\(VerifyOnly\(\)\|\|item==null/)
})
test('进程在领取后退出，重启只读回执，不能二次点击', async () => {
  let at = new Date(2026, 11, 17, 9).getTime(),
    crash
  const q = rewardQueue(
    async () => 'claimed',
    (x) => {
      if (x.entries.WorkBuddy?.raw === 'pending' && !crash) crash = structuredClone(x)
    },
    undefined,
    () => at,
  )
  q.change('start')
  await q.tick()
  at += 120000
  let checked = false
  const retry = rewardQueue(
    async (n, verify) => {
      if (n === 'WorkBuddy') checked = verify
      return 'already'
    },
    () => {},
    crash,
    () => at,
  )
  await retry.tick()
  assert.ok(checked)
})

test('后台不可用时先快速复查再降频，已领取的当天停止', () => {
  for (const code of ['sleeping', 'offline'])
    assert.deepEqual([1, 2, 3, 10].map(n => rewardDelay(code, n)), [60000, 120000, 180000, 180000])
  assert.equal(rewardDelay('missing', 1), 300000)
  assert.equal(rewardDelay('inactive', 1), 10800000)
  assert.equal(rewardDelay('already', 1), 0)
  assert.equal(rewardDelay('claimed', 1), 0)
})
