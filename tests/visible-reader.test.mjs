import { desktopPath } from '../src/windowsInstalls.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import fs from 'node:fs'
import { join } from 'node:path'
import { readVisibleQuota, inspectDesktop } from '../src/visibleQuotaReader.ts'

const app = {
  name: 'ZCode',
  desktop: desktopPath('ZCode'),
  launcherOnly: true,
  installed: true,
  custom: false,
}
test(
  '后台检查只使用固定助手，空响应和故障不生成余额，取消时不再启动',
  { skip: process.platform !== 'win32' },
  async (t) => {
    t.mock.method(fs.realpathSync, 'native', (p) => p)
    const controller = new AbortController()
    const outputs = [
      'access\r\nGLM Coding Plan 体验卡\r\n5 小时剩余\r\n100%\r\n',
      'busy',
      'notopen',
      'notopen',
      'access',
      'unknown\nother data',
    ]
    const run = t.mock.method(cp, 'execFile', (file, args, opts, done) => {
      assert.equal(file, join(process.cwd(), 'dist', 'quotaWindow.exe'))
      assert.deepEqual(args, [])
      assert.equal(opts.windowsHide, true)
      assert.equal(opts.shell, false)
      assert.equal(opts.timeout, 16000)
      assert.equal(opts.env.RITA_PAGE_NAME, 'ZCode')
      assert.equal(opts.env.PATH, undefined)
      done(null, outputs.shift())
    })
    const check = () => inspectDesktop(process.cwd(), app, 'watch', controller.signal)
    assert.equal((await check()).rows[0].left, 100)
    assert.deepEqual(await check(), { result: 'busy', rows: [] })
    for (const mode of ['read', 'refresh'])
      assert.deepEqual(await inspectDesktop(process.cwd(), app, mode, controller.signal), {
        result: 'notopen', rows: [],
      })
    for (const result of ['partial', 'unknown'])
      assert.deepEqual(await check(), { result, rows: [] })
    controller.abort()
    await assert.rejects(check())
    assert.equal(run.mock.callCount(), 6)
  },
)

test('拒绝自定义入口、其他应用、替换的路径和未安装状态，不发起进程', async (t) => {
  const run = t.mock.method(cp, 'execFile', () => {
    throw Error('unexpected')
  })
  for (const flags of [
    { name: 'OpenCode' },
    { custom: true },
    { installed: false },
    { launcherOnly: false },
    { desktop: 'C:/other/app.exe' },
    { version: 'Demo' },
  ]) {
    await assert.rejects(readVisibleQuota({ ...app, ...flags }))
  }
  assert.equal(run.mock.callCount(), 0)
})

test(
  '用户单击只作有时限的本地读数，过滤失败、异常和过长输出',
  { skip: process.platform !== 'win32' },
  async (t) => {
    t.mock.method(fs.realpathSync, 'native', (path) => path)
    const responses = [
      JSON.stringify(['今日余额', 'GLM-5.4', '80%', '400 / 500']),
      JSON.stringify(['订阅与额度管理', '周额度', '剩余45%']),
      JSON.stringify(['剩余积分 700', 'x'.repeat(97)]),
      null,
    ]
    const run = t.mock.method(cp, 'execFile', (file, args, opts, done) => {
      assert.equal(file, join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'))
      assert.equal(opts.shell, false)
      assert.equal(opts.windowsHide, true)
      assert.equal(opts.timeout, 8000)
      assert.deepEqual(
        Object.keys(opts.env).sort(),
        [
          'SystemRoot',
          'WINDIR',
          'TEMP',
          'TMP',
          'RITA_EXPECTED_PATH',
          'RITA_PHYSICAL_PATH',
          ...(opts.env.RITA_PAGE_NAME === 'DoubaoWork'
            ? ['RITA_CHILD_PATH', 'RITA_CHILD_PHYSICAL_PATH']
            : []),
          'RITA_PAGE_NAME',
        ].sort(),
      )
      assert.equal(args.at(-2), '-EncodedCommand')
      const script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
      assert.match(script, /IsPassword/)
      assert.match(script, /IsOffscreen/)
      assert.doesNotMatch(script, /Clipboard|Screenshot|SendKeys|SetFocus|InvokePattern/i)
      const data = responses.shift()
      done(data === null ? Error('test') : null, data || '')
    })
    const [z] = await readVisibleQuota(app)
    assert.equal(z.left, 400)
    const [d] = await readVisibleQuota({
      ...app,
      name: '豆包工作',
      desktop: join(process.env.LOCALAPPDATA, 'DoubaoWork/Application/DoubaoWork.exe'),
    })
    assert.equal(d.left, 45)
    assert.deepEqual(await readVisibleQuota(app), [])
    assert.deepEqual(await readVisibleQuota(app), [])
    assert.equal(run.mock.callCount(), 4)
  },
)

test(
  '豆包工作支持移动到 D 盘的嵌套窗口程序，不接受额外重定向',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const parent = join(process.env.LOCALAPPDATA, 'DoubaoWork/Application')
    const real = join('D:/AI-Apps/DoubaoWork/Application')
    const child = join(parent, 'app/DoubaoWork.exe')
    const data = { ...app, name: '豆包工作', desktop: join(parent, 'DoubaoWork.exe') }
    let redirect = false
    t.mock.method(fs.realpathSync, 'native', (path) => {
      if (path === data.desktop) return join(real, 'DoubaoWork.exe')
      assert.equal(path, child)
      return join(redirect ? 'D:/other' : real, 'app/DoubaoWork.exe')
    })
    const environments = []
    t.mock.method(cp, 'execFile', (_, args, opts, done) => {
      const script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
      assert.match(script, /Path -eq \$env:RITA_CHILD_PATH/)
      assert.match(script, /Path -eq \$env:RITA_CHILD_PHYSICAL_PATH/)
      environments.push(opts.env)
      done(null, '[]')
    })
    await readVisibleQuota(data)
    redirect = true
    await readVisibleQuota(data)
    assert.equal(environments[0].RITA_CHILD_PATH, child)
    assert.equal(environments[0].RITA_CHILD_PHYSICAL_PATH, join(real, 'app/DoubaoWork.exe'))
    assert.equal(environments[1].RITA_CHILD_PATH, undefined)
    assert.equal(environments[1].RITA_CHILD_PHYSICAL_PATH, undefined)
  },
)
