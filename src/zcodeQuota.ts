import { desktopPath } from './windowsInstalls.ts'
import { zcodeWindow, type Adapter } from './adapters.ts'
import type { Balance, NativeRead } from './budget.ts'

const name = 'ZCode'
const endpoint = 'https://bigmodel.cn/api/monitor/usage/quota/limit'
const page = '可在下方读取当前额度页'
const result = (status: string, balances: Balance[] = []): NativeRead => ({ name, status, balances })

// https://github.com/zai-org/ZCode/blob/main/docs/coding-plan-quota-remaining-api.md
// Windows are independent, not additive. percentage means *used*, even at zero.
function personalPlan(raw: unknown, at: number): Balance[] {
  const { code, success, data } = (raw ?? {}) as Record<string, unknown>
  if (success === false || !(code === 200 || code === 0 || (code == null && success === true))) return []
  const { limits, level } = (data ?? {}) as Record<string, unknown>
  if (!Array.isArray(limits) || limits.length > 64) return []
  if (level != null && (typeof level !== 'string' || !/^(lite|pro|max)$/i.test(level))) return []
  const rows: Balance[] = []
  for (const item of limits) {
    const { type, unit, number, percentage, nextResetTime } = item ?? {}
    const window =
      type === 'TOKENS_LIMIT' && unit === 3 && number === 5
        ? '5 小时'
        : type === 'TOKENS_LIMIT' && unit === 6 && (number === 1 || number == null)
          ? '每周'
          : type === 'TIME_LIMIT' && unit === 5 && number === 1
            ? '工具调用 · 每月'
            : ''
    if (!window) continue
    const plan = 'BigModel 编程套餐 · ' + window
    if (rows.some((row) => row.plan === plan)) return []
    if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) return []
    if (
      nextResetTime != null &&
      (!Number.isSafeInteger(nextResetTime) || nextResetTime < 1e12 || nextResetTime >= 1e14)
    )
      return []
    rows.push({
      name,
      source: '订阅额度',
      origin: 'native',
      displayOnly: true,
      plan,
      at,
      unit: '%',
      left: 100 - percentage,
      total: 100,
      reset: nextResetTime ?? undefined,
    })
  }
  return rows
}

export async function zcodeQuota(a: Adapter): Promise<NativeRead> {
  if (
    a.name !== name ||
    a.custom ||
    a.version === 'Demo' ||
    !a.installed ||
    ((!a.launcherOnly || a.entry || a.cmd) && !zcodeWindow(a)) ||
    a.desktop.replaceAll('\\','/').toLowerCase() !== desktopPath('ZCode').replaceAll('\\','/').toLowerCase()
  )
    return result('未识别已安装的内置 ZCode')
  // This explicit opt-in is independent of desktop OAuth and inference keys.
  // There is no proof the key belongs to the current Start Plan or app user.
  const key = process.env.RITACODE_ZCODE_CN_PLAN_KEY?.trim()
  if (!key) return result('未配置国内编程套餐查询密钥，' + page)
  if (!/^[\w-]{1,256}\.[\w-]{1,256}$/.test(key)) return result('请核对国内编程套餐查询密钥，' + page)
  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Authorization: key, Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
    if (response.status === 401 || response.status === 403)
      return result('国内编程套餐查询未获授权，' + page)
    if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > 262144)
      return result('国内编程套餐查询暂不可用，' + page)
    const balances = personalPlan(await response.json(), Date.now())
    return balances.length
      ? result('国内编程套餐 · 未核实与桌面同账号，仅供查看', balances)
      : result('未取得支持的个人编程套餐额度，' + page)
  } catch {
    // Never expose the credential, response body or transport error in the UI.
    return result('国内编程套餐查询暂不可用，' + page)
  }
}
