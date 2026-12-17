import { resolve, join } from 'node:path'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const root = resolve(process.argv.includes('--package') ? 'release/Ritacode/resources/app' : '.')
const { Service } = await import(pathToFileURL(join(root, 'dist/service.cjs')).href)
mkdirSync('.local', { recursive: true })
const s = new Service(root, mkdtempSync(resolve('.local/startup-')), false)
try {
  await s.warm()
  const v = s.snapshot()
  assert.equal(v.threads.length, 0)
  assert.equal(s.activeCount, 0)
  assert.equal(s.db.load().length, 0)
  for (const a of v.agents) {
    console.log(
      a.name,
      a.warm || a.auth,
      a.error || '',
      a.nativeFree ? 'native free model selected' : '',
    )
    assert.ok(a.warm === '在线' || a.error || !a.ready)
  }
  const first = v.agents.find((a) => a.warm === '在线')
  if (first) {
    const count = s.clients.size
    const [id] = s.start([first.name], s.cwd)
    assert.equal(s.clients.size, count)
    assert.ok(s.thread(id).online)
    assert.equal(
      s.thread(id).items.some((i) => i.kind === 'user'),
      false,
    )
    console.log('Adopted existing connection:', first.name)
  }
} finally {
  s.close()
  assert.equal(s.clients.size, 0)
}
