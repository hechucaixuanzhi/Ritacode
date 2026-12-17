import test from 'node:test'
import assert from 'node:assert/strict'
import { parseVisibleQuota } from '../src/visibleQuota.ts'

const at = new Date(2026, 11, 16).getTime()
const parse = (name, ...labels) => parseVisibleQuota(name, labels, at)

const doubaoSummary = [
  '免费体验',
  '订阅与额度管理',
  '获赠套餐生效中 · 2027年1月2日到期',
  '可用额度',
  '可用额度',
  '12,588',
  '套餐',
  '7,200',
  '赠送',
  '5,388',
  '小豆体验套餐 已用 0/7,200',
  '活动赠送额度 已用 112/2,400',
  '活动赠送额度 已用 0/2,400',
  '订阅豆包',
  '享更多额度',
  '额度消耗明细',
  '额度重置',
  '订阅记录',
]

test('Doubao gifted plan and credits count once and have different expiry information', () => {
  const rows = parse('豆包工作', ...doubaoSummary)
  assert.deepEqual(
    rows.map((r) => [r.plan, r.left, r.total, r.expiresLabel]),
    [
      ['获赠套餐', 7200, 7200, '2027年1月2日'],
      ['赠送', 5388, undefined, undefined],
    ],
  )
  for (const r of rows) {
    assert.equal(r.name, '豆包工作')
    assert.equal(r.at, at)
    assert.equal(r.unit, '额度')
    assert.equal(r.source, '活动赠送')
    assert.equal(r.displayOnly, true)
    assert.equal(r.origin, 'native')
    assert.equal(r.expires, undefined)
    assert.equal(r.reset, undefined)
  }
  const noDetails = parse('豆包工作', ...doubaoSummary.slice(0, 10))
  assert.equal(noDetails.length, 2)
  assert.equal(noDetails[0].total, undefined)
  const spent = parse(
    '豆包工作',
    ...doubaoSummary.with(7, '0').with(5, '5,388').with(10, '小豆体验套餐 已用 7,200/7,200'),
  )
  assert.equal(spent[0].left, 0)
  assert.equal(spent[0].total, 7200)
})

test('Doubao ignores conflicting totals, invalid dates, detail pages and malformed progress', () => {
  for (const labels of [
    doubaoSummary.with(5, '12,587'),
    doubaoSummary.with(7, '7,20,0'),
    doubaoSummary.with(8, '已用'),
    doubaoSummary.with(10, '小豆体验套餐 已用 1/7,200'),
    doubaoSummary.with(10, '小豆体验套餐 已用 abc/7,200'),
    doubaoSummary.with(2, '获赠套餐生效中 · 2027年2月29日到期'),
    ['可用额度', ...doubaoSummary.slice(3)],
  ])
    assert.deepEqual(parse('豆包工作', ...labels), [])
  assert.deepEqual(parse('ZCode', ...doubaoSummary), [])
})

test('ZCode GLM trial card keeps the labeled expiry separate from undated reset hints', () => {
  const rows = parse(
    'ZCode',
    'Start Plan',
    'GLM Coding Plan 体验卡',
    '到期 12月22日',
    '剩余额度',
    '5 小时剩余',
    '100%',
    '每周剩余',
    '99%',
    '12月22日',
    'ZCode MCP',
    'ZCode 预置插件 MCP 每日合计额度',
    '100%',
    '12月17日',
    '加油包',
    '暂无可用加油包',
  )
  assert.deepEqual(
    rows.map((r) => [r.plan, r.left]),
    [
      ['GLM Coding Plan 体验卡 · 5 小时', 100],
      ['GLM Coding Plan 体验卡 · 每周', 99],
      ['GLM Coding Plan 体验卡 · ZCode MCP', 100],
    ],
  )
  for (const r of rows) {
    assert.equal(r.expiresLabel, '12月22日')
    assert.equal(r.expires, undefined)
    assert.equal(r.reset, undefined)
    assert.equal(r.total, 100)
    assert.equal(r.unit, '%')
    assert.equal(r.source, '免费积分')
    assert.equal(r.origin, 'native')
    assert.equal(r.displayOnly, true)
  }
})

test('ZCode trial expiry accepts only valid explicit month and day and stays in its card', () => {
  const title = 'GLM Coding Plan 体验卡'
  for (const hint of [
    '12月22日',
    '到期 2月30日',
    '到期 0月1日',
    '到期 13月3日',
    '到期 4月31日',
    '到期 12月22日 其他信息',
  ]) {
    const [row] = parse('ZCode', title, hint, '5 小时剩余', '9%')
    assert.equal(row.expiresLabel, undefined)
    assert.equal(row.expires, undefined)
    assert.equal(row.reset, undefined)
  }
  const rows = parse('ZCode', title, '到期 12月22日', '每周剩余', '25%', '加油包', '剩余 20 积分')
  assert.equal(rows[1].source, '付费余额')
  assert.equal(rows[1].expiresLabel, undefined)
  assert.deepEqual(
    parse('ZCode', title, '到期 12月22日', '剩余额度', 'ZCode MCP', '其他通知', '100%'),
    [],
  )
  assert.deepEqual(
    parse('ZCode', title, '到期 12月22日', 'ZCode MCP', 'ZCode 预置插件 MCP 每日合计额度', '100%'),
    [],
  )
})

test('partial renewal labels do not hide balances or produce guessed dates', () => {
  const rows = parse(
    'ZCode',
    '体验套餐',
    '今日余额',
    '到期 2026-12-28',
    'GLM-5.4',
    '60%',
    '每天 00:00 刷新',
    '600 / 1000',
  )
  assert.equal(rows[0].left, 600)
  assert.equal(rows[0].expires, undefined)
  assert.equal(rows[0].reset, undefined)
  const weekly = parse('豆包工作', '订阅与额度管理', '剩余额度', '每周', '明天 12:00 重置', '６３％')
  assert.equal(weekly[0].left, 63)
  assert.equal(weekly[0].reset, undefined)
  assert.deepEqual(parse('豆包工作', '剩余积分 2 4', '剩余次数 2 积分', '可用积分 2 次'), [])
})

test('ZCode Start Plan uses the exact remaining tokens, not the rounded percentage', () => {
  const rows = parse(
    'ZCode',
    '体验套餐',
    '今日余额',
    '到期 2026-12-19 19:30',
    'GLM-5.4',
    '80%',
    '00:00 刷新',
    '799,999 / 1,000,000',
    'GLM-5.3-Flash',
    '0%',
    '0 / 500,000',
  )
  assert.deepEqual(
    rows.map((r) => [r.left, r.total, r.unit]),
    [
      [799999, 1000000, 'tokens'],
      [0, 500000, 'tokens'],
    ],
  )
  assert.notEqual(rows[0].plan, rows[1].plan)
  for (const r of rows) {
    assert.equal(r.name, 'ZCode')
    assert.equal(r.source, '免费积分')
    assert.equal(r.origin, 'native')
    assert.equal(r.displayOnly, true)
    assert.equal(r.at, at)
    assert.equal(r.expires, new Date(2026, 11, 19, 19, 30).getTime())
    assert.equal(r.reset, undefined)
  }
})

test('ZCode remaining limits keep independent periods and absolute reset times', () => {
  const rows = parse(
    'ZCode',
    '编程套餐',
    '个人',
    '剩余额度',
    '5 小时',
    '2026-12-16 21:30 重置',
    '85%',
    '每周',
    '0%',
    '工具调用',
    '80%',
    'ZCode MCP',
    '80%',
  )
  assert.deepEqual(
    rows.map((r) => [r.left, r.total, r.unit]),
    [
      [85, 100, '%'],
      [0, 100, '%'],
      [80, 100, '%'],
      [80, 100, '%'],
    ],
  )
  assert.equal(rows[0].reset, new Date(2026, 11, 16, 21, 30).getTime())
  assert.equal(rows[1].reset, undefined)
  assert.equal(rows[0].source, '订阅额度')
  assert.equal(new Set(rows.map((r) => r.plan)).size, 4)
})

test('Doubao work only uses explicit remaining or used data and keeps no unrelated labels', () => {
  const rows = parse(
    '豆包工作',
    '订阅与额度管理',
    '敏感字段 13812345678',
    '周额度',
    '已用',
    '12.5%',
    '下次重置',
    '2026年12月20日 18:05',
    '免费积分',
    '剩余：1,200 / 1,500 积分',
    '有效期至 2027-01-02 12:34:00',
    '可用次数',
    '0',
    '可用积分 24',
  )
  assert.deepEqual(
    rows.map((r) => [r.left, r.total, r.unit]),
    [
      [87.5, 100, '%'],
      [1200, 1500, '积分'],
      [0, undefined, '次'],
      [24, undefined, '积分'],
    ],
  )
  assert.equal(rows[0].reset, new Date(2026, 11, 20, 18, 5).getTime())
  assert.equal(rows[1].expires, new Date(2027, 0, 2, 12, 34).getTime())
  assert.equal(rows[1].source, '免费积分')
  assert.ok(rows.every((r) => r.displayOnly && r.origin === 'native'))
  assert.doesNotMatch(JSON.stringify(rows), /敏感|13812345678/)
})

test('No balance inferred from headline allowances, costs, dates, ambiguous or malformed values', () => {
  for (const name of ['豆包工作', 'ZCode']) {
    assert.deepEqual(
      parse(
        name,
        '订阅与额度管理',
        '剩余额度',
        '总量 200',
        '月额度 10,000 积分',
        '已用 3 次',
        '领取 10 积分',
        '剩余 3 天',
        '23%',
        '3 / 100',
        '已使用 104%',
        '剩余 4/3 次',
        '剩余 1,23 积分',
        '可用积分 -5',
        '积分余额',
        '详情',
        '70',
        '个人套餐 9 折',
        '免费积分 300',
        '重置机会 剩余 1 次',
        '可重置额度',
        '2次',
        '当前模型 2026',
      ),
      [],
    )
  }
  assert.deepEqual(parse('ZCode', '编程套餐', '5 小时', '80%'), [])
  assert.deepEqual(parse('豆包工作', '订阅与额度管理', '周额度', '80%'), [])
})

test('Other controls end a card; invalid and partial dates never acquire a timestamp', () => {
  const rows = parse(
    '豆包工作',
    '周额度已用 3 / 10 次',
    '到期时间：2026-02-30 00:01',
    '下次重置 12-18 20:00',
    '可用积分：3',
    '查看订阅',
    '到期时间 2027-01-01 00:00',
  )
  assert.equal(rows.length, 2)
  assert.equal(rows[0].left, 7)
  assert.ok(rows.every((r) => r.expires === undefined && r.reset === undefined))
})
