import { compareFunds, compareRemaining } from './budget.ts'
import { classify, inventory, type Band } from './modelBands.ts'
import { mimoCoolingDown } from './mimoCooldown.ts'
import { observedModels } from './observedModels.ts'
import { sameChoice, tierCatalog, tierFunds, tierIssue, type TierChoice } from './tiers.ts'
import {
  apiEligible,
  billing,
  nativeApiModel,
  priorities,
  recentModelFailure,
  type Name,
  type Snapshot,
} from './types.ts'

export type GroupTarget = { name?: Name; model?: string }
export type GroupPreference = { mode: 'prefer' | 'only'; choices: GroupTarget[] }

// A cached catalogue can suggest a reconnect, never authorize a send. A current
// live catalogue supersedes all saved observations for that adapter.
function catalogue(s: Snapshot) {
  const known = tierCatalog(s)
  for (const a of s.agents) {
    if (!a.ready || a.launcherOnly || known.has(a.name)) continue
    const models = new Set<string>()
    const add = (model: string) => {
      if (typeof model === 'string' && model.trim() && model.length <= 1024) models.add(model)
    }
    for (const t of s.threads) {
      if (t.name !== a.name || t.origin !== a.entry || t.archived) continue
      for (const m of t.models) add(m.id)
      add(t.model)
    }
    if (!a.custom) {
      for (const [id, check] of Object.entries(a.modelChecks ?? {})) if (check.ok) add(id)
      for (const pin of Object.values(s.tiers ?? {}).flat()) if (pin.name === a.name) add(pin.model)
    }
    if (models.size) known.set(a.name, models)
  }
  return known
}

function matches(choice: TierChoice, t: GroupTarget) {
  return (
    !!(t.name || t.model) &&
    (!t.name || t.name === choice.name) &&
    (!t.model || t.model === choice.model)
  )
}

export function groupCandidates(
  s: Snapshot,
  tier: Band,
  preference?: GroupPreference,
  reviewLead?: TierChoice,
  recommended?: GroupTarget,
): TierChoice[] {
  const pins = s.tiers?.[tier] ?? []
  const policy = s.budget?.policy ?? '到期与成本优先'
  const catalog = catalogue(s)
  const live = inventory(s, false)
  const rows = []
  for (const a of s.agents) {
    for (const model of catalog.get(a.name) ?? []) {
      const c = { name: a.name, model }
      const row = live.find((v) => sameChoice(v, c))
      const label = row?.label ?? (!a.custom && observedModels[a.name]?.[model]) ?? ''
      const band = row ?? classify(model, label || '')
      const pin = pins.findIndex((v) => sameChoice(v, c))
      // Explicit categorization of a previously unknown/opaque model is valid.
      // A fast model can never become the group's controller by pinning it.
      const manual = Object.entries(s.tiers ?? {}).find(([, list]) =>
        list.some((p) => sameChoice(p, c)),
      )?.[0]
      const assigned = band.provisional
        ? (manual ?? band.band)
        : manual && manual !== 'sota'
          ? manual
          : band.band
      const wanted = tier !== 'sota' && !!preference?.choices.some((p) => matches(c, p))
      // The native window exposes just its current model. When the user asks
      // for ZCode explicitly, that model can also take a smaller text module.
      // This never qualifies a weaker executor to plan or review.
      const requestedWindow = a.name === 'ZCode' && wanted && assigned === 'sota' && tier === 'module'
      if (
        (assigned !== tier && !requestedWindow) ||
        recentModelFailure(a, model) ||
        tierIssue(s, c, catalog)
      )
        continue
      const source = billing(a, model, s.prefs)
      if (source !== '原生默认' && !priorities.some((p) => p === source)) continue
      if (
        source === 'API Key' &&
        (!s.prefs.allowApi || (!apiEligible(a, model) && !nativeApiModel(a, model)))
      )
        continue
      if (mimoCoolingDown(s.budget?.calls ?? [], { ...c, isolated: true }, source)) continue
      if (tier !== 'sota' && preference?.mode === 'only' && !wanted) continue
      const funds = tierFunds(s, c)
      const charge =
        policy === '到期与成本优先' && funds.source === 'API Key' && !funds.prepaid
          ? { ...funds, source: '自费 API' }
          : funds
      rows.push({
        c,
        funds,
        charge,
        self: tier === 'sota' && reviewLead && sameChoice(c, reviewLead) ? 1 : 0,
        pin: tier === 'sota' && pin >= 0 ? pin : Infinity,
        wanted: Number(wanted),
        suggested: Number(tier !== 'sota' && !!recommended && matches(c, recommended)),
      })
    }
  }
  return rows
    .sort(
      (a, b) =>
        a.self - b.self ||
        a.pin - b.pin ||
        b.wanted - a.wanted ||
        compareFunds(policy, a.charge, b.charge) ||
        Number(b.funds.known) - Number(a.funds.known) ||
        b.suggested - a.suggested ||
        compareRemaining(a.funds, b.funds) ||
        Number(/highspeed|2x/i.test(a.c.model)) - Number(/highspeed|2x/i.test(b.c.model)),
    )
    .map((row) => row.c)
}

const appNames: Partial<Record<Name, string[]>> = {
  WorkBuddy: ['WalkBuddy'],
  'MiMo Code': ['MiMo', '小米MiMo'],
  'MiniMax Code': ['MiniMax'],
  DSH: ['DeepSeek Harness'],
  'Kimi Code': ['Kimi'],
  'Codex CLI': ['Codex'],
  'Qwen Code': ['Qwen'],
  'Claude Code': ['Claude'],
  'GitHub Copilot': ['Copilot'],
  'Pi Agent Desktop': ['Pi Agent', 'Pi'],
  'Antigravity CLI': ['Antigravity', 'agy'],
  千问办公: ['Qoder'],
}
function key(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_·-]+/g, '')
}

// Longest match wins: "MiMo V2.6 Flash" is a model, not all of the MiMo app.
// Resolve public model names to exact (adapter, id) pairs before persisting.
function targets(s: Snapshot) {
  const table = new Map<string, GroupTarget[]>()
  function add(alias: string, t: GroupTarget) {
    const k = key(alias)
    if (!k || k.length > 1024) return
    const list = table.get(k) ?? []
    if (!list.some((other) => other.name === t.name && other.model === t.model)) list.push(t)
    table.set(k, list)
  }
  for (const a of s.agents) {
    add(a.name, { name: a.name })
    for (const alias of appNames[a.name] ?? []) add(alias, { name: a.name })
  }
  const live = inventory(s)
  for (const [name, models] of catalogue(s)) {
    for (const model of models) {
      if (live.some((c) => c.name === name && c.model === model)) continue
      live.push({ name, model, label: model, alias: false, live: false, ...classify(model) })
    }
  }
  for (const { name, model, label } of live) {
    if (/^(auto|default)$/i.test(model)) continue
    const choice = { name, model }
    const clean = label.replace(/^\[ModelStudio Standard\]\s*|^OpenCode\s*\/\s*/i, '').split(' · ')[0]
    for (const possible of [
      model,
      clean,
      model
        .split('/')
        .at(-1)!
        .replace(/\([\w-]+\)$/, ''),
    ]) {
      add(possible, choice)
      if (/[- ]free$/i.test(possible)) add(possible.replace(/[- ]free$/i, ''), choice)
      if (/^hy4-?flash(-free)?$/i.test(possible)) add('混元4 Flash', choice)
    }
  }
  const aliases = [...table.keys()].sort((a, b) => b.length - a.length)
  function take(rest: string, parent?: Name) {
    for (const alias of aliases) {
      if (!rest.startsWith(alias) || /[a-z0-9]/.test(rest.charAt(alias.length))) continue
      const entries = table.get(alias)!.filter((e) => !parent || (e.model && e.name === parent))
      if (entries.length) return { entries, rest: rest.slice(alias.length) }
    }
  }
  return (text: string, only: boolean) => {
    const choices: GroupTarget[] = []
    let rest = key(text).replace(/^[：:]/, '')
    while (rest.length && choices.length < 100) {
      const first = take(rest.replace(/^@/, ''))
      if (!first) break
      let { entries } = first
      rest = first.rest
      if (entries[0].name && !entries[0].model) {
        const child = take(rest.replace(/^(?:里面|里|下)?(?:的|[/：:])?/, ''), entries[0].name)
        if (child) {
          entries = child.entries
          rest = child.rest
        } else if (
          only &&
          /^(?:(?:里面|里|下)?的|[/：:])(?:[a-z0-9]|[\u4e00-\u9fff]{1,12}模型)/.test(rest)
        ) {
          throw Error('未识别限定的模型，请核对应用和型号')
        }
      }
      for (const e of entries)
        if (!choices.some((old) => e.name === old.name && e.model === old.model)) choices.push(e)
      const join = /^(?:和|及|与|以及|、|,|[+&]|还有|或者|或|\/)/.exec(rest)
      if (!join) break
      rest = rest.slice(join[0].length)
    }
    return choices
  }
}

export function groupPreference(
  text: string,
  s: Snapshot,
  saved?: GroupPreference,
  previous?: GroupPreference,
): { current?: GroupPreference; saved?: GroupPreference } {
  // Only parse an explicit user-level routing clause, not a mention inside
  // an example, quote, pasted code or a member's answer.
  const input = text.replace(
    /\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60|“[^”]*”|「[^」]*」|"[^"\n]*"/g,
    ' ',
  )
  const long = /以后|今后|从现在起|以后一律|长期|每次|默认/
  let current = saved
  let selected = false
  let resolve: ReturnType<typeof targets> | undefined
  for (const clause of input.split(/[。\n；;！？!?]/)) {
    if (
      /(?:^|[，,])\s*(?:请)?(?:取消|清空|清除|重置|删除)(?:本群|群聊|这个群|该群)?(?:的)?(?:长期|默认|派单|应用|模型|调度|使用)*偏好/.test(
        clause,
      )
    ) {
      current = saved = previous = undefined
      continue
    }
    const cue =
      /(?:^|[，,])\s*(?:(?:现在|这次|此次|这回|这轮|本次|本轮|这次任务|执行时|群里|本群|以后|今后|从现在起|长期|每次|默认|都|就|请|给我|尽量|希望|我希望|你|要|必须|可以)\s*)*(只(?:能|允许)?|仅(?:限|允许)?|优先(?:多)?|多|尽可能)(?:使用|调用|用|派给|交给|选用|选择|安排)\s*([^。；\n]+)/.exec(
        clause,
      )
    if (!cue) {
      if (
        /^\s*(?:以后|今后|每次)都(?:按)?(?:这样|这么|照旧|这样做|按这个来)\s*$/.test(clause) &&
        (previous || current)
      )
        saved = current = selected ? current : (previous ?? current)
      continue
    }
    const only = /^[只仅]/.test(cue[1])
    const reference =
      /^(?:这些(?:应用|模型|[Aa]pp)|这[一二两三四五六七八九十\d]+(?:家|款模型|个模型|个应用|个[Aa]pp))/.test(
        cue[2],
      )
    const choices = reference
      ? (selected ? current : (previous ?? current))?.choices
      : (resolve ??= targets(s))(cue[2], only)
    if (!choices?.length) {
      if (only && (reference || /^[\w.-]{1,80}\s*(?:模型|应用|[Aa][Pp][Pp]|[Cc][Ll][Ii])/.test(cue[2])))
        throw Error('无法识别限定的应用或模型，请直接写出名称')
      continue
    }
    selected = true
    current = { mode: only ? 'only' : 'prefer', choices }
    if (
      long.test(clause.slice(0, clause.indexOf(cue[2]))) ||
      /(?:以后|今后|每次)都(?:按)?(?:这样|这么|照旧)/.test(clause)
    )
      saved = current
  }
  return { current, saved }
}
