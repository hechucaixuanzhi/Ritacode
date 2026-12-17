import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import { PrintClient } from '../dist/printClient.cjs'

const windows = { skip: process.platform !== 'win32' }
mkdirSync('.local', { recursive: true })
const dir = () => mkdtempSync(resolve('.local/job 测试-'))

// The preview keeps listening even when its intermediate launcher disappears.
// Each fixture times out independently so a regression can't leave a server up.
const preview = String.raw`
  const net = require('node:net'), fs = require('node:fs')
  const server = net.createServer(socket => socket.end())
  server.listen(0, '127.0.0.1', () => {
    fs.writeFileSync('ready.tmp', JSON.stringify({pid:process.pid, port:server.address().port}))
    fs.renameSync('ready.tmp','ready.json')
  })
  setTimeout(() => process.exit(1), 30000)
`
const launch = `
  const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(preview)}], {
    detached:true, stdio:'ignore', windowsHide:true
  })
  child.unref()
`
const tools = `
  const {spawnSync} = require('node:child_process')
  function runTool() {
    const link = spawnSync(process.execPath, ['-e', ${JSON.stringify(launch)}], {
      stdio:'ignore', windowsHide:true, timeout:5000
    })
    if(link.status!==0)process.exit(1)
  }
  setTimeout(() => process.exit(1), 30000)
`
const acp =
  tools +
  String.raw`
  require('node:readline').createInterface({input:process.stdin}).on('line',raw=>{
    const {id, method}=JSON.parse(raw)
    const reply=result=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
    if(method==='initialize') reply({protocolVersion:1})
    if(method==='session/new') reply({sessionId:'fake'})
    if(method==='session/prompt') runTool()
    // Intentionally ignore session/cancel and stdin EOF.
  })
`
const runPrint = tools + '\nrunTool()'
const rpc =
  tools +
  String.raw`
  const model={provider:'test',id:'one'}
  require('node:readline').createInterface({input:process.stdin}).on('line',raw=>{
    const {id, type}=JSON.parse(raw)
    const reply=data=>console.log(JSON.stringify({id,command:type,type:'response',success:true,data}))
    if(type==='get_state') reply({model,sessionId:'fake'})
    if(type==='get_available_models') reply({models:[model]})
    if(type==='prompt'){reply({disposition:'started'});runTool()}
  })
`

async function until(check, timeout = 10000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > timeout) throw Error('process cleanup timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
async function ready(cwd) {
  const file = join(cwd, 'ready.json')
  await until(() => existsSync(file))
  const server = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(await listening(server.port), true)
  return server
}
function listening(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const done = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket
      .on('connect', () => done(true))
      .on('error', (e) => {
        if (e.code === 'ECONNREFUSED') done(false)
        else reject(e)
      })
    // A timeout is inconclusive: do not count it as proof that the port closed.
    socket.setTimeout(1000, () => done(undefined))
  })
}
async function gone({ pid, port }) {
  // Windows can report ESRCH while kernel socket teardown is still pending.
  // Require both shutdown signals to agree within the same 3 second deadline.
  const start = performance.now()
  await until(async () => {
    try {
      process.kill(pid, 0)
      return false
    } catch (e) {
      if (e.code !== 'ESRCH') throw e
    }
    return (await listening(port)) === false
  }, 3000)
  assert.ok(performance.now() - start <= 3000, 'preview PID or port still active at 3s')
}

test(
  'stopping an ACP turn closes only its preview even after the launcher exited; app exit closes the other',
  windows,
  async (ctx) => {
    const svc = new Service(process.cwd(), dir(), true)
    ctx.after(() => svc.close())
    const cmd = { exe: process.execPath, args: ['-e', acp] }
    svc.adapter('OpenCode').cmd = cmd
    async function start() {
      const cwd = dir()
      const [id] = await svc.action({ op: 'start', names: ['OpenCode'], cwd })
      await until(() => !svc.thread(id).busy)
      const t = svc.thread(id)
      assert.ok(t.online)
      await svc.action({
        op: 'send',
        jobs: [{ id, text: 'test', source: '未知', model: t.model }],
        parallel: false,
      })
      return { id, server: await ready(cwd) }
    }
    const first = await start()
    const second = await start()
    const at = Date.now()
    await svc.action({ op: 'stop', id: first.id })
    await gone(first.server)
    ctx.diagnostic('Preview closed in ' + (Date.now() - at) + ' ms')
    assert.equal(await listening(second.server.port), true)
    svc.close()
    await gone(second.server)
  },
)

test(
  'cancelling a print turn reaps a detached preview without relying on stdin',
  windows,
  async (ctx) => {
    const cwd = dir()
    const client = new PrintClient(
      { exe: process.execPath, args: ['-e', runPrint, '--'], print: 'codex' },
      cwd,
      {
        update: () => {},
        ask: () => assert.fail(),
        exit: () => {},
      },
    )
    ctx.after(() => client.close())
    await client.open(cwd, '')
    const done = assert.rejects(client.prompt('test'), /取消/)
    const server = await ready(cwd)
    client.cancel()
    await done
    await gone(server)
  },
)

test('a stalled RPC agent ignoring abort cannot keep its preview alive', windows, async (ctx) => {
  const svc = new Service(process.cwd(), dir(), true)
  ctx.after(() => svc.close())
  const cwd = dir()
  svc.adapter('StepCode').cmd = { exe: process.execPath, args: ['-e', rpc], rpc: 'step' }
  const [id] = await svc.action({ op: 'start', names: ['StepCode'], cwd })
  await until(() => !svc.thread(id).busy)
  const t = svc.thread(id)
  assert.ok(t.online)
  await svc.action({
    op: 'send',
    jobs: [{ id, text: 'test', source: '未知', model: t.model }],
    parallel: false,
  })
  const server = await ready(cwd)
  await svc.action({ op: 'cancel', id })
  await gone(server)
})

test('owner crash closes the private Windows job and its orphaned preview', windows, async (ctx) => {
  const cwd = dir()
  const module = new URL('../dist/printClient.cjs', import.meta.url)
  const script = `
    const {PrintClient}=require(${JSON.stringify(fileURLToPath(module))})
    const client=new PrintClient({exe:process.execPath,args:['-e',${JSON.stringify(runPrint)},'--'],print:'codex'},process.cwd(),{update:()=>{},ask:()=>{},exit:()=>{}})
    client.open(process.cwd(),'').then(()=>client.prompt('crash'))
  `
  const owner = spawn(process.execPath, ['-e', script], { cwd, windowsHide: true, stdio: 'ignore' })
  const closed = once(owner, 'exit')
  ctx.after(() => {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill()
  })
  const server = await ready(cwd)
  owner.kill()
  await closed
  await gone(server)
})

test(
  'stopping a group cleans a finished member preview and the current member preview, leaving the idle member connected',
  windows,
  async (ctx) => {
    const svc = new Service(process.cwd(), dir(), true)
    ctx.after(() => svc.close())
    const cwd = dir(),
      first = dir(),
      second = dir()
    const names = ['WorkBuddy', 'MiniMax Code', 'MiMo Code']
    for (const [name, folder, finish] of [
      ['WorkBuddy', first, true],
      ['MiniMax Code', second, false],
    ]) {
      const script =
        'process.chdir(' +
        JSON.stringify(folder) +
        ');\n' +
        acp.replace(
          "if(method==='session/prompt') runTool()",
          "if(method==='session/prompt'){ runTool(); " +
            (finish
              ? `console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fake',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'已完成'}}}}));reply({stopReason:'end_turn'})`
              : '') +
            ' }',
        )
      svc.adapter(name).cmd = { exe: process.execPath, args: ['-e', script] }
    }
    const id = await svc.action({
      op: 'room',
      command: {
        kind: 'create',
        title: '协作',
        cwd,
        members: names.map((name) => ({ name, role: '执行' })),
      },
    })
    const room = svc.rooms.list.find((r) => r.id === id)
    const members = room.members.map((m) => svc.thread(m.id))
    await until(() => members.every((m) => m.online))
    const choices = members.map((m) => ({ id: m.id, source: '未知', model: m.model }))
    await svc.action({ op: 'room', command: { kind: 'task', id, target: 'all', task: '预览', choices } })
    const servers = await Promise.all([ready(first), ready(second)])
    assert.deepEqual(
      room.rounds.at(-1).steps.map((m) => m.state),
      ['完成', '执行中', '等待中'],
    )
    const at = Date.now()
    await svc.action({ op: 'room', command: { id, kind: 'stop' } })
    await Promise.all(servers.map(gone))
    assert.deepEqual(
      members.map((m) => m.online),
      [false, false, true],
    )
    ctx.diagnostic('Both group previews closed in ' + (Date.now() - at) + ' ms')
  },
)
