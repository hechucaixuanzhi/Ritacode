import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { buildSync } from 'esbuild'
import { WorkspaceScope } from '../src/workspaceScope.ts'

const windows = { skip: process.platform !== 'win32', timeout: 20000 }
function fixture(ctx) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/进程隔离-'))
  const src = join(dir, 'original')
  mkdirSync(src)
  writeFileSync(join(src, 'existing.txt'), 'original')
  const bundle = join(dir, 'host.cjs')
  buildSync({
    entryPoints: ['src/processHost.ts'],
    platform: 'node',
    mainFields: ['module', 'main'],
    bundle: true,
    outfile: bundle,
  })
  copyFileSync('dist/processHost.exe', join(dir, 'processHost.exe'))
  const { spawnAgent, stopAgent } = createRequire(import.meta.url)(bundle)
  const children = []
  ctx.after(() => {
    for (const child of children) stopAgent(child)
    if (dir.startsWith(resolve('.local') + sep))
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
  })
  function run(s, script, args = [], readOnly = false) {
    const child = spawnAgent(
      { exe: process.execPath, args: ['-e', script, ...args], sandbox: { root: s.root, readOnly } },
      s.cwd,
    )
    children.push(child)
    return child
  }
  return { dir, src, run, stopAgent, scope: () => new WorkspaceScope(dir, src) }
}

async function output(child) {
  let out = '',
    err = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  child.stderr.on('data', (chunk) => (err += chunk))
  const [code] = await once(child, 'close')
  assert.equal(code, 0, err + ' ' + out)
  return JSON.parse(out)
}

const probe = `
  const fs = require('node:fs'), path = require('node:path')
  const { spawnSync } = require('node:child_process')
  const attempt = (f) => {
    try { fs.writeFileSync(f, 'written'); return 'ok' } catch (e) { return e.code }
  }
  const tmp = path.join(require('node:os').tmpdir(), 'temp.txt')
  const child = spawnSync(process.execPath,['-e',
    'const fs = require("fs"); const attempt = ' + attempt.toString() +
    '; console.log(JSON.stringify(process.argv.slice(1).map(attempt)))',
    'nested.txt', ...process.argv.slice(1)
  ],{encoding:'utf8',timeout:5000,windowsHide:true})
  if(child.status !== 0) throw child.error || Error(child.stderr)
  const result = {
    tmp, temp:attempt(tmp), files:['existing.txt','new.txt',...process.argv.slice(1)].map(attempt),
    child: JSON.parse(child.stdout)
  }
  console.log(JSON.stringify(result))
`

test(
  'restricted CLI, piped children and private temp cannot write to siblings, parent, source or junctions',
  windows,
  async (ctx) => {
    const { scope, src, run } = fixture(ctx)
    const a = scope(),
      b = scope()
    await Promise.all([a.prepare(), b.prepare()])
    const first = await output(run(a, probe))
    assert.deepEqual(first.files, ['ok', 'ok'])
    assert.deepEqual(first.child, ['ok'])
    assert.ok(first.tmp.startsWith(a.root + sep) && !first.tmp.startsWith(a.cwd + sep))
    assert.equal(first.temp, 'ok')
    const redirect = join(b.root, 'redirect')
    symlinkSync(src, redirect, 'junction')
    const protectedFiles = [
      join(src, 'existing.txt'),
      join(src, 'outer.txt'),
      join(b.root, 'outside.txt'),
      join(redirect, 'outer.txt'),
      join(a.cwd, 'existing.txt'),
      join(a.cwd, 'foreign.txt'),
      first.tmp,
      join(first.tmp, '..', 'foreign.tmp'),
    ]
    writeFileSync(first.tmp, 'untouched')
    writeFileSync(join(a.cwd, 'existing.txt'), 'untouched')
    const next = await output(run(b, probe, protectedFiles))
    assert.deepEqual(next.files.slice(0, 2), ['ok', 'ok'])
    assert.deepEqual(next.child.slice(0, 1), ['ok'])
    assert.equal(next.temp, 'ok')
    for (const code of [...next.files.slice(2), ...next.child.slice(1)])
      assert.match(code, /^(EACCES|EPERM)$/)
    assert.equal(readFileSync(first.tmp, 'utf8'), 'untouched')
    assert.equal(readFileSync(join(a.cwd, 'existing.txt'), 'utf8'), 'untouched')
    assert.equal(readFileSync(join(src, 'existing.txt'), 'utf8'), 'original')
    for (const file of [protectedFiles[1], protectedFiles[2], protectedFiles[5], protectedFiles[7]])
      assert.equal(existsSync(file), false)
  },
)

test(
  'read-only scope blocks existing and new files even for child commands but allows its own temp files',
  windows,
  async (ctx) => {
    const { scope, run } = fixture(ctx)
    const a = scope()
    await a.prepare()
    const res = await output(run(a, probe, [], true))
    assert.equal(res.temp, 'ok')
    for (const code of [...res.files, ...res.child]) assert.match(code, /^(EACCES|EPERM)$/)
    assert.equal(readFileSync(join(a.cwd, 'existing.txt'), 'utf8'), 'original')
  },
)

test(
  'invalid scope, shared files and directory redirects fail before any grant or command',
  windows,
  async (ctx) => {
    const { scope, src, run } = fixture(ctx)
    const a = scope()
    await a.prepare()
    const script = 'process.exit(77)'
    assert.throws(() => run({ root: a.root, cwd: src }, script), /隔离/)
    const trap = join(a.cwd, 'redirect')
    symlinkSync(src, trap, 'junction')
    assert.throws(() => run(a, script), /隔离/)
    unlinkSync(trap)
    linkSync(join(src, 'existing.txt'), trap)
    assert.throws(() => run(a, script), /隔离/)
  },
)

test(
  'stopping a restricted connection reaps its detached preview without closing the other connection',
  windows,
  async (ctx) => {
    const { scope, run, stopAgent } = fixture(ctx)
    async function start() {
      const s = scope()
      await s.prepare()
      const child = run(
        s,
        `
      const cp = require('node:child_process')
      const preview = cp.spawn(process.execPath, ['-e',
        'const fs=require("node:fs");fs.writeFileSync("preview.pid",String(process.pid));setTimeout(()=>process.exit(),15000)'
      ],{detached:true,stdio:'ignore',windowsHide:true})
      preview.unref()
      setTimeout(()=>process.exit(),15000)
    `,
      )
      child.stderr.resume()
      const ready = join(s.cwd, 'preview.pid')
      for (let i = 0; i < 160 && (!existsSync(ready) || !readFileSync(ready, 'utf8')); i++)
        await sleep(25)
      const pid = Number(readFileSync(ready, 'utf8'))
      assert.ok(Number.isInteger(pid) && pid > 0)
      return { child, pid }
    }
    function alive(pid) {
      try {
        process.kill(pid, 0)
        return true
      } catch (e) {
        if (e.code !== 'ESRCH') throw e
        return false
      }
    }
    const [a, b] = await Promise.all([start(), start()])
    assert.ok(alive(a.pid) && alive(b.pid))
    stopAgent(a.child)
    for (let i = 0; i < 120 && alive(a.pid); i++) await sleep(25)
    assert.equal(alive(a.pid), false)
    assert.equal(alive(b.pid), true)
    stopAgent(b.child)
    for (let i = 0; i < 120 && alive(b.pid); i++) await sleep(25)
    assert.equal(alive(b.pid), false)
  },
)
