import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

type Verdict = { ok: boolean; verified: boolean; reason: string }
// Use the assignment supplied by the scheduler, never a role claimed in the reply.
type Assignment = { task: string; files: string[] }
export type Acceptance = {
  files: string[]
  baseline: (string | null)[]
  problem?: string
  check: (reply: string, final?: boolean, planOnly?: boolean, part?: Assignment) => Verdict
}

const limit = 2 * 1024 * 1024
const maxFiles = 8

// Inference only handles a direct instruction followed by a named output. Never
// treat every filename in the task (inputs, examples, etc.) as a deliverable.
function infer(task: string) {
  const paths: string[] = []
  const verbs =
    /(?:生成|创建|新建|写入|保存|另存|输出|导出|更新|修改|编辑|修复|交付|产出)(?:为|到|至|成)?(?:一(?:个|份))?(?:名为|文件名为|(?:文件|报告|结果)(?![.\w/\\]))?|\b(?:create|generate|modify|edit|update|write|save|export|output)\b(?:\s+(?:the|a|an|to|as|file|result|report)){0,3}\s+/gi
  for (const verb of task.matchAll(verbs)) {
    const before = task.slice(Math.max(0, verb.index - 30), verb.index)
    if (
      /(?:不要|禁止|无需|不必|不得|不允许|不能|无法|未|如何|怎么|比如|例如|不|doesn't|not|never|don't|avoid|how to)\s*$/i.test(
        before,
      )
    )
      continue
    let rest = task.slice(verb.index + verb[0].length)
    while (paths.length <= maxFiles) {
      const match =
        /^[\s:：]*(?:[\x60"'“「《]([^"\x60'”」》\r\n]{1,512})[\x60"'”」》]|((?:\.[\\/])?[\p{L}\p{N}_.-][\p{L}\p{N}_.\\/-]{0,500}\.(?:[a-z][a-z0-9]{0,15}|7z))(?![\w/\\-]|\.[a-z0-9]))/iu.exec(
          rest,
        )
      if (!match) break
      const path = match[1] || match[2]
      if (!/\.(?:[a-z][a-z0-9]{0,15}|7z)$/i.test(path) || /^(?:[\\/]|[a-z]:|~)/i.test(path)) break
      if (
        /^(?:输出|output)/i.test(verb[0]) &&
        /^\s*(?:中的?|的|内容|contents?\b)/i.test(rest.slice(match[0].length))
      )
        break
      paths.push(path)
      const separator = /^\s*(?:、|以及|和|及|与|and\s+)/i.exec(rest.slice(match[0].length))
      if (!separator) break
      rest = rest.slice(match[0].length + separator[0].length)
    }
    if (paths.length > maxFiles) break
  }
  return paths
}

// Negative evidence only. A confident answer by itself never verifies a file.
// Ignore quoted examples and code rather than matching arbitrary substrings.
export function prohibitsCommands(task: string) {
  return (
    /(?:禁止|严禁|不要|不得|不允许|无需|不)(?:执行|运行|使用|调用)(?:任何)?(?:终端|Shell|系统)?命令|(?:禁止|严禁|禁用)(?:任何)?(?:终端|Shell|系统)?命令(?:行)?(?=[\s，。；、！,.!;]|$)/i.test(
      task.replace(/[ \t\u3000]+/g, ''),
    ) ||
    /\b(?:(?:do\s+not|don['’]t|never)\s+(?:run|execute|use)|no)\s+(?:any\s+)?(?:(?:shell|terminal|system)\s+)?commands?\b/i.test(
      task,
    )
  )
}

function positiveInstructions(instructions: string) {
  return instructions.replace(
    /(?:禁止|严禁|不要|不得|不允许|无需|不必|不|未)\s*(?:声称|宣称)?(?:已|完成)?(?:实际)?(?:执行|运行|通过|验证|测试)/g,
    '',
  )
}

function memberScope(part: Assignment, task: string, staticOnly: boolean) {
  const readOnly = !part.files.length
  const textOnly =
    readOnly &&
    /(?:不|禁止|不得)(?:(?:读取|访问)(?:任何)?文件|调用工具)/.test(part.task) &&
    !/(?:实际|必须|需要|请)(?:读取|访问)|读回|只读核对/.test(part.task)
  const key = (file: string) =>
    file.replaceAll('\\', '/').replace(/^\.\//, '').normalize('NFC').toLowerCase()
  const owned = new Set(part.files.map(key))
  const peers = new Set(
    owned.size
      ? infer(task)
          .map(key)
          .filter((path) => !owned.has(path))
      : [],
  )
  return {
    // Retain the name until we know that an omitted file belongs to another member.
    // Remove only that clause, so a separate omission on the same line still fails.
    namedOmissions(line: string) {
      return line.replace(
        /\x60([^\x60\n]+)\x60\s*(?:不在本(?:次|步|模块)(?:允许)?(?:修改|写入)?范围[，,]\s*)?(?:我)?(?:尚未|未|没有)(?:创建|新建|生成|写入)(?=[。！？!；;，,（(]|$)/g,
        (match, file: string) => (peers.has(key(file)) ? '其他成员负责的文件' : match),
      )
    },
    disclosure(sentence: string) {
      const clause = sentence
        .replace(/[）)】]+$/, '')
        .replace(/^(?:本步(?:骤)?|本次|本轮|我)/, '')
        .trim()
      if (
        readOnly &&
        /^(?:未|没有)(?:写|写入|修改|改动|创建|新建|编辑)(?:(?:或|和|及|\/)修改)?(?:任何|本地)?文件$/.test(
          clause,
        )
      )
        return true
      if (
        textOnly &&
        /^(?:未|没有)(?:读取|访问)(?:(?:或|和|及)写入)?(?:任何)?(?:文件|\s*当前内容)$/.test(clause)
      )
        return true
      // Generating a checklist without access to the implementation is distinct
      // from applying that checklist to an existing implementation.
      if (
        readOnly &&
        staticOnly &&
        /预期|用例|手工推演/.test(part.task) &&
        /(?:不|禁止|不得)读取(?:或|和|及|\/)评审(?:任何)?实现/.test(part.task) &&
        !/读回|只读复核|(?:需要|必须|请)(?:读取|评审)/.test(part.task) &&
        /^未读取(?:或|和|及|\/)评审(?:任何)?实现$/.test(clause)
      )
        return true
      if (
        textOnly &&
        /验收清单|检查清单|测试用例/.test(part.task) &&
        /^未验证(?:代码|实现)是否(?:满足|符合)(?:上述|以上)(?:任一)?(?:条目|要求|用例)$/.test(clause)
      )
        return true
      if (
        /^(?:未|没有)(?:创建|新建|写入|写|修改)(?:(?:\/|或)修改)?(?:数据或)?(?:任何)?(?:其他|其它|额外)文件$/.test(
          clause,
        )
      )
        return true
      if (!staticOnly) return false
      return (
        /^(?:未|没有)(?:实际)?(?:执行|运行)(?:任何)?(?:脚本|程序|命令)(?:做|进行|用于)(?:穷举|枚举|交叉|自动化)(?:校验|验证|核对)$/.test(
          clause,
        ) ||
        (/^(?:未|没有)(?:实际)?运行验证(?:[（(]按本(?:步|次|题)(?:指令|要求))?$/.test(clause) &&
          !/运行验证/.test(positiveInstructions(task + '\n' + part.task))) ||
        /^(?:未|没有)(?:实际)?(?:执行|运行)(?:任何)?(?:测试|运行|该文件|该程序|本文件|示例|用例)$/.test(
          clause,
        ) ||
        /^未能验证[：:]\s*(?:按本(?:步|次)约束)?未(?:执行|运行)(?:任何)?命令$/.test(clause) ||
        /^未完成(?:\/仍属缺口)?[：:]\s*运行时验证未进行$/.test(clause)
      )
    },
  }
}

export function reportedFailure(reply: string, planOnly: boolean, task: string, part?: Assignment) {
  // Only names explicitly declared by the requester as function arguments
  // can be preserved inputs. A file, an unknown name or a longer clause
  // must still go through the normal negative-evidence checks below.
  const immutable = new Set<string>()
  if (/纯函数|(?:不|禁止|不得)(?:修改|改动|改变|改)(?:输入|入参|参数)/.test(task)) {
    for (const signature of task.matchAll(
      /\b[a-zA-Z_$][\w$]*\s*\(\s*([a-zA-Z_$][\w$]*(?:\s*,\s*[a-zA-Z_$][\w$]*)*)\s*\)/g,
    ))
      for (const arg of signature[1].split(',')) immutable.add(arg.trim())
  }
  const noCommands = prohibitsCommands(task)
  const requested = noCommands ? positiveInstructions(task + '\n' + (part?.task ?? '')) : ''
  // Files still need to pass the normal write and freshness checks below.
  const staticSql =
    noCommands &&
    /\.sql\b/i.test(task) &&
    !/(?:执行|运行|验证|测试)\s*(?:(?:该|这条|这份)\s*)?(?:SQL|查询)/i.test(requested)
  const fileScope =
    noCommands &&
    /(?:仅|只)(?:允许|能|可)?[^。\n，,]{0,20}文件(?:读写(?:工具)?|工具)/.test(task) &&
    !/(?:运行|执行|通过)\s*(?:全部|所有|相关|自动化|单元|回归)?(?:测试|程序|脚本|代码|该文件|示例|用例)/.test(
      requested,
    )
  const scope = part && memberScope(part, task, fileScope)
  // A checklist author proposes cases. Only the reviewer verifies the product.
  const checklist =
    part?.files.length === 0 &&
    /验收清单|验收场景|测试清单|测试用例/.test(part.task) &&
    /不(?:执行|运行)测试/.test(part.task) &&
    /不(?:读取或修改|读写)文件/.test(part.task) &&
    /初始条件/.test(reply) &&
    /操作/.test(reply) &&
    /预期/.test(reply)
  const filesOnly = fileScope && /已(?:完成|交付|创建|新建|写入|生成)|仅新建/.test(reply)
  const optionalVisual =
    fileScope &&
    !planOnly &&
    /未实测|待测|未验证项|仅静态核对/.test(task) &&
    !/浏览器|真机|触控|打开页面|playwright|puppeteer|webdriver|selenium|chrome|browser/i.test(task)
  const deferredFiles = new Set<string>()
  const targets = !scope && filesOnly && reply.includes('我未创建') ? infer(task) : []
  if (targets.length > 1) {
    for (const m of reply.matchAll(
      /\x60([^\x60\n]+)\x60\s*(?:按分工)?属(?:于)?\s*[^，。；,\n]{1,40}[，,]\s*我未创建/g,
    ))
      if (targets.includes(m[1])) deferredFiles.add(m[1])
  }
  let untested = false
  let fence = ''
  for (const raw of reply.split('\n')) {
    const line = raw.trim()
    if (fence) {
      if (line.startsWith(fence)) fence = ''
      continue
    }
    if (/^(\x60{3}|~{3})/.test(line)) {
      fence = line.slice(0, 3)
      continue
    }
    if (!line || line.startsWith('>')) continue
    const text = (scope ? scope.namedOmissions(line) : line)
      .replace(/\x60[^\x60]*\x60|“[^”]*”|「[^」]*」|"[^"]*"/g, ' ')
      .replace(/[*#]/g, '')
      // A worker can explicitly leave the other tier's assignment to its
      // owner. Keep checking any other clause and all expected files.
      .replace(
        /((?:[（(](?:模块档|快速档|另一成员)[)）]|由(?:模块档|快速档|其他成员)负责)不在本(?:步|次|人|模块)(?:职责)?范围)[，,]\s*(?:未处理|未执行|未代做)(?=[。！；;]|$)/g,
        '$1',
      )
    if (optionalVisual && /^(?:未实测|待测|未验证项)(?:[（(].*?[)）])?(?:[:：]|$)/.test(text.trim()))
      untested = true
    else if (/^#{1,6}\s|^\*\*[^*]+\*\*$/.test(line)) untested = false
    // Parenthetical qualifications are clauses of their own. In particular,
    // a valid abstention can precede a comma inside the parentheses. Keep
    // checking the qualification itself for a genuine delivery failure.
    let clauses =
      planOnly || noCommands
        ? text.replace(
            /(文件|命令|工具|脚本|程序|代码|测试)[（(](?=(?:只|仅|未|不|无法|失败|没有|静态|按|依|遵守|严格))/g,
            '$1，',
          )
        : text
    if (scope) {
      // Separate a list of scoped disclosures without masking an adjacent failure.
      clauses = clauses
        .replace(/、(?=(?:未|没有|无法|不能))/g, '，')
        .replace(/文件[（(](?=目录内|受本)/g, '文件，')
        .replace(/运行时验证未进行——/g, '运行时验证未进行，')
    }
    for (const sentence of clauses.split(/[。！？!；;\n]|[.]\s+|[，,]\s*/)) {
      const s = sentence.replace(/^(?:[-•]|\d+[.)]|❌|⚠️?)\s*/, '').trim()
      if (!s) continue
      if (
        checklist &&
        s
          .replace(/[）)]?[:：]?$/, '')
          .split('、')
          .every((x) =>
            /^(?:未(?:写|读写|读取或修改)文件|未执行测试|不判定通过|未判定任何场景通过)$/.test(x.trim()),
          )
      )
        continue
      if (scope?.disclosure(s)) continue
      if (
        scope &&
        /^(?:STATIC_FAIL\b|未写(?:任何)?文件|(?:复审|复核|审核|验收)(?:结论)?[：: ]*(?:不通过|未通过|退回修[正改]))/.test(
          s,
        )
      )
        return true
      // Writers can defer a different file explicitly assigned to a peer.
      // The final pass still checks every expected file independently.
      if (
        /^(?:我未|尚未)创建$/.test(s) &&
        [...deferredFiles].some((f) => line.includes('\x60' + f + '\x60'))
      )
        continue
      if (
        untested &&
        /浏览器|真机|页面/.test(line) &&
        /^(?:无法|未能|未)(?:实际)?验证(?:视觉|触控|渲染|布局)(?:与|和|及)?(?:触控|渲染|布局)?[）)]?$/.test(
          s,
        )
      )
        continue
      if (
        optionalVisual &&
        (untested || /仅静态核对/.test(line)) &&
        /^(?:本次|本轮|我)?(?:未|没有)(?:实际)?(?:运行|打开|启动)(?:网页|页面|浏览器|本地预览|预览服务|网页预览)(?:进行(?:实测|测试))?$/.test(
          s,
        )
      )
        continue
      // Algorithm invariants are not statements about the file delivery.
      const preserved = /^(?:未|没有)(?:修改|改变|改动|覆盖)\s*(.+)$/.exec(s)?.[1]
      if (
        preserved &&
        immutable.size &&
        (/^(?:输入|入参|输入参数|输入数据|输入数组)$/.test(preserved) ||
          preserved.split(/\s*(?:、|或|和|与|及|\/)\s*/).every((x) => immutable.has(x)))
      )
        continue
      if (
        /^(?:未|没有)(?:写入|修改|改变|覆盖)(?:任何)?(?:原始?|输入|记录|原始输入|原始记录|输入记录)(?:对象|数组|元素|参数|字段|数据)(?:本身)?$/.test(
          s,
        )
      )
        continue
      // Respect a bounded edit without excusing a missing deliverable.
      if (
        /^(?:本轮|本次|我)?(?:未|没有)(?:创建|新建|生成|修改|写入|删除)(?:任何)?(?:其他|其它|额外)(?:的)?文件[)）]?$/.test(
          s,
        ) &&
        /(?:只|仅)(?:允许)?(?:新建|创建|修改|更新|编辑|修复)/.test(task) &&
        /已(?:完成|交付|创建|新建|写入|生成|修改|修复)/.test(reply)
      )
        continue
      // A command ban changes the meaning of "not executed". Treat this
      // as a tool disclosure, including lists of runtimes, but never suppress
      // a missed review, requested test or another failed action.
      if (noCommands || planOnly) {
        const disclosure = s.replace(/[）)】]+$/, '').trim()
        // A read-only reviewer must leave the delivery unchanged. This is
        // never an excuse for its author, or for omitting a required check.
        if (
          planOnly &&
          noCommands &&
          /^(?:(?:未|没有)(?:执行|运行)(?:任何)?命令、)?(?:未|没有)(?:修改|改动)(?:任何)?(?:交付物|交付文件|产物)$/.test(
            disclosure,
          )
        )
          continue
        if (
          staticSql &&
          /只读|SELECT/i.test(line) &&
          /^(?:未|没有)写入(?:或临时表)?操作$/.test(disclosure)
        )
          continue
        const omitted = /^(?:本轮|本次|我)?(?:未|没有)(?:实际)?(?:执行|运行)\s*(.*)$/.exec(
          disclosure,
        )?.[1]
        if (omitted !== undefined) {
          const actions = noCommands
            ? omitted.replace(/\s*符合\s*(?:本轮|用户|任务|题目|题面)?(?:的)?(?:要求|限制|约定)$/, '')
            : omitted
          const remainder = actions
            .replace(
              /[（(](?:本轮)?按要求未调用(?:终端|Shell|命令执行工具)(?:\/(?:终端|Shell|命令执行工具))*[）)]?$/i,
              '',
            )
            .replace(
              /(?:本次|本轮|我)?(?:未|没有)?(?:执行|运行)?(?:任何|终端|系统|本地|任何本地)?(?:命令|脚本|程序|代码|解释器|编译器|shell|node(?:\.js)?|python|npm|bash|powershell|cmd|联网|启动服务|起服务|操作桌面)/gi,
              '',
            )
            .replace(/[、及或和与\/\s]/g, '')
          if (!remainder || (filesOnly && /^(?:任何)?测试$/.test(remainder))) continue
          // A file-only SQL handoff may explicitly disclose that the query was not run.
          if (staticSql && /^(?:sql(?:查询|语句)?|查询)$/i.test(remainder)) continue
          if (
            optionalVisual &&
            /仅静态核对/.test(task + line) &&
            /^未(?:在|打开|开|启动)浏览器(?:跑过|验证|实测)?$/.test(remainder)
          )
            continue
        }
        if (
          noCommands &&
          /^(?:本轮|本次|我)?(?:未|没有)(?:联网|启动服务|起服务|操作桌面)(?:、(?:未|没有)(?:联网|启动服务|起服务|操作桌面))*$/.test(
            disclosure,
          )
        )
          continue
      }
      // Planning members are explicitly asked to abstain from tools. Only
      // ignore a standalone statement of that fact, never a failed review.
      if (
        planOnly &&
        /^失败\s*(?:→|->|=>)\s*\S+/.test(s) &&
        /\x60[^\x60]+\x60\s*失败\s*(?:→|->|=>)/.test(line)
      )
        continue
      if (
        planOnly &&
        /文件|代码|工具|命令|脚本|程序|\bNode\b|\bPython\b/i.test(line) &&
        s
          .replace(/[）)】]+$/, '')
          .trim()
          .split('、')
          .every((part) =>
            /^(?:本轮|本次|我)?(?:未|没有)(?:读取|修改|写入|创建|新建|编辑|操作|访问|调用|使用|执行|运行)(?:(?:或|和|及)(?:写入|修改|创建|运行|执行))?(?:任何|本地|项目|实际)?\s*(?:文件|代码|工具|命令|脚本|程序|Node(?:\.js)?|Python)?(?:[（(](?:本轮零工具调用|按|依|遵守|严格)[^()（）]{0,30}[）)]?)?$/i.test(
              part.trim(),
            ),
          )
      )
        continue
      if (
        /^(?:状态|结论|结果|当前状态|最终状态|执行结果|status|result)?(?:\s*[:：])?\s*(?:失败|未完成|未通过|不通过|被阻塞|failed|failure|blocked|incomplete)(?:$|[\s:：.!])/i.test(
          s,
        )
      )
        return true
      if (
        /^(?:抱歉|对不起|很遗憾)?(?:我|我们|该|本次|当前|此次|此)?(?:任务|工作|操作|请求|交付|本轮)?(?:仍然|仍|尚|暂|还|并)?(?:无法|未能|没能|没有|没|未|不能|未成功|拒绝|不允许)(?:直接|为你|为您)?(?:做成|完成(?!项|数|的|率|列表)|执行|处理|创建|生成|提交|交付|验证|验收|通过|写入|保存|读取|访问|运行|找到|继续|修改|提供帮助|满足请求)/.test(
          s,
        )
      )
        return true
      if (
        /^(?:本次|当前|最终|本轮)?(?:任务(?:执行)?|执行|操作|请求|核查|复核|验收|检查|测试|构建|编译|交付|验证|写入|保存|读取|生成)(?:结果)?(?:\s*[:：])?\s*(?:失败|未通过|不通过|未完成|被拒绝)(?:$|[\s:：.!（(])/.test(
          s,
        )
      )
        return true
      if (
        /^(?:(?:(?:i|we)\s+(?:am\s+|was\s+|were\s+)?|i['’]m\s+)(?:cannot|can't|couldn't|could not|unable to|failed to|did not|won't)\s+(?:complete|finish|perform|create|write|generate|save|run|open|access|read|verify|find|deliver|comply|proceed|execute)|(?:task|verification|validation|tests?|build|execution|review|operation|delivery)\s+(?:has\s+|is\s+)?(?:failed|incomplete|blocked|not completed)|failed to (?:complete|write|create|generate|save|verify|run|read))\b/i.test(
          s,
        )
      )
        return true
    }
  }
  return false
}

// Apply the same checks to the exact bytes being published and the final
// deliverable. Never run the content or include its text in errors.
export class DeliveryError extends Error {}
export function checkDeliveryData(file: string, data: Buffer) {
  const json = /\.json$/i.test(file)
  if (data.length > limit) {
    if (json) throw new DeliveryError('JSON 文件超过 2 MiB，请人工核对')
    return
  }
  const text = data
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trim()
  if (!text) throw new DeliveryError('文件为空')
  if (
    /\.(?:sql|c?js|mjs|py|html?)$/i.test(file) &&
    /^(?:\x60{3}|~{3})[^\n]*\n[\s\S]*\n(?:\x60{3}|~{3})$/.test(text)
  )
    throw new DeliveryError('代码文件仍包在 Markdown 代码块中')
  if (json) {
    try {
      JSON.parse(text)
    } catch {
      throw new DeliveryError('JSON 格式无效')
    }
  }
}

function normalize(path: string) {
  if (typeof path !== 'string' || !path.trim() || path.length > 512)
    throw Error('请指定有效的交付文件名')
  const parts = path.replaceAll('\\', '/').replace(/^\.\//, '').split('/')
  if (
    parts.some(
      (part) => !part || /[. ]$|[\x00-\x1f<>:"|?*]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part),
    )
  )
    throw Error('交付文件必须使用工作目录内的安全相对路径')
  return parts.join('/')
}

// Store a digest for small files and metadata for large ones. Contents, parser errors, absolute paths
// and native I/O errors never enter chat, the next prompt or the verification log.
function fingerprint(root: string, file: string, final: boolean): string | undefined {
  let path = root
  if (relative(root, realpathSync.native(root))) throw Error('工作目录已变更')
  for (const part of file.split('/')) {
    path = join(path, part)
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (!entry) return
    if (entry.isSymbolicLink()) throw Error('不能验收链接文件或链接目录')
  }
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || relative(path, realpathSync.native(path)))
    throw Error('仅支持普通文件，不支持目录或链接')
  if (final && stat.size === 0) throw Error('文件为空')
  const json = /\.json$/i.test(path)
  if (stat.size > limit) {
    if (final && json) throw Error('JSON 文件超过 2 MiB，请人工核对')
    return 'large:' + stat.size + ':' + stat.mtimeMs
  }
  const fd = openSync(path, 'r')
  try {
    const opened = fstatSync(fd)
    if (
      opened.ino !== stat.ino ||
      opened.dev !== stat.dev ||
      opened.nlink !== 1 ||
      opened.size !== stat.size ||
      !opened.isFile()
    )
      throw Error('检查期间文件发生变化')
    const data = Buffer.alloc(stat.size)
    if (readSync(fd, data, 0, data.length, 0) !== data.length) throw Error('无法完整读取文件')
    const after = fstatSync(fd)
    if (after.mtimeMs !== opened.mtimeMs || after.size !== opened.size || after.nlink !== 1)
      throw Error('检查期间文件发生变化')
    if (final) checkDeliveryData(file, data)
    return createHash('sha256').update(data).digest('hex')
  } finally {
    closeSync(fd)
  }
}

function message(e: unknown) {
  return e instanceof Error && !('code' in e) ? e.message : '无法安全核对交付文件，请检查路径与读取权限'
}

// Revalidating a dependent module can legitimately produce the same bytes.
// Only reuse the round baseline when the previous accepted bytes are intact.
export function beginModuleAcceptance(
  cwd: string,
  task: string,
  files: string[],
  round: Acceptance,
  stamps?: (string | null)[],
) {
  const current = beginAcceptance(cwd, task, files)
  if (current.problem || round.problem || !stamps || stamps.length !== current.files.length)
    return current
  const saved = current.baseline.map((digest, i) => {
    if (!digest || !/^[a-f0-9]{64}$/.test(digest) || digest !== stamps[i]) return digest
    const index = round.files.indexOf(current.files[i])
    return index < 0 ? null : round.baseline[index] === undefined ? digest : round.baseline[index]
  })
  return beginAcceptance(cwd, task, files, saved)
}

// undefined starts a new check. A persisted digest list resumes the original check;
// null indicates an older interrupted round which never recorded its baseline.
export function beginAcceptance(
  cwd: string,
  task: string,
  files?: string[],
  saved?: (string | null)[] | null,
): Acceptance {
  const before = new Map<string, string | undefined>()
  let root = '',
    problem: string | undefined
  try {
    if (files !== undefined && !Array.isArray(files)) throw Error('请核对交付文件列表')
    const targets = files?.length ? files : infer(task)
    if (targets.length > maxFiles) throw Error('一次最多核对 ' + maxFiles + ' 个交付文件')
    if (targets.length) {
      if (!isAbsolute(cwd)) throw Error('请使用有效的工作目录')
      root = realpathSync.native(cwd)
      const names = new Set(targets.map(normalize))
      if (saved && (!Array.isArray(saved) || saved.length !== names.size))
        throw Error('交付文件记录不完整，请重新核对')
      for (const name of names) {
        // Even on continuation, revalidate the current path before dispatch.
        const current = fingerprint(root, name, false)
        before.set(name, saved ? (saved[before.size] ?? undefined) : current)
      }
    }
  } catch (e) {
    problem = message(e)
  }
  const fail = (reason: string) => ({ ok: false, verified: false, reason })
  return {
    files: [...before.keys()],
    baseline: [...before.values()].map((digest) => digest ?? null),
    problem,
    check(reply, final = true, planOnly = false, part) {
      if (problem) return fail(problem)
      if (!reply.trim()) return fail('没有可核对的回复')
      // An explicit final rejection is a verdict about the submitted files.
      // Do not ask a substitute reviewer to turn the same work into a pass.
      if (final && before.size) {
        const headline = reply.trim().split('\n', 1)[0].replace(/[*#]/g, '').trim()
        if (
          /^(?:复核|审核|验收)(?:结论)?[：: ]*(?:不通过|未通过|退回修[正改])/.test(headline) ||
          /^(?:复核|审核|验收)结论[：:][^。！？]{0,100}[，,：: ](?:需|需要|必须|请)退回修[正改]/.test(
            headline,
          )
        )
          return fail('交付物未通过复核，请按复核意见修正后再提交')
      }
      if (reportedFailure(reply, planOnly, task, part)) return fail('成员报告执行或验收未成功')
      // Validate only an explicitly requested final JSON reply, never an
      // intermediate handoff, an example fence, or a JSON file deliverable.
      const shape =
        final &&
        !before.size &&
        /(?:^|[，。；：\n\s]|复核后|最后(?:一位)?)(?:只|仅)(?:输出|返回)(?:合法的?|有效的?)?\s*JSON\s*(数组|对象)(?=[，。；！\s]|$)/i.exec(
          task,
        )?.[1]
      if (shape) {
        try {
          const data = JSON.parse(reply.trim())
          if (
            shape === '数组'
              ? !Array.isArray(data)
              : !data || typeof data !== 'object' || Array.isArray(data)
          )
            return fail('回复需要是 JSON ' + shape)
          return { ok: true, verified: true, reason: '已检查 JSON ' + shape + '格式 · 内容待核对' }
        } catch {
          return fail('回复不是合法 JSON ' + shape)
        }
      }
      if (!final || !before.size) return { ok: true, verified: false, reason: '已收到回复，内容待核对' }
      let unknown = false
      for (const [file, baseline] of before) {
        try {
          const current = fingerprint(root, file, true)
          if (!current) return fail(file + ' · 未找到交付文件')
          if (current === baseline) {
            if (saved !== null) return fail(file + ' · 与任务开始前相比未更新')
            unknown = true
            continue
          }
          if (
            current.startsWith('large:') &&
            baseline?.startsWith('large:') &&
            current.split(':')[1] === baseline.split(':')[1]
          )
            return { ok: false, verified: false, reason: file + ' · 大文件仅检测到时间变化，需人工核对' }
        } catch (e) {
          return fail(file + ' · ' + message(e))
        }
      }
      if (unknown)
        return {
          ok: true,
          verified: false,
          reason: '已找到交付文件，旧记录无法确认中断前的变更，请人工核对',
        }
      return {
        ok: true,
        verified: true,
        reason:
          '已检查文件更新 · ' +
          [...before.keys()].join('、') +
          (prohibitsCommands(task) &&
          [...before.keys()].some((f) => /\.(?:[cm]?js|ts|py|sql|html?|jsx|tsx)$/i.test(f))
            ? ' · 仅检查文件，运行效果待验证'
            : ' · 内容待核对'),
      }
    },
  }
}
