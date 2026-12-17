import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Service } from '../dist/service.cjs'
import { nativeEnv } from '../src/adapters.ts'

const fixture = String.raw`
const {createInterface}=require('node:readline')
const emit=v=>console.log(JSON.stringify(v))
let model={provider:'local',id:'one'}
const list=process.argv[1]==='empty'?[]:[model,{provider:'other',id:'one'}]
createInterface({input:process.stdin}).on('line',line=>{
  const {id,type,provider,modelId,message}=JSON.parse(line)
  const ok=data=>emit({type:'response',id,command:type,success:true,data})
  if(type==='get_state')ok({model,sessionId:'test'})
  else if(type==='get_available_models')ok({models:list})
  else if(type==='set_model'){model={provider,id:modelId};ok(model)}
  else if(type==='prompt'){
    if(!message.startsWith('【Ritacode 本轮上下文】'))process.exit(3)
    const task=message.split('【本轮请求】\n').at(-1)
    ok({disposition:'started'})
    const chunk=delta=>emit({type:'message_update',assistantMessageEvent:{type:'text_delta',delta}})
    chunk('A')
    emit({type:'agent_end'})
    if(task==='wait')return
    if(task==='plan'){
      emit({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'400: {"message":"you have no active step plan subscription","type":"request_params_invalid"}'}})
      return emit({type:'agent_settled'})
    }
    if(task==='verify'){
      emit({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'403: {"message":"Identity verification is required", "type":"real_name_required"}'}})
      return emit({type:'agent_settled'})
    }
    if(task==='fail')return emit({type:'agent_settled',failure:{message:'failed sk-123456abcdef'}})
    chunk('B')
    emit({type:'message_end',message:{role:'assistant',usage:{totalTokens:9}}})
    emit({type:'agent_settled'})
  }else if(type==='abort')process.exit(0)
  else process.exit(2)
})
`
async function wait(fn) {
  const end = Date.now() + 6000
  while (!fn()) {
    if (Date.now() > end) throw Error('test timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}
async function connect(ctx, empty = false) {
  mkdirSync('.local', { recursive: true })
  const svc = new Service(process.cwd(), mkdtempSync(resolve('.local/rpc-')), false)
  ctx.after(() => svc.close())
  const name = empty ? 'Pi Agent Desktop' : 'StepCode'
  svc.adapter(name).cmd = {
    exe: process.execPath,
    args: ['-e', fixture, empty ? 'empty' : 'ok'],
    rpc: empty ? 'pi' : 'step',
  }
  const [id] = await svc.action({ op: 'start', names: [name], cwd: svc.cwd })
  const t = svc.thread(id)
  await wait(() => !t.busy)
  const send = (text) =>
    svc.action({ op: 'send', jobs: [{ id, model: t.model, text, source: '免费积分' }], parallel: false })
  return { svc, t, id, send }
}
test('RPC keeps provider identity, streams until settlement, filters errors and stops', async (ctx) => {
  const { svc, t, id, send } = await connect(ctx)
  assert.equal(t.online, true)
  assert.deepEqual(
    t.models.map((m) => m.id),
    ['local/one', 'other/one'],
  )
  await svc.action({ op: 'model', id, value: 'other/one' })
  assert.equal(t.model, 'other/one')
  await assert.rejects(send('/login'), /不执行命令/)
  assert.equal(t.items.filter((i) => i.kind === 'user').length, 0)
  await send('ok')
  await wait(() => !t.busy)
  assert.equal(t.items.find((i) => i.kind === 'answer').value, 'AB')
  assert.equal(t.items.at(-1).tokens, 9)
  await send('fail')
  await wait(() => !t.busy)
  assert.match(t.items.at(-1).value, /failed.*已隐藏/)
  await send('verify')
  await wait(() => !t.busy)
  assert.match(t.items.at(-1).value, /403.*实名认证/)
  assert.doesNotMatch(t.items.at(-1).value, /Identity verification/)
  await send('plan')
  await wait(() => !t.busy)
  assert.match(t.items.at(-1).value, /400.*StepCode.*没有有效.*订阅/)
  assert.doesNotMatch(t.items.at(-1).value, /request_params_invalid|subscription/)
  await send('wait')
  await wait(() => t.items.at(-1)?.value === 'A')
  assert.equal(t.busy, true)
  await svc.action({ op: 'cancel', id })
  assert.equal(t.online, false)
  await assert.rejects(svc.action({ op: 'restart', id }), /不支持恢复/)
})
test('empty model list and launch-only apps cannot receive prompts', async (ctx) => {
  const { svc, t, send } = await connect(ctx, true)
  assert.equal(t.online, false)
  assert.match(t.items.at(-1).value, /没有可用模型/)
  await assert.rejects(send('blocked'))
  for (const name of ['豆包工作']) {
    assert.equal(svc.adapter(name).cmd, null)
    await assert.rejects(svc.action({ op: 'start', names: [name], cwd: svc.cwd }), /CLI 不可用/)
    await assert.rejects(svc.action({ op: 'path', name, value: process.execPath }), /仅支持启动/)
  }
})
test('Pi uses desktop profile and no inherited API keys', () => {
  const base = {
    LOCALAPPDATA: resolve('.local'),
    OPENAI_API_KEY: 'sentinel',
    DEEPSEEK_API_KEY: 'sentinel',
    PI_CODING_AGENT_DIR: 'other',
  }
  const env = nativeEnv({ rpc: 'pi' }, base)
  assert.equal(env.PI_CODING_AGENT_DIR, join(base.LOCALAPPDATA, 'PiDesktopProfile', 'agent'))
  assert.equal(env.PI_CODING_AGENT_SESSION_DIR, join(base.LOCALAPPDATA, 'PiDesktopProfile', 'sessions'))
  assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(env.DEEPSEEK_API_KEY, undefined)
  assert.equal(base.PI_CODING_AGENT_DIR, 'other')
})
