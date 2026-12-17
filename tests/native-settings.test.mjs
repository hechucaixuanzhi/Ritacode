import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve, sep } from 'node:path'
import test from 'node:test'
import { getCACertificates } from 'node:tls'
import { buildSync } from 'esbuild'
import { waitForWorkspaces, WorkspaceScope } from '../src/workspaceScope.ts'

const windows = { skip: process.platform !== 'win32', timeout: 30000 }
const kimiText = 'default_model = "dummy-kimi"'
const qwenText = JSON.stringify({ model: { name: 'dummy-qwen' } })
const variables = [
  'KIMI_CODE_HOME',
  'QWEN_HOME',
  'QWEN_CODE_SYSTEM_DEFAULTS_PATH',
  'QWEN_CODE_SYSTEM_SETTINGS_PATH',
  'QWEN_CODE_TRUSTED_FOLDERS_PATH',
]

// Node stands in for both CLIs. The synthetic target is passed only to guard
// against accidentally reading or writing another file if a path check regresses.
const probe = `
const fs = process.getBuiltinModule('fs')
const { join } = process.getBuiltinModule('path')
const env = process.env
const kimi = process.argv[2] !== '--acp'
const target = process.argv[kimi ? 2 : 3]
const file = kimi ? env.KIMI_CODE_HOME && join(env.KIMI_CODE_HOME, 'config.toml') : env.QWEN_CODE_SYSTEM_DEFAULTS_PATH
const result = {
  home: env.HOME,
  profile: env.USERPROFILE,
  settings: Object.fromEntries(${JSON.stringify(variables)}.map(key=>[key,env[key]])),
  args: process.argv.slice(2),
}
if (file && fs.realpathSync.native(file) === target) {
  result.content = fs.readFileSync(file,'utf8')
  try { fs.writeFileSync(file,'modified'); result.write = 'allowed' }
  catch(e) { result.write = e.code }
}
console.log(JSON.stringify(result))
`

function fixture(t, contaminated = false, overrides = {}) {
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(resolve('.local/native-settings-'))
  const profile = join(dir, 'synthetic home')
  const roaming = join(profile, 'AppData', 'Roaming')
  const src = join(dir, 'project')
  const scopes = []
  t.after(async () => {
    for (const scope of scopes) scope.close()
    await waitForWorkspaces()
    if (dir.startsWith(resolve('.local') + sep + 'native-settings-'))
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
  })
  function put(parent, sub, file, data) {
    mkdirSync(join(parent, sub), { recursive: true })
    const target = join(parent, sub, file)
    writeFileSync(target, data, { flag: 'wx' })
    return target
  }
  const kimi = put(profile, '.kimi-code', 'config.toml', kimiText)
  const qwen = put(profile, '.qwen', 'settings.json', qwenText)
  for (const sub of ['.kimi-code', '.qwen']) put(profile, sub, 'history.txt', 'private')
  put(src, '', 'acp', probe)
  put(src, '', 'visible.txt', 'ok')
  const env = {
    SystemRoot: process.env.SystemRoot,
    windir: process.env.windir,
    USERPROFILE: profile,
    HOME: profile,
    APPDATA: roaming,
    LOCALAPPDATA: join(profile, 'AppData', 'Local'),
    ...overrides,
  }
  if (contaminated) {
    env.CODEX_HOME = join(profile, '.codex')
    env.KIMI_CODE_HOME = join(profile, '.kimi-code')
    env.QWEN_HOME = join(profile, '.qwen')
    env.QWEN_CODE_SYSTEM_DEFAULTS_PATH = qwen
    env.QWEN_CODE_SYSTEM_SETTINGS_PATH = qwen
    env.QWEN_CODE_TRUSTED_FOLDERS_PATH = join(profile, '.qwen', 'test-trust.json')
  }
  const bundle = join(dir, 'host.cjs')
  // Replace only the bundled host's environment. Other tests and the parent
  // process never see these fake profile paths.
  buildSync({
    entryPoints: ['src/processHost.ts'],
    platform: 'node',
    mainFields: ['module', 'main'],
    bundle: true,
    outfile: bundle,
    define: { 'process.env': JSON.stringify(env) },
  })
  copyFileSync('dist/processHost.exe', join(dir, 'processHost.exe'))
  const { spawnAgent, stopAgent } = createRequire(import.meta.url)(bundle)
  async function open() {
    const scope = new WorkspaceScope(dir, src)
    scopes.push(scope)
    await scope.prepare()
    return scope
  }
  function qwenCmd(file = 'cli-entry.js', base = roaming) {
    const entry = put(base, 'npm/node_modules/@qwen-code/qwen-code', file, probe)
    return { exe: process.execPath, args: [entry, '--acp', qwen] }
  }
  function kimiCmd() {
    const sub = join(profile, '.kimi-code', 'bin')
    mkdirSync(sub)
    const exe = join(sub, 'kimi.exe')
    copyFileSync(process.execPath, exe)
    return { exe, args: ['acp', kimi] }
  }
  async function run(scope, cmd, native, extra = []) {
    const child = spawnAgent({ ...cmd, sandbox: { root: scope.root, native } }, scope.cwd, extra)
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const timer = setTimeout(() => stopAgent(child), 10000)
    try {
      const [code] = await once(child, 'close')
      assert.equal(code, 0, stderr)
      const result = JSON.parse(stdout)
      assert.equal(result.home, result.profile)
      assert.ok(result.home.startsWith(scope.root + sep + 'run-'))
      return result
    } finally {
      clearTimeout(timer)
    }
  }
  return { dir, src, kimi, qwen, put, open, qwenCmd, kimiCmd, run, profile }
}

function acl(file) {
  const result = execFileSync(join(process.env.SystemRoot, 'System32', 'icacls.exe'), [file], {
    windowsHide: true,
    timeout: 5000,
  })
  assert.ok(result.length)
  return result
}

async function closeAndCheck(scope, file, content, before) {
  scope.close()
  await waitForWorkspaces()
  assert.equal(existsSync(scope.root), false)
  assert.equal(readFileSync(file, 'utf8'), content)
  assert.deepEqual(acl(file), before)
}

test('Kimi official acp reuses only its own membership file as a read-only link', windows, async (t) => {
  const f = fixture(t)
  const sub = join('.kimi-code', 'credentials')
  const original = f.put(f.profile, sub, 'kimi-code.json', 'dummy')
  f.put(f.profile, sub, 'other.json', 'other-account')
  const before = acl(original)
  const scope = await f.open()
  const cmd = f.kimiCmd()
  const wrong = await f.run(scope, cmd, 'Kimi Code')
  assert.equal(existsSync(join(wrong.home, sub)), false)
  const exact = await f.run(scope, { exe: cmd.exe, args: ['acp'] }, 'Kimi Code')
  const path = join(exact.home, sub, 'kimi-code.json')
  assert.deepEqual(readdirSync(join(exact.home, sub)), ['kimi-code.json'])
  assert.ok(lstatSync(path).isSymbolicLink())
  assert.equal(realpathSync.native(path), original)
  await closeAndCheck(scope, original, 'dummy', before)
})
test(
  'Kimi exposes one read-only settings link to its restricted process and preserves the source through cleanup',
  windows,
  async (t) => {
    const f = fixture(t)
    const scope = await f.open()
    const before = acl(f.kimi)
    const cmd = f.kimiCmd()
    const custom = await f.run(scope, cmd, undefined)
    assert.deepEqual(custom.settings, {})
    assert.equal(existsSync(join(custom.home, '.kimi-code')), false)
    const r = await f.run(scope, cmd, 'Kimi Code')
    const home = join(r.home, '.kimi-code')
    const link = join(home, 'config.toml')
    assert.deepEqual(r.settings, { KIMI_CODE_HOME: home })
    assert.deepEqual(readdirSync(home), ['config.toml'])
    assert.ok(lstatSync(link).isSymbolicLink())
    assert.equal(realpathSync.native(link), f.kimi)
    assert.equal(r.content, kimiText)
    assert.match(r.write, /^(EACCES|EPERM)$/)
    assert.equal(readFileSync(f.kimi, 'utf8'), kimiText)
    assert.deepEqual(acl(f.kimi), before)
    await closeAndCheck(scope, f.kimi, kimiText, before)
  },
)

test(
  'built-in Qwen entrypoints use the read-only defaults with separate untrusted settings',
  windows,
  async (t) => {
    const f = fixture(t)
    const before = acl(f.qwen)
    for (const file of ['cli-entry.js', 'cli.js']) {
      const scope = await f.open()
      const r = await f.run(scope, f.qwenCmd(file), 'Qwen Code')
      const home = join(r.home, '.qwen')
      const trusted = join(home, 'trustedFolders.json')
      assert.deepEqual(r.settings, {
        QWEN_CODE_SYSTEM_DEFAULTS_PATH: f.qwen,
        QWEN_CODE_TRUSTED_FOLDERS_PATH: trusted,
      })
      assert.deepEqual(readdirSync(home).sort(), ['settings.json', 'trustedFolders.json'])
      assert.deepEqual(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')), {
        security: { folderTrust: { enabled: true } },
      })
      assert.deepEqual(JSON.parse(readFileSync(trusted, 'utf8')), { [scope.cwd]: 'DO_NOT_TRUST' })
      assert.ok(r.args.includes('--safe-mode') && r.args.includes('--chat-recording=false'))
      assert.equal(r.content, qwenText)
      assert.match(r.write, /^(EACCES|EPERM)$/)
      await closeAndCheck(scope, f.qwen, qwenText, before)
    }
  },
)

test('project snapshots omit CLI profiles and environment files at every depth', windows, async (t) => {
  const f = fixture(t)
  for (const sub of ['', 'nested']) {
    f.put(f.src, join(sub, '.qwen'), 'settings.json', 'project')
    f.put(f.src, join(sub, '.kimi-code'), 'config.toml', 'project')
    f.put(f.src, sub, '.env', 'private')
    f.put(f.src, sub, '.ENV.local', 'private')
  }
  f.put(f.src, 'nested', 'ordinary.txt', 'keep')
  const scope = await f.open()
  assert.deepEqual(readdirSync(scope.cwd).sort(), ['acp', 'nested', 'visible.txt'])
  assert.deepEqual(readdirSync(join(scope.cwd, 'nested')), ['ordinary.txt'])
})

test(
  'custom and look-alike CLI paths receive no profile mapping or Qwen-only flags',
  windows,
  async (t) => {
    const f = fixture(t, true)
    const scope = await f.open()
    const builtin = f.qwenCmd()
    const fake = f.qwenCmd('cli-entry.js', join(f.dir, 'other'))
    const kimi = { exe: process.execPath, args: ['acp', f.kimi] }
    for (const [cmd, native] of [
      [builtin, undefined],
      [fake, 'Qwen Code'],
      [kimi, 'Kimi Code'],
      [kimi, undefined],
    ]) {
      const r = await f.run(scope, cmd, native)
      assert.deepEqual(r.settings, {})
      assert.equal(r.content, undefined)
      assert.ok(!r.args.includes('--safe-mode') && !r.args.includes('--chat-recording=false'))
      for (const sub of ['.qwen', '.kimi-code']) assert.equal(existsSync(join(r.home, sub)), false)
    }
  },
)

test(
  'Codex isolates state and logs from the native profile and cannot alter the linked login',
  windows,
  async (t) => {
    const f = fixture(t)
    const login = f.put(f.profile, '.codex', 'auth.json', 'fixture')
    const before = acl(login)
    f.put(f.profile, '.codex', 'other.txt', 'private')
    const bin = join(f.profile, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    const scope = await f.open()
    const exe = join(bin, 'codex.exe')
    const cmd = { exe, print: 'codex', args: [] }
    copyFileSync(process.execPath, exe)
    const untrusted = await f.run(scope, { ...cmd, exe: process.execPath }, 'Codex CLI', [
      '-e',
      `console.log(JSON.stringify({home:process.env.HOME,profile:process.env.USERPROFILE,dir:process.env.CODEX_HOME,ca:process.env.CODEX_CA_CERTIFICATE}))`,
    ])
    assert.equal(untrusted.dir, undefined)
    assert.equal(untrusted.ca, undefined)
    const r = await f.run(scope, cmd, 'Codex CLI', [
      '-e',
      `
    const {HOME:home,USERPROFILE:profile,CODEX_HOME:dir,CODEX_SQLITE_HOME:state,CODEX_LOG_DIR:log}=process.env
    const fs=require('node:fs'),path=require('node:path')
    const files=fs.readdirSync(dir)
    const file=path.join(dir,'auth.json')
    let write='allowed'
    try{fs.writeFileSync(file,'changed')}catch(e){write=e.code}
    fs.writeFileSync(path.join(state,'test.sqlite'),'state')
    const ca=process.env.CODEX_CA_CERTIFICATE
    const readable=fs.readFileSync(ca,'utf8').includes('BEGIN CERTIFICATE')
    let caWrite='allowed'
    try{fs.writeFileSync(ca,'changed')}catch(e){caWrite=e.code}
    console.log(JSON.stringify({home,profile,dir,state,log,files,write,ca,readable,caWrite}))
  `,
    ])
    assert.deepEqual(r.files, ['auth.json'])
    assert.equal(r.dir, join(r.home, '.codex'))
    assert.equal(r.dir, r.state)
    assert.ok(r.log.startsWith(scope.root + sep + 'run-'))
    assert.ok(r.readable)
    assert.match(r.caWrite, /^(EPERM|EACCES)$/)
    assert.equal(r.ca, join(scope.root, r.home.split(sep).at(-2) + '-ca.pem'))
    assert.equal(readFileSync(r.ca, 'utf8'), getCACertificates('system').join('\n') + '\n')
    assert.match(r.write, /^(EPERM|EACCES)$/)
    await closeAndCheck(scope, login, 'fixture', before)
    assert.equal(existsSync(r.ca), false)
  },
)
test('Codex isolation respects an explicit CA bundle without replacing it', windows, async (t) => {
  for (const key of ['CODEX_CA_CERTIFICATE', 'SSL_CERT_FILE']) {
    const configured = resolve('.local', 'operator root.pem')
    const f = fixture(t, false, { [key]: configured })
    const bin = join(f.profile, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    const exe = join(bin, 'codex.exe')
    copyFileSync(process.execPath, exe)
    const scope = await f.open()
    const r = await f.run(scope, { exe, print: 'codex', args: [] }, 'Codex CLI', [
      '-e',
      `const {HOME:home,USERPROFILE:profile,CODEX_CA_CERTIFICATE,SSL_CERT_FILE}=process.env
       console.log(JSON.stringify({home,profile,CODEX_CA_CERTIFICATE,SSL_CERT_FILE}))`,
    ])
    assert.equal(r[key], configured)
    if (key === 'SSL_CERT_FILE') assert.equal(r.CODEX_CA_CERTIFICATE, undefined)
    assert.ok(!readdirSync(scope.root).some((name) => name.endsWith('.pem')))
  }
})
test(
  'linked or redirected native configuration fails before the client can start',
  windows,
  async (t) => {
    const f = fixture(t)
    const scope = await f.open()
    const cmd = f.qwenCmd()
    linkSync(f.qwen, join(f.dir, 'duplicate.json'))
    await assert.rejects(f.run(scope, cmd, 'Qwen Code'), /无法核实原生配置/)
    const external = f.put(f.dir, 'another', 'config.toml', kimiText)
    rmSync(f.kimi)
    symlinkSync(external, f.kimi, 'file')
    const exe = join(f.dir, 'synthetic home', '.kimi-code', 'bin', 'kimi.exe')
    await assert.rejects(f.run(scope, { exe, args: ['acp'] }, 'Kimi Code'), /无法核实原生配置/)
  },
)
