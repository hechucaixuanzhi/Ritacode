import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Adapter, Name } from './adapters.ts'
import type { CallRecord } from './budget.ts'

type Check = { at: number; ok: boolean }
type Probe = Check & { name: Name; model: string; entry: string }
type Checks = Partial<Record<Name, Record<string, Check>>>
const fresh = (at: number, now: number) => Number.isSafeInteger(at) && at > now - 86_400_000 && at <= now
const validId = (id: string) =>
  typeof id === 'string' &&
  id.length > 0 &&
  id.length <= 512 &&
  id.trim() === id &&
  !/[\x00-\x1f\x7f]/.test(id) &&
  !(id in Object.prototype) &&
  id !== 'prototype'

function readProbes(dir: string): Probe[] {
  try {
    const file = join(dir, 'model-checks.json')
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 524288) return []
    const rows = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (!Array.isArray(rows) || rows.length > 2048) return []
    const now = Date.now()
    return rows.filter(
      (r) =>
        r &&
        typeof r.name === 'string' &&
        typeof r.entry === 'string' &&
        isAbsolute(r.entry) &&
        validId(r.model) &&
        typeof r.ok === 'boolean' &&
        fresh(r.at, now),
    )
  } catch {
    // An optional observation file must never prevent startup.
    return []
  }
}

// Recent failures can temporarily deprioritize a model. A success never grants authorization.
export class ModelChecks {
  private readonly probes?: Probe[]
  constructor(dir: string, demo: boolean) {
    if (!demo) this.probes = readProbes(dir)
  }
  entryHash(a: Adapter, origin: string) {
    if (!this.probes || a.custom || a.version === 'Demo' || !a.entry || a.entry !== origin) return
    return createHash('sha256').update(a.entry).digest('hex')
  }
  snapshot(adapters: Adapter[], calls: CallRecord[]): Checks {
    const out: Checks = {}
    if (!this.probes || (!this.probes.length && !calls.length)) return out
    const entries = new Map<Name, { entry: string; hash: string }>()
    for (const a of adapters) {
      const hash = this.entryHash(a, a.entry)
      if (hash) entries.set(a.name, { entry: a.entry, hash })
    }
    const now = Date.now()
    const put = (name: Name, model: string, at: number, ok: boolean) => {
      if (!fresh(at, now) || !validId(model)) return
      const models = (out[name] ??= {})
      if (!models[model] || models[model].at < at) models[model] = { at, ok }
    }
    // Most recent completed result wins; calls come first to break ties with probes.
    for (const c of calls) {
      if (
        !c.entryHash ||
        c.entryHash !== entries.get(c.name)?.hash ||
        !c.end ||
        !Number.isSafeInteger(c.at) ||
        c.end < c.at ||
        (c.state !== '成功' && c.state !== '失败' && c.state !== '空回复')
      )
        continue
      put(c.name, c.model, c.end, c.state === '成功')
    }
    for (const r of this.probes) {
      if (entries.get(r.name)?.entry === r.entry) put(r.name, r.model, r.at, r.ok)
    }
    return out
  }
}
