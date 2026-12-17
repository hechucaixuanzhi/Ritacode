import test from 'node:test'
import assert from 'node:assert/strict'
import { matchCommands, querySlash, composeCommand } from '../ui/slash.ts'
import { rememberCommand } from '../src/memorySpec.ts'
import { groupPreference } from '../src/groupSelection.ts'

test('匹配首行与末行快捷命令，保留原稿与路径', () => {
  assert.deepEqual(querySlash('原稿\n/APP'), { key: 'app', before: '原稿', filter: undefined })
  for (const text of [
    'https://x',
    '/usr/bin',
    '中间 /',
    '/test foo',
    '/review\n正文',
    '\x60\x60\x60sh\n/app',
  ])
    assert.equal(querySlash(text), undefined)
  assert.equal(matchCommands('额度', false)[0][0], 'quota')
  assert.equal(matchCommands('only', false).length, 0)
  assert.ok(!matchCommands('', true).some(([key]) => key === 'app'))
  assert.equal(composeCommand('quota', '我的草稿'), '我的草稿')
  assert.equal(rememberCommand(composeCommand('remember', '用中文')).value, '用中文')
})
test('限制执行者和优先派单均只作用于本轮', () => {
  for (const mode of ['only', 'prefer']) {
    const s = { agents: [{ name: 'WorkBuddy' }], threads: [], prefs: {}, rooms: [] }
    const text = composeCommand(mode, '检查文档', 'WorkBuddy')
    const p = groupPreference(text, s)
    assert.deepEqual(p.current, { mode, choices: [{ name: 'WorkBuddy' }] })
    assert.equal(p.saved, undefined)
  }
})
