import React, { useEffect, useRef, useState } from 'react'
import { Gift, LoaderCircle, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { RewardView } from '../src/rewards.ts'
import './dailyRewards.css'

const time = (at: number) =>
  new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export function DailyRewards() {
  const [show, toggle] = useState(false)
  const [state, set] = useState<RewardView>()
  const [error, fail] = useState('')
  const seq = useRef(0)
  async function update(mode: 'read' | 'start' | 'pause' | 'enable' | 'disable') {
    const id = ++seq.current
    try {
      const next = await window.rita.invoke({ op: 'dailyRewards', mode })
      if (id === seq.current) {
        set(next)
        fail('')
      }
    } catch (e) {
      if (id === seq.current) fail(e instanceof Error ? e.message : '签到未完成')
    }
  }
  useEffect(() => {
    if (!show) return
    const timer = setInterval(() => void update('read'), state?.checking ? 1000 : 5000)
    return () => clearInterval(timer)
  }, [show, state?.checking])
  return (
    <>
      <button
        type="button"
        className="plain daily-gift"
        aria-label="一键签到"
        title="后台签到 · 仅检查已运行的应用"
        onClick={() => {
          toggle(!show)
          if (!show) void update('start')
        }}
      >
        <Gift />
      </button>
      {show &&
        createPortal(
          <section className="daily-result" role="status" aria-live="polite">
            <header>
              {state?.checking ? <LoaderCircle size={17} className="spin" /> : <Gift size={17} />}
              后台签到
              <button className="plain" aria-label="收起签到结果" onClick={() => toggle(false)}>
                <X size={16} />
              </button>
            </header>
            {error ? (
              <p>{error}</p>
            ) : !state ? (
              <p>正在检查…</p>
            ) : (
              <>
                {state.rows.map((row) => (
                  <div key={row.name}>
                    <b>{row.name}</b>
                    <span
                      className={row.claimed || row.status.startsWith('今日已领') ? 'received' : ''}
                      title={row.checked ? '上次检查 ' + time(row.checked) : ''}
                    >
                      {row.status}
                      {!!row.due && state.checking !== row.name && <em>{time(row.due)} 重查</em>}
                    </span>
                  </div>
                ))}
                <footer>
                  <label>
                    <input
                      type="checkbox"
                      checked={state.automatic}
                      onChange={(e) => void update(e.target.checked ? 'enable' : 'disable')}
                    />
                    每天自动检查
                  </label>
                  <button
                    className="plain"
                    onClick={() => void update(state.active ? 'pause' : 'start')}
                  >
                    {state.active ? '暂停今天' : '继续检查'}
                  </button>
                </footer>
                <small>
                  {state.active ? '收起后继续，已确认的今天不再领。' : '今天已暂停。'}
                  只领免费奖励，不唤起窗口。
                </small>
              </>
            )}
          </section>,
          document.body,
        )}
    </>
  )
}
