import React, { useState } from 'react'
import { Check, FileCheck2 } from 'lucide-react'
import { Avatar, Modal } from './chatParts.tsx'
import type { AgentView, Name, TeamRequest } from '../src/types.ts'

export type TeamDraft = { lead: Name; request: TeamRequest }

function available(a: AgentView) {
  return a.ready && !a.launcherOnly && !a.custom && a.auth !== '需登录' && !a.error
}
function partner(a: AgentView) {
  return available(a) && !a.busy && a.quota?.source !== 'API Key'
}
export function teamIssue(team: TeamDraft, lead: AgentView, agents: AgentView[]) {
  if (team.lead !== lead.name) return '主控已变更，请在「自动协作」里重新选择伙伴。'
  if (!available(lead)) return '当前主控暂不可用，请切换应用。'
  if (team.request.agents.includes(lead.name)) return '主控不能同时担任伙伴，请重新选择。'
  if (team.request.agents.some((name) => !agents.some((a) => a.name === name && partner(a))))
    return '协作伙伴状态已变化，请在「自动协作」中重新选择。'
  return ''
}
function fileIssue(files: string[]) {
  if (files.length > 8) return '最多指定 8 份交付文件'
  if (files.some((f) => f.length > 512)) return '单条路径最长 512 个字符'
  if (
    files.some((f) => /[:*?"<>|]/.test(f) || f.split(/[\\/]/).some((p) => !p || p === '..' || p === '.'))
  )
    return '请填写工作目录内的相对文件路径'
  if (new Set(files.map((f) => f.toLowerCase().replaceAll('\\', '/'))).size !== files.length)
    return '请移除重复路径'
  return ''
}

export function TeamSetup({
  lead,
  agents,
  initial,
  save,
  close,
}: {
  lead: AgentView
  agents: AgentView[]
  initial?: TeamDraft
  save: (team?: TeamDraft) => void
  close: () => void
}) {
  const options = agents.filter((a) => a.name !== lead.name && partner(a))
  const suggested =
    options.find((a) => a.name === 'OpenCode') || options.find((a) => a.name === 'MiniMax Code')
  const [choice, select] = useState<Name[]>(() =>
    initial
      ? initial.request.agents.filter((name) => options.some((a) => a.name === name))
      : suggested
        ? [suggested.name]
        : [],
  )
  const [paths, write] = useState(initial?.request.files.join('\n') || '')
  const files = paths
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean)
  const next = { lead: lead.name, request: { agents: choice, files } }
  const issue = teamIssue(next, lead, agents) || fileIssue(files)
  return (
    <Modal title="自动协作" close={close}>
      <div className="team-setup">
        <p>
          <strong>{lead.name}</strong>{' '}
          主控本次任务。它可独立完成，也可委派或请伙伴复核。失败时可由已勾选的同类伙伴接手，合计最多调用伙伴
          2 次。
          {['Claude Code', 'Codex CLI'].includes(lead.name) && '每位伙伴最多调用 1 次。'}
        </p>
        <div className="line">
          <b>可调用的伙伴</b>
          <small>已选 {choice.length} / 5</small>
        </div>
        {options.length ? (
          <div className="team-choices">
            {options.map((a) => {
              const checked = choice.includes(a.name)
              return (
                <label key={a.name}>
                  <input
                    type="checkbox"
                    aria-label={'允许调用 ' + a.name}
                    checked={checked}
                    disabled={!checked && choice.length >= 5}
                    onChange={() =>
                      select(checked ? choice.filter((name) => name !== a.name) : [...choice, a.name])
                    }
                  />
                  <Avatar a={a} />
                  <span>
                    {a.name}
                    {(a.name === 'Pi Agent Desktop' || a.name === 'StepCode') && <small>仅聊天</small>}
                  </span>
                  {checked && <Check />}
                </label>
              )
            })}
          </div>
        ) : (
          <small>没有可调用的伙伴，请检查连接或登录状态。</small>
        )}
        <div className="line">
          <label htmlFor="team-files">
            <FileCheck2 /> 交付文件 <small>可选</small>
          </label>
          <small>每行一个相对路径，最多 8 份</small>
        </div>
        <textarea
          id="team-files"
          aria-label="交付文件"
          rows={2}
          placeholder="reports/summary.json"
          value={paths}
          onChange={(e) => write(e.target.value)}
        />
        <small>
          受委派的伙伴可在同一工作目录执行任务，接收子任务及已开启的记忆。各应用使用自己的额度，可能收费。
        </small>
        {issue && (
          <small role="alert" className="amber">
            {issue}
          </small>
        )}
        <div className="line">
          {initial && (
            <button className="plain" onClick={() => save()}>
              关闭协作
            </button>
          )}
          <span className="grow" />
          <button onClick={close}>取消</button>
          <button
            className="primary"
            disabled={!!issue || !choice.length || choice.length > 5}
            onClick={() => save(next)}
          >
            {initial ? '保存设置' : '本次启用'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
