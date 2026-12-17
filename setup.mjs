import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
const env = { ...process.env, electron_config_cache: resolve('.local/electron') }
if (env.HTTPS_PROXY)
  Object.assign(env, {
    ELECTRON_GET_USE_PROXY: '1',
    GLOBAL_AGENT_HTTPS_PROXY: env.HTTPS_PROXY,
    GLOBAL_AGENT_HTTP_PROXY: env.HTTP_PROXY || env.HTTPS_PROXY,
  })
execFileSync(process.execPath, ['node_modules/electron/install.js'], { env, stdio: 'inherit' })
execFileSync(
  process.execPath,
  [process.env.npm_execpath, 'ci', '--prefix', 'native', '--include=optional', '--no-audit'],
  { env, stdio: 'inherit' },
)
