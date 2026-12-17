import assert from 'node:assert/strict'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WorkspaceScope } from '../src/workspaceScope.ts'

const live = () => true
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rita-assign-'))
  const src = join(dir, 'project')
  mkdirSync(src)
  const start = async (project = src) => {
    const s = new WorkspaceScope(dir, project)
    t.after(() => s.close())
    await s.prepare()
    return s
  }
  return { start, dir, src }
}

test('failed mixed output transfers only valid assigned files to another private copy', async (t) => {
  const { dir, src, start } = fixture(t)
  const s = await start()
  const files = ['a/dispatch.js', 'x.json']
  mkdirSync(join(s.cwd, 'a'))
  writeFileSync(join(s.cwd, files[0]), 'module.exports.solve = () => 42')
  writeFileSync(join(s.cwd, 'dispatch.json'), '42')
  writeFileSync(join(s.cwd, 'x.json'), '{')
  await assert.rejects(s.publish(false, live, files, true), /超出本模块分工/)
  assert.deepEqual(readdirSync(src), [])
  assert.equal(await s.retainDraft(files, () => false), undefined)
  const draft = await s.retainDraft(files, live)
  assert.deepEqual(
    draft.files.map((x) => x.path),
    [files[0]],
  )
  assert.deepEqual(readdirSync(join(dir, 'recovery', draft.dir)), ['a'])
  s.close()
  const replacement = await start()
  await assert.rejects(replacement.resumeDraft(draft), /项目不符/)
  await assert.rejects(replacement.resumeDraft(draft, ['x.json']), /超出本模块分工/)
  await replacement.resumeDraft(draft, files)
  assert.deepEqual(await replacement.readAssigned(files), [
    { path: files[0], content: 'module.exports.solve = () => 42' },
  ])
  assert.deepEqual(readdirSync(src), [])
  await replacement.writeAssigned(files, [{ path: 'x.json', content: '42' }])
  await assert.rejects(
    replacement.publish(false, () => false, files, true),
    /取消/,
  )
  assert.deepEqual(readdirSync(src), [])
  const outputs = []
  assert.equal(await replacement.publish(false, live, files, true, outputs), 2)
  assert.deepEqual(outputs.sort(), files)
  assert.deepEqual(readdirSync(src).sort(), ['a', 'x.json'])
  assert.equal(readFileSync(join(src, files[0]), 'utf8'), 'module.exports.solve = () => 42')
})

test('assigned handoff rejects changed source, substituted draft and different project', async (t) => {
  const { dir, src, start } = fixture(t)
  const original = join(src, 'report.md')
  writeFileSync(original, 'baseline')
  const s = await start()
  const files = ['report.md']
  assert.equal(await s.retainDraft(files, live), undefined)
  await s.writeAssigned(files, [{ path: files[0], content: 'candidate' }])
  const draft = await s.retainDraft(files, live)
  const other = join(dir, 'other')
  mkdirSync(other)
  writeFileSync(join(other, files[0]), 'baseline')
  const otherScope = await start(other)
  await assert.rejects(otherScope.resumeDraft(draft, files), /项目不符/)
  const stale = await start()
  writeFileSync(original, 'user edit')
  await assert.rejects(stale.resumeDraft(draft, files), /原文件已更改/)
  const changed = await start()
  await assert.rejects(changed.resumeDraft(draft, files), /原文件已更改/)
  assert.equal(readFileSync(original, 'utf8'), 'user edit')
  writeFileSync(original, 'baseline')
  writeFileSync(join(dir, 'recovery', draft.dir, files[0]), 'tampered')
  const clean = await start()
  await assert.rejects(clean.resumeDraft(draft, files), /已变化/)
  assert.equal(readFileSync(join(clean.cwd, files[0]), 'utf8'), 'baseline')
})

test('assignment reads only allowlisted regular UTF-8 text, skips missing artifacts, validates entire response before writing', async (t) => {
  const { src, start } = fixture(t)
  writeFileSync(join(src, 'keep.md'), '原件')
  writeFileSync(join(src, 'other.txt'), 'unrelated')
  const s = await start()
  const files = ['keep.md', 'docs/sample.json']
  assert.deepEqual(await s.readAssigned(files), [{ path: 'keep.md', content: '原件' }])
  const update = { path: 'keep.md', content: '修改' }
  for (const [path, content] of [
    ['../keep.md', 'new'],
    ['other.txt', 'new'],
    ['docs/sample.json', '{'],
    ['keep.md', 'duplicate'],
    ['docs/sample.json', '\u0000'],
    ['docs/sample.json', '\ud800'],
  ]) {
    await assert.rejects(s.writeAssigned(files, [update, { path, content }]), /分工|重复|JSON|UTF-8/)
    assert.equal(readFileSync(join(s.cwd, 'keep.md'), 'utf8'), '原件')
  }
  assert.deepEqual(readdirSync(s.cwd).sort(), ['keep.md', 'other.txt'])
  await assert.rejects(
    s.writeAssigned(
      ['a', 'a/b'],
      [
        { path: 'a', content: 'no' },
        { path: 'a/b', content: 'no' },
      ],
    ),
    /冲突/,
  )
  await s.writeAssigned(files, [{ path: 'docs\\sample.json', content: '{"内容":12}' }])
  assert.equal(readFileSync(join(s.cwd, files[1]), 'utf8'), '{"内容":12}')
  assert.deepEqual(readdirSync(src).sort(), ['keep.md', 'other.txt'])
  for (const path of [
    '../escape',
    'a/../escape',
    '/path',
    'c:\\escape',
    'a.txt:alt',
    'notes/.env',
    'aux.txt',
    'credentials.json',
    'node_modules/index.js',
  ]) {
    await assert.rejects(s.readAssigned([path]), /路径/)
    await assert.rejects(s.writeAssigned([path], [{ path, content: 'no' }]), /路径/)
  }
  writeFileSync(join(s.cwd, 'binary.txt'), Buffer.from([0xfc, 0]))
  await assert.rejects(s.readAssigned(['binary.txt']), /UTF-8/)
  const value = 'a'.repeat(150000)
  writeFileSync(join(s.cwd, 'one.txt'), value)
  writeFileSync(join(s.cwd, 'two.txt'), value)
  const names = ['one.txt', 'two.txt']
  await assert.rejects(s.readAssigned(names), /256 KiB/)
  await assert.rejects(
    s.writeAssigned(
      names,
      names.map((path) => ({ path, content: value })),
    ),
    /256 KiB/,
  )
  await assert.rejects(s.readAssigned(Array(9).fill('one.txt')), /清单/)
})

test('assigned reads, writes and handoff do not follow private links or overwrite an unmirrored project link', async (t) => {
  const { dir, src, start } = fixture(t)
  const folder = join(dir, 'outside')
  mkdirSync(folder)
  const file = join(folder, 'report.md')
  writeFileSync(file, 'hidden')
  symlinkSync(folder, join(src, 'alias'), 'junction')
  const s = await start()
  symlinkSync(folder, join(s.cwd, 'private'), 'junction')
  linkSync(file, join(s.cwd, 'linked.md'))
  for (const name of ['alias/report.md', 'private/report.md', 'linked.md']) {
    await assert.rejects(s.readAssigned([name]), /重定向|链接/)
    await assert.rejects(s.writeAssigned([name], [{ path: name, content: 'bad' }]), /重定向|链接/)
    await assert.rejects(s.retainDraft([name], live), /重定向|链接/)
  }
  assert.equal(readFileSync(file, 'utf8'), 'hidden')
})
