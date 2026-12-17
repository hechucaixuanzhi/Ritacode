import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { basename, dirname, join, isAbsolute } from 'node:path'
import { getCACertificates } from 'node:tls'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { codexEntries, nativeEnv, type Command } from './adapters.ts'
import { configureMiMo } from './mimoProfile.ts'

// MiniMax's shipped data-minimal.yaml defines the supported agent allowlists.
// Keep this configuration outside both writable trees; its only consumer is
// the read-only, text-returning branch of managed group execution.
const miniMaxTextConfig = {
  agents: {
    default: {
      persona: { enabled: false },
      tools: [],
      builtinTools: [],
      skills: [],
      features: { mavis: false, delegation: false, webSearch: false },
    },
  },
  dataContribution: { enabled: false },
  memory: {
    enabled: false,
    proactive: false,
    v2_enabled: false,
    v2: { writeEnabled: false, recallEnabled: false },
  },
  askUser: { enabled: false },
  skills: { external: { enabled: false } },
  skillEvolve: { enabled: false },
  beta: {
    autoMemory: false,
    ptc: false,
    ptcScripts: false,
    ptcStore: false,
    advisor: false,
    mcodeTools: false,
    browserUseTooling: false,
    pluginMarketplaces: false,
  },
}

function officialQoder(cmd: Command) {
  if (
    cmd.custom ||
    cmd.node ||
    cmd.print ||
    cmd.rpc ||
    cmd.args.length !== 3 ||
    cmd.args[0] !== '--acp' ||
    cmd.args[1] !== '--permission-mode' ||
    cmd.args[2] !== 'default' ||
    !/^D:[\\/]Apps[\\/]QwenWorkCN[\\/]\d+(?:\.\d+)+-\d+[\\/]resources[\\/]bin[\\/]qoderclicn\.exe$/i.test(
      cmd.exe,
    )
  )
    return false
  const st = lstatSync(cmd.exe, { throwIfNoEntry: false })
  return (
    st?.isFile() &&
    st.nlink === 1 &&
    realpathSync.native(cmd.exe).toLowerCase() === join(cmd.exe).toLowerCase()
  )
}

function linkQoderLogin(profile: string, home: string) {
  // The official CLI checks both the account and its device binding. Link files
  // individually under the restricted token, never the writable profile directory.
  const source = join(profile, '.qoder-cn', '.auth')
  const target = join(home, '.qoder-cn', '.auth')
  const names = ['user', 'machine_id']
  for (const name of names) {
    const path = join(source, name)
    const st = lstatSync(path, { throwIfNoEntry: false })
    if (!st) return
    if (!st.isFile() || st.nlink !== 1 || realpathSync.native(path).toLowerCase() !== path.toLowerCase())
      throw Error('无法核实千问办公登录路径，已保留隔离')
  }
  mkdirSync(target, { recursive: true })
  try {
    for (const name of names) symlinkSync(join(source, name), join(target, name), 'file')
  } catch {
    throw Error('无法只读引用千问办公登录，请检查 Windows 符号链接权限')
  }
}

// Only a disposable WorkspaceScope may receive a Windows integrity label.
// Re-check links here as a CLI may have left files behind after an earlier run.
function privateRuntime(
  root: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  native?: Command['sandbox'],
  kimiAuth = false,
) {
  function verify(path: string, recursive: boolean) {
    const st = lstatSync(path)
    if (
      st.isSymbolicLink() ||
      realpathSync.native(path) !== path ||
      (!st.isDirectory() && (!st.isFile() || st.nlink !== 1))
    )
      throw Error('工作目录隔离 · 拒绝目录重定向或共享文件')
    if (recursive && st.isDirectory())
      for (const name of readdirSync(path)) verify(join(path, name), true)
  }
  if (
    process.platform !== 'win32' ||
    basename(dirname(root)) !== 'isolated' ||
    !/^agent-[a-z0-9]{6}$/i.test(basename(root)) ||
    cwd !== join(root, 'work')
  )
    throw Error('工作目录隔离 · 无效的隔离副本')
  verify(root, false)
  verify(cwd, true)
  const run = mkdtempSync(join(root, 'run-'))
  const home = join(run, 'profile'),
    tmp = join(run, 'tmp')
  mkdirSync(home)
  mkdirSync(tmp)
  // No credentials are copied, and no native app profile is made writable.
  const profile = env.USERPROFILE
  const codexHome = env.CODEX_HOME
  const codexCA = Object.entries(env).find(([k]) => /^CODEX_CA_CERTIFICATE$/i.test(k))?.[1]
  for (const k of Object.keys(env))
    if (
      (/^CODEX_/i.test(k) && k !== 'CODEX_POWERSHELL_PATH') ||
      /^(?:KIMI_CODE_HOME|QWEN_HOME|QWEN_CODE_(?:SYSTEM_DEFAULTS|SYSTEM_SETTINGS|TRUSTED_FOLDERS)_PATH)$/i.test(
        k,
      )
    )
      delete env[k]
  const piProfile = env.PI_CODING_AGENT_DIR
  Object.assign(env, {
    TEMP: tmp,
    TMP: tmp,
    TMPDIR: tmp,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, 'Local'),
    APPDATA: join(home, 'Roaming'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    XDG_CONFIG_HOME: join(home, 'config'),
    GIT_CEILING_DIRECTORIES: root,
    DSH_HOME: join(home, 'dsh'),
    PI_CODING_AGENT_DIR: join(home, 'pi'),
    PI_CODING_AGENT_SESSION_DIR: join(home, 'sessions'),
  })
  // Only a single configuration file is visible at the CLI's normal relative
  // location. The host's restricted token denies writes to the original.
  // Runtime files, history and caches remain inside the disposable profile.
  if (profile && (native?.native === 'Kimi Code' || native?.native === 'Qwen Code')) {
    const kimi = native.native === 'Kimi Code'
    const sub = kimi ? '.kimi-code' : '.qwen'
    const file = kimi ? 'config.toml' : 'settings.json'
    const target = join(profile, sub, file)
    const st = lstatSync(target, { throwIfNoEntry: false })
    if (st) {
      if (
        !st.isFile() ||
        st.nlink !== 1 ||
        realpathSync.native(target).toLowerCase() !== target.toLowerCase()
      )
        throw Error('无法核实原生配置文件，请检查配置路径')
      mkdirSync(join(home, sub))
      if (kimi) {
        try {
          symlinkSync(target, join(home, sub, file), 'file')
          if (kimiAuth) {
            const dir = join(sub, 'credentials')
            const login = join(profile, dir, 'kimi-code.json')
            const token = lstatSync(login, { throwIfNoEntry: false })
            if (
              token?.isFile() &&
              token.nlink === 1 &&
              token.size < 131072 &&
              realpathSync.native(login).toLowerCase() === login.toLowerCase()
            ) {
              mkdirSync(join(home, dir))
              symlinkSync(login, join(home, dir, 'kimi-code.json'), 'file')
            }
          }
        } catch {
          throw Error('系统不允许连接原生配置文件，已保留隔离。请检查 Windows 符号链接权限')
        }
      } else {
        env.QWEN_CODE_SYSTEM_DEFAULTS_PATH = target
        writeFileSync(
          join(home, sub, file),
          JSON.stringify({ security: { folderTrust: { enabled: true } } }),
          { flag: 'wx' },
        )
        env.QWEN_CODE_TRUSTED_FOLDERS_PATH = join(home, sub, 'trustedFolders.json')
        writeFileSync(env.QWEN_CODE_TRUSTED_FOLDERS_PATH, JSON.stringify({ [cwd]: 'DO_NOT_TRUST' }), {
          flag: 'wx',
        })
      }
    }
    if (kimi) env.KIMI_CODE_HOME = join(home, sub)
  }
  if (profile && native?.native === '千问办公') linkQoderLogin(profile, home)
  // The ephemeral Codex client still needs a writable state DB. Never point
  // that DB at the desktop profile or index the user's other conversations.
  if (profile && native?.native === 'Codex CLI') {
    const source = codexHome || join(profile, '.codex')
    const dest = join(home, '.codex')
    const login = join(source, 'auth.json')
    if (!isAbsolute(source)) throw Error('请核对原生 Codex 配置目录')
    const st = lstatSync(login, { throwIfNoEntry: false })
    if (
      st &&
      (!st.isFile() ||
        st.nlink !== 1 ||
        realpathSync.native(login).toLowerCase() !== login.toLowerCase())
    )
      throw Error('无法核实原生 Codex 登录路径，已保留隔离')
    mkdirSync(dest)
    if (st) {
      try {
        symlinkSync(login, join(dest, 'auth.json'), 'file')
      } catch {
        throw Error('无法只读引用原生 Codex 登录，请检查 Windows 符号链接权限')
      }
    }
    env.CODEX_HOME = dest
    env.CODEX_SQLITE_HOME = dest
    env.CODEX_LOG_DIR = tmp
    // The low-integrity client cannot always read the Windows root store during
    // workspace discovery. Export only public roots, outside both writable trees.
    if (codexCA) env.CODEX_CA_CERTIFICATE = codexCA
    else if (!Object.entries(env).some(([k, v]) => /^SSL_CERT_FILE$/i.test(k) && v)) {
      const roots = getCACertificates('system')
      if (roots.length) {
        const ca = join(root, basename(run) + '-ca.pem')
        writeFileSync(ca, roots.join('\n') + '\n', { flag: 'wx' })
        env.CODEX_CA_CERTIFICATE = ca
      }
    }
  }
  // Let the official client locate its existing profile read-only. Keep its
  // session database and logs separate from both the profile and the project.
  if (profile && native?.native && ['WorkBuddy', 'Claude Code'].includes(native.native)) {
    env.USERPROFILE = profile
    if (native.native === 'WorkBuddy') {
      env.CODEBUDDY_CONFIG_DIR = join(home, '.codebuddy')
      env.CODEBUDDY_DISABLE_FILE_LOGS = '1'
      env.CODEBUDDY_DISABLE_LOCAL_STORAGE = '1'
      env.CODEBUDDY_DISABLE_PRODUCT_CACHE = '1'
      env.CODEBUDDY_CODE_DEBUG_LOGS_DIR = tmp
    }
  }
  if (profile && native?.native === 'StepCode') {
    // Step resolves its account via HOME and keeps its own runtime cache one
    // level above the agent dir. Both the cache and session files stay private.
    env.HOME = profile
    env.STEP_CODING_AGENT_DIR = join(home, '.stepcode', 'agent')
    env.STEP_CODING_AGENT_SESSION_DIR = join(home, 'sessions')
    env.STEP_CODING_AGENT_PLAN_DIR = join(home, 'plans')
  }
  if (profile && native?.native === 'MiniMax Code') {
    env.USERPROFILE = env.HOME = profile
    env.MINIMAX_DATA_DIR = join(profile, '.minimax')
    env.RITACODE_PROFILE_CLIENT = 'minimax'
    if (native.filesOnly) {
      writeFileSync(join(root, basename(run) + '-mm.yaml'), JSON.stringify(miniMaxTextConfig), {
        flag: 'wx',
      })
      env.RITACODE_PROFILE_CLIENT = 'minimax-text'
    }
  }
  if (piProfile && native?.native === 'Pi Agent Desktop') {
    env.PI_CODING_AGENT_DIR = piProfile
    env.RITACODE_PROFILE_CLIENT = 'pi'
  }
  if (env.RITACODE_PROFILE_CLIENT) {
    env.RITACODE_PROFILE_RUNTIME = join(run, 'local-state')
    mkdirSync(env.RITACODE_PROFILE_RUNTIME)
  }
  return basename(run).slice(4)
}

// Windows processHost.exe owns an unnamed, kill-on-close job. The CLI inherits
// the three Node pipes, and only the host owns the job handle. Never fall back
// to launching a potentially untracked agent if the host fails to start.
export function spawnAgent(cmd: Command, cwd: string, extra: string[] = []) {
  const win = process.platform === 'win32'
  const program = win ? join(__dirname, 'processHost.exe') : cmd.exe
  const env = nativeEnv(cmd)
  const script = cmd.args[0]?.replaceAll('\\', '/').toLowerCase() || ''
  const native = cmd.sandbox?.native
  const official =
    native === 'Codex CLI'
      ? cmd.print === 'codex' &&
        !cmd.args.length &&
        codexEntries(env.USERPROFILE, env.APPDATA).some(
          (path) => path.toLowerCase() === cmd.exe.toLowerCase(),
        )
      : native === 'Kimi Code'
        ? cmd.exe.toLowerCase() ===
            join(env.USERPROFILE || '', '.kimi-code/bin/kimi.exe').toLowerCase() && cmd.args[0] === 'acp'
        : native === 'Qwen Code'
          ? basename(cmd.exe).toLowerCase() === 'node.exe' &&
            ['cli-entry.js', 'cli.js'].some(
              (file) =>
                script ===
                join(env.APPDATA || '', 'npm/node_modules/@qwen-code/qwen-code', file)
                  .replaceAll('\\', '/')
                  .toLowerCase(),
            ) &&
            cmd.args[1] === '--acp'
          : native === 'MiniMax Code' || native === 'Pi Agent Desktop'
            ? basename(cmd.exe).toLowerCase() === 'node.exe' &&
              script.endsWith(
                native === 'MiniMax Code'
                  ? '/@minimax-ai/code/cli.js'
                  : '/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
              )
            : native === 'StepCode'
              ? basename(cmd.exe).toLowerCase() === 'step.exe'
              : native === '千问办公'
                ? !extra.length && officialQoder(cmd)
                : true
  const textOnly = cmd.sandbox?.filesOnly && (native === 'MiniMax Code' || native === 'WorkBuddy')
  if (textOnly && (!official || cmd.custom || !env.USERPROFILE || !win))
    throw Error('不能验证原生无工具执行环境')
  // Legacy hosts reject the new prefix, so an old binary fails closed.
  const owner = cmd.sandbox
    ? [
        process.pid,
        textOnly ? 'text' : cmd.sandbox.readOnly ? 'ro' : 'rw',
        privateRuntime(
          cmd.sandbox.root,
          cwd,
          env,
          official ? cmd.sandbox : undefined,
          official &&
            native === 'Kimi Code' &&
            cmd.args.length === 1 &&
            !extra.length &&
            !cmd.custom &&
            !cmd.print &&
            !cmd.node &&
            !cmd.rpc &&
            !!lstatSync(cmd.exe, { throwIfNoEntry: false })?.isFile() &&
            realpathSync.native(cmd.exe).toLowerCase() === cmd.exe.toLowerCase(),
        ),
      ].join('-')
    : String(process.pid)
  const prefix = win ? [owner, cmd.exe] : []
  const args = [...cmd.args, ...extra]
  if (textOnly && native === 'MiniMax Code') args.push('--no-ptc')
  if (cmd.sandbox && cmd.loopback) configureMiMo(cmd, env, extra)
  if (official && native === 'Qwen Code') args.push('--safe-mode', '--chat-recording=false')
  if (
    official &&
    cmd.sandbox &&
    cmd.rpc &&
    (cmd.sandbox.native === 'StepCode' || cmd.sandbox.native === 'Pi Agent Desktop')
  )
    args.push('--no-approve')
  if (cmd.sandbox && env.RITACODE_PROFILE_CLIENT) {
    args.unshift('--require', join(__dirname, 'profile-runtime.cjs'))
  }
  return spawn(program, [...prefix, ...args], {
    cwd,
    env,
    windowsHide: true,
    stdio: 'pipe',
    shell: false,
  })
}

// 250 is returned by the host when the job or the CLI could not be started.
export const launchFailed = (code: number | null) => process.platform === 'win32' && code === 250

export function stopAgent(child: ChildProcessWithoutNullStreams) {
  child.stdin.end()
  // Do not depend on a deferred timer: Electron can exit within this turn.
  if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill()
}
