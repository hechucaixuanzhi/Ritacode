import type { CallRecord } from './budget.ts'
import type { Thread } from './types.ts'

const windowMs = 5 * 60_000

// BudgetBook supplies newest-first call records. A transport handshake is not
// a successful reply. Only the same isolated route can trip or clear this rule.
export function mimoCoolingDown(
  calls: readonly CallRecord[],
  t: Pick<Thread, 'name' | 'model' | 'isolated'>,
  source: string,
  now = Date.now(),
) {
  if (t.name !== 'MiMo Code' || t.isolated !== true || !t.model || !source || source === '未知')
    return false
  let latest: number | undefined
  for (const c of calls) {
    if (c.name !== t.name || c.model !== t.model || c.source !== source || c.isolated === false) continue
    // Old records lack the isolation flag. Missing usage does not mean zero.
    if (c.isolated !== true || c.state !== '空回复' || c.tokens !== 0 || !c.end) return false
    if (latest !== undefined) return c.end <= latest && latest - c.end < windowMs
    if (c.end > now || now - c.end >= windowMs) return false
    latest = c.end
  }
  return false
}
