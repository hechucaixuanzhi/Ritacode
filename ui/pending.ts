import type { Name, ThreadView } from '../src/types.ts'

export type PendingRequest = {
  id: string
  name: Name
  model?: string
  text: string
  relay: boolean
  checked?: 'checking' | true
}

type Decision =
  | { kind: 'wait' }
  | { kind: 'refresh' }
  | { kind: 'cancel'; reason: string }
  | { kind: 'send' | 'relay'; item: ThreadView }

export function resolvePending(
  request: PendingRequest,
  {
    item,
    focus,
    visible,
    draft,
  }: {
    item?: ThreadView
    focus: string
    visible: boolean
    draft?: string
  },
): Decision {
  if (focus !== request.id) return { kind: 'cancel', reason: '已切换会话，未发送的内容保留在原会话。' }
  if (!item || item.id !== request.id || item.archived || item.name !== request.name)
    return { kind: 'cancel', reason: '会话或应用已变化，本次未发送。' }
  if ((draft ?? '') !== request.text || (!request.relay && !request.text.trim()))
    return { kind: 'cancel', reason: '草稿已更改，请确认后发送。' }
  if (item.busy)
    return item.state === '连接中' || item.state === '切换中'
      ? { kind: 'wait' }
      : { kind: 'cancel', reason: '已有任务在执行，本次未发送。' }
  if (!item.online && item.state === '已断开' && request.checked !== true)
    return request.checked === 'checking' ? { kind: 'wait' } : { kind: 'refresh' }
  if (!item.online) return { kind: 'cancel', reason: '连接未成功，已保留草稿。' }
  if (
    (request.model && request.model !== item.model) ||
    (item.models.length && !item.models.some((m) => m.id === item.model))
  )
    return { kind: 'cancel', reason: '原模型不可用，请选择模型后发送。' }
  if (!visible) return { kind: 'wait' }
  return { kind: request.relay ? 'relay' : 'send', item }
}
