import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import type { Command } from './adapters.ts'

type Json = Record<string, unknown>
function object(v: unknown, fields?: string[]): v is Json {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    (!fields || Object.keys(v).every((k) => fields.includes(k)))
  )
}
function plain(file: string, limit = Infinity) {
  const st = lstatSync(file, { throwIfNoEntry: false })
  return (
    st?.isFile() &&
    st.nlink === 1 &&
    st.size <= limit &&
    realpathSync.native(file).toLowerCase() === file.toLowerCase()
  )
}
export const isMiMoApiModel = (id: string) => /^xiaomi\/mimo-[\w.-]{1,80}$/.test(id)
const configVars = ['MIMOCODE_CONFIG', 'MIMOCODE_CONFIG_DIR', 'MIMOCODE_CONFIG_CONTENT']

// Only the official CLI is permitted to consult this profile. No project settings,
// plugin definitions, alternate providers or provider URL overrides are accepted.
function profile() {
  if (
    [...configVars, 'XDG_CONFIG_HOME', 'MIMO_API_KEY', 'MIMO_API_BASE', 'MIMO_BASE_URL'].some(
      (k) => process.env[k],
    )
  )
    return
  try {
    const dir = join(homedir(), '.config/mimocode')
    const files = ['mimocode.json', 'mimocode.jsonc']
      .map((n) => join(dir, n))
      .filter((file) => lstatSync(file, { throwIfNoEntry: false }))
    const file = files[0]
    if (files.length !== 1 || !plain(file, 131072)) return
    const errors: ParseError[] = []
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const cfg: unknown = parse(raw, errors, { allowTrailingComma: true })
    if (
      errors.length ||
      /\{(?:env|file):/i.test(raw) ||
      !object(cfg, ['$schema', 'model', 'provider']) ||
      (cfg.$schema !== undefined &&
        (typeof cfg.$schema !== 'string' || !/^https:\/\/mimo\.xiaomi\.com\//.test(cfg.$schema))) ||
      typeof cfg.model !== 'string' ||
      !isMiMoApiModel(cfg.model) ||
      !object(cfg.provider, ['xiaomi'])
    )
      return
    const x = cfg.provider.xiaomi
    if (
      !object(x, ['npm', 'name', 'models', 'options']) ||
      (x.npm !== undefined && x.npm !== '@ai-sdk/openai-compatible') ||
      (x.name !== undefined && typeof x.name !== 'string') ||
      !object(x.options, ['apiKey']) ||
      (x.models !== undefined &&
        (!object(x.models) ||
          Object.entries(x.models).some(
            ([id, m]) =>
              !isMiMoApiModel('xiaomi/' + id) ||
              !object(m, ['name', 'id', 'limit', 'cost', 'modalities']) ||
              (m.id !== undefined && (typeof m.id !== 'string' || !isMiMoApiModel('xiaomi/' + m.id))),
          )))
    )
      return
    const key = x.options.apiKey
    if (typeof key === 'string' && /^sk-[\w-]{16,160}$/.test(key)) return { file, key }
  } catch {
    // Fail closed on inaccessible paths or malformed data. Never log profile contents.
  }
}

function official(cmd: Command) {
  if (
    cmd.custom ||
    cmd.print ||
    cmd.rpc ||
    cmd.node ||
    cmd.args.length !== 1 ||
    cmd.args[0] !== 'acp' ||
    (cmd.sandbox && cmd.sandbox.native !== 'MiMo Code')
  )
    return false
  const roaming = process.env.APPDATA || join(homedir(), 'AppData/Roaming')
  const expected = join(roaming, 'npm/node_modules/@mimo-ai/cli/vendor/mimo.exe')
  try {
    return isAbsolute(cmd.exe) && cmd.exe.toLowerCase() === expected.toLowerCase() && !!plain(expected)
  } catch {
    return false
  }
}

export const nativeMiMoKey = () => profile()?.key
export const isMiMoApi = (cmd: Command) => official(cmd) && !!profile()
export function configureMiMo(cmd: Command, env: NodeJS.ProcessEnv, extra: string[] = []) {
  for (const k of Object.keys(env)) if (configVars.includes(k.toUpperCase())) delete env[k]
  if (extra.length || !cmd.sandbox || !official(cmd)) return
  const p = profile()
  if (!p) return
  // Keep the restricted token and disposable home. Only this path crosses the
  // boundary, never a key value or a copied profile.
  env.MIMOCODE_DISABLE_PROJECT_CONFIG = '1'
  env.MIMOCODE_CONFIG = p.file
}
