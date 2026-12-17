import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { PrintClient } from '../dist/printClient.cjs'

// Use Node as a stand-in. This suite must never execute the installed model CLIs.
beforeEach((ctx) => {
  mkdirSync('.local', { recursive: true })
  const original = process.env.CODEX_HOME
  const home = mkdtempSync(resolve('.local/print 原生目录-'))
  process.env.CODEX_HOME = home
  ctx.after(() => {
    if (original === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = original
    rmSync(resolve(home, 'models_cache.json'), { force: true })
    rmdirSync(home)
  })
})

const fixture = String.raw`
const emit=value=>console.log(JSON.stringify(value))
const args=process.argv.slice(1)
const input=require('node:fs').readFileSync(0,'utf8')
if(process.env.RITACODE_RUN_MARKER || process.env.PRINT_API_KEY) process.exit(5)
if(input==='wait') setInterval(()=>{},10000)
else if(input==='malformed')console.log('SENSITIVE_UNEXPECTED_OUTPUT')
else if(input==='empty')process.exit(0)
else if(input==='oversized')process.stdout.write('x'.repeat(8_000_001))
else if(args[0]==='-p'){
  const data={type:'result',subtype:'success',is_error:false,
    usage:{input_tokens:2,cache_creation_input_tokens:7,cache_read_input_tokens:13,output_tokens:3},
    total_cost_usd:0.01,permission_denials:[],
    result:JSON.stringify({args,input,cwd:process.cwd()})}
  if(input==='auth')Object.assign(data,{is_error:true,result:'not logged in SENSITIVE_TOKEN'})
  if(input==='deny')data.permission_denials=[{tool_input:'SENSITIVE_INPUT'}]
  if(input==='partial')data.subtype='error_max_turns'
  if(input==='blank')data.result='  '
  if(input==='broken-usage')data.usage.input_tokens=-3
  if(input==='exit')process.exitCode=5
  process.stderr.write('SENSITIVE_STDERR')
  process.stdout.write(JSON.stringify(data,null,2))
}else{
  emit({type:'thread.started',thread_id:'fake'})
  if(input==='recover')emit({type:'item.completed',item:{type:'error',message:'Model metadata for SENSITIVE_NOTICE not found. Defaulting to fallback metadata'}})
  if(input==='early')emit({type:'item.completed',item:{type:'agent_message',text:'SENSITIVE_EARLY'}})
  emit({type:'turn.started'})
  if(input==='recover')emit({type:'error',message:'Reconnecting... 2/5 (SENSITIVE_REASON)'})
  if(input==='recover')emit({type:'item.completed',item:{type:'error',message:'Falling back from WebSockets to HTTPS transport. SENSITIVE_REASON'}})
  if(input==='route')emit({type:'turn.failed',error:{message:'workspace routing discovery failed SENSITIVE_REASON'}})
  emit({type:'item.completed',item:{type:'reasoning',text:'SENSITIVE_REASONING'}})
  emit({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'progress'}})
  emit({type:'item.started',item:{type:'command_execution',command:'SENSITIVE_COMMAND'}})
  emit({type:'item.completed',item:{type:'command_execution',aggregated_output:'SENSITIVE_DETAIL',status:'completed'}})
  if(input!=='commentary')emit({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({args,input,cwd:process.cwd()})}})
  if(input==='fail')emit({type:'turn.failed',error:{message:'429: SENSITIVE_REASON'}})
  else if(input==='invalid')emit({type:'item.completed',item:null})
  else if(input!=='truncated'){
    const end=JSON.stringify({type:'turn.completed',usage:{input_tokens:18,cached_input_tokens:11,output_tokens:4,reasoning_output_tokens:2}})
    process.stdout.write(end.slice(0,10))
    process.stdout.write(end.slice(10))
    if(input==='extra')console.log('\n'+end)
    if(input==='exit')process.exitCode=5
  }
}
`

function setup(ctx, print = 'codex') {
  const cwd = mkdtempSync(resolve('.local/print 测试-'))
  const updates = [],
    exits = []
  const client = new PrintClient({ print, exe: process.execPath, args: ['-e', fixture, '--'] }, cwd, {
    update: (e) => updates.push(e),
    ask: () => assert.fail('no tool approvals'),
    exit: (e) => exits.push(e),
  })
  const replies = () =>
    updates.filter((e) => e.sessionUpdate === 'agent_message_chunk').map((e) => e.content.text)
  ctx.after(() => {
    client.close()
    assert.deepEqual(readdirSync(cwd), [])
    assert.doesNotMatch(JSON.stringify({ updates, exits }), /SENSITIVE_/)
  })
  return { client, cwd, replies, updates, exits }
}

test('Codex reconnect progress can reach a final answer, terminal routing failures stay failures', async (ctx) => {
  const { client, cwd, replies } = setup(ctx)
  await client.open(cwd, '')
  await client.prompt('recover')
  assert.equal(JSON.parse(replies()[0]).input, 'recover')
  await assert.rejects(client.prompt('route'), /工作区路由/)
  await assert.rejects(client.prompt('early'), /格式无效/)
  assert.equal(replies().length, 1)
})
test('Claude Code print uses stdin, no tools or session persistence, and only known model aliases', async (ctx) => {
  const { client, cwd, replies, updates } = setup(ctx, 'claude')
  assert.equal((await client.init()).agentCapabilities.loadSession, false)
  await assert.rejects(client.open(cwd, 'old-session'))
  assert.equal(client.session, '')
  const view = await client.open(cwd, '')
  assert.equal(view.current, 'default')
  assert.deepEqual(
    view.models.map((m) => m.id),
    ['default', 'sonnet', 'opus'],
  )
  await assert.rejects(client.setModel('--resume'))
  await assert.rejects(client.request('authenticate', {}))
  assert.throws(() => client.decide('any', true))
  await assert.rejects(client.prompt(' '))
  const input = '第一行\n🧪 中英文 & | --help'
  const result = await client.prompt(input)
  assert.equal(result.stopReason, 'end_turn')
  assert.equal(result.usage.totalTokens, 25)
  assert.deepEqual(JSON.parse(replies()[0]), {
    input,
    cwd,
    args: [
      '-p',
      '--output-format',
      'json',
      '--input-format',
      'text',
      '--no-session-persistence',
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--permission-mode',
      'dontAsk',
    ],
  })
  assert.deepEqual(updates.at(-1).cost, { amount: 0.01, currency: 'USD' })
  await client.setModel('sonnet')
  await client.prompt('第二次')
  const second = JSON.parse(replies()[1])
  assert.equal(second.input, '第二次')
  assert.deepEqual(second.args.slice(-2), ['--model', 'sonnet'])
})

test('Codex print requires completed turn, scrubs diagnostics and counts cached tokens once', async (ctx) => {
  const { client, cwd, replies, updates } = setup(ctx)
  await client.init()
  const view = await client.open(cwd, '')
  assert.deepEqual(
    view.models.map((m) => m.id),
    ['default'],
  )
  await assert.rejects(client.setModel('opus'))
  const input = '测试 "引号"\n--not-an-argument'
  process.env.PRINT_API_KEY = 'fixture'
  process.env.RITACODE_RUN_MARKER = 'fixture'
  let result
  try {
    result = await client.prompt(input)
  } finally {
    delete process.env.PRINT_API_KEY
    delete process.env.RITACODE_RUN_MARKER
  }
  assert.equal(result.usage.totalTokens, 22)
  assert.equal(replies().length, 1)
  assert.deepEqual(JSON.parse(replies()[0]), {
    input,
    cwd,
    args: [
      'exec',
      '--json',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--color',
      'never',
      '-',
    ],
  })
  assert.deepEqual(
    updates.map((e) => e.sessionUpdate),
    ['tool_call', 'tool_call_update', 'agent_message_chunk'],
  )
  assert.equal(updates[0].kind, 'execute')
})

test('Codex lists only visible, safe native models and pins selected slugs until a new connection', async (ctx) => {
  const cache = resolve(process.env.CODEX_HOME, 'models_cache.json')
  const visible = { visibility: 'list', slug: 'gpt-6.1-test', display_name: 'GPT Test' }
  const unsafe = ['--resume', '-c', 'model --help', 'a\nb', 'a&b', 'a/b', 'x'.repeat(129)]
  writeFileSync(
    cache,
    JSON.stringify({
      models: [
        null,
        { ...visible, base_instructions: 'SENSITIVE_PROMPT' },
        { ...visible, display_name: 'duplicate' },
        { ...visible, slug: 'default' },
        { ...visible, slug: 'hidden', visibility: 'hide' },
        { slug: 'unknown' },
        ...unsafe.map((slug) => ({ ...visible, slug })),
        { visibility: 'list', slug: 'gpt_mini' },
        { ...visible, slug: 'gpt-test', display_name: 'unsafe\u202Ename' },
      ],
    }),
  )
  const { client, cwd, replies } = setup(ctx)
  const view = await client.open(cwd, '')
  assert.equal(view.current, 'default')
  assert.deepEqual(view.models, [
    { id: 'default', name: '原生默认' },
    { id: visible.slug, name: visible.display_name },
    { id: 'gpt_mini', name: 'gpt_mini' },
    { id: 'gpt-test', name: 'gpt-test' },
  ])
  view.models[1].id = '--resume'
  writeFileSync(cache, JSON.stringify({ models: [{ ...visible, slug: 'new-model' }] }))
  for (const id of [...unsafe, 'new-model', 'hidden', 'unknown', visible.display_name])
    await assert.rejects(client.setModel(id), /模型不可用/)
  await client.setModel(visible.slug)
  await client.prompt('first')
  const explicit = JSON.parse(replies()[0]).args
  assert.deepEqual(explicit.slice(-3), ['--model', visible.slug, '-'])
  await client.setModel('default')
  await client.prompt('second')
  const fallback = JSON.parse(replies()[1]).args
  assert.equal(fallback.includes('--model'), false)
  assert.deepEqual(explicit.slice(0, -3), fallback.slice(0, -1))
  const next = setup(ctx)
  const fresh = await next.client.open(next.cwd, '')
  assert.deepEqual(
    fresh.models.map((m) => m.id),
    ['default', 'new-model'],
  )
  const claude = setup(ctx, 'claude')
  await claude.client.open(claude.cwd, '')
  await assert.rejects(claude.client.setModel('new-model'), /模型不可用/)
})

test('Codex ignores damaged caches and relative profile locations', async (ctx) => {
  const cache = resolve(process.env.CODEX_HOME, 'models_cache.json')
  for (const raw of ['{', 'null', '{"models":{}}', '{"models":[null,42]}']) {
    writeFileSync(cache, raw)
    const { client, cwd } = setup(ctx)
    assert.deepEqual(await client.open(cwd, ''), {
      current: 'default',
      models: [{ id: 'default', name: '原生默认' }],
    })
  }
  writeFileSync(cache, JSON.stringify({ models: [{ visibility: 'list', slug: 'untrusted' }] }))
  process.env.CODEX_HOME = relative(process.cwd(), process.env.CODEX_HOME)
  const { client, cwd } = setup(ctx)
  const view = await client.open(cwd, '')
  assert.deepEqual(view.models, [{ id: 'default', name: '原生默认' }])
  await assert.rejects(client.setModel('untrusted'), /模型不可用/)
})

test('Neither print backend forwards partial answers, diagnostics, malformed or oversized packets', async (ctx) => {
  for (const print of ['claude', 'codex']) {
    const { client, cwd, replies } = setup(ctx, print)
    await client.open(cwd, '')
    const cases =
      print === 'claude'
        ? ['auth', 'deny', 'partial', 'blank', 'broken-usage']
        : ['fail', 'invalid', 'truncated', 'extra', 'commentary', 'oversized']
    for (const input of [...cases, 'exit', 'malformed', 'empty']) {
      await assert.rejects(
        client.prompt(input),
        (error) => {
          assert.doesNotMatch(error.message, /SENSITIVE_/)
          if (input === 'auth') assert.match(error.message, /需要登录/)
          if (input === 'fail') assert.match(error.message, /用量受限/)
          return true
        },
        input,
      )
      assert.deepEqual(replies(), [])
    }
  }
})

test('Print turns cannot overlap, cancellation releases a turn and close permanently rejects prompts', async (ctx) => {
  const { client, cwd, replies, exits } = setup(ctx)
  await client.open(cwd, '')
  const turn = client.prompt('wait')
  await assert.rejects(client.prompt('other'), /尚未结束/)
  await assert.rejects(client.setModel('default'))
  client.cancel()
  await assert.rejects(turn, /取消/)
  await client.prompt('recover')
  assert.equal(replies().length, 1)
  const another = client.prompt('wait')
  client.close()
  client.close()
  await assert.rejects(another, /已断开/)
  await assert.rejects(client.prompt('next'), /连接/)
  assert.deepEqual(exits, ['已断开'])
})
test('Print timeout and failed launch do not publish a reply', async (ctx) => {
  const { client, cwd, replies } = setup(ctx, 'claude')
  await client.open(cwd, '')
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const waiting = client.prompt('wait')
  ctx.mock.timers.tick(600000)
  await assert.rejects(waiting, /超时/)
  ctx.mock.timers.reset()
  assert.deepEqual(replies(), [])
  const missing = new PrintClient({ print: 'codex', exe: resolve(cwd, 'missing.exe'), args: [] }, cwd, {
    update: () => assert.fail('no output'),
    ask: () => assert.fail('no permissions'),
    exit: () => {},
  })
  await missing.open(cwd, '')
  await assert.rejects(missing.prompt('test'), /无法启动|输入中断/)
  missing.close()
})
