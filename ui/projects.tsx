import { useId, useRef, useState, type ReactNode, type MouseEvent } from 'react'
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Copy,
  Ellipsis,
  Folder,
  FolderPlus,
  LoaderCircle,
  MessageSquarePlus,
  Pin,
  PinOff,
  Plus,
  UsersRound,
  X,
  PencilLine,
} from 'lucide-react'
import type { BotRoom, Snapshot, ThreadView } from '../src/types.ts'
import type { Act } from './chatParts.tsx'

// Workspace identity follows the actual working directory, never the display name.
export const projectKey = (cwd: string) => cwd.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
export const draftKey = (cwd: string) => 'new:' + projectKey(cwd)
const parts = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean)
export const folderName = (cwd: string) => parts(cwd).at(-1) || cwd

type Chat = {
  id: string
  title: string
  cwd: string
  at: number
  pinned?: boolean
  busy: boolean
  waiting: boolean
  room?: BotRoom
  thread?: ThreadView
}

function More({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    const menu = ref.current!
    if (menu.matches(':popover-open')) return menu.hidePopover()
    const anchor = e.currentTarget.getBoundingClientRect()
    menu.showPopover()
    menu.style.left = Math.min(anchor.right + 3, window.innerWidth - menu.offsetWidth - 8) + 'px'
    menu.style.top = Math.min(anchor.top, window.innerHeight - menu.offsetHeight - 8) + 'px'
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }
  return (
    <>
      <button
        className="tree-action tree-more"
        aria-label={label}
        title={label}
        aria-controls={id}
        onClick={toggle}
      >
        <Ellipsis />
      </button>
      <div
        id={id}
        popover="auto"
        ref={ref}
        className="tree-popup"
        onClick={(e) => {
          if ((e.target as Element).closest('button')) ref.current?.hidePopover()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
          )
          const selected = items.indexOf(document.activeElement as HTMLButtonElement)
          items[(selected + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
        }}
      >
        {children}
      </div>
    </>
  )
}

export function ProjectHistory({
  s,
  focus,
  simple,
  workspace,
  drafts,
  archive,
  arch,
  query,
  search,
  act,
  enter,
  start,
  add,
  notify,
}: {
  s: Snapshot
  focus: string
  simple: boolean
  workspace: string
  drafts: Record<string, string>
  archive: boolean
  arch: (value: boolean) => void
  query: string
  search: (value: string) => void
  act: Act
  enter: (id: string, archived: boolean) => void
  start: (cwd: string, group?: boolean) => void
  add: () => void
  notify: (value: string) => void
}) {
  const [closed, collapse] = useState<Set<string>>(() => new Set())
  const [rename, edit] = useState('')
  const keyword = query.trim().toLowerCase()
  const byId = new Map(s.threads.map((t) => [t.id, t]))
  const matches = (text: string) => text.toLowerCase().includes(keyword)
  const isDefault = (cwd: string) => projectKey(cwd) === projectKey(s.cwd)
  const inProject = (cwd: string) => matches(cwd) || (isDefault(cwd) && matches('默认工作区'))
  const inThread = (t: ThreadView) =>
    matches(t.name) ||
    t.items.some((i) => (i.kind === 'user' || i.kind === 'answer') && matches(i.value))
  const entries: Chat[] = []
  for (const t of s.threads) {
    if (t.roomId || !!t.archived !== archive) continue
    const draft = drafts[t.id]?.trim()
    if (!(
      t.id === focus ||
      (!simple && t.online) ||
      draft ||
      t.pinned ||
      t.busy ||
      t.archived ||
      t.items.some((i) => i.kind === 'user') ||
      !['新会话', '微信登录'].includes(t.title)
    ))
      continue
    const title = t.title === '新会话' ? draft?.split('\n')[0] || '新对话' : t.title
    if (keyword && !matches(title) && !inProject(t.cwd) && !inThread(t)) continue
    entries.push({
      id: t.id,
      title,
      cwd: t.cwd,
      at: t.at,
      pinned: t.pinned,
      busy: !!(t.busy || t.relay),
      waiting: !!t.asks.length,
      thread: t,
    })
  }
  for (const r of s.rooms) {
    if (!!r.archived !== archive) continue
    const members = r.members.map((m) => byId.get(m.id)).filter((t): t is ThreadView => !!t)
    const cwd = members[0]?.cwd || s.cwd
    if (
      keyword &&
      !matches(r.title) &&
      !inProject(cwd) &&
      !r.rounds.some((x) => matches(x.task)) &&
      !members.some(inThread)
    )
      continue
    const last = r.rounds.at(-1)
    entries.push({
      id: r.id,
      title: r.title,
      cwd,
      at: last?.at || members[0]?.at || 0,
      pinned: r.pinned,
      room: r,
      busy: last?.state === '执行中' || members.some((m) => m.busy),
      waiting: members.some((m) => m.asks.length),
    })
  }
  entries.sort((a, b) => b.at - a.at)
  const pinned: Chat[] = []
  const groups = new Map<string, { cwd: string; chats: Chat[] }>()
  function ensure(cwd: string) {
    const key = projectKey(cwd)
    if (!groups.has(key)) groups.set(key, { cwd, chats: [] })
    return groups.get(key)!
  }
  const saved = s.projects || []
  if (!archive) {
    for (const dir of saved) if (inProject(dir)) ensure(dir)
  }
  for (const x of entries) {
    if (x.pinned && !archive) {
      pinned.push(x)
      if (!keyword) ensure(x.cwd)
    } else ensure(x.cwd).chats.push(x)
  }
  if (!archive) {
    if (workspace && inProject(workspace)) ensure(workspace)
    if (inProject(s.cwd)) ensure(s.cwd)
  }
  const titleFor = (cwd: string) => {
    if (isDefault(cwd)) return '默认工作区'
    const name = folderName(cwd)
    const same = [...groups.values()].some(
      (g) =>
        projectKey(g.cwd) !== projectKey(cwd) && folderName(g.cwd).toLowerCase() === name.toLowerCase(),
    )
    return same ? parts(cwd).slice(-2).join('/') : name
  }
  const context = (e: MouseEvent<HTMLDivElement>) => {
    const button = e.currentTarget.querySelector<HTMLButtonElement>('button.tree-more')
    if (!button || e.target instanceof HTMLInputElement) return
    e.preventDefault()
    button.click()
  }
  const renderChat = (x: Chat) => {
    const r = x.room
    const current = focus === x.id
    const toggle = async (kind: 'pin' | 'archive') => {
      const ok = await act(r ? { op: 'room', command: { kind, id: x.id } } : { op: kind, id: x.id })
      if (!ok) return
      if (kind === 'archive') {
        notify(archive ? '已恢复到原项目' : '已归档，可在「归档」中恢复')
        if (current) enter(archive ? x.id : '', false)
      }
      if ((kind === 'pin' && x.pinned) || (kind === 'archive' && archive)) {
        collapse((old) => {
          const next = new Set(old)
          next.delete(projectKey(x.cwd))
          return next
        })
      }
    }
    return (
      <div key={x.id} className={'chat-row' + (current ? ' selected' : '')} onContextMenu={context}>
        {rename === x.id ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const value = String(new FormData(e.currentTarget).get('title')).trim()
              if (!value) return
              const ok = await act(
                r
                  ? { op: 'roomEdit', id: x.id, title: value, members: r.members }
                  : { op: 'rename', id: x.id, value },
              )
              if (ok) edit('')
            }}
          >
            <input
              name="title"
              required
              aria-label="会话新名称"
              defaultValue={x.title}
              maxLength={r ? 48 : 70}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => edit('')}
              onKeyDown={(e) => {
                if (e.key === 'Escape') edit('')
              }}
            />
          </form>
        ) : (
          <>
            <button
              className={'tree-chat' + (r ? ' room-link' : '') + (current ? ' current' : '')}
              title={x.title + '\n' + x.cwd}
              aria-current={current ? 'page' : undefined}
              onClick={() => enter(x.id, archive)}
            >
              <span>
                {x.title}
                {x.pinned && !archive && <small>{titleFor(x.cwd)}</small>}
              </span>
              {x.waiting ? (
                <i className="orange" title="等待审批" />
              ) : x.busy ? (
                <LoaderCircle className="spin" />
              ) : r ? (
                <em title="群成员数">{r.members.length}</em>
              ) : x.thread?.online ? (
                <i title="已连接" />
              ) : null}
            </button>
            <More label={x.title + ' 的操作'}>
              {!archive && (
                <>
                  <button onClick={() => void toggle('pin')}>
                    {x.pinned ? <PinOff /> : <Pin />}
                    {x.pinned ? '取消置顶' : '置顶'}
                  </button>
                  <button disabled={x.busy} onClick={() => edit(x.id)}>
                    <PencilLine />
                    重命名
                  </button>
                </>
              )}
              <button
                disabled={x.busy}
                title={x.busy ? '请等待任务结束' : undefined}
                onClick={() => void toggle('archive')}
              >
                {archive ? <ArchiveRestore /> : <Archive />}
                {archive ? '取消归档' : '归档'}
              </button>
            </More>
          </>
        )}
      </div>
    )
  }
  return (
    <>
      <div className="line sectionlabel project-label">
        <span>{archive ? '已归档' : '项目'}</span>
        {!archive && (
          <button aria-label="添加项目" title="添加项目" className="plain" onClick={add}>
            <FolderPlus />
          </button>
        )}
        <button
          className={'plain' + (archive ? ' accent' : '')}
          aria-label={archive ? '返回项目' : '显示归档'}
          title={archive ? '返回项目' : '显示归档'}
          onClick={() => {
            arch(!archive)
            search('')
          }}
        >
          <Archive />
          {archive ? '返回' : '归档'}
        </button>
      </div>
      <div
        className="history project-tree"
        key={archive ? 'archive' : 'projects'}
        onScroll={(e) => {
          e.currentTarget.querySelector<HTMLElement>('.tree-popup:popover-open')?.hidePopover()
        }}
      >
        {pinned.length > 0 && (
          <div className="tree-pinned">
            <div className="tree-heading">
              <Pin />
              置顶
            </div>
            {pinned.map(renderChat)}
          </div>
        )}
        {[...groups].map(([key, { cwd, chats }]) => {
          const active = projectKey(workspace) === key
          const expanded = !!keyword || !closed.has(key)
          const title = titleFor(cwd)
          const shortcut = saved.some((p) => projectKey(p) === key)
          return (
            <section className="tree-project" key={key} data-active={active}>
              <div className="tree-group" onContextMenu={context}>
                <button
                  className="tree-folder"
                  aria-expanded={expanded}
                  disabled={!!keyword}
                  onClick={() =>
                    collapse((old) => {
                      const next = new Set(old)
                      expanded ? next.add(key) : next.delete(key)
                      return next
                    })
                  }
                  title={cwd}
                >
                  <ChevronRight />
                  <Folder />
                  <span>{title}</span>
                </button>
                {!archive && (
                  <>
                    <button
                      className="tree-action tree-new"
                      aria-label={'在' + title + '新建对话'}
                      title="在项目中新建对话"
                      onClick={() => {
                        collapse((old) => {
                          const next = new Set(old)
                          next.delete(key)
                          return next
                        })
                        start(cwd)
                      }}
                    >
                      <Plus />
                    </button>
                    <More label={title + ' 的项目操作'}>
                      <button onClick={() => start(cwd)}>
                        <MessageSquarePlus />
                        在此新建对话
                      </button>
                      <button onClick={() => start(cwd, true)}>
                        <UsersRound />
                        在此新建 Bot 群
                      </button>
                      <button
                        onClick={async () => {
                          if (await act({ op: 'copy', text: cwd })) notify('已复制项目路径')
                        }}
                      >
                        <Copy />
                        复制项目路径
                      </button>
                      {!isDefault(cwd) && (
                        <button
                          onClick={async () => {
                            if (await act({ op: 'project', cwd, remove: shortcut }))
                              notify(
                                shortcut
                                  ? '已移除快捷方式，已有会话及文件保留'
                                  : '已保留项目，空目录也会显示',
                              )
                          }}
                        >
                          {shortcut ? <X /> : <FolderPlus />}
                          {shortcut ? '移除项目快捷方式' : '保留项目快捷方式'}
                        </button>
                      )}
                    </More>
                  </>
                )}
              </div>
              {expanded && chats.map(renderChat)}
              {expanded && !chats.length && (
                <small className="tree-empty">
                  {pinned.some((x) => projectKey(x.cwd) === key) ? '会话已置顶' : '暂无会话'}
                </small>
              )}
            </section>
          )
        })}
        {!groups.size && !pinned.length && <small>{keyword ? '没有匹配的会话' : '暂无归档'}</small>}
      </div>
    </>
  )
}
