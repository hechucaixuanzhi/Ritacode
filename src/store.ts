import { importRoomResult } from './roomResult.ts'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import type { Thread, Quota } from './types.ts'
export class Store {
  db: DatabaseSync
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    this.db = new DatabaseSync(join(dir, 'ritacode.sqlite'))
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS balances(id INTEGER PRIMARY KEY, name TEXT, at INTEGER, data TEXT); CREATE INDEX IF NOT EXISTS balance_index ON balances(name,at); PRAGMA user_version=1;',
    )
  }
  get<T>(key: string, initial: T): T {
    const row = this.db.prepare('SELECT data FROM settings WHERE k=?').get(key)
    return row ? JSON.parse(String(row.data)) : initial
  }
  set(key: string, value: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, JSON.stringify(value))
  }
  load(): Thread[] {
    importRoomResult(this)
    return this.db
      .prepare('SELECT data FROM sessions ORDER BY at DESC')
      .all()
      .map((row) => {
        const t: Thread = JSON.parse(String(row.data))
        if (t.access !== 'full' && t.access !== 'deny') t.access = 'ask'
        if (t.team && ['调度中', '协作中', '汇总中'].includes(t.team.state)) {
          t.team.state = '已停止'
          t.team.summary = '上次运行中断，未自动续发'
          for (const step of t.team.steps) if (step.state === '执行中') step.state = '已停止'
        }
        if (t.busy && !t.roomId && !t.checkpoint && ['执行中', '待审批'].includes(t.state)) {
          const userIndex = t.items.findLastIndex((i) => i.kind === 'user')
          if (userIndex >= 0)
            t.checkpoint = {
              at: Date.now(),
              mode: '中断',
              userIndex: t.items[userIndex].continuedFrom ?? userIndex,
            }
        }
        if (t.busy)
          t.items.push({
            kind: 'note',
            value: '上次运行中断，未自动重试。请先检查原生执行结果。',
            at: Date.now(),
          })
        t.asks = []
        t.busy = t.online = false
        t.state = '已断开'
        this.save(t)
        return t
      })
  }
  save(t: Thread) {
    this.db
      .prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?)')
      .run(t.id, t.at, JSON.stringify({ ...t, asks: [] }))
  }
  remove(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE id=?').run(id)
  }
  quota(q: Quota) {
    this.db
      .prepare('INSERT INTO balances(name,at,data) VALUES(?,?,?)')
      .run(q.name, q.at, JSON.stringify(q))
  }
  history(): Quota[] {
    return this.db
      .prepare('SELECT data FROM balances ORDER BY id DESC')
      .all()
      .map((r) => JSON.parse(String(r.data)))
  }
  close() {
    this.db.close()
  }
}
