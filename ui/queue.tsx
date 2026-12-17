import React, { useState } from 'react'
import { ListOrdered, ChevronDown, Play, Pause, X, PencilLine, ArrowUpToLine } from 'lucide-react'
import type { Snapshot } from '../src/types.ts'
import type { Act } from './chatParts.tsx'
export function QueueBar({ s, id, act, busy }: { s: Snapshot; id: string; act: Act; busy: boolean }) {
  const q = s.outbox?.[id]
  const [open, expand] = useState(false)
  const [edit, setEdit] = useState('')
  const [value, set] = useState('')
  if (!q?.entries.length) return null
  const call = (kind: 'remove' | 'first' | 'hold' | 'resume' | 'edit', key?: string, text?: string) =>
    act({ op: 'queue', kind, id, key, text })
  return (
    <div className="queued-list">
      <div className="queued-head">
        <button className="plain" aria-expanded={open} onClick={() => expand(!open)}>
          <ListOrdered />
          已排队 {q.entries.length}
          <ChevronDown />
        </button>
        <span title={q.held || q.entries[0].text} className={q.held ? 'amber' : ''}>
          {q.held ||
            (q.preparing
              ? '正在准备…'
              : (q.entries[0].targets.map((t) => t.name).join('、') || '自动分工') +
                ' · ' +
                q.entries[0].text)}
        </span>
        <button
          className="plain"
          disabled={!!edit}
          title={busy && q.held ? '当前任务完成后按顺序发送' : undefined}
          onClick={() => call(q.held ? 'resume' : 'hold')}
        >
          {q.held ? (
            <>
              <Play />
              继续队列
            </>
          ) : (
            <>
              <Pause />
              暂停队列
            </>
          )}
        </button>
      </div>
      {open && (
        <div className="queued-body">
          {q.held && <small className="amber">{q.held}</small>}
          {q.entries.map((entry, i) => (
            <div key={entry.key} className="queued-row">
              <div className="grow">
                <small>
                  {i + 1} ·{' '}
                  {entry.targets.map((t) => t.name + (t.model ? ' / ' + t.model : '')).join(' → ') ||
                    '自动分工'}
                </small>
                {edit === entry.key ? (
                  <textarea
                    aria-label="编辑排队消息"
                    maxLength={60000}
                    value={value}
                    onChange={(e) => set(e.target.value)}
                  />
                ) : (
                  <p>{entry.text}</p>
                )}
              </div>
              {edit === entry.key ? (
                <>
                  <button className="plain" onClick={() => setEdit('')}>
                    取消
                  </button>
                  <button
                    disabled={!value.trim() || q.preparing}
                    onClick={async () => {
                      if (await call('edit', entry.key, value)) setEdit('')
                    }}
                  >
                    保存
                  </button>
                </>
              ) : (
                <>
                  {i > 0 && (
                    <button
                      className="plain"
                      disabled={q.preparing}
                      title="移到队首"
                      onClick={() => call('first', entry.key)}
                    >
                      <ArrowUpToLine />
                    </button>
                  )}
                  <button
                    className="plain"
                    disabled={q.preparing}
                    title="修改消息并暂停队列"
                    onClick={async () => {
                      if (!q.held && !(await call('hold'))) return
                      setEdit(entry.key)
                      set(entry.text)
                    }}
                  >
                    <PencilLine />
                  </button>
                  <button
                    className="plain"
                    title="移出队列"
                    disabled={q.preparing}
                    onClick={() => call('remove', entry.key)}
                  >
                    <X />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
