import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  managedPacket,
  managedDraft,
  managedPrompt,
  autoPermission,
  restrictedAdapter,
} from '../src/managedFiles.ts'

const packet = (file, body) => '<<<RITA_FILE ' + file + '>>>\n' + body + '\n<<<RITA_END>>>'
test('完整文件可附静态验收说明，真正的失败和用户明确要求的运行不能忽略', () => {
  const src = packet('a.html', '<div>demo</div>') + '\n已提交。'
  for (const note of [
    '未运行浏览器测试。',
    '仅作静态核对，未运行任何脚本或测试。',
    '未运行任何代码验证。',
    '未运行测试，仅静态核对。',
    '我未运行渲染。',
  ]) {
    assert.equal(managedPacket(src + note, ['a.html']).values.length, 1)
    assert.throws(() => managedPacket(src + note + '测试失败。', ['a.html']))
  }
  assert.throws(() => managedPacket(src + '未运行测试。', ['a.html'], '必须运行测试'))
})
test('成员只能交付精确分工，缺失、重复、额外、无效文件及残缺分隔符不能成为最终交付', () => {
  const a = packet('a.js', 'module.exports = () => 2')
  const b = packet('b.json', '{"ok":1}')
  const result = managedPacket(a + '\n' + b + '\n已检查', ['a.js', 'b.json'])
  assert.equal(result.summary, '已检查')
  assert.deepEqual(
    result.values.map((x) => x.content),
    ['module.exports = () => 2', '{"ok":1}'],
  )
  assert.throws(() => managedPacket(a, ['a.js', 'b.json']))
  for (const other of [a, packet('../x', 'abc'), packet('B.json', '{}'), '<<<RITA_FILE other>>>'])
    assert.throws(() => managedPacket(a + '\n' + other, ['a.js']))
  assert.throws(() => managedPacket(packet('b.json', 'broken'), ['b.json']))
  assert.throws(() => managedPacket('无法完成\n' + a, ['a.js']))
  assert.deepEqual(managedDraft(a + '\n' + b, ['a.js']), [
    { path: 'a.js', content: 'module.exports = () => 2' },
  ])
  assert.deepEqual(managedDraft(a + '\n' + a, ['a.js']), [])
})
test('文件头少一个结束符时只保留分工内的候选副本，不能直接交付', () => {
  const cut = packet('guide.md', '说明正文').replace('md>>>', 'md>>')
  assert.throws(() => managedPacket(cut, ['guide.md']))
  assert.deepEqual(managedDraft(cut.slice(1), ['guide.md']), [{ path: 'guide.md', content: '说明正文' }])
  assert.throws(() => managedPacket(cut.slice(1), ['guide.md']))
  assert.deepEqual(managedDraft(cut, ['guide.md']), [{ path: 'guide.md', content: '说明正文' }])
  assert.deepEqual(managedDraft(cut + '\n' + packet('guide.md', '重复'), ['guide.md']), [])
  assert.deepEqual(managedDraft(cut, ['other.md']), [])
  assert.deepEqual(managedDraft(cut.replace('<<<RITA_END>>>', ''), ['guide.md']), [])
  assert.deepEqual(managedDraft(cut.replace('说明正文', '[已隐藏]'), ['guide.md']), [])
})
test('附上自测允许明确说明只做静态检查，要求执行或实际失败则拦截', () => {
  const text =
    packet('solve.js', 'module.exports=()=>1') +
    '\n已交付 solve.js 完整正文。静态核对了断言，未运行自测。'
  assert.match(
    managedPacket(text, ['solve.js'], '做一个离线求解器，附上能验证最优解和冲突边界的自测。').summary,
    /自测仅作静态检查/,
  )
  assert.throws(() => managedPacket(text, ['solve.js'], '附上自测并运行'))
  assert.throws(() => managedPacket(text + '测试失败。', ['solve.js'], '附上自测'))
})
test('总控收到真实读回内容，禁止命令和工具，不能让依赖材料覆盖输出清单', () => {
  const body = managedPrompt('只做复核', [], [{ path: 'a.js', content: 'hello' }])
  assert.match(body, /hello/)
  assert.match(body, /不.*工具/)
  assert.doesNotMatch(body, /<<<RITA_FILE/)
  assert.throws(() =>
    managedPrompt('test', [], [{ path: 'a.js', content: 'password=not-a-real-secret' }]),
  )
})
test('严格文件任务只选择能限制原生工具的官方接入', () => {
  assert.equal(restrictedAdapter({ name: 'WorkBuddy', cmd: {}, custom: false }), true)
  assert.equal(restrictedAdapter({ name: 'WorkBuddy', cmd: {}, custom: true }), false)
  assert.equal(restrictedAdapter({ name: 'ZCode', cmd: { print: 'zcode' } }), false)
})
test('无人值守的自动审批不批准命令、越界或无单次授权的请求', () => {
  const q = { allow: true, detail: JSON.stringify({ input: { file_path: 'a.js' } }), kind: 'edit' }
  const decide = (req) => autoPermission(req, 'D:/sandbox', ['a.js'])
  assert.equal(decide(q), true)
  for (const kind of ['execute', 'other', 'fetch', 'delete', 'move'])
    assert.equal(decide({ ...q, kind }), false)
  assert.equal(decide({ ...q, allow: false }), false)
  assert.equal(decide({ ...q, detail: '{}' }), false)
  for (const file_path of ['../a.js', 'D:/x/a.js', 'b.js'])
    assert.equal(decide({ ...q, detail: JSON.stringify({ input: { file_path } }) }), false)
})
