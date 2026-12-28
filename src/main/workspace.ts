import fs from 'node:fs/promises'
import type { Dirent, Stats } from 'node:fs'
import path from 'node:path'
import type {
  CreateEntryInput,
  DroppedFilesResult,
  ExternalGrant,
  FileContent,
  OpenProjectResult,
  ProjectInfo,
  ProjectStats,
  RecentProject,
  SearchHit,
  TreeNode,
  WriteResult
} from '@shared/types'
import {
  MAX_FILE_BYTES,
  basename,
  dirname,
  fileKindFor,
  isEditableFileName,
  isReadableFileName,
  maxBytesForKind,
  sanitizeNewName,
  sanitizeRelativePath
} from '@shared/paths'
import { countCharacters, countWords } from '@shared/text'
import { writeFileAtomic } from './fs-utils'
import { loadReadableFile } from './file-content'
import type { ExternalGrantStore } from './grants'
import type { RecentStore } from './storage'
import { WorkspaceError, type WorkspaceErrorCode } from './workspace-error'

export { WorkspaceError, type WorkspaceErrorCode }
export { MAX_FILE_BYTES }
export const MAX_SEARCH_HITS = 200
const MAX_TREE_DEPTH = 32
const IGNORED_DIRS = new Set(['node_modules'])
const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

function isNotFound(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function fsErrorCode(err: unknown): string {
  return (err as NodeJS.ErrnoException | null)?.code ?? ''
}

function compareNames(a: string, b: string): number {
  return (
    a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' }) ||
    (a < b ? -1 : a > b ? 1 : 0)
  )
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function makePreview(line: string, index: number, length: number): string {
  const MAX_PREVIEW = 160
  const start = Math.max(0, index - 40)
  let end = Math.min(line.length, index + length + 100)
  if (end - start > MAX_PREVIEW) end = start + MAX_PREVIEW
  let preview = line.slice(start, end).trim()
  if (start > 0) preview = `…${preview}`
  if (end < line.length) preview = `${preview}…`
  return preview
}

function validateNewName(rawName: string, forFile: boolean): string {
  if (typeof rawName !== 'string') throw new WorkspaceError('名称必须是文本。', 'INVALID_INPUT')
  if (rawName.includes('\u0000')) throw new WorkspaceError('名称中不能包含非法字符。', 'INVALID_INPUT')
  const clean = sanitizeNewName(rawName)
  if (!clean) {
    throw new WorkspaceError('名称无效：不能为空，不能包含 \\ / : * ? " < > | 等字符，也不能以点或空格结尾。', 'INVALID_INPUT')
  }
  if (clean.length > 180) throw new WorkspaceError('名称过长（最多 180 个字符）。', 'INVALID_INPUT')
  const stem = clean.split('.')[0]
  if (RESERVED_WINDOWS_NAME.test(stem)) {
    throw new WorkspaceError(`「${clean}」是系统保留名称，请换一个名称。`, 'INVALID_INPUT')
  }
  if (!forFile) return clean
  if (isEditableFileName(clean)) return clean
  if (/\.[A-Za-z0-9]{1,8}$/.test(clean)) {
    throw new WorkspaceError('仅支持 .md、.markdown、.txt 文件。', 'UNSUPPORTED_TYPE')
  }
  return `${clean}.md`
}

/** Normalize a path the agent proposes: backslashes → slashes, missing extension → `.md`. */
export function normalizeProposalPath(rawPath: string): string {
  if (typeof rawPath !== 'string') throw new WorkspaceError('文件路径必须是文本。', 'INVALID_PATH')
  if (rawPath.includes('\u0000')) throw new WorkspaceError('文件路径中不能包含非法字符。', 'INVALID_PATH')
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '')
  if (!cleaned) throw new WorkspaceError('文件路径不能为空。', 'INVALID_PATH')
  const name = basename(cleaned)
  if (!name || name === '.' || name === '..') throw new WorkspaceError('文件路径无效。', 'INVALID_PATH')
  let finalName = name
  if (!isEditableFileName(name)) {
    if (/\.[A-Za-z0-9]{1,8}$/.test(name)) {
      throw new WorkspaceError('仅支持 .md、.markdown、.txt 文件。', 'UNSUPPORTED_TYPE')
    }
    finalName = `${name}.md`
  }
  const stem = finalName.split('.')[0]
  if (RESERVED_WINDOWS_NAME.test(stem)) {
    throw new WorkspaceError(`「${finalName}」是系统保留名称，请换一个路径。`, 'INVALID_PATH')
  }
  const dirPart = dirname(cleaned)
  const candidate = dirPart && dirPart !== '.' ? `${dirPart}/${finalName}` : finalName
  const safe = sanitizeRelativePath(candidate)
  if (!safe) throw new WorkspaceError('文件路径不合法：只能使用工作区内的相对路径，且不能包含 .. 或非法字符。', 'INVALID_PATH')
  return safe
}

export interface WorkspaceServiceOptions {
  recent?: RecentStore
  grants?: ExternalGrantStore
  /** Injected deleter (e.g. Electron `shell.trashItem`); defaults to permanent `fs.rm`. */
  trashItem?: (absolutePath: string) => Promise<void>
}

/**
 * All filesystem access for a workspace root goes through this service:
 * path sandboxing (realpath based), tree listing, read/write with mtime conflict
 * detection, create/rename/remove, full text search and project statistics.
 */
export class WorkspaceService {
  private readonly recent?: RecentStore
  private readonly grants?: ExternalGrantStore
  private readonly trashItem?: (absolutePath: string) => Promise<void>

  constructor(options: WorkspaceServiceOptions = {}) {
    this.recent = options.recent
    this.grants = options.grants
    this.trashItem = options.trashItem
  }

  /* ------------------------------ root helpers ----------------------------- */

  /** Resolve an existing workspace directory (throws a readable error when missing). */
  async requireRoot(root: string): Promise<string> {
    if (typeof root !== 'string' || !root.trim()) {
      throw new WorkspaceError('工作区路径不能为空。', 'INVALID_INPUT')
    }
    if (root.includes('\u0000')) throw new WorkspaceError('工作区路径无效。', 'INVALID_INPUT')
    const resolved = path.resolve(root.trim())
    let stat: Stats
    try {
      stat = await fs.stat(resolved)
    } catch (err) {
      if (isNotFound(err)) throw new WorkspaceError('工作区目录不存在，请重新打开项目。', 'NOT_FOUND')
      throw this.ioError(err, '无法访问工作区目录')
    }
    if (!stat.isDirectory()) throw new WorkspaceError('工作区路径不是文件夹。', 'NOT_A_DIRECTORY')
    try {
      return await fs.realpath(resolved)
    } catch (err) {
      throw this.ioError(err, '无法解析工作区路径')
    }
  }

  /** Normalize and validate a workspace-relative path (rejects NUL, .., absolute paths). */
  private requireRelPath(input: string, label = '路径'): string {
    if (typeof input !== 'string') throw new WorkspaceError(`${label}必须是文本。`, 'INVALID_PATH')
    if (input.includes('\u0000')) throw new WorkspaceError(`${label}中不能包含非法字符。`, 'INVALID_PATH')
    const rel = sanitizeRelativePath(input)
    if (!rel) {
      throw new WorkspaceError(`${label}无效：只能使用工作区内的相对路径，不能是绝对路径、不能包含 .. 或非法字符。`, 'INVALID_PATH')
    }
    return rel
  }

  private isInside(rootReal: string, abs: string): boolean {
    const rel = path.relative(rootReal, abs)
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  }

  private assertInside(rootReal: string, realAbs: string, rel: string, allowRoot = false): void {
    if (allowRoot && realAbs === rootReal) return
    if (!this.isInside(rootReal, realAbs)) {
      throw new WorkspaceError(`路径越界：${rel} 指向了工作区之外。`, 'OUTSIDE_ROOT')
    }
  }

  private ioError(err: unknown, action: string): WorkspaceError {
    if (err instanceof WorkspaceError) return err
    const code = fsErrorCode(err)
    const detail = err instanceof Error ? err.message : String(err)
    if (code === 'EACCES' || code === 'EPERM') {
      return new WorkspaceError(`${action}：没有权限（${code}）。`, 'IO_ERROR')
    }
    return new WorkspaceError(`${action}：${detail}`, 'IO_ERROR')
  }

  /** Resolve an existing entry, following symlinks only when they stay inside the workspace. */
  private async resolveExisting(rootReal: string, rel: string): Promise<{ real: string; stat: Stats }> {
    const abs = path.join(rootReal, ...rel.split('/'))
    let real: string
    try {
      real = await fs.realpath(abs)
    } catch (err) {
      if (isNotFound(err)) throw new WorkspaceError(`文件或文件夹不存在：${rel}`, 'NOT_FOUND')
      throw this.ioError(err, `无法访问 ${rel}`)
    }
    this.assertInside(rootReal, real, rel)
    let stat: Stats
    try {
      stat = await fs.stat(real)
    } catch (err) {
      if (isNotFound(err)) throw new WorkspaceError(`文件或文件夹不存在：${rel}`, 'NOT_FOUND')
      throw this.ioError(err, `无法访问 ${rel}`)
    }
    return { real, stat }
  }

  /** Resolve a directory that must already exist inside the workspace ('' = root). */
  private async resolveExistingDir(rootReal: string, relDirInput: string, label = '目录'): Promise<string> {
    const raw = typeof relDirInput === 'string' ? relDirInput.trim() : ''
    if (raw.includes('\u0000')) throw new WorkspaceError(`${label}路径无效。`, 'INVALID_PATH')
    if (raw === '' || raw === '.' || raw === './') return rootReal
    const rel = sanitizeRelativePath(raw)
    if (!rel) throw new WorkspaceError(`${label}路径无效：只能使用工作区内的相对路径。`, 'INVALID_PATH')
    let real: string
    try {
      real = await fs.realpath(path.join(rootReal, ...rel.split('/')))
    } catch (err) {
      if (isNotFound(err)) throw new WorkspaceError(`父文件夹不存在：${rel}`, 'NOT_FOUND')
      throw this.ioError(err, `无法访问${label} ${rel}`)
    }
    this.assertInside(rootReal, real, rel, true)
    let stat: Stats
    try {
      stat = await fs.stat(real)
    } catch (err) {
      throw this.ioError(err, `无法访问${label} ${rel}`)
    }
    if (!stat.isDirectory()) throw new WorkspaceError(`路径不是文件夹：${rel}`, 'NOT_A_DIRECTORY')
    return real
  }

  /**
   * Resolve the parent directory for a write (creating missing parents is allowed).
   * Every existing ancestor must resolve inside the workspace, which blocks
   * symlink/junction escapes while still permitting new nested files.
   */
  private async resolveParentForWrite(rootReal: string, rel: string): Promise<string> {
    const parentParts = rel.split('/').slice(0, -1)
    if (parentParts.length === 0) return rootReal
    const fullParent = path.join(rootReal, ...parentParts)
    try {
      const real = await fs.realpath(fullParent)
      this.assertInside(rootReal, real, rel, true)
      const stat = await fs.stat(real)
      if (!stat.isDirectory()) throw new WorkspaceError(`路径中的父级不是文件夹：${rel}`, 'NOT_A_DIRECTORY')
      return real
    } catch (err) {
      if (err instanceof WorkspaceError) throw err
      if (!isNotFound(err)) throw this.ioError(err, `无法访问目录：${rel}`)
    }
    // Some parent segments are missing: find the deepest existing ancestor.
    let missingFrom = parentParts.length
    let current = rootReal
    while (missingFrom > 0) {
      const candidate = path.join(rootReal, ...parentParts.slice(0, missingFrom))
      try {
        const real = await fs.realpath(candidate)
        this.assertInside(rootReal, real, rel, true)
        const stat = await fs.stat(real)
        if (!stat.isDirectory()) throw new WorkspaceError(`路径中的父级不是文件夹：${rel}`, 'NOT_A_DIRECTORY')
        current = real
        break
      } catch (err) {
        if (err instanceof WorkspaceError) throw err
        if (!isNotFound(err)) throw this.ioError(err, `无法访问目录：${rel}`)
        missingFrom -= 1
      }
    }
    for (let i = missingFrom; i < parentParts.length; i += 1) {
      current = path.join(current, parentParts[i])
      try {
        await fs.mkdir(current)
      } catch (err) {
        if (fsErrorCode(err) !== 'EEXIST') throw this.ioError(err, `无法创建目录：${rel}`)
      }
      let real: string
      try {
        real = await fs.realpath(current)
      } catch (err) {
        throw this.ioError(err, `无法创建目录：${rel}`)
      }
      this.assertInside(rootReal, real, rel, true)
      const stat = await fs.stat(real)
      if (!stat.isDirectory()) throw new WorkspaceError(`路径中的父级不是文件夹：${rel}`, 'NOT_A_DIRECTORY')
      current = real
    }
    return current
  }

  /* --------------------------------- open ---------------------------------- */

  /**
   * Open an existing workspace folder, updating the recent list.
   * Missing folders and non-directory paths are rejected with readable errors
   * (the sample generator creates its folder itself before calling `open`).
   */
  async open(root: string): Promise<ProjectInfo> {
    const rootReal = await this.requireRoot(root).catch((err: unknown) => {
      if (err instanceof WorkspaceError) {
        if (err.code === 'NOT_A_DIRECTORY') throw new WorkspaceError('工作区路径不是文件夹。', 'NOT_A_DIRECTORY')
        if (err.code === 'NOT_FOUND') throw new WorkspaceError('工作区目录不存在，请重新打开项目。', 'NOT_FOUND')
      }
      throw err
    })
    this.recent?.add(rootReal)
    return this.buildInfo(rootReal)
  }

  /** Re-read an existing workspace (throws if the folder disappeared; does not touch recents). */
  async refresh(root: string): Promise<ProjectInfo> {
    const rootReal = await this.requireRoot(root)
    return this.buildInfo(rootReal)
  }

  async openProject(root: string): Promise<OpenProjectResult> {
    const info = await this.open(root)
    const tree = await this.getTree(info.root)
    return { info, tree, recentProjects: this.recentList() }
  }

  async refreshProject(root: string): Promise<OpenProjectResult> {
    const rootReal = await this.requireRoot(root)
    const [info, tree] = await Promise.all([this.buildInfo(rootReal), this.buildTree(rootReal, '', 0)])
    return { info, tree, recentProjects: this.recentList() }
  }

  recentList(): RecentProject[] {
    return this.recent?.list() ?? []
  }

  /* --------------------------------- tree ---------------------------------- */

  async getTree(root: string): Promise<TreeNode[]> {
    const rootReal = await this.requireRoot(root)
    return this.buildTree(rootReal, '', 0)
  }

  private async buildTree(absDir: string, relDir: string, depth: number): Promise<TreeNode[]> {
    if (depth > MAX_TREE_DEPTH) return []
    let entries: Dirent[]
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true })
    } catch {
      return []
    }
    const folders: TreeNode[] = []
    const files: TreeNode[] = []
    for (const entry of entries) {
      const name = entry.name
      if (name.startsWith('.')) continue
      if (entry.isSymbolicLink()) continue
      const rel = relDir ? `${relDir}/${name}` : name
      const full = path.join(absDir, name)
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(name)) continue
        let children: TreeNode[]
        try {
          children = await this.buildTree(full, rel, depth + 1)
        } catch {
          children = []
        }
        folders.push({ name, path: rel, type: 'folder', children })
      } else if (entry.isFile()) {
        const kind = fileKindFor(name)
        if (!kind) continue
        try {
          const st = await fs.stat(full)
          files.push({ name, path: rel, type: 'file', fileKind: kind, size: st.size, mtime: st.mtimeMs })
        } catch {
          /* skip unreadable files */
        }
      }
    }
    folders.sort((a, b) => compareNames(a.name, b.name))
    files.sort((a, b) => compareNames(a.name, b.name))
    return [...folders, ...files]
  }

  /* --------------------------------- read ---------------------------------- */

  async readFile(root: string, relInput: string): Promise<FileContent> {
    const rootReal = await this.requireRoot(root)
    return this.readExistingFile(rootReal, relInput)
  }

  private async readExistingFile(rootReal: string, relInput: string): Promise<FileContent> {
    const rel = this.requireRelPath(relInput, '文件路径')
    if (!isReadableFileName(basename(rel))) {
      throw new WorkspaceError(
        '暂不支持该文件格式，可读取 Markdown、TXT、代码/配置文本、DOCX、PDF 与常见图片。',
        'UNSUPPORTED_TYPE'
      )
    }
    const { real, stat } = await this.resolveExisting(rootReal, rel)
    if (!stat.isFile()) throw new WorkspaceError(`路径不是文件：${rel}`, 'NOT_A_FILE')
    try {
      return await loadReadableFile(real, rel, fileKindFor(basename(rel)) ?? 'text', stat)
    } catch (err) {
      if (err instanceof WorkspaceError) throw err
      throw this.ioError(err, `读取文件失败：${rel}`)
    }
  }

  /* ----------------------------- external grants ---------------------------- */

  async listGrants(): Promise<ExternalGrant[]> {
    return this.grants?.list() ?? []
  }

  async revokeGrant(id: string): Promise<ExternalGrant[]> {
    if (!this.grants) return []
    return this.grants.revoke(id)
  }

  /** Read a granted file that lives outside the workspace, verifying the grant still matches. */
  async readExternalGrant(id: string): Promise<FileContent> {
    if (!this.grants) throw new WorkspaceError('外部文件授权服务不可用。', 'IO_ERROR')
    const grant = await this.grants.find(id)
    if (!grant) throw new WorkspaceError('该外部文件没有读取授权，或授权已被撤销。', 'INVALID_INPUT')
    let real: string
    let stat: Stats
    try {
      real = await fs.realpath(grant.path)
      stat = await fs.stat(real)
    } catch (err) {
      if (isNotFound(err)) throw new WorkspaceError(`外部文件不存在或已被移动：${grant.path}`, 'NOT_FOUND')
      throw this.ioError(err, `无法访问外部文件：${grant.name}`)
    }
    const same = process.platform === 'win32' ? real.toLowerCase() === grant.path.toLowerCase() : real === grant.path
    if (!same) throw new WorkspaceError('外部文件位置发生变化，请重新授权后再试。', 'OUTSIDE_ROOT')
    if (!stat.isFile()) throw new WorkspaceError('授权路径不是文件。', 'NOT_A_FILE')
    const kind = fileKindFor(grant.name) ?? grant.fileKind
    try {
      const loaded = await loadReadableFile(real, grant.path, kind, stat)
      return { ...loaded, readOnly: true }
    } catch (err) {
      if (err instanceof WorkspaceError) throw err
      throw this.ioError(err, `读取外部文件失败：${grant.name}`)
    }
  }

  /**
   * Grant read access to files dropped from the OS. Files inside the current
   * workspace are returned as workspace-relative paths instead of grants.
   */
  async grantDroppedFiles(root: string, paths: string[]): Promise<DroppedFilesResult> {
    const rootReal = await this.requireRoot(root)
    const result: DroppedFilesResult = { workspacePaths: [], attachments: [], rejected: [] }
    const unique = [...new Set((Array.isArray(paths) ? paths : []).filter((p): p is string => typeof p === 'string' && p.trim() !== ''))]
    if (unique.length > 30) {
      result.rejected.push({ path: '', reason: '一次最多附加 30 个文件。' })
    }
    for (const rawPath of unique.slice(0, 30)) {
      try {
        const rawAbs = path.resolve(rawPath)
        const stat = await fs.stat(rawAbs)
        if (!stat.isFile()) {
          result.rejected.push({ path: rawPath, reason: '只能附加文件，不能附加文件夹。' })
          continue
        }
        const real = await fs.realpath(rawAbs)
        const name = path.basename(real)
        const kind = fileKindFor(name)
        if (!kind) {
          result.rejected.push({
            path: rawPath,
            reason: '暂不支持该格式（支持 Markdown、TXT、代码文本、DOCX、PDF、常见图片）。'
          })
          continue
        }
        if (stat.size > maxBytesForKind(kind)) {
          result.rejected.push({ path: rawPath, reason: '文件超过该格式的大小上限。' })
          continue
        }
        if (this.isInside(rootReal, real)) {
          const rel = path.relative(rootReal, real).split(path.sep).join('/')
          result.workspacePaths.push(rel)
          continue
        }
        if (!this.grants) {
          result.rejected.push({ path: rawPath, reason: '外部文件授权服务不可用。' })
          continue
        }
        const grant = await this.grants.add({
          path: real,
          name,
          size: stat.size,
          mtime: stat.mtimeMs,
          fileKind: kind
        })
        result.attachments.push({
          id: grant.id,
          grantId: grant.id,
          name: grant.name,
          path: grant.path,
          size: grant.size,
          mtime: grant.mtime,
          fileKind: grant.fileKind
        })
      } catch (err) {
        result.rejected.push({ path: rawPath, reason: err instanceof Error ? err.message : String(err) })
      }
    }
    return result
  }

  /* --------------------------------- write --------------------------------- */

  /**
   * Save text content (max 2MB).
   * - `expectedMtime` undefined: skip the conflict check
   * - `null`: the file is expected to be new (conflict if it exists)
   * - number: the file must still have this mtime (conflict otherwise, with `current` content)
   */
  async writeFile(
    root: string,
    relInput: string,
    content: string,
    expectedMtime?: number | null
  ): Promise<WriteResult> {
    if (typeof content !== 'string') throw new WorkspaceError('文件内容必须是文本。', 'INVALID_INPUT')
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_FILE_BYTES) {
      throw new WorkspaceError('文件内容过大（超过 2MB），无法保存。', 'TOO_LARGE')
    }
    const rootReal = await this.requireRoot(root)
    const rel = this.requireRelPath(relInput, '文件路径')
    if (!isEditableFileName(basename(rel))) {
      throw new WorkspaceError('仅支持编辑 .md、.markdown、.txt 文件。', 'UNSUPPORTED_TYPE')
    }
    const targetAbs = path.join(rootReal, ...rel.split('/'))
    let existing: { real: string; stat: Stats } | null = null
    try {
      const real = await fs.realpath(targetAbs)
      const stat = await fs.stat(real)
      existing = { real, stat }
    } catch (err) {
      if (!isNotFound(err)) throw this.ioError(err, `无法访问 ${rel}`)
      existing = null
    }

    if (existing) {
      this.assertInside(rootReal, existing.real, rel)
      if (!existing.stat.isFile()) throw new WorkspaceError(`路径不是文件：${rel}`, 'NOT_A_FILE')
      const expectsNew = expectedMtime === null
      const expectsSame = typeof expectedMtime === 'number' && Number.isFinite(expectedMtime)
      if (expectsNew || (expectsSame && Math.abs(existing.stat.mtimeMs - expectedMtime) > 1)) {
        let current: FileContent | undefined
        try {
          current = await this.readExistingFile(rootReal, rel)
        } catch {
          current = undefined
        }
        return current ? { ok: false, conflict: true, current } : { ok: false, conflict: true }
      }
    } else if (typeof expectedMtime === 'number' && Number.isFinite(expectedMtime)) {
      // The caller expects an existing revision. If the file disappeared outside the app,
      // report a conflict instead of silently recreating it with stale content.
      return { ok: false, conflict: true }
    }

    let absToWrite: string
    try {
      if (existing) {
        absToWrite = existing.real
      } else {
        const parentReal = await this.resolveParentForWrite(rootReal, rel)
        absToWrite = path.join(parentReal, basename(rel))
      }
      await writeFileAtomic(absToWrite, content)
      const stat = await fs.stat(absToWrite)
      const file: FileContent = {
        path: rel,
        content,
        mtime: stat.mtimeMs,
        size: Buffer.byteLength(content, 'utf8')
      }
      return { ok: true, file }
    } catch (err) {
      if (err instanceof WorkspaceError) throw err
      const code = fsErrorCode(err)
      return {
        ok: false,
        error: `保存失败：${err instanceof Error ? err.message : String(err)}`,
        ...(code ? { errorCode: code } : {})
      }
    }
  }

  /* -------------------------------- create --------------------------------- */

  async createEntry(input: CreateEntryInput): Promise<{ path: string; tree: TreeNode[] }> {
    if (!input || typeof input !== 'object') throw new WorkspaceError('创建参数无效。', 'INVALID_INPUT')
    const { root, parentPath, name, type } = input
    if (type !== 'file' && type !== 'folder') throw new WorkspaceError('条目类型无效，只能是 file 或 folder。', 'INVALID_INPUT')
    const rootReal = await this.requireRoot(root)
    const parentReal = await this.resolveExistingDir(rootReal, parentPath, '父文件夹')
    const parentRelRaw = typeof parentPath === 'string' ? parentPath.trim().replace(/\\/g, '/') : ''
    const parentRel = sanitizeRelativePath(parentRelRaw) ?? ''
    const finalName = validateNewName(name, type === 'file')
    const targetAbs = path.join(parentReal, finalName)
    this.assertInside(rootReal, targetAbs, finalName, true)

    let exists = false
    try {
      await fs.lstat(targetAbs)
      exists = true
    } catch (err) {
      if (!isNotFound(err)) throw this.ioError(err, `无法访问 ${finalName}`)
    }
    if (exists) throw new WorkspaceError(`已存在同名文件或文件夹：${finalName}`, 'ALREADY_EXISTS')

    if (type === 'folder') {
      try {
        await fs.mkdir(targetAbs)
      } catch (err) {
        if (fsErrorCode(err) === 'EEXIST') throw new WorkspaceError(`已存在同名文件或文件夹：${finalName}`, 'ALREADY_EXISTS')
        throw this.ioError(err, `无法创建文件夹：${finalName}`)
      }
    } else {
      const initial = input.initialContent === undefined ? '' : input.initialContent
      if (typeof initial !== 'string') throw new WorkspaceError('初始内容必须是文本。', 'INVALID_INPUT')
      const bytes = Buffer.byteLength(initial, 'utf8')
      if (bytes > MAX_FILE_BYTES) throw new WorkspaceError('初始内容过大（超过 2MB）。', 'TOO_LARGE')
      try {
        await fs.writeFile(targetAbs, initial, { encoding: 'utf8', flag: 'wx' })
      } catch (err) {
        if (fsErrorCode(err) === 'EEXIST') throw new WorkspaceError(`已存在同名文件或文件夹：${finalName}`, 'ALREADY_EXISTS')
        throw this.ioError(err, `无法创建文件：${finalName}`)
      }
    }
    const relPath = parentRel ? `${parentRel}/${finalName}` : finalName
    return { path: relPath, tree: await this.buildTree(rootReal, '', 0) }
  }

  /* -------------------------------- rename --------------------------------- */

  async renameEntry(root: string, relInput: string, newName: string): Promise<{ path: string; tree: TreeNode[] }> {
    const rootReal = await this.requireRoot(root)
    const rel = this.requireRelPath(relInput)
    const src = await this.resolveExisting(rootReal, rel)
    const parentRel = dirname(rel)
    const oldName = basename(rel)
    const clean = validateNewName(newName, false)

    let finalName = clean
    if (src.stat.isFile()) {
      const oldKind = fileKindFor(oldName)
      if (isEditableFileName(oldName)) {
        // Editable drafts keep the v0.3 rules: md/txt/markdown only, extension auto-completed to the old type.
        if (!isEditableFileName(clean)) {
          if (/\.[A-Za-z0-9]{1,8}$/.test(clean)) {
            throw new WorkspaceError('仅支持 .md、.markdown、.txt 文件。', 'UNSUPPORTED_TYPE')
          }
          const oldExt = oldName.includes('.') ? oldName.slice(oldName.lastIndexOf('.')) : '.md'
          finalName = `${clean}${isEditableFileName(`x${oldExt}`) ? oldExt : '.md'}`
        }
      } else {
        // Read-only assets may be renamed too, but must keep their original format family so the
        // viewer / extractor stays in sync with the bytes on disk.
        const cleanKind = fileKindFor(clean)
        if (cleanKind) {
          if (cleanKind !== oldKind) {
            throw new WorkspaceError('重命名时请保留原文件类型（原扩展名）。', 'UNSUPPORTED_TYPE')
          }
        } else if (/\.[A-Za-z0-9]{1,8}$/.test(clean)) {
          throw new WorkspaceError('重命名时请保留原文件类型（原扩展名）。', 'UNSUPPORTED_TYPE')
        } else if (oldKind) {
          const oldExt = oldName.slice(oldName.lastIndexOf('.'))
          finalName = `${clean}${oldExt}`
        }
      }
    } else if (!src.stat.isDirectory()) {
      throw new WorkspaceError('仅支持重命名文件或文件夹。', 'UNSUPPORTED_TYPE')
    }

    if (finalName === oldName) return { path: rel, tree: await this.buildTree(rootReal, '', 0) }
    const srcParentReal = path.dirname(src.real)
    this.assertInside(rootReal, srcParentReal, rel, true)
    const targetAbs = path.join(srcParentReal, finalName)
    this.assertInside(rootReal, targetAbs, rel, true)

    let targetExists = false
    try {
      await fs.lstat(targetAbs)
      targetExists = true
    } catch (err) {
      if (!isNotFound(err)) throw this.ioError(err, `无法访问目标：${finalName}`)
    }
    if (targetExists) {
      // Case-only rename of the same entry (common on Windows / macOS) is allowed.
      let same = false
      try {
        const targetReal = await fs.realpath(targetAbs)
        same =
          targetReal === src.real ||
          (process.platform === 'win32' && targetReal.toLowerCase() === src.real.toLowerCase())
      } catch {
        same = false
      }
      if (!same) throw new WorkspaceError(`目标名称已存在：${finalName}`, 'ALREADY_EXISTS')
    }
    try {
      await fs.rename(src.real, targetAbs)
    } catch (err) {
      throw this.ioError(err, `重命名失败：${rel}`)
    }
    const newRel = parentRel ? `${parentRel}/${finalName}` : finalName
    return { path: newRel, tree: await this.buildTree(rootReal, '', 0) }
  }

  /* ---------------------------------- move --------------------------------- */

  /**
   * Move a file or folder into another workspace folder. `targetDirInput` uses
   * the same workspace-relative form as every other path; `''` (or `.`) means
   * the workspace root. Invalid or unsafe moves throw a WorkspaceError.
   */
  async moveEntry(root: string, relInput: string, targetDirInput: string): Promise<{ path: string; tree: TreeNode[] }> {
    const rootReal = await this.requireRoot(root)
    const rel = this.requireRelPath(relInput)
    const src = await this.resolveExisting(rootReal, rel)
    if (typeof targetDirInput !== 'string') throw new WorkspaceError('目标文件夹必须是文本。', 'INVALID_INPUT')
    if (targetDirInput.includes('\u0000')) throw new WorkspaceError('目标文件夹路径无效。', 'INVALID_PATH')

    const parentRel = dirname(rel)
    const entryName = basename(rel)
    const cleanTarget = targetDirInput.trim().replace(/\\/g, '/').replace(/\/+$/, '')
    let targetDirRel = ''
    if (cleanTarget !== '' && cleanTarget !== '.') {
      targetDirRel = this.requireRelPath(cleanTarget, '目标文件夹')
    }
    const sameDirLexically = targetDirRel === parentRel

    if (src.stat.isDirectory()) {
      const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
      const relNorm = fold(rel)
      const targetNorm = fold(targetDirRel)
      if (targetNorm === relNorm || targetNorm.startsWith(`${relNorm}/`)) {
        throw new WorkspaceError('不能把文件夹移动到它自身或它的子文件夹中。', 'INVALID_INPUT')
      }
    }

    const targetDirReal =
      targetDirRel === '' ? rootReal : await this.resolveExistingDir(rootReal, targetDirRel, '目标文件夹')
    const srcParentReal = path.dirname(src.real)
    const foldPath = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
    if (sameDirLexically || foldPath(targetDirReal) === foldPath(srcParentReal)) {
      return { path: rel, tree: await this.buildTree(rootReal, '', 0) }
    }

    const destRel = targetDirRel ? `${targetDirRel}/${entryName}` : entryName
    const destAbs = path.join(targetDirReal, entryName)
    this.assertInside(rootReal, destAbs, destRel, true)

    let exists = false
    try {
      await fs.lstat(destAbs)
      exists = true
    } catch (err) {
      if (!isNotFound(err)) throw this.ioError(err, `无法访问目标位置：${destRel}`)
    }
    if (exists) throw new WorkspaceError(`目标位置已存在同名项目：${destRel}`, 'ALREADY_EXISTS')

    try {
      await fs.rename(src.real, destAbs)
    } catch (err) {
      throw this.ioError(err, `移动失败：${rel}`)
    }
    return { path: destRel, tree: await this.buildTree(rootReal, '', 0) }
  }

  /* --------------------------------- remove -------------------------------- */

  async removeEntry(root: string, relInput: string): Promise<{ tree: TreeNode[] }> {
    const rootReal = await this.requireRoot(root)
    const rel = this.requireRelPath(relInput)
    const src = await this.resolveExisting(rootReal, rel)
    try {
      if (this.trashItem) {
        await this.trashItem(src.real)
      } else {
        await removePathRecursive(src.real)
      }
    } catch (err) {
      throw this.ioError(err, `删除失败：${rel}`)
    }
    return { tree: await this.buildTree(rootReal, '', 0) }
  }

  /**
   * Resolve a workspace-relative entry to a real path that is safe to reveal in the
   * operating system's file manager. Absolute paths, `..` traversal and symlink
   * escapes are rejected by the same guards used for read/write.
   */
  async resolveRevealTarget(root: string, relInput: string): Promise<string> {
    const rootReal = await this.requireRoot(root)
    const rel = this.requireRelPath(relInput, '文件路径')
    const target = await this.resolveExisting(rootReal, rel)
    return target.real
  }

  /* --------------------------------- search -------------------------------- */

  async search(root: string, query: string): Promise<SearchHit[]> {
    if (typeof query !== 'string') throw new WorkspaceError('搜索关键词必须是文本。', 'INVALID_INPUT')
    const needle = query.trim()
    if (!needle) return []
    const rootReal = await this.requireRoot(root)
    let matcher: RegExp
    try {
      matcher = new RegExp(escapeRegExp(needle), 'gi')
    } catch {
      return []
    }
    const hits: SearchHit[] = []
    const visited = new Set<string>()

    const walk = async (absDir: string, relDir: string): Promise<void> => {
      if (hits.length >= MAX_SEARCH_HITS) return
      let entries: Dirent[]
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => compareNames(a.name, b.name))
      for (const entry of entries) {
        if (hits.length >= MAX_SEARCH_HITS) return
        const name = entry.name
        if (name.startsWith('.')) continue
        if (entry.isSymbolicLink()) continue
        const rel = relDir ? `${relDir}/${name}` : name
        const full = path.join(absDir, name)
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(name)) continue
          await walk(full, rel)
        } else if (entry.isFile()) {
          if (!isReadableFileName(name) || !['markdown', 'text', 'code'].includes(fileKindFor(name) ?? '')) continue
          try {
            const st = await fs.stat(full)
            if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) continue
            const real = await fs.realpath(full)
            if (!this.isInside(rootReal, real) || visited.has(real)) continue
            visited.add(real)
            const content = await fs.readFile(real, 'utf8')
            const lines = content.split(/\r\n|\r|\n/)
            for (let lineNo = 0; lineNo < lines.length; lineNo += 1) {
              const line = lines[lineNo]
              if (!line) continue
              matcher.lastIndex = 0
              let match: RegExpExecArray | null
              while ((match = matcher.exec(line)) !== null) {
                if (match[0].length === 0) {
                  matcher.lastIndex += 1
                  continue
                }
                hits.push({
                  path: rel,
                  line: lineNo + 1,
                  column: match.index + 1,
                  preview: makePreview(line, match.index, match[0].length),
                  match: match[0]
                })
                if (hits.length >= MAX_SEARCH_HITS) return
                if (matcher.lastIndex <= match.index) matcher.lastIndex = match.index + 1
              }
            }
          } catch {
            /* skip unreadable / changed files */
          }
        }
      }
    }
    await walk(rootReal, '')
    return hits
  }

  /* --------------------------------- stats --------------------------------- */

  async getProjectInfo(root: string): Promise<ProjectInfo> {
    const rootReal = await this.requireRoot(root)
    return this.buildInfo(rootReal)
  }

  private async buildInfo(rootReal: string): Promise<ProjectInfo> {
    const stats: ProjectStats = { files: 0, folders: 0, words: 0, characters: 0 }
    const visited = new Set<string>()
    const walk = async (absDir: string): Promise<void> => {
      let entries: Dirent[]
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const name = entry.name
        if (name.startsWith('.')) continue
        if (entry.isSymbolicLink()) continue
        const full = path.join(absDir, name)
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(name)) continue
          stats.folders += 1
          await walk(full)
        } else if (entry.isFile()) {
          if (!isEditableFileName(name)) continue
          stats.files += 1
          try {
            const real = await fs.realpath(full)
            if (!this.isInside(rootReal, real) || visited.has(real)) continue
            visited.add(real)
            const st = await fs.stat(real)
            if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) continue
            const text = await fs.readFile(real, 'utf8')
            stats.words += countWords(text)
            stats.characters += countCharacters(text)
          } catch {
            /* skip unreadable files */
          }
        }
      }
    }
    await walk(rootReal)
    return {
      root: rootReal,
      name: path.basename(rootReal) || rootReal,
      stats
    }
  }
}

/**
 * Remove a file or directory tree using lstat/unlink/rmdir recursion.
 * Used only when no trash integration is injected; failures propagate as
 * readable I/O errors from the caller.
 */
async function removePathRecursive(target: string): Promise<void> {
  const st = await fs.lstat(target)
  if (st.isDirectory()) {
    const entries = await fs.readdir(target)
    for (const entry of entries) {
      await removePathRecursive(path.join(target, entry))
    }
    await fs.rmdir(target)
  } else {
    await fs.unlink(target)
  }
}
