import React, { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, History, LoaderCircle, Monitor, RefreshCw, Square } from 'lucide-react'
import { dispatchAgeMs, type DesktopName } from '../src/budget.ts'
import { desktopRoutes } from '../src/desktopRouting.ts'
import type { AgentView, DesktopItem, Snapshot } from '../src/types.ts'
import { Avatar, CopyButton, fmt, Modal, type Act } from './chatParts.tsx'

export function supportsDesktop(s: Snapshot, a: AgentView) {
  return (
    !s.demo &&
    a.installed &&
    a.launcherOnly &&
    !a.custom &&
    !!s.desktopTasks?.supported.some((name) => name === a.name)
  )
}

function RecordView({ item, active }: { item: DesktopItem; active: boolean }) {
  return (
    <section className="desk-record" aria-label="派单详情">
      <div className="desk-line">
        <Monitor />
        <b>{item.name}</b>
        <span>{item.model || '原应用当前模型'}</span>
        <small>{fmt(item.at)}</small>
        <span className="desk-state" role="status" data-error={!!item.error}>
          {active && <LoaderCircle className="spin" />}
          {item.state}
        </span>
      </div>
      {item.quota && <small>派单时额度 · {item.quota}</small>}
      <details open={!item.answer && !item.error}>
        <summary>任务原文</summary>
        {item.marker && <small>验收码 {item.marker}</small>}
        <div className="desk-body">{item.text}</div>
      </details>
      {item.error && (
        <div role="alert" className="desk-alert">
          {item.error}
        </div>
      )}
      {item.answer && (
        <>
          <div className="desk-line">
            <b>回复原文</b>
            <CopyButton label="复制回复原文" text={item.answer} caption />
          </div>
          <div className="desk-body" tabIndex={0}>
            {item.answer}
          </div>
        </>
      )}
    </section>
  )
}

// Keep this component mounted while the dialog is closed. Its draft and
// allowed applications never come from the current chat or its attachments.
export function DesktopTasks({
  s,
  open,
  close,
  act,
  feedback,
}: {
  s: Snapshot
  open: boolean
  close: () => void
  act: Act
  feedback: ReactNode
}) {
  const [text, edit] = useState('')
  const [marker, setMarker] = useState('')
  const [scope, limit] = useState<DesktopName[]>()
  const [selected, view] = useState('')
  const [pending, setPending] = useState<'send' | 'refresh'>()
  const [stopping, stopPending] = useState(false)
  const busy = useRef(false)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => tick((n) => n + 1), 10000)
    return () => window.clearInterval(timer)
  }, [open])
  const tasks = s.desktopTasks
  if (!open || s.demo || !tasks) return null
  const apps = [...new Set(tasks.supported)].flatMap((name) => {
    const agent = s.agents.find((a) => a.name === name)
    return agent && supportsDesktop(s, agent) ? [{ name, agent }] : []
  })
  const names = apps.map((a) => a.name).filter((n) => !scope || scope.includes(n))
  const now = Date.now()
  const routes = desktopRoutes(
    s.budget.balances.filter((b) => now - b.at < dispatchAgeMs),
    now,
  )
  const candidate = routes.find((r) => names.includes(r.name))
  const items = [...tasks.items].sort((a, b) => b.at - a.at)
  const active = tasks.active
  const processing = items.find((i) => i.id === active)
  const current = items.find((i) => i.id === selected) || (active ? processing : items[0])
  const command = /^\s*\//m.test(text)
  const blocked =
    !!active || !!pending || stopping || !names.length || !text.trim() || text.length > 1100 || command
  // The backend reserves the task ID before checking the selected applications.
  // Cancellation must still be available while the first IPC request is pending.
  async function stop() {
    if (!active || stopping) return
    stopPending(true)
    try {
      await act({ op: 'desktopStop', id: active })
    } finally {
      stopPending(false)
    }
  }
  async function run(action: 'send' | 'refresh') {
    if (busy.current || (action === 'send' && blocked)) return
    busy.current = true
    setPending(action)
    try {
      if (action === 'send') {
        view('')
        const id = await act({ op: 'desktopDispatch', text: text.trim(), names })
        if (typeof id === 'string') {
          edit('')
        }
      } else if (action === 'refresh' && !active) {
        for (const name of names) await act({ op: 'refreshOneBalance', name })
      }
    } finally {
      busy.current = false
      setPending(undefined)
    }
  }
  return (
    <Modal title="桌面派单" close={close}>
      <div className="desk-panel">
        {feedback}
        {active && !processing && (
          <span role="status" className="desk-line">
            <LoaderCircle className="spin" /> 正在检查可用额度，尚未发送
          </span>
        )}
        {current && (
          <>
            <div className="desk-line">
              <History />
              <select aria-label="派单历史" value={current.id} onChange={(e) => view(e.target.value)}>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.id === active ? '跟踪中' : fmt(i.at)} · {i.name} ·{' '}
                    {i.text.replace(/\s+/g, ' ').slice(0, 48)}
                  </option>
                ))}
              </select>
              {active && current.id !== active && <button onClick={() => view('')}>查看进行中</button>}
            </div>
            <RecordView key={current.id} item={current} active={current.id === active} />
            {!active && !pending && current.end && current.error && current.state !== '未发送' && (
              <div className="desk-line">
                {!current.marker && (
                  <input
                    aria-label="原任务验收码"
                    placeholder="原任务验收码 RITA-…"
                    value={marker}
                    maxLength={21}
                    onChange={(e) => setMarker(e.target.value)}
                  />
                )}
                <button
                  disabled={!current.marker && !/^RITA-[a-f0-9]{16}$/.test(marker)}
                  onClick={() =>
                    void act({ op: 'desktopCollect', id: current.id, marker: current.marker || marker })
                  }
                >
                  核对原回复
                </button>
                <small>只读取当前原应用会话，不再发题</small>
              </div>
            )}
            {!active && current.state === '未发送' && !text && (
              <button onClick={() => edit(current.text)}>放回输入框</button>
            )}
          </>
        )}
        {active && (
          <div className="desk-line desk-stop">
            <small>
              {processing
                ? processing.name + ' · 停止跟踪后，原应用中的任务仍可能继续运行和计费。'
                : '取消后不再派发本次任务。'}
            </small>
            <button disabled={stopping} onClick={stop}>
              <Square />
              {stopping ? '正在停止…' : processing ? '停止跟踪' : '取消派单'}
            </button>
          </div>
        )}
        <div className="desk-line">
          <b>派单范围</b>
          <small>按最新额度自动选一家</small>
          <button
            className="plain"
            disabled={!names.length || !!pending || !!active}
            onClick={() => run('refresh')}
            title="检查勾选应用的额度，仅后台读取"
          >
            <RefreshCw className={pending === 'refresh' ? 'spin' : ''} />
            刷新额度
          </button>
        </div>
        <div className="desk-apps">
          {apps.map(({ name, agent }) => {
            const route = routes.find((r) => r.name === name)
            const check = s.budget.desktop?.[name]
            return (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={names.includes(name)}
                  disabled={!!pending}
                  onChange={(e) =>
                    limit(e.target.checked ? [...names, name] : names.filter((n) => n !== name))
                  }
                />
                <Avatar a={agent} />
                <span>
                  <b>{name}</b>
                  <small title={check?.status}>
                    {check?.checking
                      ? '正在检查额度…'
                      : route?.label ||
                        (check?.status && !/已重新打开|已读取/.test(check.status)
                          ? check.status
                          : '派单前复查额度')}
                  </small>
                </span>
              </label>
            )
          })}
          {!apps.length && <small>当前没有支持桌面派单的应用。</small>}
        </div>
        <div className="desk-compose">
          <textarea
            aria-label="桌面任务内容"
            maxLength={1100}
            value={text}
            disabled={pending === 'send'}
            onChange={(e) => edit(e.target.value)}
            placeholder="输入不需要工具的文字任务，例如把下面三段文字整理成五条要点…"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void run('send')
              }
            }}
          />
          <div className="desk-line">
            <small role="status" className={command ? 'desk-alert' : ''}>
              {command
                ? '请使用普通文字，不支持 / 指令'
                : !names.length
                  ? '请勾选应用'
                  : candidate
                    ? '预计派给 ' + candidate.name + ' · ' + candidate.source
                    : '派单前复查额度'}
            </small>
            <small>{text.length}/1100</small>
            <button
              className="primary"
              disabled={blocked}
              onClick={() => run('send')}
              title="Ctrl + Enter 派单"
            >
              {pending === 'send' ? <LoaderCircle className="spin" /> : <ArrowUp />}
              {pending === 'send' ? '正在派单…' : active ? '跟踪中' : '自动派单'}
            </button>
          </div>
        </div>
        <small className="desk-note">
          请先打开并登录原应用，保持窗口空闲。派单会新建独立对话，可能短暂激活窗口。
          只发送本次文字、验收码和不用工具的提示，不附带附件、历史或记忆。
          沿用原应用的模型、权限与计费，不提供工作目录隔离。
          {/\r|\n|\t/.test(text) && '换行和制表符将转为空格。'}
        </small>
      </div>
    </Modal>
  )
}
