import type { BotRoom } from './types.ts'
import { createHash } from 'node:crypto'
import { Script } from 'node:vm'

export function missingPayload(
  items: { kind: string; value: string; at: number }[],
  files: string[],
  now = Date.now(),
) {
  if (!files.length) return false
  const answer = items
    .filter((i) => i.kind === 'answer')
    .map((i) => i.value)
    .join('')
  if (files.some((f) => answer.includes('<<<RITA_FILE ' + f + '>>>'))) return false
  // This protocol requires the file header first. Hidden reasoning and
  // long but correctly framed payloads do not count as a missing header.
  if (answer.length >= 16000) return true
  const calls = items.filter((i) => i.kind === 'tool')
  const last = calls.at(-1)
  if (!last || calls.length < 5 || last.at - calls[0].at < 60000 || now - last.at > 15000) return false
  return answer.length >= 4000
}

export type Revision = { ids: string[]; fingerprint: string; feedback: string }
export function rejection(
  history: Revision[],
  ids: string[],
  feedback: string,
  stamps: Record<string, (string | null)[]> | undefined,
  results: Record<string, string>,
) {
  ids = [...ids].sort()
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(ids.map((id) => [id, stamps?.[id]?.length ? stamps[id] : results[id]])))
    .digest('hex')
  const entry = { ids, fingerprint, feedback: feedback.slice(0, 1800) }
  const recent = history.slice(-10)
  const stalled =
    recent.filter((h) => h.fingerprint === fingerprint).length >= 2 ||
    recent.filter((h) => h.feedback === entry.feedback && h.ids.join() === ids.join()).length >= 4
  return { entry, stalled }
}

export function offlineFormat(text: string) {
  if (
    /已有|现有|修改|项目中|运行命令|安装依赖|实际运行|执行测试|启动服务|编译为/.test(text) ||
    !/做|想要|生成|交付|制作|创建|写一个/.test(text)
  )
    return
  if (/封闭.{0,8}\bOBJ\b/i.test(text)) return /\.obj$/i
  if (!/单文件|离线|独立文件/.test(text)) return
  if (/HTML/i.test(text)) return /\.html?$/i
  if (/CommonJS/i.test(text)) return /\.[c]?js$/i
  if (/SVG/i.test(text)) return /\.svg$/i
}

// Local evidence is data, never executed. OBJ topology only applies to requested closed meshes.
export function fileIssues(path: string, content: string, closed: boolean, commonJS = false): string[] {
  if (closed && /\.obj$/i.test(path)) {
    const vertices: number[][] = []
    const edges = new Map<string, [number, number]>()
    for (const line of content.split('\n')) {
      const [tag, ...args] = line.split('#')[0].trim().split(/\s+/)
      if (tag === 'v') {
        const p = args.slice(0, 3).map(Number)
        if (p.length < 3 || !p.every(Number.isFinite)) return ['顶点坐标无效']
        vertices.push(p)
      }
      if (tag !== 'f') continue
      const face = args
        .map((s) => Number(s.split('/')[0]))
        .map((n) => (n < 0 ? vertices.length + n + 1 : n))
      if (new Set(face).size < 3 || face.some((n) => !Number.isInteger(n) || !vertices[n - 1]))
        return ['面索引无效或顶点不足']
      const normal = [0, 0, 0]
      face.forEach((a, i) => {
        const b = face[(i + 1) % face.length]
        const p = vertices[a - 1],
          q = vertices[b - 1]
        for (let j = 0; j < 3; j++) normal[j] += (p[j] - q[j]) * (p[(j + 1) % 3] + q[(j + 1) % 3])
        const key = Math.min(a, b) + '-' + Math.max(a, b)
        const e = edges.get(key) ?? [0, 0]
        e[0]++
        e[1] += a < b ? 1 : -1
        edges.set(key, e)
      })
      if (normal.every((n) => n === 0)) return ['存在零面积面 ' + face.join(' ')]
    }
    if (!edges.size) return ['没有网格面']
    const bad = [...edges].filter(([, [n, d]]) => n !== 2 || d !== 0)
    return bad.length
      ? [
          '存在 ' +
            bad.length +
            ' 条开口、非流形或方向冲突的边，示例 ' +
            bad
              .slice(0, 8)
              .map(([k]) => k)
              .join(','),
        ]
      : []
  }
  try {
    if (/\.cjs$/i.test(path) || (commonJS && /\.js$/i.test(path)))
      new Script(
        '(function(exports,require,module,__filename,__dirname){\n' +
          content.replace(/^#!.*/, '') +
          '\n})',
      )
    if (/\.html?$/i.test(path))
      for (const [, src] of content.matchAll(/<script\s*>([\s\S]*?)<\/script\s*>/gi)) new Script(src)
  } catch (e) {
    return ['脚本语法错误 ' + (e as Error).message.slice(0, 150)]
  }
  return []
}

export function interruptedReview(room: BotRoom, now = Date.now()) {
  const r = room.rounds.at(-1)
  const sc = r?.schedule
  const step = r?.steps.at(-1)
  return !!(
    room.managed &&
    !room.archived &&
    room.access === 'auto' &&
    room.isolated === true &&
    r?.managed &&
    r.state === '执行中' &&
    offlineFormat(r.task) &&
    step?.node === '$review' &&
    step.planOnly &&
    step.state === '执行中' &&
    step.startedAt &&
    now >= step.startedAt &&
    now - step.startedAt < 30 * 60_000 &&
    r.steps.filter((x) => x.state === '执行中').length === 1 &&
    sc &&
    !sc.recoveredAt &&
    sc.plan?.length &&
    sc.plan.every(
      (p) =>
        Object.hasOwn(sc.results, p.id) &&
        (!p.files.length ||
          (sc.stamps?.[p.id]?.length === p.files.length && sc.stamps[p.id].every(Boolean))),
    ) &&
    sc.plan.some((p) => p.files.length)
  )
}
