import React, { useState, type ReactNode } from 'react'
import {
  Search,
  Check,
  LayoutGrid,
  SquareTerminal,
  ArrowDown,
  Shuffle,
  RefreshCw,
  LoaderCircle,
  Plus,
  UsersRound,
  Workflow,
  X,
} from 'lucide-react'
import { AutoTakeover, Avatar, Modal, type Act } from './chatParts.tsx'
import {
  billing,
  billingLabel,
  type Snapshot,
  type ThreadView,
  type AgentView,
  type Name,
  type RelayStep,
  type Model,
} from '../src/types.ts'

type Catalog = { model: string; models: Model[] }

export function matchingCatalog(
  s: Snapshot,
  a: AgentView,
  cwd: string,
  isolated: boolean,
): Catalog | undefined {
  if (cwd === s.cwd && isolated && a.preview) return a.preview
  const thread = s.threads.find(
    (x) =>
      x.name === a.name &&
      x.online &&
      !x.archived &&
      x.cwd === cwd &&
      (x.isolated !== false) === isolated &&
      x.origin === a.entry,
  )
  return thread && { model: thread.model, models: thread.models }
}

export function currentChoice(catalog?: Catalog) {
  return catalog?.models.find((m) => m.id === catalog.model)?.id
}

export function catalogKey(a: AgentView | undefined, cwd: string, isolated: boolean) {
  return JSON.stringify([a?.name, a?.entry, cwd, isolated])
}

// Scope both the pending request and the user's choice to this project, CLI and
// isolation mode. A late result from a different provider must never replace it.
export function useCatalog(
  s: Snapshot | undefined,
  name: Name | undefined,
  cwd: string,
  isolated: boolean,
  prepare = false,
) {
  const agent = name && s?.agents.find((a) => a.name === name)
  const cached =
    s &&
    agent &&
    (prepare
      ? cwd === s.cwd && isolated
        ? agent.preview
        : undefined
      : matchingCatalog(s, agent, cwd, isolated))
  const key = catalogKey(agent, cwd, isolated)
  const requestKey = (prepare ? 'prepare:' : 'read:') + key
  const [state, set] = React.useState<{ key: string; value?: Catalog; error?: string }>()
  const [attempt, reload] = React.useReducer((n) => n + 1, 0)
  const fetch = !!agent?.ready && !!cwd.trim() && !cached
  React.useEffect(() => {
    if (!fetch || !name) return
    let live = true
    set({ key: requestKey })
    const timer = setTimeout(
      () => {
        void window.rita.invoke({ op: 'catalog', name, cwd, isolated, prepare }).then(
          (value) => {
            if (live) set({ key: requestKey, value })
          },
          (e) => {
            if (live) set({ key: requestKey, error: e?.message || '读取模型失败' })
          },
        )
      },
      prepare ? 0 : 240,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [fetch, requestKey, name, cwd, isolated, attempt, prepare])
  const result = state?.key === requestKey ? state : undefined
  return {
    key,
    value: cached || result?.value,
    pending: fetch && !result?.value && !result?.error,
    error: fetch ? result?.error : undefined,
    reload,
  }
}

export function modelCaption(a: AgentView, m: Model) {
  const label = (m.name || m.id)
    .replace(/^\[ModelStudio Standard\]\s*/, '')
    .replace(/^OpenCode \/ |^Xiaomi\//i, '')
    .replace(/ · (step|deepseek)$/i, '')
  return a.name === 'WorkBuddy' && m.id === 'hy4flash-free' && !/免费|free/i.test(label)
    ? label + ' · 免费'
    : label
}

export function modelStatus(a: AgentView, id: string) {
  if (a.regionRestricted) return '地区受限'
  if (a.unavailableModels?.includes(id)) return '套餐不支持'
  const check = a.modelChecks?.[id]
  if (!check || check.at < Date.now() - 86400000) return ''
  return check.ok ? '已回复' : '上次失败'
}
export function modelOption(a: AgentView, m: Model) {
  return [modelCaption(a, m), modelStatus(a, m.id)].filter(Boolean).join(' · ')
}

function isCli(a: AgentView) {
  return (
    !!a.custom ||
    ['Codex CLI', 'Claude Code', 'Qwen Code', 'GitHub Copilot', 'Antigravity CLI'].includes(a.name)
  )
}

function AppIcon({ a }: { a: AgentView }) {
  return (
    <span className="app-symbol">
      <Avatar a={a} />
      {isCli(a) && <small>CLI</small>}
    </span>
  )
}

function unavailable(a: AgentView) {
  if (!a.ready || a.launcherOnly)
    return a.installed ? (a.launcherOnly ? '仅可启动' : '已安装 · 缺少 CLI') : '未安装'
  if (a.regionRestricted) return '地区受限'
  if (a.auth === '需登录' || a.auth === '缺少模型') return a.auth
  if (a.auth === '连接失败' && !a.open && a.warm !== '在线') return '连接失败'
  return ''
}

function Picker({
  label,
  value,
  title,
  styleName,
  disabled,
  face,
  children,
  automatic,
  problem,
  reset,
  header,
  sidebar,
}: {
  label: string
  value: string
  title: string
  styleName: string
  disabled: boolean
  face: ReactNode
  children: ReactNode
  automatic?: boolean
  problem?: boolean
  reset?: () => void
  header: ReactNode
  sidebar?: ReactNode
}) {
  const id = React.useId()
  const trigger = React.useRef<HTMLButtonElement>(null)
  const panel = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const dismiss = () => panel.current?.hidePopover()
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('resize', dismiss)
    }
  }, [])
  React.useEffect(() => {
    if (disabled && panel.current?.matches(':popover-open')) panel.current.hidePopover()
  }, [disabled])
  return (
    <>
      <button
        ref={trigger}
        type="button"
        value={value}
        className={'plain picker-button ' + styleName}
        title={title}
        aria-label={label}
        aria-description={title}
        data-auto={automatic || undefined}
        data-trouble={problem || undefined}
        disabled={disabled}
        popoverTarget={id}
      >
        {face}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="group"
        aria-label={label + '选项'}
        className="pick-strip"
        onBeforeToggle={(e) => {
          if (e.newState !== 'open' || !trigger.current) return
          const box = trigger.current.getBoundingClientRect()
          const style = e.currentTarget.style
          const composer = trigger.current
            .closest('.quick-composer,.task-composer')
            ?.getBoundingClientRect()
          // Keep the draft readable while picking a different executor.
          const above = composer && composer.top > 254 ? composer.top : box.top
          const below = box.bottom
          const upwards = above >= 260 || above > window.innerHeight - below
          style.bottom = upwards ? window.innerHeight - above + 6 + 'px' : 'auto'
          style.top = upwards ? 'auto' : below + 6 + 'px'
          style.maxHeight = Math.max(80, (upwards ? above : window.innerHeight - below) - 18) + 'px'
          const pane = trigger.current.closest('dialog,main')?.getBoundingClientRect()
          const left = Math.max(0, pane?.left ?? 0) + 12
          const right = Math.min(window.innerWidth, pane?.right ?? window.innerWidth) - 12
          const width = Math.min(sidebar ? 492 : 402, right - left)
          style.width = width + 'px'
          const x = box.left - 10
          style.left = Math.max(left, Math.min(x, right - width)) + 'px'
        }}
        onToggle={(e) => {
          const el = e.currentTarget
          if (e.newState !== 'open') {
            reset?.()
            return
          }
          const selected =
            el.querySelector<HTMLButtonElement>('.pick-row button[aria-pressed="true"]:enabled') ||
            el.querySelector<HTMLButtonElement>('.pick-row button:enabled')
          ;(el.querySelector('input') || selected)?.focus({ preventScroll: true })
          selected?.scrollIntoView({ block: 'nearest', inline: 'center' })
        }}
        onKeyDown={(e) => {
          if ((e.target as HTMLElement).closest('.pick-nav')) return
          if (e.target instanceof HTMLInputElement && !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key))
            return
          const buttons = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('.pick-row button:enabled'),
          )
          if (!buttons.length || e.nativeEvent.isComposing) return
          const i = buttons.indexOf(e.target as HTMLButtonElement)
          if (i === -1 && e.key === 'Enter') {
            e.preventDefault()
            buttons[0].click()
            return
          }
          const columns =
            buttons[0].parentElement?.classList.contains('pick-grid') &&
            buttons.length > 1 &&
            buttons[0].offsetTop === buttons[1].offsetTop
              ? 2
              : 1
          const index =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? buttons.length - 1
                : e.key === 'ArrowDown'
                  ? i < 0
                    ? 0
                    : i + columns
                  : e.key === 'ArrowUp'
                    ? i < 0
                      ? buttons.length - 1
                      : i - columns
                    : e.key === 'ArrowLeft'
                      ? i - 1
                      : e.key === 'ArrowRight'
                        ? i + 1
                        : null
          if (index === null) return
          e.preventDefault()
          buttons[(index + buttons.length) % buttons.length].focus()
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('.pick-row button:enabled')) {
            e.currentTarget.hidePopover()
            trigger.current
              ?.closest('.quick-composer,.task-composer')
              ?.querySelector('textarea')
              ?.focus()
          }
        }}
      >
        <div className="pick-layout">
          {sidebar}
          <div className="pick-body">
            {header}
            <div className={sidebar ? 'pick-row pick-grid' : 'pick-row'}>{children}</div>
          </div>
        </div>
      </div>
    </>
  )
}

export function ModelField({
  a,
  model,
  models,
  change,
  locked,
  pending = false,
  empty = '原生默认模型',
  load,
  problem,
}: {
  a: AgentView
  model: string
  models: Model[]
  change: (v: string) => void
  locked: boolean
  pending?: boolean
  empty?: string
  problem?: string
  load?: () => void
}) {
  const [query, search] = useState('')
  const current = models.find((m) => m.id === model)
  const caption = pending
    ? '读取模型中…'
    : problem
      ? '读取失败'
      : current
        ? modelCaption(a, current)
        : models.length
          ? '选择模型'
          : model || empty
  const status = current && modelStatus(a, current.id)
  const title =
    problem ||
    [a.name, current?.name, current?.id || caption, status]
      .filter((v, i, arr) => v && i === arr.indexOf(v))
      .join(' · ')
  const list = query
    ? models.filter((m) =>
        (modelOption(a, m) + ' ' + m.id).toLowerCase().includes(query.trim().toLowerCase()),
      )
    : models
  return (
    <div className="model-field">
      <Picker
        label="原生模型"
        value={current?.id || ''}
        title={title}
        styleName="pick-model"
        disabled={locked || pending || !models.length}
        problem={!!status && status !== '已回复'}
        face={
          <>
            {pending && <LoaderCircle className="spin" />}
            <span className="model-caption" aria-hidden="true">
              {caption}
            </span>
          </>
        }
        reset={() => search('')}
        header={
          <label className="pick-search">
            <Search />
            <input
              type="search"
              placeholder="搜索模型"
              aria-label="搜索模型"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
        }
      >
        {!list.length && <small>暂无匹配</small>}
        {list.map((m) => (
          <button
            type="button"
            key={m.id}
            value={m.id}
            className="plain model-choice"
            title={modelOption(a, m) + ' · ' + m.id}
            aria-label={modelOption(a, m)}
            aria-pressed={m.id === model}
            disabled={locked || pending || a.unavailableModels?.includes(m.id)}
            onClick={() => change(m.id)}
          >
            <span>{modelCaption(a, m)}</span>
            {modelStatus(a, m.id) && <small>{modelStatus(a, m.id)}</small>}
            {m.id === model && <Check />}
          </button>
        ))}
      </Picker>
      {load && !pending && !models.length && (
        <button
          className="plain model-action"
          aria-label={problem ? '重试读取模型' : '读取模型'}
          disabled={locked}
          onClick={load}
          title={problem || '读取当前应用的模型'}
        >
          <RefreshCw />
        </button>
      )}
    </div>
  )
}

export function SessionControls({
  s,
  a,
  thread,
  automatic,
  pick,
  model,
  models,
  change,
  relay,
  team,
  configureTeam,
  tierAction,
  access,
  locked,
  planning = false,
  pending,
  problem,
  read,
}: {
  s: Snapshot
  a: AgentView
  thread?: ThreadView
  automatic: boolean
  pick: (v: string) => void
  model: string
  models: Model[]
  change: (v: string) => void
  relay: () => void
  team?: Name[]
  configureTeam: () => void
  tierAction: ReactNode
  access?: ReactNode
  locked: boolean
  planning?: boolean
  pending?: boolean
  problem?: string
  read?: () => void
}) {
  const [cli, setCli] = useState(isCli(a))
  const [query, setQuery] = useState('')
  React.useEffect(() => setCli(isCli(a)), [a.name])
  const choices = s.agents
    .filter(
      (x) =>
        x.name !== '豆包工作' &&
        isCli(x) === cli &&
        (x.name + (x.name === 'DSH' ? ' DeepSeek Harness' : ''))
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
    )
    .sort((x, y) => Number(!!unavailable(x)) - Number(!!unavailable(y)))
  const menuId = React.useId()
  const windowHint = ' · 仅文字，使用已登录的空闲窗口和当前模型'
  const appTitle =
    a.name === 'ZCode'
      ? a.name + windowHint
      : a.name + ' · ' + (planning ? '为下一条消息选择应用或 CLI' : '切换应用或 CLI，保留当前会话')
  return (
    <div className="session-tools">
      <Picker
        label="会话应用"
        value={automatic ? 'auto' : a.name}
        styleName="session-app"
        automatic={automatic}
        disabled={locked}
        title={appTitle + (automatic ? ' · 自动调度' : '')}
        face={<AppIcon a={a} />}
        reset={() => {
          setQuery('')
          setCli(isCli(a))
        }}
        sidebar={
          <nav className="pick-nav" aria-label="应用类型">
            <button
              type="button"
              aria-pressed={!cli}
              onClick={() => {
                setCli(false)
                setQuery('')
              }}
            >
              <LayoutGrid />
              App
            </button>
            <button
              type="button"
              aria-pressed={cli}
              onClick={() => {
                setCli(true)
                setQuery('')
              }}
            >
              <SquareTerminal />
              CLI
            </button>
          </nav>
        }
        header={
          <label className="pick-search">
            <Search />
            <input
              type="search"
              placeholder={cli ? '搜索 CLI' : '搜索应用'}
              aria-label="搜索应用或 CLI"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        }
      >
        {!choices.length && <small>暂无匹配</small>}
        {choices.map((x) => {
          const disabledReason = unavailable(x)
          const name = x.name === 'DSH' ? 'DeepSeek Harness' : x.name
          const heading =
            name +
            (x.name === 'ZCode' ? windowHint : isCli(x) ? ' · 独立 Agent CLI' : '') +
            (x.error ? ' · ' + x.auth : '')
          return (
            <button
              key={x.name}
              value={x.name}
              className="plain app-choice"
              title={disabledReason ? name + ' · ' + disabledReason : heading}
              aria-label={name}
              aria-pressed={!automatic && a.name === x.name}
              disabled={locked || !!disabledReason}
              onClick={() => pick(x.name)}
            >
              <AppIcon a={x} />
              <span className="pick-name">
                {name}
                {disabledReason && <small>{disabledReason}</small>}
              </span>
              {!automatic && a.name === x.name && <Check />}
            </button>
          )
        })}
        {!planning && !cli && !query && (
          <button
            className="plain app-choice"
            title="按额度自动调度"
            aria-label="自动调度"
            aria-pressed={automatic}
            disabled={locked}
            onClick={() => pick('auto')}
          >
            <Shuffle />
            <span>自动调度</span>
          </button>
        )}
      </Picker>
      <ModelField
        key={a.name}
        a={a}
        model={model}
        models={models}
        change={change}
        pending={pending}
        problem={problem}
        load={read}
        locked={locked || (!!thread && !thread.online && !planning)}
        empty={thread?.online || a.warm === '在线' ? '原生默认模型' : '连接后可选模型'}
      />
      {access}
      {tierAction}
      <button
        className={'plain collaboration-trigger' + (team ? ' on' : '')}
        aria-label="协作方式"
        title={team ? '本轮已开启自动协作' : '自动协作和手动接力'}
        popoverTarget={menuId}
        disabled={locked || planning}
      >
        <UsersRound />
      </button>
      <div
        id={menuId}
        className="collaboration-options"
        popover="auto"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button:enabled')) e.currentTarget.hidePopover()
        }}
      >
        <button
          className={'plain team-trigger' + (team ? ' on' : '')}
          aria-label="自动协作"
          aria-haspopup="dialog"
          title={
            team
              ? '本次允许调用 ' + team.join('、') + '，点击可更改'
              : '本次由主控按需委派任务或请求复核'
          }
          disabled={
            planning ||
            locked ||
            (!team && (!a.ready || a.custom || a.auth === '需登录' || (!!thread && !thread.online)))
          }
          onClick={configureTeam}
        >
          <UsersRound />
          <span>{team ? '协作 · ' + team.length : '自动协作'}</span>
        </button>
        <button
          className="plain relay-trigger"
          aria-label="任务接力"
          title={team ? '请先关闭自动协作' : '按顺序交给多个应用或模型执行'}
          disabled={
            planning || locked || !!team || (!!thread && !thread.online) || (!!models.length && !model)
          }
          onClick={relay}
        >
          <Workflow />
          <span>任务接力</span>
        </button>
      </div>
    </div>
  )
}
type Row = RelayStep & { models: Model[]; loading?: boolean; key: number }
export function RelayEditor({
  s,
  t,
  draft,
  close,
  act,
  feedback,
  started,
}: {
  s: Snapshot
  t: ThreadView
  draft: string
  close: () => void
  act: Act
  feedback: ReactNode
  started: () => void
}) {
  const agent = (name: Name) => s.agents.find((a) => a.name === name)!
  const [text, set] = useState(draft)
  const [autoTakeover, setAutoTakeover] = useState(true)
  const first = { name: t.name, model: t.model, models: t.models }
  const [rows, update] = useState<Row[]>(() => {
    const next =
      s.agents.find(
        (x) =>
          x.name !== t.name &&
          matchingCatalog(s, x, t.cwd, t.isolated !== false)?.model &&
          x.name === (t.name === 'MiniMax Code' ? 'OpenCode' : 'MiniMax Code'),
      ) ||
      s.agents.find(
        (x) => x.name !== t.name && matchingCatalog(s, x, t.cwd, t.isolated !== false)?.model,
      )
    return [
      { ...first, key: 0, role: '分析任务并给出初稿' },
      {
        ...(next
          ? { name: next.name, ...matchingCatalog(s, next, t.cwd, t.isolated !== false)! }
          : first),
        key: 1,
        role: '复核上一步并给出最终结果',
      },
    ]
  })
  const seq = React.useRef(2)
  const [busy, lock] = useState(false)
  function patch(key: number, changes: Partial<Row>) {
    update((old) => old.map((r) => (r.key === key ? { ...r, ...changes } : r)))
  }
  async function select(row: Row, name: Name) {
    const key = seq.current++
    patch(row.key, { key, name, model: '', models: [], loading: true })
    const result =
      name === t.name
        ? first
        : matchingCatalog(s, agent(name), t.cwd, t.isolated !== false) ||
          (await act({ op: 'catalog', name, cwd: t.cwd, isolated: t.isolated !== false }))
    if (!result) {
      patch(key, { ...row, key, loading: false })
      return
    }
    patch(key, { model: result.model, models: result.models, loading: false })
  }
  const invalid =
    busy ||
    !text.trim() ||
    !t.online ||
    t.busy ||
    rows.some((x) => x.loading || !x.role.trim() || (x.models.length && !x.model))
  const run = async () => {
    if (invalid) return
    lock(true)
    const ok = await act({
      op: 'relay',
      id: t.id,
      autoTakeover,
      text: text.trim(),
      steps: rows.map(({ name, model, role }) => ({ name, model, role })),
    })
    if (ok) started()
    lock(false)
  }
  return (
    <Modal title="任务接力" close={close}>
      <div className="relay-editor">
        <textarea
          aria-label="接力任务"
          value={text}
          maxLength={60000}
          placeholder="写下要共同完成的任务…"
          onChange={(e) => set(e.target.value)}
        />
        {rows.map((r, i) => (
          <React.Fragment key={r.key}>
            {i > 0 && <ArrowDown />}
            <div className="relay-step">
              <div className="row">
                <strong>{i + 1}</strong>
                <Avatar a={agent(r.name)} />
                <select
                  disabled={i === 0 || busy}
                  value={r.name}
                  aria-label={'第' + (i + 1) + '步应用'}
                  onChange={(e) => select(r, e.target.value as Name)}
                >
                  {s.agents
                    .filter((a) => a.ready)
                    .map((a) => (
                      <option key={a.name}>{a.name}</option>
                    ))}
                </select>
                <select
                  disabled={i === 0 || busy || r.loading || !r.models.length}
                  value={r.model}
                  title={r.model}
                  aria-label={'第' + (i + 1) + '步模型'}
                  onChange={(e) => patch(r.key, { model: e.target.value })}
                >
                  {!r.model && (
                    <option disabled value="">
                      {r.loading ? '读取中…' : r.models.length ? '选择模型' : '原生默认'}
                    </option>
                  )}
                  {r.models.map((m) => (
                    <option
                      key={m.id}
                      value={m.id}
                      disabled={agent(r.name).unavailableModels?.includes(m.id)}
                    >
                      {modelOption(agent(r.name), m)}
                    </option>
                  ))}
                </select>
                {i > 0 && rows.length > 2 && (
                  <button
                    className="plain"
                    aria-label={'删除第' + (i + 1) + '步'}
                    onClick={() => update(rows.filter((x) => x !== r))}
                  >
                    <X />
                  </button>
                )}
              </div>
              <input
                aria-label={'第' + (i + 1) + '步分工'}
                maxLength={300}
                placeholder="这一步要做什么"
                value={r.role}
                onChange={(e) => patch(r.key, { role: e.target.value })}
              />
              <small>
                {r.loading
                  ? '连接中'
                  : s.demo
                    ? '模拟环境'
                    : billingLabel(billing(agent(r.name), r.model, s.prefs))}
              </small>
            </div>
          </React.Fragment>
        ))}
        {rows.length < 8 && (
          <button
            className="plain"
            onClick={() => update([...rows, { ...first, key: seq.current++, role: '' }])}
          >
            <Plus />
            添加一步
          </button>
        )}
        <AutoTakeover relay checked={autoTakeover} change={setAutoTakeover} disabled={busy} />
        {autoTakeover && rows.every((row) => row.name === t.name) && (
          <small className="amber">目前只有一个应用。选择其他应用参与，才能在失败后转交。</small>
        )}
        <p>共用当前会话和工作目录。每步会收到任务与前序结果，分别使用对应应用的额度。</p>
        {feedback}
        <div className="end">
          <button onClick={close}>取消</button>
          <button className="primary" disabled={invalid} onClick={run}>
            {busy ? <LoaderCircle className="spin" /> : <Workflow />}开始接力 · {rows.length} 步
          </button>
        </div>
      </div>
    </Modal>
  )
}
