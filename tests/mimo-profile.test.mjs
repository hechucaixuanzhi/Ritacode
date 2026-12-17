import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, linkSync } from 'node:fs'
import { configureMiMo, isMiMoApi, isMiMoApiModel } from '../src/mimoProfile.ts'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'rita-mimo-test-'))
  const roaming = join(home, 'Roaming')
  const exe = join(roaming, 'npm/node_modules/@mimo-ai/cli/vendor/mimo.exe')
  const file = join(home, '.config/mimocode/mimocode.jsonc')
  for (const name of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'XDG_CONFIG_HOME',
    'MIMOCODE_CONFIG',
    'MIMOCODE_CONFIG_DIR',
    'MIMOCODE_CONFIG_CONTENT',
    'MIMO_API_KEY',
    'MIMO_BASE_URL',
    'MIMO_API_BASE',
  ]) {
    const value = process.env[name]
    t.after(() => {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    })
    delete process.env[name]
  }
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: roaming })
  for (const target of [exe, file]) mkdirSync(dirname(target), { recursive: true })
  writeFileSync(exe, 'test')
  const apiKey = 'sk-' + 'fake'.repeat(8)
  const xiaomi = {
    npm: '@ai-sdk/openai-compatible',
    models: { 'mimo-v2.6-flash': {} },
    options: { apiKey },
  }
  const config = {
    $schema: 'https://mimo.xiaomi.com/config.json',
    model: 'xiaomi/mimo-v2.6-flash',
    provider: { xiaomi },
  }
  const save = (c) => writeFileSync(file, '// global\n' + JSON.stringify(c))
  const cmd = {
    exe,
    args: ['acp'],
    loopback: true,
    sandbox: { native: 'MiMo Code', root: join(home, 'temporary') },
  }
  save(config)
  return { cmd, file, config, apiKey, save, xiaomi }
}

test('隔离 MiMo ACP 仅引用全局原生配置路径，保持私有目录，禁用项目级配置', (t) => {
  const { cmd, file, apiKey } = fixture(t)
  const env = { HOME: 'private', XDG_CONFIG_HOME: 'private/config' }
  const before = readFileSync(file)
  assert.equal(isMiMoApi({ ...cmd, sandbox: undefined }), true)
  configureMiMo(cmd, env)
  assert.deepEqual(env, {
    HOME: 'private',
    XDG_CONFIG_HOME: 'private/config',
    MIMOCODE_CONFIG: file,
    MIMOCODE_DISABLE_PROJECT_CONFIG: '1',
  })
  assert(!JSON.stringify(env).includes(apiKey))
  assert.deepEqual(readFileSync(file), before)
  assert.equal(isMiMoApiModel('xiaomi/mimo-v2.6-pro-ultraspeed'), true)
  for (const m of ['other/mimo-v2.6-flash', 'xiaomi/mimo-', 'xiaomi/mimo-../../override'])
    assert.equal(isMiMoApiModel(m), false)
})

test('MiMo 不给自定义命令、跨应用入口或带额外参数的进程传递原生配置', (t) => {
  const { cmd } = fixture(t)
  for (const change of [
    { custom: true },
    { node: true },
    { args: ['acp', '--config', 'other'] },
    { exe: 'mimo.exe' },
    { sandbox: { native: 'DSH' } },
  ]) {
    const env = {
      MIMOCODE_CONFIG: 'x',
      MIMOCODE_CONFIG_CONTENT: 'sensitive',
      MIMOCODE_CONFIG_DIR: 'unsafe',
    }
    const invalid = { ...cmd, ...change }
    assert.equal(isMiMoApi(invalid), false)
    configureMiMo(invalid, env)
    assert(!env.MIMOCODE_CONFIG && !env.MIMOCODE_CONFIG_CONTENT && !env.MIMOCODE_CONFIG_DIR)
  }
  const env = {}
  configureMiMo({ ...cmd, sandbox: undefined }, env)
  assert(!env.MIMOCODE_CONFIG)
})

test('MiMo 拒绝附加插件、服务重定向、密钥占位、环境覆盖及有冲突的全局文件', (t) => {
  const { cmd, file, config, save, xiaomi } = fixture(t)
  for (const change of [
    { plugin: ['hook'] },
    { mcp: {} },
    { model: 'other/mimo-v2.6-flash' },
    { provider: { xiaomi, other: {} } },
    {
      provider: {
        xiaomi: { ...xiaomi, options: { ...xiaomi.options, baseURL: 'https://proxy.invalid' } },
      },
    },
    {
      provider: {
        xiaomi: { ...xiaomi, models: { 'mimo-v2.5': { api: { url: 'https://proxy.invalid' } } } },
      },
    },
    { provider: { xiaomi: { ...xiaomi, options: { apiKey: '{env:OTHER}' } } } },
  ]) {
    save({ ...config, ...change })
    assert.equal(isMiMoApi(cmd), false)
  }
  save(config)
  for (const k of [
    'MIMOCODE_CONFIG',
    'MIMOCODE_CONFIG_CONTENT',
    'MIMO_API_KEY',
    'MIMO_API_BASE',
    'XDG_CONFIG_HOME',
  ]) {
    process.env[k] = 'override'
    assert.equal(isMiMoApi(cmd), false)
    delete process.env[k]
  }
  linkSync(file, file + '.copy')
  assert.equal(isMiMoApi(cmd), false)
})
