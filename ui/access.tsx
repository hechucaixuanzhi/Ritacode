import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FolderLock, FolderOpen, Shield, ShieldAlert, ShieldBan, X } from 'lucide-react'
import type { AccessMode } from '../src/types.ts'
import './access.css'

const modes = {
  auto: {
    label: '无人值守',
    icon: FolderLock,
    detail: '保持隔离，只自动批准分工内的明确文件操作。其他审批请求自动拒绝。',
  },
  ask: { label: '逐次询问', icon: Shield, detail: '每次收到审批请求时，由你决定是否允许。' },
  deny: { label: '自动拒绝', icon: ShieldBan, detail: '拒绝所有转交的请求。无法保证应用只读。' },
  full: {
    label: '完全访问',
    icon: ShieldAlert,
    detail: '自动批准所有可单次授权的工具请求，不再逐次询问。',
  },
} satisfies Record<AccessMode, { label: string; icon: typeof Shield; detail: string }>

type AccessProps = {
  managed?: boolean
  mode: AccessMode
  isolated?: boolean
  error?: string
  disabled?: boolean
  group?: boolean
  onChange: (value: AccessMode, isolated: boolean) => void | Promise<unknown>
}

export function AccessControl({
  mode,
  isolated = true,
  error,
  disabled,
  group,
  managed,
  onChange,
}: AccessProps) {
  const [choice, select] = useState<AccessMode | null>(null)
  const [protect, setProtect] = useState(isolated)
  const [saving, setSaving] = useState(false)
  const [failed, fail] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const open = choice !== null
  const { label, icon: Icon } = modes[mode]
  const scope = isolated ? '工作目录写入隔离已开启' : '工作目录写入隔离已关闭'
  const unchanged = choice === mode && protect === isolated

  useLayoutEffect(() => {
    if (!open) return
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('input:checked')?.focus()
    return () => dialog.close()
  }, [open])

  async function apply() {
    if (!choice || unchanged || disabled || saving) return
    setSaving(true)
    fail(false)
    try {
      if ((await onChange(choice, protect)) === false) fail(true)
      else select(null)
    } catch {
      fail(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className="plain access-trigger"
        data-mode={mode}
        data-isolated={isolated}
        aria-label={'访问权限，' + label}
        aria-description={scope}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label + ' · ' + scope + (disabled ? '（当前无法更改）' : '')}
        disabled={disabled}
        onClick={() => {
          fail(false)
          setProtect(isolated)
          select(mode)
        }}
      >
        {isolated ? <Icon /> : <FolderOpen />}
      </button>
      {open &&
        createPortal(
          <dialog
            ref={ref}
            className="access-panel"
            aria-labelledby={id}
            aria-describedby={id + '-scope'}
            onKeyDown={(e) => e.stopPropagation()}
            onCancel={(e) => {
              e.preventDefault()
              if (!saving) select(null)
            }}
          >
            <div className="line">
              <h2 id={id}>访问权限</h2>
              <button
                type="button"
                className="plain"
                aria-label="关闭"
                disabled={saving}
                onClick={() => select(null)}
              >
                <X />
              </button>
            </div>
            <p id={id + '-scope'}>
              {group ? '本群所有成员共用此设置，随群聊保存。' : '设置随本次会话保存，切换应用后仍生效。'}
              以下设置控制转交给 Ritacode 的工具审批。
            </p>
            <div className="access-options" role="radiogroup" aria-label="工具审批方式">
              {(Object.keys(modes) as AccessMode[]).map((value) => {
                if (value === 'auto' && !managed) return null
                const { icon: Symbol, label, detail } = modes[value]
                return (
                  <label key={value}>
                    <Symbol />
                    <span>
                      <b>{label}</b>
                      <small id={id + value}>
                        {value === 'deny' && protect ? '拒绝所有转交的请求，禁止写回项目文件。' : detail}
                      </small>
                    </span>
                    <input
                      name={id}
                      type="radio"
                      aria-label={label}
                      aria-describedby={id + value}
                      checked={choice === value}
                      disabled={saving || disabled}
                      onChange={() => {
                        if (value === 'auto') setProtect(true)
                        select(value)
                      }}
                    />
                  </label>
                )
              })}
            </div>
            <div className="access-options">
              <label>
                <FolderLock />
                <span>
                  <b>工作目录写入隔离</b>
                  <small id={id + '-isolation'}>
                    在隔离副本中执行，校验后只向工作目录写回文件。完全访问时也生效。仍可能读取目录外文件或联网。更改后重新连接。
                  </small>
                </span>
                <input
                  type="checkbox"
                  aria-label="工作目录写入隔离"
                  aria-describedby={id + '-isolation'}
                  checked={protect}
                  disabled={saving || disabled || choice === 'auto'}
                  onChange={(e) => setProtect(e.target.checked)}
                />
              </label>
            </div>
            {(!protect || choice === 'full') && (
              <p className="access-warning" role="alert">
                {!protect
                  ? '关闭隔离后，原生助手可能修改或删除工作目录外的文件，即使自动拒绝审批也有风险。'
                  : '工具请求会自动获批，命令可能改写项目文件或读取目录外的数据。请仅对可信任务开启。'}
              </p>
            )}
            {failed && (
              <p className="danger" role="alert">
                {error || '更改失败，请检查会话状态后重试。'}
              </p>
            )}
            <div className="end">
              <button type="button" disabled={saving} onClick={() => select(null)}>
                取消
              </button>
              <button
                type="button"
                className="primary"
                disabled={disabled || saving || unchanged}
                onClick={apply}
              >
                {!protect && isolated
                  ? '确认关闭隔离'
                  : choice === 'full' && mode !== 'full'
                    ? '确认开启完全访问'
                    : '保存'}
              </button>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  )
}
