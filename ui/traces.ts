import type { Item } from '../src/types.ts'

// Old room steps refer to absolute item offsets. Compact their view only.
export function compactHistory(items: Item[]) {
  const result: Item[] = []
  const oldCalls = new Map<string, Item>()
  for (const item of items) {
    if (item.kind === 'user') oldCalls.clear()
    if (item.kind !== 'tool' || item.toolId) {
      result.push(item)
      continue
    }
    const match = item.value.match(/^(call_[\w-]+|[a-f0-9]{8}-[a-f0-9-]{27})(?: · (.+))?$/i)
    if (!match) {
      result.push(item)
      continue
    }
    const [, id, status] = match
    const key = (item.agent || '') + ':' + id
    let row = oldCalls.get(key)
    if (!row) {
      row = { ...item, toolId: id, value: '工具调用', detail: id, updates: 0 }
      oldCalls.set(key, row)
      result.push(row)
    }
    row.updates = (row.updates || 0) + 1
    if (status) row.value = '工具调用 · ' + status
    if (item.detail && item.detail !== '{}' && !row.detail?.includes(item.detail))
      row.detail = (row.detail + '\n' + item.detail).slice(0, 48000)
    row.at = item.at
    if (status === 'completed' || status === 'failed') oldCalls.delete(key)
  }
  return result
}

export function toolTitle(v: Item) {
  if (v.kind !== 'tool') return v.value
  const label = v.value
    .replace(/ · in_progress$/, ' · 执行中')
    .replace(/ · completed$/, ' · 已完成')
    .replace(/ · failed$/, ' · 失败')
    .replace(/ · pending$/, ' · 准备中')
  return label + ((v.updates || 0) > 1 ? ' · ' + v.updates + ' 次更新' : '')
}
