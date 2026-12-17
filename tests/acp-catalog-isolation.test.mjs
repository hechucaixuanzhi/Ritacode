import { desktopPath } from '../src/windowsInstalls.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import cp from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { WorkspaceScope } from '../src/workspaceScope.ts'

const windows = { skip: process.platform !== 'win32' }

function setup(t) {
  fs.mkdirSync('.local', { recursive: true })
  const dir = fs.mkdtempSync(resolve('.local/qoder-profile-'))
  const profile = join(dir, 'native')
  const source = join(profile, '.qoder-cn', '.auth')
  fs.mkdirSync(source, { recursive: true })
  for (const file of ['user', 'machine_id', 'unrelated']) fs.writeFileSync(join(source, file), 'fixture')
  const scope = new WorkspaceScope(dir, profile)
  const bundle = join(dir, 'processHost.cjs')
  buildSync({
    entryPoints: ['src/processHost.ts'],
    platform: 'node',
    mainFields: ['module', 'main'],
    bundle: true,
    outfile: bundle,
    define: { 'process.env': JSON.stringify({ USERPROFILE: profile }) },
  })
  const { spawnAgent } = createRequire(import.meta.url)(bundle)
  t.after(() => scope.close())

  // Use a fictitious installed version. Never launch an executable or read a local account.
  const exe = join(desktopPath('千问办公'), '../99.99.99-99999999/resources/bin/qoderclicn.exe')
  const stat = fs.lstatSync
  const real = fs.realpathSync.native
  t.mock.method(fs, 'lstatSync', (p, ...rest) => stat(p === exe ? bundle : p, ...rest))
  t.mock.method(fs.realpathSync, 'native', (p, ...rest) => (p === exe ? exe : real(p, ...rest)))
  t.mock.method(cp, 'spawn', (_program, _args, options) => options.env)
  const start = (changes = {}, extra = []) => {
    const env = spawnAgent(
      {
        exe,
        args: ['--acp', '--permission-mode', 'default'],
        sandbox: { native: '千问办公', root: scope.root },
        ...changes,
      },
      scope.cwd,
      extra,
    )
    assert.notEqual(env.USERPROFILE, profile)
    return join(env.USERPROFILE, '.qoder-cn', '.auth')
  }
  return { start, source }
}

test('Qoder CN uses only two read-only login references in a disposable home', windows, (t) => {
  const { source, start } = setup(t)
  const auth = start()
  assert.deepEqual(fs.readdirSync(auth).sort(), ['machine_id', 'user'])
  for (const name of ['machine_id', 'user']) {
    const file = join(auth, name)
    assert.ok(fs.lstatSync(file).isSymbolicLink())
    assert.equal(fs.realpathSync.native(file), join(source, name))
  }
})

test(
  'Qoder CN custom commands, extra arguments and alternate paths get no login references',
  windows,
  (t) => {
    const { start } = setup(t)
    for (const auth of [
      start({ custom: true }),
      start({ exe: 'D:/Apps/Other/resources/bin/qoderclicn.exe' }),
      start({ args: ['--acp', '--permission-mode', 'auto'] }),
      start({}, ['--other']),
    ])
      assert.equal(fs.existsSync(auth), false)
  },
)

test('Qoder CN skips missing logins and refuses shared account files', windows, (t) => {
  const { source, start } = setup(t)
  fs.unlinkSync(join(source, 'user'))
  assert.equal(fs.existsSync(start()), false)
  fs.linkSync(join(source, 'unrelated'), join(source, 'user'))
  assert.throws(() => start(), /千问办公.*登录/)
})
