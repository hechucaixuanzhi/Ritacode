import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  linkSync,
  symlinkSync,
  unlinkSync,
  readdirSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Service } from '../dist/service.cjs'
import { WorkspaceScope } from '../src/workspaceScope.ts'

mkdirSync('.local', { recursive: true })
const project = () => {
  const dir = mkdtempSync(resolve('.local/工作隔离-'))
  const src = join(dir, 'project')
  mkdirSync(src)
  return { dir, src }
}
async function until(predicate) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > 18000) throw Error('scope test timeout')
    await sleep(25)
  }
}
test('two workspaces see only published changes, and conflicts, stops and deletion never overwrite originals', async (ctx) => {
  const { dir, src } = project()
  const file = join(src, 'main.txt')
  writeFileSync(file, 'one')
  const a = new WorkspaceScope(dir, src),
    b = new WorkspaceScope(dir, src)
  ctx.after(() => {
    a.close()
    b.close()
  })
  await Promise.all([a.prepare(), b.prepare()])
  writeFileSync(join(a.cwd, 'main.txt'), 'two')
  assert.equal(readFileSync(join(b.cwd, 'main.txt'), 'utf8'), 'one')
  await a.publish(false, () => true)
  assert.equal(readFileSync(file, 'utf8'), 'two')
  writeFileSync(join(b.cwd, 'main.txt'), 'stale')
  await assert.rejects(
    b.publish(false, () => true),
    /已变化/,
  )
  await b.prepare()
  assert.equal(readFileSync(join(b.cwd, 'main.txt'), 'utf8'), 'two')
  writeFileSync(join(b.cwd, 'next.txt'), 'private')
  await assert.rejects(
    b.publish(true, () => true),
    /禁止写回/,
  )
  await assert.rejects(
    b.publish(false, () => false),
    /已取消/,
  )
  unlinkSync(join(b.cwd, 'main.txt'))
  await assert.rejects(
    b.publish(false, () => true),
    /不自动删除/,
  )
  assert.deepEqual(readdirSync(src), ['main.txt'])
  assert.equal(readFileSync(file, 'utf8'), 'two')
})
test('source links never import outside data or accept writes, even when created during a turn', async (ctx) => {
  const { dir, src } = project()
  const other = join(dir, 'other')
  mkdirSync(other)
  writeFileSync(join(other, 'original.txt'), 'protected')
  linkSync(join(other, 'original.txt'), join(src, 'linked.txt'))
  symlinkSync(other, join(src, 'redirect'), 'junction')
  const scope = new WorkspaceScope(dir, src)
  ctx.after(() => scope.close())
  await scope.prepare()
  assert.deepEqual(readdirSync(scope.cwd), [])
  writeFileSync(join(scope.cwd, 'linked.txt'), 'changed')
  await assert.rejects(
    scope.publish(false, () => true),
    /链接/,
  )
  unlinkSync(join(scope.cwd, 'linked.txt'))
  mkdirSync(join(scope.cwd, 'new'))
  writeFileSync(join(scope.cwd, 'new', 'bad.txt'), 'changed')
  symlinkSync(other, join(src, 'new'), 'junction')
  await assert.rejects(
    scope.publish(false, () => true),
    /重定向/,
  )
  unlinkSync(join(scope.cwd, 'new', 'bad.txt'))
  symlinkSync(other, join(scope.cwd, 'trap'), 'junction')
  await assert.rejects(
    scope.publish(false, () => true),
    /链接/,
  )
  scope.close()
  await until(() => !existsSync(scope.root))
  assert.equal(readFileSync(join(other, 'original.txt'), 'utf8'), 'protected')
  assert.equal(existsSync(join(other, 'bad.txt')), false)
  assert.throws(() => new WorkspaceScope(dir, dir), /单独选择/)
})

// These processes speak ACP over the actual Windows host. No network or model credentials.
const fixture = String.raw`
const fs=require('fs'), {join}=require('path')
const [name,real,other,scenario]=process.argv.slice(1)
const log=scenario==='startup' && name==='DSH'
if(log)fs.writeFileSync('debug.log','started')
const send=o=>console.log(JSON.stringify({jsonrpc:'2.0',...o}))
const update=text=>send({method:'session/update',params:{sessionId:name,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line)
 const ok=result=>send({id,result})
 if(method==='initialize')ok({protocolVersion:1,agentCapabilities:{loadSession:true}})
 if(method==='session/new')ok({sessionId:name,models:{currentModelId:'local',availableModels:[{modelId:'local',name:'local'}]}})
 if(method!=='session/prompt')return
 const text=params.prompt[0].text
 const finish=msg=>{update(msg);ok({stopReason:'end_turn'})}
 if(text.endsWith('direct'))return finish(process.cwd()===real?'original':'private')
 for(const path of [join(real,'outside.txt'),join(other,'outside.txt')]){
    try{fs.writeFileSync(path,'bad');return finish('unexpected outside write')}catch(e){if(!['EACCES','EPERM'].includes(e.code))throw e}
 }
 if(text.endsWith('stop now')){
   fs.writeFileSync('partial.txt','incomplete')
   update('waiting for cancel')
   return
 }
 if(text.endsWith('readonly')){
   fs.writeFileSync('readonly.txt','bad')
   return finish('changed')
 }
 if(log && (!fs.existsSync('debug.log') || fs.readFileSync('debug.log','utf8')!=='started'))
   return send({id,error:{code:-32603,message:'startup log removed'}})
 if(scenario==='startup' && name==='MiMo Code')
   return ok({stopReason:'end_turn',usage:{totalTokens:0}})
 if(!scenario && (name==='DSH'||name==='StepCode')){
    fs.writeFileSync('partial.txt','incomplete')
    return send({id,error:{code:name==='DSH'?-32603:403,message:'real_name_required'}})
 }
 if(fs.existsSync('partial.txt'))throw Error('failed writes leaked')
 const role=Number(text.match(/分工是 role-(\d)/)[1])
 const before=fs.readFileSync('progress.txt','utf8')
 if(before!=='012345'.slice(0,role))throw Error('bad handoff')
 if(role<5)fs.writeFileSync('progress.txt',before+role)
 finish('verified role '+role+' by '+name)
})
`
const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code', 'DSH', 'OpenCode', 'StepCode']
function realProcesses(ctx, scenario = '') {
  const { dir, src } = project()
  const s = new Service(process.cwd(), dir, false)
  ctx.after(() => s.close())
  // All ACP workers are fixtures. Never poll the host's unrelated account balances.
  s.prefs.refresh = 0
  s.refreshChannel = async () => {}
  for (const name of names) {
    const a = s.adapter(name)
    s.paths[name] = process.execPath
    a.custom = !(scenario === 'startup' && name === 'DSH')
    a.cmd = { exe: process.execPath, args: ['-e', fixture, name, src, dir, scenario] }
  }
  return { s, dir, src }
}
test(
  'six real local ACP processes: DSH and StepCode fail, replacements inherit files and roles, no out-of-scope writes',
  { skip: process.platform !== 'win32' },
  async (ctx) => {
    const { s, dir, src } = realProcesses(ctx)
    writeFileSync(join(src, 'progress.txt'), '')
    const id = await s.action({
      op: 'room',
      command: {
        kind: 'create',
        cwd: src,
        title: '接手',
        access: 'full',
        members: names.map((name, i) => ({ name, role: 'role-' + i })),
      },
    })
    const room = s.rooms.list[0]
    await until(() => s.threads.every((t) => !t.busy))
    assert.ok(
      s.threads.every((t) => t.online),
      JSON.stringify(s.threads.map((t) => [t.name, t.items.at(-1)?.value])),
    )
    const choices = room.members.map(({ id }) => ({ id, model: s.thread(id).model, source: '免费积分' }))
    await s.action({
      op: 'room',
      command: { kind: 'task', id, target: 'all', task: 'handoff', files: ['progress.txt'], choices },
    })
    await until(() => !s.rooms.running(id))
    const round = room.rounds[0]
    assert.equal(round.state, '完成', JSON.stringify(round))
    assert.equal(round.steps.filter((x) => x.actorId).length, 2)
    assert.equal(round.steps.filter((x) => x.state === '完成').length, 6)
    assert.equal(readFileSync(join(src, 'progress.txt'), 'utf8'), '01234')
    assert.deepEqual(readdirSync(src), ['progress.txt'])
    assert.equal(existsSync(join(dir, 'outside.txt')), false)
    assert.notEqual(round.steps[5].actorId, room.members[4].id)
    s.close()
    const copy = new Service(process.cwd(), dir, true)
    ctx.after(() => copy.close())
    assert.deepEqual(copy.rooms.list[0].rounds[0], JSON.parse(JSON.stringify(round)))
  },
)
test(
  'six local ACP clients: MiMo returns empty, another member takes over, DSH retains its startup log and steps 5 and 6 finish',
  { skip: process.platform !== 'win32' },
  async (ctx) => {
    const { s, src } = realProcesses(ctx, 'startup')
    writeFileSync(join(src, 'progress.txt'), '')
    const id = await s.action({
      op: 'room',
      command: {
        kind: 'create',
        cwd: src,
        title: '断点接手验收',
        access: 'ask',
        isolated: true,
        autoTakeover: true,
        members: names.map((name, i) => ({ name, role: 'role-' + i })),
      },
    })
    const room = s.rooms.list[0]
    await until(() => s.threads.every((t) => !t.busy))
    assert.ok(s.threads.every((t) => t.online && t.isolated))
    const choices = room.members.map(({ id }) => ({ id, model: s.thread(id).model, source: '免费积分' }))
    await s.action({
      op: 'room',
      command: { kind: 'task', id, target: 'all', task: 'handoff', files: ['progress.txt'], choices },
    })
    await until(() => !s.rooms.running(id))
    const round = room.rounds[0]
    assert.equal(round.state, '完成', round.reason)
    assert.equal(round.steps.filter((x) => x.state === '完成').length, 6)
    assert.ok(round.steps[2].actorId)
    assert.equal(round.steps.filter((x) => x.actorId).length, 1, 'only MiMo should require a substitute')
    assert.equal(readFileSync(join(src, 'progress.txt'), 'utf8'), '01234')
    assert.deepEqual(readdirSync(src), ['progress.txt'])
    assert.ok(s.book.page(0).some((c) => c.name === 'DSH' && c.state === '成功'))
  },
)
test(
  'real ACP cancellation, deny and explicit scope changes: failed writes never publish and no stale process is reused',
  { skip: process.platform !== 'win32' },
  async (ctx) => {
    const { s, src } = realProcesses(ctx)
    const [id] = s.start(['OpenCode'], src)
    const t = () => s.thread(id)
    await until(() => !t().busy)
    const send = async (text) => {
      await s.action({
        op: 'send',
        parallel: false,
        jobs: [{ id, text, model: t().model, source: '免费积分' }],
      })
    }
    const scope = async (isolated, mode = 'full') => {
      const old = s.clients.get(id)
      await s.action({ op: 'access', id, mode, isolated })
      await until(() => !t().busy)
      assert.ok(t().online)
      if (old && isolated !== undefined) assert.notEqual(s.clients.get(id), old)
    }
    await scope(false)
    await send('direct')
    await until(() => !t().busy)
    assert.equal(t().items.findLast((i) => i.kind === 'answer').value, 'original')
    await scope(true, 'deny')
    await send('readonly')
    await until(() => !t().busy)
    assert.match(t().items.at(-1).value, /禁止写回/)
    await send('stop now')
    await until(() => t().items.at(-1)?.value === 'waiting for cancel')
    await assert.rejects(s.action({ op: 'access', id, mode: 'full', isolated: false }), /结束/)
    await s.action({ op: 'stop', id })
    await until(() => !t().busy)
    assert.deepEqual(readdirSync(src), [])
  },
)

test('failed output recovery preserves changed named deliveries only, off project and never via links', async (ctx) => {
  const { dir, src } = project()
  const a = new WorkspaceScope(dir, src)
  ctx.after(() => a.close())
  writeFileSync(join(src, 'old.md'), 'same')
  await a.prepare()
  mkdirSync(join(a.cwd, 'docs'))
  writeFileSync(join(a.cwd, 'docs', 'report.md'), 'unpublished')
  writeFileSync(join(a.cwd, 'unrelated.txt'), 'other')
  writeFileSync(join(a.cwd, '.env'), 'ignored')
  const files = ['docs/report.md', 'old.md', '../other', '.env']
  assert.equal(await a.retain(files, () => false), undefined)
  const kept = await a.retain(files, () => true)
  assert.equal(readFileSync(join(kept, 'docs', 'report.md'), 'utf8'), 'unpublished')
  assert.deepEqual(readdirSync(kept), ['docs'])
  assert.deepEqual(readdirSync(src), ['old.md'])
  linkSync(join(src, 'old.md'), join(a.cwd, 'linked.md'))
  await assert.rejects(
    a.retain(['linked.md'], () => true),
    /拒绝/,
  )
})

test('reject broken named files before publishing any staged edits, without running them', async (ctx) => {
  const { dir, src } = project()
  const scope = new WorkspaceScope(dir, src)
  ctx.after(() => scope.close())
  writeFileSync(join(src, 'report.sql'), 'SELECT 1;')
  await scope.prepare()
  writeFileSync(join(scope.cwd, 'a.txt'), 'new')
  writeFileSync(join(scope.cwd, 'report.sql'), '\x60\x60\x60sql\nSELECT 2;\n\x60\x60\x60')
  await assert.rejects(
    scope.publish(false, () => true, ['report.sql']),
    /代码块/,
  )
  assert.deepEqual(readdirSync(src), ['report.sql'])
  assert.equal(readFileSync(join(src, 'report.sql'), 'utf8'), 'SELECT 1;')
  writeFileSync(join(scope.cwd, 'report.sql'), 'SELECT 2;')
  writeFileSync(join(scope.cwd, 'orders.json'), '{')
  await assert.rejects(
    scope.publish(false, () => true, ['orders.json']),
    /JSON 格式无效/,
  )
  assert.deepEqual(readdirSync(src), ['report.sql'])
  writeFileSync(join(scope.cwd, 'orders.json'), '[]')
  assert.equal(await scope.publish(false, () => true, ['report.sql', 'orders.json']), 3)
})
