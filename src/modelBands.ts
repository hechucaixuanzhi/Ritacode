import { recentModelFailure, type Snapshot } from './types.ts'
import type { TierChoice, Tiers } from './tiers.ts'
import { observedModels } from './observedModels.ts'

export type Band = keyof Tiers
export type ModelEntry = TierChoice & {
  label: string
  band: Band
  alias: boolean
  live: boolean
  provisional: boolean
}

// These are editable task assignments, not measured benchmark scores.
// Check DeepSeek Flash first: the user's middle-band anchor is an exception.
export function classify(model: string, label = ''): { band: Band; provisional: boolean } {
  const id = (model + ' ' + label).toLowerCase().replace(/[_ ]/g, '-')
  const band = (band: Band) => ({ band, provisional: false })
  if (/deepseek[-/]*(?:v4(?:\.1)?-?)?flash|dfmodel\b/.test(id)) return band('module')
  if (/hy4-?flash|mimo-v?2\.6-flash|flash|lightning|(?:^|[-/])fast(?:-|$)|demo-small/.test(id))
    return band('quick')
  if (
    /gpt-6\.[23]-(?:astra|extra)|\bopus\b|kimi[-/]k?3\.1-pro|(?:^|\/)k3\.1-pro|qwen-?4-max|glm-5\.4|(?:minimax[-/])?\bm4\b|demo-large/.test(
      id,
    )
  )
    return band('sota')
  if (
    /deepseek|kimi|gpt-[56](?:\.|-)|sonnet|step-5|glm-5|mimo-v2\.[56](-pro|\b)|hy4std|qwen3|miniMax-m3|gemini-4|demo-medium/i.test(
      id,
    )
  )
    return band('module')
  return { band: 'quick', provisional: true }
}
export function inventory(s: Snapshot, withOffline = true): ModelEntry[] {
  const rows: ModelEntry[] = []
  for (const a of s.agents) {
    if (a.launcherOnly) continue
    const seen = new Map<string, { label: string; live: boolean }>()
    const sources = [
      a.preview,
      ...s.threads.filter((t) => t.name === a.name && t.online && !t.archived && t.origin === a.entry),
    ]
    for (const source of sources)
      if (source) {
        for (const m of source.models) if (m.id) seen.set(m.id, { label: m.name || m.id, live: true })
        if (source.model && !seen.get(source.model)?.live)
          seen.set(source.model, { label: source.model, live: true })
      }
    if (!seen.size && withOffline && !s.demo && !a.custom)
      for (const [model, label] of Object.entries(observedModels[a.name] || {}))
        seen.set(model, { label, live: false })
    for (const [model, v] of seen) {
      const alias = /^(auto|default)$/i.test(model)
      const result = classify(model, v.label)
      rows.push({ name: a.name, model, ...v, ...result, alias })
    }
  }
  return rows
}
export function modelLabel(s: Snapshot, choice: TierChoice) {
  const a = s.agents.find((x) => x.name === choice.name)
  const v =
    a?.preview?.models.find((m) => m.id === choice.model)?.name ||
    (!a?.custom ? observedModels[choice.name]?.[choice.model] : '') ||
    choice.model
  return v.replace(/^\[ModelStudio Standard\]\s*/, '').replace(/^OpenCode \/ /, '') + ' · ' + choice.name
}
export function autoGroups(s: Snapshot, manual: Tiers) {
  const choices: Tiers = { sota: [], module: [], quick: [] }
  const reserved = Object.values(manual).flat()
  for (const row of inventory(s, false)) {
    if (row.alias || !row.live || reserved.some((c) => c.name === row.name && c.model === row.model))
      continue
    const agent = s.agents.find((a) => a.name === row.name)
    if (agent && recentModelFailure(agent, row.model)) continue
    choices[row.band].push({ name: row.name, model: row.model })
  }
  for (const k of ['sota', 'module', 'quick'] as const) if (manual[k].length) choices[k] = manual[k]
  return choices
}
