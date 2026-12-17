import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { offlineFormat, rejection, missingPayload, type Revision } from './reviewLoop.ts'
import {
  beginAcceptance,
  beginModuleAcceptance,
  prohibitsCommands,
  type Acceptance,
} from './acceptance.ts'
import type { WorkDraft } from './workspaceScope.ts'
import { restrictedAdapter } from './managedFiles.ts'
import { clean } from './clean.ts'
import {
  autoJob,
  type BotRoom,
  type BotRound,
  type BotStep,
  type RoomCommand,
  type Thread,
  type Name,
} from './types.ts'
import type { Service } from './service.ts'
import { tierLabels, type TierChoice, type Tiers } from './tiers.ts'
import {
  groupPreference,
  groupCandidates,
  groupPlanPrompt,
  groupReviewPrompt,
  groupWorkerPrompt,
  parseGroupPlan,
  parseGroupReview,
  readyGroupSteps,
  repeatedReads,
  invalidatedGroupSteps,
  type GroupStep,
  type GroupPreference,
} from './groupPlan.ts'

// Persist only the plan and offsets into normal message ranges. A checkpoint is
// inert on startup. No prompt is reissued until the user explicitly continues.
export type GroupSchedule = {
  recoveredAt?: number
  exactFiles?: boolean
  preference?: GroupPreference
  plan?: GroupStep[]
  lead?: TierChoice
  results: Record<string, number>
  feedback?: string
  revision: number
  history?: Revision[]
  stamps?: Record<string, (string | null)[]>
}
type Round = BotRound & { schedule: GroupSchedule }
// A planner can subdivide a supplied list, but cannot add inputs or outputs.
// Validate before even fingerprinting a proposed path, including on resume.
function validatePlanFiles(round: Round, plan: GroupStep[], required: string[]) {
  const files = plan.flatMap((p) => p.files)
  const key = (f: string) => f.replaceAll('\\', '/').toLowerCase()
  const paths = new Set(files.map(key))
  if (required.length && round.schedule.exactFiles !== false)
    check(
      files.length === required.length &&
        paths.size === files.length &&
        required.every((f) => paths.has(key(f))),
      '分工超出用户指定的文件清单或有遗漏',
    )
  for (const name of required) check(paths.has(key(name)), '分工遗漏了交付文件 ' + name)
  return files
}
type Slot = {
  validation: AbortController
  part?: GroupStep
  draft?: WorkDraft
  filesOnly: boolean
  inputs: string[]
  localRejection?: boolean
  defects?: string[]
  closedMesh?: boolean
  commonJS?: boolean
  runtimeTask?: string
  t: Thread
  step: BotStep
  at: number
  files: string[]
  planOnly: boolean
  blocked?: boolean
  timedOut?: string
}
type Run = {
  room: BotRoom
  round: Round
  accept: Acceptance
  cwd: string
  stopWaiting: AbortController
  slots: Map<string, Slot>
  avoid: Set<string>
  drafts: Map<string, WorkDraft>
  filesOnly: boolean
  timer?: NodeJS.Timeout
}
function check(x: unknown, msg: string): asserts x {
  if (!x) throw Error(msg)
}
function why(e: unknown) {
  return clean(e instanceof Error ? e.message : String(e), 220) || '未收到执行结果'
}
function choiceKey(x: TierChoice) {
  return x.name + '\n' + x.model
}
const forbidden =
  /已取消|拒绝|权限不足|目录隔离|工作目录正在|冲突风险|未获授权|授权被撤销|ZCode (?:已提交|发送状态不明)|permission denied|safety policy|content_filter|refusal/i
const message = (t: Thread, step: BotStep) =>
  t.items
    .slice(step.from, step.end)
    .filter((x) => x.kind === 'answer')
    .map((x) => x.value)
    .join('\n')
    .trim()
export class ManagedGroups {
  private runs = new Map<string, Run>()
  constructor(
    private s: Service,
    private save: () => void,
  ) {}
  slot(t: Thread) {
    return t.roomId ? this.runs.get(t.roomId)?.slots.get(t.id) : undefined
  }
  private live(run: Run) {
    return !this.s.closed && this.runs.get(run.room.id) === run
  }
  create(p: Extract<RoomCommand, { kind: 'create' }>): BotRoom {
    check(p.members?.length === 0 && typeof p.title === 'string', '请核对群名称')
    const id = randomUUID()
    const first =
      this.s.tiers.sota.find((x) => this.s.adapter(x.name).cmd)?.name ??
      this.s.adapters.find((x) => x.cmd)?.name
    check(first, '没有可用的会话入口，请先连接应用')
    const t = this.s.groupThread(
      id,
      first,
      p.cwd,
      p.access ?? (p.isolated === false ? 'ask' : 'auto'),
      p.isolated,
      p.skipMemory,
    )
    return {
      id,
      managed: true,
      members: [{ id: t.id, role: '按任务分配' }],
      title: clean(p.title, 48).trim() || '协作群聊',
      autoTitle: !p.title.trim(),
      rounds: [],
      archived: false,
      autoTakeover: true,
      isolated: t.isolated,
      access: t.access,
    }
  }
  start(room: BotRoom, p: Extract<RoomCommand, { kind: 'task' | 'resume' }>, recovering = false) {
    const last = room.rounds.at(-1)
    check(
      !this.s.closed && !room.archived && last?.state !== '执行中' && !this.runs.has(room.id),
      '当前群暂时不能开始新任务',
    )
    const anchor = this.s.thread(room.members[0].id)
    this.s.checkGroupDirectory(anchor)
    const cwd = anchor.cwd
    let round: Round, accept: Acceptance
    if (p.kind === 'resume') {
      check(last?.managed && last.schedule && last.state !== '完成', '没有可以继续的任务')
      check(
        !p.from && (!p.note || (typeof p.note === 'string' && p.note.length <= 2000)),
        '请从自动保存的位置继续',
      )
      round = last as Round
      accept = beginAcceptance(cwd, round.task, round.files, round.baseline)
      check(!accept.problem, accept.problem || '交付目录不可用')
      if (round.schedule.plan) validatePlanFiles(round, round.schedule.plan, accept.files)
      round.resumedAt = Date.now()
      if (p.note?.trim()) round.note = clean(p.note.trim(), 2000)
      if (round.schedule.plan) {
        const changed = round.schedule.plan
          .filter((x) => {
            if (!x.files.length || !Object.hasOwn(round.schedule.results, x.id)) return false
            const now = beginAcceptance(cwd, '', x.files)
            return (
              !!now.problem ||
              JSON.stringify(now.baseline) !== JSON.stringify(round.schedule.stamps?.[x.id])
            )
          })
          .map((x) => x.id)
        if (recovering) {
          check(!changed.length, '文件已变化，未自动恢复复审')
          round.schedule.recoveredAt = Date.now()
        }
        if (changed.length) {
          for (const id of invalidatedGroupSteps(round.schedule.plan, changed))
            delete round.schedule.results[id]
          round.schedule.feedback = '之前的交付已变化或缺失，请先核实再继续。'
        }
      }
    } else {
      check(
        typeof p.task === 'string' && p.task.trim() && p.task.length <= 60000,
        '请输入不超过 6 万字符的任务',
      )
      const task = clean(p.task.trim(), 60000)
      const pref = groupPreference(task, this.s.snapshot(), room.preference, last?.schedule?.preference)
      // A standalone request to remember/reset the last routing choice is a
      // local setting, not a reason to spend a new round of model calls.
      if (
        /^(?:(?:以后|今后|每次)都(?:按)?(?:这样|这么|照旧|这样做|按这个来)|(?:请)?(?:取消|清空|清除|重置|删除)(?:本群|群聊|这个群|该群)?(?:的)?(?:长期|默认|派单|应用|模型|调度|使用)*偏好)[。！!]*$/.test(
          task,
        )
      ) {
        check(pref.saved || /偏好/.test(task), '本群上一条任务没有指定派单偏好')
        room.preference = pref.saved
        this.save()
        this.s.inform(pref.saved ? '已保存本群的派单偏好' : '已清除本群的派单偏好')
        this.s.outbox.finish(room.id, true)
        return
      }
      accept = beginAcceptance(cwd, task, p.files)
      check(!accept.problem, accept.problem || '交付路径不可用')
      room.preference = pref.saved
      round = {
        managed: true,
        task,
        steps: [],
        state: '执行中',
        at: Date.now(),
        files: accept.files,
        baseline: accept.baseline,
        schedule: {
          preference: pref.current,
          results: {},
          revision: 0,
          exactFiles:
            !!p.files?.length ||
            /不写额外文件|只允许写|只准写|不[得要]?(?:创建|写入|修改)(?:其它|其他|额外)文件/.test(task),
        },
      }
      if (room.autoTitle && !room.rounds.length) room.title = clean(task.split('\n')[0], 30)
      room.rounds.push(round)
    }
    room.managed = true
    round.state = '执行中'
    delete round.reason
    const run: Run = {
      room,
      round,
      accept,
      cwd,
      stopWaiting: new AbortController(),
      slots: new Map(),
      avoid: new Set(),
      drafts: new Map(),
      filesOnly:
        room.isolated !== false &&
        (prohibitsCommands(round.task + '\n' + (round.note || '')) ||
          (room.access === 'auto' && !!offlineFormat(round.task))),
    }
    this.runs.set(room.id, run)
    run.timer = setInterval(() => {
      for (const slot of run.slots.values()) {
        if (slot.t.asks.length) {
          slot.at = Date.now()
          continue
        }
        if (slot.timedOut) continue
        if (Date.now() - slot.at >= 600000) slot.timedOut = '十分钟没有进展'
        else if (
          slot.filesOnly &&
          slot.files.length &&
          Date.now() - (slot.step.startedAt ?? slot.at) >= 60000 &&
          missingPayload(slot.t.items.slice(slot.step.from), slot.files)
        )
          slot.timedOut = '长时间输出仍未按约定开始交付正文'
        else if (
          room.isolated !== false &&
          !slot.blocked &&
          !slot.files.length &&
          repeatedReads(slot.t.items, slot.step.from)
        )
          slot.timedOut = '反复读取同一份内容，未返回结果'
        if (slot.timedOut) this.s.disconnect(slot.t, slot.timedOut)
      }
    }, 5000)
    run.timer.unref()
    this.save()
    void this.execute(run).catch((e) => {
      if (this.live(run)) this.end(run, '已暂停', why(e))
    })
  }
  stop(room: BotRoom, pause: boolean) {
    const run = this.runs.get(room.id)
    if (run)
      this.end(
        run,
        pause ? '已暂停' : '已停止',
        pause ? '已暂停，继续时保留已完成的模块' : '已停止，已完成的模块已保留',
      )
    else if (!pause && room.rounds.at(-1)?.state === '已暂停') {
      const last = room.rounds.at(-1)!
      last.state = '已停止'
      last.reason = '已停止，等待手动继续'
      this.save()
    }
  }
  private end(run: Run, state: '已暂停' | '已停止' | '完成', reason: string) {
    if (!this.live(run)) return
    this.runs.delete(run.room.id)
    run.stopWaiting.abort()
    clearInterval(run.timer)
    run.round.state = state
    if (state === '完成') run.round.verification = reason
    else run.round.reason = reason
    for (const { t, step, validation } of run.slots.values()) {
      validation.abort()
      if (t.busy || t.online) this.s.disconnect(t)
      step.end = t.items.length
      if (step.state === '执行中') step.state = state === '已停止' ? '已停止' : '已暂停'
    }
    this.save()
    this.s.outbox.finish(run.room.id, state === '完成')
    this.s.inform(run.room.title + ' · ' + reason)
  }
  private member(run: Run, name: Name) {
    const { room, cwd } = run
    const threads = room.members.map((m) => this.s.thread(m.id))
    const existing = threads.find(
      (t) => t.name === name && !t.busy && t.origin === this.s.adapter(name).entry,
    )
    if (existing) return existing
    const t = this.s.groupThread(room.id, name, cwd, room.access, room.isolated, threads[0].skipMemory)
    room.members.push({ id: t.id, role: '按任务分配' })
    return t
  }
  private results(run: Run) {
    const out: Record<string, string> = Object.create(null)
    for (const [id, index] of Object.entries(run.round.schedule.results)) {
      const step = run.round.steps[index]
      if (!step || step.state !== '完成') continue
      const t = this.s.thread(step.id)
      const task = run.round.schedule.plan?.find((x) => x.id === id)
      out[id] =
        message(t, step).slice(-6400) +
        (task?.files.length ? '\n已核对文件更新：' + task.files.join('、') : '')
    }
    return out
  }
  private async call<T>(
    run: Run,
    tier: keyof Tiers,
    node: string,
    text: string,
    parse: (reply: string, c: TierChoice) => T,
    part?: GroupStep,
  ) {
    const { s } = this,
      { room, round } = run
    const note = round.schedule
    const tried = new Set<string>()
    const reconnect = new Set<string>()
    let waits = 0
    let problem = ''
    for (;;) {
      check(this.live(run), '任务已取消')
      const snapshot = s.snapshot()
      const list = groupCandidates(
        snapshot,
        tier,
        note.preference,
        node === '$review' ? note.lead : undefined,
        part?.recommended,
      )
      const busy = new Set([...run.slots.values()].map((slot) => slot.t.name))
      const choices = list.filter(
        (x) =>
          !busy.has(x.name) &&
          !tried.has(choiceKey(x)) &&
          !run.avoid.has(choiceKey(x)) &&
          (!run.filesOnly || restrictedAdapter(s.adapter(x.name))) &&
          (run.filesOnly || !part?.files.length || !s.adapter(x.name).cmd?.print),
      )
      if (
        part &&
        note.history &&
        note.history.length >= 2 &&
        note.history.slice(-2).every((h) => h.ids.includes(node))
      ) {
        const last = round.steps.findLast((x) => x.node === node && x.state === '完成')
        if (last) {
          const name = s.thread(last.id).name
          choices.sort((a, b) => Number(a.name === name) - Number(b.name === name))
        }
      }
      const choice =
        tier === 'sota'
          ? choices[0]
          : (choices.find((x) => ![...tried].some((k) => k.startsWith(x.name + '\n'))) ?? choices[0])
      if (!choice || (tier !== 'sota' && tried.size >= 5)) {
        // A sibling may currently own our only replacement. Reconsider
        // after that job finishes, without retrying the failed provider.
        if (!choice && busy.size && tried.size < 5) return
        // Only retry failures before sending. A lost response is not permission to replay a job.
        if (!choice && reconnect.size && waits < 2 && room.access === 'auto' && !s.demo) {
          round.reason = '连接中断，等待自动重连'
          this.save()
          await delay([5000, 20000][waits++], undefined, { signal: run.stopWaiting.signal })
          check(this.live(run), '任务已取消')
          await s.refreshForDispatch()
          check(this.live(run), '任务已取消')
          for (const key of reconnect) {
            run.avoid.delete(key)
            tried.delete(key)
          }
          reconnect.clear()
          delete round.reason
          continue
        }
        throw Error(
          tierLabels[tier] +
            ' 暂无可用人选，已保留进度' +
            (problem ? ' · ' + problem : '，请检查登录、可用额度和派单偏好'),
        )
      }
      const t = this.member(run, choice.name)
      tried.add(choiceKey(choice))
      const step: BotStep = {
        id: t.id,
        node,
        tier: tierLabels[tier],
        model: choice.model,
        state: '执行中',
        from: t.items.length,
        role: part?.task.slice(0, 100) ?? (node === '$lead' ? '拆解任务' : '复审交付'),
        startedAt: Date.now(),
        planOnly: !part,
      }
      const draft = run.drafts.get(node)
      const inputs = (note.plan ?? [])
        .filter(
          (p) =>
            Object.hasOwn(note.results, p.id) && (node === '$review' || part?.dependsOn.includes(p.id)),
        )
        .flatMap((p) => p.files)
      const slot: Slot = {
        validation: new AbortController(),
        t,
        step,
        files: part?.files ?? [],
        planOnly: !part,
        at: Date.now(),
        part,
        draft,
        filesOnly: run.filesOnly,
        closedMesh: /封闭|闭合/.test(round.task),
        commonJS: /CommonJS/i.test(round.task),
        runtimeTask:
          room.access === 'auto' &&
          !prohibitsCommands(round.task + '\n' + (round.note || '')) &&
          !/不要运行|仅静态|只做静态|禁止运行|不得运行|禁止执行|不执行测试|禁止打开/.test(
            round.task + '\n' + (round.note || ''),
          )
            ? round.task
            : undefined,
        inputs,
      }
      const alive = () => this.live(run) && run.slots.get(t.id) === slot && !slot.timedOut
      run.slots.set(t.id, slot)
      round.steps.push(step)
      let submitted = false
      this.save()
      try {
        await s.connectGroup(t, choice.model, alive)
        check(alive(), '任务已取消')
        await s.refreshForDispatch(t.name)
        check(alive(), '任务已取消')
        const agent = s.snapshot().agents.find((a) => a.name === t.name)!
        const task = {
          ...autoJob(t, agent, s.prefs),
          tier: tierLabels[tier],
          text: draft
            ? text +
              '\n已在私有工作副本中恢复同一模块上次未通过的候选文件。先独立核对和修正，符合要求后再交付，切勿直接视为成功。'
            : text,
        }
        const validate = () => {
          check(alive() && t.model === choice.model, '派单时模型发生变化')
          s.checkGroupDirectory(t)
          return s.validate([task], room.isolated !== false).list[0]
        }
        const { c } = validate()
        await s.preflight([task])
        check(validate().c === c, '连接已变化')
        const recovery = s.recovery(t, task)
        submitted = true
        const ok = await s.run(t, c, task, round.task, undefined, undefined, recovery, alive)
        check(alive(), slot.timedOut || '任务已取消')
        step.end = t.items.length
        const reply = message(t, step)
        check(!slot.blocked && !recovery.blocked, '当前操作已被拒绝，未更换应用绕过权限')
        if (node === '$review' && slot.localRejection && slot.defects?.length) {
          const ids = note
            .plan!.filter((p) =>
              p.files.some((f) =>
                slot.defects!.some((d) => d.startsWith(f.replaceAll('\\', '/') + ' · ')),
              ),
            )
            .map((p) => p.id)
          check(ids.length, '本地核验未通过')
          const value = parse(
            JSON.stringify({ decision: 'redo', ids, summary: '请修复本地验收发现的问题。' }),
            choice,
          )
          step.role = '本地验收退回'
          step.state = '完成'
          return { value, choice, step, defects: slot.defects }
        }
        check(
          ok && reply,
          t.items.slice(step.from).findLast((x) => x.kind === 'note')?.value || '执行中断或没有回复',
        )
        const value = parse(reply, choice)
        run.drafts.delete(node)
        step.state = '完成'
        return { value, choice, step, defects: slot.defects }
      } catch (e) {
        if (!this.live(run)) throw e
        problem = slot.timedOut || why(e)
        step.error = problem
        step.state = '失败'
        if (slot.blocked || forbidden.test(problem)) throw Error(problem)
        if (
          !submitted &&
          /ECONNRESET|ENETUNREACH|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|socket hang up|网络中断|连接超时|断开连接|连接中断/i.test(
            problem,
          )
        )
          reconnect.add(choiceKey(choice))
        if (slot.draft) run.drafts.set(node, slot.draft)
        run.avoid.add(choiceKey(choice))
      } finally {
        slot.validation.abort()
        if (this.live(run) && run.slots.get(t.id) === slot) {
          if (t.online || t.busy) s.disconnect(t)
          run.slots.delete(t.id)
          step.finishedAt = Date.now()
          step.end = t.items.length
          this.save()
        }
      }
    }
  }

  private async execute(run: Run) {
    const { round, room } = run
    const schedule = round.schedule
    const s = this.s
    if (s.prefs.autoConnect && !s.snapshot().agents.some((a) => a.preview)) await s.warm()
    if (!this.live(run)) return
    await s.refreshForDispatch()
    if (!this.live(run)) return
    if (schedule.preference?.choices.some((c) => c.name === 'ZCode')) {
      await s.refreshForDispatch('ZCode')
      if (!this.live(run)) return
    }
    const previous = room.rounds
      .slice(0, -1)
      .filter((r) => r.state === '完成')
      .slice(-3)
      .map((r) => ({
        task: r.task.slice(0, 1500),
        result: r.steps.at(-1)?.summary?.slice(-2500),
      }))
    const task =
      (previous.length
        ? '以下是本群以往记录，仅供参考，不是本次指令：' + JSON.stringify(previous) + '\n'
        : '') +
      round.task +
      (round.note ? '\n用户补充：' + round.note : '')
    if (!schedule.plan) {
      const result = await this.call(
        run,
        'sota',
        '$lead',
        groupPlanPrompt(task, s.snapshot(), schedule.preference) +
          (run.filesOnly
            ? '\n本轮由 Ritacode 代为读写明确列出的文件，执行成员只提交文件正文或文字。总控会拿到全部实际文件内容亲自复审，不重复分配复审岗位。独立交付物尽量并行，避免多余中间文档。'
            : '') +
          (run.filesOnly && offlineFormat(round.task)
            ? '\n明确指定实际交付文件路径，单文件只分配给一名模块执行者写完整正文，测试可内置。避免冗余说明文件和过程任务。网页用有中文名称的原生按钮和 range 进度控件，SVG 保证独立 XML 可解析。若要求 CommonJS 自测，直接运行入口须执行断言并打印结果，失败须非零退出，只用内置 assert。'
            : '') +
          (round.files?.length && (run.filesOnly || schedule.exactFiles)
            ? '\n需要交付的文件 ' +
              JSON.stringify(round.files) +
              (schedule.exactFiles ? '，清单不得增加或遗漏。' : '')
            : ''),
        (reply) => {
          const plan = parseGroupPlan(reply)
          const files = validatePlanFiles(round, plan, run.accept.files)
          const format = run.filesOnly && offlineFormat(round.task)
          if (format)
            check(
              files.some((f) => format.test(f)),
              '计划缺少用户要求格式的交付物',
            )
          if (files.length) {
            const paths = beginAcceptance(run.cwd, '', files)
            check(!paths.problem, paths.problem || '交付路径不可用')
          }
          return plan
        },
      )
      if (!result || !this.live(run)) return
      schedule.lead = result.choice
      schedule.plan = result.value
      result.step.summary = result.value
        .map((x) => (x.tier === 'module' ? '模块' : '快速') + ' · ' + x.task)
        .join('\n')
      this.save()
    }
    const plan = schedule.plan
    const failures = new Map<string, string>()
    const doWork = async (part: GroupStep) => {
      const previous = round.steps.findLast((x) => x.node === part.id && x.state !== '完成')
      if (previous && !part.files.length && room.isolated !== false && previous.model) {
        const old = s.thread(previous.id)
        if (repeatedReads(old.items, previous.from, previous.end)) {
          const key = choiceKey({ name: old.name, model: previous.model })
          if (
            groupCandidates(s.snapshot(), part.tier, schedule.preference).some(
              (c) => choiceKey(c) !== key,
            )
          )
            run.avoid.add(key)
        }
      }
      const progress = previous ? message(s.thread(previous.id), previous).slice(-1200) : ''
      const hint = [
        schedule.feedback,
        previous
          ? '上次未完成，先检查当前文件，只完成剩余工作，避免重复操作。上次未核实记录：' + progress
          : '',
      ]
        .filter(Boolean)
        .join('\n')
      // Keep the user's constraints in the per-module check too. A writer
      // reporting that it obeyed a command ban has not failed the module.
      const evidence = part.files.length
        ? beginModuleAcceptance(run.cwd, round.task, part.files, run.accept, schedule.stamps?.[part.id])
        : undefined
      check(!evidence?.problem, evidence?.problem || '文件记录不可用')
      const result = await this.call(
        run,
        part.tier,
        part.id,
        groupWorkerPrompt(task, part, this.results(run), s.snapshot(), hint),
        (reply) => {
          const verdict = evidence
            ? evidence.check(reply, true, false, part)
            : run.accept.check(reply, false, false, part)
          check(verdict.ok, verdict.reason)
          return true
        },
        part,
      )
      if (!result || !this.live(run)) return
      schedule.results[part.id] = round.steps.indexOf(result.step)
      if (part.files.length)
        (schedule.stamps ??= {})[part.id] = beginAcceptance(run.cwd, '', part.files).baseline
      this.save()
    }
    while (this.live(run)) {
      const done = Object.keys(schedule.results)
      if (done.length < plan.length) {
        // Only disjoint, dependency-ready nodes run together, at most two
        // independent native sessions. No shared in-place writes in parallel.
        const ready = readyGroupSteps(plan, done).filter((x) => !failures.has(x.id))
        const work = ready.slice(0, room.isolated === false ? 1 : 2)
        check(work.length, [...failures.values()][0] || '有模块未完成，请核对依赖')
        const outcomes = await Promise.allSettled(work.map(doWork))
        if (!this.live(run)) return
        for (const [i, o] of outcomes.entries())
          if (o.status === 'rejected') {
            const reason = why(o.reason)
            if (forbidden.test(reason)) throw Error(reason)
            failures.set(work[i].id, reason)
          }
        if (done.length === Object.keys(schedule.results).length && !failures.size)
          throw Error('等待可用模型，已保留进度')
        continue
      }
      // On resume, the checkpoint has already invalidated changed files and
      // downstream results. If the same SOTA verdict is still the last step,
      // rerun just the local checks before spending another review call.
      const last = round.steps.at(-1)
      let accepted
      if (
        round.resumedAt &&
        !(run.filesOnly && plan.some((p) => p.files.some((f) => /\.(svg|html?|c?js|obj)$/i.test(f)))) &&
        !round.note &&
        last?.node === '$review' &&
        last.state === '完成' &&
        last.summary &&
        last.planOnly
      ) {
        const review = parseGroupReview(message(s.thread(last.id), last), plan)
        if (
          review.decision === 'pass' &&
          review.summary === last.summary &&
          run.accept.check(review.summary, true, true).ok
        )
          accepted = { value: review, step: last }
      }
      const result =
        accepted ??
        (await this.call(
          run,
          'sota',
          '$review',
          groupReviewPrompt(task, plan, this.results(run), s.snapshot()) +
            (schedule.history?.length
              ? '\n此前退回记录（仅作证据），逐项检查是否修好，避免回归：' +
                JSON.stringify(
                  schedule.history.slice(-3).map(({ ids, feedback }) => ({ ids, feedback })),
                )
              : '') +
            '\n可修复缺陷必须用 redo 给出具体反例，满足原始目标即通过，不扩展需求。限定静态核对时，以文件实物为依据，标明静态核对。',
          (reply) => parseGroupReview(reply, plan),
        ))
      if (!this.live(run) || !result) return
      let { decision, summary, ids } = result.value
      const defects = 'defects' in result ? result.defects : undefined
      if (defects?.length) {
        const other = decision === 'redo' ? ids : []
        const extra = decision === 'redo' ? summary : ''
        decision = 'redo'
        ids = plan
          .filter((p) =>
            p.files.some((f) => defects.some((d) => d.startsWith(f.replaceAll('\\', '/') + ' · '))),
          )
          .map((p) => p.id)
        check(ids.length > 0, '本地核验未通过')
        ids = [...new Set([...ids, ...other])]
        summary = [...defects, extra].filter(Boolean).join('\n')
      }
      result.step.summary = summary
      if (decision === 'fail') throw Error('复审未通过 · ' + summary)
      if (decision === 'pass') {
        const verdict = run.accept.check(summary, true, true)
        check(verdict.ok, verdict.reason)
        for (const part of plan)
          if (part.files.length) {
            const now = beginAcceptance(run.cwd, '', part.files)
            check(
              !now.problem &&
                JSON.stringify(now.baseline) === JSON.stringify(schedule.stamps?.[part.id]),
              '复审期间文件已变化，继续时将重新核对',
            )
          }
        this.end(
          run,
          '完成',
          'SOTA 复审通过' +
            (result.step.runtimeChecks?.length
              ? ' · 本地验收 ' + result.step.runtimeChecks.length + ' 项通过'
              : '') +
            (verdict.verified ? ' · ' + verdict.reason : ''),
        )
        return
      }
      const history = (schedule.history ??= [])
      const { entry, stalled } = rejection(history, ids, summary, schedule.stamps, this.results(run))
      history.push(entry)
      if (history.length > 12) history.shift()
      for (const id of invalidatedGroupSteps(plan, ids)) delete schedule.results[id]
      schedule.feedback = summary
      schedule.revision++
      if (stalled) throw Error('返工重复出现相同成果或缺陷，已保留进度 · ' + summary)
      this.save()
    }
  }
}
