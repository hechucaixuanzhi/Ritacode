import React, { useEffect, useState, type ReactNode } from 'react'
import { Check, Folder, Globe, NotebookPen, ShieldCheck } from 'lucide-react'
import {
  documents,
  keys,
  noteKeys,
  type NoteKey,
  type DocKey,
  type MemoryData,
} from '../src/memorySpec.ts'
import type { Preferences } from '../src/types.ts'
import { Modal, type Act } from './chatParts.tsx'

export function CapturePanel({
  cwd,
  text,
  act,
  close,
  feedback,
  enabled,
}: {
  cwd: string
  text: string
  act: Act
  close: () => void
  feedback: ReactNode
  enabled: boolean
}) {
  const [value, change] = useState(text)
  const [key, choose] = useState<NoteKey>('project')
  const [busy, lock] = useState(false)
  const spec = documents[key]
  const length = value.trim().replaceAll('\n', '\n  ').length + 2
  const disabled = busy || !value.trim() || length > spec.limit
  async function save() {
    if (disabled) return
    lock(true)
    try {
      if (await act({ op: 'memoryAdd', cwd, key, value })) close()
    } finally {
      lock(false)
    }
  }
  return (
    <Modal
      title="存入记忆"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="memory-capture">
        <div className="memory-target">
          {noteKeys.map((k) => (
            <button
              key={k}
              aria-pressed={k === key}
              className={key === k ? 'plain on' : 'plain'}
              disabled={busy}
              onClick={() => choose(k)}
            >
              {documents[k].label}
            </button>
          ))}
        </div>
        <small className="memory-path" title={spec.scope === '项目' ? cwd : undefined}>
          {spec.scope === '项目' ? cwd : '所有 Ritacode 工作目录'}
        </small>
        <textarea
          autoFocus
          aria-label="待保存内容"
          disabled={busy}
          value={value}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              void save()
            }
          }}
        />
        <small>
          {enabled
            ? '保存后，后续任务会将这条内容发给所选应用。'
            : '当前已暂停附加，保存只会更新本地文档。'}
          请勿保存密钥。
        </small>
        {feedback}
        <div className="line">
          <small className={length > spec.limit ? 'amber' : ''}>
            {length > spec.limit ? '请缩短内容 · ' : ''}
            {length} / {spec.limit}
          </small>
          <span className="grow" />
          <button disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary" disabled={disabled} onClick={save}>
            保存到{spec.label}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function MemoryPanel({
  cwd,
  skip,
  scope,
  changeScope,
  prefs,
  act,
  feedback,
  close,
}: {
  cwd: string
  skip: boolean
  scope: string
  changeScope: (skip: boolean) => Promise<void>
  prefs: Preferences
  act: Act
  feedback: ReactNode
  close: () => void
}) {
  const [docs, load] = useState<MemoryData>()
  const [drafts, update] = useState<MemoryData>()
  const [active, choose] = useState<DocKey>('project')
  const [saved, mark] = useState(false)
  const [busy, lock] = useState(false)
  const [discard, ask] = useState(false)
  useEffect(() => {
    let open = true
    void act({ op: 'memoryRead', cwd }).then((result) => {
      if (open && result) {
        load(result)
        update(result)
      }
    })
    return () => {
      open = false
    }
  }, [cwd])
  const [filter, search] = useState('')
  const field = React.useRef<HTMLTextAreaElement>(null)
  const [cursor, move] = useState(0)
  const query = filter.trim().toLowerCase()
  const hits: { key: DocKey; start: number }[] = []
  if (query && drafts)
    for (const key of keys) {
      const text = drafts[key].toLowerCase()
      for (
        let start = text.indexOf(query);
        start >= 0;
        start = text.indexOf(query, start + query.length)
      )
        hits.push({ key, start })
    }
  function find() {
    const hit = hits[cursor % hits.length]
    if (!hit) return
    choose(hit.key)
    move((cursor + 1) % hits.length)
    requestAnimationFrame(() => {
      const el = field.current
      if (!el) return
      el.focus()
      el.setSelectionRange(hit.start, hit.start + query.length)
    })
  }
  const spec = documents[active]
  const changed = keys.filter((k) => drafts?.[k] !== docs?.[k])
  async function save() {
    if (!docs || !drafts || !changed.length || busy) return
    lock(true)
    try {
      for (const key of changed) {
        if (!(await act({ op: 'memorySave', cwd, key, previous: docs[key], value: drafts[key] }))) {
          choose(key)
          return
        }
        load((old) => ({ ...old!, [key]: drafts[key] }))
      }
      mark(true)
    } finally {
      lock(false)
    }
  }
  return (
    <Modal
      title="记忆与规则"
      close={() => {
        if (!busy) {
          if (changed.length) ask(true)
          else close()
        }
      }}
    >
      <div
        className="memory-panel"
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault()
            void save()
          }
        }}
      >
        <div className="memory-toggle">
          <label>
            <input
              type="checkbox"
              checked={prefs.useMemory}
              disabled={busy}
              onChange={(e) => act({ op: 'prefs', prefs: { ...prefs, useMemory: e.target.checked } })}
            />
            发送时使用记忆与规则
          </label>
          <small>
            <ShieldCheck />
            仅限 Ritacode 调用
          </small>
        </div>
        <div className="memory-scope">
          <label>
            <input
              type="checkbox"
              checked={skip}
              disabled={busy}
              onChange={(e) => void changeScope(e.target.checked)}
            />
            {scope}不附加记忆与规则
          </label>
          {docs && (
            <small>
              {prefs.useMemory && !skip
                ? '将附加 ' + keys.filter((k) => docs[k].trim()).length + ' 份文档'
                : '暂停附加'}
            </small>
          )}
        </div>
        <p className="memory-description">
          {prefs.useMemory && !skip
            ? '所选应用会收到全局和当前目录的非空文档。单独启动应用时不附加，原生端可能保留已收到的请求。'
            : '已暂停附加记忆与规则。旧会话仍可能带有历史内容。需要隔离时，请在新对话发送前勾选不附加记忆。'}
        </p>
        {feedback}
        {docs && drafts ? (
          <div className="memory-body">
            <div className="memory-find">
              <input
                type="search"
                aria-label="搜索记忆"
                placeholder="搜索全部 6 份文档"
                value={filter}
                onChange={(e) => {
                  search(e.target.value)
                  move(0)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    find()
                  }
                }}
              />
              {query ? (
                <>
                  <small>{hits.length} 处匹配</small>
                  <button className="plain" disabled={!hits.length} onClick={find}>
                    定位下一处
                  </button>
                </>
              ) : (
                <small>可搜索项目记忆和全局规则</small>
              )}
            </div>
            <div className="memory-workspace">
              <div className="memory-nav">
                {(['项目', '全局'] as const).map((scope) => (
                  <React.Fragment key={scope}>
                    <small>
                      {scope === '全局' ? <Globe /> : <Folder />}
                      {scope === '项目' ? '当前项目' : '所有项目'}
                    </small>
                    {keys
                      .filter((k) => documents[k].scope === scope)
                      .map((k) => (
                        <button
                          key={k}
                          className="plain"
                          aria-pressed={active === k}
                          onClick={() => {
                            choose(k)
                            mark(false)
                          }}
                        >
                          {documents[k].label}
                          {changed.includes(k) && <i title="未保存" />}
                        </button>
                      ))}
                  </React.Fragment>
                ))}
              </div>
              <div className="memory-editor">
                <div className="line">
                  <strong>
                    <NotebookPen />
                    {spec.file}
                  </strong>
                  <small>
                    {drafts[active].length} / {spec.limit}
                  </small>
                </div>
                <small className="memory-path" title={spec.scope === '项目' ? cwd : undefined}>
                  {spec.scope === '项目' ? cwd : '所有 Ritacode 工作目录'}
                </small>
                <textarea
                  ref={field}
                  key={active}
                  aria-label={spec.label + '内容'}
                  placeholder={spec.example}
                  value={drafts[active]}
                  disabled={busy}
                  spellCheck={false}
                  onChange={(e) => {
                    update({ ...drafts, [active]: e.target.value })
                    mark(false)
                  }}
                />
                <small>支持 Markdown。清空后保存即可移除内容，请勿写入密钥。</small>
              </div>
            </div>
          </div>
        ) : (
          !feedback && <p>正在读取本地文件…</p>
        )}
        <div className="line memory-end">
          {discard ? (
            <>
              <small>还有未保存的修改</small>
              <span className="grow" />
              <button onClick={() => ask(false)}>继续编辑</button>
              <button className="danger" onClick={close}>
                放弃修改
              </button>
            </>
          ) : (
            <>
              <small role="status">
                {saved ? (
                  <>
                    <Check /> 已保存到 Ritacode
                  </>
                ) : changed.length ? (
                  changed.length + ' 份文档有修改'
                ) : (
                  '输入「记住：代号=晨光」可按键名更新，「忘记：代号」可移除。'
                )}
              </small>
              <button
                className="primary"
                title="Ctrl + S"
                onClick={save}
                disabled={busy || !changed.length}
              >
                保存修改
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
