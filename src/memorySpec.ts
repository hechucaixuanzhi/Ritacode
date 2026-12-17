export const documents = {
  project: {
    scope: '项目',
    file: 'MEMORY.md',
    label: '项目记忆',
    limit: 4000,
    example: '项目约定、术语、重要决定。也可在输入框中发送「记住：正文使用简体中文」。',
  },
  tasks: {
    scope: '项目',
    file: 'TASKS.md',
    label: '任务进度',
    limit: 2500,
    example: '已完成的任务、待办事项与交接说明。也可发送「记进度：已完成首页」。',
  },
  projectRules: {
    scope: '项目',
    file: 'RITA.md',
    label: '项目规则',
    limit: 2000,
    example: '仅当前工作目录适用的开发规范、验收要求。',
  },
  global: {
    scope: '全局',
    file: 'MEMORY.md',
    label: '全局记忆',
    limit: 3000,
    example: '所有项目需要共享的事实。也可发送「全局记住：…」。',
  },
  user: {
    scope: '全局',
    file: 'USER.md',
    label: '用户偏好',
    limit: 1500,
    example: '回复语言、写作风格和协作偏好。也可发送「记偏好：…」。',
  },
  rules: {
    scope: '全局',
    file: 'RITA.md',
    label: '全局规则',
    limit: 2000,
    example: '所有 Ritacode 任务共同遵循的行为准则。',
  },
} as const
export type DocKey = keyof typeof documents
export type MemoryData = Record<DocKey, string>
export const keys = Object.keys(documents) as DocKey[]
export const noteKeys = ['project', 'tasks', 'user', 'global'] as const
export type NoteKey = (typeof noteKeys)[number]
export function rememberCommand(text: string) {
  const input = text.trim()
  const explicit =
    /^(?:请帮我|请|帮我|麻烦你)?(全局记住|项目记住|记住|记一下|记下来|记下|记偏好|记进度|全局忘记|忘记偏好|忘记进度|忘记)(?:[：:，,\s]+|$)([\s\S]*)$/.exec(
      input,
    )
  const natural =
    !/[？?]$|(?:吗|么|了吗|没有)[。！]?$/.test(input) &&
    /^(?:请帮我|请|帮我|麻烦你)?(全局记住|项目记住|记住|记下来|记一下|记下)((?:这个|这条|这段|以下|我|数字|代号|项目|以后|下次|今天|明天|\d)[\s\S]*)$/.exec(
      input,
    )
  const match = explicit || natural
  if (!match) return
  const op = match[1]
  const key: NoteKey = op.startsWith('全局')
    ? 'global'
    : op.endsWith('进度')
      ? 'tasks'
      : op.endsWith('偏好')
        ? 'user'
        : 'project'
  const remove = op.includes('忘记')
  return { key, value: match[2].trim(), remove, label: remove ? '本地忘记' : '本地记住' }
}
export type MemoryAction =
  | { op: 'memoryAdd'; cwd: string; key: NoteKey; value: string }
  | { op: 'memoryUndo'; token: string }
  | { op: 'memoryScope'; id: string; skip: boolean }
  | { op: 'memoryRead'; cwd: string }
  | { op: 'memorySave'; cwd: string; key: DocKey; value: string; previous: string }
  | { op: 'remember'; cwd: string; text: string }
