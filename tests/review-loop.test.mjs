import test from 'node:test'
import { reportedFailure } from '../src/acceptance.ts'
test('纯文字验收清单区分合规声明与交付失败', () => {
  const part = { task: '列出验收清单，不读取或修改文件，不执行测试', files: [] }
  const body = '初始条件：离线。操作：打开。预期：显示界面。未写文件、未读取或修改文件、未执行测试。'
  assert.equal(reportedFailure(body, false, '交付网页', part), false)
  assert.equal(reportedFailure(body + '无法完成。', false, '交付网页', part), true)
  assert.equal(
    reportedFailure(body + '未执行测试。', false, '交付网页', { task: '执行测试', files: [] }),
    true,
  )
})
import { missingPayload } from '../src/reviewLoop.ts'
test('正文任务发现无效工具循环，保留已经开始交付的长文件和文字回复', () => {
  const items = [
    ...Array.from({ length: 5 }, (_, i) => ({
      kind: 'tool',
      value: 'search',
      at: Date.now() - (4 - i) * 16000,
    })),
    { kind: 'answer', value: 'x'.repeat(8000), at: Date.now() },
  ]
  assert(missingPayload(items, ['a.js']))
  assert(!missingPayload(items, ['a.js'], Date.now() + 30000))
  assert(
    !missingPayload(
      items.map((i) => ({ ...i, at: Date.now() })),
      ['a.js'],
    ),
  )
  assert(!missingPayload(items, []))
  assert(!missingPayload(items.slice(1), ['a.js']))
  assert(missingPayload([{ kind: 'answer', value: 'x'.repeat(16000), at: Date.now() }], ['a.js']))
  assert(
    !missingPayload(
      [{ kind: 'answer', value: '<<<RITA_FILE a.js>>>\n' + 'x'.repeat(24000), at: Date.now() }],
      ['a.js'],
    ),
  )
  items.push({ kind: 'answer', value: '<<<RITA_FILE a.js>>>', at: Date.now() })
  assert(!missingPayload(items, ['a.js']))
})
import assert from 'node:assert/strict'
import { rejection, offlineFormat, fileIssues } from '../src/reviewLoop.ts'

test('offline routing recognizes new deliverables, preserves work on existing projects', () => {
  assert(offlineFormat('做一个单文件 HTML 动画').test('demo.html'))
  assert(!offlineFormat('修改现有项目，生成单文件 HTML 动画'))
  assert(!offlineFormat('做一个离线 HTML，实际运行验证'))
  assert(!offlineFormat('给我讲讲 OBJ 文件'))
})

test('closed mesh has valid winding and face references', () => {
  const tetra = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4'
  assert.deepEqual(fileIssues('a.obj', tetra, true), [])
  for (const bad of [
    tetra.slice(0, -8),
    tetra.replace('3 2', '2 3'),
    tetra + '5',
    tetra.replace('0 1 0', '0 0 0'),
  ])
    assert(fileIssues('a.obj', bad, true).length)
  assert.deepEqual(fileIssues('a.obj', 'v 0 0 0', false), [])
})
test('review compiles but does not run generated code', () => {
  assert.deepEqual(fileIssues('index.html', '<script>throw Error("do not execute")</script>', false), [])
  assert(fileIssues('index.html', '<script>let = ;</script>', false).length)
  assert(fileIssues('x.cjs', 'module.exports = (', false).length)
  assert(fileIssues('x.js', 'module.exports = (', false, true).length)
  assert.deepEqual(fileIssues('esm.js', 'export default 1', false), [])
})

test('detect a cycle across alternating outputs, ignore changes to worker notes', () => {
  const history = []
  for (let i = 0; i < 5; i++) {
    const { entry, stalled } = rejection(
      history,
      ['a'],
      'issue ' + i,
      { a: [String(i % 2)] },
      { a: 'note' + i },
    )
    assert.equal(stalled, i === 4)
    history.push(entry)
  }
})
