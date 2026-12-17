import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeMaxAgeMs } from '../src/budget.ts'
import { compareDesktopRoutes, desktopRoutes } from '../src/desktopRouting.ts'
import { parseVisibleQuota } from '../src/visibleQuota.ts'

const at = new Date(2026, 11, 16, 12).getTime()
const page = (...labels) =>
  parseVisibleQuota('ZCode', labels, at).map((b) => ({ ...b, desktopPage: true }))
const trial = page(
  'GLM Coding Plan 体验卡',
  '到期 12月22日',
  '剩余额度',
  '5 小时剩余',
  '100%',
  '每周剩余',
  '99%',
  'ZCode MCP',
  '0%',
)
const [short, week, mcp] = trial
test('ZCode 单独显示的时间不能截断每周窗口，也不推测具体重置日', () => {
  const rows = page(
    'GLM Coding Plan 体验卡',
    '到期 12月22日',
    '剩余额度',
    '5 小时剩余',
    '99%',
    '18:05',
    '每周剩余',
    '99%',
    '12月22日',
    'ZCode MCP',
    '100%',
  )
  assert.equal(desktopRoutes(rows, at)[0]?.left, 99)
  assert.equal(rows[0].reset, undefined)
  assert.equal(rows[1].expiresLabel, '12月22日')
})

test('ZCode 体验卡只使用较小的编程窗口，月日提示保留原文，MCP 不影响文本调度', () => {
  const before = structuredClone(trial)
  assert.deepEqual(desktopRoutes(trial, at), [
    {
      name: 'ZCode',
      source: '免费积分',
      left: 99,
      unit: '%',
      priorityDay: 20261222,
      label: 'GLM Coding Plan 体验卡 · 5 小时 100% · 每周 99% · 到期 12月22日',
    },
  ])
  assert.deepEqual(trial, before)
  assert.deepEqual(desktopRoutes([week, short], at), desktopRoutes(trial, at))
})

test('已识别的个人编程套餐取较早的到期时间，重置时间只用于判断是否要重读', () => {
  const rows = page('编程套餐', '个人', '剩余额度', '5 小时', '42.5%', '每周', '73%')
  rows[0].reset = at + 1000
  rows[0].expires = at + 9000
  rows[1].expires = at + 8000
  const [route] = desktopRoutes(rows, at)
  assert.equal(route.source, '订阅额度')
  assert.equal(route.left, 42.5)
  assert.equal(route.expires, at + 8000)
  assert.deepEqual(desktopRoutes(rows, at + 1000), [])
})

test('任何一个窗口缺失、过期、耗尽或读数有误都不派发，收到新的有效额度后恢复', () => {
  for (const [one, other] of [
    [short, week],
    [week, short],
  ]) {
    assert.deepEqual(desktopRoutes([other, { ...mcp, left: 100 }], at), [])
    for (const patch of [
      { stale: true },
      { blocked: true },
      { left: 0 },
      { left: -1 },
      { left: NaN },
      { left: undefined },
      { left: 101 },
      { total: 150 },
      { unit: 'tokens' },
      { reset: at },
      { expires: at },
      { expires: Infinity },
      { reset: NaN },
      { at: at - 1 },
      { account: '另一个账号' },
      { source: 'API Key' },
      { model: 'GLM-5' },
      { plan: one.plan.replace('GLM Coding Plan 体验卡', 'StartPlan') },
    ])
      assert.deepEqual(desktopRoutes([{ ...one, ...patch }, other], at), [], JSON.stringify(patch))
  }
  assert.deepEqual(desktopRoutes(trial, at - 1), [])
  assert.deepEqual(desktopRoutes(trial, at + nativeMaxAgeMs), [])
  const fresh = trial.map((b) => ({ ...b, at: at + nativeMaxAgeMs }))
  assert.equal(desktopRoutes(fresh, at + nativeMaxAgeMs).length, 1)
  assert.deepEqual(desktopRoutes([...trial, { ...week, left: 0 }], at), [])
})

test('不让 BigModel Key、手工登记或其他桌面应用补齐 ZCode 窗口', () => {
  const keyRows = [short, week].map((b) => ({
    ...b,
    plan: b.plan.replace('GLM Coding Plan 体验卡', 'BigModel 编程套餐'),
    source: '订阅额度',
    desktopPage: false,
  }))
  for (const rows of [
    keyRows,
    keyRows.map((b) => ({ ...b, desktopPage: true })),
    trial.map((b) => ({ ...b, desktopPage: undefined })),
    trial.map((b) => ({ ...b, origin: 'manual' })),
    trial.map((b) => ({ ...b, displayOnly: false })),
    trial.map((b) => ({ ...b, name: '豆包工作' })),
  ]) {
    assert.deepEqual(desktopRoutes(rows, at), [])
    assert.deepEqual(desktopRoutes([short, ...rows], at), [])
    assert.deepEqual(desktopRoutes([...rows, ...trial], at), desktopRoutes(trial, at))
  }
})

test('桌面候选先比较准确到期时间，再比较比例，不跨厂商直接比积分数', () => {
  const [base] = desktopRoutes(trial, at)
  const earlier = { ...base, expires: at + 1000, left: 12 }
  const later = { ...base, expires: at + 2000 }
  const larger = { ...earlier, left: 20, name: '豆包工作' }
  assert.deepEqual([base, earlier, later, larger].sort(compareDesktopRoutes), [
    larger,
    earlier,
    later,
    base,
  ])
  assert.equal(compareDesktopRoutes({ ...larger, unit: '积分' }, { ...earlier, unit: '积分' }), 0)
})

const gifts = (date = '2027年1月2日') =>
  parseVisibleQuota(
    '豆包工作',
    [
      '订阅与额度管理',
      '获赠套餐生效中 · ' + date + '到期',
      '可用额度',
      '可用额度',
      '12,588',
      '套餐',
      '7,200',
      '赠送',
      '5,388',
      '小豆体验套餐 已用 0/7,200',
      '活动赠送额度 已用 112/2,400',
    ],
    at,
  ).map((b) => ({ ...b, desktopPage: true }))

test('豆包工作只算可用的获赠套餐和赠送，日期只标在所属套餐，不生成到期时刻', () => {
  const [plan, bonus] = gifts()
  const [route] = desktopRoutes([plan, bonus, { ...plan, plan: '可用额度', left: 12588 }], at)
  assert.deepEqual(route, {
    name: '豆包工作',
    source: '活动赠送',
    left: 12588,
    unit: '额度',
    priorityDay: 20270102,
    label: '获赠套餐 7200 额度（2027年1月2日到期） · 赠送 5388 额度',
  })
  assert.equal(desktopRoutes([plan, { ...bonus, left: 0 }], at)[0].left, 7200)
  assert.deepEqual(
    desktopRoutes(
      [plan, bonus].map((b) => ({ ...b, left: 0 })),
      at,
    ),
    [],
  )
  assert.deepEqual(desktopRoutes([plan, bonus], at + nativeMaxAgeMs), [])
})

test('套餐过期、用尽或不可核实时，仍可独立用赠送额度，不继承套餐的到期优先级', () => {
  const [plan, bonus] = gifts()
  for (const patch of [
    { expiresLabel: '2026年12月15日' },
    { expiresLabel: '2027年2月29日' },
    { expiresLabel: '12月22日' },
    { expires: at },
    { stale: true },
    { blocked: true },
    { left: 0 },
    { left: 7201 },
    { left: 1.5 },
  ]) {
    const rows = [{ ...plan, ...patch }, bonus]
    const [route] = desktopRoutes(rows, at)
    assert.equal(route.left, 5388)
    assert.equal(route.label, '赠送 5388 额度')
    assert.equal(route.expires, undefined)
    assert.equal(route.priorityDay, undefined)
    assert.equal(desktopRoutes([...rows, ...trial], at)[0].name, 'ZCode')
  }
})

test('同一天不按百分比与额度数比较大小，日期较近的桌面产品优先', () => {
  const both = (date) => desktopRoutes([...gifts(date), ...trial], at)
  assert.equal(both('2026年12月16日')[0].name, '豆包工作')
  assert.equal(both('2026年12月21日')[0].name, '豆包工作')
  assert.equal(both('2027年1月2日')[0].name, 'ZCode')
  const [one, two] = both('2026年12月22日')
  assert.equal(compareDesktopRoutes(one, two), 0)
  assert.equal(compareDesktopRoutes(two, one), 0)
  const exact = trial.map((b) => ({ ...b, expires: at + 1000, expiresLabel: undefined }))
  assert.equal(desktopRoutes([...exact, ...gifts('2026年12月17日')], at)[0].name, 'ZCode')
})

test('ZCode 月日以采集年份为准，跨年仍在新鲜期的旧卡不能顺延一年', () => {
  const end = new Date(2026, 11, 31, 23, 59, 59).getTime()
  const card = (expiresLabel) => trial.map((b) => ({ ...b, at: end, expiresLabel }))
  assert.deepEqual(desktopRoutes(card('12月22日'), end), [])
  assert.deepEqual(desktopRoutes(card('1月1日'), end), [])
  assert.deepEqual(desktopRoutes(card('2月29日'), end), [])
  assert.equal(desktopRoutes(card('12月31日'), end)[0].priorityDay, 20261231)
  assert.deepEqual(desktopRoutes(card('12月31日'), end + 1000), [])
})

test('豆包工作拒绝非桌面额度、跨账户拼接、重复计入和错误单位', () => {
  const [plan, bonus] = gifts()
  for (const patch of [
    { desktopPage: false },
    { displayOnly: false },
    { origin: 'manual' },
    { source: '付费余额' },
    { unit: '%' },
    { model: 'other' },
    { plan: '活动赠送额度' },
  ])
    assert.deepEqual(
      desktopRoutes(
        [plan, bonus].map((b) => ({ ...b, ...patch })),
        at,
      ),
      [],
    )
  assert.deepEqual(desktopRoutes([plan, bonus, bonus], at), [])
  assert.deepEqual(desktopRoutes([plan, { ...bonus, account: '其他账户' }], at), [])
  assert.deepEqual(desktopRoutes([plan, { ...bonus, at: at - 1 }], at), [])
})
