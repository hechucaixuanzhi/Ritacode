import { compactHistory, toolTitle } from './traces.ts'
import React, { useState, useEffect } from 'react'
import {
  ArrowUpLeft,
  ChevronLeft,
  File,
  Folder,
  RefreshCw,
  Wallet,
  ArrowUpRight,
  Route,
  Check,
  PanelRightClose,
  ClipboardCopy,
} from 'lucide-react'
import {
  type AgentView,
  type Snapshot,
  type ThreadView,
  type BotRoom,
  contextExcerpt,
  ranked,
} from '../src/types.ts'
import { Avatar, fmt, type Act } from './chatParts.tsx'
import { matchingCatalog } from './session.tsx'

export function availability(a: AgentView) {
  if (!a.ready) return a.installed ? '仅启动' : '未安装'
  if (a.error) return a.auth
  if (a.busy) return '运行中'
  if (a.open || a.warm === '在线') return '在线'
  if (a.warm) return a.warm
  return '待连接'
}

function Files({ cwd, attach }: { cwd: string; attach?: (file: string) => void }) {
  const [parts, go] = useState<string[]>([]),
    [version, refresh] = useState(0)
  const [list, set] = useState<{ name: string; dir: boolean }[]>([]),
    [error, fail] = useState('')
  useEffect(() => {
    let active = true
    fail('')
    set([])
    window.rita
      .invoke({ op: 'files', cwd, sub: parts.join('/') })
      .then((v) => {
        if (active) set(v)
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [cwd, parts, version])
  return (
    <div className="inspector-files">
      <div className="line">
        <button
          className="plain"
          disabled={!parts.length}
          onClick={() => go(parts.slice(0, -1))}
          aria-label="上级目录"
        >
          <ChevronLeft />
        </button>
        <code className="grow" title={[cwd, ...parts].join('/')}>
          {parts.at(-1) || cwd.split(/[\\/]/).at(-1)}
        </code>
        <button className="plain" title="刷新文件" onClick={() => refresh(version + 1)}>
          <RefreshCw />
        </button>
      </div>
      {error && <small className="amber">{error}</small>}
      {!error && !list.length && <small>暂无文件</small>}
      {list.map((x) => {
        const file = [cwd, ...parts, x.name].join('\\')
        return (
          <button
            className="inspector-file"
            key={x.name}
            title={x.dir ? file : (attach ? '引用路径 ' : '复制路径 ') + file}
            onClick={() =>
              x.dir
                ? go([...parts, x.name])
                : attach
                  ? attach(file)
                  : void navigator.clipboard.writeText(file)
            }
          >
            {x.dir ? <Folder /> : <File />}
            <span>{x.name}</span>
            {!x.dir && (attach ? <ArrowUpLeft /> : <ClipboardCopy />)}
          </button>
        )
      })}
      {list.length === 300 && <small>只列出前 300 项</small>}
    </div>
  )
}

export function Inspector({
  request,
  s,
  t,
  room,
  cwd,
  current,
  isolated,
  act,
  onSelect,
  onQuota,
  attach,
  onClose,
  auto,
  locked,
}: {
  request?: {tab:number}
  s: Snapshot
  t?: ThreadView
  room?: BotRoom
  cwd: string
  current?: string
  isolated: boolean
  act: Act
  onSelect: (a: AgentView, auto?: boolean) => void
  onQuota: (a: AgentView) => void
  attach?: (file: string) => void
  onClose: () => void
  auto: boolean
  locked: boolean
}) {
  const [tab, select] = useState(request?.tab ?? 0)
  useEffect(()=>{if(request)select(request.tab)},[request])
  const recommendations = ranked(s.agents, s.prefs.allowApi, t?.autoRoute ? t.name : undefined)
  const preferred = recommendations[0]
  const members = room ? s.threads.filter((x) => x.roomId === room.id) : t ? [t] : []
  const events = members
    .flatMap((x) =>
      compactHistory(x.items)
        .filter((i) => ['plan', 'diff', 'tool', 'usage', 'note'].includes(i.kind))
        .map((i) => ({ ...i, agent: i.agent || x.name })),
    )
    .sort((a, b) => b.at - a.at)
  const online = s.agents.filter((a) => !a.error && (a.open || a.warm === '在线')).length
  return (
    <section className="inspector" aria-label="右侧栏">
      <div className="rail-tabs">
        {['应用', '文件', '进度'].map((n, i) => (
          <button key={n} className={tab === i ? 'active' : ''} onClick={() => select(i)}>
            {n}
          </button>
        ))}
        <button className="plain" aria-label="收起右栏" onClick={onClose}>
          <PanelRightClose />
        </button>
      </div>
      {tab === 0 ? (
        <>
          <div className="rail-info line">
            <span>{online} 个在线</span>
            <button className="plain" onClick={() => act({ op: 'warm' })} title="连接所有可用应用">
              <RefreshCw />
              连接全部
            </button>
          </div>
          {!room && (
            <button
              className={'route-card ' + (auto ? 'active' : '')}
              disabled={locked}
              onClick={() =>
                preferred
                  ? onSelect(preferred, true)
                  : onQuota(s.agents.find((a) => a.name === current) || s.agents[0])
              }
            >
              <Route />
              <span>
                <b>自动调度</b>
                <small>
                  {preferred ? preferred.quota?.source + ' · ' + preferred.name : '先记录可用额度'}
                </small>
              </span>
              {preferred && <Avatar a={preferred} />}
            </button>
          )}
          <div className="rail-apps">
            {s.agents.map((a) => {
              const selected = a.name === current || members.some((x) => x.name === a.name)
              const status = availability(a)
              const available =
                !room && a.ready && !a.error
                  ? t?.name === a.name && t.online
                    ? t
                    : matchingCatalog(s, a, cwd, isolated)
                  : undefined
              return (
                <div key={a.name} className={'rail-app ' + (selected ? 'selected' : '')}>
                  <button
                    className="rail-select"
                    aria-pressed={selected}
                    title={a.error || a.help}
                    disabled={a.ready ? locked || !!room : !a.installed || s.demo}
                    onClick={() => (a.ready ? onSelect(a) : void act({ op: 'launch', name: a.name }))}
                  >
                    <Avatar a={a} />
                    <span>
                      <b>{a.name === 'DSH' ? 'DeepSeek Harness' : a.name}</b>
                      <small className={status === '在线' ? 'connected' : ''}>
                        {status}
                        {!!available?.models.length && ' · ' + available.models.length + ' 个模型'}
                        {a.quota?.left ? ' · ' + a.quota.left + (a.quota.unit || '') : ''}
                      </small>
                    </span>
                    {!a.ready ? <ArrowUpRight /> : selected ? <Check /> : null}
                  </button>
                  {a.ready && (
                    <button
                      className="plain rail-edit"
                      title={'记录 ' + a.name + ' 额度'}
                      aria-label={'记录 ' + a.name + ' 额度'}
                      onClick={() => onQuota(a)}
                    >
                      <Wallet />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <small className="rail-help">
            {room
              ? '可在群内直接说明本次优先使用的应用或模型。'
              : t
                ? '切换应用后保留当前任务进度'
                : '免费优先 · 订阅和付费余额可用'}
          </small>
        </>
      ) : null}
      {tab === 1 && <Files key={cwd} cwd={cwd} attach={attach} />}
      {tab === 2 && (
        <div className="rail-log">
          {members.map((x) => (
            <div key={x.id} className="row">
              {s.agents.some((a) => a.name === x.name) && (
                <Avatar a={s.agents.find((a) => a.name === x.name)!} />
              )}
              <b>{x.name}</b>
              <small>{x.state}</small>
            </div>
          ))}
          {t && (
            <details>
              <summary>近期对话 · 上下文预览</summary>
              <pre>{contextExcerpt(t.items.slice(t.contextStart || 0)) || '暂无记录'}</pre>
            </details>
          )}
          {events.length === 0 && <p>应用切换、工具调用、文件变更与用量会在这里显示。</p>}
          {events.slice(0, 80).map((i, k) => (
            <details key={k}>
              <summary>{toolTitle(i)}</summary>
              <small>
                {i.agent} · {fmt(i.at)}
              </small>
              <pre>{i.detail}</pre>
            </details>
          ))}
        </div>
      )}
    </section>
  )
}
