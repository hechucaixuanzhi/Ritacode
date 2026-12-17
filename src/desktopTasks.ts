import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { verifiedPaths } from './visibleQuotaReader.ts'
import type { Adapter } from './adapters.ts'
import type { Service } from './service.ts'
import type { DesktopQuotaMonitor } from './desktopQuota.ts'
import type { DesktopItem } from './types.ts'
import { dispatchAgeMs, type CallRecord, type DesktopName } from './budget.ts'
import { desktopRoutes } from './desktopRouting.ts'
import { clean } from './clean.ts'

const channels: DesktopName[] = ['ZCode', '豆包工作']
export function taskPrompt(marker: string, text: string) {
  return (
    marker +
    ' 仅处理以下文字题，不要使用工具、联网或读写文件。回复必须以 ' +
    marker +
    ' 开头，空格后直接给答案。题目：' +
    text
  )
}
export function extractAnswer(raw: string, marker: string, prompt: string) {
  const value = raw.trim()
  const rest = value
    .slice(marker.length)
    .trim()
    .replace(/^[：:]\s*/, '')
  if (
    !value.startsWith(marker) ||
    !/^[\s:：]/.test(value.slice(marker.length)) ||
    !rest ||
    value.length > 16000 ||
    /RITA-[a-f0-9]{16}/i.test(rest) ||
    value === prompt ||
    rest.includes('不要使用工具、联网或读写文件')
  )
    throw Error('未核对到本轮完整回复')
  return clean(rest)
}
type Run = (
  root: string,
  a: Adapter,
  prompt: string,
  signal: AbortSignal,
  progress: (event: string) => void,
  collect?: boolean,
) => Promise<string>
const runWindow: Run = (root, a, prompt, signal, progress, collect = false) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const env = verifiedPaths(a)
    const child = spawn(join(root, 'dist', 'desktopTask.exe'), collect ? ['--collect'] : [], {
      env,
      cwd: env.SystemRoot,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 100000,
      signal,
    })
    let result = '',
      err = '',
      done = false
    const input = createInterface({ input: child.stdout, crlfDelay: Infinity })
    input.on('line', (line) => {
      if (line.length > 90000 || done) {
        err = 'protocol'
        child.kill()
        return
      }
      if (/^model [\w. +\-\u4e00-\u9fff]{1,50}$/.test(line) || line === 'sent') progress(line)
      else if (/^done [A-Za-z0-9+/=]+$/.test(line)) {
        result = Buffer.from(line.slice(5), 'base64').toString('utf8')
        done = true
      } else if (/^fail [\w-]{1,50}$/.test(line)) err = line.slice(5)
      else err = 'protocol'
    })
    child.stdin.on('error', () => {})
    child.on('error', () => reject(Error('桌面执行器无法启动或已停止')))
    child.once('close', (code) => {
      if (code === 0 && result && !err) resolve(result)
      else
        reject(Error('请检查原应用是否已打开并登录、无草稿或待审批内容（' + (err || 'timeout') + '）'))
    })
    child.stdin.end(prompt + '\n', 'utf8')
  })
type Active = {
  id: string
  controller: AbortController
  item?: DesktopItem
  call?: CallRecord
  release?: () => void
}
export class DesktopTasks {
  private service: Service
  private monitor: DesktopQuotaMonitor
  private items: DesktopItem[]
  private run: Run
  private active?: Active
  private closed = false
  constructor(s: Service, m: DesktopQuotaMonitor, run: Run = runWindow) {
    this.service = s
    this.monitor = m
    this.run = run
    this.items = s.db.get<DesktopItem[]>('desktopTasks', []).slice(0, 50)
    for (const item of this.items)
      if (!item.end) {
        item.end = Date.now()
        item.state = '已中断'
        item.error = '上次跟踪中断，请在原应用确认。未自动重发。'
      }
    if (this.items.length) s.db.set('desktopTasks', this.items)
  }
  view() {
    return {
      supported: channels.filter((name) => {
        const a = this.service.adapter(name)
        return a.installed && a.launcherOnly && !a.custom && !a.cmd && !a.entry && a.version !== 'Demo'
      }),
      active: this.active?.id,
      items: this.items,
    }
  }
  private save() {
    this.service.db.set('desktopTasks', this.items)
    this.service.changed()
  }
  async dispatch(input: string, names: DesktopName[]) {
    if (this.closed || this.service.demo) throw Error('当前不能发起桌面任务')
    if (this.active) throw Error('上一条桌面任务还在处理')
    const allowed = this.view().supported
    if (
      !Array.isArray(names) ||
      !names.length ||
      names.length > allowed.length ||
      new Set(names).size !== names.length ||
      names.some((n) => !allowed.includes(n))
    )
      throw Error('请选择支持桌面派单的应用')
    if (
      typeof input !== 'string' ||
      !input.trim() ||
      input.length > 1100 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]|^\s*\/|RITA-[a-f0-9]{16}/im.test(input)
    )
      throw Error('仅支持 1 到 1100 字普通文本题')
    const text = input.trim().replace(/[\r\n\t\u2028\u2029]+/g, ' ')
    if (clean(text) !== text) throw Error('文字中可能含有密钥或授权信息，已停止派单')
    const s = this.service
    const active: Active = { id: randomUUID(), controller: new AbortController() }
    this.active = active
    s.changed()
    try {
      const rows = () =>
        s.book.balances(s.history).filter((b) => names.includes(b.name as DesktopName) && b.desktopPage)
      const before = desktopRoutes(rows())
      await Promise.all(
        names.map(async (name) => {
          if (
            before.some((r) => r.name === name) &&
            rows()
              .filter((b) => b.name === name)
              .every((b) => Date.now() - b.at < dispatchAgeMs) &&
            !s.book.snapshot(s.history).desktop?.[name]?.checking
          )
            return
          await this.monitor.check(s.adapter(name), 'refresh')
        }),
      )
      if (this.active !== active || this.closed) return
      const route = desktopRoutes(rows().filter((b) => Date.now() - b.at < dispatchAgeMs))[0]
      if (!route) throw Error('没有读到一分钟内可用的桌面额度。请保持原应用运行、窗口空闲，再试一次。')
      active.release = this.monitor.reserve(route.name)
      const marker = 'RITA-' + randomBytes(8).toString('hex')
      const item: DesktopItem = {
        marker,
        id: active.id,
        at: Date.now(),
        name: route.name,
        text,
        state: '准备发送',
        quota: route.label,
      }
      active.item = item
      this.items = [item, ...this.items.slice(0, 49)]
      this.save()
      const at = rows().find(
        (b) =>
          b.name === route.name &&
          (route.name === 'ZCode'
            ? b.plan.endsWith(' · 5 小时')
            : ['获赠套餐', '赠送'].includes(b.plan)),
      )?.at
      const prompt = taskPrompt(marker, text)
      const progress = (event: string) => {
        if (this.active !== active) return
        if (event.startsWith('model ') && !active.call) item.model = event.slice(6)
        if (event === 'sent' && !active.call) {
          item.state = '等待回复'
          active.call = {
            id: active.id,
            at: Date.now(),
            name: route.name,
            source: route.source,
            model: item.model || '原生默认',
            left: route.left,
            unit: route.unit,
            expires: route.expires,
            plan: route.label,
            balanceAt: at,
            state: '进行中',
          }
          s.book.desktopCall(active.call)
        }
        this.save()
      }
      void Promise.resolve()
        .then(() => this.run(s.root, s.adapter(route.name), prompt, active.controller.signal, progress))
        .then((answer) => {
          if (this.active !== active) return
          if (!active.call) throw Error('未确认发送')
          item.answer = extractAnswer(answer, marker, prompt)
          this.finish(active, '已完成')
        })
        .catch((e) =>
          this.finish(
            active,
            active.call ? '待核实' : '未发送',
            String(e.message).slice(0, 170) + (active.call ? '。请在原应用核实，未重发。' : ''),
          ),
        )
      return item.id
    } catch (e) {
      this.finish(active, '未发送')
      throw e
    }
  }
  async collect(id: string, previous?: string) {
    if (this.closed || this.service.demo || this.active) throw Error('当前不能核对原回复')
    const s = this.service
    const item = this.items.find((i) => i.id === id)
    const call = s.book.snapshot(s.history).calls.find((c) => c.id === id)
    if (
      !item ||
      item.answer ||
      !call?.end ||
      call.name !== item.name ||
      !this.view().supported.includes(item.name)
    )
      throw Error('没有可核对的已发送任务')
    const marker = item.marker || previous
    if (typeof marker !== 'string' || !/^RITA-[a-f0-9]{16}$/.test(marker))
      throw Error('请填写原任务的完整验收码')
    const active: Active = {
      id,
      controller: new AbortController(),
      release: this.monitor.reserve(item.name),
    }
    this.active = active
    s.changed()
    try {
      const prompt = taskPrompt(marker, item.text)
      const value = await this.run(
        s.root,
        s.adapter(item.name),
        prompt,
        active.controller.signal,
        () => {},
        true,
      )
      if (this.active !== active) return
      const answer = extractAnswer(value, marker, prompt)
      Object.assign(item, { answer, marker, state: '已完成', error: undefined, end: Date.now() })
      s.book.desktopCall({ ...call, state: '成功' })
      this.save()
    } catch {
      if (this.active === active)
        throw Error('未匹配原题和验收码。请打开原应用的对应会话再核对，不会重发。')
    } finally {
      this.finish(active, '已停止跟踪')
    }
  }
  private finish(active: Active, state: string, error?: string) {
    if (this.active !== active) return
    this.active = undefined
    active.release?.()
    if (active.item) {
      Object.assign(active.item, { state, error, end: Date.now() })
      if (active.call) {
        const s = this.service
        s.book.desktopCall({
          ...active.call,
          state: state === '已完成' ? '成功' : state,
          end: Date.now(),
        })
        // Invalidate before releasing the next request. Never spend twice from one cached reading.
        s.book.recordDesktop(active.item.name, { at: Date.now(), status: '调用后等待更新' }, [])
      }
      this.save()
    } else this.service.changed()
  }
  stop(id?: string) {
    const active = this.active
    if (!active || (id != null && active.id !== id)) return
    active.controller.abort()
    this.finish(active, '已停止跟踪', '原应用可能仍在运行，请在原应用核实。不会自动重发。')
  }
  close() {
    this.closed = true
    this.stop()
  }
}
