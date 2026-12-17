import { VoiceButton } from './voice.tsx'
import { SlashInput, type SlashHandle, type SlashAction } from './commands.tsx'
import React, { useState, useEffect, useRef, type ReactNode } from 'react'
import { DailyRewards } from './dailyRewards'

import {
  PanelLeft,
  Search,
  Pause,
  Play,
  ListPlus,
  SquareTerminal,
  BookOpenText,
  SlidersHorizontal,
  PanelRight,
  Pin,
  Route,
  LayoutDashboard,
  PanelsTopLeft,
  Blocks,
  ChartNoAxesColumn,
  Settings2,
  Plus,
  RefreshCw,
  ArrowUpRight,
  ArrowUp,
  Square,
  Ellipsis,
  FolderOpen,
  Paperclip,
  X,
  UsersRound,
  Clock3,
  LoaderCircle,
  Inbox,
  ChevronRight,
  ShieldCheck,
  Plug,
  Activity,
  Bot,
  Hourglass,
  TriangleAlert,
  PencilLine,
  Archive,
  Trash2,
  Link2Off,
} from 'lucide-react'
import { CaptureMemory, fmt, Avatar, Modal, Messages, Transcript, Approvals } from './chatParts.tsx'
import { Problem } from './problem.tsx'
import { QueueBar } from './queue.tsx'
import { resolvePending, type PendingRequest } from './pending.ts'
import {
  SessionControls,
  RelayEditor,
  ModelField,
  matchingCatalog,
  useCatalog,
  currentChoice,
  catalogKey,
} from './session.tsx'
import { TeamSetup, teamIssue, type TeamDraft } from './team.tsx'
import { ProjectHistory, draftKey, folderName, projectKey } from './projects.tsx'
import { AccessControl } from './access.tsx'
import { CliManager } from './cli.tsx'
import { BudgetPanel } from './budget.tsx'
import { TierPanel } from './tiers.tsx'
import { dispatchAgeMs, type Balance } from '../src/budget.ts'
import { PreferencesPage } from './preferences.tsx'
import { Inspector } from './inspector.tsx'
import { MemoryPanel, CapturePanel } from './memory.tsx'
import { rememberCommand } from '../src/memorySpec.ts'
import { CreateRoom, RoomChat } from './rooms.tsx'
import {
  autoJob,
  sendMode,
  billing,
  billingLabel,
  tokenWindows,
  fields,
  sources,
  days,
  reminders,
  recommend,
  type Snapshot,
  type AccessMode,
  type Bridge,
  type Thread,
  type ThreadView,
  type AgentView,
  type Action,
  type Name,
  type Quota,
  type Job,
} from '../src/types.ts'

declare global {
  interface Window {
    rita: Bridge
  }
}
const nav = [
  ['总览', LayoutDashboard],
  ['工作区', PanelsTopLeft],
  ['Agent 管理', Blocks],
  ['用量统计', ChartNoAxesColumn],
  ['设置', Settings2],
] as const
const label = (a: AgentView) =>
  a.error
    ? a.auth
    : a.warm && !a.open
      ? a.warm
      : a.busy
        ? '运行中'
        : a.open
          ? '已连接'
          : !a.ready
            ? a.installed
              ? '仅启动'
              : '缺少 CLI'
            : '待连接'
const display = (a: AgentView) => (a.name === 'DSH' ? 'DeepSeek Harness' : a.name)
const short = (t: Thread) => (t.title === '新会话' ? '新对话' : t.title)
const count = (v?: number) => (v == null ? '—' : v.toLocaleString('zh-CN'))
function Status({ a }: { a: AgentView }) {
  return (
    <span
      className={'badge ' + (a.error || !a.ready ? 'warn' : a.open ? 'green' : a.busy ? 'purple' : '')}
    >
      <i />
      {label(a)}
    </span>
  )
}
function Feed({
  t,
  act,
  onEdit,
  onQuote,
  locked,
  destination,
}: {
  t: Thread
  act: (p: Action) => Promise<any>
  onEdit?: (text: string) => Promise<boolean>
  onQuote?: (text: string) => void
  locked: boolean
  destination: string
}) {
  return (
    <Transcript revision={t.items} turns={t.items.filter((i) => i.kind === 'user').length}>
      {!t.items.length && !t.asks.length && (
        <div className="blank">
          <Plug />
          <h3>{t.state}</h3>
          <p>
            {t.online
              ? '空会话已创建，尚未发送任务。'
              : t.busy
                ? '正在等待原生服务响应…'
                : '历史记录保留在本机。'}
          </p>
        </div>
      )}
      <Messages
        items={t.items}
        team={t.team}
        fallback={t.name}
        onEdit={onEdit}
        onQuote={onQuote}
        locked={locked}
        destination={destination}
      />
      {t.busy && !t.asks.length && t.items.length > 0 && (
        <small className="row">
          <LoaderCircle className="spin" />
          {t.state}
        </small>
      )}
      <Approvals t={t} act={act} />
    </Transcript>
  )
}
function QuotaForm({
  a,
  initial,
  save,
  close,
  feedback,
}: {
  a: AgentView
  initial?: Quota
  save: (q: Quota) => void
  close: () => void
  feedback: ReactNode
}) {
  const [q, set] = useState<Quota>(
    initial || (!a.quota?.native && a.quota) || { name: a.name, at: 0, unit: '积分', source: '未知' },
  )
  return (
    <Modal title={a.name + ' · 手动记录'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save(q)
        }}
      >
        <div className="formgrid">
          {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
            <label key={k}>
              {fields[k]}
              {k === 'source' ? (
                <select value={q.source} onChange={(e) => set({ ...q, source: e.target.value })}>
                  {sources.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              ) : (
                <input
                  value={q[k] || ''}
                  maxLength={80}
                  placeholder={
                    k === 'account'
                      ? '仅填别名，不填密钥'
                      : k === 'model'
                        ? '留空适用整个应用'
                        : k === 'unit'
                          ? '积分、元、USD、次等'
                          : k === 'weekly'
                            ? '例 周一 00:00'
                            : k === 'monthly'
                              ? '例 每月 1 日'
                              : '未记录'
                  }
                  type={
                    k === 'date'
                      ? 'date'
                      : k === 'resetAt'
                        ? 'datetime-local'
                        : k === 'daily' || k === 'expiryTime'
                          ? 'time'
                          : ['left', 'total', 'day', 'week', 'month'].includes(k)
                            ? 'number'
                            : 'text'
                  }
                  min="0"
                  step="any"
                  onChange={(e) => set({ ...q, [k]: e.target.value })}
                />
              )}
            </label>
          ))}
        </div>
        {feedback}
        <div className="line">
          <small>只登记额度，请勿填写密钥。到期与重置分别记录，留空表示未知。</small>
          <button className="primary">保存记录</button>
        </div>
      </form>
    </Modal>
  )
}
export function App({
  initial,
  simpleStart = false,
  inspectorOpen = false,
  section = simpleStart ? 1 : 0,
  selected = '',
}: {
  initial?: Snapshot
  simpleStart?: boolean
  inspectorOpen?: boolean
  section?: number
  selected?: string
}) {
  const [snapshot, set] = useState<Snapshot | undefined>(initial),
    [switching, setSwitching] = useState(''),
    [page, go] = useState(section),
    [left, toggleLeft] = useState(true),
    [right, toggleRight] = useState(inspectorOpen),
    [automatic, auto] = useState(true),
    [simple, simplify] = useState(simpleStart),
    [target, chooseTarget] = useState<Name>('MiniMax Code'),
    [pending, waitFor] = useState(''),
    [routes, setRoutes] = useState<
      Record<
        string,
        { name: Name; model: string; models: ThreadView['models']; pending?: boolean } | undefined
      >
    >({}),
    [homeModel, selectHomeModel] = useState<{ key: string; model: string }>(),
    [pickedDirectory, rememberDirectory] = useState(''),
    [newModel, selectNewModel] = useState<{ key: string; model: string }>(),
    [starting, setStarting] = useState(false),
    [modal, show] = useState(''),
    [editingBalance, setEditingBalance] = useState<Quota>(),
    [error, fail] = useState(''),
    [notice, toast] = useState(''),
    [receipt, receiptSet] = useState<{ label: string; token?: string }>(),
    [clip, clipSet] = useState(''),
    [skipNew, skipNext] = useState(false),
    [focus, pick] = useState(selected),
    [chosen, select] = useState<Name[]>([]),
    [cwd, path] = useState(initial?.cwd || ''),
    [roomBase, setRoomBase] = useState(''),
    [nextAccess, setNextAccess] = useState<{ access: AccessMode; isolated: boolean }>({
      access: 'ask',
      isolated: true,
    }),
    [group, groupSet] = useState<string[]>([]),
    [drafts, draft] = useState<Record<string, string>>({}),
    [teams, setTeams] = useState<Record<string, TeamDraft | undefined>>({}),
    [batch, multi] = useState(false),
    [archive, arch] = useState(false),
    [query, search] = useState(''),
    [finding, find] = useState(false),
    [edit, change] = useState(''),
    [jobs, queue] = useState<Job[]>([]),
    [sending, lock] = useState(false)
  // Keep historical messages intact when a retired provider leaves the picker.
  const s = React.useMemo(
    () => snapshot && { ...snapshot, agents: snapshot.agents.filter((a) => a.name !== '豆包工作') },
    [snapshot],
  )
  const showSearch = () => {
    toggleLeft(true)
    find(true)
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.history-search')?.focus())
  }
  const closeSearch = () => {
    search('')
    find(false)
  }
  useEffect(() => {
    const off = window.rita.listen(set)
    window.rita
      .invoke({ op: 'read' })
      .then((v) => {
        set(v)
        path(v.cwd)
      })
      .catch((e) => fail(e.message))
    return off
  }, [])
  useEffect(() => {
    if (!receipt) return
    const timer = setTimeout(() => receiptSet(undefined), 8000)
    return () => clearTimeout(timer)
  }, [receipt])
  useEffect(() => {
    if (notice) {
      const id = setTimeout(() => toast(''), 2700)
      return () => clearTimeout(id)
    }
  }, [notice])
  useEffect(() => {
    document.documentElement.dataset.theme = s?.prefs.theme || 'system'
  }, [s?.prefs.theme])
  const [inspectorRequest,requestInspector]=useState<{tab:number}>()
  const slash = useRef<SlashHandle>(null)
  const [recording, setRecording] = useState(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const pendingRequest = useRef<PendingRequest | null>(null)
  useEffect(() => {
    if (!pending || !s) return
    const request = pendingRequest.current
    if (!request || request.id !== pending) return
    const target = s.threads.find((x) => x.id === pending)
    if (request.checked === 'checking' && (target?.busy || target?.online)) request.checked = true
    const decision = resolvePending(request, {
      item: target,
      focus,
      visible: page === 1 && !modal,
      draft: drafts[pending],
    })
    if (decision.kind === 'wait') return
    if (decision.kind === 'refresh') {
      // A pre-restart disconnect notification can arrive after the command.
      // Read once, never issue another restart or a second send.
      request.checked = 'checking'
      void window.rita.invoke({ op: 'read' }).then(
        (snapshot) => {
          if (pendingRequest.current !== request || request.checked !== 'checking') return
          request.checked = true
          set(snapshot)
        },
        () => {
          if (pendingRequest.current !== request || request.checked !== 'checking') return
          pendingRequest.current = null
          waitFor('')
          fail('无法确认连接状态，已保留草稿。')
        },
      )
      return
    }
    pendingRequest.current = null
    waitFor('')
    if (decision.kind === 'cancel') return toast(decision.reason)
    if (decision.kind === 'relay') {
      show('relay')
      return
    }
    const { item } = decision
    const job = {
      ...autoJob(
        item,
        s.agents.find((a) => a.name === item.name)!,
        s.prefs,
      ),
      text: request.text.trim(),
    }
    if (teams[pending] && item.sharedDirectory) {
      fail('工作目录中还有其他任务。请等任务结束后发送，或关闭自动协作。')
      return
    }
    if (item.sharedDirectory) {
      queue([job])
      show('confirm')
    } else void send([job])
  }, [pending, s, page, focus, modal, drafts, teams])
  async function act(a: Action) {
    fail('')
    try {
      const r = await window.rita.invoke(a)
      if (r?.memorySaved) receiptSet({ label: r.notice, token: r.undo })
      set(await window.rita.invoke({ op: 'read' }))
      return r ?? true
    } catch (e: any) {
      fail(e.message)
      return false
    }
  }
  const currentDir = s?.threads.find((x) => x.id === focus || x.roomId === focus)?.cwd || cwd
  const budgetVisible = modal === 'budget' || page === 3
  const showBalances = budgetVisible || modal === 'tiers'
  useEffect(() => {
    if (
      !showBalances ||
      !s?.prefs.refresh ||
      s.demo ||
      s.budget?.refreshing ||
      Date.now() - (s.budget?.refreshedAt || 0) < dispatchAgeMs
    )
      return
    void act({ op: 'budgetRefresh' })
  }, [showBalances, s?.prefs.refresh])
  const setWorkspace = (dir: string) => {
    if (projectKey(dir) !== projectKey(cwd)) selectHomeModel(undefined)
    setNextAccess({ access: 'ask', isolated: true })
    path(dir)
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (modal || starting || document.querySelector('dialog[open]') || !(e.ctrlKey || e.metaKey))
        return
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault()
        showSearch()
      }
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        simplify(true)
        setWorkspace(currentDir)
        pick('')
        go(1)
        groupSet([])
        multi(false)
        show('')
        closeSearch()
        arch(false)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [modal, currentDir, cwd, starting])
  useEffect(() => {
    if (page !== 1 || !focus || !s?.prefs.autoConnect) return
    void act({ op: 'enter', id: focus })
  }, [page, focus, s?.prefs.autoConnect])
  const single = modal === 'new' && chosen.length === 1 ? chosen[0] : undefined
  const requested =
    modal === 'new' ? single : page === 1 && simple && !focus && !automatic && !starting ? target : undefined
  // A typed path is not trusted until it has been selected as a project.
  const knownDir =
    cwd === s?.cwd ||
    cwd === pickedDirectory ||
    s?.projects?.includes(cwd) ||
    s?.threads.some((x) => x.cwd === cwd)
  const catalog = useCatalog(s, knownDir ? requested : undefined, cwd, nextAccess.isolated, modal !== 'new')
  if (!s) return <div className="blank">{error || '正在打开 Ritacode…'}</div>
  const { agents, threads, prefs, demo } = s
  const agent = (name: string) => agents.find((x) => x.name === name)!
  const room = s.rooms.find((x) => x.id === focus)
  const t = threads.find((x) => x.id === focus)
  const running = threads.filter((x) => x.busy),
    alerts = agents.filter((a) => reminders(a, prefs.idle).length),
    rec = recommend(agents, prefs.idle, prefs.allowApi, t?.autoRoute ? t.name : undefined)
  const active = group
    .map((id) => threads.find((x) => x.id === id))
    .filter((x): x is ThreadView => !!x && !x.archived)
  const open = (id: string, ids = [id]) => {
    setNextAccess({ access: 'ask', isolated: true })
    go(1)
    pick(threads.find((x) => x.id === id)?.roomId || id)
    groupSet(ids)
    multi(false)
    arch(false)
    fail('')
    show('')
  }
  const close = () => {
    clipSet('')
    show('')
    fail('')
  }
  const create = (name?: Name, dir = currentDir) => {
    setWorkspace(dir)
    selectNewModel(undefined)
    select(name ? [name] : [])
    show('new')
    fail('')
  }
  const openProject = (dir: string, makeGroup = false) => {
    if (starting) return
    fail('')
    if (makeGroup) {
      setRoomBase(dir)
      show('create-room')
      return
    }
    closeSearch()
    setWorkspace(dir)
    if (!simple) {
      create(undefined, dir)
      return
    }
    open('')
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>('.quick-composer textarea')?.focus(),
    )
  }
  const addProject = async () => {
    const dir = await act({ op: 'pickDir' })
    if (!dir) return
    const canonical = await act({ op: 'project', cwd: dir })
    if (typeof canonical === 'string') openProject(canonical)
  }
  const quota = (a: AgentView) => show('quota:' + a.name)
  const start = async (login = false) => {
    if (starting) return
    setStarting(true)
    const ids = await act(
      login
        ? { op: 'login', name: 'WorkBuddy' }
        : {
            op: 'start',
            names: chosen,
            cwd,
            skipMemory: skipNew,
            ...nextAccess,
            model: single
              ? catalog.key === newModel?.key
                ? newModel.model
                : currentChoice(catalog.value)
              : undefined,
          },
    )
    setStarting(false)
    if (ids) {
      if (!login) skipNext(false)
      open(ids[0], ids)
    }
  }
  const launch = (a: AgentView) => act({ op: 'launch', name: a.name })
  const available = (a: AgentView) =>
    a.ready && !a.launcherOnly && !a.regionRestricted && !a.error && !a.busy && a.auth !== '需登录'
  const freeDefault = agents.find((a) => available(a) && a.nativeFree && !a.quota)
  const preferred = agent(target)
  const currentAgent = automatic
    ? rec ||
      freeDefault ||
      (preferred && available(preferred) ? preferred : agents.find(available)) ||
      preferred ||
      agents[0]
    : preferred || agents[0]
  const homeCatalog = requested === currentAgent.name && modal !== 'new' && knownDir
  const preview = homeCatalog
    ? catalog.value
    : matchingCatalog(s, currentAgent, cwd, nextAccess.isolated)
  const plannedModel = homeCatalog && homeModel?.key === catalog.key ? homeModel.model : undefined
  const roomThreads = room ? threads.filter((x) => x.roomId === room.id) : []
  const roomRunning = room?.rounds.at(-1)?.state === '执行中'
  const workspace = currentDir
  const draftId = focus || draftKey(cwd)
  const dashboard =
    budgetVisible && s.budget ? (
      <BudgetPanel
        s={s}
        onRefresh={async () => {
          await act({ op: 'budgetRefresh' })
        }}
        onPolicy={async (policy) => {
          await act({ op: 'budgetPolicy', policy })
        }}
        onPriority={async (name, source) => {
          const priorities = { ...prefs.priorities }
          if (source) priorities[name] = source
          else delete priorities[name]
          await act({ op: 'prefs', prefs: { ...prefs, priorities } })
        }}
        onTiers={() => show('tiers')}

        onEdit={(a, b?: Balance) => {
          fail('')
          const existing =
            b?.origin === 'manual'
              ? s.history.find(
                  (q) =>
                    q.name === a.name &&
                    q.at === b.at &&
                    (q.source || '未知') === b.source &&
                    (q.plan || '') === b.plan &&
                    (q.model || '') === (b.model || '') &&
                    q.account === b.account,
                )
              : undefined
          setEditingBalance(
            existing || {
              name: a.name,
              at: 0,
              unit: b?.unit || '积分',
              source: b?.source || '未知',
              account: b?.account || '',
              model: b?.model || '',
              plan: b?.plan || '',
              left: b?.left?.toString(),
              total: b?.total?.toString(),
            },
          )
        }}
      />
    ) : null
  const accessMode = t?.access || room?.access || (!focus ? nextAccess.access : 'ask')
  const isolated = focus ? (t?.isolated ?? room?.isolated) !== false : nextAccess.isolated
  const skipMemory = t ? !!t.skipMemory : room ? roomThreads.some((x) => x.skipMemory) : skipNew
  const activeMemory = prefs.useMemory && !skipMemory
  const heading = page === 1 ? room?.title || (t ? short(t) : '新对话') : nav[page][0]
  const pickBot = async (a: AgentView, byCost = false) => {
    selectHomeModel(undefined)
    if (t) {
      if (switching) return
      setSwitching(t.id)
      try {
        if (t.name === a.name && t.online && !byCost) {
          await act({ op: 'manual', id: t.id })
          return
        }
        if (await act({ op: 'switch', id: t.id, name: a.name, auto: byCost }))
          requestAnimationFrame(() => composer.current?.focus())
      } finally {
        setSwitching('')
      }
    } else {
      auto(byCost)
      if(requested===a.name && catalog.error)catalog.reload()
      chooseTarget(a.name)
      requestAnimationFrame(()=>composer.current?.focus())
      if (!simple) simplify(true)
    }
  }
  const team = teams[draftId]
  const lead = t ? (t.autoRoute && rec ? rec : agent(t.name)) : currentAgent
  const editTeam = (value?: TeamDraft) => {
    setTeams((old) => ({ ...old, [draftId]: value }))
    close()
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLTextAreaElement>('.quick-composer textarea, .compose textarea')
        ?.focus(),
    )
  }
  const localCommand = rememberCommand(drafts[draftId] || '')
  const accessControl = (
    <AccessControl
      key={draftId}
      mode={accessMode}
      isolated={isolated}
      error={error}
      group={!!room}
      managed={!!room?.managed}
      disabled={
        !!(
          room?.archived ||
          t?.archived ||
          t?.busy ||
          t?.relay ||
          roomRunning ||
          roomThreads.some((x) => x.busy) ||
          starting ||
          pending ||
          sending ||
          batch
        )
      }
      onChange={(mode, isolated) =>
        focus
          ? act({ op: 'access', id: focus, mode, isolated })
          : setNextAccess({ access: mode, isolated })
      }
    />
  )
  const tierButton = () => {
    const text = drafts[draftId] || ''
    return (
      <button
        className="plain tier-start"
        aria-label={text.trim() ? '三档执行' : '模型分档'}
        disabled={starting || !!localCommand || !!t?.busy || !!t?.relay}
        title={
          text.trim()
            ? '新建三档任务，主控拆解、分工和复审，通常调用 4 次，退回修正时 6 次，可能使用付费额度'
            : '查看模型分档和分发设置'
        }
        onClick={async () => {
          if (!text.trim()) return show('tiers')
          setStarting(true)
          try {
            const id = await act({
              op: 'tiersDispatch',
              cwd: workspace || s.cwd,
              skipMemory,
              access: accessMode,
              task: { mode: 'chain', automatic: true, text },
            })
            if (id) {
              draft((old) => (old[draftId] === text ? { ...old, [draftId]: '' } : old))
              open(id)
            }
          } finally {
            setStarting(false)
          }
        }}
      >
        <Route />
      </button>
    )
  }
  const saveCommand = async (id: string) => {
    const text = drafts[id]
    if (await act({ op: 'remember', text, cwd: workspace }))
      draft((old) => (old[id] === text ? { ...old, [id]: '' } : old))
  }
  const quickStart = async (relay = false) => {
    if (starting || (!localCommand && !currentAgent?.ready) || !cwd || (!relay && !drafts[draftId]?.trim())) return
    setStarting(true)
    try {
      if (localCommand) return await saveCommand(draftId)
      if (team) {
        const problem = teamIssue(team, currentAgent, agents)
        if (problem) return fail(problem)
      }
      const model = plannedModel || (homeCatalog ? currentChoice(preview) : undefined)
      const ids = await act({
        op: 'start',
        names: [currentAgent.name],
        model,
        cwd,
        auto: automatic && !!rec,
        skipMemory: skipNew,
        ...nextAccess,
      })
      if (!ids) return
      const [id] = ids
      skipNext(false)
      const text = drafts[draftId] || ''
      draft((old) => ({ ...old, [draftId]: '', [id]: text }))
      setTeams((old) => ({ ...old, [draftId]: undefined, [id]: team }))
      open(id)
      selectHomeModel(undefined)
      if (text.trim() || relay) {
        pendingRequest.current = { id, name: currentAgent.name, model, text, relay }
        waitFor(id)
      }
    } finally {
      setStarting(false)
    }
  }
  const waiting = s.outbox?.[focus]
  const queued = !!waiting?.entries.length
  const activeTurn = !!(t && (t.relay || (t.busy && ['执行中', '待审批'].includes(t.state))))
  const staged = routes[focus]
  const waitingForResume = !!t?.checkpoint && !t.online
  const queueNext = activeTurn || queued || waitingForResume
  const reconnect = !!t && !t.online && !queueNext
  const connecting = reconnect && t.busy && t.state === '连接中'
  const freshSession = reconnect && t.session && !t.load && t.items.some((i) => i.kind === 'user')
  const planning = !!t && (queueNext || !!staged)
  const nextRoute = staged || t
  const needsModel =
    !!nextRoute?.models.length && !nextRoute.models.some((m) => m.id === nextRoute.model)
  const scheduleApp = async (name: Name) => {
    if (!t) return
    const ready = t.name === name ? t : matchingCatalog(s, agent(name), t.cwd, t.isolated !== false)
    const selection = { name, model: ready?.model || '', models: ready?.models || [], pending: !ready }
    setRoutes((old) => ({ ...old, [t.id]: selection }))
    if (!ready) {
      const result = await act({ op: 'catalog', name, cwd: t.cwd, isolated: t.isolated !== false })
      setRoutes((old) =>
        old[t.id] !== selection
          ? old
          : {
              ...old,
              [t.id]: result ? { name, model: result.model, models: result.models } : undefined,
            },
      )
    }
  }
  const canHandoff = !!(
    t &&
    !t.relay &&
    !t.checkpoint?.relay &&
    !['调度中', '协作中', '汇总中'].includes(t.team?.state || '') &&
    (activeTurn || t.checkpoint)
  )
  const handoff = async () => {
    if (
      !t ||
      !staged ||
      staged.pending ||
      !canHandoff ||
      switching ||
      sending ||
      waiting?.preparing ||
      needsModel
    )
      return
    const id = t.id
    setSwitching(id)
    try {
      if (!(await act({ op: 'switch', id, name: staged.name, model: staged.model || undefined }))) return
      setRoutes((old) => ({ ...old, [id]: undefined }))
      await act({ op: 'continue', id })
    } finally {
      setSwitching('')
    }
  }
  const scheduleModel = (model: string) => {
    if (t && nextRoute)
      setRoutes((old) => ({ ...old, [t.id]: { name: nextRoute.name, model, models: nextRoute.models } }))
  }
  const slashAction:SlashAction=(key)=>{
   if(key==='group')return openProject(workspace,true)
   if(key==='files'||key==='progress'){
     requestInspector({tab:key==='files'?1:2})
     toggleRight(true)
     return
   }
   show(key==='quota'?'budget':key)
 }
 const controls = (v?: ThreadView) => (
    <SessionControls
      s={s}
      a={v ? agent(staged?.name || v.name) : currentAgent}
      planning={planning}
      pending={v ? !!staged?.pending || v.state === '切换中' : homeCatalog && catalog.pending}
      problem={!v && homeCatalog ? catalog.error : undefined}
      read={
        !v && currentAgent.ready && !preview
          ? () => {
              if (homeCatalog) catalog.reload()
              else void pickBot(currentAgent)
            }
          : undefined
      }
      thread={v}
      automatic={v ? !planning && !!v.autoRoute : automatic && !!rec}
      pick={(value) => {
        if (planning) return void scheduleApp(value as Name)
        if (value === 'auto') {
          if (!rec) {
            fail('自动调度暂无有效余额记录，可直接指定应用，或在设置中登记额度。')
            return
          }
          void pickBot(rec, true)
        } else void pickBot(agent(value))
        selectHomeModel(undefined)
      }}
      model={v ? (staged || v).model : plannedModel || preview?.model || ''}
      models={v ? (staged || v).models : preview?.models || []}
      change={(value) => {
        if (planning) return scheduleModel(value)
        if (v) {
          if (switching) return
          setSwitching(v.id)
          void act({ op: 'model', id: v.id, value }).finally(() => setSwitching(''))
        } else {
          auto(false)
          chooseTarget(currentAgent.name)
          selectHomeModel({
            key: catalogKey(currentAgent, cwd, nextAccess.isolated),
            model: value,
          })
        }
      }}
      relay={() => (v ? show('relay') : void quickStart(true))}
      team={team?.request.agents}
      tierAction={tierButton()}
      access={accessControl}
      configureTeam={() => {
        fail('')
        show('team')
      }}
      locked={
        (!!v?.busy && !activeTurn) ||
        !!switching ||
        starting ||
        sending ||
        batch ||
        !!pending ||
        !!waiting?.preparing
      }
    />
  )
  const send = async (items: Job[]) => {
    if (sending) return
    if (team) {
      const item = threads.find((x) => x.id === items[0]?.id)
      if (
        !item ||
        items.length !== 1 ||
        batch ||
        modal === 'confirm' ||
        item.id !== focus ||
        item.sharedDirectory
      )
        return fail('自动协作不能与同发或其他占用当前目录的任务一起执行。')
      const problem = teamIssue(team, agent(item.name), agents)
      if (problem) return fail(problem)
      items = [{ ...items[0], team: team.request }]
    }
    lock(true)
    const original = drafts[focus]
    try {
      const done = await act({ op: 'send', jobs: items, parallel: modal === 'confirm' })
      if (done) {
        draft((old) => (old[focus] === original ? { ...old, [focus]: '' } : old))
        if (team) setTeams((old) => ({ ...old, [focus]: undefined }))
        close()
        multi(false)
      }
    } finally {
      lock(false)
    }
  }
  const submit = async () => {
    if (!t || t.archived || switching || sending || pending || !drafts[focus]?.trim()) return
    if (localCommand) {
      if (!t.busy) await saveCommand(t.id)
      return
    }
    if (reconnect && !staged) {
      if (t.busy && !connecting) return
      if (batch) return fail('请先等待会话全部连接，或取消同发。')
      const text = drafts[t.id]
      lock(true)
      try {
        // Reuse a connection already in flight. Starting a second connection here
        // can invalidate its model or leave the original message unsent.
        const ok =
          connecting ||
          (freshSession
            ? await act({ op: 'switch', id: t.id, name: t.name })
            : await act({ op: 'restart', id: t.id }))
        if (ok) {
          pendingRequest.current = {
            id: t.id,
            name: t.name,
            model: t.model || undefined,
            text,
            relay: false,
          }
          waitFor(t.id)
        }
      } finally {
        lock(false)
      }
      return
    }
    if (needsModel) return fail('请先选择可用的模型')
    if (planning && nextRoute) {
      if (staged?.pending || batch || waiting?.preparing) return
      const text = drafts[focus]
      lock(true)
      try {
        if (
          await act({
            op: 'enqueue',
            id: t.id,
            text,
            targets: [{ name: nextRoute.name, model: nextRoute.model }],
          })
        ) {
          draft((old) => (old[t.id] === text ? { ...old, [t.id]: '' } : old))
          setRoutes((old) => ({ ...old, [t.id]: undefined }))
        }
      } finally {
        lock(false)
      }
      return
    }
    if (t.busy) return
    if (team) {
      if (batch || t.sharedDirectory)
        return fail('请等占用当前目录的其他任务结束后发送，或关闭自动协作。')
      const problem = teamIssue(team, lead, agents)
      if (problem) return fail(problem)
    }
    if (t.autoRoute && !batch && rec && t.name !== rec.name) {
      const text = drafts[t.id]
      lock(true)
      try {
        if (await act({ op: 'switch', id: t.id, name: rec.name, auto: true })) {
          pendingRequest.current = { id: t.id, name: rec.name, text, relay: false }
          waitFor(t.id)
        }
      } finally {
        lock(false)
      }
      return
    }
    const targets = batch ? active : [t]
    const tasks = targets.map((x) => ({
      ...autoJob(x, agent(x.name), prefs),
      text: drafts[focus].trim(),
    }))
    if (sendMode(targets) === 'direct') void send(tasks)
    else {
      queue(tasks)
      show('confirm')
    }
  }
  const resend = async (text: string) => {
    if (!t || !t.online || t.busy || sending || pending || batch || t.archived) return false
    lock(true)
    try {
      if (rememberCommand(text)) return !!(await act({ op: 'remember', cwd: t.cwd, text }))
      let current = t,
        view = s
      if (t.autoRoute && rec && rec.name !== t.name) {
        if (!(await act({ op: 'switch', id: t.id, name: rec.name, auto: true }))) return false
        view = await window.rita.invoke({ op: 'read' })
        current = view.threads.find((x) => x.id === t.id)!
      }
      const chosen = view.agents.find((a) => a.name === current.name)!
      return !!(await act({
        op: 'send',
        jobs: [{ ...autoJob(current, chosen, view.prefs), text }],
        parallel: false,
      }))
    } catch (e: any) {
      fail(e.message)
      return false
    } finally {
      lock(false)
    }
  }
  const mainButton = (
    <button className="primary" onClick={() => create()}>
      <Plus />
      新建会话
    </button>
  )
  const configure = (a: AgentView) => (
    <button className="plain" onClick={() => quota(a)}>
      <PencilLine />
      记录
    </button>
  )
  const tool = (kind: 'pickDir' | 'pickFile') =>
    act({ op: kind }).then((p) => {
      if (typeof p !== 'string' || !p) return
      draft((old) => ({
        ...old,
        [draftId]: (old[draftId] || '') + ' @' + JSON.stringify(p).replaceAll('\\\\', '\\') + ' ',
      }))
      requestAnimationFrame(() => composer.current?.focus())
    })
  const feedback = error ? (
    <div className="error" role="alert">
      <TriangleAlert />
      <Problem text={error} />
      <button className="plain" onClick={() => fail('')}>
        <X />
      </button>
    </div>
  ) : null
  const shell = (
    <div
      className={[
        'shell',
        simple ? 'simple' : '',
        left ? '' : 'no-left',
        right && page === 1 ? 'has-rail' : '',
      ].join(' ')}
    >
      <aside>
        <div className="brand">
          <img src="icon.svg" />
          Ritacode
          <button
            className="plain history-toggle"
            aria-label="搜索会话"
            title="搜索会话 · Ctrl + K"
            aria-expanded={finding}
            onClick={finding ? closeSearch : showSearch}
          >
            <Search />
          </button>
          <DailyRewards />
        </div>
        {finding && (
          <div className="search">
            <Search />
            <input
              className="history-search"
              aria-label="搜索会话和消息"
              type="search"
              autoFocus
              placeholder={archive ? '搜索归档' : '搜索项目或会话'}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  closeSearch()
                }
              }}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <button className="plain" aria-label="关闭搜索" onClick={closeSearch}>
              <X />
            </button>
          </div>
        )}
        {demo && <div className="demo">演示模式 · 模拟回复</div>}
        {simple ? (
          <button className="quick-new" disabled={starting} onClick={() => openProject(workspace)}>
            <Plus />
            新对话
          </button>
        ) : (
          <nav>
            {nav.slice(0, 4).map(([name, I], i) => (
              <button key={name} onClick={() => go(i)} className={page === i ? 'on' : ''}>
                <I />
                {name}
                {i === 1 && running.length > 0 && <em>{running.length}</em>}
              </button>
            ))}
          </nav>
        )}
        <div className="conversation-actions">
          <button className="new-room" disabled={starting} onClick={() => openProject(workspace, true)}>
            <UsersRound />
            新建 Bot 群
          </button>
        </div>
        <ProjectHistory
          s={s}
          focus={page === 1 ? focus : ''}
          simple={simple}
          workspace={workspace}
          drafts={drafts}
          archive={archive}
          arch={arch}
          query={query}
          search={search}
          act={act}
          start={openProject}
          add={addProject}
          notify={toast}
          enter={(id, isArchived) => {
            if (!id) setWorkspace(workspace)
            if (id && id === focus && !isArchived && (t?.archived || room?.archived))
              void act({ op: 'enter', id })
            open(id)
            arch(isArchived)
          }}
        />
        <button
          className={'settings bottom-settings ' + (page === 4 ? 'on' : '')}
          onClick={() => {
            fail('')
            go(page === 4 ? 1 : 4)
          }}
        >
          <Settings2 />
          设置
          <ChevronRight />
        </button>
      </aside>
      <main>
        <div className="workbar">
          <button
            className="plain"
            aria-label={left ? '收起左栏' : '展开左栏'}
            onClick={() => toggleLeft(!left)}
          >
            <PanelLeft />
          </button>
          <b className="conversation-title" title={heading}>
            {heading}
          </b>
          {page === 1 && workspace !== s.cwd && (
            <>
              <ChevronRight />
              <span className="work-folder" title={workspace}>
                {workspace === s.cwd ? '默认工作目录' : folderName(workspace)}
              </span>
            </>
          )}
          {page === 1 && t && !t.online && (
            <small className="work-status" title={t.cwd}>
              {t.checkpoint && !t.online && !t.busy ? '已' + t.checkpoint.mode : t.state}
            </small>
          )}
          <span className="grow" />
          {page === 1 && (
            <button
              className={'plain memory-trigger' + (activeMemory ? '' : ' paused')}
              aria-label="会话记忆设置"
              title={activeMemory ? '将附加全局及当前项目记忆' : '不附加记忆与规则'}
              onClick={() => {
                fail('')
                show('memory')
              }}
            >
              <BookOpenText />
              {!activeMemory && <span>记忆暂停</span>}
            </button>
          )}
          {page === 1 && room && (
            <button
              className="plain"
              title="群设置"
              aria-label="群设置"
              onClick={() => show('roomSettings')}
            >
              <SlidersHorizontal />
            </button>
          )}
          {page === 1 && t && (
            <>
              {!t.online &&
                !t.busy &&
                !t.archived &&
                (t.load || !t.session || !t.items.some((i) => i.kind === 'user')) && (
                  <button className="plain" onClick={() => act({ op: 'restart', id: t.id })}>
                    <RefreshCw />
                    {t.session ? '恢复会话' : '重新连接'}
                  </button>
                )}
              {t.busy && (!activeTurn || t.relay || !simple) && (
                <button className="danger" onClick={() => act({ op: 'stop', id: t.id })}>
                  <Square />
                  {t.relay ? '停止接力' : '停止'}
                </button>
              )}
              <button
                className="plain"
                aria-label="会话操作"
                onClick={() => {
                  change(t.title)
                  show('manage')
                }}
              >
                <Ellipsis />
              </button>
            </>
          )}
          {page === 1 && t?.autoRoute && (
            <button
              className="plain accent"
              title="点击固定当前应用"
              onClick={() => act({ op: 'manual', id: t.id })}
            >
              <Route />
              自动调度
            </button>
          )}
          {page === 1 && (t || room) && !(t?.archived || room?.archived) && (
            <button
              className={'plain ' + (t?.pinned || room?.pinned ? 'accent' : '')}
              title={t?.pinned || room?.pinned ? '取消置顶' : '置顶会话'}
              onClick={() =>
                act(
                  room
                    ? { op: 'room', command: { kind: 'pin', id: room.id } }
                    : { op: 'pin', id: focus },
                )
              }
            >
              <Pin />
            </button>
          )}
          {page === 4 && (
            <button className="plain" onClick={() => go(1)}>
              返回工作区
            </button>
          )}
          {page === 1 && (
            <button
              className="plain"
              aria-label={right ? '隐藏右栏' : '展开右栏'}
              onClick={() => toggleRight(!right)}
            >
              <PanelRight />
            </button>
          )}
        </div>
        {!simple && page !== 4 && (
          <header>
            <h1>{nav[page][0]}</h1>
            <div className="row">
              {page !== 1 && (
                <button
                  className="plain"
                  title="刷新本地状态和记录"
                  onClick={async () => {
                    if (await act({ op: 'refresh' })) toast('本机状态已刷新，手动余额未改动')
                  }}
                >
                  <RefreshCw />
                  刷新
                </button>
              )}
              {mainButton}
            </div>
          </header>
        )}
        {!modal && feedback}
        {page === 0 && (
          <div className="page">
            <div className="metrics">
              {[
                [Bot, '可用入口', agents.filter((x) => x.ready).length, ' / ' + agents.length],
                [Activity, '运行中', running.length, ' 个任务'],
                [ShieldCheck, '等待审批', threads.reduce((n, x) => n + x.asks.length, 0), ' 项'],
                [
                  Hourglass,
                  '即将到期',
                  agents.filter((x) => {
                    const d = days(x.quota?.date)
                    return d != null && d >= 0 && d <= 3
                  }).length,
                  ' 个账户',
                ],
              ].map(([I, l, n, u]: any, i) => (
                <button
                  key={l}
                  className={'metric m' + i}
                  onClick={() => {
                    const x = running.find((x) => (i === 2 ? x.asks.length : true))
                    if ((i === 1 || i === 2) && x) open(x.id)
                    else go([2, 1, 1, 3][i])
                  }}
                >
                  <span>
                    <I />
                    {l}
                  </span>
                  <b>
                    {n}
                    <small>{u}</small>
                  </b>
                </button>
              ))}
            </div>
            <section className="panel">
              <div className="line panelhead">
                <h2>Agent 与额度</h2>
                <button className="plain" onClick={() => go(2)}>
                  管理入口
                  <ChevronRight />
                </button>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>连接状态</th>
                    <th>剩余额度</th>
                    <th>到期日期</th>
                    <th>最近发送</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {agents.map((a) => (
                    <tr key={a.name}>
                      <td>
                        <div className="row">
                          <Avatar a={a} />
                          <b>{display(a)}</b>
                        </div>
                      </td>
                      <td>
                        <Status a={a} />
                      </td>
                      <td>
                        {a.quota?.left ? (
                          <>
                            {a.quota.left} {a.quota.unit}
                            <small> · 手动</small>
                          </>
                        ) : (
                          <span className="sub">未记录</span>
                        )}
                      </td>
                      <td className={(days(a.quota?.date) ?? 99) <= 3 ? 'amber' : ''}>
                        {a.quota?.date || '—'}
                      </td>
                      <td>{fmt(a.last)}</td>
                      <td>
                        <div className="row">
                          {configure(a)}
                          <button
                            className="plain accent"
                            disabled={!a.ready && (!a.installed || demo)}
                            onClick={() => (a.ready ? create(a.name) : launch(a))}
                            aria-label={(a.ready ? '连接 ' : '打开原应用 ') + a.name}
                            title={a.ready ? '连接' : '打开原应用'}
                          >
                            <ArrowUpRight />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <div className="duo">
              <section className="panel">
                <div className="line panelhead">
                  <h2>运行任务</h2>
                  <small>{running.length} / 8</small>
                </div>
                {!running.length && (
                  <div className="empty">
                    <Inbox />
                    暂无运行任务
                  </div>
                )}
                {running.map((x) => (
                  <button className="entry" key={x.id} onClick={() => open(x.id)}>
                    <Avatar a={agent(x.name)} />
                    <span>
                      {x.title === '新会话' && drafts[x.id]?.trim()
                        ? drafts[x.id].trim().split('\n')[0]
                        : short(x)}
                    </span>
                    <small>{x.state}</small>
                    <ChevronRight />
                  </button>
                ))}
              </section>
              <section className="panel">
                <div className="line panelhead">
                  <h2>额度提醒</h2>
                  <button className="plain" onClick={() => go(3)}>
                    用量统计
                    <ChevronRight />
                  </button>
                </div>
                {rec && (
                  <button className="entry accent" onClick={() => create(rec.name)}>
                    建议优先使用 {rec.name} · 依据近期手动记录
                  </button>
                )}
                {!alerts.length && !rec && (
                  <div className="empty">
                    <Clock3 />
                    暂无到期或闲置提醒
                  </div>
                )}
                {alerts.map((a) => (
                  <button key={a.name} className="entry" onClick={() => quota(a)}>
                    {a.name}
                    <span className="amber">{reminders(a, prefs.idle).join(' · ')}</span>
                  </button>
                ))}
              </section>
            </div>
          </div>
        )}
        {page === 1 &&
          (room ? (
            <RoomChat slashAction={slashAction}
              key={room.id}
              details={modal === 'roomSettings'}
              close={close}
              feedback={feedback}
              room={room}
              access={accessControl}
              s={s}
              act={act}
              leave={() => {
                setWorkspace(workspace)
                open('')
              }}
              value={drafts[room.id] || ''}
              setValue={(value) => draft((old) => ({ ...old, [room.id]: value }))}
            />
          ) : simple && !t ? (
            <div className="quick">
              <div className="quick-inner">
                <div className="welcome">
                  <h1>今天想完成什么？</h1>
                </div>
                {!currentAgent.ready && currentAgent.installed ? (
                  <div className="quick-composer launch-only">
                    {controls()}
                    <p>{display(currentAgent)} 暂时只能在原应用中使用。草稿会留在这里。</p>
                    <button className="primary" onClick={() => launch(currentAgent)}>
                      <ArrowUpRight />
                      打开原应用
                    </button>
                  </div>
                ) : (
                  <div className="quick-composer">
                    <SlashInput readOnly={recording} action={slashAction} choose={slash}
                      autoFocus
                      disabled={starting}
                      ref={composer}
                      aria-label="新对话内容"
                      placeholder={'发消息给 ' + currentAgent.name + '，输入 / 查看命令'}
                      value={drafts[draftId] || ''}
                      update={value=>draft(old=>({...old,[draftId]:value}))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void quickStart()
                        }
                      }}
                    />
                    <div className="line quick-actions">
                      <button
                        className="plain"
                        disabled={starting}
                        title="引用文件路径"
                        aria-label="引用文件"
                        onClick={() => tool('pickFile')}
                      >
                        <Paperclip />
                      </button>
                      <button
                        disabled={starting}
                        className="plain quick-dir"
                        title={'工作目录 · ' + cwd}
                        aria-label="选择工作目录"
                        onClick={addProject}
                      >
                        <FolderOpen />
                        {cwd !== s.cwd && <span>{cwd.split(/[\\/]/).filter(Boolean).pop()}</span>}
                      </button>
                      {controls()}
                      {!demo && (
                        <small className="source-hint">
                          {localCommand
                            ? '仅存于 Ritacode'
                            : billingLabel(
                                billing(currentAgent, plannedModel || preview?.model || '', prefs),
                              )}
                        </small>
                      )}
                      <VoiceButton key={draftId} input={composer} lock={setRecording} disabled={starting}
                        update={value=>draft(old=>({...old,[draftId]:value}))} />
                      <button
                        className="primary quick-send"
                        aria-label={localCommand?.label || '发送'}
                        title={localCommand?.label || '发送'}
                        disabled={recording || starting || (!localCommand && !currentAgent?.ready) || !cwd || !drafts[draftId]?.trim()}
                        onMouseDown={e=>e.preventDefault()} onClick={()=>{if(!slash.current?.())void quickStart()}}
                      >
                        {starting ? <LoaderCircle className="spin" /> : <ArrowUp />}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : !t ? (
            <div className="blank">
              <PanelsTopLeft />
              <h2>选择会话或新建连接</h2>
              <p>可同时选择多个 Agent，各自保留独立上下文。</p>
              {mainButton}
            </div>
          ) : (
            <div className="chat">
              {active.length > 1 && (
                <div className="tabs">
                  {active.map((x) => (
                    <button key={x.id} className={x.id === focus ? 'on' : ''} onClick={() => pick(x.id)}>
                      {x.name} · {x.state}
                    </button>
                  ))}
                </div>
              )}
              <Feed
                key={t.id}
                t={t}
                act={act}
                locked={!!(t.busy || !t.online || sending || pending || batch)}
                destination={t.autoRoute && rec ? rec.name : t.name}
                onEdit={t.archived ? undefined : resend}
                onQuote={
                  t.archived || !t.online
                    ? undefined
                    : (text) => {
                        draft((old) => ({
                          ...old,
                          [t.id]: (old[t.id] ? old[t.id] + '\n\n' : '') + text,
                        }))
                        requestAnimationFrame(() => {
                          const field = composer.current
                          field?.focus()
                          field?.setSelectionRange(field.value.length, field.value.length)
                        })
                      }
                }
              />
              {t.handoff && !t.relay && (
                <div className="handoff-note">
                  <Route />
                  <span>将向 {t.name} 交接进度和近期对话</span>
                  <button
                    className="plain"
                    disabled={t.busy}
                    onClick={() => act({ op: 'dropContext', id: t.id })}
                  >
                    不共享
                  </button>
                </div>
              )}
              {!t.archived && activeTurn && (
                <div className="turn-line">
                  <LoaderCircle className="spin" />
                  <span>
                    {t.name} · {t.state}
                    {t.relay ? ' · 第 ' + t.relay.index + '/' + t.relay.total + ' 步' : ''}
                  </span>
                  <button
                    className="plain"
                    title="中断当前调用并保留进度"
                    onClick={() => act({ op: 'pause', id: t.id })}
                  >
                    <Pause />
                    暂停
                  </button>
                  <button
                    className="plain danger"
                    aria-label="终止本轮"
                    onClick={() => act({ op: 'stop', id: t.id })}
                  >
                    <Square />
                    终止
                  </button>
                </div>
              )}
              {!t.archived && !t.busy && t.checkpoint && (
                <div className="turn-line checkpoint">
                  <span title={t.items[t.checkpoint.userIndex]?.value}>
                    已{t.checkpoint.mode} ·{' '}
                    {t.checkpoint.relay
                      ? '从第 ' + (t.checkpoint.relay.index + 1) + ' 步继续'
                      : t.items[t.checkpoint.userIndex]?.value}
                  </span>
                  <button
                    className="plain"
                    disabled={sending || !!switching || !!waiting?.preparing}
                    title="根据上次任务和进度发起新请求，已完成的操作不会回滚"
                    onClick={async () => {
                      lock(true)
                      try {
                        await act({ op: 'continue', id: t.id })
                      } finally {
                        lock(false)
                      }
                    }}
                  >
                    <Play />
                    继续任务
                  </button>
                </div>
              )}
              {!t.archived && staged && (
                <div className="turn-line next-choice">
                  <span>
                    {canHandoff ? '已选' : '下一条'} · {staged.name}
                    {staged.pending
                      ? ' · 读取模型中…'
                      : staged.model
                        ? ' / ' +
                          (staged.models.find((m) => m.id === staged.model)?.name || staged.model)
                        : ''}
                  </span>
                  {canHandoff && (
                    <button
                      className="plain handoff-now"
                      disabled={
                        sending ||
                        !!switching ||
                        !!waiting?.preparing ||
                        staged.pending ||
                        needsModel ||
                        (staged.name === t.name && staged.model === t.model)
                      }
                      onClick={() => void handoff()}
                      title="保留已完成步骤，切换后继续当前任务"
                    >
                      <Play />
                      现在接手
                    </button>
                  )}
                  <button
                    className="plain"
                    disabled={sending || !!switching || !!waiting?.preparing}
                    title="恢复当前会话的应用和模型，不影响已排队的消息"
                    onClick={() => setRoutes((old) => ({ ...old, [t.id]: undefined }))}
                  >
                    <X />
                    取消预选
                  </button>
                </div>
              )}
              {!t.archived && <QueueBar key={'queue-' + t.id} s={s} id={t.id} act={act} busy={t.busy} />}
              {pending === t.id && (
                <div className="turn-line" role="status">
                  <LoaderCircle className="spin" />
                  <span>等待连接，完成后发送</span>
                  <button
                    className="plain"
                    onClick={() => {
                      pendingRequest.current = null
                      waitFor('')
                    }}
                  >
                    取消发送
                  </button>
                </div>
              )}
              {reconnect &&
                !t.archived &&
                !t.busy &&
                (freshSession ||
                  t.state === '失败' ||
                  (t.name === 'WorkBuddy' && agent(t.name).auth === '需登录')) && (
                  <div className="turn-line">
                    <span>
                      {freshSession
                        ? '原应用不支持恢复，发送时将用近期对话新建连接。'
                        : '连接暂时不可用，草稿已保留。'}
                    </span>
                    {t.state === '失败' && t.load && (
                      <button onClick={() => pickBot(agent(t.name))}>用近期对话继续</button>
                    )}
                    {!demo && t.state === '失败' && agent(t.name).installed && (
                      <button onClick={() => launch(agent(t.name))}>打开原应用</button>
                    )}
                    {t.name === 'WorkBuddy' && agent(t.name).auth === '需登录' && (
                      <button onClick={() => start(true)}>微信登录</button>
                    )}
                  </div>
                )}
              {!t.archived ? (
                <div className="compose task-composer">
                  <SlashInput readOnly={recording} action={slashAction} choose={slash}
                    autoFocus
                    ref={composer}
                    aria-label="输入任务"
                    placeholder={
                      reconnect
                        ? t.busy
                          ? '正在连接，可以先写任务…'
                          : '输入任务，发送时自动连接…'
                        : waitingForResume
                          ? '写下一条消息，Enter 排队。要继续原任务请点上方「继续任务」'
                          : queueNext
                            ? '写下一条消息，Enter 排队，Shift + Enter 换行'
                            : demo
                              ? '输入“审批”或“等待”进行模拟测试'
                              : '输入任务，/ 查看命令'
                    }
                    value={drafts[focus] || ''}
                    update={value=>draft(old=>({...old,[focus]:value}))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void submit()
                      }
                    }}
                  />
                  <div className="line task-tools">
                    <div className="row task-files">
                      <button
                        aria-label="文件"
                        title="引用文件路径"
                        className="plain"
                        onClick={() => tool('pickFile')}
                      >
                        <Paperclip />
                      </button>
                      <button
                        aria-label="目录"
                        className="plain"
                        title="引用目录路径"
                        onClick={() => tool('pickDir')}
                      >
                        <FolderOpen />
                      </button>
                      {active.length > 1 && (
                        <label className="row">
                          <input
                            type="checkbox"
                            disabled={!!team || planning}
                            checked={batch}
                            onChange={(e) => multi(e.target.checked)}
                          />
                          同发 {active.length} 个会话
                        </label>
                      )}
                    </div>
                    {controls(t)}
                    <div className="row">
                      <small
                        className="source-hint"
                        title="额度按应用设置自动处理，实际扣费由原应用决定"
                      >
                        {localCommand
                          ? '仅存于 Ritacode'
                          : planning
                            ? '下一条'
                            : t.relay
                              ? '接力 ' + t.relay.index + '/' + t.relay.total + ' · ' + t.relay.name
                              : batch
                                ? '按应用自动计费'
                                : demo
                                  ? '模拟环境'
                                  : t.autoRoute && rec && rec.name !== t.name
                                    ? '下一步 · ' + rec.name + ' · ' + rec.quota?.source
                                    : billingLabel(billing(agent(t.name), t.model, prefs))}
                      </small>
                      <VoiceButton key={focus} input={composer} lock={setRecording} disabled={sending}
                        update={value=>draft(old=>({...old,[focus]:value}))} />
                      <button
                        className="primary"
                        title={
                          needsModel && !localCommand && !reconnect
                            ? '请先选择模型'
                            : queueNext
                              ? '按 Enter 排队'
                              : '按 Enter 发送，Shift + Enter 换行'
                        }
                        onMouseDown={e=>e.preventDefault()} onClick={()=>{if(!slash.current?.())void submit()}}
                        disabled={
                          recording || sending ||
                          (t.busy && ((!activeTurn && !connecting) || !!localCommand)) ||
                          !!staged?.pending ||
                          !!waiting?.preparing ||
                          !!pending ||
                          !drafts[focus]?.trim() ||
                          !!switching ||
                          (!localCommand && needsModel && !reconnect)
                        }
                      >
                        {sending ? (
                          <LoaderCircle className="spin" />
                        ) : queueNext ? (
                          <ListPlus />
                        ) : (
                          <ArrowUp />
                        )}
                        {pending
                          ? '待发送'
                          : sending
                            ? '提交中'
                            : localCommand
                              ? localCommand.label
                              : queueNext
                                ? '排队'
                                : reconnect
                                  ? connecting
                                    ? '连接后发送'
                                    : '连接并发送'
                                  : '发送'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bottom">
                  此会话已归档。
                  {!!drafts[t.id] && !t.busy && (
                    <button
                      onClick={() => {
                        auto(false)
                        chooseTarget(t.name)
                        draft((old) => ({ ...old, [draftKey(t.cwd)]: old[t.id] }))
                        setTeams((old) => ({ ...old, [draftKey(t.cwd)]: old[t.id] }))
                        setWorkspace(t.cwd)
                        open('')
                      }}
                    >
                      带回草稿
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        {page === 2 && (
          <div className="page">
            <div className="intro">
              <button className="plain" onClick={() => show('cli')}>
                <SquareTerminal />
                管理 Agent CLI
              </button>
              连接会创建空会话或检查按次调用入口。停止只作用于 Ritacode 管理的会话。
            </div>
            {agents.map((a) => (
              <section className="panel setting" key={a.name}>
                <div className="line">
                  <Avatar a={a} />
                  <h2>{display(a)}</h2>
                  <Status a={a} />
                  <span className="grow" />
                  {a.name === 'WorkBuddy' && !a.custom && !demo && (
                    <button onClick={() => start(true)}>微信登录</button>
                  )}
                  {!demo && a.installed && (
                    <button onClick={() => launch(a)}>
                      <ArrowUpRight />
                      打开原应用
                    </button>
                  )}
                  {a.ready && (
                    <button onClick={() => create(a.name)}>
                      <Plug />
                      连接
                    </button>
                  )}
                </div>
                <div className="facts">
                  <span>
                    {a.desktop
                      ? '桌面端　' + (a.desktopVersion || (a.installed ? '已检测' : '未检测'))
                      : '独立 Agent CLI'}
                  </span>
                  <span>CLI　{a.version || a.agentVersion || (a.ready ? '已检测' : '缺失')}</span>
                  <span>{a.auth}</span>
                  {a.channel && <span>CLI 渠道　{a.channel}</span>}
                  {!!a.preview?.models.length && (
                    <span title="在连接窗口可选择模型">{a.preview.models.length} 个可选模型</span>
                  )}
                  <span>
                    {a.open} 个工作会话{a.warm === '在线' ? ' · 已预连接' : ''}
                  </span>
                </div>
                <small className="path">{a.help}</small>
                {a.error && <p className="amber">{a.error}</p>}
                <div className="row path">
                  <code title={a.entry}>{a.entry || '未检测到 CLI'}</code>
                  {!a.launcherOnly && (
                    <button
                      className="plain"
                      disabled={demo}
                      onClick={async () => {
                        const value = await act({ op: 'pickCLI' })
                        if (value) await act({ op: 'path', name: a.name, value })
                      }}
                    >
                      指定入口
                    </button>
                  )}
                  {a.custom && (
                    <button onClick={() => act({ op: 'path', name: a.name, value: '' })}>
                      自动检测
                    </button>
                  )}
                </div>
                {threads
                  .filter((t) => t.name === a.name && (t.busy || t.online))
                  .map((x) => (
                    <div className="entry" key={x.id}>
                      <button className="plain" onClick={() => open(x.id)}>
                        {short(x)} · {x.state}
                      </button>
                      <span className="grow" />
                      <button onClick={() => act({ op: 'stop', id: x.id })}>停止</button>
                    </div>
                  ))}
              </section>
            ))}
          </div>
        )}
        {page === 3 && (
          <div className="page">
            <section className="panel">{modal !== 'budget' && dashboard}</section>
            <details className="budget-history">
              <summary>历史统计与手动登记记录</summary>
              <section className="panel">
                <div className="panelhead">
                  <h2>当前额度</h2>
                </div>
                <table>
                  <thead>
                    <tr>
                      {['Agent', '来源', '剩余 / 总量', '今日', '本周', '本月', '最后记录', ''].map(
                        (x) => (
                          <th key={x}>{x}</th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {agents.map((a) => {
                      const q = a.quota
                      return (
                        <tr key={a.name}>
                          <td>
                            <div className="row">
                              <Avatar a={a} />
                              {a.name}
                            </div>
                          </td>
                          <td>{q?.source || '未知'}</td>
                          <td>
                            {q ? q.left || '—' : '—'} / {q?.total || '—'} {q?.unit}
                          </td>
                          <td>{q?.day || '—'}</td>
                          <td>{q?.week || '—'}</td>
                          <td>{q?.month || '—'}</td>
                          <td>{fmt(q?.at)}</td>
                          <td>{configure(a)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </section>
              <section className="panel">
                <div className="panelhead line">
                  <h2>会话 Token 统计</h2>
                  <small>仅计入本地保留且原生端报告总量的轮次</small>
                </div>
                <table>
                  <thead>
                    <tr>
                      <th>Agent</th>
                      <th>今日</th>
                      <th>本周</th>
                      <th>本月</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agents.map((a) => (
                      <tr key={a.name}>
                        <td>
                          <div className="row">
                            <Avatar a={a} />
                            {a.name}
                          </div>
                        </td>
                        {tokenWindows(threads, new Date(), a.name).map((n, i) => (
                          <td key={i}>{count(n)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              <section className="panel">
                <div className="panelhead">
                  <h2>{demo ? '模拟' : '原生'}用量回报</h2>
                </div>
                {!agents.some((a) => a.usage) && <div className="empty">尚未收到 ACP 用量事件</div>}
                {agents
                  .filter((a) => a.usage)
                  .map((a) => (
                    <div className="entry" key={a.name}>
                      {a.name}
                      <span>
                        最近上下文　{count(a.usage?.used)} / {count(a.usage?.size)} tokens
                      </span>
                      <span>
                        {a.usage?.amount ?? '—'} {a.usage?.currency}
                      </span>
                      <small>{fmt(a.usage?.at)}</small>
                    </div>
                  ))}
              </section>
              <section className="panel">
                <div className="panelhead">
                  <h2>手动记录历史</h2>
                </div>
                {!s.history.length && <div className="empty">暂无记录</div>}
                {s.history.map((q, i) => (
                  <details className="record" key={i}>
                    <summary>
                      {fmt(q.at)}　　 {q.name}　　 {q.account || '—'}　 {q.plan}　　 剩余 {q.left || '—'}{' '}
                      {q.unit}　　 到期 {q.date || '—'}
                    </summary>
                    <p>
                      {Object.keys(fields)
                        .map((k) => {
                          const key = k as keyof typeof fields
                          return q[key] ? fields[key] + ' ' + q[key] : ''
                        })
                        .filter(Boolean)
                        .join('　·　')}
                    </p>
                  </details>
                ))}
              </section>
            </details>
          </div>
        )}
        {page === 4 && (
          <PreferencesPage
            s={s}
            act={act}
            quota={quota}
            manage={() => show('cli')}
            simple={simple}
            openTool={(tool) => {
              fail('')
              show(tool)
            }}
            switchMode={() => {
              simplify(!simple)
              go(simple ? 0 : 1)
              fail('')
            }}
          />
        )}
      </main>
      {right && page === 1 && (
        <Inspector request={inspectorRequest}
          s={s}
          t={t}
          room={room}
          cwd={workspace}
          isolated={isolated}
          current={room ? undefined : t?.name || currentAgent.name}
          act={act}
          onSelect={pickBot}

          onQuota={quota}
          onClose={() => toggleRight(false)}
          auto={t ? !!t.autoRoute : automatic && !!rec}
          locked={!!t?.busy || !!t?.archived || !!switching || starting || sending || !!pending}
          attach={
            t?.archived || room?.archived
              ? undefined
              : (file) => {
                  draft((old) => ({
                    ...old,
                    [draftId]:
                      (old[draftId] || '') + ' ' + JSON.stringify(file).replaceAll('\\\\', '\\') + ' ',
                  }))
                  toast('已引用文件路径')
                }
          }
        />
      )}

      {modal === 'cli' && (
        <CliManager
          cwd={workspace}
          agents={agents}
          autoConnect={prefs.autoConnect}
          close={close}
          chat={(name) => {
            close()
            if (room || t?.archived || (page !== 1 && (page !== 4 || !simple))) {
              open('')
              setWorkspace(workspace)
              auto(false)
              chooseTarget(name)
              selectHomeModel(undefined)
              simplify(true)
              return
            }
            if (t?.busy || starting || sending || pending) {
              fail('请等待当前任务结束后再切换助手。')
              return
            }
            go(1)
            void pickBot(agent(name))
          }}
        />
      )}
      {modal === 'create-room' && (
        <CreateRoom
          s={s}
          cwd={roomBase}
          act={act}
          close={close}
          skipMemory={skipNew}
          open={(id) => {
            skipNext(false)
            open(id)
          }}
          feedback={feedback}
        />
      )}
      {modal === 'new' && (
        <Modal title="新建会话" close={close}>
          <p>选择 Agent，最多同时连接 8 个会话</p>
          <div className="options">
            {agents.map((a) => (
              <label className={chosen.includes(a.name) ? 'checked' : ''} key={a.name}>
                <Avatar a={a} />
                {a.name}
                <span className="grow" />
                <small>
                  {a.ready ? (a.open ? '已连接' : '可连接') : a.installed ? '仅启动' : '缺少 CLI'}
                </small>
                <input
                  type="checkbox"
                  checked={chosen.includes(a.name)}
                  disabled={!a.ready || (chosen.length >= 8 && !chosen.includes(a.name))}
                  onChange={(e) =>
                    select(e.target.checked ? [...chosen, a.name] : chosen.filter((n) => n !== a.name))
                  }
                />
              </label>
            ))}
          </div>
          <p>工作目录</p>
          <div className="row">
            <input className="grow" value={cwd} onChange={(e) => setWorkspace(e.target.value)} />
            <AccessControl
              key={cwd}
              mode={nextAccess.access}
              isolated={nextAccess.isolated}
              onChange={(access, isolated) => setNextAccess({ access, isolated })}
            />
            <button
              onClick={async () => {
                const d = await act({ op: 'pickDir' })
                if (typeof d === 'string' && d) {
                  rememberDirectory(d)
                  setWorkspace(d)
                }
              }}
            >
              <FolderOpen />
              选择
            </button>
          </div>
          {single && (
            <div className="new-model">
              <span>模型</span>
              <ModelField
                key={single}
                a={agent(single)}
                model={
                  (newModel?.key === catalog.key ? newModel.model : '') || catalog.value?.model || ''
                }
                models={catalog.value?.models || []}
                locked={starting}
                pending={catalog.pending}
                problem={catalog.error}
                load={catalog.error ? catalog.reload : undefined}
                empty={knownDir ? '原生默认模型' : '连接后可选模型'}
                change={(model) => selectNewModel({ key: catalog.key, model })}
              />
            </div>
          )}
          <p>仅创建空会话。原生工具可能读取项目规则和本机配置，请选择可信目录。</p>
          {feedback}
          <div className="end">
            <button onClick={close}>取消</button>
            <button
              className="primary"
              disabled={starting || !chosen.length || !cwd.trim()}
              onClick={() => start()}
            >
              连接{chosen.length > 1 ? ' ' + chosen.length + ' 个' : ''}
            </button>
          </div>
        </Modal>
      )}
      {modal === 'budget' && (
        <Modal title="额度中心" close={close}>
          {!editingBalance && feedback}
          {dashboard}
        </Modal>
      )}
      {modal === 'tiers' && (
        <Modal title="模型分档与任务分发" close={close}>
          <TierPanel
            s={s}
            cwd={workspace || s.cwd}
            initialText={drafts[draftId] || ''}
            onSaveRequirements={async (requirements) => {
              await window.rita.invoke({ op: 'tierRequirementsSave', requirements })
              set(await window.rita.invoke({ op: 'read' }))
            }}
            onSave={async (tiers) => {
              await window.rita.invoke({ op: 'tiersSave', tiers })
              set(await window.rita.invoke({ op: 'read' }))
            }}
            onDispatch={async (task) => {
              const id = await window.rita.invoke({
                op: 'tiersDispatch',
                task,
                cwd: workspace || s.cwd,
                skipMemory: skipMemory,
                access: t?.access ?? room?.access ?? nextAccess.access,
              })
              set(await window.rita.invoke({ op: 'read' }))
              open(id)
            }}
          />
        </Modal>
      )}
      {editingBalance && (
        <QuotaForm
          initial={editingBalance}
          a={agent(editingBalance.name)}
          feedback={feedback}
          close={() => {
            setEditingBalance(undefined)
            fail('')
          }}
          save={async (q) => {
            if (await act({ op: 'quota', quota: q })) {
              setEditingBalance(undefined)
              toast('额度记录已保存')
            }
          }}
        />
      )}
      {modal.startsWith('quota:') && (
        <QuotaForm
          feedback={feedback}
          a={agent(modal.slice(6))}
          close={close}
          save={async (q) => {
            if (await act({ op: 'quota', quota: q })) {
              close()
              toast('额度记录已保存')
            }
          }}
        />
      )}
      {modal === 'capture' && (
        <CapturePanel
          cwd={workspace}
          text={clip}
          act={act}
          close={close}
          feedback={feedback}
          enabled={activeMemory}
        />
      )}
      {modal === 'memory' && (
        <MemoryPanel
          key={workspace}
          skip={skipMemory}
          scope={room ? '当前群聊' : t ? '当前会话' : '下一个新对话'}
          changeScope={async (skip) => {
            if (t || room) await act({ op: 'memoryScope', id: focus, skip })
            else skipNext(skip)
          }}
          cwd={workspace}
          prefs={prefs}
          act={act}
          close={close}
          feedback={feedback}
        />
      )}
      {modal === 'manage' && t && (
        <Modal title="会话操作" close={close}>
          <p className="path">{t.cwd}</p>
          {t.online && !t.busy && (
            <div className="row">
              {(t.load || !t.session || !t.items.some((i) => i.kind === 'user')) && (
                <button
                  onClick={async () => {
                    if (await act({ op: 'restart', id: t.id })) close()
                  }}
                >
                  <RefreshCw />
                  重连
                </button>
              )}
              <button
                onClick={async () => {
                  if (await act({ op: 'stop', id: t.id })) close()
                }}
              >
                <Link2Off />
                断开
              </button>
            </div>
          )}
          <div className="row space">
            <input className="grow" value={edit} onChange={(e) => change(e.target.value)} />
            <button
              onClick={async () => {
                if (await act({ op: 'rename', id: t.id, value: edit })) close()
              }}
            >
              重命名
            </button>
          </div>
          <div className="line">
            <button
              disabled={t.busy}
              onClick={async () => {
                if (await act({ op: 'archive', id: t.id })) {
                  if (!t.archived) {
                    setWorkspace(t.cwd)
                    open('')
                    toast('已归档，可在「归档」中恢复')
                  } else {
                    arch(false)
                    close()
                    void act({ op: 'enter', id: t.id })
                  }
                }
              }}
            >
              <Archive />
              {t.archived ? '取消归档' : '归档并断开'}
            </button>
            <button className="danger" disabled={t.busy} onClick={() => show('delete')}>
              <Trash2 />
              删除本地记录
            </button>
          </div>
          {feedback}
        </Modal>
      )}
      {modal === 'delete' && t && (
        <Modal title="删除这条本地会话？" close={close}>
          <p>此操作无法撤销。原生端的历史不会删除。</p>
          <div className="end">
            <button onClick={close}>取消</button>
            <button
              className="danger"
              onClick={async () => {
                if (await act({ op: 'delete', id: t.id })) {
                  close()
                  pick('')
                }
              }}
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
      {modal === 'team' && (
        <TeamSetup
          key={lead.name}
          lead={lead}
          agents={agents}
          initial={team}
          save={editTeam}
          close={close}
        />
      )}
      {modal === 'relay' && t && (
        <RelayEditor
          key={t.id}
          s={s}
          t={t}
          draft={drafts[t.id] || ''}
          act={act}
          feedback={feedback}
          close={close}
          started={() => {
            draft((old) => ({ ...old, [t.id]: '' }))
            close()
          }}
        />
      )}
      {modal === 'confirm' && (
        <Modal title="确认并行任务" close={close}>
          <p>{demo ? '仅测试模拟端。' : '请核对各会话的任务和写入范围。额度按各应用设置自动处理。'}</p>
          {jobs.map((j) => {
            const v = threads.find((x) => x.id === j.id)
            if (!v) return null
            return (
              <div className="job" key={j.id}>
                <div className="row">
                  <Avatar a={agent(v.name)} />
                  <b>{v.name}</b>
                  <small className={v.access === 'full' ? 'amber' : ''}>
                    {v.access === 'full'
                      ? '完全访问'
                      : v.access === 'deny'
                        ? '自动拒绝'
                        : v.access === 'auto'
                          ? '无人值守'
                          : '逐次询问'}
                  </small>
                  <small className={v.isolated === false ? 'amber' : ''}>
                    {v.isolated === false ? '未隔离' : '写入隔离'}
                  </small>
                  <span className="grow" />
                  {!demo && <small>{billingLabel(j.source)}</small>}
                </div>
                <small>
                  {agent(v.name).channel || '原生计费未核验'}　{j.model || '原生默认'}　{v.cwd}
                </small>
                <textarea
                  value={j.text}
                  onChange={(e) =>
                    queue(jobs.map((y) => (j === y ? { ...y, text: e.target.value } : y)))
                  }
                />
              </div>
            )
          })}
          {(jobs.length > 1 || running.length > 0) && (
            <p className="amber">同一目录的并行任务可能改写同一文件，写回时可能发生冲突。</p>
          )}
          {feedback}
          <div className="end">
            <button onClick={close}>取消</button>
            <button
              className="primary"
              disabled={
                sending ||
                jobs.some((j) => !j.text.trim() || (!demo && (!j.source || j.source === '未知')))
              }
              onClick={() => send(jobs)}
            >
              确认发送
            </button>
          </div>
        </Modal>
      )}
      {!modal && receipt ? (
        <div className="toast memory-receipt" role="status">
          {receipt.label} · 本次未调用模型
          {receipt.token && (
            <button
              onClick={async () => {
                if (await act({ op: 'memoryUndo', token: receipt.token! })) toast('已撤销记忆修改')
                receiptSet(undefined)
              }}
            >
              撤销
            </button>
          )}
        </div>
      ) : (
        notice && <div className="toast">{notice}</div>
      )}
    </div>
  )
  return (
    <CaptureMemory.Provider
      value={(text) => {
        clipSet(text)
        fail('')
        show('capture')
      }}
    >
      {shell}
    </CaptureMemory.Provider>
  )
}

