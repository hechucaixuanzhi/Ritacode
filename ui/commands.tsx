import React, { useId, useState, useLayoutEffect, useRef, useImperativeHandle } from 'react'
import { createPortal } from 'react-dom'
import {
  Boxes,
  Layers,
  Gauge,
  ClipboardCheck,
  SendToBack,
  Files,
  Terminal,
  Users,
  BookOpen,
  Bookmark,
  Activity,
  CirclePlay,
  ListFilter,
  Target,
  Cpu,
  ChevronRight,
} from 'lucide-react'
import type { Snapshot } from '../src/types.ts'
import { groupCandidates } from '../src/groupSelection.ts'
import { composeCommand, matchCommands, prompts, querySlash, type Key } from './slash.ts'
const icons = {
  app: Boxes,
  model: Cpu,
  quota: Gauge,
  review: ClipboardCheck,
  verify: CirclePlay,
  handoff: SendToBack,
  group: Users,
  tiers: Layers,
  cli: Terminal,
  memory: BookOpen,
  remember: Bookmark,
  progress: Activity,
  files: Files,
  prefer: ListFilter,
  only: Target,
}
export type SlashAction = (key: Key) => void
export type SlashHandle = () => boolean
type Row = { key: Key; label: string; desc: string; name?: string }
type Props = React.TextareaHTMLAttributes<HTMLTextAreaElement> & {
  ref: React.RefObject<HTMLTextAreaElement | null>
  choose: React.RefObject<SlashHandle | null>
  action: SlashAction
  roomState?: Snapshot
  value: string
  update: (value: string) => void
}
export function SlashInput({
  ref,
  choose,
  action,
  roomState,
  value,
  update,
  onKeyDown,
  ...rest
}: Props) {
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const [hidden, hide] = useState(false)
  const [focused, focus] = useState(false)
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  const query = !hidden && !rest.disabled ? querySlash(value) : undefined
  const branch = query?.filter !== undefined && roomState ? (query.key as 'prefer' | 'only') : undefined
  const rows: Row[] = !query
    ? []
    : branch && roomState
      ? [
          ...new Set(
            [...groupCandidates(roomState, 'module'), ...groupCandidates(roomState, 'quick')].map(
              (c) => c.name,
            ),
          ),
        ]
          .filter((name) => name.toLowerCase().includes(query.filter!))
          .map((name) => ({
            key: branch,
            label: name,
            name,
            desc: branch === 'only' ? '仅让它执行本次任务' : '优先执行，失败时可替补',
          }))
      : matchCommands(query.key, !!roomState).map(([key, label, desc]) => ({ key, label, desc }))
  const visible = !!query && focused
  const active = Math.min(index, rows.length - 1)
  function edit(next: string) {
    setIndex(0)
    hide(false)
    setError('')
    update(next)
  }
  function pick(row = rows[active]) {
    if (!query) return false
    if (!row) {
      ref.current?.focus()
      return true
    }
    const { key, name } = row
    ref.current?.focus()
    if ((key === 'prefer' || key === 'only') && !name) {
      edit((query.before ? query.before + '\n' : '') + '/' + key + ' ')
      return true
    }
    if (key === 'model' || key === 'app') {
      const button = ref.current?.parentElement?.querySelector<HTMLButtonElement>(
        key === 'model' ? '.pick-model' : '.session-app',
      )
      if (!button || button.disabled) {
        setError(key === 'model' ? '当前没有可切换的模型，请先连接应用' : '当前会话暂时无法切换应用')
        return true
      }
      edit(query.before)
      button.click()
    } else {
      edit(composeCommand(key, query.before, name))
      if (!prompts[key] && !name) action(key)
    }
    return true
  }
  useImperativeHandle(choose, () => () => pick())
  useLayoutEffect(() => {
    const panel = list.current,
      box = ref.current?.parentElement
    if (!visible || !panel || !box) return
    const place = () => {
      const rect = box.getBoundingClientRect()
      const above = rect.top > 220 || rect.top > innerHeight - rect.bottom
      Object.assign(panel.style, {
        width: Math.min(rect.width, innerWidth - 24) + 'px',
        left: Math.max(12, Math.min(rect.left, innerWidth - rect.width - 12)) + 'px',
        bottom: above ? innerHeight - rect.top + 6 + 'px' : 'auto',
        top: above ? 'auto' : rect.bottom + 6 + 'px',
        maxHeight: Math.min(360, (above ? rect.top : innerHeight - rect.bottom) - 18) + 'px',
      })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(box)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [visible, ref])
  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active, value, visible])
  return (
    <>
      <textarea
        {...rest}
        ref={ref}
        value={value}
        aria-controls={visible ? id : undefined}
        aria-autocomplete="list"
        aria-activedescendant={visible && active >= 0 ? id + active : undefined}
        onFocus={() => focus(true)}
        onBlur={() => focus(false)}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (rest.readOnly) return
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (visible && !e.shiftKey) {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              hide(true)
              return
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setError('')
              if (rows.length)
                setIndex((active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
              return
            }
            if (e.key === 'Enter' || (e.key === 'Tab' && rows.length)) {
              e.preventDefault()
              pick()
              return
            }
          }
          onKeyDown?.(e)
        }}
      />
      {visible &&
        createPortal(
          <div
            className="rita-slash"
            ref={list}
            role="listbox"
            aria-label="快捷命令"
            id={id}
            onMouseDown={(e) => e.preventDefault()}
          >
            {rows.map(({ key, label, desc, name }, i) => {
              const Icon = icons[key]
              return (
                <div
                  key={name || key}
                  role="option"
                  aria-selected={i === active}
                  id={id + i}
                  onMouseEnter={() => {
                    if (i !== active) {
                      setError('')
                      setIndex(i)
                    }
                  }}
                  onClick={() => pick(rows[i])}
                >
                  <Icon />
                  <strong>{label}</strong>
                  <span>{desc}</span>
                  {!name && <code>/{key}</code>}
                  {['only', 'prefer', 'model', 'app'].includes(key) && !name && <ChevronRight />}
                </div>
              )
            })}
            {!rows.length && (
              <p>{branch ? '没有匹配的执行者' : '没有匹配的命令'}，按 Esc 收起后可发送原文</p>
            )}
            {error && <p role="status">{error}</p>}
          </div>,
          document.body,
        )}
    </>
  )
}
