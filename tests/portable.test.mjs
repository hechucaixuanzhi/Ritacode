import assert from 'node:assert/strict'
import test from 'node:test'
import { cliDirs, installCandidates } from '../src/windowsInstalls.ts'
import { interruptedReview } from '../src/reviewLoop.ts'
import { failureLine, runtimeReview } from '../src/runtimeReview.ts'

test(
  'offline browser rejects inert play control and accepts a working toggle',
  { skip: process.platform !== 'win32' },
  async () => {
    const run = (script) =>
      runtimeReview(
        [
          {
            path: 'player.html',
            content:
              '<!doctype html><html><body><button id="p">播放</button><script>' +
              script +
              '</script></body></html>',
          },
        ],
        '生成离线 HTML，支持播放与暂停',
        new AbortController().signal,
      )
    assert.match((await run('')).defects.join(), /未检测到状态/)
    assert.deepEqual(
      (
        await run(
          "const b=document.querySelector('button'); b.onclick=()=>{b.textContent=b.textContent==='播放'?'暂停':'播放'}",
        )
      ).defects,
      [],
    )
  },
)
test('C-only machine and moved app directories, rejecting relative, network and shell paths', () => {
  const env = {
    LOCALAPPDATA: 'C:\\Users\\李\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    PATH: 'C:\\外部 工具;.;..\\bad;\\\\server\\bin;C:\\foo\\..\\evil;C:\\repo\\node_modules\\.bin',
  }
  const info = {
    drives: ['C:\\'],
    paths: [
      'C:\\用户 工具\\ZCode.exe',
      '\\\\server\\ZCode.exe',
      'C:\\bad.exe --start',
      'C:\\tmp\\..\\ZCode.exe',
    ],
  }
  const list = installCandidates('ZCode', env, info, 'C:/Users/李')
  assert.ok(list.includes('C:\\用户 工具\\ZCode.exe'))
  assert.ok(list.includes('C:\\Users\\李\\AppData\\Local\\Programs\\ZCode\\ZCode.exe'))
  assert.ok(list.every((p) => /^C:\\/.test(p) && !p.includes('..') && !p.includes('bad.exe')))
  const dirs = cliDirs(env, 'C:\\Users\\李')
  assert.ok(dirs.includes('C:\\外部 工具'))
  assert.ok(dirs.every((p) => /^C:\\/.test(p) && !p.includes('..') && !p.includes('repo')))
  assert.ok(installCandidates('ZCode', env, { drives: ['F:\\'] }).includes('F:\\Apps\\ZCode\\ZCode.exe'))
})
test('only recent interrupted, isolated unattended reviews are eligible once', () => {
  const now = Date.now()
  const step = { node: '$review', state: '执行中', startedAt: now, planOnly: true }
  const schedule = { plan: [{ id: 'm', files: ['a.html'] }], stamps: { m: ['hash'] }, results: { m: 1 } }
  const round = { state: '执行中', managed: true, task: '生成单文件离线 HTML', steps: [step], schedule }
  const room = { access: 'auto', isolated: true, managed: true, rounds: [round] }
  assert.equal(interruptedReview(room, now), true)
  for (const overrides of [{ access: 'ask' }, { isolated: false }, { archived: true }])
    assert.equal(interruptedReview({ ...room, ...overrides }), false)
  for (const overrides of [
    { state: '已暂停' },
    { steps: [{ ...step, node: 'work' }] },
    { schedule: { ...schedule, recoveredAt: now } },
    { schedule: { ...schedule, stamps: {} } },
  ])
    assert.equal(interruptedReview({ ...room, rounds: [{ ...round, ...overrides }] }), false)
  assert.equal(interruptedReview(room, now + 1800001), false)
})
test('nonzero test summaries fail despite exit code zero', async () => {
  for (const l of ['5 tests failed', '失败：2', '  ✗ bad', 'passed 3, failed: 2'])
    assert.ok(failureLine(l))
  for (const l of ['失败 0', '0 tests failed', 'failed: 0', '测试全部通过']) assert.ok(!failureLine(l))
  if (process.platform !== 'win32') return
  const run = (content) =>
    runtimeReview([{ path: 'report.cjs', content }], '生成单文件 CommonJS', new AbortController().signal)
  assert.match((await run("console.log('5 tests failed')")).defects.join(), /5 tests failed/)
  assert.deepEqual((await run("console.log('0 tests failed')")).defects, [])
})
