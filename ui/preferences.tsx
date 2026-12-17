import React, { useRef, useState } from 'react'
import {
  Monitor,
  Sun,
  Moon,
  Settings2,
  Wallet,
  ShieldCheck,
  Plug,
  FolderOpen,
  Search,
  SquareTerminal,
  ChartNoAxesColumn,
  Route,
  BookOpenText,
  ChevronRight,
} from 'lucide-react'
import {
  priorities,
  type AgentView,
  type Priority,
  type Snapshot,
  type Preferences,
} from '../src/types.ts'
import { Avatar, type Act } from './chatParts.tsx'
import { dispatchAgeMs, quotaPollMs } from '../src/budget.ts'

const sections = [
  ['常规', Settings2],
  ['连接', Plug],
  ['额度', Wallet],
  ['权限与数据', ShieldCheck],
] as const
const appName = (a: AgentView) => (a.name === 'DSH' ? 'DeepSeek Harness' : a.name)
type Toggle = 'autoConnect' | 'allowApi' | 'tray' | 'notifications' | 'desktopQuota'

export function PreferencesPage({
  s,
  act,
  quota,
  manage,
  simple,
  openTool,
  switchMode,
}: {
  s: Snapshot
  act: Act
  quota: (a: AgentView) => void
  manage: () => void
  simple: boolean
  openTool: (view: 'budget' | 'tiers' | 'memory') => void
  switchMode: () => void
}) {
  const { prefs } = s
  const [query, search] = useState('')
  const [saving, setSaving] = useState(false)
  const [current, select] = useState(0)
  const page = useRef<HTMLDivElement>(null)

  const active = s.agents.filter((a) => a.ready)
  const visible = active.filter((a) =>
    (a.name + ' ' + appName(a)).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const change = async (patch: Partial<Preferences>) => {
    if (saving) return
    setSaving(true)
    try {
      await act({ op: 'prefs', prefs: { ...prefs, ...patch } })
    } finally {
      setSaving(false)
    }
  }
  const toggle = (field: Toggle, label: string, hint?: string) => (
    <label className="pref-row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input
        className="pref-switch"
        type="checkbox"
        aria-label={label}
        checked={field === 'desktopQuota' ? prefs.desktopQuota !== false : prefs[field]}
        disabled={saving}
        onChange={(e) => void change({ [field]: e.target.checked })}
      />
    </label>
  )
  const interval = (field: 'idle' | 'refresh', label: string, values: number[], unit: string) => (
    <label className="pref-row">
      <span>
        {label}
        {field === 'refresh' && (
          <small>
            {prefs.refresh
              ? `额度单独每 ${Math.min(prefs.refresh, quotaPollMs / 60_000)} 分钟查询。自动派单前复查超过 ${dispatchAgeMs / 60_000} 分钟的读数，调用后再更新。ZCode 需保持运行，使用中延后检查。`
              : '自动查询额度已关闭，桌面监测已暂停，可在额度中心手动刷新。'}
          </small>
        )}
      </span>
      <select
        aria-label={label}
        value={prefs[field]}
        disabled={saving}
        onChange={(e) => void change({ [field]: Number(e.target.value) })}
      >
        {values.map((n) => (
          <option value={n} key={n}>
            {n ? n + ' ' + unit : '关闭'}
          </option>
        ))}
      </select>
    </label>
  )
  const tools = [
    ['额度中心', ChartNoAxesColumn, () => openTool('budget')],
    ['模型分档', Route, () => openTool('tiers')],
    ['Agent CLI', SquareTerminal, manage],
    ['记忆', BookOpenText, () => openTool('memory')],
  ] as const
  return (
    <div ref={page} className="page preferences">
      <nav aria-label="设置分区">
        {sections.map(([label, Icon], index) => (
          <button
            key={label}
            className={'plain' + (current === index ? ' on' : '')}
            aria-current={current === index ? 'page' : undefined}
            onClick={() => {
              page.current?.scrollTo(0, 0)
              select(index)
            }}
          >
            <Icon />
            {label}
          </button>
        ))}
      </nav>
      <div className="pref-shortcuts" hidden={current !== 0}>
        {tools.map(([label, Icon, click]) => (
          <button key={label} onClick={click}>
            <Icon />
            {label}
            <ChevronRight />
          </button>
        ))}
      </div>
      <section className="panel setting" hidden={current !== 0}>
        <h2>外观与运行</h2>
        <div className="pref-row">
          <span>当前使用{simple ? '简洁界面' : '完整界面'}</span>
          <button onClick={switchMode}>
            {simple ? '完整界面' : '简洁界面'}
            <ChevronRight />
          </button>
        </div>
        <div className="pref-row">
          <span>主题</span>
          <div className="theme-options" role="group" aria-label="主题">
            {(['system', 'light', 'dark'] as const).map((theme, i) => {
              const Icon = [Monitor, Sun, Moon][i]
              return (
                <button
                  key={theme}
                  aria-pressed={prefs.theme === theme}
                  disabled={saving}
                  onClick={() => void change({ theme })}
                >
                  <Icon />
                  {['跟随系统', '浅色', '深色'][i]}
                </button>
              )
            })}
          </div>
        </div>
        {toggle('tray', '关闭窗口时最小化至托盘')}
        {toggle('notifications', '系统通知', '接收任务、审批和额度提醒。')}
        {interval('idle', '闲置提醒', [1, 3, 7, 14, 30], '天')}
      </section>
      <section className="panel setting" hidden={current !== 1}>
        <div className="line">
          <h2>应用与连接</h2>
          <button className="plain" onClick={manage}>
            <SquareTerminal />
            管理 Agent CLI
          </button>
        </div>
        {toggle('autoConnect', '自动连接', '启动时连接可用应用，打开会话时自动恢复。')}
        {interval('refresh', '刷新本机入口与记录', [0, 5, 15, 30, 60], '分钟')}
      </section>
      <section className="panel setting" hidden={current !== 2}>
        <h2>应用额度偏好</h2>
        {toggle(
          'desktopQuota',
          '桌面额度监测',
          prefs.refresh
            ? `每 ${quotaPollMs / 60_000} 分钟静默读取 ZCode 已加载的额度页，不还原窗口。关闭后其他应用仍自动查询。`
            : '自动查询已关闭。恢复自动查询后此开关生效。',
        )}
        <p>默认先用免费或赠送额度，再用订阅或付费余额。手动选模型按原应用计费。</p>
        {toggle(
          'allowApi',
          '允许使用已登记的 API 额度和原生 API 模型',
          'Claude Code 的 DeepSeek、MiMo、Pi、Kimi、Qwen 原生 API 模型可能收费。未登记余额时每次确认。已登记有效额度并设为 API 优先后，可直接调用。',
        )}
        <div className="pref-filter">
          <b>按应用设置</b>
          <label>
            <Search />
            <input
              type="search"
              placeholder="查找应用或 CLI"
              aria-label="查找应用或 CLI"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
        </div>
        {!visible.length && (
          <p>{active.length ? '没有匹配的应用或 CLI' : '未检测到可连接的应用或 CLI'}</p>
        )}
        {visible.map((a) => (
          <div className="pref-row app-billing" key={a.name}>
            <Avatar a={a} />
            <span>
              <b>{appName(a)}</b>
              {a.quota?.source && (
                <small>
                  {a.quota.source}
                  {a.quota.left != null && ' · ' + a.quota.left + (a.quota.unit || '')}
                </small>
              )}
            </span>
            <button className="plain" title={'记录 ' + appName(a) + ' 额度'} onClick={() => quota(a)}>
              记录额度
            </button>
            <select
              aria-label={a.name + ' 额度优先级'}
              value={prefs.priorities?.[a.name] || ''}
              disabled={saving}
              onChange={(e) => {
                const choices = { ...prefs.priorities }
                if (e.target.value) choices[a.name] = e.target.value as Priority
                else delete choices[a.name]
                void change({ priorities: choices })
              }}
            >
              <option value="">自动（免费优先）</option>
              {priorities
                .filter((p) => p !== 'API Key' || a.name !== 'MiniMax Code')
                .map((p) => (
                  <option key={p} value={p} disabled={p === 'API Key' && !prefs.allowApi}>
                    {p === 'API Key' ? 'API 额度' : p}优先
                  </option>
                ))}
            </select>
          </div>
        ))}
        <p>
          自动调度仅推荐近 24
          小时内登记、有余量且尚未过期的应用。记录仅用于调度，实际扣费以原生账户为准。
        </p>
      </section>
      <section className="panel setting" hidden={current !== 3}>
        <h2>权限与本地数据</h2>
        <div className="pref-row">
          <span>
            会话权限
            <small>单聊和群聊顶部可调整，默认逐次询问。完全访问会自动批准能单次授权的请求。</small>
          </span>
        </div>
        <div className="pref-row">
          <span>
            工作目录写入隔离
            <small>
              默认开启，独立于审批设置。仅写回通过校验的新文件和修改，不自动删除原文件。助手仍可能读取目录外文件或联网。
            </small>
          </span>
        </div>
        <div className="pref-row">
          <span>
            本机存储<small>会话和额度以明文保存在本机，请勿输入密钥或验证码。</small>
          </span>
          <button onClick={() => void act({ op: 'openData' })}>
            <FolderOpen />
            打开目录
          </button>
        </div>
        <code>{s.directory}</code>
      </section>
    </div>
  )
}
