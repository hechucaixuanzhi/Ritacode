export const commands = [
  ['app', '切换应用', '在当前对话选择 App 或 CLI', 'single'],
  ['model', '切换模型', '查看当前应用提供的模型', 'single'],
  ['prefer', '优先使用', '为本次派单选择执行者，可自动替补', 'room'],
  ['only', '限定执行者', '仅限制本次执行，保留 SOTA 总控', 'room'],
  ['progress', '查看进度', '查看工具记录和执行情况'],
  ['quota', '额度', '查看余额、来源和到期时间'],
  ['review', '独立复审', '生成检查改动与风险的草稿'],
  ['verify', '运行验收', '生成实测、返工与复测要求'],
  ['handoff', '交接', '整理已完成步骤、文件和待办'],
  ['group', '新建群聊', '在当前目录创建自动协作群', 'single'],
  ['tiers', '模型分档', '查看总控、模块与快速执行模型'],
  ['cli', 'Agent CLI', '管理命令行助手与连接'],
  ['memory', '记忆', '查看当前项目与全局记忆'],
  ['remember', '记住', '写入项目记忆，编辑后提交'],
  ['files', '项目文件', '浏览当前工作目录'],
] as const
export type Key = (typeof commands)[number][0]
export const prompts: Partial<Record<Key, string>> = {
  review:
    '请独立复审当前成果，对照原始要求检查遗漏、缺陷和回归风险。列出证据、影响和修复建议，先不要修改文件。',
  verify:
    '请实际运行并验收交付物，逐项核对关键功能。未通过就修复后重新验收，给出运行证据；无法实测的项目明确标为未验证。',
  handoff:
    '请整理一份给下一位 Agent 的交接记录，包含目标、已做决定、产物路径、验证结果、失败原因和下一步。不要修改文件。',
  remember: '项目记住：',
}
export function querySlash(text: string) {
  const match = /(^|\n)\/([a-zA-Z0-9\u3400-\u9fff_-]*)(?:[ \t]+([^\n]*))?$/u.exec(text)
  if (!match || match[0].endsWith('\n')) return
  const key = match[2].toLowerCase()
  if (match[3] !== undefined && key !== 'prefer' && key !== 'only') return
  const before = text.slice(0, match.index)
  if (before.split('\x60\x60\x60').length % 2 === 0) return
  return { before, key, filter: match[3]?.trim().toLowerCase() }
}
export function matchCommands(key: string, room: boolean) {
  return commands
    .filter(
      ([id, label, desc, scope]) =>
        (!scope || scope === (room ? 'room' : 'single')) &&
        (id.startsWith(key) || label.includes(key) || desc.toLowerCase().includes(key)),
    )
    .sort(
      ([a], [b]) =>
        Number(b === key) - Number(a === key) || Number(b.startsWith(key)) - Number(a.startsWith(key)),
    )
}
export function composeCommand(key: Key, before: string, name?: string) {
  if (name) return '本次' + (key === 'prefer' ? '优先用' : '只用') + name + '执行。\n' + before
  if (key === 'remember') return prompts.remember + before
  return [before, prompts[key]].filter(Boolean).join('\n')
}
