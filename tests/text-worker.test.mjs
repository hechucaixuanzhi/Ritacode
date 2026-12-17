import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { buildSync } from 'esbuild'

const windows = { skip: process.platform !== 'win32', timeout: 30000 }
const probe = `
const fs = require('node:fs')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const scratch = path.join(process.env.TEMP, 'scratch')
const attempt = (file) => {
  try { fs.writeFileSync(file, 'probe'); return true } catch(e) { return false }
}
const canWriteTemp = attempt(scratch)
const child = spawnSync(process.execPath, ['-e', 'require("node:fs").writeFileSync(process.argv[1],"spawned")', scratch], {timeout:3000,windowsHide:true})
const shell = spawnSync(process.env.ComSpec, ['/d','/c','echo skip'],{encoding:'utf8',timeout:3000,windowsHide:true})
const result = {
  work:attempt('out.txt'),canWriteTemp,
  spawn:fs.readFileSync(scratch,'utf8'),
  shell:shell.stdout?.trim()==='skip',
  rawChildCode:child.status, rawShellCode:shell.status,
  ptcOff:process.argv.includes('--no-ptc')
}
if (result.ptcOff) {
  const config = path.join(process.env.MINIMAX_DATA_DIR,'config.yaml')
  result.tools = JSON.parse(fs.readFileSync(config, 'utf8')).agents.default.tools
  result.configWritable = attempt(config)
  result.isolated = path.relative(process.cwd(),config).startsWith('..')
}
console.log(JSON.stringify(result))
`

test(
  'text-only managed workers cannot write or launch an auto-approved command',
  windows,
  async (ctx) => {
    const parent = resolve(tmpdir())
    const dir = mkdtempSync(join(parent, 'ritacode-text-'))
    ctx.after(() => {
      if (dir.startsWith(parent + sep))
        rmSync(dir, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 })
    })
    const module = join(dir, 'host.cjs')
    buildSync({
      entryPoints: ['src/processHost.ts'],
      platform: 'node',
      mainFields: ['module', 'main'],
      bundle: true,
      outfile: module,
    })
    execFileSync(
      join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      [
        '/nologo',
        '/target:exe',
        '/optimize+',
        '/out:' + join(dir, 'processHost.exe'),
        resolve('src/processHost.cs'),
      ],
      { windowsHide: true },
    )
    copyFileSync('src/profile-runtime.cjs', join(dir, 'profile-runtime.cjs'))
    const { spawnAgent } = createRequire(import.meta.url)(module)
    const scripts = join(dir, '@minimax-ai', 'code')
    mkdirSync(scripts, { recursive: true })
    const cli = join(scripts, 'cli.js')
    writeFileSync(cli, probe)
    const isolated = join(dir, 'isolated')
    mkdirSync(isolated)
    const original = process.env.USERPROFILE
    const profile = join(dir, 'native')
    mkdirSync(join(profile, '.minimax'), { recursive: true })
    const config = join(profile, '.minimax', 'config.yaml')
    writeFileSync(config, 'untouched')
    process.env.USERPROFILE = profile
    ctx.after(() => {
      if (original) process.env.USERPROFILE = original
      else delete process.env.USERPROFILE
    })
    async function run(native, filesOnly) {
      const root = mkdtempSync(join(isolated, 'agent-')),
        cwd = join(root, 'work')
      mkdirSync(cwd)
      const child = spawnAgent(
        { exe: process.execPath, args: [cli, 'acp'], sandbox: { native, root, filesOnly } },
        cwd,
      )
      let out = '',
        err = ''
      child.stdout.on('data', (x) => (out += x))
      child.stderr.on('data', (x) => (err += x))
      const [code] = await once(child, 'close')
      assert.equal(code, 0, err)
      const r = JSON.parse(out)
      assert.equal(r.work, !filesOnly)
      assert.equal(existsSync(join(cwd, 'out.txt')), !filesOnly)
      assert.equal(r.canWriteTemp, true)
      assert.equal(r.spawn, filesOnly ? 'probe' : 'spawned')
      assert.equal(r.shell, !filesOnly)
      assert.equal(r.rawChildCode === 0, !filesOnly)
      assert.equal(r.rawShellCode === 0, !filesOnly)
      assert.equal(r.ptcOff, filesOnly && native === 'MiniMax Code')
      assert.equal(readFileSync(config, 'utf8'), 'untouched')
      if (r.ptcOff) {
        assert.deepEqual(r.tools, [])
        assert.equal(r.configWritable, false)
        assert.equal(r.isolated, true)
      }
    }
    for (const native of ['MiniMax Code', 'WorkBuddy']) {
      await run(native, true)
      await run(native, false)
    }
  },
)
