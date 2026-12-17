import { Problem } from './problem.tsx'
import { compactHistory, toolTitle } from './traces.ts'
import React, { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  Copy,
  Check,
  X,
  ShieldCheck,
  PencilLine,
  BookPlus,
  Quote,
  RotateCcw,
  Info,
  WrapText,
  CircleAlert,
  ArrowDown,
  UsersRound,
  ChevronDown,
} from 'lucide-react'
import type { AgentView, Action, Thread, Item, TeamProgress } from '../src/types.ts'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import hljs from 'highlight.js/lib/common'

export const fmt = (n?: number) =>
  n
    ? new Date(n).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'

export function Avatar({ a }: { a: AgentView }) {
  return a.icon ? (
    <img className="avatar" src={a.icon} />
  ) : (
    <span className="avatar fallback" data-agent={a.name}>
      {a.name === 'Claude Code'
        ? 'Cl'
        : a.name === 'Codex CLI'
          ? 'Cx'
          : a.name === 'GitHub Copilot'
            ? 'GH'
            : a.name[0]}
    </span>
  )
}

export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="line">
        <h2>{title}</h2>
        <button className="plain" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function CopyButton({
  text,
  label,
  caption = false,
}: {
  text: string
  label: string
  caption?: boolean
}) {
  const [status, set] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  async function copy() {
    try {
      await window.rita.invoke({ op: 'copy', text })
      set('已复制')
    } catch {
      set('复制失败')
    }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => set(''), 1600)
  }
  return (
    <button className="plain message-copy" aria-label={label} title={label} onClick={copy}>
      {status === '已复制' ? <Check /> : <Copy />}
      {caption && !status ? '复制' : null}
      {status && <span role="status">{status}</span>}
    </button>
  )
}
function Code({ children }: { children?: any }) {
  const [wrap, toggle] = useState(false)
  const text = String(children?.props?.children ?? '').replace(/\n$/, '')
  const lang = String(children?.props?.className || '').replace('language-', '')
  const html = hljs.highlight(text, {
    language: hljs.getLanguage(lang) ? lang : 'plaintext',
    ignoreIllegals: true,
  }).value
  return (
    <div className="code">
      <div className="line">
        <span>{lang || '文本'}</span>
        <span className="grow" />
        <button
          className="plain"
          aria-label="自动换行"
          title="自动换行"
          aria-pressed={wrap}
          onClick={() => toggle(!wrap)}
        >
          <WrapText />
        </button>
        <CopyButton text={text} label="复制代码" caption />
      </div>
      <pre className={wrap ? 'wrapped' : ''} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  )
}
const Body = React.memo(function Body({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          img: () => null,
          a: ({ children }) => <span>{children}</span>,
          pre: Code,
          table: ({ children }) => (
            <div className="table-scroll">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})

export const CaptureMemory = React.createContext<((text: string) => void) | undefined>(undefined)
type SubmitEdit = (text: string) => Promise<boolean>
type Controls = {
  onEdit?: SubmitEdit
  destination?: string
  onQuote?: (text: string) => void
  locked?: boolean
}
function Editor({
  initial,
  send,
  close,
  destination,
  locked,
}: {
  initial: string
  send: SubmitEdit
  close: () => void
  destination?: string
  locked?: boolean
}) {
  const [text, update] = useState(initial)
  const [waiting, lock] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
    el.scrollIntoView({ block: 'nearest' })
  }, [])
  async function commit() {
    if (waiting || locked || !text.trim()) return
    lock(true)
    try {
      if (await send(text.trim())) close()
    } finally {
      lock(false)
    }
  }
  return (
    <div className="edit-message">
      <textarea
        aria-label="编辑消息内容"
        ref={ref}
        value={text}
        rows={2}
        readOnly={waiting}
        onChange={(e) => update(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape' && !waiting) close()
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void commit()
          }
        }}
      />
      <div className="edit-controls">
        <small title={destination}>保留原文，作为新消息发给 {destination}</small>
        <button className="plain" onClick={close} disabled={waiting}>
          取消
        </button>
        <button className="primary" onClick={commit} disabled={waiting || locked || !text.trim()}>
          重新发送
        </button>
      </div>
    </div>
  )
}
export function Message({
  v,
  usage = [],
  speaker,
  onEdit,
  onQuote,
  locked,
  destination,
  retry,
  tag,
}: Controls & {
  v: Item
  usage?: string[]
  speaker?: string
  retry?: () => void
  tag?: string
}) {
  const capture = React.useContext(CaptureMemory)
  const [editing, edit] = useState(false)
  const [details, show] = useState(false)
  const ref = useRef<HTMLElement>(null)
  const user = v.kind === 'user'
  if (!user && v.kind !== 'answer') {
    if (v.kind === 'note') {
      const routine =
        /^(接力完成 · |第 \d+\/\d+ 步 · |已允许一次|已拒绝|已停止接力)| · (完全访问 · 已自动允许一次|已自动拒绝工具请求)$/.test(
          v.value,
        )
      return (
        <div className={'msg note ' + (routine ? 'event' : 'warning')}>
          {!routine && <CircleAlert />}
          {routine ? <span>{v.value}</span> : <Problem text={v.value} />}
          {!routine && <CopyButton label="复制提示" text={v.value} />}
          {retry && (
            <button
              className="plain"
              aria-label="重试"
              title={'重试 · ' + destination}
              disabled={locked}
              onClick={retry}
            >
              <RotateCcw />
            </button>
          )}
        </div>
      )
    }
    return (
      <details className={'msg trace ' + v.kind}>
        <summary>{toolTitle(v)}</summary>
        {v.detail && <pre>{v.detail}</pre>}
      </details>
    )
  }
  const time = fmt(v.at)
  function selectedText() {
    const selection = window.getSelection()
    const selected =
      selection?.rangeCount && ref.current?.contains(selection.getRangeAt(0).commonAncestorContainer)
        ? selection.toString()
        : ''
    return selected.trim() || v.value
  }
  function quote() {
    onQuote?.(
      selectedText()
        .split('\n')
        .map((line) => '> ' + line)
        .join('\n') + '\n\n',
    )
  }
  if (editing && onEdit)
    return (
      <Editor
        initial={v.value}
        send={onEdit}
        close={() => edit(false)}
        locked={locked}
        destination={destination}
      />
    )
  return (
    <article className={'turn ' + (user ? 'question' : 'response')} ref={ref}>
      <div className={'msg ' + v.kind}>{user ? v.value : <Body text={v.value} />}</div>
      <div className="message-actions">
        {user && tag && <small className="message-tag">{tag}</small>}
        {user && <small className="message-time">{time}</small>}
        <CopyButton label={user ? '复制消息' : '复制回复'} text={v.value} />
        {capture && (
          <button
            className="plain"
            aria-label="存入记忆"
            title="存入记忆 · 可先选中文字"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => capture(selectedText())}
          >
            <BookPlus />
          </button>
        )}
        {user && onEdit && (
          <button
            className="plain"
            aria-label="编辑消息"
            title="编辑消息"
            disabled={locked}
            onClick={() => edit(true)}
          >
            <PencilLine />
          </button>
        )}
        {!user && onQuote && (
          <button
            className="plain"
            aria-label="引用回复"
            title="引用回复或选中的文字"
            onMouseDown={(e) => e.preventDefault()}
            onClick={quote}
          >
            <Quote />
          </button>
        )}
        {retry && (
          <button
            className="plain"
            aria-label="重新生成"
            title={'重新生成 · ' + destination}
            disabled={locked}
            onClick={retry}
          >
            <RotateCcw />
          </button>
        )}
        <button className="plain" aria-label="消息详情" title="消息详情" onClick={() => show(true)}>
          <Info />
        </button>
        {!user && speaker && (
          <span className="reply-agent" title={[speaker, v.model, time].filter(Boolean).join(' · ')}>
            <b>{speaker}</b>
          </span>
        )}
      </div>
      {details && (
        <Modal title="消息详情" close={() => show(false)}>
          <div className="message-details">
            <p>{time}</p>
            {(v.agent || speaker) && <p>{v.agent || speaker}</p>}
            {v.model && <p>{v.model}</p>}
            {v.detail && <p>{v.detail}</p>}
            {v.verification && <p>{v.verification}</p>}
            {v.memoryLabels && (
              <p>
                {v.memoryLabels.length
                  ? '本轮附加 · ' + v.memoryLabels.join('、')
                  : '本轮未附加长期记忆'}
              </p>
            )}
            {usage.map((value, i) => (
              <p key={i}>{value}</p>
            ))}
          </div>
        </Modal>
      )}
    </article>
  )
}

function TeamStatus({ team }: { team: TeamProgress }) {
  const summary =
    !team.steps.length && (team.state === '待核对' || team.state === '已验收')
      ? '主控独立回复，未调用伙伴 · ' + team.summary
      : team.summary
  return (
    <details className="team-progress" data-state={team.state}>
      <summary title={summary}>
        <UsersRound />
        <b>自动协作</b>
        <small>{summary}</small>
        <span aria-live="polite">{team.state === '已验收' ? '文件已核对' : team.state}</span>
        <ChevronDown />
      </summary>
      <p>
        {summary}
        {team.state === '已验收' && (
          <small className="team-verification">已检查文件交付情况，实际内容仍需核对。</small>
        )}
      </p>
      {team.steps.map((step, i) => (
        <section key={i}>
          <div className="line">
            <b>{step.agent}</b>
            <small>
              {step.review ? '复核' : '委派'} · {step.state}
            </small>
          </div>
          {(step.model || step.source) && (
            <small>{[step.model, step.source].filter(Boolean).join(' · ')}</small>
          )}
          <p>{step.task}</p>
          {step.result && <pre>{step.result}</pre>}
        </section>
      ))}
    </details>
  )
}

// Keep the transcript immutable. Usage belongs to the most recent text in this turn.
export function Messages({
  items,
  fallback,
  team,
  ...controls
}: Controls & { items: Item[]; fallback?: string; team?: TeamProgress }) {
  const rows: { v: Item; index: number; usage: string[] }[] = []
  let lastText: (typeof rows)[number] | undefined, question: Item | undefined
  for (const [index, v] of compactHistory(items).entries()) {
    if (question?.detail?.startsWith('自动协作 · ') && v.kind === 'tool') continue
    if (v.kind === 'usage') {
      lastText?.usage.push(v.value)
      continue
    }
    if (v.kind === 'note' && /^(已切换至 |原空会话已重建)/.test(v.value)) continue
    if (
      question &&
      (question.collaboration || question === items[team?.userIndex ?? -1]) &&
      v.kind === 'plan' &&
      v.value.startsWith('协作记录 · ')
    )
      continue
    const row = { v, index, usage: [] }
    if (v.kind === 'user') question = v
    if (v.kind === 'answer' || v.kind === 'user') lastText = row
    rows.push(row)
  }
  const task = question
  const retry =
    task &&
    controls.onEdit &&
    !task.detail?.startsWith('接力 · ') &&
    !task.detail?.startsWith('自动协作 · ')
      ? () => void controls.onEdit?.(task.value)
      : undefined
  return (
    <>
      {rows.map(({ index, v, usage }, i) => (
        <React.Fragment key={index}>
          <Message
            {...controls}
            v={v}
            usage={usage}
            speaker={fallback ? v.agent || fallback : undefined}
            retry={
              i === rows.length - 1 && (v.kind === 'answer' || v.kind === 'note') ? retry : undefined
            }
          />
          {v.collaboration ? (
            <TeamStatus team={v.collaboration} />
          ) : (
            team && items[team.userIndex ?? -1] === v && <TeamStatus team={team} />
          )}
        </React.Fragment>
      ))}
    </>
  )
}

export function Transcript({
  children,
  revision,
  turns,
  room = false,
}: {
  children: ReactNode
  revision: unknown
  turns: number
  room?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    prev = useRef(turns)
  const [away, setAway] = useState(false)
  function bottom() {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
    follow.current = true
    setAway(false)
  }
  useLayoutEffect(() => {
    if (turns !== prev.current || (follow.current && !ref.current?.querySelector('.edit-message')))
      bottom()
    prev.current = turns
  }, [revision, turns])
  return (
    <div className="transcript">
      <div
        className={'feed' + (room ? ' room-feed' : '')}
        ref={ref}
        tabIndex={0}
        aria-label="会话正文"
        onScroll={(e) => {
          const el = e.currentTarget
          const gap = el.scrollHeight - el.clientHeight - el.scrollTop
          follow.current = gap < 48
          setAway(!follow.current)
        }}
      >
        {children}
      </div>
      {away && (
        <button className="jump-latest" title="回到最新消息" aria-label="回到最新消息" onClick={bottom}>
          <ArrowDown />
        </button>
      )}
    </div>
  )
}

export type Act = (p: Action) => Promise<any>
export function AutoTakeover({
  checked,
  disabled,
  change,
  relay = false,
}: {
  checked: boolean
  disabled?: boolean
  change: (value: boolean) => void
  relay?: boolean
}) {
  return (
    <label className="room-takeover">
      <input
        type="checkbox"
        aria-label="失败后自动接手"
        checked={checked}
        disabled={disabled}
        onChange={(e) => change(e.target.checked)}
      />
      <b>失败后自动接手</b>
      <small>
        {relay
          ? '只用本轮选中的应用和模型，后续分工不变。'
          : '仅本轮其他成员可接替原分工，单独点名时不转交。'}
        审批被拒或隔离拦截时不转交。接手可能额外消耗额度。
      </small>
    </label>
  )
}

export function Approvals({ t, act }: { t: Thread; act: Act }) {
  return (
    <>
      {' '}
      {t.asks.map((q) => (
        <section className="approval" key={q.key}>
          <b>
            <ShieldCheck /> {q.title}
          </b>
          <pre>{q.detail}</pre>
          <div className="row">
            {q.allow && (
              <button
                className="primary"
                onClick={() => act({ op: 'approve', key: q.key, id: t.id, yes: true })}
              >
                允许一次
              </button>
            )}
            <button onClick={() => act({ op: 'approve', key: q.key, id: t.id, yes: false })}>
              拒绝
            </button>
          </div>
        </section>
      ))}
    </>
  )
}
