import React, { useEffect, useState, useRef } from 'react'
import {
  CircleHelp,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  LoaderCircle,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { Avatar, fmt, Modal } from './chatParts.tsx'
import type { Action, AgentView, Name } from '../src/types.ts'
import type { CliCatalog, CliEntry, CliReport } from '../src/cliSpec.ts'

const filters = ['全部', '已接入', '仅终端', '收藏', '已隐藏'] as const
type Filter = (typeof filters)[number]
const title = (item: CliEntry) => item.displayName || item.agent || item.name
const access = (item: CliEntry) =>
  !item.available ? '入口失效' : item.agent ? '已接入' : item.executable ? '仅终端' : '仅查看'
function matches(item: CliEntry, filter: Filter) {
  if (filter === '已隐藏') return item.hidden
  if (item.hidden) return false
  return filter === '全部' || (filter === '收藏' ? item.favorite : access(item) === filter)
}
export function CliManager({
  cwd,
  agents,
  close,
  chat,
  autoConnect = true,
}: {
  cwd: string
  agents: AgentView[]
  autoConnect?: boolean
  close: () => void
  chat: (name: Name) => void
}) {
  const [catalog, setCatalog] = useState<CliCatalog>()
  const [filter, setFilter] = useState<Filter>('全部')
  const [query, search] = useState('')
  const [selected, select] = useState('')
  const [dir, setDir] = useState(cwd)
  const [pending, lock] = useState('')
  const [message, notify] = useState('')
  const [error, fail] = useState('')
  const [help, showHelp] = useState<{ id: string; report: CliReport }>()
  const helpRef = useRef<HTMLDivElement>(null)
  const busy = !!pending
  const entries = catalog?.entries || []
  const term = query.trim().toLowerCase()
  const visible = entries
    .filter(
      (item) =>
        matches(item, filter) &&
        [title(item), item.name, item.agent, item.path, item.packageName].some((name) =>
          name?.toLowerCase().includes(term),
        ),
    )
    .sort(
      (a, b) =>
        Number(b.favorite) - Number(a.favorite) ||
        title(a).localeCompare(title(b), 'zh-CN') ||
        a.path.localeCompare(b.path),
    )
  const item = visible.find((e) => e.id === selected) || visible[0]
  const agent = agents.find((a) => a.name === item?.agent)
  const run = item?.available && item.executable
  const report = item && help?.id === item.id ? help.report : undefined
  const reset = () => {
    fail('')
    notify('')
    showHelp(undefined)
  }
  const choose = (id: string) => {
    reset()
    select(id)
  }
  const changeFilter = (f: Filter) => {
    reset()
    setFilter(f)
    select('')
  }
  async function invoke(action: Action) {
    if (busy) return
    lock(action.op)
    fail('')
    notify('')
    try {
      const value = await window.rita.invoke(action)
      switch (action.op) {
        case 'catalog':
          notify(
            '连接可用 · ' + (value.models.length ? value.models.length + ' 个模型选项' : '原生默认模型'),
          )
          return
        case 'copy':
          notify('已复制')
          return
        case 'pickDir':
          if (value) setDir(value)
          return
        case 'cliTerminal':
          notify(catalog?.demo ? '演示模式，不打开真实终端' : '已请求打开独立终端')
          return
        case 'cliHelp':
          showHelp({ id: action.id, report: value })
          return
      }
      const result: CliCatalog = value
      setCatalog(result)
      if (action.op === 'cliScan') {
        showHelp(undefined)
        notify('已重新扫描')
      }
      if (action.op === 'cliAdd') {
        const added = result.entries.find((entry) => !entries.some((v) => v.id === entry.id))
        if (added) {
          search('')
          changeFilter('全部')
          select(added.id)
          notify('已添加 ' + title(added))
        }
      }
      if (action.op === 'cliRemove') notify('已移除手动入口，本机文件保留')
      if (action.op === 'cliHide')
        notify(action.value ? '仅从本列表隐藏，自动连接设置保持不变。' : '已恢复显示')
      if (action.op === 'cliFavorite') select(action.id)
      if (action.op === 'cliAuto')
        notify(action.value ? '已保存此助手的自动连接偏好' : '已关闭此助手的启动自动连接')
      if (action.op === 'cliCheck')
        notify(
          result.entries.find((e) => e.id === action.id)?.check?.ok ? '版本检查通过' : '未能识别版本',
        )
    } catch (e) {
      fail(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      lock('')
    }
  }
  useEffect(() => {
    void invoke({ op: 'cliList' })
  }, [])
  useEffect(() => {
    if (report) helpRef.current?.scrollIntoView({ block: 'nearest' })
  }, [report])
  return (
    <Modal title="Agent CLI" close={close}>
      <div className="cli-manager">
        <div className="cli-bar">
          <label className="cli-search">
            <Search />
            <input
              aria-label="搜索 Agent CLI"
              placeholder="搜索助手、命令或路径"
              value={query}
              disabled={busy}
              onChange={(e) => {
                search(e.target.value)
                choose('')
              }}
            />
            {query && (
              <button
                className="plain"
                disabled={busy}
                aria-label="清空搜索"
                onClick={() => {
                  search('')
                  choose('')
                }}
              >
                <X />
              </button>
            )}
          </label>
          <button disabled={busy} onClick={() => invoke({ op: 'cliScan' })}>
            <RefreshCw className={pending === 'cliScan' ? 'spin' : ''} />
            重新扫描
          </button>
          <button disabled={busy} onClick={() => invoke({ op: 'cliAdd' })}>
            <Plus />
            手动添加
          </button>
        </div>
        <div className="cli-filters">
          {filters.map((f) => (
            <button
              key={f}
              className="plain"
              aria-label={f}
              aria-pressed={f === filter}
              disabled={busy}
              onClick={() => changeFilter(f)}
            >
              {f}
              <span>{entries.filter((entry) => matches(entry, f)).length}</span>
            </button>
          ))}
        </div>
        {item ? (
          <div className="cli-body">
            <div className="cli-list" aria-label="AI 助手列表">
              {visible.map((v) => {
                const withAgent = agents.find((a) => a.name === v.agent)
                const repeated = entries.some((other) => other.id !== v.id && title(v) === title(other))
                return (
                  <button
                    className="cli-item"
                    key={v.id}
                    aria-pressed={v.id === item.id}
                    aria-label={title(v) + (repeated ? ' · ' + v.path : '')}
                    title={v.path}
                    disabled={busy}
                    onClick={() => choose(v.id)}
                  >
                    {withAgent ? <Avatar a={withAgent} /> : <SquareTerminal />}
                    <span>
                      <b>{title(v)}</b>
                      <small>
                        {withAgent?.error ? withAgent.auth : access(v)} · {repeated ? v.source : v.name}
                      </small>
                      {repeated && (
                        <small className="cli-tail" dir="rtl">
                          <bdi>{v.path}</bdi>
                        </small>
                      )}
                    </span>
                    {v.favorite && <Star className="cli-star" />}
                  </button>
                )
              })}
            </div>
            <section className="cli-detail" key={item.id}>
              <div className="cli-heading">
                <div className="grow">
                  <h3>{title(item)}</h3>
                  <small>
                    {access(item)}
                    {agent &&
                      ' · ' +
                        (agent.error
                          ? agent.auth
                          : agent.busy
                            ? '运行中'
                            : agent.warm === '在线' || agent.open
                              ? '已连接'
                              : agent.auth)}
                  </small>
                </div>
                <button
                  className="plain"
                  aria-label={item.favorite ? '取消收藏' : '收藏此助手'}
                  title={item.favorite ? '取消收藏' : '收藏此助手'}
                  disabled={busy}
                  onClick={() => invoke({ op: 'cliFavorite', id: item.id, value: !item.favorite })}
                >
                  <Star className={item.favorite ? 'cli-star' : ''} />
                </button>
                <button
                  className="plain"
                  disabled={busy}
                  title={item.hidden ? '恢复到列表' : '仅在本列表隐藏，不影响启动时自动连接'}
                  onClick={() => invoke({ op: 'cliHide', id: item.id, value: !item.hidden })}
                >
                  {item.hidden ? (
                    <>
                      <Eye />
                      恢复显示
                    </>
                  ) : (
                    <>
                      <EyeOff />
                      隐藏
                    </>
                  )}
                </button>
              </div>
              {!item.available ? (
                <p className="cli-warn">找不到该入口，请重新扫描或添加新的路径。</p>
              ) : agent && item.agent ? (
                <div className="cli-chat">
                  <button
                    className="primary"
                    disabled={busy || !agent.ready}
                    onClick={() => chat(agent.name)}
                  >
                    <MessageSquareText />
                    用于对话
                  </button>
                  <small>{agent.error || agent.help}</small>
                </div>
              ) : (
                <p>{run ? '可在独立终端中使用，暂未接入会话。' : '此入口仅可查看。'}</p>
              )}
              {item.agent && (
                <div className="cli-auto">
                  <label>
                    <input
                      type="checkbox"
                      checked={item.autoConnect !== false}
                      disabled={busy}
                      onChange={(e) => invoke({ op: 'cliAuto', id: item.id, value: e.target.checked })}
                    />
                    启动时自动连接
                  </label>
                  {!autoConnect && <small>全局自动连接已关闭，仍保留此设置。</small>}
                </div>
              )}
              <div className="cli-info">
                {agent && (
                  <div>
                    <small>会话</small>
                    <span>
                      {[
                        agent.channel || agent.auth,
                        agent.preview?.models.find((m) => m.id === agent.preview?.model)?.name ||
                          agent.preview?.model,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <button
                      className="plain"
                      disabled={busy || !agent.ready}
                      onClick={() => invoke({ op: 'catalog', name: agent.name })}
                    >
                      {agent.error ? '重新连接' : '检查连接'}
                    </button>
                  </div>
                )}
                <div>
                  <small>命令</small>
                  <code>{item.name}</code>
                  <small>{item.source}</small>
                </div>
                <div>
                  <small>版本</small>
                  <span title={item.check ? '上次检查 ' + fmt(item.check.at) : undefined}>
                    {item.check?.ok ? item.check.text : item.version || agent?.agentVersion || '未检测'}
                  </span>
                  {run && (
                    <button
                      className="plain"
                      disabled={busy}
                      onClick={() => invoke({ op: 'cliCheck', id: item.id })}
                    >
                      <RefreshCw className={pending === 'cliCheck' ? 'spin' : ''} />
                      检查版本
                    </button>
                  )}
                </div>
                {item.check && !item.check.ok && <small className="cli-warn">{item.check.text}</small>}
                <div>
                  <small>入口</small>
                  <code title={item.path}>{item.path}</code>
                  <button
                    className="plain"
                    aria-label="复制入口路径"
                    title="复制入口路径"
                    disabled={busy}
                    onClick={() => invoke({ op: 'copy', text: item.path })}
                  >
                    <Copy />
                  </button>
                </div>
              </div>
              {run && (
                <>
                  <div className="cli-terminal">
                    <div className="cli-dir">
                      <small>终端目录</small>
                      <button
                        className="plain"
                        aria-label="选择终端目录"
                        title={dir}
                        disabled={busy}
                        onClick={() => invoke({ op: 'pickDir' })}
                      >
                        <FolderOpen />
                        <span dir="rtl">
                          <bdi>{dir}</bdi>
                        </span>
                      </button>
                    </div>
                    <div className="cli-buttons">
                      <button
                        className={item.agent ? '' : 'primary'}
                        disabled={busy || !dir}
                        onClick={() => invoke({ op: 'cliTerminal', id: item.id, cwd: dir })}
                      >
                        <SquareTerminal />
                        打开终端
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          report ? showHelp(undefined) : invoke({ op: 'cliHelp', id: item.id })
                        }
                      >
                        <CircleHelp />
                        {report ? '收起帮助' : '查看帮助'}
                      </button>
                    </div>
                    <small>独立终端使用原生配置，不附加 Rita 记忆或会话记录。</small>
                  </div>
                  {report && (
                    <div ref={helpRef} className="cli-help">
                      <div className="line">
                        <b>{report.ok ? '命令帮助' : '未能读取帮助'}</b>
                        <button
                          className="plain"
                          disabled={busy}
                          onClick={() => invoke({ op: 'copy', text: report.text })}
                        >
                          <Copy />
                          复制帮助
                        </button>
                      </div>
                      <pre>{report.text}</pre>
                    </div>
                  )}
                </>
              )}
              {item.custom && (
                <button
                  className="plain cli-remove"
                  disabled={busy}
                  title="仅从 Ritacode 移除，不删除本机文件"
                  onClick={() => invoke({ op: 'cliRemove', id: item.id })}
                >
                  <Trash2 />
                  移除手动入口
                </button>
              )}
            </section>
          </div>
        ) : (
          <div className="cli-none">
            {busy ? <LoaderCircle className="spin" /> : <Search />}
            <span>
              {busy
                ? '正在读取本机入口…'
                : term
                  ? '没有匹配的助手'
                  : filter === '收藏'
                    ? '还没有收藏的助手'
                    : filter === '已隐藏'
                      ? '没有隐藏的助手'
                      : '暂无可用的 Agent CLI'}
            </span>
            {!busy && (term || filter !== '全部') && (
              <button
                onClick={() => {
                  search('')
                  changeFilter('全部')
                }}
              >
                显示全部
              </button>
            )}
          </div>
        )}
        <div className="cli-foot">
          <small role={error ? 'alert' : 'status'} className={error ? 'cli-warn' : ''}>
            {busy && <LoaderCircle className="spin" />}
            {error ||
              (busy
                ? '正在处理…'
                : message ||
                  (catalog?.demo ? '演示模式 · 模拟入口' : '仅列出本机 AI 助手，扫描不会启动程序。'))}
          </small>
          <small>上次扫描 {fmt(catalog?.scannedAt)}</small>
        </div>
      </div>
    </Modal>
  )
}
