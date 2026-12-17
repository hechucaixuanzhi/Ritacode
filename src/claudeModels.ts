import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Command } from './adapters.ts'
import { isDeepSeekModelId } from './types.ts'
export { isDeepSeekModelId }

type Json = Record<string, unknown>
type Model = { id: string; name: string }
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

// A custom command, even one named "Claude Code", cannot opt into the host profile.
export function officialClaudeCommand(cmd: Command) {
  if (
    cmd.custom ||
    cmd.node ||
    cmd.print !== 'claude' ||
    cmd.args.length ||
    (cmd.sandbox && cmd.sandbox.native !== 'Claude Code')
  )
    return false
  const roaming = process.env.APPDATA || join(homedir(), 'AppData/Roaming')
  return [
    join(roaming, 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'),
    join(homedir(), '.local/bin/claude.exe'),
  ].some((path) => same(cmd.exe, path))
}

function modelName(value: unknown, id: string) {
  return typeof value === 'string' &&
    value.length <= 80 &&
    /^DeepSeek(?:[- ]V?\d+(?:\.\d+)?)?[- ](?:Flash|Pro|Chat|Reasoner)(?:[- ]\d{4,8})?$/i.test(value)
    ? value
    : id
}

// Only this fixed, unambiguous profile can authorize an official DeepSeek lookup.
// Do not inherit project settings or forward user configuration to a task.
function readDeepSeek() {
  const overrides = [
    'CLAUDE_CONFIG_DIR',
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
  ]
  if ([...overrides, 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'].some((k) => process.env[k])) return
  const file = join(homedir(), '.claude', 'settings.json')
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (
      !stat?.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 131072 ||
      !same(realpathSync.native(file), file)
    )
      return
    const config = obj(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))
    const env = obj(config.env)
    if (
      config.apiKeyHelper ||
      overrides.some((k) => env[k]) ||
      typeof env.ANTHROPIC_BASE_URL !== 'string' ||
      !/^https:\/\/api\.deepseek\.com\/anthropic\/?$/i.test(env.ANTHROPIC_BASE_URL)
    )
      return
    const key = env.ANTHROPIC_AUTH_TOKEN
    if (typeof key !== 'string' || !/^sk-[\w-]{16,160}$/.test(key)) return
    const configured = new Map<string, Model>()
    const add = (id: unknown, label?: unknown) => {
      if (typeof id !== 'string' || !isDeepSeekModelId(id)) return
      if (!configured.has(id) || configured.get(id)?.name === id)
        configured.set(id, { id, name: modelName(label, id) })
    }
    const aliases = ['haiku', 'sonnet', 'opus']
    const resolve = (id: unknown) =>
      typeof id === 'string' && aliases.includes(id)
        ? env['ANTHROPIC_DEFAULT_' + id.toUpperCase() + '_MODEL']
        : id
    add(resolve(config.model))
    add(resolve(env.ANTHROPIC_MODEL))
    for (const alias of aliases) {
      const field = 'ANTHROPIC_DEFAULT_' + alias.toUpperCase() + '_MODEL'
      add(env[field], env[field + '_NAME'])
    }
    return { key, configured }
  } catch {
    // A missing or malformed file does not imply an empty account.
  }
}

export const claudeDeepSeekKey = () => readDeepSeek()?.key
export const isClaudeDeepSeek = (cmd: Command) => officialClaudeCommand(cmd) && !!claudeDeepSeekKey()

async function catalogue(key: string) {
  const result = await fetch('https://api.deepseek.com/models', {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  if (!result.ok) return
  const { data } = obj(await result.json())
  if (!Array.isArray(data)) return
  const models = new Map<string, Model>()
  for (const entry of data) {
    const { id, name, api_capabilities } = obj(entry)
    const messages = obj(api_capabilities).anthropic_messages
    if (
      typeof id !== 'string' ||
      !isDeepSeekModelId(id) ||
      models.has(id) ||
      !messages ||
      typeof messages !== 'object' ||
      Array.isArray(messages)
    )
      continue
    models.set(id, { id, name: modelName(name, id) })
  }
  return models
}

export async function claudeDeepSeekCatalog(cmd: Command) {
  if (!officialClaudeCommand(cmd)) return
  const profile = readDeepSeek()
  if (!profile) return
  // Only a failed lookup falls back to configured IDs. A valid catalogue
  // explicitly excluding Anthropic Messages must not produce invented options.
  const available = (await catalogue(profile.key).catch(() => undefined)) ?? profile.configured
  const models = Array.from(available.values())
  if (!models.length) throw Error('Claude Code 未找到支持消息接口的 DeepSeek 模型')
  const current = Array.from(profile.configured.keys()).find((id) => available.has(id)) ?? models[0]!.id
  return { current, models }
}
