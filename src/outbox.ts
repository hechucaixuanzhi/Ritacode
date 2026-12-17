import { randomUUID } from 'node:crypto'
import { clean } from './acp.ts'
import { rememberCommand } from './memorySpec.ts'
import { autoJob, type OutboxEntry, type OutboxState, type QueueAction, type Thread } from './types.ts'
import type { Service } from './service.ts'

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason)
}
function task(text: string) {
  check(typeof text === 'string' && text.trim() && text.length <= 60000, '请输入不超过 6 万字符的任务')
  check(!rememberCommand(text), '记忆指令请单独执行')
  return clean(text.trim(), 60000)
}

// A queued turn belongs to a logical conversation, never to a particular native PID.
// The persisted queue has no authority to send on startup.
export class Outbox {
  private lists = new Map<string, OutboxState>()
  private active = new Map<string, symbol>()
  constructor(private s: Service) {
    for (const [id, q] of Object.entries(s.db.get<Record<string, OutboxState>>('outbox', {}))) {
      if (q.entries?.length) this.lists.set(id, { entries: q.entries, held: '应用已重启，确认后继续' })
    }
  }
  view() {
    return Object.fromEntries(this.lists)
  }
  private save() {
    if (this.s.closed) return
    this.s.db.set('outbox', this.view())
    this.s.changed()
  }
  remove(id: string) {
    this.active.delete(id)
    if (this.lists.delete(id)) this.save()
  }
  hold(id: string, reason = '队列已暂停') {
    const q = this.lists.get(id)
    if (!q) return
    this.active.delete(id)
    q.preparing = false
    q.held = reason
    this.save()
  }
  finish(id: string, ok: boolean) {
    if (this.s.closed || !this.lists.has(id)) return
    if (!ok) return this.hold(id, '上一项未完成，队列已暂停')
    this.schedule(id)
  }
  private schedule(id: string) {
    setImmediate(() => {
      if (!this.s.closed) void this.dispatch(id)
    })
  }
  action(p: QueueAction) {
    const id = p.id
    const room = this.s.rooms.list.find((r) => r.id === id)
    const single = room ? undefined : this.s.thread(id)
    check(!single?.roomId && !single?.archived && !room?.archived, '请在未归档的会话内管理队列')
    const q: OutboxState = this.lists.get(id) || { entries: [] }
    if (p.op === 'enqueue') {
      check(q.entries.length < 20, '最多排队 20 条消息')
      const targets = p.targets
      check(
        Array.isArray(targets) &&
          (targets.length > 0 || !!room) &&
          targets.length <= (room?.members.length || 1) &&
          new Set(targets.map((x) => x?.name)).size === targets.length,
        '请核对队列中的助手',
      )
      const requested = targets.map(({ name, model, unavailable }) => {
        check(
          this.s.adapter(name).cmd && typeof model === 'string' && model.length <= 2048,
          '请核对应用和模型',
        )
        if (room)
          check(
            room.members.some((m) => this.s.thread(m.id).name === name),
            '请从当前群成员中选择',
          )
        return { name, model, ...(unavailable === true ? { unavailable: true } : {}) }
      })
      if (
        !q.entries.length &&
        (single?.checkpoint || ['已停止', '失败', '已暂停'].includes(room?.rounds.at(-1)?.state || ''))
      )
        q.held = '任务已中断，队列等待手动继续'
      q.entries.push({ key: randomUUID(), text: task(p.text), targets: requested })
      this.lists.set(id, q)
    } else if (p.kind === 'hold') return this.hold(id)
    else if (p.kind === 'resume') {
      check(q.entries.length && !q.preparing, '队列为空或正在派发')
      delete q.held
    } else {
      const index = q.entries.findIndex((x) => x.key === p.key)
      check(index >= 0 && !q.preparing, '消息已派发或正在准备')
      if (p.kind === 'edit') q.entries[index].text = task(p.text || '')
      else if (p.kind === 'first') q.entries.unshift(...q.entries.splice(index, 1))
      else if (p.kind === 'remove') q.entries.splice(index, 1)
      else throw Error('无效的队列操作')
      if (!q.entries.length) this.lists.delete(id)
    }
    this.save()
    this.schedule(id)
    return true
  }
  private async dispatch(id: string) {
    const q = this.lists.get(id)
    if (!q?.entries.length || q.held || this.active.has(id) || this.s.closed || this.s.inFlight(id))
      return
    const token = Symbol()
    this.active.set(id, token)
    q.preparing = true
    this.save()
    const entry = q.entries[0]
    const pending = () => {
      check(
        !this.s.closed && !q.held && this.active.get(id) === token && q.entries[0] === entry,
        '队列已暂停',
      )
    }
    // Consume before submitting, so a crash in the native call never replays it.
    const accept = () => {
      pending()
      q.entries.shift()
      this.active.delete(id)
      q.preparing = false
      if (!q.entries.length) this.lists.delete(id)
      this.save()
    }
    try {
      const sync = this.s.refreshForDispatch(
        entry.targets.length === 1 ? entry.targets[0].name : undefined,
      )
      if (sync) await sync
      pending()
      const room = this.s.rooms.list.find((r) => r.id === id)
      if (room) {
        check(!room.archived, '群聊已归档')
        if (!entry.targets.length) {
          this.s.rooms.action({ kind: 'task', id, task: entry.text, target: 'all', choices: [] })
          accept()
          return
        }
        const orderedMembers = () => {
          const selected = room.members
            .map((m) => this.s.thread(m.id))
            .filter((t) => entry.targets.some((x) => x.name === t.name))
          check(
            selected.length === entry.targets.length &&
              selected.every((t, i) => t.name === entry.targets[i].name),
            '群成员或顺序已变化，请重新选择',
          )
          return selected
        }
        const selected = orderedMembers()
        const allowOffline =
          room.autoTakeover !== false &&
          selected.length === room.members.length &&
          selected.length > 1 &&
          selected.some((t) => t.online && !t.busy)
        for (const [i, m] of selected.entries()) {
          pending()
          const target = entry.targets[i]
          if (allowOffline && !m.busy && (!m.online || target.unavailable)) continue
          await this.model(m, target)
        }
        pending()
        // An earlier member may have changed while another model was loading.
        // Offline recovery also uses the current model, not the queued one.
        const members = orderedMembers()
        for (const [i, t] of members.entries()) {
          const { model } = entry.targets[i]
          check(
            !model || t.model === model,
            t.name + ' 未切换到排队时指定的模型 ' + model + '，队列已暂停，请核对连接后继续',
          )
        }
        this.s.rooms.action({
          kind: 'task',
          id,
          task: entry.text,
          target:
            members.length === 1
              ? members[0].id
              : members.length === room.members.length
                ? 'all'
                : 'online',
          choices: members.map((t, i) => ({
            ...this.job(t),
            ...(allowOffline && entry.targets[i].unavailable ? { unavailable: true } : {}),
          })),
        })
        accept()
      } else {
        const t = this.s.thread(id),
          target = entry.targets[0]
        check(!t.roomId && !t.archived, '会话不可用')
        if (!t.online || t.name !== target.name || t.autoRoute)
          await this.s.action({ op: 'switch', id, name: target.name })
        pending()
        const current = this.s.thread(id)
        await this.model(current, target)
        pending()
        await this.s.action(
          { op: 'send', parallel: false, jobs: [{ ...this.job(current), text: entry.text }] },
          accept,
        )
      }
    } catch (e: any) {
      if (!this.s.closed && this.active.get(id) === token)
        this.hold(id, clean(e.message, 180) || '未能派发，请检查连接')
    }
  }
  private job(t: Thread) {
    return autoJob(
      t,
      this.s.snapshot().agents.find((a) => a.name === t.name)!,
      this.s.prefs,
    )
  }
  private async model(t: Thread, target: OutboxEntry['targets'][number]) {
    check(t.name === target.name && t.online && !t.busy, '请重连 ' + target.name + ' 后继续队列')
    if (target.model && target.model !== t.model)
      await this.s.action({ op: 'model', id: t.id, value: target.model })
    check(!target.model || t.model === target.model, '模型切换失败，请核对队列')
  }
}
