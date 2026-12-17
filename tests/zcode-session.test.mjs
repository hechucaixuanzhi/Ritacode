import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { channel, zcodeApp, zcodeWindow } from '../src/adapters.ts'
import { zcodeEnvelope, zcodePreSendError } from '../src/zcodeSession.ts'
import { DesktopQuotaMonitor } from '../src/desktopQuota.ts'
import { extractAnswer } from '../src/desktopTasks.ts'
import { ModelChecks } from '../src/modelChecks.ts'

const adapter = {
  name: 'ZCode',
  desktop: zcodeApp,
  entry: zcodeApp,
  installed: true,
  version: '',
  custom: false,
  launcherOnly: false,
  cmd: { print: 'zcode', exe: resolve('dist/desktopTask.exe'), args: [] },
}

test('ZCode 会话只用固定窗口，拒绝自定义程序、命令参数或替换应用', async () => {
  assert.equal(zcodeWindow(adapter), true)
  assert.equal(await channel(adapter), 'ZCode 原生套餐')
  for (const replacement of [
    { name: '豆包工作' },
    { installed: false },
    { custom: true },
    { desktop: 'D:/Other/ZCode.exe' },
    { entry: 'D:/Apps/ZCode/Uninstall ZCode.exe' },
    { version: 'Demo' },
    { cmd: { ...adapter.cmd, exe: resolve('new.exe') } },
    { cmd: { ...adapter.cmd, args: ['--collect'] } },
    { cmd: { ...adapter.cmd, print: 'codex' } },
  ]) {
    const candidate = { ...adapter, ...replacement }
    assert.ok(!zcodeWindow(candidate))
    if (candidate.cmd.print === 'zcode') assert.equal(await channel(candidate), '未识别')
  }
})

test('窗口保护引起的发送失败不让模型进入半小时冷却，既有成功回执仍有效', () => {
  const checks = new ModelChecks('', false)
  const at = Date.now() - 300
  const call = {
    name: adapter.name,
    model: 'GLM-5.4',
    entryHash: checks.entryHash(adapter, adapter.entry),
    at,
  }
  const failed = { ...call, state: '未发送', end: at + 200 }
  assert.equal(zcodePreSendError('FOCUS_BIND').code, 'ZCODE_NOT_SENT')
  assert.equal(zcodePreSendError('DRAFT').code, 'ZCODE_NOT_SENT')
  assert.equal(zcodePreSendError('TIMEOUT').code, undefined)
  assert.equal(zcodePreSendError('PROTOCOL').code, undefined)
  for (const state of ['失败', '空回复'])
    assert.equal(checks.snapshot([adapter], [{ ...failed, state }]).ZCode['GLM-5.4'].ok, false)
  assert.deepEqual(checks.snapshot([adapter], [failed]), {})
  const success = { ...call, state: '成功', end: at + 100 }
  assert.deepEqual(checks.snapshot([adapter], [failed, success]).ZCode['GLM-5.4'], {
    ok: true,
    at: at + 100,
  })
})

test('单聊和群聊传输保留多行、空格、引号及长交接内容，并核对每轮唯一回执', () => {
  const text = '按原值输出  "A B" \n第二行\r\n\t' + '0123456789\n'.repeat(1000) + '\u2028项目'
  const first = zcodeEnvelope(text),
    second = zcodeEnvelope(text)
  assert.notEqual(first.marker, second.marker)
  assert.ok(first.prompt.startsWith(first.marker + ' '))
  assert.doesNotMatch(first.prompt, /[\r\n\t\u2028\u2029]/)
  assert.equal(JSON.parse(first.prompt.slice(first.prompt.indexOf('"'))), text)
  assert.equal(extractAnswer(first.marker + ' 71', first.marker, first.prompt), '71')
  assert.throws(() => extractAnswer(first.prompt, first.marker, first.prompt))
  assert.throws(() => extractAnswer(second.marker + ' 71', first.marker, first.prompt))
  for (const problem of [
    '\t',
    '/new',
    '\x00',
    'RITA-0000000000000000 ',
    'A'.repeat(32001),
    'secret=[private]',
  ]) {
    assert.throws(() => zcodeEnvelope(problem))
  }
})

test('同一个 ZCode 窗口只有一个执行权，先等额度检查，释放后立即恢复自动检查', async () => {
  let unlock,
    calls = 0
  const gate = new Promise((r) => {
    unlock = r
  })
  const monitor = new DesktopQuotaMonitor(
    async () => {
      calls++
      await gate
      return { result: 'busy', rows: [] }
    },
    () => {},
  )
  const check = monitor.check(adapter, 'refresh')
  const request = monitor.reserveSession(new AbortController().signal)
  unlock()
  await check
  const done = await request
  await assert.rejects(monitor.reserveSession(new AbortController().signal), /正忙/)
  await monitor.tick([adapter])
  assert.equal(calls, 1)
  done()
  await monitor.tick([adapter])
  assert.equal(calls, 2)
  monitor.close()
})

test('排队等额度检查时取消，不等额度请求结束，也不会再接管原窗口', { timeout: 1200 }, async () => {
  let finish
  const probe = new Promise((resolve) => {
    finish = resolve
  })
  const monitor = new DesktopQuotaMonitor(
    async () => probe,
    () => {},
  )
  const c = new AbortController()
  const check = monitor.check(adapter, 'refresh')
  const pending = monitor.reserveSession(c.signal)
  c.abort()
  await assert.rejects(pending)
  finish({ result: 'busy', rows: [] })
  await check
  const release = await monitor.reserveSession(new AbortController().signal)
  release()
  monitor.close()
})
