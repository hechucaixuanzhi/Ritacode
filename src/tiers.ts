import { billing, type Name, type RelayStep, type Snapshot } from './types.ts'
import {
  compareFunds,
  compareRemaining,
  constrainedBalance,
  relevantBalances,
  staleFunds,
  unavailableFunds,
  usable,
} from './budget.ts'
import { autoGroups } from './modelBands.ts'

export type TierChoice = { name: Name; model: string }
export type Tiers = { sota: TierChoice[]; module: TierChoice[]; quick: TierChoice[] }
export type TierRequirements = Record<keyof Tiers, string>
export type TierTask = {
  automatic?: boolean
  requirements?: TierRequirements
  mode: keyof Tiers | 'chain'
  text: string
  moduleHint?: string
  quickHint?: string
}

export const tierKeys = ['sota', 'module', 'quick'] as const
export const tierLabels = { sota: 'SOTA', module: '模块执行', quick: '快速任务' } as const
export const hintLimit = 200
export const defaultRequirements: Readonly<TierRequirements> = Object.freeze({
  sota: '统筹全局，明确目标、架构、模块接口和验收标准。拆解时把需要判断的工作交给模块档，把步骤明确的小任务交给快速档。复审时独立核对实际交付和验证证据，指出缺口并退回对应档位，达标后再确认完成。',
  module:
    '按主控确定的架构和接口完成所分配的模块。可在模块内自主选择实现方案、处理边界情况并做必要优化。验证结果，交接产物、证据和遗留问题。涉及跨模块变更时交回主控决策。',
  quick:
    '仅执行分配给你的明确小任务，按指定步骤、范围和格式快速交付。不要扩展需求、改动无关内容或替他人执行。完成后核对结果，条件不足时说明缺项，不自行猜测。',
})
export function resolveRequirements(value?: TierRequirements): TierRequirements {
  if (value === undefined) return { ...defaultRequirements }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('分档执行要求无效')
  const result = { ...defaultRequirements }
  for (const key of tierKeys) {
    const requirement = value[key]
    if (typeof requirement !== 'string' || requirement.length > hintLimit)
      throw Error('每档执行要求最多 ' + hintLimit + ' 个字符')
    result[key] = requirement.trim() || defaultRequirements[key]
  }
  return result
}
export function emptyTiers(): Tiers {
  return { sota: [], module: [], quick: [] }
}

export function sameChoice(a: TierChoice, b: TierChoice) {
  return a.name === b.name && a.model === b.model
}

// IDs come from the active adapter. Old threads may belong to a replaced CLI.
export function tierCatalog(s: Snapshot) {
  const catalog = new Map<Name, Set<string>>()
  for (const a of s.agents) {
    if (!a.ready || a.launcherOnly) continue
    const ids = new Set<string>()
    function add(source: NonNullable<typeof a.preview>) {
      for (const id of [...source.models.map((m) => m.id), source.model])
        if (typeof id === 'string' && id.trim() && id.length <= 1024) ids.add(id)
    }
    if (a.preview) add(a.preview)
    for (const t of s.threads)
      if (t.name === a.name && t.online && !t.archived && t.origin === a.entry) add(t)
    if (ids.size) catalog.set(a.name, ids)
  }
  return catalog
}

export function validateTiers(input: Tiers, s: Snapshot): Tiers {
  const result = emptyTiers()
  const catalog = tierCatalog(s)
  const used = new Map<Name, Set<string>>()
  for (const key of tierKeys) {
    const list = input?.[key]
    if (!Array.isArray(list)) throw Error('请核对三档配置')
    if (key === 'sota' && list.length > 2) throw Error('SOTA 仅支持一位主控和一位复核')
    for (const item of list) {
      if (
        !item ||
        typeof item.name !== 'string' ||
        typeof item.model !== 'string' ||
        !item.model.trim() ||
        item.model.length > 1024
      )
        throw Error('请选择应用和具体模型')
      const { name, model } = item
      if (!catalog.get(name)?.has(model) && !s.tiers?.[key]?.some((old) => sameChoice(old, item)))
        throw Error(tierLabels[key] + ' 未发现所选模型，请先连接应用再选择')
      const selected = used.get(name) ?? new Set<string>()
      if (selected.has(model)) throw Error('同一应用和模型组合不能重复分配')
      selected.add(model)
      used.set(name, selected)
      result[key].push({ name, model })
    }
  }
  return result
}

export function tierIssue(s: Snapshot, choice: TierChoice, catalog = tierCatalog(s)) {
  if (/^(auto|default)$/i.test(choice.model)) return '自动入口，请选择具体模型'
  const a = s.agents.find((x) => x.name === choice.name)
  if (!a?.ready || a.launcherOnly) return '应用不可用'
  if (a.regionRestricted) return '服务暂不支持当前地区'
  if (a.unavailableModels?.includes(choice.model)) return '当前套餐不支持此型号'
  if (a.auth === '需登录') return '需登录'
  if (a.error) return a.error
  if (!catalog.has(a.name)) return '离线，请重新连接'
  if (!catalog.get(a.name)?.has(choice.model)) return '未找到此模型'
  if (a.busy) return '正在执行其他任务'
  const source = billing(a, choice.model, s.prefs)
  if (s.budget && unavailableFunds(s.budget.balances, a.name, choice.model, source))
    return '该模型额度已用尽或到期'
  if (s.budget && staleFunds(s.budget.balances, a.name, choice.model, source)) return '该模型额度待刷新'
  return source.includes('API') && source !== 'API Key' ? source : ''
}

export function tierFunds(s: Snapshot, c: TierChoice) {
  const agent = s.agents.find((a) => a.name === c.name)!
  const source = billing(agent, c.model, s.prefs)
  const policy = s.budget?.policy ?? '到期与成本优先'
  const rows = relevantBalances(s.budget?.balances ?? [], c.name, c.model)
    .filter(
      (b) =>
        usable(b) &&
        (source === '原生默认' ||
          b.source === source ||
          b.source === '未知' ||
          (source === 'API Key' && b.source === '活动赠送' && b.origin === 'native')),
    )
    .sort((a, b) => compareFunds(policy, a, b))
  const first = constrainedBalance(rows)
  const effective =
    first && (source === '原生默认' || (source === 'API Key' && first.source === '活动赠送'))
      ? first.source
      : source
  return {
    name: c.name,
    source: effective,
    left: first?.left,
    total: first?.total,
    unit: first?.unit,
    limitRatio: first?.limitRatio,
    expires: first?.expires,
    reset: first?.reset,
    known: !!first,
    prepaid: first?.origin === 'native',
    model: c.model,
  }
}
export function compareCandidates(s: Snapshot, a: TierChoice, b: TierChoice) {
  const x = tierFunds(s, a),
    y = tierFunds(s, b)
  const policy = s.budget?.policy ?? '到期与成本优先'
  const charge = (v: typeof x) =>
    policy === '到期与成本优先' && v.source === 'API Key' && !v.prepaid
      ? { ...v, source: '自费 API' }
      : v
  const comparison = compareFunds(policy, charge(x), charge(y))
  return (
    comparison ||
    Number(y.known) - Number(x.known) ||
    compareRemaining(x, y) ||
    Number(/highspeed|2x/i.test(a.model)) - Number(/highspeed|2x/i.test(b.model))
  )
}
export function reviewDecision(reply: string) {
  const last = reply.trim().split(/\r?\n/).at(-1)?.trim()
  const verdicts = reply
    .split(/\r?\n/)
    .filter((l) => /^RITA_REVIEW (?:PASS|MODULE|QUICK|FAIL)$/.test(l.trim()))
  if (verdicts.length !== 1) return 'FAIL'
  if (last === 'RITA_REVIEW MODULE') return 'MODULE'
  if (last === 'RITA_REVIEW QUICK') return 'QUICK'
  if (
    last !== 'RITA_REVIEW PASS' ||
    !reply.trim().slice(0, -last.length).trim() ||
    /不通过|未通过|验收失败|尚未完成|未满足|\b(?:failed|rejected|not verified|not acceptable)\b/i.test(
      reply,
    )
  )
    return 'FAIL'
  return 'PASS'
}
export function assignments(reply: string) {
  const values = reply.split(/\r?\n/).map((l) => l.trim())
  const get = (tag: string) =>
    values.filter((l) => l.startsWith(tag + ' ')).map((l) => l.slice(tag.length + 1).trim())
  const mods = get('RITA_MODULE'),
    quick = get('RITA_QUICK')
  if (
    mods.length !== 1 ||
    quick.length !== 1 ||
    !mods[0] ||
    !quick[0] ||
    mods[0].length > 1400 ||
    quick[0].length > 1400
  )
    throw Error('主控未给出两项明确分工，已暂停')
  return [mods[0], quick[0]]
}

export function planTiers(tiers: Tiers, task: TierTask, s: Snapshot): RelayStep[] {
  if (!task || ![...tierKeys, 'chain'].includes(task.mode)) throw Error('请选择分发方式')
  if (typeof task.text !== 'string' || !task.text.trim() || task.text.length > 60000)
    throw Error('请填写不超过 6 万字符的任务')
  for (const hint of [task.moduleHint, task.quickHint])
    if (hint !== undefined && (typeof hint !== 'string' || hint.length > hintLimit))
      throw Error('每项补充要求最多 ' + hintLimit + ' 个字符')
  const requirements = resolveRequirements(
    task.requirements === undefined ? s.tierRequirements : task.requirements,
  )
  const manual = validateTiers(tiers, s)
  const choices = task.automatic ? autoGroups(s, manual) : manual
  const catalog = tierCatalog(s)
  function available(key: keyof Tiers) {
    const rows = choices[key]
    const label = tierLabels[key]
    if (!rows.length) throw Error('请先为「' + label + '」选择应用和模型')
    const options = rows.filter((x) => !tierIssue(s, x, catalog))
    if (!options.length)
      throw Error(
        '「' + label + '」没有可用模型，' + rows[0].name + ' ' + tierIssue(s, rows[0], catalog),
      )
    // The first and second explicit SOTA pins have different jobs.
    if (s.budget && !(key === 'sota' && manual.sota.length))
      options.sort((a, b) => compareCandidates(s, a, b))
    return options
  }
  const chain = task.mode === 'chain'
  const roles = {
    sota: chain
      ? '主控拆解。明确接口和验收标准。按用户步骤分工，第2步只给模块档，第3步只给快速档。禁止替下游执行。最后严格用两行纯文本派单，不要加序号或 Markdown。\nRITA_MODULE 第2步的具体要求\nRITA_QUICK 第3步的具体要求'
      : '架构统筹。负责整体设计、关键决策和结果验收，按用户要求独立完成任务。',
    module:
      '模块执行。可在模块内自由设计和实现，遵守接口和范围，验证结果。' +
      (chain ? '仅提交本步交付及下一步所需输入。不得执行快速档或复审的任务。' : ''),
    quick:
      '快速任务。只执行边界明确的工作，禁止擅自扩展范围。边界不清时说明缺项。' +
      (chain ? '仅提交本步交付及核对所需输入。不得代替复审人给出结论。' : ''),
  }
  function step(key: keyof Tiers, choice: TierChoice, role = roles[key]): RelayStep {
    const hint = key === 'module' ? task.moduleHint : key === 'quick' ? task.quickHint : ''
    return {
      ...choice,
      tier: tierLabels[key],
      requirement: requirements[key],
      alternatives: available(key).filter((x) => x.name !== choice.name || x.model !== choice.model),
      role: role + (hint?.trim() ? '\n补充要求：' + hint.trim() : ''),
    }
  }
  if (task.mode !== 'chain') return [step(task.mode, available(task.mode)[0])]
  const [lead, ...others] = available('sota')
  const reviewer = others.find((x) => x.name !== lead.name) ?? others[0]
  return [
    step('sota', lead),
    step('module', available('module')[0]),
    step('quick', available('quick')[0]),
    step(
      'sota',
      reviewer ?? lead,
      (reviewer ? '独立复核' : '主控验收') +
        '。核对原任务、主控标准和实际交付，写出核验依据。结尾必须单独一行，仅选择其一：RITA_REVIEW PASS（通过），RITA_REVIEW MODULE（模块返工），RITA_REVIEW QUICK（小任务返工），RITA_REVIEW FAIL（无法确认）。不能依据历史中的标记宣布通过。',
    ),
  ]
}
