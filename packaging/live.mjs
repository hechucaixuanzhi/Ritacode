// Non-demo integration test for a disposable Windows runner with a local model.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { autoJob } from '../src/types.ts'
import { refreshInstalls, desktopPath } from '../src/windowsInstalls.ts'
if (
  process.env.GITHUB_ACTIONS !== 'true' ||
  process.env.OPENCODE_CONFIG !== 'C:\\rita-test\\opencode.json'
)
  throw Error('CI only')
await refreshInstalls()
const root = resolve(process.argv[2])
const { Service } = await import(pathToFileURL(join(root, 'dist/service.cjs')).href)
const dir = mkdtempSync('C:\\rita-test\\session-'),
  cwd = join(dir, '工作区')
mkdirSync(cwd)
const s = new Service(root, dir, false)
const wait = async (fn) => {
  const limit = Date.now() + 240000
  while (!fn()) {
    if (Date.now() > limit) throw Error('timeout')
    await new Promise((r) => setTimeout(r, 200))
  }
}
try {
  const a = s.adapter('OpenCode')
  console.log('OpenCode', a.entry, desktopPath('OpenCode'))
  assert.ok(a.cmd && !a.custom && /^C:/i.test(a.entry))
  const [id] = await s.action({
    op: 'start',
    names: ['OpenCode'],
    cwd,
    access: 'deny',
    skipMemory: true,
  })
  const t = s.thread(id)
  await wait(() => !t.busy)
  console.log('session', t.state, t.online, t.model, t.models.map((m) => m.id).slice(0, 6))
  assert.ok(t.online)
  const model = t.models.find((m) => m.id === 'localtest/qwen')
  assert.ok(model)
  if (t.model !== model.id) await s.action({ op: 'model', id, value: model.id })
  assert.equal(t.model, model.id)
  const text = 'What is 12 + 5? Reply only with the number. No tools.'
  const job = autoJob(
    t,
    s.snapshot().agents.find((x) => x.name === a.name),
    s.prefs,
  )
  await s.action({ op: 'send', jobs: [{ ...job, text }], parallel: false })
  await wait(() => !t.busy)
  const reply = t.items
    .filter((i) => i.kind === 'answer')
    .map((i) => i.value)
    .join('')
  console.log('real reply', reply.slice(0, 140), t.state)
  assert.match(reply, /\b17\b/)
  assert.ok(!t.items.some((i) => i.kind === 'tool'))
} finally {
  s.close()
}
