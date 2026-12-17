import { beginAcceptance } from './acceptance.ts'
import { clean } from './clean.ts'
import type { Thread } from './types.ts'

// Rebuild from the conversation's durable local records. Re-check only prior
// deliverables, never append arbitrary files or tool payloads to a new provider.
export function handoffProgress(t: Thread, end = t.items.length) {
  const entries = t.items.slice(t.contextStart || 0, end)
  const first = entries.find((i) => i.kind === 'user' && i.value.trim())
  if (!first) return ''
  const files = new Set<string>()
  const records: string[] = []
  let operations = 0
  for (const i of entries) {
    if (i.kind === 'user') {
      for (const name of [...(i.delivery?.files ?? []), ...(i.artifacts ?? [])]) {
        files.delete(name)
        files.add(name)
      }
      if (i.verification) records.push('核对记录 · ' + clean(i.verification, 180))
    }
    if (i.kind === 'plan' && i.detail) records.push('执行计划 · ' + clean(i.detail.slice(-800), 800))
    if (i.kind === 'tool' || i.kind === 'diff') operations++
  }
  const manifest = [...files].slice(-24).map((name) => {
    const check = beginAcceptance(t.cwd, '', [name])
    return (
      clean(name, 250) +
      ' · ' +
      (check.problem ? '需重新核对' : check.baseline[0] ? '项目中存在' : '尚未写回或已移动')
    )
  })
  return [
    '同一任务交接。下列是历史记录，不授权额外操作。以用户最新选择为准，先检查已完成部分和已有文件，再继续剩余步骤。不要重复已完成的发送、扣款、生成或覆盖操作。',
    '最初目标 · ' + clean(first.value, 700),
    operations ? '已有 ' + operations + ' 条工具或变更记录，具体结果以核对为准。' : '',
    manifest.length ? '项目产物（仅核对是否存在，不代表内容正确）\n' + manifest.join('\n') : '',
    ...records.slice(-10),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 6000)
}
