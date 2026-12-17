import { checkDeliveryData, DeliveryError } from './acceptance.ts'
import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rm,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs'
import { open, readdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

// Only the runner's private directory receives an ACL. Real projects can contain
// junctions, shared files, agent hooks and version-control internals.
const ignore = new Set([
  '.git',
  '.hg',
  '.svn',
  '.codex',
  '.claude',
  '.kimi-code',
  '.kimi',
  '.qwen',
  '.mimocode',
  '.opencode',
  '.dsh',
  '.venv',
  'node_modules',
  '__pycache__',
])
const unsafe = /[\\/:*?"<>|\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const textLimit = 256 * 1024
const key = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name)
const sensitive = /(^|[\\/])(?:credentials|id_rsa|secrets?)(?:\.|$)|\.(?:pem|pfx|key)$/i
type AssignedText = { path: string; content: string }
function checkText(content: string, data: Buffer) {
  if (
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content) ||
    content !== data.toString('utf8') ||
    !data.equals(Buffer.from(content))
  )
    throw new DeliveryError('仅支持 UTF-8 纯文本文件')
}
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino
function fail(reason: string): never {
  throw Error('工作目录隔离 · ' + reason)
}
function contains(root: string, path: string) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
function plain(path: string, s: Stats, dir: boolean) {
  return (
    !s.isSymbolicLink() &&
    (dir ? s.isDirectory() : s.isFile() && s.nlink === 1) &&
    realpathSync.native(path) === path
  )
}
function folder(path: string) {
  const st = lstatSync(path)
  if (!plain(path, st, true)) fail('拒绝使用重定向目录')
  return st
}
function destination(root: string, name: string, create = false) {
  folder(root)
  let path = root
  const parts = name.split(sep)
  const full = join(root, name)
  if (!contains(root, full) || parts.some((p) => unsafe.test(p) || !p)) fail('无效路径')
  for (const part of parts.slice(0, -1)) {
    path = join(path, part)
    if (create && !lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path)
    if (lstatSync(path, { throwIfNoEntry: false })) folder(path)
  }
  const st = lstatSync(full, { throwIfNoEntry: false })
  if (st && !plain(full, st, false)) fail('拒绝链接、共享文件或路径别名 · ' + name)
  return { full, st }
}
async function read(root: string, name: string, maxBytes?: number) {
  const { full, st } = destination(root, name)
  if (!st) return
  if (maxBytes !== undefined && st.size > maxBytes) throw new DeliveryError('分工文本合计超过 256 KiB')
  if (st.size > 128 * 1024 * 1024) fail('单文件超过 128 MB，请选择较小的工作目录 · ' + name)
  const file = await open(full, 'r')
  try {
    if (!same(st, await file.stat())) fail('读取前文件已变化 · ' + name)
    const data = await file.readFile()
    const end = await file.stat()
    if (
      end.nlink !== 1 ||
      end.size !== data.length ||
      end.mtimeMs !== st.mtimeMs ||
      !same(end, lstatSync(full))
    )
      fail('读取期间文件已变化 · ' + name)
    return data
  } finally {
    await file.close()
  }
}
type Stamp = { digest: string; st: Stats }
export type WorkDraft = {
  dir: string
  project?: string
  files: { path: string; original?: string; hash: string }[]
}
const disposing = new Set<Promise<void>>()
export function waitForWorkspaces() {
  return disposing.size ? Promise.all([...disposing]) : undefined
}
export class WorkspaceScope {
  readonly root: string
  readonly cwd: string
  readonly source: string
  private original: Stats
  private work: Stats
  private base = new Map<string, Stamp>()
  private closed = false
  private prepared = false
  private saving = false
  private closeAfterSave = false
  private owner: Stats
  private readonly dsh: boolean
  constructor(dir: string, project: string, native?: string) {
    this.dsh = native === 'DSH'
    this.source = project
    this.original = folder(project)
    const storage = join(realpathSync.native(dir), 'isolated')
    if (contains(project, storage) || contains(storage, project))
      fail('请单独选择项目文件夹，避开应用数据和运行副本')
    mkdirSync(storage, { recursive: true })
    folder(storage)
    this.root = mkdtempSync(join(storage, 'agent-'))
    this.owner = folder(this.root)
    this.cwd = join(this.root, 'work')
    mkdirSync(this.cwd)
    this.work = folder(this.cwd)
  }
  // The native DSH launcher opens this file before the first prepare() and
  // keeps it locked on Windows. It belongs to the process, never the project.
  private runtimeLog(name: string) {
    return this.dsh && /^debug\.log(?:[\\/]|$)/i.test(name)
  }
  private verify() {
    if (
      this.closed ||
      !same(this.original, folder(this.source)) ||
      !same(this.owner, folder(this.root)) ||
      !same(this.work, folder(this.cwd))
    )
      fail('目录已关闭或发生替换')
  }
  private async scan(
    root: string,
    visit: (name: string, data: Buffer, st: Stats) => Promise<void>,
    parent = '',
  ): Promise<void> {
    this.verify()
    const folderPath = join(root, parent)
    folder(folderPath)
    for (const part of await readdir(folderPath)) {
      this.verify()
      if (ignore.has(part.toLowerCase()) || /^\.env(?:\.|$)/i.test(part)) continue
      if (unsafe.test(part)) fail('无效文件名')
      const name = join(parent, part),
        path = join(root, name)
      const st = lstatSync(path)
      if (this.runtimeLog(name)) {
        if (root === this.source) fail('项目根目录的 debug.log 与 DSH 运行日志同名，请改用其他应用')
        if (!plain(path, st, false)) fail('拒绝 DSH 运行日志 debug.log 的链接、目录或共享文件')
        continue
      }
      if (!plain(path, st, st.isDirectory())) {
        if (root === this.source) continue
        fail('拒绝副本中的链接或特殊文件 · ' + name)
      }
      if (st.isDirectory()) await this.scan(root, visit, name)
      else {
        const data = await read(root, name)
        if (!data) fail('文件已消失 · ' + name)
        await visit(name, data, st)
      }
    }
  }
  // Refresh before each prompt, including a second role taken on by a warm member.
  async prepare() {
    this.prepared = false
    this.base.clear()
    const old = new Map<string, string>()
    await this.scan(this.cwd, async (name, data) => {
      old.set(name, hash(data))
    })
    await this.scan(this.source, async (name, data, st) => {
      const digest = hash(data)
      this.base.set(name, { digest, st })
      if (old.get(name) !== digest) {
        this.verify()
        const { full, st: current } = destination(this.cwd, name, true)
        if (current) await unlink(full)
        await writeFile(full, data, { flag: 'wx' })
      }
      old.delete(name)
    })
    for (const name of old.keys()) {
      this.verify()
      await unlink(destination(this.cwd, name).full)
    }
    this.verify()
    this.prepared = true
  }
  private assigned(files: string[]) {
    this.verify()
    if (!this.prepared || !Array.isArray(files) || files.length > 8) fail('无效的分工文件清单')
    const allowed = new Map<string, string>()
    for (const path of files) {
      if (typeof path !== 'string' || path.length > 512) fail('无效的分工文件名')
      const parts = path.split(/[\\/]/)
      if (
        parts.some((p) => !p || p.startsWith('.') || unsafe.test(p) || ignore.has(p.toLowerCase())) ||
        sensitive.test(path) ||
        this.runtimeLog(path)
      )
        fail('分工文件路径无效')
      const name = parts.join(sep)
      const id = key(name)
      for (const other of allowed.keys()) {
        if (id.startsWith(other + sep) || other.startsWith(id + sep)) fail('分工文件路径冲突')
      }
      allowed.set(id, name)
    }
    return allowed
  }
  // The model only sees specifically named, bounded text. This never reads
  // from arbitrary paths supplied by a reply or grants the CLI an extra tool.
  async readAssigned(files: string[]): Promise<AssignedText[]> {
    const values: AssignedText[] = []
    let remaining = textLimit
    for (const name of this.assigned(files).values()) {
      this.verify()
      destination(this.source, name)
      const data = await read(this.cwd, name, remaining)
      if (!data) continue
      this.verify()
      const content = data.toString('utf8')
      checkText(content, data)
      remaining -= data.length
      values.push({ path: name.split(sep).join('/'), content })
    }
    return values
  }
  async writeAssigned(files: string[], values: AssignedText[]): Promise<void> {
    const allowed = this.assigned(files)
    if (!Array.isArray(values) || values.length > allowed.size)
      throw new DeliveryError('超出本模块分工，未写入')
    const staged: { name: string; data: Buffer }[] = []
    let remaining = textLimit
    for (const value of values) {
      if (typeof value?.path !== 'string' || typeof value.content !== 'string')
        throw new DeliveryError('交付文件需明确路径与文本内容')
      const id = key(value.path.split(/[\\/]/).join(sep))
      const name = allowed.get(id)
      if (!name) throw new DeliveryError('超出本模块分工或重复写入')
      allowed.delete(id)
      remaining -= Buffer.byteLength(value.content)
      if (remaining < 0) throw new DeliveryError('分工文本合计超过 256 KiB')
      const data = Buffer.from(value.content)
      checkText(value.content, data)
      checkDeliveryData(name, data)
      destination(this.source, name)
      destination(this.cwd, name)
      staged.push({ name, data })
    }
    await this.install(staged)
  }
  // Only touch the private copy. Publishing still requires an accepted reply,
  // the regular conflict checks and a live task.
  private async install(staged: { name: string; data: Buffer }[]) {
    for (const { name, data } of staged) {
      this.verify()
      const { full, st } = destination(this.cwd, name, true)
      if (st) await unlink(full)
      await writeFile(full, data, { flag: 'wx' })
    }
  }
  // Hold the private copy only for the duration of snapshotting. The caller
  // closes the transport immediately. Drafts are never written to the source.
  async saveDraft(): Promise<WorkDraft | undefined> {
    if (!this.prepared || this.closed || this.saving) return
    this.saving = true
    try {
      const files: WorkDraft['files'] = []
      let bytes = 0
      await this.scan(this.cwd, async (name, data) => {
        if (!data.length || name.split(sep).some((p) => p.startsWith('.')) || sensitive.test(name))
          return
        const original = this.base.get(name)?.digest
        const digest = hash(data)
        if (digest === original) return
        bytes += data.length
        if (files.length >= 8 || bytes > 32 * 1024 * 1024) fail('暂停草稿超过 8 个文件或 32 MB')
        files.push({ path: name.split(sep).join('/'), original, hash: digest })
      })
      if (!files.length) return
      const saved = await this.retain(
        files.map((f) => f.path),
        () => !this.closed,
      )
      if (!saved) return
      return { dir: relative(join(dirname(dirname(this.root)), 'recovery'), saved), files }
    } finally {
      this.saving = false
      if (this.closeAfterSave) this.close()
    }
  }
  private projectKey() {
    return hash(Buffer.from(JSON.stringify([this.source, this.original.dev, this.original.ino])))
  }
  async resumeDraft(draft: WorkDraft, files?: string[]) {
    this.verify()
    if (!this.prepared || !/^\d{4}-\d{2}-\d{2}-[a-z0-9]{6}$/i.test(draft.dir) || draft.files.length > 8)
      fail('无效的接力草稿')
    const allowed = files && this.assigned(files)
    if (allowed ? draft.project !== this.projectKey() : draft.project !== undefined)
      fail('接力草稿与项目不符')
    const storage = join(dirname(dirname(this.root)), 'recovery')
    folder(storage)
    const root = join(storage, draft.dir)
    folder(root)
    const staged: { name: string; data: Buffer }[] = []
    let bytes = 0
    for (const f of draft.files) {
      const parts = f.path.split(/[\\/]/)
      if (parts.some((p) => !p || p.startsWith('.') || unsafe.test(p) || ignore.has(p.toLowerCase())))
        fail('草稿路径无效')
      const name = parts.join(sep)
      if (allowed && !allowed.delete(key(name))) fail('草稿文件超出本模块分工')
      if (this.runtimeLog(name)) fail('草稿与运行日志冲突')
      const current = this.base.get(name)?.digest
      if (allowed) {
        const source = await read(this.source, name)
        if ((source && hash(source)) !== current) fail('原文件已更改，未覆盖 · ' + f.path)
      }
      if (current === f.hash) continue
      if (current !== f.original) fail('原文件已更改，未覆盖 · ' + f.path)
      const data = await read(root, name)
      if (!data || hash(data) !== f.hash) fail('暂停草稿已变化 · ' + f.path)
      if (allowed) checkDeliveryData(name, data)
      bytes += data.length
      if (bytes > 32 * 1024 * 1024) fail('暂停草稿过大')
      staged.push({ name, data })
    }
    await this.install(staged)
  }
  async publish(
    readOnly: boolean,
    live: () => boolean,
    files: string[] = [],
    restrict = false,
    published?: string[],
  ) {
    const expected = new Set(files.map((p) => key(p.split(/[\\/]/).join(sep))))
    if (files.some((name) => this.runtimeLog(name)))
      fail('DSH 根目录的 debug.log 是运行日志，请将交付文件改名或放入子目录')
    const staged: { name: string; path: string; st?: Stats }[] = []
    const remaining = new Set(this.base.keys())
    const check = () => {
      this.verify()
      if (!live()) fail('任务已取消')
    }
    try {
      await this.scan(this.cwd, async (name, data) => {
        check()
        remaining.delete(name)
        const before = this.base.get(name)
        if (hash(data) === before?.digest) return
        if (readOnly) fail('当前步骤禁止写回文件')
        if (restrict && !expected.has(key(name)))
          throw new DeliveryError('超出本模块分工，未写回 · ' + name)
        if (expected.has(key(name))) {
          try {
            checkDeliveryData(name, data)
          } catch (e) {
            if (e instanceof DeliveryError)
              throw new DeliveryError('交付未通过 · ' + name + ' · ' + e.message)
            throw e
          }
        }
        const current = await read(this.source, name)
        if ((current && hash(current)) !== before?.digest) fail('原文件已变化，未覆盖 · ' + name)
        check()
        const { full, st } = destination(this.source, name)
        if (st && (!before || !same(st, before.st))) fail('原文件已被替换 · ' + name)
        // A later out-of-scope write may reject this entire proposal. Do not
        // create permanent subdirectories before the scan has succeeded.
        const temp = lstatSync(dirname(full), { throwIfNoEntry: false }) ? dirname(full) : this.source
        const path = join(temp, '.ritacode-' + randomUUID() + '.tmp')
        writeFileSync(path, data, { flag: 'wx' })
        staged.push({ name, path, st })
      })
      check()
      if (remaining.size) fail('不自动删除原项目文件 · ' + remaining.values().next().value)
      // No awaits between final conflict checks and atomic replacement of each file.
      for (const { name, st, path } of staged) {
        const now = destination(this.source, name).st
        if (
          (now ? !st || !same(now, st) || now.ctimeMs !== st.ctimeMs || now.size !== st.size : !!st) ||
          !plain(path, lstatSync(path), false)
        )
          fail('写回前文件已变化 · ' + name)
      }
      for (const item of staged) {
        renameSync(item.path, destination(this.source, item.name, true).full)
        published?.push(item.name.split(sep).join('/'))
        item.path = ''
      }
      return staged.length
    } finally {
      for (const { path } of staged)
        if (path)
          try {
            if (plain(path, lstatSync(path), false)) unlinkSync(path)
          } catch {}
    }
  }
  // Retain only explicitly expected, changed, ordinary deliverables after a
  // failed end-turn verdict. Never persist a profile or a whole work tree.
  async retain(files: string[], live: () => boolean) {
    return (await this.capture(files, live, false))?.path
  }
  async retainDraft(files: string[], live: () => boolean): Promise<WorkDraft | undefined> {
    return (await this.capture([...this.assigned(files).values()], live, true))?.draft
  }
  private async capture(files: string[], live: () => boolean, assigned: boolean) {
    this.verify()
    const changed: { name: string; data: Buffer }[] = []
    let size = 0
    for (const file of new Set(files.slice(0, 8))) {
      const parts = file.split(/[\\/]/)
      if (parts.some((p) => !p || p.startsWith('.') || unsafe.test(p) || ignore.has(p.toLowerCase())))
        continue
      const name = parts.join(sep)
      if (this.runtimeLog(name)) continue
      if (!live()) return
      if (assigned) destination(this.source, name)
      const data = await read(this.cwd, name)
      if (!data?.length || hash(data) === this.base.get(name)?.digest) continue
      if (assigned) {
        try {
          checkDeliveryData(name, data)
        } catch (e) {
          if (e instanceof DeliveryError) continue
          throw e
        }
      }
      size += data.length
      if (size > 32 * 1024 * 1024) fail('待核对文件合计超过 32 MB')
      changed.push({ name, data })
    }
    if (!changed.length || !live()) return
    this.verify()
    const root = join(dirname(dirname(this.root)), 'recovery')
    if (contains(this.source, root) || contains(root, this.source)) fail('请将恢复目录与项目分开')
    if (!lstatSync(root, { throwIfNoEntry: false })) mkdirSync(root)
    folder(root)
    const dir = mkdtempSync(join(root, new Date().toISOString().slice(0, 10) + '-'))
    for (const { name, data } of changed)
      writeFileSync(destination(dir, name, true).full, data, { flag: 'wx' })
    return {
      path: dir,
      draft: {
        dir: relative(root, dir),
        project: this.projectKey(),
        files: changed.map(({ name, data }) => ({
          path: name.split(sep).join('/'),
          original: this.base.get(name)?.digest,
          hash: hash(data),
        })),
      },
    }
  }
  close() {
    if (this.closed) return
    if (this.saving) {
      this.closeAfterSave = true
      return
    }
    this.closed = true
    // Let Windows release handles owned by the job before removing this
    // specific copy. Electron waits for the queue on normal app exit.
    const pending = new Promise<void>((done) => {
      setTimeout(() => {
        try {
          if (same(folder(this.root), this.owner)) {
            rm(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }, (err) => {
              if (err) console.warn('Ritacode 未能清理运行副本', this.root, err.code)
              done()
            })
            return
          }
        } catch {}
        done()
      }, 120)
    })
    disposing.add(pending)
    void pending.finally(() => disposing.delete(pending))
  }
}
