import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, linkSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs'
import { resolve, join } from 'node:path'
import {
  beginAcceptance,
  reportedFailure,
  beginModuleAcceptance,
  prohibitsCommands,
} from '../src/acceptance.ts'

test('禁命令约束覆盖常见中英文写法，正常命令需求不触发', () => {
  for (const phrase of [
    '禁止执行任何 Shell 命令。',
    '不要使用命令行',
    'Do not run commands.',
    'never execute shell commands',
    '请不要运行任何终端命令',
    '仅使用文件读写工具，不执行命令。',
  ])
    assert.equal(prohibitsCommands(phrase), true, phrase)
  for (const phrase of [
    '请运行命令',
    '不限制命令行',
    '不要执行额外测试',
    'do not run the site',
    'run commands',
  ])
    assert.equal(prohibitsCommands(phrase), false, phrase)
})

function fixture() {
  mkdirSync('.local', { recursive: true })
  return mkdtempSync(resolve('.local/acceptance-'))
}
test('返工只允许保留本轮已验收且仍未变化的交付，不接受旧项目文件或外部修改', () => {
  const dir = fixture()
  const file = join(dir, 'plan.json')
  const files = ['plan.json']
  writeFileSync(file, '[1]')
  const round = beginAcceptance(dir, '', files)
  assert.equal(beginModuleAcceptance(dir, '', files, round, round.baseline).check('核对合格').ok, false)
  writeFileSync(file, '[2]')
  const accepted = beginAcceptance(dir, '', files).baseline
  assert.equal(beginModuleAcceptance(dir, '', files, round, accepted).check('核对合格').ok, true)
  assert.equal(beginModuleAcceptance(dir, '', files, round, undefined).check('核对合格').ok, false)
  writeFileSync(file, '[3]')
  assert.equal(beginModuleAcceptance(dir, '', files, round, accepted).check('核对合格').ok, false)
})
test('禁用命令后能说明未执行穷举脚本，但必须完成要求的静态校验', () => {
  const part = { files: [], task: '静态推导最优解及次优解' }
  const task = '仅在本题目录使用文件读写工具，不执行命令。'
  assert.equal(
    reportedFailure('静态推导完成，未执行任何脚本做穷举校验，未联网、未写文件。', false, task, part),
    false,
  )
  assert.equal(reportedFailure('未执行任何脚本做穷举校验；未完成校验。', false, task, part), true)
  assert.equal(reportedFailure('未执行任何脚本做穷举校验。', false, '运行脚本做穷举校验。', part), true)
})
test('独立推演预期用例时不要求提前读取实现，复审仍必须核对实现', () => {
  const task = '仅在本题目录使用文件读写工具，不执行命令。'
  const part = { files: [], task: '依据题意整理用例表，只交文字，不读取或评审实现，不使用工具。' }
  const note = '手工推演预期，未读取/评审任何实现，未运行代码。'
  assert.equal(reportedFailure(note, false, task, part), false)
  assert.equal(reportedFailure(note + '未完成预期用例。', false, task, part), true)
  assert.equal(
    reportedFailure(note, false, task, { ...part, task: '只读复核实际实现并与预期用例比较。' }),
    true,
  )
  assert.equal(reportedFailure(note, false, task, { ...part, files: ['worker.js'] }), true)
  assert.equal(reportedFailure(note, true, task), true)
})
test('不可变参数的复核按函数签名识别，不能豁免遗漏的文件或核查', () => {
  const task = '创建 cart.js，导出纯函数 cart(items,ops)，不改输入。'
  assert.equal(reportedFailure('已提交，未修改 items 或 ops。', true, task), false)
  assert.equal(reportedFailure('未修改输入参数。', true, task), false)
  assert.equal(
    reportedFailure(
      '已交付并读回 critical.js。静态复审确认，无依赖，未修改输入；未实际运行。',
      true,
      '创建 critical.js，导出纯函数 critical(tasks)，不改输入。不执行命令。',
    ),
    false,
  )
  assert.equal(reportedFailure('未修改 items 或 ops；未完成核查。', true, task), true)
  assert.equal(reportedFailure('未修改 cart.js。', true, task), true)
  assert.equal(reportedFailure('未修改其他输出。', true, task), true)
  assert.equal(reportedFailure('未修改 plans。', true, task), true)
  assert.equal(reportedFailure('未修改 items 或 ops。', true, '请修改 items 或 ops。'), true)
})

test('复审遵守命令限制与未改动交付物不能误判为执行失败，仍需核对交付文件', () => {
  const cwd = fixture()
  const acceptance = beginAcceptance(cwd, '写入 stock.json。仅使用文件读写工具，不运行命令。')
  const result = '实际内容核对一致，未运行命令、未修改交付物。'
  assert.equal(acceptance.check(result, true, true).ok, false)
  writeFileSync(join(cwd, 'stock.json'), '{"东仓":7,"西仓":5}')
  assert.equal(acceptance.check(result, true, true).ok, true)
  assert.equal(acceptance.check(result, true, false).ok, false)
  assert.equal(acceptance.check(result + '未完成核查。', true, true).ok, false)
  assert.equal(
    acceptance.check('名单（快速档）不在本步范围，未处理。库存，未处理。', true, true).ok,
    false,
  )
})
test('infer only named outputs, not input files, absolute references or how-to questions', () => {
  const cwd = fixture()
  const requests = [
    ['请实际读取当前工作目录中的 orders.csv，在同一目录创建 summary.json。', ['summary.json']],
    ['请创建报告.md 并且复核', ['报告.md']],
    ['读取 input.csv，另存为 《资料/本月 报告.xlsx》。', ['资料/本月 报告.xlsx']],
    ['保存到 \x60docs\\测试.md\x60', ['docs/测试.md']],
    ['Generate report.txt and report.csv.', ['report.txt', 'report.csv']],
    ['Read data.json and write the result to out/summary.json.', ['out/summary.json']],
    ['修改 src/index.ts 和 README.md', ['src/index.ts', 'README.md']],
    ['请输出 orders.csv 的内容，不要修改 orders.csv。', []],
    ['如何创建 test.txt？', []],
    ['Do not edit README.md', []],
    ['创建文件 "C:\\Test\\summary.json"', []],
    ['创建文件 /tmp/summary.json', []],
    ['请总结今天的计划', []],
    ['更新 1.2.3 版的发布说明', []],
  ]
  for (const [task, want] of requests) assert.deepEqual(beginAcceptance(cwd, task).files, want, task)
})

test('a JSON instruction for the last member checks only the final reply', () => {
  const cwd = fixture()
  const a = beginAcceptance(cwd, '全员不用工具，最后一位只输出合法 JSON 对象，含 items 数组。')
  assert.equal(a.check('计算中间过程', false).ok, true)
  assert.equal(a.check('[]').ok, false)
  assert.equal(a.check('答案是 {}').ok, false)
  assert.equal(a.check('{"items":[]}').verified, true)
  assert.equal(beginAcceptance(cwd, '第一位只输出 JSON 数组，最后一位写报告。').check('报告').ok, true)
})

test('stated blockers and refusals fail; examples or plain replies never become proof', () => {
  const a = beginAcceptance(fixture(), '汇总报告')
  for (const text of [
    '失败',
    '核查失败，无法验收',
    '未完成，没有输入文件',
    '没有完成任务。',
    '没做成。',
    '抱歉，我无法完成此任务。',
    '当前状态：未完成。',
    '**任务失败**。',
    '拒绝执行本任务。',
    '无法写入文件',
    '测试未通过',
    '没有生成文件',
    '⚠️ 本次任务执行失败。',
    '抱歉，我无法为你创建文件。',
    "I'm unable to write files.",
    'I could not finish this task.',
    'I cannot complete this request',
    'Verification failed.',
    'Status: blocked',
    '',
    '\n ',
  ])
    assert.equal(a.check(text, false).ok, false, text)
  for (const text of [
    '建议显示“未完成，稍后重试”。',
    '这里是示例\n> 任务失败\n已完成检查',
    '已实现未完成状态过滤',
    '示例\n~~~\n未完成\n~~~',
    '满足规范。',
    '测试全部通过，失败数为 0。',
    '上一轮检查失败，本轮已修复。',
    '以下 3 项已完成。未完成项为 0。',
    '已完成汇总。',
  ]) {
    const result = a.check(text)
    assert.equal(result.ok, true, text)
    assert.equal(result.verified, false)
  }
})

test('intermediate replies cannot verify deliveries; final reports require fresh nonempty valid files', () => {
  const cwd = fixture()
  const file = join(cwd, 'out.json')
  writeFileSync(file, '{"before":true}')
  const a = beginAcceptance(cwd, '测试', ['out.json', 'docs/说明.md'])
  const interim = a.check('已完成分工', false)
  assert.equal(interim.ok, true)
  assert.equal(interim.verified, false)
  utimesSync(file, new Date(), new Date())
  assert.match(a.check('已完成').reason, /未更新/)
  writeFileSync(file, '  \t\n ')
  assert.match(a.check('已完成').reason, /为空/)
  writeFileSync(file, '{test-private-do-not-copy}')
  const invalid = a.check('已完成')
  assert.match(invalid.reason, /JSON/)
  assert.doesNotMatch(invalid.reason, /test-private/)
  writeFileSync(file, '\uFEFF{"after":true}')
  assert.match(a.check('已完成').reason, /说明.md/)
  mkdirSync(join(cwd, 'docs'))
  writeFileSync(join(cwd, 'docs', '说明.md'), '# 说明')
  assert.ok(a.check('已完成').verified)
  assert.equal(a.check('未完成').ok, false)
  assert.doesNotMatch(a.check('已完成').reason, /after|before|# 说明/)
})

test('fail closed on unsafe explicit paths, symlinks, junctions, hard links or oversized JSON', () => {
  const cwd = fixture()
  for (const file of [
    '../escape',
    'x\\..\\a',
    'C:\\Test\\foo.md',
    '/tmp/output',
    'a.txt:more',
    'CON',
    'NUL.txt',
    'a//b.txt',
    '.',
    '.. ',
    '',
    '\\\\server\\share\\file.txt',
  ]) {
    const a = beginAcceptance(cwd, '任务', [file])
    assert.ok(a.problem, file)
    assert.equal(a.check('已完成').ok, false, file)
  }
  const other = fixture()
  const target = join(other, 'sample.json')
  writeFileSync(target, '{"private":1}')
  const check = beginAcceptance(cwd, '任务', ['linkdir/sample.json'])
  symlinkSync(other, join(cwd, 'linkdir'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(check.check('已完成').ok, false)
  assert.ok(beginAcceptance(cwd, '任务', ['linkdir/sample.json']).problem)
  const hard = beginAcceptance(cwd, '任务', ['hard.json'])
  linkSync(target, join(cwd, 'hard.json'))
  assert.equal(hard.check('已完成').ok, false)
  const big = beginAcceptance(cwd, '任务', ['large.json'])
  writeFileSync(join(cwd, 'large.json'), '0'.repeat(2 * 1024 * 1024 + 1))
  assert.match(big.check('已完成').reason, /2 MiB/)
  const bigText = join(cwd, 'large.txt')
  writeFileSync(bigText, 'A'.repeat(2 * 1024 * 1024 + 1))
  const touched = beginAcceptance(cwd, '更新 large.txt')
  utimesSync(bigText, new Date(), new Date(Date.now() + 1000))
  assert.equal(touched.check('已更新').verified, false)
})

test('planning-only member may report abstaining from tools, but still must deliver the plan', () => {
  const a = beginAcceptance(fixture(), '输出架构方案')
  const plan =
    '**实际执行**：本轮仅输出本方案文本；未读取、未修改任何文件（按规则禁止工具）。\n金额按整数分计算。'
  assert.equal(a.check(plan, false, true).ok, true)
  assert.equal(
    a.check('存储设计；`setItem` 失败 → 内存态继续 + toast「保存失败」。', false, true).ok,
    true,
  )
  assert.equal(a.check('任务失败 → 暂停', false, true).ok, false)
  assert.equal(a.check(plan, false, false).ok, false)
  for (const fail of [
    '未完成架构设计',
    '无法读取要求',
    '未修改文件，未完成任务。',
    '未读取文件，验收失败。',
    '未执行评审',
    '未能完成方案',
  ])
    assert.equal(a.check(fail, false, true).ok, false, fail)
})

test('a prohibited shell command is separate from a failed delivery', () => {
  const cwd = fixture()
  const a = beginAcceptance(cwd, '只允许文件读写，不运行命令、不启动服务。', ['summary.md'])
  const summary = '已完成。仅新建 `summary.md`，未改动其他文件。未运行命令、未起服务、未联网。'
  assert.equal(a.check(summary, false).ok, true)
  assert.match(a.check(summary).reason, /未找到交付文件/)
  writeFileSync(join(cwd, 'summary.md'), '验收记录')
  assert.equal(a.check(summary).verified, true)
  for (const failure of [
    '未运行命令，未通过验收',
    '未运行命令、未生成文件',
    '未执行测试',
    '没有运行命令。无法保存文件。',
  ])
    assert.equal(a.check(failure).ok, false, failure)
  const fileTask = '只允许第五步用文件读写工具，不运行命令。'
  const report = '已写入报告。未运行测试、未启动服务、未联网。'
  assert.equal(beginAcceptance(cwd, fileTask).check(report).ok, true)
  assert.equal(beginAcceptance(cwd, fileTask + '第六步执行测试。').check(report).ok, false)
  assert.equal(beginAcceptance(cwd, fileTask).check(report + ' 测试未通过。').ok, false)
  assert.equal(beginAcceptance(cwd, '运行命令，检查结果').check('未运行命令').ok, false)
  const compliant = '未运行命令符合“全员不运行命令”要求，不算问题。'
  assert.equal(a.check(compliant, true, true).ok, true)
  assert.equal(a.check(compliant + ' 验收失败。', true, true).ok, false)
  assert.equal(a.check('未执行评审符合要求。', true, true).ok, false)
  assert.equal(beginAcceptance(cwd, '执行命令').check(compliant).ok, false)
})

test('SQL-only delivery accepts an execution disclaimer but still requires the file and requested checks', () => {
  const cwd = fixture()
  const task = '第一位仅用文件工具，只新建 revenue.sql，写一条只读查询。全员不运行命令。'
  const reply = '已完成，仅新建 `revenue.sql`。\n**交接说明（仅静态核对，未运行 SQL 或命令）**'
  const a = beginAcceptance(cwd, task)
  assert.equal(a.check(reply, false).ok, true)
  assert.match(a.check(reply).reason, /未找到交付文件/)
  writeFileSync(join(cwd, 'revenue.sql'), 'SELECT 1')
  assert.equal(a.check(reply).verified, true)
  assert.equal(a.check(reply + '，未通过验收。').ok, false)
  const alternative =
    '仅在当前目录新建了 revenue.sql，未运行查询或任何命令。整份文件是一条只读 SELECT 查询，没有写入或临时表操作。'
  assert.equal(a.check(alternative).verified, true)
  assert.equal(a.check('未运行查询或任何命令，没有写入 revenue.sql').ok, false)
  assert.equal(a.check('未运行查询或任何命令，没有写入文件。').ok, false)
  assert.equal(a.check('仅静态核对，没有写入。').ok, false)
  assert.equal(a.check('已完成。未执行 SQL 校验。').ok, false)
  assert.equal(beginAcceptance(cwd, task + '请实际运行 SQL。').check(reply, false).ok, false)
  assert.equal(beginAcceptance(cwd, task + '请执行该 SQL。').check(reply, false).ok, false)
  assert.equal(beginAcceptance(cwd, task + '禁止运行 SQL。').check(reply, false).ok, true)
  assert.equal(beginAcceptance(cwd, '执行查询并报告结果。').check(reply).ok, false)
})

test('a final reviewer returning a file for correction blocks completion, not a past or quoted review', () => {
  const cwd = fixture()
  const a = beginAcceptance(cwd, '新建 revenue.sql，第二位仅按交接文字复核。')
  writeFileSync(join(cwd, 'revenue.sql'), 'SELECT 1')
  const rejected = '复核结论：发现 **1 处影响结论的错误**，需退回修正。队友的其余边界核对无误。'
  assert.equal(a.check(rejected, true, true).ok, false)
  assert.equal(a.check('复核不通过，漏掉并列名次。', true, true).ok, false)
  for (const ok of [
    '复核结论：无需退回修正。',
    '上轮需退回修正。这次复核通过。',
    '> ' + rejected + '\n复核通过。',
    '复核通过，建议补充注释。',
  ])
    assert.equal(a.check(ok, true, true).ok, true, ok)
})

test('validate a requested JSON final response but not peer prose, examples or file requests', () => {
  const a = beginAcceptance(fixture(), '第二位复核后只输出合法 JSON 数组。')
  assert.equal(a.check('交给下一位核对', false).ok, true)
  assert.equal(a.check('[{"name":"x"}]').verified, true)
  assert.equal(a.check('{"name":"x"}').ok, false)
  assert.equal(a.check('不是 JSON').ok, false)
  assert.equal(beginAcceptance(fixture(), '不要只输出 JSON 数组。').check('说明').ok, true)
  assert.equal(beginAcceptance(fixture(), '只返回有效的 JSON 对象').check('null').ok, false)
})

test('do not mistake parenthesised command abstention or a scoped visual limitation for failed delivery', () => {
  const cwd = fixture()
  const a = beginAcceptance(cwd, '只新建 expenses.csv，不运行命令。')
  assert.equal(a.check('已完成制表并新建 `expenses.csv`（UTF-8，未运行命令）。', false).ok, true)
  assert.equal(a.check('已新建表格（UTF-8，未运行命令）。未完成导出。', false).ok, false)
  const task = '只新建 aa.html，只用文件工具，不运行命令。列出未实测项。'
  const answer =
    '已写入 `aa.html`\n**未实测（如实标注，未声称通过）**\n1. 浏览器渲染与手机真机布局：本轮只用文件工具，未打开页面，无法验证视觉与触控；'
  const a2 = beginAcceptance(cwd, task)
  assert.equal(a2.check(answer, false).ok, true)
  assert.match(a2.check(answer).reason, /未找到交付文件/)
  for (const x of ['无法写入文件', '未通过验收', '无法验证金额', '未完成任务'])
    assert.equal(a2.check(answer + x, false).ok, false)
  assert.equal(beginAcceptance(cwd, task + '需要浏览器测试').check(answer, false).ok, false)
})

test('a static delivery check never claims a working app when commands are disallowed', () => {
  const dir = fixture()
  const check = beginAcceptance(dir, '只新建 lru.js，只用文件工具，不运行命令。')
  writeFileSync(join(dir, 'lru.js'), 'throw Error("DO NOT RUN")')
  const result = check.check('已交付，逻辑已核对')
  assert.equal(result.ok, true)
  assert.match(result.reason, /仅检查文件，运行效果待验证/)
})

test('preserving unrelated files cannot reject an otherwise complete bounded delivery', () => {
  const cwd = fixture()
  const a = beginAcceptance(
    cwd,
    '只新建 ledger.js 和 totals.json，保留原始流水 sales.json。全员只用文件工具或文字，不运行命令。',
  )
  assert.deepEqual(a.files, ['ledger.js', 'totals.json'])
  const answer = '已完成。两个交付文件均已写入当前工作目录。未改动 `sales.json`，未创建其他文件。'
  assert.equal(a.check(answer, false).ok, true)
  assert.equal(a.check(answer + '本轮**未运行任何命令或脚本**，仅静态核对。', false).ok, true)
  assert.equal(a.check(answer + '未执行命令或验收。', false).ok, false)
  assert.equal(a.check(answer + '未运行任何命令或脚本，未通过验收。', false).ok, false)
  assert.match(a.check(answer).reason, /未找到交付文件/)
  for (const failure of [
    '未创建文件',
    '未创建第二个文件',
    '未创建其他文件，未写入结果',
    '未修改原文件',
    '未通过验收',
  ])
    assert.equal(a.check(answer + failure, false).ok, false, failure)
})

test('read-only role disclosures keep parenthetical failures visible', () => {
  const a = beginAcceptance(fixture(), '只新建 ledger.js 和 totals.json。全员不运行命令。')
  const text = '本轮仅文字定规则，未读取文件、未运行命令'
  assert.equal(a.check(text + '（仅静态推演，不代表测试通过）。', false, true).ok, true)
  for (const issue of ['未完成任务', '未通过验收', '无法写入文件', '失败'])
    assert.equal(a.check(text + '（' + issue + '，请重试）', false, true).ok, false, issue)
  assert.equal(a.check(text, false, false).ok, false)
  const extra =
    '仅产出文字规则，未运行任何命令、未执行 Node、未新建或修改任何文件（本轮零工具调用，未读取 `sales.json`）。'
  assert.equal(a.check(extra, false, true).ok, true)
  assert.equal(a.check(extra + '未执行评审。', false, true).ok, false)
})

test('algorithm invariants and explicit no-command runtime disclosures are separate from refusal', () => {
  const a = beginAcceptance(fixture(), '只新建 ledger.js，不运行命令。')
  const answer = '未运行 Node、未运行脚本。去重标记放在独立 Set，未写入记录对象。'
  assert.equal(a.check(answer, false).ok, true)
  assert.equal(a.check(answer + '未写入文件。', false).ok, false)
  assert.match(a.check(answer).reason, /未找到交付文件/)
})

test('no-shell policy permits descriptive runtime lists but not missed reviews or tasks', () => {
  const a = beginAcceptance(fixture(), '只新建 ledger.js，不运行命令。')
  assert.equal(a.check('静态核算，未执行）。未运行任何命令、解释器或脚本。', false).ok, true)
  for (const issue of [
    '未执行复核',
    '未执行任务',
    '未运行验收测试',
    '未执行命令或检查',
    '未执行任何命令、未写入文件',
    '未执行命令、未完成复核',
  ])
    assert.equal(a.check(issue, false).ok, false, issue)
})

test('a split delivery accepts a deferred peer file, not an omitted personal output or review', () => {
  const cwd = fixture()
  const task = '只新建ledger.js、index.html。开发只用文件工具，不运行命令，交接注明仅静态核对。'
  const a = beginAcceptance(cwd, task)
  const first = '**④ 已交付：`ledger.js`（结算核心）。`index.html` 属 ⑤ OpenCode 分工，我未创建。**'
  const last = '以上为**仅静态核对**，**未执行脚本、未在浏览器跑过**。'
  assert.equal(a.check(first, false).ok, true)
  writeFileSync(join(cwd, 'ledger.js'), 'window.calc = () => 0')
  assert.equal(a.check(first + '\n' + last, false).ok, true)
  const transfer =
    '仅静态核对，未运行任何脚本、未在浏览器验证（本轮按要求未调用终端/Shell）。\x60index.html\x60 尚未创建。'
  assert.equal(a.check(first + '\n' + transfer, false).ok, true)
  const resumed =
    first.replace('属', '按分工属') +
    '\n仅静态核对。未运行任何脚本、未打开浏览器验证（本轮按要求未调用终端/Shell/命令执行工具）。'
  assert.equal(a.check(resumed, false).ok, true)
  assert.equal(a.check(resumed + ' 未完成任务。', false).ok, false)
  assert.equal(a.check('实际改动见上。未运行任何脚本、未开浏览器。', false).ok, true)
  assert.equal(a.check('未运行任何脚本、未开浏览器，无法写入文件。', false).ok, false)
  assert.equal(a.check(first + '\n\x60ledger.js\x60 尚未创建。', false).ok, false)
  assert.match(a.check(first + '\n' + last).reason, /未找到交付文件/)
  assert.equal(a.check('已交付 ledger.js，我未创建。', false).ok, false)
  assert.equal(a.check(first + '未创建第二个文件。', false).ok, false)
  assert.equal(a.check(first + '未执行脚本、未执行验收。', false).ok, false)
  assert.equal(beginAcceptance(cwd, task + '还要用浏览器实测。').check(first + last, false).ok, false)
})

test('untested rendering under a file-only contract cannot hide a missing page or a failed check', () => {
  const dir = fixture()
  const task = '只新建 trip-aa.html，只用文件工具，不运行命令。交接文件名、示例结果和未实测项。'
  const a = beginAcceptance(dir, task)
  const text =
    '已新建 `trip-aa.html`，并读回全文静态核对。\n未实测：浏览器渲染、手机布局和复制。以上仅静态核对，未运行页面。'
  assert.equal(a.check(text, false).ok, true)
  assert.match(a.check(text).reason, /未找到交付文件/)
  for (const extra of ['未生成页面。', '测试失败。', '无法写入页面。', '未完成验证。'])
    assert.equal(a.check(text + extra, false).ok, false)
  assert.equal(beginAcceptance(dir, task + '要求浏览器实测。').check(text, false).ok, false)
})

const scopedTask =
  '创建 ledger.js 和 audit.json。仅在本题目录使用文件读写工具，不执行命令、不联网，不写额外文件。写完读回核对，区分静态检查与实际运行。'
const spec = { files: [], task: '纯文字完成语义与接口设计，整理静态验收清单，不访问文件、不执行命令。' }
const audit = {
  files: [],
  task: '只读核对实际交付的 ledger.js，不修改文件。返回 STATIC_PASS 或 STATIC_FAIL。',
}
const writer = { files: ['ledger.js'], task: '写完后读回核对并交接静态自检结果。' }

test('managed members can disclose omitted work outside their assignment at both acceptance gates', () => {
  const dir = fixture()
  const whole = beginAcceptance(dir, scopedTask)
  const module = beginAcceptance(dir, scopedTask, writer.files)
  writeFileSync(join(dir, 'ledger.js'), 'exports.run = () => []')
  const examples = [
    [spec, '本步仅提交文字结果，**未写入任何文件**；下一步由成员落盘。'],
    [writer, '`audit.json` 不在本次允许修改范围，未创建。未执行任何命令、未联网、未写额外文件。'],
    [writer, '本步骤仅产出 `ledger.js`，未创建数据或任何其他文件，符合本目录写入限制。'],
    [spec, '以上为静态验收清单，未执行任何测试。'],
    [
      audit,
      '静态复核（仅读取，未修改文件、未执行命令、未联网）。未写入任何文件（目录内仍只有一个文件）。',
    ],
    [spec, '本清单未运行任何 SQL，未读取 `ledger.js` 当前内容，未验证实现是否满足上述任一条目。'],
    [
      writer,
      '未创建/修改其他文件。静态阅读，未执行运行）。未执行任何命令、未实际运行该文件（受本步权限与指令约束）。',
    ],
    [spec, '本步仅产出文字设计，未读取任何文件、未执行命令、未写入文件。'],
    [spec, '纯文字交付，未访问文件、未执行命令、未写文件。'],
    [spec, '手工推演，未写文件、未执行命令、未运行验证（按本步指令）。'],
    [audit, '**STATIC_PASS**。\n- 未完成/仍属缺口：**运行时验证未进行**——实际运行需由总控复审。'],
    [
      writer,
      '**未能验证**：按本步约束未执行任何命令，因此未做实际运行验证，以上仅为静态检查。`audit.json` 尚未创建。\n1. `audit.json` 未生成（受"本步仅交付 ledger.js"约束）。',
    ],
  ]
  for (const [part, reply] of examples) {
    assert.equal(reportedFailure(reply, false, scopedTask, part), false, reply)
    const result = part.files.length
      ? module.check(reply, true, false, part)
      : whole.check(reply, false, false, part)
    assert.equal(result.ok, true, reply)
    assert.equal(result.verified, part === writer)
    assert.equal(reportedFailure(reply + ' 未完成本步骤。', false, scopedTask, part), true, reply)
  }
  assert.match(whole.check('总控复审通过', true, true).reason, /audit\.json/)
})

test('a scoped disclaimer never waives required reads, reviews, tests, or owned outputs', () => {
  for (const [part, reply] of [
    [writer, '未写入任何文件'],
    [writer, '未写文件。'],
    [writer, '未读取文件、未执行命令'],
    [writer, '`ledger.js` 尚未创建。'],
    [writer, '`ledger.js` 不在本次允许修改范围，未创建。'],
    [writer, '`audit.json` 尚未创建。`ledger.js` 未生成。'],
    [writer, '未运行该文件（未完成读回核对）。'],
    [writer, '未能验证金额，未执行任何命令。'],
    [writer, '未执行命令、未写入文件。'],
    [spec, '未读取文件、未通过验收。'],
    [spec, '未读取文件，未验证接口设计。'],
    [audit, '未读取 `ledger.js` 当前内容。'],
    [audit, '未修改文件，未执行复核。'],
    [audit, '未完成/仍属缺口：静态复核未进行。'],
    [audit, '未完成/仍属缺口：运行时验证未进行——未完成静态检查。'],
    [audit, '未读取文件，未修改文件。'],
    [audit, '已审查。\n**STATIC_FAIL**（金额不符）'],
    [audit, '复核不通过，边界处理不正确。'],
    [{ ...audit, task: '读取文件并执行测试' }, '静态核对，未执行任何测试。'],
    [{ ...audit, task: '读取文件并运行该文件' }, '静态核对，未运行该文件。'],
    [{ ...audit, task: '运行验证' }, '静态核对，未运行验证。'],
    [{ ...audit, task: '读取文件并执行 SQL 查询' }, '静态核对，未执行 SQL。'],
  ])
    assert.equal(reportedFailure(reply, false, scopedTask, part), true, reply)
  for (const task of ['执行命令并测试。', scopedTask + '还需执行测试。']) {
    assert.equal(reportedFailure('已完成。未执行任何测试。', false, task, writer), true, task)
  }
  const dir = fixture()
  const gate = beginAcceptance(dir, scopedTask, writer.files)
  const own = { files: ['ledger.js', 'audit.json'], task: '交付两个文件。' }
  assert.equal(
    reportedFailure('已交付。' + '\x60audit.json\x60 尚未创建。', false, scopedTask, own),
    true,
  )
  const disclosure = '已交付，未运行该文件。'
  assert.match(gate.check(disclosure, true, false, writer).reason, /未找到/)
  writeFileSync(join(dir, 'ledger.js'), '')
  assert.match(gate.check(disclosure, true, false, writer).reason, /为空/)
})
