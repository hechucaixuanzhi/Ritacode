import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Service } from '../dist/service.cjs'

function profile() {
  mkdirSync('.local', { recursive: true })
  return mkdtempSync(resolve('.local/cli-suite-'))
}
const list = (s) => s.action({ op: 'cliList' })
const find = (data, agent) => data.entries.find((e) => e.agent === agent)
const wait = async (t) => {
  const start = Date.now()
  while (t.busy) {
    if (Date.now() - start > 18000) throw Error('timeout')
    await new Promise((r) => setTimeout(r, 30))
  }
}
test('AI CLI catalog persists preferences and excludes disabled automatic clients without disabling manual use', async (ctx) => {
  const dir = profile()
  let s = new Service(process.cwd(), dir, true)
  ctx.after(() => s.close())
  const inventory = await list(s)
  assert.equal(inventory.entries.filter((x) => x.agent).length, 15)
  assert.ok(find(inventory, 'ZCode'))
  assert.equal(find(inventory, '豆包工作'), undefined)
  assert.ok(inventory.entries.every((x) => x.category === 'AI 助手'))
  const { id } = find(inventory, 'Claude Code')
  for (const op of ['cliFavorite', 'cliHide', 'cliAuto'])
    await s.action({ op, id, value: op !== 'cliAuto' })
  await assert.rejects(s.action({ op: 'cliRemove', id }), /不能移除/)
  await assert.rejects(s.action({ op: 'cliCheck', id: 'untrusted' }), /未找到/)
  await assert.rejects(s.action({ op: 'cliHide', id, value: 1 }), /开关值/)
  assert.equal(s.clients.size, 0)
  s.close()
  s = new Service(process.cwd(), dir, true)
  const entry = find(await list(s), 'Claude Code')
  assert.ok(entry.favorite && entry.hidden && !entry.autoConnect)
  await s.warm()
  assert.equal(s.snapshot().agents.filter((a) => a.warm).length, 14)
  assert.equal(s.snapshot().agents.find((a) => a.name === 'Claude Code').warm, undefined)
  await s.action({ op: 'catalog', name: 'Claude Code' })
  assert.equal(s.snapshot().agents.find((a) => a.name === 'Claude Code').warm, '在线')
  assert.equal(s.threads.length, 0)
})
test('manual command approval is scoped to the selected local file; never discover by executing or accept renderer paths', async (ctx) => {
  const dir = profile(),
    s = new Service(process.cwd(), dir, false)
  ctx.after(() => s.close())
  const path = join(dir, "助手 & sample's.cjs")
  const marker = join(dir, 'called')
  const contents =
    "require('node:fs').writeFileSync(" +
    JSON.stringify(marker) +
    ",JSON.stringify(process.argv.slice(2))); console.log(process.argv[2]==='--help'?'Usage: my-agent':'my-agent 1.2.3')"
  writeFileSync(path, contents)
  let approvals = 0
  s.cli.host.pick = async () => path
  s.cli.host.confirm = async () => ++approvals > 1
  const inventory = await s.action({ op: 'cliAdd', path: 'untrusted' })
  const item = inventory.entries.find((x) => x.path === path)
  assert.ok(item.custom && !item.agent)
  const id = item.id
  assert.ok(!existsSync(marker))
  await assert.rejects(s.action({ op: 'cliCheck', id }), /未运行/)
  assert.ok(!existsSync(marker))
  const checked = await s.action({ op: 'cliCheck', id, args: ['--prompt', 'untrusted'] })
  assert.equal(checked.entries.find((e) => e.id === id).check.text, 'my-agent 1.2.3')
  assert.deepEqual(JSON.parse(readFileSync(marker)), ['--version'])
  assert.equal((await s.action({ op: 'cliHelp', id })).text, 'Usage: my-agent')
  assert.equal(approvals, 2)
  assert.deepEqual(JSON.parse(readFileSync(marker)), ['--help'])
  const launch = []
  s.cli.host.launch = async (item, cwd) => {
    launch.push([item.path, cwd])
    return true
  }
  await s.action({ op: 'cliTerminal', id, cwd: dir, path: 'fake.exe' })
  assert.deepEqual(launch, [[path, dir]])
  writeFileSync(path, contents + '\n//changed')
  await assert.rejects(s.action({ op: 'cliCheck', id }), /已更改/)
  const scanned = await s.action({ op: 'cliScan' })
  assert.equal(scanned.entries.find((e) => e.id === id).check, undefined)
  await s.action({ op: 'cliHelp', id })
  assert.equal(approvals, 3)
  await s.action({ op: 'cliRemove', id })
  assert.ok(existsSync(path))
  assert.equal(
    (await list(s)).entries.some((e) => e.id === id),
    false,
  )
  assert.equal(s.threads.length, 0)
})

const fixture = String.raw`
const argv=process.argv.slice(1)
const respond=v=>console.log(JSON.stringify(v))
if(argv[0]==='login')console.error('Logged in using ChatGPT')
else if(argv[0]==='auth')respond({loggedIn:true,authMethod:'oauth_token',apiProvider:'firstParty'})
else {
  const prompt=require('node:fs').readFileSync(0,'utf8')
  if(argv[0]==='exec'){
    respond({type:'turn.started'})
    respond({type:'item.completed',item:{type:'agent_message',text:'review-687'}})
    respond({type:'turn.completed',usage:{input_tokens:2,output_tokens:3}})
  } else {
    let result='answer'
    const call=prompt.match(/RITA_CALL \{"requestId":"(\w+)"/)
    if(prompt.includes('【Rita 自动协作】')||prompt.includes('【Rita 主控汇总】')&&call){
      result='RITA_CALL '+JSON.stringify({requestId:call[1],tool:'request_review',agent:'Codex CLI',task:'review the request '+(prompt.includes('【Rita 主控汇总】')?'again':'once')})
    } else if(prompt.includes('【Rita 主控汇总】')) {
      if(!prompt.includes('task-551')||!prompt.includes('review-687'))process.exit(6)
      result='verified-687'
    } else if(prompt.includes('continue-219'))result=prompt.includes('verified-687')?'history-ok':'no-history'
    respond({type:'result',subtype:'success',is_error:false,result})
  }
}
`
function mockPrint(ctx) {
  const s = new Service(process.cwd(), profile(), false)
  ctx.after(() => s.close())
  for (const [name, print] of [
    ['Claude Code', 'claude'],
    ['Codex CLI', 'codex'],
  ]) {
    const a = s.adapter(name)
    a.cmd = { print, exe: process.execPath, args: ['-e', fixture, '--'] }
    a.entry = process.execPath
  }
  return s
}
test('per-turn CLI lead receives brief and actual result, retains follow-up history and honors opt-out', async (ctx) => {
  const s = mockPrint(ctx)
  const [id] = s.start(['Claude Code'], s.cwd)
  const t = s.thread(id)
  await wait(t)
  const send = async (text, team) => {
    await s.action({
      op: 'send',
      parallel: false,
      jobs: [{ id, model: t.model, automatic: t.name, source: '原生默认', text, team }],
    })
    await wait(t)
  }
  await send('task-551', { agents: ['Codex CLI'], files: [] })
  assert.equal(t.team.steps.length, 1)
  assert.equal(t.team.steps[0].result, 'review-687')
  assert.equal(t.items.at(-1).value, 'verified-687')
  assert.equal(s.threads.length, 1)
  await send('continue-219')
  assert.equal(t.items.at(-1).value, 'history-ok')
  await s.action({ op: 'dropContext', id })
  await send('continue-219')
  assert.equal(t.items.at(-1).value, 'no-history')
})
test('stateless lead cannot reword a dispatch and pay the same partner again', async (ctx) => {
  const s = mockPrint(ctx)
  const [id] = s.start(['Claude Code'], s.cwd)
  const t = s.thread(id)
  await wait(t)
  s.adapter('OpenCode').cmd = { exe: process.execPath, args: [] }
  await s.action({
    op: 'send',
    parallel: false,
    jobs: [
      {
        id,
        model: t.model,
        automatic: t.name,
        source: '原生默认',
        text: 'task-551',
        team: { agents: ['Codex CLI', 'OpenCode'], files: [] },
      },
    ],
  })
  await wait(t)
  assert.equal(t.team.steps.length, 1)
  assert.equal(t.team.state, '失败')
  assert.match(t.team.summary, /不能重复/)
  assert.equal(t.items.filter((i) => i.agent === 'Codex CLI' && i.tokens).length, 1)
})
