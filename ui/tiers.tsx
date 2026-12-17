import React, { useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  FolderOpen,
  LoaderCircle,
  Play,
  Plug,
  Plus,
  Save,
  Search,
  Settings2,
  X,
} from 'lucide-react'
import { billing, billingLabel, type Name, type Snapshot } from '../src/types.ts'
import { inventory, modelLabel } from '../src/modelBands.ts'
import { modelStatus } from './session.tsx'
import { unavailableFunds } from '../src/budget.ts'
import {
  emptyTiers,
  defaultRequirements,
  resolveRequirements,
  hintLimit,
  planTiers,
  sameChoice,
  tierCatalog,
  tierIssue,
  tierKeys,
  tierFunds,
  validateTiers,
  type TierChoice,
  type Tiers,
  type TierTask,
  type TierRequirements,
} from '../src/tiers.ts'
import './tiers.css'

const titles = { sota: 'SOTA · 架构统筹', module: '模块执行', quick: '快速任务' }
const descriptions = {
  sota: '群聊只指定优先顺序。所选主控或复核不可用时，自动由其他 SOTA 补位。',
  module: '按接口交付，可在模块内自由设计。',
  quick: '只执行明确的子任务，禁止擅自扩展范围。',
}
const modes = ['chain', ...tierKeys] as const
const modeLabels = { chain: '三档串联', sota: '仅主控', module: '仅模块', quick: '仅快速' }

const concrete = (model: string) => !/^(auto|default)$/i.test(model)
function displayLabel(s: Snapshot, choice: TierChoice) {
  const label = modelLabel(s, choice)
  const suffix = ' · ' + choice.name
  const name = label.slice(0, -suffix.length)
  if (/-free$/i.test(choice.model) && !/免费|\bfree\b/i.test(name)) {
    const agent = s.agents.find((a) => a.name === choice.name)
    if (agent && billing(agent, choice.model, s.prefs) === '免费积分') return name + '（免费）' + suffix
  }
  return label
}
const shortTitles = { sota: 'SOTA', module: '模块', quick: '快速' }
function Library({
  s,
  draft,
  catalog,
  change,
  warm,
}: {
  s: Snapshot
  draft: Tiers
  catalog: ReturnType<typeof tierCatalog>
  change: (next: Tiers) => void
  warm: (name: Name) => void
}) {
  const [band, filter] = useState<keyof Tiers | 'all'>('all')
  const [query, search] = useState('')
  const all = inventory(s)
  const models = all.filter((row) => !row.alias)
  const words = query.toLowerCase().trim().split(/\s+/)
  const groups = tierKeys.map((id) => {
    const rows = models
      .filter((row) => row.band === id)
      .map((row) => {
        const agent = s.agents.find((a) => a.name === row.name)!
        const issue = tierIssue(s, row, catalog)
        const spent = unavailableFunds(
          s.budget.balances,
          row.name,
          row.model,
          billing(agent, row.model, s.prefs),
        )
        const selected = tierKeys.find((k) => draft[k].some((c) => sameChoice(row, c)))
        return { row, agent, issue, spent, selected }
      })
    rows.sort(
      (a, b) =>
        Number(a.spent) - Number(b.spent) ||
        Number(!!a.issue) - Number(!!b.issue) ||
        Number(a.row.provisional) - Number(b.row.provisional),
    )
    const matches = rows.filter(({ row }) =>
      words.every((word) =>
        [row.name, row.model, row.label].some((value) => value.toLowerCase().includes(word)),
      ),
    )
    return { id, rows, matches }
  })
  const visible = groups.filter((g) => band === 'all' || band === g.id)
  return (
    <section className="tier-library" aria-label="模型清单">
      <div className="tier-modes tier-bands" role="group" aria-label="按档浏览">
        <button className="plain" aria-pressed={band === 'all'} onClick={() => filter('all')}>
          全部 <span>{models.length}</span>
        </button>
        {groups.map(({ id, rows }) => (
          <button key={id} className="plain" aria-pressed={band === id} onClick={() => filter(id)}>
            {shortTitles[id]} <span>{rows.length}</span>
          </button>
        ))}
      </div>
      <div className="tier-search">
        <Search />
        <input
          aria-label="搜索模型或应用"
          type="search"
          placeholder="搜索模型、Agent 或 CLI"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div className="tier-results" key={band + query} tabIndex={0} aria-label="模型列表">
        {visible.map(
          ({ id, matches }) =>
            !!matches.length && (
              <section key={id} aria-label={titles[id]}>
                <div className="tier-group-head">
                  <b>{titles[id]}</b>
                  <small title={descriptions[id]}>
                    {id === 'sota'
                      ? '指定优先 · 同档替补'
                      : draft[id].length
                        ? '已指定 ' + draft[id].length + ' 个'
                        : '自动选择'}
                  </small>
                </div>
                {matches.map(({ row, agent, issue, spent, selected }) => {
                  const label = displayLabel(s, row)
                  const reason = spent ? '额度耗尽或到期' : issue
                  const full = id === 'sota' && draft.sota.length >= 2
                  const canWarm =
                    !row.live &&
                    agent.ready &&
                    !agent.open &&
                    !agent.warm &&
                    !catalog.has(row.name) &&
                    agent.auth !== '需登录'
                  const info = spent
                    ? '无额度'
                    : agent.auth === '需登录'
                      ? '需登录'
                      : agent.warm === '连接中'
                        ? '连接中'
                        : !row.live
                          ? catalog.has(row.name)
                            ? '历史型号'
                            : '待连接'
                          : issue
                            ? '不可用'
                            : modelStatus(agent, row.model) || (row.provisional ? '暂定' : '')
                  const title = [
                    label,
                    row.model,
                    reason || (row.provisional ? '暂定档位，可在手动指定中调整' : ''),
                  ]
                    .filter(Boolean)
                    .join('\n')
                  return (
                    <div
                      key={JSON.stringify([row.name, row.model])}
                      className="tier-model"
                      data-spent={spent}
                      data-live={row.live}
                      title={title}
                    >
                      <span className="tier-model-name">{label}</span>
                      {info && <small>{info}</small>}
                      {selected ? (
                        <button
                          className="plain tier-selected"
                          aria-label={'取消指定 ' + label}
                          title="取消指定"
                          onClick={() =>
                            change({
                              ...draft,
                              [selected]: draft[selected].filter((c) => !sameChoice(c, row)),
                            })
                          }
                        >
                          <Check />
                          {shortTitles[selected]}
                        </button>
                      ) : canWarm && !spent ? (
                        <button
                          className="plain"
                          aria-label={'加载模型 ' + row.name}
                          title="连接并加载模型"
                          onClick={() => warm(row.name)}
                        >
                          <Plug />
                          连接
                        </button>
                      ) : (
                        <button
                          className="plain"
                          disabled={!!reason || !row.live || full}
                          aria-label={'指定 ' + label}
                          title={reason || (full ? 'SOTA 最多指定两个模型' : '指定为' + titles[id])}
                          onClick={() =>
                            change({
                              ...draft,
                              [id]: [...draft[id], { name: row.name, model: row.model }],
                            })
                          }
                        >
                          <Plus />
                          指定
                        </button>
                      )}
                    </div>
                  )
                })}
              </section>
            ),
        )}
        {!visible.some((g) => g.matches.length > 0) && (
          <div className="tier-blank">
            {query.trim() ? '没有匹配的模型' : '暂无具体型号，请先连接应用'}
          </div>
        )}
      </div>
      <small>
        同一型号按应用分别列出。
        {all.length > models.length
          ? '另有 ' + (all.length - models.length) + ' 个自动入口，不计入分档。'
          : ''}
      </small>
    </section>
  )
}

function TierEditor({
  id,
  draft,
  s,
  catalog,
  change,
  warm,
}: {
  id: keyof Tiers
  draft: Tiers
  s: Snapshot
  catalog: ReturnType<typeof tierCatalog>
  change: (rows: TierChoice[]) => void
  warm: (name: Name) => void
}) {
  const rows = draft[id]
  const title = titles[id]
  const [name, choose] = useState<Name>()
  const agent = s.agents.find((a) => a.name === name)
  const models = name && catalog.get(name)
  const supported = id === 'sota' ? inventory(s, false) : undefined
  const eligible = (choice: TierChoice) => {
    const found = supported?.find((m) => sameChoice(m, choice))
    return !found || found.band === 'sota' || found.provisional
  }
  const options =
    models && name ? [...models].filter((model) => concrete(model) && eligible({ name, model })) : []
  const used = tierKeys.flatMap((k) => draft[k])
  const candidates = s.agents.filter((a) => a.ready && !a.launcherOnly)
  function move(i: number, offset: number) {
    const next = rows.slice()
    next.splice(i + offset, 0, ...next.splice(i, 1))
    change(next)
  }
  return (
    <section className="tier-editor" aria-label={title}>
      <div className="tier-heading">
        <b>{title}</b>
        {rows.length > 0 && (
          <button className="plain" aria-label={'清空' + title} onClick={() => change([])}>
            清空
          </button>
        )}
      </div>
      <small>{descriptions[id]}</small>
      {rows.map((row, i) => {
        const issue = !eligible(row)
          ? '该型号不属于 SOTA，群聊会按同档顺位替补'
          : concrete(row.model)
            ? tierIssue(s, row, catalog)
            : '自动入口，请移除并选择具体型号'
        const label = row.name + ' · ' + row.model
        const app = s.agents.find((a) => a.name === row.name)
        const canWarm =
          app?.ready &&
          !app.launcherOnly &&
          !app.open &&
          !app.warm &&
          !catalog.has(row.name) &&
          app.auth !== '需登录'
        return (
          <div className="tier-row" key={JSON.stringify([row.name, row.model])}>
            <span className="tier-order">{id === 'sota' ? (i ? '复核' : '主控') : i + 1}</span>
            <div className="tier-name">
              <span title={label}>{displayLabel(s, row)}</span>
              {issue && (
                <small className="amber" title={issue}>
                  {app?.warm === '连接中' ? '连接中…' : issue}
                </small>
              )}
            </div>
            {canWarm && (
              <button
                className="plain"
                aria-label={'加载模型 ' + row.name}
                title="加载模型"
                onClick={() => warm(row.name)}
              >
                <Plug />
              </button>
            )}
            <button
              className="plain"
              aria-label={'上移 ' + label}
              title="上移"
              disabled={!i}
              onClick={() => move(i, -1)}
            >
              <ArrowUp />
            </button>
            <button
              className="plain"
              aria-label={'下移 ' + label}
              title="下移"
              disabled={i === rows.length - 1}
              onClick={() => move(i, 1)}
            >
              <ArrowDown />
            </button>
            <button
              className="plain"
              aria-label={'移除 ' + label}
              title="移除"
              onClick={() => change(rows.filter((_, j) => j !== i))}
            >
              <X />
            </button>
          </div>
        )
      })}
      {(id !== 'sota' || rows.length < 2) && (
        <div className="tier-picker">
          <select
            aria-label={title + ' 应用'}
            value={name || ''}
            onChange={(e) => choose(candidates.find((a) => a.name === e.target.value)?.name)}
          >
            <option value="">选择应用 / CLI</option>
            {candidates.map((a) => (
              <option key={a.name} value={a.name}>
                {a.name}
              </option>
            ))}
          </select>
          {agent && !models ? (
            <button
              disabled={!!agent.open || !!agent.warm || agent.auth === '需登录'}
              onClick={() => warm(agent.name)}
            >
              <Plug />
              {agent.auth === '需登录'
                ? '需登录'
                : agent.warm === '连接中'
                  ? '连接中…'
                  : agent.open || agent.warm
                    ? '暂无可选模型'
                    : '加载模型'}
            </button>
          ) : (
            <select
              aria-label={title + ' 添加模型'}
              disabled={!name || !options.length}
              value=""
              onChange={(e) => {
                const model = e.target.value
                if (
                  !name ||
                  !options.includes(model) ||
                  used.some((x) => sameChoice(x, { name, model }))
                )
                  return
                change([...rows, { name, model }])
                choose(undefined)
              }}
            >
              <option value="">
                {models && !options.length
                  ? id === 'sota'
                    ? '暂无 SOTA 型号'
                    : '仅支持自动入口'
                  : '选择模型以添加'}
              </option>
              {name &&
                options.map((model) => {
                  const taken = used.some((x) => sameChoice(x, { name, model }))
                  return (
                    <option key={model} value={model} disabled={taken}>
                      {displayLabel(s, { name, model })}
                      {taken ? ' · 已添加' : ''}
                    </option>
                  )
                })}
            </select>
          )}
          {agent?.error && !models && <small className="amber">{agent.error}</small>}
        </div>
      )}
    </section>
  )
}

export function TierPanel({
  s,
  initialText = '',
  onSave,
  onSaveRequirements,
  onDispatch,
  cwd,
}: {
  s: Snapshot
  initialText?: string
  onSave: (v: Tiers) => Promise<void>
  onSaveRequirements?: (v: TierRequirements) => Promise<void>
  onDispatch: (v: TierTask) => Promise<void>
  cwd: string
}) {
  const saved = s.tiers ?? emptyTiers()
  const [changes, edit] = useState<Tiers>()
  const draft = changes ?? saved
  const dirty = tierKeys.some(
    (k) => draft[k].length !== saved[k].length || draft[k].some((v, i) => !sameChoice(v, saved[k][i])),
  )
  const automatic = !!s.budget
  const [customize, toggle] = useState(false)
  const assigned = tierKeys.flatMap((k) => draft[k]).length
  const [mode, select] = useState<TierTask['mode']>('chain')
  const [text, write] = useState(initialText)
  const savedRequirements = s.tierRequirements ?? defaultRequirements
  const [overrides, setOverrides] = useState<TierRequirements>()
  const requirements = overrides ?? savedRequirements
  const edited = tierKeys.some((k) => requirements[k] !== savedRequirements[k])
  const activeKeys = tierKeys.filter((k) => mode === 'chain' || mode === k)
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  const [notice, inform] = useState('')
  const catalog = tierCatalog(s)
  const task: TierTask = { mode, text, automatic, requirements }
  let steps: ReturnType<typeof planTiers> = []
  let issue = ''
  try {
    if (
      automatic &&
      tierKeys.some((k) => (mode === 'chain' || mode === k) && draft[k].some((c) => !concrete(c.model)))
    ) {
      throw Error('手动指定包含自动入口，请移除或改选具体型号')
    }
    // Preview the routing before the user starts typing, without submitting a placeholder.
    steps = planTiers(draft, { ...task, text: text.trim() ? text : '预览' }, s)
  } catch (e) {
    issue = (e as Error).message
  }
  async function run(action: string, work: () => Promise<void>, message = '') {
    if (busy) return
    setBusy(action)
    fail('')
    inform('')
    try {
      await work()
      inform(message)
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }
  function update(next?: Tiers) {
    edit(next)
    fail('')
    inform('')
  }
  return (
    <div className="tier-panel">
      <div inert={!!busy} className="tier-body">
        <div className="tier-grid">
          <div className="tier-list">
            <div className="tier-heading">
              <b>{automatic ? (customize ? '手动指定' : '模型清单') : '模型优先级'}</b>
              {automatic && (
                <button className="plain" aria-pressed={customize} onClick={() => toggle(!customize)}>
                  <Settings2 />
                  {customize ? '返回清单' : '手动指定' + (assigned ? ' · ' + assigned : '')}
                </button>
              )}
            </div>
            {automatic && !customize ? (
              <Library
                s={s}
                draft={draft}
                catalog={catalog}
                change={update}
                warm={(name) => run('warm', () => window.rita.invoke({ op: 'warm', name }))}
              />
            ) : (
              <div className="tier-editor-scroll">
                <div className="tier-heading">
                  <small>
                    {automatic
                      ? '群聊优先使用所选 SOTA，不可用时从同档补位。'
                      : '按顺序选用各档模型，断联先重连，再由同档接手。'}
                  </small>
                  <button className="plain" disabled={!assigned} onClick={() => update(emptyTiers())}>
                    全部清空
                  </button>
                </div>
                {tierKeys.map((id) => (
                  <TierEditor
                    key={id}
                    id={id}
                    draft={draft}
                    s={s}
                    catalog={catalog}
                    change={(rows) => update({ ...draft, [id]: rows })}
                    warm={(name) => run('warm', () => window.rita.invoke({ op: 'warm', name }))}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="tier-task">
            <div className="tier-heading">
              <b>{automatic && mode === 'chain' ? '自动编排' : '分发任务'}</b>
              {automatic && <small className="tier-policy">{s.budget.policy}</small>}
            </div>
            <small className="tier-cwd" title={cwd}>
              <FolderOpen /> {cwd}
            </small>
            <div className="tier-modes" role="group" aria-label="分发方式">
              {modes.map((m) => (
                <button
                  key={m}
                  className="plain"
                  aria-pressed={mode === m}
                  onClick={() => {
                    select(m)
                    fail('')
                  }}
                >
                  {modeLabels[m]}
                </button>
              ))}
            </div>
            <textarea
              aria-label="任务描述"
              placeholder="描述任务、交付内容和验收标准…"
              value={text}
              rows={4}
              maxLength={60000}
              onChange={(e) => write(e.target.value)}
            />
            <details className="tier-hints">
              <summary>
                {mode === 'chain' ? '三档执行要求' : titles[mode] + '要求'}
                <small>{edited ? '仅本次修改' : '已填好'}</small>
              </summary>
              {activeKeys.map((k) => (
                <label key={k}>
                  <b>{k === 'sota' ? 'SOTA · 统筹与复审' : titles[k]}</b>
                  <textarea
                    aria-label={
                      { sota: 'SOTA 主控与复审要求', module: '模块补充要求', quick: '快速任务补充要求' }[
                        k
                      ]
                    }
                    maxLength={hintLimit}
                    rows={3}
                    value={requirements[k]}
                    placeholder={defaultRequirements[k]}
                    onChange={(e) => {
                      setOverrides({ ...requirements, [k]: e.target.value })
                      inform('')
                      fail('')
                    }}
                  />
                </label>
              ))}
              <div className="tier-hint-actions">
                <button
                  className="plain"
                  disabled={activeKeys.every((k) => requirements[k] === defaultRequirements[k])}
                  onClick={() => {
                    const next = { ...requirements }
                    for (const k of activeKeys) next[k] = defaultRequirements[k]
                    setOverrides(next)
                    inform('')
                  }}
                >
                  恢复预设
                </button>
                {edited && (
                  <button
                    className="plain"
                    onClick={() => {
                      setOverrides(undefined)
                      inform('')
                    }}
                  >
                    撤销修改
                  </button>
                )}
                {onSaveRequirements && (
                  <button
                    disabled={!edited || !!busy}
                    onClick={() =>
                      run(
                        'requirements',
                        async () => {
                          await onSaveRequirements(resolveRequirements(requirements))
                          setOverrides(undefined)
                        },
                        '三档执行要求已保存，输入框直接分发也会使用',
                      )
                    }
                  >
                    保存为默认
                  </button>
                )}
              </div>
              {edited && <small>留空使用预设。保存后，三档执行和单档任务都沿用这组要求。</small>}
            </details>
            <div className="tier-heading">
              <b>{automatic ? '预计执行顺序' : '执行顺序'}</b>
              <small>按应用计费，可能收费</small>
            </div>
            <div aria-live="polite">
              {issue && <small className="amber">{issue}</small>}
              {steps.map((step, i) => {
                const label = displayLabel(s, step)
                const funds = tierFunds(s, step)
                return (
                  <div className="tier-step" key={i}>
                    <span className="tier-order">{i + 1}</span>
                    <div className="tier-name">
                      <b>
                        {step.tier === 'SOTA'
                          ? !i
                            ? mode === 'chain'
                              ? '主控拆解'
                              : '架构统筹'
                            : step.role.startsWith('独立')
                              ? '独立复核'
                              : '主控验收'
                          : step.tier}
                      </b>
                      <small title={label}>{label}</small>
                    </div>
                    <small>{billingLabel(funds.source)}</small>
                  </div>
                )
              })}
            </div>
            {mode === 'chain' && (
              <small className="tier-verdict">SOTA 复审明确通过才算完成，最多退回修正一次。</small>
            )}
            <small>新建隔离会话，保留只读限制，其他操作按需审批。</small>
          </div>
        </div>
      </div>
      <div className="tier-actions">
        <small role={error ? 'alert' : 'status'} className={error || dirty ? 'amber' : ''}>
          {error ||
            (dirty
              ? '有未保存的选择，请先保存再分发'
              : notice || (automatic ? '留空时自动选择可用模型。' : ''))}
        </small>
        {dirty && (
          <button className="plain" disabled={!!busy} onClick={() => update()}>
            撤销修改
          </button>
        )}
        {(!automatic || dirty) && (
          <button
            disabled={!!busy}
            onClick={() =>
              run(
                'save',
                async () => {
                  await onSave(validateTiers(draft, s))
                  edit(undefined)
                },
                '配置已保存',
              )
            }
          >
            <Save />
            保存配置
          </button>
        )}
        <button
          className="primary"
          disabled={!!busy || dirty || !!issue || !text.trim()}
          onClick={() => run('dispatch', () => onDispatch(task))}
        >
          {busy === 'dispatch' ? <LoaderCircle /> : <Play />}
          {mode === 'chain' ? '开始串联' : '发送任务'}
        </button>
      </div>
    </div>
  )
}
