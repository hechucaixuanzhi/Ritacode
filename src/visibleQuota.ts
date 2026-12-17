import type { Balance } from './budget.ts'

const qualifier =
  /^(剩余比例|剩余额度|剩余积分|可用积分|当前积分|积分余额|可用额度|额度余额|剩余次数|可用次数|已使用|已用|已消耗|剩余|余额|剩):?/
const amount =
  /^(?<value>(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,8})?)(?:\/(?<total>(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,8})?))?(?<unit>%|积分|次|tokens?)?$/i
const period =
  /^(5小时|每周|本周|每月|本月|每日|今日|周度|月度|周|月|日|工具调用|ZCodeMCP)(?:额度|限额|用量)?:?(.*)$/
const plan =
  /^(体验套餐|StartPlan|免费体验|免费积分|活动积分|订阅额度|编程套餐|个人套餐|团队套餐|CodingPlan|加油包):?(.*)$/i
const model =
  /^GLM-\d(?:\.\d)?(?:-(?:Flash|Turbo|Air|Plus))?(?:\/GLM-\d(?:\.\d)?(?:-(?:Flash|Turbo|Air|Plus))?)*$/i
const stamp =
  /^(到期时间|到期|有效期至|有效至|截止时间|下次重置|额度重置|重置时间|重置)?:?\s*(20\d\d)[年/-](\d{1,2})[月/-](\d{1,2})(?:日\s*|T|\s+)(\d\d?):(\d\d)(?::(\d\d))?\s*(到期|重置|刷新)?$/
const resetHint =
  /^(?:[今天明后下周日一二三四五六每时分秒月年\d /:.-]+(?:重置|刷新)|(?:重置|刷新)[今天明后下周日一二三四五六每时分秒月年\d /:.-]+)$/
const trialCard = 'GLM Coding Plan 体验卡'

// No year on this card. Retain only a valid month/day for display, never as a deadline.
function monthDay(text: string) {
  const m = /^(0?[1-9]|1[012])月(0?[1-9]|[12]\d|3[01])日$/.exec(text)
  if (!m || Number(m[2]) > [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(m[1]) - 1]) return
  return m[1] + '月' + m[2] + '日'
}

function timestamp(text: string): Pick<Balance, 'expires' | 'reset'> | undefined {
  const m = stamp.exec(text)
  if (!m || (!m[1] && !m[8]) || (m[1] && m[8])) return
  const [y, mon, d, h, min, s] = m.slice(2, 8).map((n) => Number(n || 0))
  const dt = new Date(y, mon - 1, d, h, min, s)
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== mon - 1 ||
    dt.getDate() !== d ||
    dt.getHours() !== h ||
    dt.getMinutes() !== min ||
    dt.getSeconds() !== s
  )
    return
  return /重置|刷新/.test(m[1] || m[8]) ? { reset: dt.getTime() } : { expires: dt.getTime() }
}

function figures(text: string, impliedRemaining: boolean, defaultUnit: string) {
  const label = qualifier.exec(text)
  const m = amount.exec(text.slice(label?.[0].length || 0))?.groups
  if (!m || (!label && !impliedRemaining)) return
  const inferred = label?.[1].includes('积分')
    ? '积分'
    : label?.[1].includes('次数')
      ? '次'
      : defaultUnit
  const unit = m.unit?.toLowerCase().startsWith('token') ? 'tokens' : m.unit || inferred
  const used = label?.[1].startsWith('已')
  if (
    !unit ||
    (unit === '%' && m.total) ||
    (label?.[1] === '剩余比例' && unit !== '%') ||
    (inferred && unit !== '%' && unit !== inferred)
  )
    return
  const value = Number(m.value.replaceAll(',', ''))
  const total = unit === '%' ? 100 : m.total ? Number(m.total.replaceAll(',', '')) : undefined
  if (
    value > Number.MAX_SAFE_INTEGER ||
    (total !== undefined && (total <= 0 || total > Number.MAX_SAFE_INTEGER || value > total))
  )
    return
  if (used && total === undefined) return
  return { unit, total, left: used && total !== undefined ? Number((total - value).toFixed(8)) : value }
}

function quotaCount(text: string) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return
  const n = Number(text.replaceAll(',', ''))
  return Number.isSafeInteger(n) ? n : undefined
}

// The headline and the detailed grants overlap. Only the two adjoining subtotals are balances.
function doubaoGiftSummary(lines: string[], at: number): Balance[] | undefined {
  const i = lines.indexOf('订阅与额度管理')
  if (i < 0 || !lines[i + 1]?.startsWith('获赠套餐生效中')) return
  const date = /^获赠套餐生效中\s*·\s*(20\d\d)年(\d{1,2}月\d{1,2}日)到期$/.exec(lines[i + 1])
  if (!date || !monthDay(date[2]) || (/^0?2月29日$/.test(date[2]) && Number(date[1]) % 4 !== 0))
    return []
  if (
    lines[i + 2] !== '可用额度' ||
    lines[i + 3] !== '可用额度' ||
    lines[i + 5] !== '套餐' ||
    lines[i + 7] !== '赠送'
  )
    return []
  const [available, left, bonus] = [lines[i + 4], lines[i + 6], lines[i + 8]].map(quotaCount)
  if (left === undefined || bonus === undefined || available !== left + bonus) return []
  const details = lines.slice(i + 9).filter((x) => x.startsWith('小豆体验套餐'))
  let total: number | undefined
  if (details.length) {
    const progress = /^小豆体验套餐\s*已用\s*([\d,]+)\s*\/\s*([\d,]+)$/.exec(details[0])
    if (details.length !== 1 || !progress) return []
    const used = quotaCount(progress[1])
    total = quotaCount(progress[2])
    if (used === undefined || total === undefined || total - used !== left) return []
  }
  const base = {
    name: '豆包工作',
    source: '活动赠送',
    unit: '额度',
    origin: 'native',
    displayOnly: true,
    at,
  } as const
  return [
    { ...base, plan: '获赠套餐', left, total, expiresLabel: date[1] + '年' + date[2] },
    { ...base, plan: '赠送', left: bonus },
  ]
}

// Only receives visible quota controls in reading order. Do not persist page text.
export function parseVisibleQuota(
  name: 'ZCode' | '豆包工作',
  labels: string[],
  at = Date.now(),
): Balance[] {
  const rows: Balance[] = []
  const lines = labels
    .flatMap((x) => x.normalize('NFKC').split(/\r?\n/))
    // Preserve controls as boundaries. Never turn two separate values into a larger number.
    .map((x) => x.trim().replace(/(\d)\s+(?=\d)(?!\d{1,2}:)/g, '$1|'))
    .filter(Boolean)
  const z = name === 'ZCode'
  if (!z) {
    const summary = doubaoGiftSummary(lines, at)
    if (summary !== undefined) return summary
  }
  let source = '未知',
    section = '',
    remaining = false,
    today = false,
    expiresLabel: string | undefined,
    expiry: number | undefined
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i].replace(/\s/g, '')
    if (z && section === '编程套餐' && /^(个人|团队)$/.test(text)) {
      section = text + '套餐'
      continue
    }
    const p = plan.exec(text)
    if (p || (z && text === 'GLMCodingPlan体验卡')) {
      section = p?.[1] ?? trialCard
      source = /体验|StartPlan|免费/i.test(section)
        ? '免费积分'
        : section === '加油包'
          ? '付费余额'
          : section === '活动积分'
            ? '活动赠送'
            : '订阅额度'
      remaining = today = false
      expiry = undefined
      expiresLabel = undefined
      text = p?.[2] || ''
      if (!text) continue
    }
    if (section === trialCard && /^到期:?\d{1,2}月\d{1,2}日$/.test(text)) {
      expiresLabel = monthDay(text.replace(/^到期:?/, ''))
      continue
    }
    if (z && text === '今日余额') {
      today = true
      source = '免费积分'
      section = '体验套餐'
      continue
    }
    const when = timestamp(lines[i])
    if (when?.expires && section) {
      expiry = when.expires
      continue
    }
    if (section && /^到期(?:时间)?:?\d{4}[年./-]\d\d?[月./-]\d\d?日?$/.test(text)) continue
    const bucket = period.exec(text)
    const trial = today && model.test(text)
    const implied = trial || !!(remaining && bucket)
    const title = trial
      ? text
      : bucket?.[1].replace('5小时', '5 小时').replace('ZCodeMCP', 'ZCode MCP') || ''
    if (trial || bucket) text = bucket?.[2] || ''
    if (
      z &&
      remaining &&
      title === 'ZCode MCP' &&
      !text &&
      lines[i + 1]?.replace(/\s/g, '') === 'ZCode预置插件MCP每日合计额度'
    )
      i++
    const detail = !text ? timestamp(lines[i + 1] || '') : undefined
    if (detail || (!text && resetHint.test(lines[i + 1] || ''))) i++
    if (!text && /^(?:\d|剩|可用|当前|积分余额|额度余额|已)/.test(lines[i + 1] || ''))
      text = lines[++i].replace(/\s/g, '')
    if (qualifier.exec(text)?.[0] === text) {
      if (/^剩余额度:?$/.test(text) && period.test((lines[i + 1] || '').replace(/\s/g, ''))) {
        remaining = true
        continue
      }
      if (/^\d/.test(lines[i + 1] || '')) text += lines[++i].replace(/\s/g, '')
    }
    if (/\d$/.test(text) && /^(积分|次|tokens?|%)$/i.test(lines[i + 1] || '')) text += lines[++i]
    let data = figures(text, implied, section.endsWith('积分') ? '积分' : '')
    if (!data) {
      remaining = today = false
      section = ''
      source = '未知'
      expiry = undefined
      continue
    }
    if (trial && data.unit === '%') {
      // Start Plan shows rounded remaining %, a refresh label, then exact tokens left / total.
      const next = resetHint.test(lines[i + 1] || '') ? i + 2 : i + 1
      const exact = figures((lines[next] || '').replace(/\s/g, ''), true, 'tokens')
      if (exact?.unit === 'tokens' && exact.total !== undefined) {
        data = exact
        if (next === i + 2) Object.assign(data, timestamp(lines[i + 1]))
        i = next
      }
    }
    const row: Balance = {
      name,
      source,
      plan: [section, title || (!section ? '额度' : '')].filter(Boolean).join(' · '),
      at,
      origin: 'native',
      displayOnly: true,
      ...data,
      expires: expiry,
      ...(section === trialCard && expiresLabel && !expiry ? { expiresLabel } : {}),
      ...detail,
    }
    for (let j = 0; j < 2; j++) {
      const label = lines[i + 1] || ''
      const split =
        /^(?:到期时间|到期|有效期至|有效至|截止时间|下次重置|额度重置|重置时间|重置):?$/.test(label)
      const time = timestamp(split ? label + ' ' + (lines[i + 2] || '') : label)
      if (!time) break
      Object.assign(row, time)
      i += split ? 2 : 1
    }
    rows.push(row)
    // Bare dates after the individual bars do not say whether they are resets or expirations.
    if (section === trialCard && bucket) {
      const next = lines[i + 1] || ''
      if (monthDay(next) || (title === '5 小时' && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(next))) i++
    }
    if (!bucket && !trial) {
      remaining = today = false
      source = '未知'
      section = ''
      expiry = undefined
    }
  }
  return rows
}
