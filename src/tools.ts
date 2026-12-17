import { clean } from './acp.ts'
import type { Thread, Item } from './types.ts'

type Call = {
  item: Item
  label: string
  kind: string
  status: string
  detail: Record<string, string>
  diff?: Item
}
const runs = new WeakMap<Thread, Map<string, Call>>()
export function resetTools(t: Thread) {
  runs.delete(t)
}
export function interruptTools(t: Thread) {
  for (const call of runs.get(t)?.values() ?? []) {
    if (['pending', 'in_progress'].includes(call.status))
      call.item.value = call.item.value.replace(/ · (pending|in_progress)$/, ' · 跟踪已中断')
  }
  resetTools(t)
}
// Protocol status events are deltas, not new commands. Preserve the original row
// so approvals, file diffs and the room's saved transcript offsets remain intact.
export function updateTool(t: Thread, u: any, prefix = '') {
  if (!runs.has(t)) runs.set(t, new Map())
  const calls = runs.get(t)!
  const id = typeof u.toolCallId === 'string' ? clean(u.toolCallId, 256) : ''
  const chunks = Array.isArray(u.content) ? u.content : []
  const content = chunks.filter((x: any) => x?.type !== 'diff')
  let call = id ? calls.get(id) : undefined
  if (!call) {
    const item: Item = {
      kind: 'tool',
      agent: t.name,
      toolId: id || undefined,
      at: Date.now(),
      value: '工具调用',
    }
    call = { item, label: '', kind: '', status: '', detail: {} }
    if (id) calls.set(id, call)
    t.items.push(item)
  }
  const { item } = call
  item.updates = (item.updates || 0) + 1
  let changed = item.updates === 1
  for (const [key, val] of Object.entries({
    input: u.rawInput,
    locations: u.locations,
    output: u.rawOutput,
    content,
  })) {
    if (val == null || (Array.isArray(val) && !val.length)) continue
    const next = clean(JSON.stringify(val, null, 2), 14000)
    if (next && next !== call.detail[key]) {
      call.detail[key] = next
      changed = true
    }
  }
  if (u.title) call.label = clean(u.title, 320)
  if (u.kind) call.kind = clean(u.kind, 72)
  if (u.status) call.status = clean(u.status, 72)
  const label = prefix + [call.label || '工具调用', call.kind, call.status].filter(Boolean).join(' · ')
  if (item.value !== label) changed = true
  item.value = label
  if (changed)
    item.detail = clean(
      [id, ...Object.entries(call.detail).map(([k, v]) => k + ' · ' + v)].filter(Boolean).join('\n'),
    )
  for (const c of chunks)
    if (c?.type === 'diff') {
      const value = clean(c.path || '文件变化')
      const detail = clean(
        String(c.oldText || '')
          .split('\n')
          .map((x) => '- ' + x)
          .join('\n') +
          '\n' +
          String(c.newText || '')
            .split('\n')
            .map((x) => '+ ' + x)
            .join('\n'),
      )
      if (call.diff?.value === value && call.diff.detail === detail) continue
      call.diff = { kind: 'diff', agent: t.name, at: Date.now(), value, detail }
      t.items.push(call.diff)
      changed = true
    }
  return changed
}
