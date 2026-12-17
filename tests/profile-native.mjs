// Test native handshakes and optional per-session model selection. Do not request a prompt or start a login flow.
import { mkdtempSync, mkdirSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
const root = resolve(process.argv.includes('--package') ? 'release/Ritacode/resources/app' : '.')
const { Service } = await import(pathToFileURL(join(root, 'dist/service.cjs')).href)
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/profile-native-'))
const s = new Service(root, dir, false)
const names = ['MiniMax Code', 'StepCode', 'Pi Agent Desktop']
try {
  const ids = s.start(names, s.cwd)
  for (let round = 1; round <= 2; round++) {
    const end = Date.now() + 85000
    while (s.threads.some((t) => t.busy) && Date.now() < end) await sleep(100)
    for (const id of ids) {
      const t = s.thread(id),
        c = s.clients.get(id)
      const active = !!t.model && t.models.some((m) => m.id === t.model)
      const status = s.status[t.name]
      console.log(
        round,
        t.name,
        t.online,
        t.models.length,
        t.model,
        active,
        !!c && s.scopes.has(c),
        status?.channel || status?.error || '',
      )
    }
    for (const id of ids) {
      const t = s.thread(id),
        c = s.clients.get(id)
      assert.equal(t.online, true, t.name + ' unavailable')
      assert.ok(t.model && t.models.some((m) => m.id === t.model), t.name + ' missing current model')
      assert.ok(c && s.scopes.has(c))
      assert.equal(t.items.filter((i) => i.kind === 'user').length, 0)
      if (t.name === 'MiniMax Code') assert.ok(c.askMode)
      if (round === 1 && process.argv.includes('--models')) {
        const saved = t.model
        const other = t.models.find((m) => m.id !== saved)
        if (other) {
          for (const value of [other.id, saved]) {
            await s.action({ op: 'model', id, value })
            assert.equal(t.model, value)
          }
          console.log(t.name, 'model round trip OK')
        }
      }
      s.disconnect(t)
      if (round === 1) s.resume(t)
    }
  }
} finally {
  s.close()
  for (let i = 0; i < 100 && readdirSync(join(dir, 'isolated')).length; i++) await sleep(100)
  assert.deepEqual(readdirSync(join(dir, 'isolated')), [])
  assert.deepEqual(readdirSync(s.cwd), [])
  console.log('No private runtime or workspace files left')
}
