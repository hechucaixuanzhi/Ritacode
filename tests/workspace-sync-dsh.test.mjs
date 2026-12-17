import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { WorkspaceScope } from '../src/workspaceScope.ts'

function workspace(t, name = 'DSH') {
  mkdirSync('.local', { recursive: true })
  const root = mkdtempSync(resolve('.local/scope-sync-'))
  const project = join(root, 'project')
  mkdirSync(project)
  const scope = new WorkspaceScope(root, project, name)
  t.after(() => scope.close())
  return scope
}
const live = () => true

test(
  'a Windows-held DSH startup log never blocks the first task, refresh or publish',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const scope = workspace(t)
    const file = join(scope.source, 'progress.txt')
    const log = join(scope.cwd, 'debug.log')
    writeFileSync(file, 'one')
    writeFileSync(log, 'native startup')
    // Allow reads but not deletes, as with a Windows process keeping its log open.
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'
         $file = [IO.File]::Open('debug.log', 'Open', 'ReadWrite', 'ReadWrite')
         try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() }
         finally { $file.Dispose() }`,
      ],
      { cwd: scope.cwd, windowsHide: true },
    )
    const stopped = once(child, 'close')
    try {
      const [ready] = await Promise.race([once(child.stdout, 'data'), stopped])
      assert.equal(String(ready).trim(), 'ready')
      await scope.prepare()
      assert.equal(await scope.publish(true, live), 0)
      writeFileSync(file, 'two')
      await scope.prepare()
      assert.equal(readFileSync(join(scope.cwd, 'progress.txt'), 'utf8'), 'two')
      writeFileSync(join(scope.cwd, 'progress.txt'), 'three')
      assert.equal(await scope.publish(false, live), 1)
      assert.equal(readFileSync(file, 'utf8'), 'three')
      assert.equal(readFileSync(log, 'utf8'), 'native startup')
      assert.equal(existsSync(join(scope.source, 'debug.log')), false)
    } finally {
      child.stdin.end('\n')
      await stopped
    }
  },
)

test('DSH startup logs cannot be recovered or counted as a requested delivery', async (t) => {
  const scope = workspace(t)
  await scope.prepare()
  writeFileSync(join(scope.cwd, 'debug.log'), 'native startup')
  assert.equal(await scope.retain(['debug.log'], live), undefined)
  await assert.rejects(scope.publish(false, live, ['debug.log']), /工作目录隔离.*debug\.log/)
  assert.equal(existsSync(join(scope.source, 'debug.log')), false)
})

test('a source collision cannot silently replace either the project file or the DSH log', async (t) => {
  const scope = workspace(t)
  const log = join(scope.cwd, 'debug.log')
  const file = join(scope.source, 'debug.log')
  writeFileSync(log, 'native startup')
  writeFileSync(file, 'user data')
  await assert.rejects(scope.prepare(), /工作目录隔离.*debug\.log/)
  assert.equal(readFileSync(log, 'utf8'), 'native startup')
  assert.equal(readFileSync(file, 'utf8'), 'user data')
})

test('link checks apply even to a DSH runtime log', async (t) => {
  const scope = workspace(t)
  const file = join(scope.source, 'sensitive.txt')
  writeFileSync(file, 'private')
  linkSync(file, join(scope.cwd, 'debug.log'))
  await assert.rejects(scope.prepare(), /链接/)
  assert.equal(readFileSync(file, 'utf8'), 'private')
})

test('a directory masquerading as a runtime log is rejected and not retained', async (t) => {
  const scope = workspace(t)
  await scope.prepare()
  mkdirSync(join(scope.cwd, 'DEBUG.LOG'))
  writeFileSync(join(scope.cwd, 'DEBUG.LOG', 'report.md'), 'untrusted')
  await assert.rejects(scope.publish(false, live), /工作目录隔离.*目录/)
  assert.equal(await scope.retain(['DEBUG.LOG/report.md'], live), undefined)
  assert.equal(existsSync(join(scope.source, 'DEBUG.LOG')), false)
})

test('ordinary logs in other agents and nested DSH paths still sync normally', async (t) => {
  for (const agent of ['DSH', 'WorkBuddy']) {
    const scope = workspace(t, agent)
    const file = agent === 'DSH' ? join('docs', 'debug.log') : 'debug.log'
    mkdirSync(join(scope.source, 'docs'))
    writeFileSync(join(scope.source, file), 'one')
    await scope.prepare()
    writeFileSync(join(scope.cwd, file), 'two')
    assert.equal(await scope.publish(false, live), 1)
    assert.equal(readFileSync(join(scope.source, file), 'utf8'), 'two')
  }
})
