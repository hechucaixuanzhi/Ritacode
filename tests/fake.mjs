import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
const send = (p) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...p }) + '\n')
let sid = randomUUID(),
  model = 'demo-small',
  job,
  timer
const result = (id, result) => send({ id, result })
const update = (sessionUpdate, data) =>
  send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate, ...data } } })
const chunk = (text) => update('agent_message_chunk', { content: { type: 'text', text } })
function config() {
  return {
    configOptions: [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: model,
        options: ['demo-small', 'demo-large'].map((value) => ({ value, name: value })),
      },
    ],
  }
}
function answer(text) {
  if (!text.startsWith('RITA_CALL ') && !/^\{"(?:steps|decision)":/.test(text)) chunk('模拟回复 · ')
  timer = setTimeout(() => {
    chunk(text)
    update('usage_update', { used: 12, size: 1024 })
    result(job, { stopReason: 'end_turn' })
  }, 360)
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result: r } = JSON.parse(line)
  if (method === 'initialize')
    result(id, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
  if (method === 'session/new') result(id, { sessionId: sid, ...config() })
  if (method === 'session/load') {
    sid = params.sessionId
    chunk('不应重复回放')
    result(id, config())
  }
  if (method === 'session/set_config_option') {
    model = params.value
    result(id, config())
  }
  if (method === 'session/cancel') {
    clearTimeout(timer)
    result(job, { stopReason: 'cancelled' })
  }
  if (method === 'session/prompt') {
    job = id
    const input = params.prompt[0].text
    const raw = input.startsWith('【Ritacode 本轮上下文】')
      ? input.slice(input.indexOf('【本轮请求】\n') + '【本轮请求】\n'.length)
      : input
    if (raw.startsWith('你是群聊的 SOTA 总控')) {
      return answer(
        JSON.stringify({
          steps: [
            { id: 'a', tier: 'quick', task: '提取要求' },
            { id: 'b', tier: 'quick', task: '独立检查' },
            { id: 'c', tier: 'quick', task: '整理交付', dependsOn: ['a', 'b'] },
          ],
        }),
      )
    }
    if (raw.startsWith('你是本轮的 SOTA 复审')) {
      if (raw.includes('测试返工') && !raw.includes('完成修订'))
        return answer(JSON.stringify({ decision: 'redo', ids: ['a'], summary: '补充第一项' }))
      return answer(JSON.stringify({ decision: 'pass', ids: [], summary: '模拟验收通过' }))
    }
    if (raw.startsWith('你是群聊中的执行成员')) {
      if (raw.includes('本次复核意见')) return answer('完成修订')
      return answer('已交付 ' + raw.match(/当前步骤 (\w+)/)?.[1])
    }
    if (raw.startsWith('你正在同一条会话中接力执行任务。')) {
      const role = raw.split('\n\n')[0]
      if (role.includes('主控拆解'))
        return answer('分工如下\nRITA_MODULE 完成模块设计\nRITA_QUICK 核对接口')
      if (role.includes('RITA_REVIEW')) return answer('已核算交付符合要求\nRITA_REVIEW PASS')
    }
    if (raw.startsWith('【Rita 自动协作】')) {
      const buddy = JSON.parse(raw.split('可用伙伴 ')[1].split('\n')[0])[0].name
      const task = raw.split('【用户任务】\n').at(-1)
      return answer(
        'RITA_CALL ' +
          JSON.stringify({
            requestId: raw.match(/RITA_CALL \{"requestId":"([a-f0-9]{16})"/)?.[1],
            tool: task === '审批' ? 'delegate_task' : 'request_review',
            agent: buddy,
            task,
          }),
      )
    }
    if (raw.startsWith('【Rita 协作结果】'))
      return answer('已收到伙伴反馈 · ' + JSON.parse(raw.split('\n')[1]).result)
    if (raw.startsWith('【Rita 子任务】') && !raw.includes('审批') && !raw.includes('等待'))
      return answer(raw.split('\n').at(-1))
    const group = raw.startsWith('你在 Ritacode 的 Bot 群中。')
    const text = group ? raw.split('\n\n本轮用户任务\n').at(-1) : raw
    if (text.includes('退出进程')) process.exit(2)
    if (text.includes('等待')) return
    if (text === '空回复') {
      result(job, { stopReason: 'end_turn', usage: { totalTokens: 0 } })
      return
    }
    if (text.includes('审批')) {
      update('plan', { entries: [{ status: 'in_progress', content: '模拟文件编辑' }] })
      update('tool_call', { toolCallId: '1', title: '模拟修改', kind: 'edit', status: 'pending' })
      send({
        id: 99,
        method: 'session/request_permission',
        params: {
          sessionId: sid,
          toolCall: { title: '模拟写入 sample.txt', rawInput: { path: 'sample.txt' } },
          options: [
            { optionId: 'once', kind: 'allow_once' },
            { optionId: 'reject', kind: 'reject_once' },
          ],
        },
      })
    } else if (group) {
      const step = raw.split('\n\n')[0]
      answer(
        (step.includes('最后一位')
          ? '已复核队友结果并汇总'
          : step.includes('只点名')
            ? '单独答复'
            : '已完成分工并交接') +
          ' · ' +
          text,
      )
    } else answer(text)
  }
  if (id === 99 && r) {
    const yes = r.outcome.optionId === 'once'
    update('tool_call_update', {
      toolCallId: '1',
      status: yes ? 'completed' : 'failed',
      content: yes ? [{ type: 'diff', path: 'sample.txt', oldText: 'before', newText: 'after' }] : [],
    })
    answer(yes ? '已允许' : '已拒绝')
  }
})
