import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolve, join } from 'node:path'
import { Service } from '../dist/service.cjs'
import { autoJob } from '../src/types.ts'
import { handoffProgress } from '../src/handoff.ts'
import { WorkspaceScope } from '../src/workspaceScope.ts'
mkdirSync('.local', { recursive: true })
const profile = () => mkdtempSync(resolve('.local/flow-handoff-'))
async function until(ok) {
  for (let i = 0; i < 500; i++) {
    if (ok()) return
    await sleep(25)
  }
  throw Error('time out')
}
test('执行中更换应用及型号时保留会话、断点、任务和已完成的操作，正常继续', async (ctx) => {
  const s = new Service(process.cwd(), profile(), true)
  ctx.after(() => s.close())
  const [id] = s.start(['WorkBuddy'], s.cwd)
  const t = s.thread(id)
  await until(() => t.online)
  const submit = async (text) =>
    s.action({
      op: 'send',
      parallel: false,
      jobs: [
        {
          ...autoJob(
            t,
            s.snapshot().agents.find((a) => a.name === t.name),
            s.prefs,
          ),
          text,
        },
      ],
    })
  await submit('先保留方案 B')
  await until(() => !t.busy)
  await submit('给方案 B 配海报')
  s.add(t, 'plan', '执行计划', '已完成底图，待排版')
  s.add(t, 'tool', '底图已保存')
  await s.action({ op: 'switch', id, name: 'OpenCode', model: 'demo-large' })
  const next = s.thread(id)
  assert.equal(next.id, t.id)
  assert.equal(next.name, 'OpenCode')
  assert.equal(next.model, 'demo-large')
  assert.equal(next.checkpoint?.mode, '暂停')
  assert.equal(next.items[next.checkpoint.userIndex].value, '给方案 B 配海报')
  assert.equal(t.online, false)
  await s.action({ op: 'continue', id })
  await until(() => !next.busy)
  assert.equal(next.checkpoint, undefined)
  const reply = next.items.findLast((x) => x.kind === 'answer').value
  assert.match(reply, /先保留方案 B/)
  assert.doesNotMatch(reply, /底图已保存/)
  assert.match(reply, /工具或变更记录/)
  assert.match(reply, /已完成底图，待排版/)
  assert.ok(next.items.filter((i) => i.kind === 'user').every((i) => !i.value.includes('同一任务交接')))
})
test('旧产物只传相对文件状态，不传内容。切断上下文后不带旧产物', () => {
  const cwd = profile()
  writeFileSync(join(cwd, 'picture.svg'), 'private-content')
  const t = {
    cwd,
    items: [
      { kind: 'user', value: '海报', artifacts: ['picture.svg', 'gone.png'] },
      ...Array.from({ length: 30 }, () => ({ kind: 'user', value: '后续' })),
    ],
  }
  const text = handoffProgress(t)
  assert.match(text, /picture.svg · 项目中存在/)
  assert.match(text, /gone.png · 尚未写回/)
  assert.doesNotMatch(text, /private-content/)
  t.contextStart = 1
  assert.doesNotMatch(handoffProgress(t), /picture.svg|gone.png|海报/)
})
test('暂停时关闭旧进程，草稿只进入新隔离副本，原件变化后拒绝覆盖', async (ctx) => {
  const dir = profile(),
    project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'work.txt'), 'original')
  const open = () => {
    const scope = new WorkspaceScope(dir, project)
    ctx.after(() => scope.close())
    return scope
  }
  const a = open()
  await a.prepare()
  writeFileSync(join(a.cwd, 'work.txt'), 'draft')
  writeFileSync(join(a.cwd, 'part.svg'), 'svg')
  writeFileSync(join(a.cwd, '.env'), 'secret')
  const saving = a.saveDraft()
  a.close()
  const saved = await saving
  assert.equal(saved.files.length, 2)
  const b = open()
  await b.prepare()
  await b.resumeDraft(saved)
  assert.equal(readFileSync(join(b.cwd, 'part.svg'), 'utf8'), 'svg')
  assert.equal(readFileSync(join(b.cwd, 'work.txt'), 'utf8'), 'draft')
  assert.equal(readFileSync(join(project, 'work.txt'), 'utf8'), 'original')
  assert.equal(existsSync(join(project, 'part.svg')), false)
  writeFileSync(join(project, 'work.txt'), 'user-edit')
  const c = open()
  await c.prepare()
  await assert.rejects(c.resumeDraft(saved), /已更改/)
  await assert.rejects(c.resumeDraft({ ...saved, dir: '../../bad' }), /无效/)
  assert.equal(readFileSync(join(project, 'work.txt'), 'utf8'), 'user-edit')
})
test('并发成员只能提交各自清单内的文件，越界写入整批拦截', async (ctx) => {
  const dir = profile(),
    project = join(dir, 'project')
  mkdirSync(project)
  const a = new WorkspaceScope(dir, project)
  ctx.after(() => a.close())
  await a.prepare()
  writeFileSync(join(a.cwd, 'one.txt'), 'A')
  writeFileSync(join(a.cwd, 'two.txt'), 'B')
  await assert.rejects(
    a.publish(false, () => true, ['one.txt'], true),
    /分工/,
  )
  assert.equal(existsSync(join(project, 'one.txt')), false)
  assert.equal(existsSync(join(project, 'two.txt')), false)
})
