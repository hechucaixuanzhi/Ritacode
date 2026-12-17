import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { Service } from '../dist/service.cjs'

async function session(ctx, name = 'WorkBuddy') {
  mkdirSync('.local', { recursive: true })
  const s = new Service(process.cwd(), mkdtempSync(resolve('.local/acp-catalog-')), true)
  ctx.after(() => s.close())
  await s.warm(name)
  const [id] = s.start([name], s.cwd)
  const t = s.thread(id)
  assert.ok(t.online)
  return {
    client: s.clients.get(id),
    choose: (value) => s.action({ op: 'model', id, value }),
    update: (data) => s.observe(t, { sessionUpdate: 'config_option_update', ...data }),
    view: () => s.snapshot().threads.find((x) => x.id === id),
  }
}

const option = (values) => [{ id: 'model', category: 'model', type: 'select', ...values }]

test('empty config list falls back to legacy models without dropping distinct billing IDs', async (ctx) => {
  const { update, view } = await session(ctx)
  update({
    configOptions: option({ currentValue: 'hy4flash-free', options: [] }),
    models: {
      currentModelId: 'hy4flash-free',
      availableModels: [
        { modelId: 'hy4flash-free', name: 'Hy4 Flash' },
        { modelId: 'hy4flash', name: 'Hy4 Flash' },
      ],
    },
  })
  assert.deepEqual(
    view().models.map((m) => m.id),
    ['hy4flash-free', 'hy4flash'],
  )
})

test('a current-only ACP update retains the existing choices', async (ctx) => {
  const { update, view } = await session(ctx)
  update({ models: { currentModelId: 'demo-large' } })
  assert.equal(view().model, 'demo-large')
  assert.deepEqual(
    view().models.map((m) => m.id),
    ['demo-small', 'demo-large'],
  )
})

test('a list-only update replaces stale models, de-duplicates IDs and preserves current', async (ctx) => {
  const { update, view } = await session(ctx)
  update({
    configOptions: option({
      options: [
        { options: [{ value: 'demo-small' }, { value: 'demo-next' }] },
        { value: 'demo-next' },
        { value: '' },
      ],
    }),
    models: { availableModels: [{ modelId: 'stale' }] },
  })
  assert.equal(view().model, 'demo-small')
  assert.deepEqual(
    view().models.map((m) => m.id),
    ['demo-small', 'demo-next'],
  )
})

test('the confirmed model change refreshes the session choices', async (ctx) => {
  const { client, choose, view } = await session(ctx)
  client.request = async () => ({
    configOptions: option({
      currentValue: 'demo-large',
      options: [{ value: 'demo-large' }, { value: 'demo-next' }],
    }),
  })
  await choose('demo-large')
  assert.equal(view().model, 'demo-large')
  assert.deepEqual(
    view().models.map((m) => m.id),
    ['demo-large', 'demo-next'],
  )
})

test('model updates can advertise a new config id for the next selection', async (ctx) => {
  const { client, choose, update } = await session(ctx)
  update({ configOptions: option({ id: 'model-picker', currentValue: 'demo-small' }) })
  let sent
  client.request = async (method, params) => {
    sent = [method, params.configId, params.value]
    return { configOptions: option({ id: 'model-picker', currentValue: params.value }) }
  }
  await choose('demo-large')
  assert.deepEqual(sent, ['session/set_config_option', 'model-picker', 'demo-large'])
})

test('legacy set_model rejects an explicit contradictory reply', async (ctx) => {
  const { client, choose, view } = await session(ctx)
  client.config = ''
  client.request = async () => ({ models: { currentModelId: 'demo-small' } })
  await assert.rejects(choose('demo-large'), /未确认所选模型/)
  assert.equal(view().online, false)
  assert.notEqual(view().model, 'demo-large')
})

test('legacy set_model accepts an empty success reply', async (ctx) => {
  const { client, choose, view } = await session(ctx)
  client.config = ''
  client.request = async () => null
  await choose('demo-large')
  assert.equal(view().model, 'demo-large')
})

test('set_config_option still requires positive confirmation', async (ctx) => {
  const { client, choose } = await session(ctx)
  client.request = async () => ({})
  await assert.rejects(choose('demo-large'), /未确认所选模型/)
})

test('a MiniMax permission change in a model reply cannot report success after disconnect', async (ctx) => {
  const { client, choose, view } = await session(ctx, 'MiniMax Code')
  client.request = async () => ({
    configOptions: [
      ...option({ currentValue: 'demo-large' }),
      { id: 'permissionMode', currentValue: 'auto' },
    ],
  })
  await assert.rejects(choose('demo-large'), /已断开/)
  assert.equal(view().online, false)
  assert.notEqual(view().model, 'demo-large')
})

test('ACP provider errors expose only known categories and keep unrelated fields private', async (ctx) => {
  const { client } = await session(ctx)
  const secret = 'do-not-display-on-screen'
  function diagnostic(data, message = 'Internal error') {
    let result
    client.pending.set(-1, { method: 'session/prompt', reject: (e) => (result = e.message) })
    client.receive({ id: -1, error: { code: -32603, message, data } })
    assert.ok(result && !result.includes(secret))
    return result
  }
  assert.match(diagnostic({ error: { code: 'model_not_found', message: secret } }), /模型不可用/)
  assert.match(
    diagnostic({ statusCode: 403, error: { type: 'unsupported_country_region_territory' } }),
    /地区/,
  )
  assert.match(diagnostic({ response: { status: 403, body: secret } }), /权限/)
  assert.match(diagnostic({ cause: { status: 401 }, token: secret }), /^需要登录/)
  assert.match(diagnostic(null, 'Authorization required'), /^需要登录/)
  assert.match(diagnostic({ status: 429, message: secret }), /限流/)
  assert.match(diagnostic({ details: [{ code: 'RateLimitExceeded' }] }), /限流/)
  assert.match(diagnostic({ status: 429, error: { code: 'insufficient_quota' } }), /可用额度不足/)
  assert.match(diagnostic({ error: { message: 'real_name_required' } }), /实名认证/)
  assert.match(diagnostic(null, 'content_filter ' + secret), /安全策略/)
  assert.match(diagnostic({ error: { message: 'The model abc is no longer available' } }), /模型不可用/)
  assert.match(diagnostic('模型已下线 ' + secret), /模型不可用/)
  const fallback = diagnostic(
    { request: { message: 'login required' }, prompt: 'model_not_found' },
    secret,
  )
  assert.match(fallback, /原生服务内部错误 \(-32603\)/)
  assert.equal(diagnostic({ status: 404 }), fallback)
  assert.equal(diagnostic({ message: 'request reference 403' }), fallback)
  assert.equal(diagnostic({ message: 'unknown error ' + secret }), fallback)
})
