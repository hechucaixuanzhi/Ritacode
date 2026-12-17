import { test } from 'node:test'
import assert from 'node:assert/strict'
import { billing, nativeApiModel, apiEligible } from '../src/types.ts'
import { inventory } from '../src/modelBands.ts'
import { autoGroups } from '../src/modelBands.ts'
test('MiMo official API model and isolation respect cost settings', () => {
  const a = { name: 'MiMo Code', channel: '小米 API' }
  const id = 'xiaomi/mimo-v2.6-flash'
  assert.equal(billing(a, id, { allowApi: true }), 'API Key')
  assert.match(billing(a, id, {}), /启用原生 API/)
  assert.equal(nativeApiModel({ ...a, custom: true }, id), false)
  assert.equal(nativeApiModel({ ...a, channel: undefined }, id), false)
})
test('recent failing model is skipped for automatic grouping, explicit choice remains available', () => {
  const model = 'deepseek-flash'
  const a = {
    name: 'Claude Code',
    preview: { model, models: [{ id: model }] },
    modelChecks: { [model]: { ok: false, at: Date.now() } },
  }
  const s = { agents: [a], threads: [] }
  const manual = { sota: [], module: [], quick: [] }
  assert.deepEqual(autoGroups(s, manual).module, [])
  const choice = { name: a.name, model }
  assert.deepEqual(autoGroups(s, { ...manual, module: [choice] }).module, [choice])
  a.modelChecks[model].at -= 31 * 60 * 1000
  assert.deepEqual(autoGroups(s, manual).module, [choice])
})
const name = 'Claude Code'
const a = { name, channel: 'DeepSeek API', auth: '按次调用 · 仅对话' }
const prefs = { allowApi: true }
test('Claude Code follows the verified native DeepSeek profile and the API switch', () => {
  for (const id of ['deepseek-flash', 'deepseek-v4-pro']) {
    assert.equal(billing(a, id, prefs), 'API Key')
    assert.match(billing(a, id, {}), /启用原生 API/)
    assert.equal(nativeApiModel({ ...a, custom: true }, id), false)
    assert.equal(nativeApiModel({ ...a, channel: 'Claude 原生 OAuth' }, id), false)
  }
  for (const id of ['opus', 'sonnet', 'deepseek-other', 'default']) {
    assert.equal(nativeApiModel(a, id), false)
    assert.equal(apiEligible(a, id), false)
    assert.notEqual(billing(a, id, prefs), '原生默认')
  }
  assert.equal(billing({ ...a, channel: 'Claude 原生 OAuth' }, 'sonnet', prefs), '原生默认')
})
test('live provider catalogs supersede historic rows in the three bands', () => {
  for (const name of ['Claude Code', 'WorkBuddy']) {
    const model = 'deepseek-flash'
    const preview = { model, models: [{ id: model, name: 'DeepSeek Flash' }] }
    const data = { agents: [{ name, preview }], threads: [] }
    assert.deepEqual(
      inventory(data).map((m) => m.model),
      [model],
    )
  }
})
