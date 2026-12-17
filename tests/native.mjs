import { resolve, join } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const root = resolve(process.argv.includes('--package') ? 'release/Ritacode/resources/app' : '.')
const { Service } = await import(pathToFileURL(join(root, 'dist/service.cjs')).href)
mkdirSync('.local', { recursive: true })
const dir = mkdtempSync(resolve('.local/native-'))
const svc = new Service(root, dir, false)
const report = []
async function waitFor(t) {
  const start = Date.now()
  while (t.busy) {
    if (Date.now() - start > 112000) throw Error('timeout')
    await new Promise((r) => setTimeout(r, 180))
  }
}
async function check(name) {
  const cwd = join(dir, name)
  mkdirSync(cwd, { recursive: true })
  const [id] = await svc.action({ op: 'start', names: [name], cwd })
  const t = svc.thread(id)
  await waitFor(t)
  const a = svc.snapshot().agents.find((a) => a.name === name)
  const info = {
    name,
    version: a.version || a.agentVersion,
    online: t.online,
    load: t.load,
    models: t.models.length,
    selectedAvailable: t.models.some((m) => m.id === t.model),
    auth: a.auth,
    error: a.error,
  }
  if (t.online) {
    assert.equal(t.items.filter((x) => x.kind === 'user').length, 0)
    assert.throws(
      () => svc.validate([{ id, text: 'blocked', source: '未知', model: t.model }], false),
      /阻止发送/,
    )
    assert.equal(t.items.filter((x) => x.kind === 'user').length, 0)
    const sid = t.session
    await svc.action({ op: 'stop', id })
    if (t.load) {
      await svc.action({ op: 'restart', id })
      await waitFor(t)
      info.reconnected = t.online && t.session === sid
      info.recreated = t.online && t.session !== sid
      if (!t.online) info.restoreError = svc.snapshot().agents.find((x) => x.name === name).error
    }
  }
  await svc.action({ op: 'stop', id })
  console.log(JSON.stringify(info))
  report.push(info)
}
try {
  const active = svc.adapters.filter((a) => a.cmd)
  for (const a of svc.adapters.filter((a) => !a.cmd)) {
    const info = { name: a.name, launcherOnly: a.installed, online: false }
    console.log(JSON.stringify(info))
    report.push(info)
  }
  for (let i = 0; i < active.length; i += 4)
    await Promise.all(active.slice(i, i + 4).map((a) => check(a.name)))
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(report, null, 2))
} finally {
  svc.close()
}
