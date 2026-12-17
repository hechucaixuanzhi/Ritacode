import React, { useLayoutEffect, useRef, useState } from 'react'
import { Mic, Square, LoaderCircle, X } from 'lucide-react'
import './voice.css'

export function VoiceButton({
  input,
  lock,
  update,
  disabled,
}: {
  input: React.RefObject<HTMLTextAreaElement | null>
  lock: (value: boolean) => void
  update: (value: string) => void
  disabled?: boolean
}) {
  const [phase, set] = useState<'idle' | 'starting' | 'listening' | 'ending'>('idle')
  const [seconds, tick] = useState(0)
  const [error, report] = useState('')
  const session = useRef<{ id: string; before: string; from: number; to: number } | null>(null)
  const active = phase !== 'idle'
  function cancel() {
    const recording = session.current
    if (!recording) return
    session.current = null
    void window.rita.invoke({ op: 'voice', mode: 'cancel', id: recording.id }).catch(() => {})
    lock(false)
    set('idle')
  }
  useLayoutEffect(() => () => cancel(), [])
  useLayoutEffect(() => {
    if (!active) return
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
    const hidden = () => {
      if (document.hidden) cancel()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('keydown', escape, true)
    }
  }, [active])
  useLayoutEffect(() => {
    if (phase !== 'listening') return
    const start = Date.now()
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - start) / 1000)
      tick(elapsed)
      if (elapsed >= 90) void stop()
    }, 250)
    return () => clearInterval(timer)
  }, [phase])
  useLayoutEffect(() => {
    if (!error) return
    const timer = setTimeout(() => report(''), 6000)
    return () => clearTimeout(timer)
  }, [error])
  async function start() {
    const el = input.current
    if (!el || session.current || disabled) return
    const id = crypto.randomUUID()
    session.current = { id, before: el.value, from: el.selectionStart, to: el.selectionEnd }
    lock(true)
    report('')
    set('starting')
    tick(0)
    try {
      await window.rita.invoke({ op: 'voice', mode: 'start', id })
      if (session.current?.id === id) set('listening')
    } catch (e) {
      if (session.current?.id !== id) return
      cancel()
      report(e instanceof Error ? e.message : '语音输入不可用')
    }
  }
  async function stop() {
    const s = session.current
    if (!s || phase !== 'listening') return
    set('ending')
    try {
      const text = await window.rita.invoke({ op: 'voice', mode: 'stop', id: s.id })
      const el = input.current
      if (session.current !== s || !el) return
      if (typeof text !== 'string' || !text.trim()) throw Error('未识别到语音')
      const unchanged = el.value === s.before
      const left = unchanged ? s.before.slice(0, s.from) : el.value
      update(left + text + (unchanged ? s.before.slice(s.to) : ''))
      const pos = left.length + text.length
      requestAnimationFrame(() => {
        if (input.current !== el) return
        el.focus({ preventScroll: true })
        el.setSelectionRange(pos, pos)
      })
    } catch (e) {
      if (session.current === s) report(e instanceof Error ? e.message : '转录失败')
    } finally {
      if (session.current === s) {
        session.current = null
        lock(false)
        set('idle')
      }
    }
  }
  const label =
    phase === 'starting'
      ? '正在启动'
      : phase === 'ending'
        ? '正在转录'
        : active
          ? '停止并转录'
          : '语音输入'
  return (
    <span className="rita-voice">
      {(error || active) && (
        <span className="voice-tip" role="status">
          {error || (phase === 'listening' ? '录音中 ' + seconds + ' 秒 · 点击停止转录' : label)}
          {active && (
            <button
              type="button"
              className="plain"
              aria-label="取消录音"
              title="取消录音（Esc）"
              onClick={cancel}
            >
              <X />
            </button>
          )}
        </span>
      )}
      <button
        type="button"
        className="plain voice-toggle"
        aria-label={label}
        aria-pressed={active}
        title={active ? label : '语音输入 · 本地普通话识别'}
        disabled={disabled || phase === 'starting' || phase === 'ending'}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void (active ? stop() : start())}
      >
        {phase === 'listening' ? (
          <Square fill="currentColor" />
        ) : active ? (
          <LoaderCircle className="spin" />
        ) : (
          <Mic />
        )}
      </button>
    </span>
  )
}
