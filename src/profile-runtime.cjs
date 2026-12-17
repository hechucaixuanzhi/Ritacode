// Node preload for the two bundled Node CLI entry points only. Their SDKs
// create sidecar locks even for read-only settings lookups. Leave actual
// settings and login files under Windows write denial. Text-only MiniMax
// sessions use a separate immutable tool configuration with native OAuth.
// No file contents, request bodies or model responses are inspected here.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { syncBuiltinESMExports } = require('node:module')

const { isMainThread, setEnvironmentData, getEnvironmentData } = require('node:worker_threads')

// Node workers inherit --require. The parent has already removed the private
// launch flags, and the tool runner may start with an empty environment.
// Pass only the validated directory mapping within this process.
const inherited = isMainThread ? undefined : getEnvironmentData(__filename)
const client = inherited?.client ?? process.env.RITACODE_PROFILE_CLIENT
const mini = client === 'minimax' || client === 'minimax-text'
const base = inherited?.base ?? (mini ? process.env.MINIMAX_DATA_DIR : process.env.PI_CODING_AGENT_DIR)
const temp = inherited?.temp ?? process.env.RITACODE_PROFILE_RUNTIME
const osTemp = inherited?.osTemp ?? process.env.TEMP
delete process.env.RITACODE_PROFILE_CLIENT
delete process.env.RITACODE_PROFILE_RUNTIME
const { join, relative, isAbsolute, dirname } = path
const { mkdirSync, existsSync } = fs

if (
  (!mini && client !== 'pi') ||
  !base ||
  !isAbsolute(base) ||
  !temp ||
  !isAbsolute(temp) ||
  !osTemp ||
  !isAbsolute(osTemp) ||
  dirname(temp) !== dirname(osTemp) ||
  path.basename(temp) !== 'local-state'
) {
  throw Error('Ritacode 未能初始化隔离运行目录')
}
if (isMainThread) setEnvironmentData(__filename, { client, base, temp, osTemp })
const miniConfig =
  client === 'minimax-text'
    ? join(dirname(dirname(temp)), path.basename(dirname(temp)) + '-mm.yaml')
    : undefined
if (miniConfig && !existsSync(miniConfig)) throw Error('无法载入 MiniMax 无工具配置')
// Only these profile-side locks are needed for discovery and model selection.
// Leave unrelated locks (including plugins and project files) untouched.
const sidecar = mini
  ? /^(?:auth\/(?:[a-z0-9_-]+\/)*auth\.lock(?:\.lock)?|mcp-runtime-names\.json\.lock)(?:\.reclaim)?(?:\/|$)/i
  : /^(?:auth|settings|models-store)\.json\.lock(?:\.reclaim)?(?:\/|$)/i
function local(file, locks) {
  if (typeof file !== 'string' || !isAbsolute(file)) return file
  const key = relative(base, file)
  if (!key || key.startsWith('..') || isAbsolute(key) || key.includes(':')) return file
  if (miniConfig && key.toLowerCase() === 'config.yaml') return miniConfig
  const runtime = mini && key.split(path.sep)[0] === 'v2'
  if (!runtime && !(locks && sidecar.test(key.replaceAll('\\', '/')))) return file
  const dest = join(temp, key)
  if (!existsSync(dirname(dest))) mkdirSync(dirname(dest), { recursive: true })
  return dest
}

// MiniMax hands the resolved v2 state path to its native SQLite driver.
// Keep logical lock names intact when the CLI validates the profile layout.
if (mini) path.join = (...parts) => local(join(...parts), false)
for (const api of [fs, fs.promises]) {
  for (const op of [
    'mkdir',
    'open',
    'stat',
    'lstat',
    'unlink',
    'rm',
    'rmdir',
    'readFile',
    'writeFile',
    'access',
    'exists',
    'utimes',
    'realpath',
    'readdir',
    'rename',
  ]) {
    for (const method of [op, op + 'Sync']) {
      const original = api[method]
      if (typeof original !== 'function') continue
      api[method] = Object.assign(function (file, ...args) {
        if (op === 'rename') args[0] = local(args[0], true)
        return Reflect.apply(original, this, [local(file, true), ...args])
      }, original)
    }
  }
}
syncBuiltinESMExports()
