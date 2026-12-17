import { VoiceButton } from './voice.tsx'
import { SlashInput, type SlashHandle, type SlashAction } from './commands.tsx'
import React, { useState, useRef, useEffect, type ReactNode } from 'react'
import { Problem } from './problem.tsx'
import { modelCaption } from './session.tsx'
import {
  UsersRound,
  FolderOpen,
  ArrowUp,
  Check,
  LoaderCircle,
  Archive,
  Trash2,
  Link2Off,
  ChevronDown,
  Paperclip,
  Pause,
  Square,
  Play,
  SkipForward,
  ListPlus,
  RefreshCw,
  MessageSquarePlus,
} from 'lucide-react'
import {
  priorities,
  autoJob,
  billing,
  type Snapshot,
  type BotRoom,
  type BotRound,
  type BotStep,
  type RoomCommand,
  type ThreadView,
} from '../src/types.ts'
import { AccessControl } from './access.tsx'
import { QueueBar } from './queue.tsx'
import './roomMembers.css'
import type { AccessMode } from '../src/types.ts'
import { rememberCommand } from '../src/memorySpec.ts'
import { Avatar, Message, Messages, Transcript, Approvals, Modal, type Act } from './chatParts.tsx'

function elapsed(ms: number) {
  const secs = Math.max(0, Math.floor(ms / 1000))
  return secs >= 60
    ? Math.floor(secs / 60) + '分' + String(secs % 60).padStart(2, '0') + '秒'
    : secs + '秒'
}
function StageTime({ start }: { start: number }) {
  const [now, tick] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <small className="stage-clock" role="timer" title="当前成员本次执行用时">
      {elapsed(now - start)}
    </small>
  )
}

function failureMessage(t: ThreadView) {
  const last = t.items.at(-1)
  return t.state === '失败' && last?.kind === 'note' ? last.value : t.state
}

function isolationFailure(t: ThreadView) {
  return !t.online && t.state === '失败' && failureMessage(t).includes('工作目录隔离')
}

function reassigned(step: BotStep) {
  return !!step.actorId && step.actorId !== step.id
}

export function queuedMember(t: ThreadView, model: string, unavailable: boolean) {
  // A network outage can end before the queue runs. Preserve the requested
  // model but derive connectivity at dispatch; keep other unavailability.
  return { name: t.name, model, ...(unavailable && t.online ? { unavailable: true } : {}) }
}

function memberChoice(t: ThreadView, s: Snapshot, unavailable: boolean, model = t.model) {
  const job = autoJob(
    { ...t, model },
    s.agents.find((a) => a.name === t.name)!,
    s.prefs,
  )
  return unavailable ? { ...job, unavailable: true } : job
}

export function CreateRoom({
  s,
  cwd,
  act,
  open,
  skipMemory = false,
  close,
  feedback,
}: {
  s: Snapshot
  cwd: string
  act: Act
  open: (id: string) => void
  skipMemory?: boolean
  close: () => void
  feedback: ReactNode
}) {
  const [title, setTitle] = useState(''),
    [dir, setDir] = useState(cwd),
    [access, setAccess] = useState<AccessMode>('auto'),
    [isolated, setIsolated] = useState(true),
    [saving, setSaving] = useState(false)
  const blocked = saving || !dir
  async function create() {
    if (blocked) return
    setSaving(true)
    const id = await act({
      op: 'room',
      command: {
        kind: 'create',
        managed: true,
        title,
        cwd: dir,
        members: [],
        skipMemory,
        access,
        isolated,
        autoTakeover: true,
      },
    })
    setSaving(false)
    if (id) open(id)
  }
  return (
    <Modal title="新建 Bot 群" close={close}>
      <div className="room-create">
        <input
          placeholder="群名称（可选）"
          value={title}
          aria-label="群名称"
          maxLength={48}
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className="row">
          <button
            onClick={async () => {
              const path = await act({ op: 'pickDir' })
              if (path && path !== dir) {
                setDir(path)
                setAccess('auto')
                setIsolated(true)
              }
            }}
          >
            <FolderOpen />
            工作目录
          </button>
          <code className="grow" title={dir}>
            {dir}
          </code>
          <AccessControl
            key={dir}
            group
            managed
            mode={access}
            isolated={isolated}
            disabled={saving}
            onChange={(mode, protect) => {
              setAccess(mode)
              setIsolated(protect)
            }}
          />
        </div>
        <p>SOTA 自动拆解、派单和复审。任务与结果会在参与的应用之间共享。</p>
        {feedback}
        <div className="end">
          <button onClick={close}>取消</button>
          <button className="primary" disabled={blocked} onClick={create}>
            创建群聊
          </button>
        </div>
      </div>
    </Modal>
  )
}

function RoomResume({
  round,
  members,
  room,
  s,
  act,
  issue,
  lock,
  sending,
}: {
  round: BotRound
  members: ThreadView[]
  room: BotRoom
  s: Snapshot
  act: Act
  issue: (t: ThreadView) => string
  lock: (v: boolean) => void
  sending: boolean
}) {
  const [start, select] = useState('')
  const [expanded, expand] = useState(false)
  const [note, write] = useState(round.note || '')
  // Keep the original order, even if the user has reordered the group since stopping.
  // Legacy stopped rounds mark all subsequent, unstarted members as 已跳过.
  const remaining = round.steps
    .filter((step) => step.state !== '完成' && !step.skipped)
    .map((step) => members.find((t) => t.id === step.id)!)
  if (!remaining.length) return null
  const offset = Math.max(
    0,
    remaining.findIndex((t) => t.id === start),
  )
  const next = remaining.slice(offset)
  const canTransfer =
    room.autoTakeover !== false &&
    round.steps.length > 1 &&
    (next.some((t) => !issue(t)) ||
      round.steps.some(
        (step) =>
          step.state === '完成' && !issue(members.find((t) => t.id === (step.actorId ?? step.id))!),
      ))
  const blocked = next.find(isolationFailure) ?? (canTransfer ? undefined : next.find((t) => issue(t)))
  const busy = members.some((t) => t.busy)
  const reconnect = next.some((t) => !t.online)
  const conflict = next.some((t) => t.sharedDirectory)
  const hint = busy
    ? '正在连接成员…'
    : blocked
      ? blocked.name + ' · ' + issue(blocked)
      : conflict
        ? '同一目录有其他任务，请等待结束'
        : ''
  const resume = async () => {
    if (sending || hint) return
    lock(true)
    try {
      await act({
        op: 'room',
        command: {
          kind: 'resume',
          id: room.id,
          from: next[0].id,
          note: note.trim(),
          choices: next.map((t) => memberChoice(t, s, canTransfer && !!issue(t))),
        },
      })
    } finally {
      lock(false)
    }
  }
  return (
    <div className="room-stage room-resume">
      <div className="room-stage-line">
        <span className="room-stage-state">{round.state === '失败' ? '接力中断' : round.state}</span>
        <label className="room-route" title="选择从哪位成员继续，保留已完成的工作">
          <select
            aria-label="接力起点"
            value={next[0].id}
            disabled={sending}
            onChange={(e) => select(e.target.value)}
          >
            {remaining.map((t) => (
              <option key={t.id} value={t.id}>
                从 {t.name} 继续
              </option>
            ))}
          </select>
          <ChevronDown />
        </label>
        <span className="grow" />
        <button
          className="plain"
          aria-label="补充说明"
          title="为接下来的成员补充说明"
          aria-expanded={expanded}
          disabled={sending}
          onClick={() => expand(!expanded)}
        >
          <MessageSquarePlus />
          <span>{note.trim() ? '已补充' : '补充说明'}</span>
        </button>
        {round.state === '已暂停' && (
          <button
            className="plain danger"
            aria-label="终止本轮"
            title="停止接力，并断开本轮已经执行过的成员"
            disabled={sending}
            onClick={() => void act({ op: 'room', command: { kind: 'stop', id: room.id } })}
          >
            <Square />
          </button>
        )}
        {reconnect && (
          <button
            className="plain"
            disabled={busy || sending}
            title="重新连接离线成员，不会发送任务"
            onClick={() => void act({ op: 'room', command: { kind: 'connect', id: room.id } })}
          >
            <RefreshCw />
            重连成员
          </button>
        )}
        <button
          className="room-go"
          onClick={resume}
          disabled={sending || !!hint}
          title={hint || next.map((t) => t.name).join(' → ')}
        >
          <Play />
          继续接力
        </button>
      </div>
      {expanded && (
        <textarea
          aria-label="接力补充说明"
          placeholder="例如：已有 index.html，先检查现有成果，不要重做。"
          rows={2}
          value={note}
          maxLength={2000}
          disabled={sending}
          autoFocus
          onChange={(e) => write(e.target.value)}
        />
      )}
      <small role="status">
        {hint ? hint + '。' : ''}
        {offset > 0
          ? '将跳过 ' +
            remaining
              .slice(0, offset)
              .map((t) => t.name)
              .join('、') +
            '。'
          : ''}
        保留已有回复和文件，继续 {next.length} 项分工。{canTransfer && !hint && '失败时尝试自动接手。'}
      </small>
    </div>
  )
}

function ManagedResume({
  room,
  last,
  act,
  sending,
  lock,
}: {
  room: BotRoom
  last: BotRound
  act: Act
  sending: boolean
  lock: (v: boolean) => void
}) {
  const [expand, show] = useState(false)
  const [note, write] = useState('')
  async function resume() {
    lock(true)
    try {
      await act({ op: 'room', command: { kind: 'resume', id: room.id, note: note.trim(), choices: [] } })
    } finally {
      lock(false)
    }
  }
  return (
    <div className="room-stage room-resume">
      <div className="room-stage-line">
        <span className="room-stage-state">{last.state === '失败' ? '任务中断' : last.state}</span>
        <span className="grow" />
        <button
          className="plain"
          aria-label="补充说明"
          aria-expanded={expand}
          disabled={sending}
          title="继续前补充说明"
          onClick={() => show(!expand)}
        >
          <MessageSquarePlus />
        </button>
        {last.state === '已暂停' && (
          <button
            className="plain danger"
            aria-label="终止本轮"
            disabled={sending}
            onClick={() => void act({ op: 'room', command: { kind: 'stop', id: room.id } })}
          >
            <Square />
          </button>
        )}
        <button className="room-go" disabled={sending} onClick={resume}>
          <Play />
          继续任务
        </button>
      </div>
      {expand && (
        <textarea
          aria-label="接力补充说明"
          rows={2}
          value={note}
          placeholder="补充说明（可选）"
          maxLength={2000}
          onChange={(e) => write(e.target.value)}
        />
      )}
    </div>
  )
}

function StepReport({
  step,
  room,
  s,
  act,
  quote,
  managed,
}: {
  step: BotStep
  room: BotRoom
  s: Snapshot
  act: Act
  quote?: (text: string) => void
  managed?: boolean
}) {
  const thread = (id: string) => s.threads.find((t) => t.id === id)
  const t = thread(step.actorId ?? step.id)
  if (!t) return null
  const hidden =
    step.state === '等待中' ||
    (step.state === '已跳过' && (!step.skipped || (step.end ?? step.from) <= step.from))
  if (hidden && !step.attempts?.length) return null
  const a = s.agents.find((a) => a.name === t.name)
  const items = t.items.slice(step.from, step.end).filter((x) => x.kind !== 'user')
  const active = step.state === '执行中'
  const id =
    step.model || items.findLast((x) => x.kind === 'answer' && x.model)?.model || (active ? t.model : '')
  const m = t.models.find((m) => m.id === id)
  const role = step.role || room.members.find((x) => x.id === step.id)?.role || '执行'
  const duty = (reassigned(step) ? '接手 ' + (thread(step.id)?.name || '原成员') + ' · ' : '') + role
  const elapsedLabel =
    step.startedAt && step.finishedAt ? ' · ' + elapsed(step.finishedAt - step.startedAt) : ''
  const logs = items.filter((x) => x.kind !== 'answer' && x.kind !== 'usage')
  // Never print the controller's machine-readable plan as the chat reply.
  const controlled = managed && step.tier === 'SOTA'
  const answer = step.summary
    ? [
        {
          kind: 'answer' as const,
          value: step.summary,
          agent: t.name,
          model: id,
          at: step.finishedAt || step.startedAt || t.at,
        },
      ]
    : controlled
      ? []
      : items.filter((x) => x.kind === 'answer' || x.kind === 'usage')
  const hasAnswer = answer.some((v) => v.kind === 'answer' && v.value.trim())
  const visibleName = a && m ? modelCaption(a, m) : id || t.name
  return (
    <section className="bot-turn">
      <details className="step-info">
        <summary
          aria-label={t.name + ' · ' + visibleName + ' · 任务详情'}
          title={t.name + ' · 查看任务详情'}
        >
          {a && <Avatar a={a} />}
          <b title={id || t.name}>{visibleName}</b>
          {active && <LoaderCircle className="spin" />}
        </summary>
        <div className="step-history">
          <span>{[t.name, step.tier, duty, step.state + elapsedLabel].filter(Boolean).join(' · ')}</span>
          {active && step.startedAt && <StageTime key={step.startedAt} start={step.startedAt} />}
          {step.attempts?.map((attempt, index) => {
            const previous = thread(attempt.id)
            if (!previous) return null
            const prefix = previous.name + ' · '
            const reason = attempt.reason.startsWith(prefix)
              ? attempt.reason.slice(prefix.length)
              : attempt.reason
            const history = previous.items
              .slice(attempt.from, attempt.end)
              .filter(
                (x) =>
                  x.kind !== 'user' &&
                  !(x.kind === 'note' && (x.value === reason || x.value === attempt.reason)),
              )
            return (
              <details key={index} className="room-attempt">
                <summary>
                  <b>
                    {previous.name} {reason === '上次接手未完成' ? '接手中断' : '失败'}
                  </b>
                  <span>{reason}</span>
                </summary>
                <Messages items={history} onQuote={quote} />
              </details>
            )
          })}
          <Messages items={logs} />
        </div>
      </details>
      {!hidden &&
        hasAnswer &&
        (step.node === '$lead' && (step.summary?.length || 0) > 160 ? (
          <details className="plan-summary">
            <summary>
              已拆分为 {step.summary!.split('\n').filter((line) => /^(快速|模块) · /.test(line)).length}{' '}
              步 · 查看分工
            </summary>
            <Messages items={answer} onQuote={quote} />
          </details>
        ) : (
          <Messages items={answer} onQuote={quote} />
        ))}
      {!!step.runtimeChecks?.length && (
        <details className="plan-summary">
          <summary>本地验收记录 · {step.runtimeChecks.length}</summary>
          {step.runtimeChecks.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </details>
      )}
      {step.error && (
        <div className="step-failure">
          <Problem text={step.error} />
        </div>
      )}
      {active && !hasAnswer && !t.asks.length && (
        <small className="step-progress">{controlled ? '正在分析…' : '正在执行…'}</small>
      )}
      {active && <Approvals t={t} act={act} />}
    </section>
  )
}

export function RoomChat({
  slashAction,
  room,
  s,
  act,
  leave,
  details = false,
  close = () => {},
  feedback,
  value,
  setValue,
  access,
}: {
  room: BotRoom
  s: Snapshot
  act: Act
  details?: boolean
  close?: () => void
  slashAction: SlashAction
  feedback?: ReactNode
  access?: ReactNode
  leave: () => void
  value: string
  setValue: (v: string) => void
}) {
  const [title, rename] = useState(room.title)
  const [deleting, remove] = useState(false)
  const [sending, lock] = useState(false)
  const [controlling, control] = useState(false)
  useEffect(() => {
    if (details) rename(room.title)
  }, [details, room.title])
  const slash = useRef<SlashHandle>(null)
  const [recording, setRecording] = useState(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const command = (command: RoomCommand) => act({ op: 'room', command })
  const member = (id: string) => s.threads.find((t) => t.id === id)
  const members = room.members.map((m) => member(m.id)).filter((t): t is ThreadView => !!t)
  const dir = members[0]?.cwd || s.threads.find((t) => t.roomId === room.id)?.cwd
  const busy = members.some((t) => t.busy)
  const last = room.rounds.at(-1)
  const running = last?.state === '执行中'
  const active = running ? last.steps.filter((step) => step.state === '执行中') : []
  const current = running ? last.steps.findIndex((step) => step.state === '执行中') : -1
  const worker = active[0] && member(active[0].actorId ?? active[0].id)
  const awaiting =
    active[0]?.startedAt &&
    worker &&
    !worker.items
      .slice(active[0].from)
      .some((v) => v.at >= active[0].startedAt! && ['answer', 'tool', 'diff'].includes(v.kind))
  const queueNext = running || !!s.outbox?.[room.id]?.entries.length
  const canResume =
    last &&
    !running &&
    last.state !== '完成' &&
    (last.managed || last.steps.some((step) => step.state !== '完成' && !step.skipped))
  const issue = (t: ThreadView) => {
    if (!t) return '成员已移除'
    if ((!queueNext && t.busy) || (!t.online && (queueNext || !t.reconnectable || t.state !== '已断开')))
      return failureMessage(t) || '未连接'
    const a = s.agents.find((a) => a.name === t.name)
    if (!a) return '此应用不可用'
    if (t.models.length && !t.models.some((m) => m.id === t.model)) return '当前模型不可用'
    if (!s.demo && a.auth === '需登录') return '需登录'
    const source = billing(a, t.model, s.prefs)
    if (!s.demo && source !== '原生默认' && !priorities.some((x) => x === source)) return source
    return ''
  }
  // Preserve explicit mentions. An unknown or unavailable recipient must never
  // silently become a task for the whole room.
  const raw = value.trim()
  const addressed = raw.startsWith('@')
  const recipient = addressed
    ? ['全群接力', '全群', ...members.map((t) => t.name)].find((name) => {
        const prefix = '@' + name.toLowerCase()
        return (
          raw.toLowerCase().startsWith(prefix) &&
          (!raw[prefix.length] || /[\s：:,，]/.test(raw[prefix.length]))
        )
      })
    : undefined
  const direct = recipient ? members.find((t) => t.name === recipient) : undefined
  const task = recipient ? raw.slice(recipient.length + 1).replace(/^[\s：:,，]+/, '') : raw
  const localCommand = rememberCommand(task)
  const hint =
    addressed && !recipient
      ? '请在 @ 后输入群成员全名和空格'
      : direct && room.access === 'auto'
        ? '无人值守由总控分工，请改用“只用 ' + direct.name + ' 执行”'
        : direct && issue(direct)
          ? direct.name + ' · ' + issue(direct)
          : ''
  const disabled = sending || !task || !!hint || (!!localCommand && (running || !dir))
  const submitTask = (task: string, target?: ThreadView) =>
    command({
      kind: 'task',
      id: room.id,
      target: target?.id || 'all',
      task,
      choices: target ? [memberChoice(target, s, false)] : [],
    })
  async function resend(round: BotRound, text: string) {
    if (sending || queueNext || room.archived) return false
    const named = !round.managed && !round.partial && round.steps.length === 1
    const target = named ? member(round.steps[0].id) : undefined
    if (named && (!target || issue(target))) return false
    lock(true)
    try {
      return !!(await submitTask(text, target))
    } finally {
      lock(false)
    }
  }
  async function submit() {
    if (disabled) return
    lock(true)
    try {
      const accepted =
        localCommand && dir
          ? await act({ op: 'remember', cwd: dir, text: task })
          : queueNext
            ? await act({
                op: 'enqueue',
                id: room.id,
                text: task,
                targets: direct ? [queuedMember(direct, direct.model, false)] : [],
              })
            : await submitTask(task, direct)
      if (accepted) setValue('')
    } finally {
      lock(false)
    }
  }
  function quote(text: string) {
    setValue((value ? value + '\n\n' : '') + text)
    requestAnimationFrame(() => {
      const field = composer.current
      field?.focus()
      field?.setSelectionRange(field.value.length, field.value.length)
    })
  }
  async function interrupt(kind: 'pause' | 'skip' | 'stop') {
    if (controlling) return
    control(true)
    try {
      if (kind === 'stop') await command({ kind, id: room.id })
      else await command({ kind, id: room.id, expected: last?.managed ? undefined : worker?.id })
    } finally {
      control(false)
    }
  }
  return (
    <div className="chat room-chat">
      {details && (
        <Modal title="群设置" close={close}>
          {feedback}
          <div className="room-config">
            {!room.archived && (
              <label className="row">
                <b>群名称</b>
                <input
                  className="grow"
                  aria-label="修改群名"
                  value={title}
                  disabled={running}
                  maxLength={48}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
            )}
            {!!room.preference?.choices.length && (
              <small className="group-preference">
                子任务{room.preference.mode === 'only' ? '只用' : '优先使用'}{' '}
                {room.preference.choices
                  .map((c) => [c.name, c.model].filter(Boolean).join(' · '))
                  .join('、')}
                。 在群里说“清除长期偏好”可恢复自动分配。
              </small>
            )}
            {dir && (
              <small className="group-directory" title={dir}>
                {dir}
              </small>
            )}
            <div className="row room-editor-actions">
              {!room.archived && members.some((t) => t.online) && (
                <button disabled={running} onClick={() => command({ kind: 'disconnect', id: room.id })}>
                  <Link2Off />
                  断开全部
                </button>
              )}
              <button
                disabled={running || busy}
                onClick={async () => {
                  if (await command({ kind: 'archive', id: room.id })) leave()
                }}
              >
                <Archive />
                {room.archived ? '取消归档' : '归档群聊'}
              </button>
              <button className="plain danger" disabled={running || busy} onClick={() => remove(true)}>
                <Trash2 />
                删除群聊
              </button>
              <span className="grow" />
              {!room.archived && (
                <button
                  className="primary"
                  disabled={running || busy || sending || !title.trim()}
                  onClick={async () => {
                    if (await act({ op: 'roomEdit', id: room.id, title, members: room.members })) close()
                  }}
                >
                  <Check />
                  保存
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
      <Transcript room revision={s} turns={room.rounds.length}>
        {!room.rounds.length && (
          <div className="blank">
            <UsersRound />
            <h3>给团队一个任务</h3>
            <p>SOTA 负责分工和复审。想优先用哪款应用，直接告诉它。</p>
          </div>
        )}
        {room.rounds.map((r, i) => {
          // Preserve the history of interrupted or failed attempts without
          // showing every reassignment as another full report in the feed.
          const lastByNode = new Map<string, BotStep>()
          if (r.managed) for (const step of r.steps) if (step.node) lastByNode.set(step.node, step)
          const past = r.steps.filter(
            (step) =>
              step.node &&
              lastByNode.has(step.node) &&
              lastByNode.get(step.node) !== step &&
              step.state !== '完成',
          )
          const names = r.steps.map((step) => member(step.actorId ?? step.id)?.name).filter(Boolean)
          return (
            <React.Fragment key={r.at + '-' + i}>
              <Message
                v={{
                  kind: 'user',
                  value: r.task,
                  at: r.at,
                  memoryLabels: r.steps.flatMap((step) => {
                    if (step.state === '等待中' || step.state === '已跳过') return []
                    return (
                      member(step.actorId ?? step.id)
                        ?.items.slice(step.from, step.end)
                        .filter((v) => v.kind === 'user' && v.memoryLabels)
                        .map((v) => v.memoryLabels) || []
                    )
                  })[0],
                  detail: names.join('、'),
                }}
                tag={
                  !r.managed && !r.partial && r.steps.length === 1 && names.length
                    ? '@' + names[0]
                    : undefined
                }
                destination={r.managed ? 'SOTA 自动分工' : names.join('、')}
                locked={sending || queueNext || busy}
                onEdit={room.archived ? undefined : (text) => resend(r, text)}
              />
              {r.resumedAt && r.note && (
                <div className="room-resumed">
                  <Play />
                  <span>{r.note}</span>
                </div>
              )}
              {past.length > 0 && (
                <details className="step-retries">
                  <summary>已重新派单 · {past.length} 次</summary>
                  {past.map((step, k) => (
                    <StepReport
                      key={step.id + '-' + k}
                      step={step}
                      s={s}
                      room={room}
                      act={act}
                      managed
                    />
                  ))}
                </details>
              )}
              {r.steps.map(
                (step, k) =>
                  !past.includes(step) && (
                    <StepReport
                      key={step.id + '-' + k}
                      step={step}
                      s={s}
                      room={room}
                      act={act}
                      managed={r.managed}
                      quote={room.archived || sending ? undefined : quote}
                    />
                  ),
              )}
              {r.reason && !r.steps.some((step) => step.error === r.reason) && (
                <div className="step-failure">
                  <Problem text={r.reason} />
                </div>
              )}
              {r.state !== '执行中' && (
                <details className="round-status">
                  <summary>{r.state}</summary>
                  {r.steps.filter((step) => step.state === '完成').length}/{r.steps.length} 完成回复
                  {r.steps.some((step) => step.skipped) &&
                    ' · 已跳过 ' + r.steps.filter((step) => step.skipped).length + ' 人'}
                  {r.steps.some(reassigned) && ' · ' + r.steps.filter(reassigned).length + ' 项已转交'}
                  {r.verification && ' · ' + r.verification}
                </details>
              )}
            </React.Fragment>
          )
        })}
      </Transcript>
      {room.archived ? (
        <div className="bottom">已归档，可在群设置中恢复。</div>
      ) : (
        <>
          {running && (
            <div className="room-stage">
              <div className="room-stage-line">
                <LoaderCircle className="spin" />
                <span className="room-active" role="status">
                  {last.managed && last.schedule?.revision
                    ? '第 ' + last.schedule.revision + ' 次返工 · '
                    : ''}
                  {active.length > 1
                    ? active.length + ' 项并行执行'
                    : worker
                      ? (last.managed ? '' : current + 1 + '/' + last.steps.length + ' · ') +
                        worker.name +
                        (worker.asks.length
                          ? ' 待审批'
                          : worker.state === '连接中'
                            ? ' 重连中'
                            : awaiting
                              ? ' 等待响应'
                              : ' 执行中')
                      : 'SOTA 正在准备任务…'}
                </span>
                <button
                  className="plain"
                  disabled={controlling}
                  onClick={() => void interrupt('pause')}
                  title="中断当前请求并保留进度"
                >
                  <Pause />
                  暂停
                </button>
                {!last.managed && worker && current < last.steps.length - 1 && (
                  <button
                    className="plain"
                    disabled={controlling}
                    title={'停止 ' + worker.name + ' 并交给下一位'}
                    onClick={() => void interrupt('skip')}
                  >
                    <SkipForward />
                    跳过
                  </button>
                )}
                <button
                  className="plain danger"
                  aria-label="终止本轮"
                  disabled={controlling}
                  title="停止接力，保留已有文件与进度"
                  onClick={() => void interrupt('stop')}
                >
                  <Square />
                  停止
                </button>
              </div>
            </div>
          )}
          {last &&
            canResume &&
            (last.managed ? (
              <ManagedResume
                key={last.at}
                room={room}
                last={last}
                act={act}
                lock={lock}
                sending={sending}
              />
            ) : (
              <RoomResume
                key={last.at}
                round={last}
                members={members}
                room={room}
                s={s}
                act={act}
                issue={issue}
                lock={lock}
                sending={sending}
              />
            ))}
          <QueueBar key={room.id} s={s} id={room.id} act={act} busy={running || busy} />
          {!localCommand && hint && (
            <small role="status" className="room-hint">
              <Problem text={hint} />
            </small>
          )}
          {!hint && direct && !direct.online && (
            <small role="status" className="room-hint">
              {direct.name} 已断线，发送时按原模型重连一次。
            </small>
          )}
          <div className="compose room-compose" data-queue={queueNext}>
            <SlashInput readOnly={recording} action={slashAction} choose={slash} roomState={s}
              ref={composer}
              aria-label="群任务"
              rows={1}
              autoFocus
              disabled={sending}
              value={value}
              update={setValue}
              placeholder={
                queueNext
                  ? '写下一条消息，Enter 排队'
                  : canResume
                    ? '发送新任务，或在上方继续原任务'
                    : '把任务交给团队，/ 查看命令'
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <div className="room-tools">
              <button
                aria-label="引用文件"
                className="plain"
                disabled={sending}
                title="引用文件路径"
                onClick={async () => {
                  const path = await act({ op: 'pickFile' })
                  if (typeof path === 'string' && path)
                    quote('引用文件 ' + JSON.stringify(path).replaceAll('\\\\', '\\') + ' ')
                }}
              >
                <Paperclip />
              </button>
              {access}
              <span className="grow" />
              <VoiceButton key={room.id} input={composer} lock={setRecording} update={setValue} disabled={sending} />
              <button className="primary" onMouseDown={e=>e.preventDefault()} onClick={()=>{if(!slash.current?.())void submit()}} disabled={recording || disabled}>
                {queueNext && !localCommand ? <ListPlus /> : <ArrowUp />}
                {localCommand ? localCommand.label : queueNext ? '排队' : '发送'}
              </button>
            </div>
          </div>
        </>
      )}
      {deleting && (
        <Modal title="删除群聊？" close={() => remove(false)}>
          <p>删除本机群记录和群成员会话，原应用历史不受影响。</p>
          <div className="end">
            <button onClick={() => remove(false)}>取消</button>
            <button
              className="danger"
              onClick={async () => {
                if (await command({ kind: 'delete', id: room.id })) leave()
              }}
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
