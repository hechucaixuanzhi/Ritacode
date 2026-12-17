import { createHash } from 'node:crypto'
import type { BotRoom, BotRound, Thread, Item } from './types.ts'
import type { Store } from './store.ts'

// Offline execution can finish while the desktop still owns an older copy of
// the conversation. Import only the suffixes, after the old writer has exited.
export const resultKey = 'pendingRoomResultV1'
export const appendKey = 'pendingRoomAppendV1'
export type RoomResult = {
  roomId: string
  before: string
  round: BotRound
  additions: { id: string; at: number; items: Item[]; session: string; load: boolean; model: string }[]
}
export function roomRevision(room: BotRoom, members: Thread[]) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        room.id,
        room.members,
        room.rounds,
        members.map((t) => [t.id, t.name, t.roomId, t.cwd, t.origin, t.session, t.model, t.items]),
      ]),
    )
    .digest('hex')
}
function merge(store: Store, result: RoomResult, append: boolean) {
  const rooms = store.get<BotRoom[]>('botRooms', [])
  const room = rooms.find((x) => x.id === result.roomId)
  const old = room?.rounds.at(-1)
  if (!room || room.archived || !old || old.state === '执行中') return false
  const next = result.round
  if (append) {
    const ids = new Set(room.members.map((x) => x.id))
    if (
      !Number.isSafeInteger(next.at) ||
      next.at <= old.at ||
      !['完成', '失败'].includes(next.state) ||
      typeof next.task !== 'string' ||
      !next.task.trim() ||
      !ids.size ||
      ids.size !== room.members.length ||
      next.steps.length !== ids.size ||
      !next.steps.every((step) => ids.delete(step.id)) ||
      !next.steps.every((step) => ['完成', '失败', '已跳过'].includes(step.state)) ||
      (next.state === '失败') !== next.steps.some((step) => step.state === '失败')
    )
      return false
  } else if (
    !['已停止', '已暂停', '失败'].includes(old.state) ||
    next.at !== old.at ||
    next.task !== old.task ||
    !['完成', '失败', '已停止', '已暂停'].includes(next.state) ||
    next.steps.length !== old.steps.length ||
    next.steps.some((x, i) => x.id !== old.steps[i].id)
  )
    return false
  const members = room.members.map((m) => {
    const row = store.db.prepare('SELECT data FROM sessions WHERE id=?').get(m.id)
    return row ? (JSON.parse(String(row.data)) as Thread) : undefined
  })
  if (
    !members.every(
      (t, i): t is Thread =>
        !!t && t.id === room.members[i].id && !t.busy && !t.archived && t.roomId === room.id,
    ) ||
    roomRevision(room, members) !== result.before
  )
    return false
  const seen = new Set<string>()
  const byId = new Map(members.map((t) => [t.id, t]))
  // Only new transcript ranges belong to an appended round. In contrast, a
  // continuation may span a partial answer already present in the old round.
  const starts = new Map(members.map((t) => [t.id, t.items.length]))
  const offsets = new Map(starts)
  for (const part of result.additions) {
    const t = byId.get(part.id)
    if (!t || seen.has(part.id) || !Array.isArray(part.items)) return false
    seen.add(t.id)
    if (append && !part.items.length) continue
    if (
      part.at < t.at ||
      (append &&
        (!Number.isSafeInteger(part.at) ||
          !part.items.every(
            (i) =>
              typeof i.kind === 'string' && typeof i.value === 'string' && Number.isSafeInteger(i.at),
          )))
    )
      return false
    t.items = t.items.concat(part.items)
    t.at = part.at
    // An appended round ran in a different process. Its connection handles
    // cannot replace the user's desktop sessions, even for active participants.
    if (!append) {
      t.session = part.session
      t.load = part.load
      t.model = part.model
    }
  }
  function range(id: string, from: number, end?: number) {
    const t = byId.get(id)
    if (!t || !Number.isSafeInteger(from) || from < 0 || from > t.items.length) return false
    if (end !== undefined && (!Number.isSafeInteger(end) || end < from || end > t.items.length))
      return false
    if (!append) return true
    // Failed attempts and later roles may legitimately share one actor. Only
    // non-empty ranges consume offsets; unstarted skipped roles have none.
    if (end === undefined || end === from) return from >= starts.get(id)!
    if (from < offsets.get(id)!) return false
    offsets.set(id, end)
    return true
  }
  for (const step of next.steps) {
    for (const a of step.attempts || []) {
      if (!Number.isSafeInteger(a.end) || !range(a.id, a.from, a.end)) return false
    }
    if (append && step.state !== '已跳过' && step.end === undefined) return false
    if (append && step.state === '完成' && step.end === step.from) return false
    if (!range(step.actorId ?? step.id, step.from, step.end)) return false
  }
  for (const t of members)
    if (seen.has(t.id) && (!append || t.items.length > starts.get(t.id)!)) store.save(t)
  if (append) room.rounds.push(next)
  else room.rounds[room.rounds.length - 1] = next
  store.set('botRooms', rooms)
  return true
}
function importOne(store: Store, key: string) {
  if (!store.db.prepare('SELECT 1 FROM settings WHERE k=?').get(key)) return false
  store.db.exec('BEGIN IMMEDIATE')
  try {
    const append = key === appendKey
    const pending = store.get<RoomResult | RoomResult[] | null>(key, null)
    // Recheck each revision against the prior append in this same transaction.
    // A stale tail must leave the whole batch available for recovery.
    const batch = Array.isArray(pending) ? pending : pending ? [pending] : []
    if (
      !batch.length ||
      (!append && batch.length !== 1) ||
      (append && store.db.prepare('SELECT 1 FROM settings WHERE k=?').get(resultKey)) ||
      !batch.every((result) => result.roomId === batch[0].roomId && merge(store, result, append))
    ) {
      store.db.exec('ROLLBACK')
      return false
    }
    store.db.prepare('DELETE FROM settings WHERE k=?').run(key)
    store.db.exec('COMMIT')
    return true
  } catch {
    store.db.exec('ROLLBACK')
    return false
  }
}
export function importRoomResult(store: Store) {
  // Resolve the old checkpoint first. Keep it committed even when the new
  // round conflicts, and never consume an append ahead of a pending result.
  const resumed = importOne(store, resultKey)
  return importOne(store, appendKey) || resumed
}
