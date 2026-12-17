import React, { useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, ListOrdered, UsersRound } from 'lucide-react'
import type { BotRoom, Name, ThreadView, Model, Snapshot } from '../src/types.ts'

export function roomModels(s: Snapshot, name: Name, cwd: string, isolated: boolean, loaded?: Model[]) {
  const a = s.agents.find((item) => item.name === name)
  if (!a?.ready || a.auth === '需登录') return undefined
  const current = s.threads.find(
    (t) =>
      t.name === name &&
      t.online &&
      !t.archived &&
      t.cwd === cwd &&
      (t.isolated !== false) === isolated &&
      t.origin === a.entry,
  )
  return current?.models ?? loaded ?? (isolated && cwd === s.cwd ? a.preview?.models : undefined)
}

export function reorder<T>(items: T[], index: number, direction: -1 | 1) {
  const to = index + direction
  if (index < 0 || index >= items.length || to < 0 || to >= items.length) return items
  const next = items.slice()
  next[index] = items[to]
  next[to] = items[index]
  return next
}

export function MemberEditor({
  name,
  index,
  total,
  status,
  role,
  placeholder,
  changeRole,
  planOnly,
  changePlan,
  move,
  disabled,
  children,
}: {
  name: Name
  index: number
  total: number
  status?: string
  role: string
  placeholder?: string
  changeRole: (value: string) => void
  planOnly?: boolean
  changePlan: (value: boolean) => void
  move: (direction: -1 | 1) => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <div className="room-member-editor">
      <div className="member-order" aria-label={'第 ' + (index + 1) + ' 位'}>
        {index + 1}
      </div>
      <div className="member-identity">
        <b title={name}>{name}</b>
        {status && <small title={status}>{status}</small>}
      </div>
      <div className="member-choice">{children}</div>
      <input
        aria-label={name + ' 分工'}
        className="role-editor"
        disabled={disabled}
        maxLength={100}
        placeholder={placeholder || '填写本步分工'}
        value={role}
        title={role || placeholder}
        onChange={(e) => changeRole(e.target.value)}
      />
      <label className="room-plan-only" title="只回复文字方案，拒绝转交的工具请求">
        <input
          type="checkbox"
          aria-label={name + ' 仅方案'}
          disabled={disabled}
          checked={!!planOnly}
          onChange={(e) => changePlan(e.target.checked)}
        />
        仅方案
      </label>
      <div className="member-move">
        <button
          className="plain"
          type="button"
          aria-label={'上移 ' + name}
          title="上移执行顺序"
          disabled={!index || disabled}
          onClick={() => move(-1)}
        >
          <ArrowUp />
        </button>
        <button
          className="plain"
          type="button"
          aria-label={'下移 ' + name}
          title="下移执行顺序"
          disabled={index === total - 1 || disabled}
          onClick={() => move(1)}
        >
          <ArrowDown />
        </button>
      </div>
    </div>
  )
}

export function RoomRoster({
  room,
  members,
  recipient,
  worker,
  editingNext,
  pending,
  pick,
  settings,
  modelSelect,
  locked,
}: {
  room: BotRoom
  members: ThreadView[]
  recipient: string
  worker?: ThreadView
  editingNext: boolean
  pending: Record<string, string>
  pick: (id: string) => void
  settings: () => void
  modelSelect: (t: ThreadView, label: string) => ReactNode
  locked: boolean
}) {
  const [expanded, show] = useState(true)
  return (
    <section className="room-roster" aria-label="接力成员和模型">
      {expanded ? (
        <div className="room-people" data-count={members.length}>
          {members.map((t, i) => {
            const role = room.members[i]
            const selected = recipient === t.id
            const title = [
              role.role,
              role.planOnly && '仅方案',
              t.state,
              selected ? '点击取消点名' : '点击单独点名',
            ]
              .filter(Boolean)
              .join(' · ')
            const staged = !!pending[t.id] && pending[t.id] !== t.model
            return (
              <div
                key={t.id}
                className="room-person"
                data-selected={selected}
                data-working={worker?.id === t.id}
                data-staged={staged}
              >
                <button
                  type="button"
                  className="plain"
                  title={title}
                  aria-label={(selected ? '取消点名 ' : '点名 ') + t.name}
                  aria-pressed={selected}
                  aria-description={role.role + ' · ' + t.state}
                  disabled={locked || room.archived}
                  onClick={() => pick(selected ? 'all' : t.id)}
                >
                  <span className="person-order" data-online={!!t.online}>
                    {i + 1}
                  </span>
                  <b>{t.name}</b>
                  {staged && <small>下条</small>}
                </button>
                {modelSelect(t, t.name + ' 接力模型')}
              </div>
            )
          })}
        </div>
      ) : (
        <button type="button" className="plain room-show-members" onClick={() => show(true)}>
          <UsersRound /> {members.length} 位成员 · 展开模型
        </button>
      )}
      <div className="room-member-actions">
        <button
          type="button"
          className="plain"
          aria-label="编辑分工"
          title="调整分工和执行顺序"
          onClick={settings}
        >
          <ListOrdered />
          <span>分工</span>
        </button>
        <button
          type="button"
          className="plain"
          aria-label={expanded ? '收起成员' : '展开成员'}
          aria-expanded={expanded}
          title={expanded ? '收起成员' : '展开成员'}
          onClick={() => show(!expanded)}
        >
          {expanded ? <ChevronUp /> : <ChevronDown />}
        </button>
      </div>
      {expanded && editingNext && <small className="room-next-model">模型选择只用于下一条消息</small>}
    </section>
  )
}
