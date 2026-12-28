import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  fileKindFor,
  isAllowedFileName,
  normalizeMarkdownName,
  sanitizeNewName,
  sanitizeRelativePath
} from '@shared/paths'
import type {
  AgentChatInput,
  AgentEvent,
  ChatSession,
  FileProposal,
  SettingsPatch,
  ToolActivity
} from '@shared/types'
import {
  AgentError,
  AgentService,
  applyToolCallDeltas,
  buildSystemPrompt,
  formatEditorContextBlock,
  matchesFindPattern,
  parseSseChunk,
  streamOpenAIChat,
  type StreamedToolCall,
  type StreamUsage
} from '@main/agent'
import { ensureSampleWorkspace, SAMPLE_FILES, sampleWorkspaceRoot } from '@main/sample'
import { noopCipher, RecentStore, SessionStore, SettingsStore, type SecretCipher } from '@main/storage'
import { MAX_FILE_BYTES, normalizeProposalPath, WorkspaceError, WorkspaceService } from '@main/workspace'

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                   */
/* -------------------------------------------------------------------------- */

const tempDirs: string[] = []

function makeTempDir(prefix = 'worldloom-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Portable recursive delete that tolerates Windows transient locks (no fs.rmSync). */
function removeTree(target: string): void {
  try {
    const st = fs.lstatSync(target)
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(target)) removeTree(path.join(target, entry))
      fs.rmdirSync(target)
    } else {
      fs.unlinkSync(target)
    }
  } catch {
    try {
      fs.unlinkSync(target)
    } catch {
      /* best effort */
    }
  }
}

function writeFileDeep(root: string, rel: string, content: string): void {
  const abs = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf8')
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop() as string
    removeTree(dir)
  }
})

/** Reversible in-memory cipher standing in for Electron safeStorage. */
const fakeCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (plainText: string) => Buffer.from(`enc:${plainText}`, 'utf8').toString('base64'),
  decrypt: (cipherText: string) => {
    const decoded = Buffer.from(cipherText, 'base64').toString('utf8')
    if (!decoded.startsWith('enc:')) throw new Error('cannot decrypt')
    return decoded.slice(4)
  }
}

function makeSession(id: string, updatedAt: string, title = '会话'): ChatSession {
  return {
    id,
    title,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    messages: [
      { id: 'm1', role: 'user', content: '你好', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'm2', role: 'assistant', content: '你好，我是协作者。', createdAt: '2026-01-01T00:00:01.000Z' }
    ]
  }
}

function sseOf(payloads: Array<Record<string, unknown> | string>): string {
  const list = [...payloads]
  if (!list.some((p) => p === '[DONE]')) list.push('[DONE]')
  return list.map((p) => `data: ${typeof p === 'string' ? p : JSON.stringify(p)}\n\n`).join('')
}

function textSse(text: string, usage: Record<string, number> = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }): string {
  return sseOf([
    { choices: [{ index: 0, delta: { role: 'assistant', content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage }
  ])
}

function toolSse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  usage: Record<string, number> = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
): string {
  return sseOf([
    {
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: null,
            tool_calls: calls.map((c, i) => ({
              index: i,
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: JSON.stringify(c.args) }
            }))
          }
        }
      ]
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage }
  ])
}

function streamResponse(chunks: string[], status = 200, contentType = 'text/event-stream'): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    }
  })
  return new Response(stream, { status, headers: { 'content-type': contentType } })
}

function sseResponse(text: string): Response {
  return streamResponse([text])
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface CapturedRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: any
}

type FetchHandler = (req: CapturedRequest) => Response | Promise<Response>

function makeFetch(handlers: Array<FetchHandler | Response>): { fetchImpl: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {}
    const rawHeaders = init?.headers
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
    } else if (Array.isArray(rawHeaders)) {
      for (const pair of rawHeaders) headers[String(pair[0]).toLowerCase()] = String(pair[1])
    } else if (rawHeaders) {
      for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = String(value)
    }
    let body: any = null
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    const req: CapturedRequest = { url: String(input), method: init?.method ?? 'GET', headers, body }
    requests.push(req)
    const next = handlers.shift()
    if (!next) throw new Error('makeFetch: unexpected extra request')
    return typeof next === 'function' ? next(req) : next
  }) as unknown as typeof fetch
  return { fetchImpl, requests }
}

function makeStore(dataDir: string, opts: { key?: string | null; baseUrl?: string; cipher?: SecretCipher } = {}): SettingsStore {
  const store = new SettingsStore({ dataDir, cipher: opts.cipher ?? fakeCipher })
  const agent: NonNullable<SettingsPatch['agent']> = {}
  if (opts.key !== undefined) agent.apiKey = opts.key
  if (opts.baseUrl !== undefined) agent.baseUrl = opts.baseUrl
  if (Object.keys(agent).length > 0) store.applyPatch({ agent })
  return store
}

async function runChat(
  agent: AgentService,
  input: AgentChatInput
): Promise<{ result: { content: string; aborted?: boolean }; events: AgentEvent[] }> {
  const events: AgentEvent[] = []
  const result = await agent.chat(input, (event) => events.push(event))
  return { result, events }
}

function toolEventsOf(events: AgentEvent[]): ToolActivity[] {
  const list: ToolActivity[] = []
  for (const e of events) if (e.type === 'tool') list.push(e.activity)
  return list
}

function proposalsOf(events: AgentEvent[]): FileProposal[] {
  const list: FileProposal[] = []
  for (const e of events) if (e.type === 'proposal') list.push(e.proposal)
  return list
}

/* -------------------------------------------------------------------------- */
/*  1. Path safety                                                            */
/* -------------------------------------------------------------------------- */

describe('path safety (shared/paths + normalizeProposalPath)', () => {
  it('accepts normal relative workspace paths and normalizes separators', () => {
    expect(sanitizeRelativePath('00-世界观总览.md')).toBe('00-世界观总览.md')
    expect(sanitizeRelativePath('01-地理/雾海群岛.md')).toBe('01-地理/雾海群岛.md')
    expect(sanitizeRelativePath('01-地理\\雾海群岛.md')).toBe('01-地理/雾海群岛.md')
    expect(sanitizeRelativePath('./a.md')).toBe('a.md')
    expect(sanitizeRelativePath('a//b/./c.md')).toBe('a/b/c.md')
    expect(sanitizeRelativePath('  deep/dir/notes.txt  ')).toBe('deep/dir/notes.txt')
  })

  it('rejects traversal, absolute paths, drive paths, NUL and illegal characters', () => {
    expect(sanitizeRelativePath('../secret.md')).toBeNull()
    expect(sanitizeRelativePath('a/../../b.md')).toBeNull()
    expect(sanitizeRelativePath('a/./../b.md')).toBeNull()
    expect(sanitizeRelativePath('/etc/passwd')).toBeNull()
    expect(sanitizeRelativePath('C:\\Windows\\win.ini')).toBeNull()
    expect(sanitizeRelativePath('C:/temp/a.md')).toBeNull()
    expect(sanitizeRelativePath('a\u0000b.md')).toBeNull()
    expect(sanitizeRelativePath('a<b>.md')).toBeNull()
    expect(sanitizeRelativePath('a|b.md')).toBeNull()
    expect(sanitizeRelativePath('')).toBeNull()
    expect(sanitizeRelativePath('   ')).toBeNull()
    expect(sanitizeRelativePath('.')).toBeNull()
    expect(sanitizeRelativePath('/')).toBeNull()
  })

  it('validates editable vs readable extensions and entry names', () => {
    expect(isAllowedFileName('a.md')).toBe(true)
    expect(isAllowedFileName('README.MARKDOWN')).toBe(true)
    expect(isAllowedFileName('notes.txt')).toBe(true)
    expect(isAllowedFileName('image.png')).toBe(false)
    expect(isAllowedFileName('noext')).toBe(false)
    expect(isAllowedFileName('a.md.exe')).toBe(false)

    expect(fileKindFor('x.md')).toBe('markdown')
    expect(fileKindFor('x.markdown')).toBe('markdown')
    expect(fileKindFor('x.txt')).toBe('text')
    expect(fileKindFor('x.json')).toBe('code')
    expect(fileKindFor('x.docx')).toBe('document')
    expect(fileKindFor('x.pdf')).toBe('pdf')
    expect(fileKindFor('x.png')).toBe('image')
    expect(fileKindFor('x.exe')).toBeNull()

    expect(sanitizeNewName('林栖.md')).toBe('林栖.md')
    expect(sanitizeNewName('  人物  ')).toBe('人物')
    expect(sanitizeNewName('')).toBeNull()
    expect(sanitizeNewName('.')).toBeNull()
    expect(sanitizeNewName('..')).toBeNull()
    expect(sanitizeNewName('a/b')).toBeNull()
    expect(sanitizeNewName('a:b')).toBeNull()
    expect(sanitizeNewName('a?b')).toBeNull()
    expect(sanitizeNewName('trailing.')).toBeNull()
    expect(sanitizeNewName('trailing ')).toBe('trailing')

    expect(normalizeMarkdownName('林栖')).toBe('林栖.md')
    expect(normalizeMarkdownName('林栖.md')).toBe('林栖.md')
    expect(normalizeMarkdownName('   ')).toBe('未命名.md')
  })

  it('normalizes agent-proposed paths and auto-appends .md when there is no extension', () => {
    expect(normalizeProposalPath('03-人物/林栖')).toBe('03-人物/林栖.md')
    expect(normalizeProposalPath('README')).toBe('README.md')
    expect(normalizeProposalPath('03-人物\\林栖')).toBe('03-人物/林栖.md')
    expect(normalizeProposalPath('./notes.txt')).toBe('notes.txt')
    expect(normalizeProposalPath('a/b.markdown')).toBe('a/b.markdown')
  })

  it('rejects unsafe or unsupported proposed paths', () => {
    const expectCode = (input: string, code: string): void => {
      try {
        normalizeProposalPath(input)
        throw new Error(`expected failure for ${JSON.stringify(input)}`)
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceError)
        expect((err as WorkspaceError).code).toBe(code)
      }
    }
    expectCode('../outside', 'INVALID_PATH')
    expectCode('a/../../b.md', 'INVALID_PATH')
    expectCode('/abs/file.md', 'INVALID_PATH')
    expectCode('C:\\temp\\a.md', 'INVALID_PATH')
    expectCode('', 'INVALID_PATH')
    expectCode('scripts/run.exe', 'UNSUPPORTED_TYPE')
    expectCode('data.json', 'UNSUPPORTED_TYPE')
    expectCode('con', 'INVALID_PATH')
    expectCode('a\u0000b.md', 'INVALID_PATH')
  })
})

/* -------------------------------------------------------------------------- */
/*  2. WorkspaceService                                                       */
/* -------------------------------------------------------------------------- */

describe('WorkspaceService', () => {
  it('opens existing folders, updates recents, and rejects missing paths / files', async () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    const recent = new RecentStore({ dataDir })
    const ws = new WorkspaceService({ recent })

    const info = await ws.open(root)
    expect(info.root).toBe(fs.realpathSync.native(root))
    expect(info.name).toBe('workspace')
    expect(info.stats).toEqual({ files: 0, folders: 0, words: 0, characters: 0 })
    expect(recent.list()).toHaveLength(1)
    expect(recent.list()[0].root).toBe(fs.realpathSync.native(root))

    // opening again does not duplicate the recent entry
    await ws.open(root)
    expect(recent.list()).toHaveLength(1)

    await expect(ws.open(path.join(tmp, 'does-not-exist'))).rejects.toThrow('工作区目录不存在')
    const filePath = path.join(tmp, 'not-a-dir.txt')
    fs.writeFileSync(filePath, 'x', 'utf8')
    await expect(ws.open(filePath)).rejects.toThrow('工作区路径不是文件夹')
    await expect(ws.open('   ')).rejects.toThrow('工作区路径不能为空')
  })

  it('builds a stable tree with readable formats, ignoring dot dirs, node_modules and .git', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'ws')
    writeFileDeep(root, 'z.md', '# z')
    writeFileDeep(root, 'a.md', '# a')
    writeFileDeep(root, 'm.txt', 'm')
    writeFileDeep(root, 'ignored.json', '{}')
    writeFileDeep(root, 'image.png', 'not an image')
    writeFileDeep(root, 'b-folder/inner.markdown', 'inner')
    writeFileDeep(root, 'a-folder/deep/x.md', 'deep')
    writeFileDeep(root, '.hidden/secret.md', 'secret')
    writeFileDeep(root, '.git/HEAD', 'ref')
    writeFileDeep(root, 'node_modules/pkg/README.md', 'pkg')
    const ws = new WorkspaceService()

    const tree = await ws.getTree(root)
    expect(tree.map((n) => `${n.type}:${n.name}`)).toEqual([
      'folder:a-folder',
      'folder:b-folder',
      'file:a.md',
      'file:ignored.json',
      'file:image.png',
      'file:m.txt',
      'file:z.md'
    ])
    const aFolder = tree[0]
    expect(aFolder.path).toBe('a-folder')
    expect(aFolder.children?.map((n) => n.name)).toEqual(['deep'])
    expect(aFolder.children?.[0].path).toBe('a-folder/deep')
    const deepFile = aFolder.children?.[0].children?.[0]
    expect(deepFile).toMatchObject({ name: 'x.md', path: 'a-folder/deep/x.md', type: 'file', fileKind: 'markdown' })
    expect(deepFile?.size).toBe(4)
    expect(typeof deepFile?.mtime).toBe('number')
    const txt = tree.find((n) => n.name === 'm.txt')
    expect(txt?.fileKind).toBe('text')
    expect(tree.find((n) => n.name === 'ignored.json')?.fileKind).toBe('code')
    expect(tree.find((n) => n.name === 'image.png')?.fileKind).toBe('image')
    const json = JSON.stringify(tree)
    expect(json).not.toContain('.hidden')
    expect(json).not.toContain('node_modules')
    expect(json).not.toContain('.git')
  })

  it('creates entries safely (auto .md, no overwrite, extension and name validation)', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'ws')
    fs.mkdirSync(root)
    const ws = new WorkspaceService()

    const folder = await ws.createEntry({ root, parentPath: '', name: '03-人物', type: 'folder' })
    expect(folder.path).toBe('03-人物')
    expect(folder.tree.some((n) => n.type === 'folder' && n.name === '03-人物')).toBe(true)

    const file = await ws.createEntry({ root, parentPath: '03-人物', name: '林栖', type: 'file', initialContent: '# 林栖\n' })
    expect(file.path).toBe('03-人物/林栖.md')
    expect(fs.readFileSync(path.join(root, '03-人物', '林栖.md'), 'utf8')).toBe('# 林栖\n')

    // default initial content is an empty string
    const empty = await ws.createEntry({ root, parentPath: '', name: 'blank.txt', type: 'file' })
    expect(empty.path).toBe('blank.txt')
    expect(fs.readFileSync(path.join(root, 'blank.txt'), 'utf8')).toBe('')

    await expect(ws.createEntry({ root, parentPath: '03-人物', name: '林栖.md', type: 'file' })).rejects.toMatchObject({
      code: 'ALREADY_EXISTS'
    })
    await expect(ws.createEntry({ root, parentPath: '', name: '03-人物', type: 'folder' })).rejects.toMatchObject({
      code: 'ALREADY_EXISTS'
    })
    await expect(ws.createEntry({ root, parentPath: '', name: 'malware.exe', type: 'file' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_TYPE'
    })
    await expect(ws.createEntry({ root, parentPath: '', name: '../escape.md', type: 'file' })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(ws.createEntry({ root, parentPath: '../', name: 'x.md', type: 'file' })).rejects.toMatchObject({
      code: 'INVALID_PATH'
    })
    await expect(ws.createEntry({ root, parentPath: 'missing-dir', name: 'x.md', type: 'file' })).rejects.toMatchObject({
      code: 'NOT_FOUND'
    })

    // nested parent auto-created by writeFile with expectedMtime null
    const result = await ws.writeFile(root, 'deep/nested/new.md', '新文件', null)
    expect(result.ok).toBe(true)
    expect(result.file?.content).toBe('新文件')
    expect(fs.readFileSync(path.join(root, 'deep', 'nested', 'new.md'), 'utf8')).toBe('新文件')
  })

  it('writes with mtime conflict detection: number = must match, null = must not exist, undefined = force', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'ws')
    fs.mkdirSync(root)
    const ws = new WorkspaceService()

    // null → only allowed when the file does not exist
    const created = await ws.writeFile(root, '01-人物/林栖.md', '版本一', null)
    expect(created.ok).toBe(true)
    expect(created.file?.path).toBe('01-人物/林栖.md')
    const existsConflict = await ws.writeFile(root, '01-人物/林栖.md', '版本二', null)
    expect(existsConflict.ok).toBe(false)
    expect(existsConflict.conflict).toBe(true)
    expect(existsConflict.current?.content).toBe('版本一')
    expect(fs.readFileSync(path.join(root, '01-人物', '林栖.md'), 'utf8')).toBe('版本一')

    const first = await ws.readFile(root, '01-人物/林栖.md')
    await new Promise((resolve) => setTimeout(resolve, 30))

    // matching mtime → succeeds
    const updated = await ws.writeFile(root, '01-人物/林栖.md', '版本二', first.mtime)
    expect(updated.ok).toBe(true)
    expect(updated.file?.content).toBe('版本二')
    expect(updated.conflict).toBeUndefined()
    expect(fs.readFileSync(path.join(root, '01-人物', '林栖.md'), 'utf8')).toBe('版本二')

    // stale mtime → conflict, file untouched
    const stale = await ws.writeFile(root, '01-人物/林栖.md', '版本三', first.mtime)
    expect(stale.ok).toBe(false)
    expect(stale.conflict).toBe(true)
    expect(stale.current?.content).toBe('版本二')
    expect(fs.readFileSync(path.join(root, '01-人物', '林栖.md'), 'utf8')).toBe('版本二')

    // omitted mtime → force overwrite without checking
    const forced = await ws.writeFile(root, '01-人物/林栖.md', '版本四', undefined)
    expect(forced.ok).toBe(true)
    expect(forced.file?.content).toBe('版本四')
    expect((await ws.readFile(root, '01-人物/林栖.md')).content).toBe('版本四')

    // expected existing revision, but the file disappeared outside the app → conflict, never silently recreate it
    const lastMtime = forced.file?.mtime as number
    fs.unlinkSync(path.join(root, '01-人物', '林栖.md'))
    const recreated = await ws.writeFile(root, '01-人物/林栖.md', '版本五', lastMtime)
    expect(recreated.ok).toBe(false)
    expect(recreated.conflict).toBe(true)
    expect(recreated.current).toBeUndefined()
    expect(fs.existsSync(path.join(root, '01-人物', '林栖.md'))).toBe(false)
    // an explicit "expect new file" request may still create it again
    const brandNew = await ws.writeFile(root, '01-人物/林栖.md', '版本五', null)
    expect(brandNew.ok).toBe(true)
    expect(brandNew.file?.content).toBe('版本五')

    // revealing follows the same workspace-relative containment rules
    const revealInside = await ws.resolveRevealTarget(root, '01-人物/林栖.md')
    expect(revealInside).toBe(fs.realpathSync.native(path.join(root, '01-人物', '林栖.md')))
    await expect(ws.resolveRevealTarget(root, '../outside.md')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(ws.resolveRevealTarget(root, path.join(tmp, 'elsewhere.md'))).rejects.toMatchObject({
      code: 'INVALID_PATH'
    })
    await expect(ws.resolveRevealTarget(root, '01-人物/不存在.md')).rejects.toMatchObject({ code: 'NOT_FOUND' })

    // validation / size errors throw readable WorkspaceError
    await expect(ws.writeFile(root, 'bad.exe', 'x')).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' })
    await expect(ws.writeFile(root, '../escape.md', 'x')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(ws.writeFile(root, 'big.md', 'a'.repeat(MAX_FILE_BYTES + 1))).rejects.toMatchObject({ code: 'TOO_LARGE' })
    // a folder whose name looks like a markdown file: write attempts fail cleanly
    fs.mkdirSync(path.join(root, 'folder.md'))
    await expect(ws.writeFile(root, 'folder.md', 'x')).rejects.toMatchObject({ code: 'NOT_A_FILE' })
    // a real folder has no supported extension and is rejected by type
    await expect(ws.writeFile(root, '01-人物', 'x')).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' })
  })

  it('reads UTF-8 and code files, and rejects missing / unsupported / unsafe paths', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'ws')
    writeFileDeep(root, '目录/中文.md', '第一行\n第二行 🌊\n')
    const ws = new WorkspaceService()

    const file = await ws.readFile(root, '目录/中文.md')
    expect(file.path).toBe('目录/中文.md')
    expect(file.content).toBe('第一行\n第二行 🌊\n')
    expect(file.size).toBe(Buffer.byteLength(file.content, 'utf8'))
    expect(typeof file.mtime).toBe('number')

    await expect(ws.readFile(root, 'missing.md')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(ws.readFile(root, '目录')).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' })
    fs.mkdirSync(path.join(root, 'sub.md'))
    await expect(ws.readFile(root, 'sub.md')).rejects.toMatchObject({ code: 'NOT_A_FILE' })
    fs.writeFileSync(path.join(root, 'data.json'), '{}', 'utf8')
    const json = await ws.readFile(root, 'data.json')
    expect(json).toMatchObject({ path: 'data.json', content: '{}', fileKind: 'code', readOnly: true })
    fs.writeFileSync(path.join(root, 'archive.exe'), 'MZ', 'utf8')
    await expect(ws.readFile(root, 'archive.exe')).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' })
    await expect(ws.readFile(root, '../outside.md')).rejects.toMatchObject({ code: 'INVALID_PATH' })
  })

  it('renames files and folders and refuses overwrites or unsafe names', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'ws')
    writeFileDeep(root, '03-人物/林栖.md', '# 林栖')
    writeFileDeep(root, '03-人物/other.md', '# 其他')
    writeFileDeep(root, 'top.md', 'top')
    const ws = new WorkspaceService()

    const renamed = await ws.renameEntry(root, '03-人物/林栖.md', '林栖传')
    expect(renamed.path).toBe('03-人物/林栖传.md')
    expect(fs.existsSync(path.join(root, '03-人物', '林栖传.md'))).toBe(true)
    expect(fs.existsSync(path.join(root, '03-人物', '林栖.md'))).toBe(false)
    expect(renamed.tree.some((n) => n.name === '03-人物')).toBe(true)

    await expect(ws.renameEntry(root, '03-人物/林栖传.md', 'other.md')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    // case-insensitive filesystem: an existing .md target also counts as occupied
    writeFileDeep(root, '03-人物/Other.md', '# 另一个')
    await expect(ws.renameEntry(root, '03-人物/林栖传.md', 'Other.md')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    await expect(ws.renameEntry(root, '03-人物/林栖传.md', '../evil.md')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(ws.renameEntry(root, '03-人物/林栖传.md', 'evil.exe')).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' })
    await expect(ws.renameEntry(root, 'missing.md', 'x')).rejects.toMatchObject({ code: 'NOT_FOUND' })

    const renamedFolder = await ws.renameEntry(root, '03-人物', '03-角色')
    expect(renamedFolder.path).toBe('03-角色')
    expect(fs.existsSync(path.join(root, '03-角色', '林栖传.md'))).toBe(true)
    expect(fs.existsSync(path.join(root, '03-人物'))).toBe(false)
  })

  it('searches text/code case-insensitively with line/column/preview/match and a 200-hit cap', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'ws')
    writeFileDeep(root, 'a.md', '第一行\n林栖是织师。她听线。\nLin Qi 来自白盐滩')
    writeFileDeep(root, 'sub/b.txt', 'echo LIN QI here\nnothing else')
    writeFileDeep(root, 'data.json', '林栖 LIN QI')
    writeFileDeep(root, '.hidden/c.md', '林栖 LIN QI')
    writeFileDeep(root, 'many.txt', Array.from({ length: 250 }, () => 'zqxjk needle').join('\n'))
    const ws = new WorkspaceService()

    const cn = await ws.search(root, '林栖')
    expect(cn.map((hit) => hit.path)).toEqual(['a.md', 'data.json'])
    expect(cn[0]).toMatchObject({ path: 'a.md', line: 2, column: 1, match: '林栖' })
    expect(cn[0].preview).toContain('林栖是织师')

    const lower = await ws.search(root, 'lin qi')
    expect(lower.map((h) => h.path).sort()).toEqual(['a.md', 'data.json', 'sub/b.txt'])
    const second = lower.find((h) => h.path === 'sub/b.txt')
    expect(second).toMatchObject({ line: 1, column: 6, match: 'LIN QI' })

    const many = await ws.search(root, 'needle')
    expect(many).toHaveLength(200)
    expect(many.every((h) => h.path === 'many.txt')).toBe(true)

    expect(await ws.search(root, 'a+b[regex')).toEqual([])
    expect(await ws.search(root, '   ')).toEqual([])
    expect(await ws.search(root, '完全没有出现过的词')).toEqual([])
  })

  it('computes project stats (files/folders/words/characters) and ignores non-text entries', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'stats')
    writeFileDeep(root, 'a.md', 'hello world 你好')
    writeFileDeep(root, 'b.txt', 'foo bar')
    writeFileDeep(root, 'sub/c.md', 'baz')
    writeFileDeep(root, 'sub/data.json', '{"ignored": true, "words": "many many words"}')
    writeFileDeep(root, '.hidden/secret.md', 'secret words')
    writeFileDeep(root, 'node_modules/pkg/README.md', 'pkg words')
    const ws = new WorkspaceService()

    const info = await ws.getProjectInfo(root)
    expect(info.name).toBe('stats')
    expect(info.stats.files).toBe(3)
    expect(info.stats.folders).toBe(1)
    expect(info.stats.words).toBeGreaterThanOrEqual(5)
    expect(info.stats.characters).toBeGreaterThanOrEqual(20)

    const recent = new RecentStore({ dataDir: path.join(tmp, 'data') })
    const service = new WorkspaceService({ recent })
    const opened = await service.openProject(root)
    expect(opened.info.root).toBe(fs.realpathSync.native(root))
    expect(opened.tree.map((n) => n.name)).toEqual(['sub', 'a.md', 'b.txt'])
    expect(opened.recentProjects).toHaveLength(1)
    const refreshed = await service.refreshProject(root)
    expect(refreshed.tree).toHaveLength(3)
  })

  it('deletes files and folders through the injected trashItem, only inside the workspace', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'ws')
    fs.mkdirSync(root)
    const outside = path.join(tmp, 'outside.md')
    fs.writeFileSync(outside, 'keep me', 'utf8')
    const trashed: string[] = []
    const ws = new WorkspaceService({
      trashItem: async (absolutePath: string) => {
        trashed.push(absolutePath)
        removeTree(absolutePath)
      }
    })

    await ws.writeFile(root, '03-人物/林栖.md', '# 林栖', null)
    await ws.writeFile(root, '03-人物/other.md', '# 其他', null)
    await ws.writeFile(root, 'top.md', 'top', null)

    const removed = await ws.removeEntry(root, '03-人物/林栖.md')
    expect(trashed).toHaveLength(1)
    expect(trashed[0]).toBe(path.join(fs.realpathSync.native(root), '03-人物', '林栖.md'))
    expect(fs.existsSync(path.join(root, '03-人物', '林栖.md'))).toBe(false)
    expect(removed.tree.some((n) => n.name === '03-人物')).toBe(true)

    await expect(ws.removeEntry(root, '03-人物/林栖.md')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(ws.removeEntry(root, '../outside.md')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(ws.removeEntry(root, outside)).rejects.toMatchObject({ code: 'INVALID_PATH' })
    expect(fs.existsSync(outside)).toBe(true)

    // deleting a folder removes its subtree
    await ws.removeEntry(root, '03-人物')
    expect(fs.existsSync(path.join(root, '03-人物'))).toBe(false)
    expect(trashed).toHaveLength(2)
    const tree = await ws.getTree(root)
    expect(tree.map((n) => n.name)).toEqual(['top.md'])
  })
})

/* -------------------------------------------------------------------------- */
/*  3. SettingsStore / RecentStore                                            */
/* -------------------------------------------------------------------------- */

describe('SettingsStore', () => {
  it('starts with the documented defaults', () => {
    const dataDir = makeTempDir()
    const store = new SettingsStore({ dataDir })
    expect(store.getSettings()).toEqual({
      theme: 'system',
      agent: {
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        temperature: 0.7,
        hasApiKey: false,
        contextWindow: 65536,
        webSearchEnabled: true,
        visionEnabled: true
      },
      onboarding: { dismissed: false, workspace: false, write: false, model: false, chat: false, review: false }
    })
    expect(store.getAgentConfig()).toEqual({
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      temperature: 0.7,
      contextWindow: 65536,
      webSearchEnabled: true,
      visionEnabled: true,
      apiKey: null
    })
  })

  it('validates theme, clamps temperature to 0–2, normalizes baseUrl and trims model', () => {
    const dataDir = makeTempDir()
    const store = new SettingsStore({ dataDir })
    const first = store.applyPatch({ theme: 'dark', agent: { temperature: 5 } })
    expect(first.theme).toBe('dark')
    expect(first.agent.temperature).toBe(2)
    expect(store.applyPatch({ agent: { temperature: -3 } }).agent.temperature).toBe(0)
    expect(store.applyPatch({ agent: { temperature: 1.25 } }).agent.temperature).toBe(1.25)
    expect(store.applyPatch({ agent: { baseUrl: 'https://api.deepseek.com/' } }).agent.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(store.applyPatch({ agent: { baseUrl: 'https://example.com/v1/chat/completions' } }).agent.baseUrl).toBe(
      'https://example.com/v1'
    )
    expect(store.applyPatch({ agent: { model: '  deepseek-reasoner  ' } }).agent.model).toBe('deepseek-reasoner')
    expect(store.applyPatch({}).theme).toBe('dark')

    expect(() => store.applyPatch({ theme: 'neon' as never })).toThrow('主题设置无效')
    expect(() => store.applyPatch(null as never)).toThrow('设置内容格式无效')
    expect(() => store.applyPatch({ agent: { baseUrl: 'ftp://x' } })).toThrow('仅支持 http:// 或 https://')
    expect(() => store.applyPatch({ agent: { baseUrl: '' } })).not.toThrow()
    expect(store.getSettings().agent.baseUrl).toBe('https://api.deepseek.com')
    expect(() => store.applyPatch({ agent: { temperature: Number.NaN } })).toThrow('温度必须是')
    expect(() => store.applyPatch({ agent: { model: '   ' } })).toThrow('模型名称不能为空')
  })

  it('never writes the API key in plaintext when no cipher is available (memory-only key)', () => {
    const dataDir = makeTempDir()
    const store = new SettingsStore({ dataDir }) // noopCipher
    expect(store.getSettings().agent.hasApiKey).toBe(false)

    const settings = store.applyPatch({ theme: 'light', agent: { apiKey: 'sk-plaintext-secret-123' } })
    expect(settings.theme).toBe('light')
    expect(settings.agent.hasApiKey).toBe(false) // not persisted safely → not reported as stored

    // the key is available to the agent in this session only
    expect(store.getAgentConfig().apiKey).toBe('sk-plaintext-secret-123')
    expect(store.getWarning()).toContain('仅保存在本次会话内存中')

    // nothing secret on disk
    const raw = fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')
    expect(raw).not.toContain('sk-plaintext-secret-123')
    expect(raw).not.toContain('apiKeyEncrypted')

    // undefined keeps the key across unrelated patches
    store.applyPatch({ agent: { model: 'deepseek-reasoner' } })
    expect(store.getAgentConfig().apiKey).toBe('sk-plaintext-secret-123')

    // a new instance has no key (memory only)
    const reloaded = new SettingsStore({ dataDir })
    expect(reloaded.getAgentConfig().apiKey).toBeNull()
    expect(reloaded.getSettings().theme).toBe('light')

    // null clears the key
    store.applyPatch({ agent: { apiKey: null } })
    expect(store.getAgentConfig().apiKey).toBeNull()
    expect(store.getSettings().agent.hasApiKey).toBe(false)
  })

  it('encrypts the API key through the injected cipher and only exposes hasApiKey', () => {
    const dataDir = makeTempDir()
    const store = new SettingsStore({ dataDir, cipher: fakeCipher })
    const settings = store.applyPatch({ agent: { apiKey: 'sk-encrypted-secret-xyz' } })
    expect(settings.agent.hasApiKey).toBe(true)
    expect(JSON.stringify(settings)).not.toContain('sk-encrypted-secret-xyz')
    expect(Object.keys(settings.agent)).not.toContain('apiKey')

    const raw = fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')
    expect(raw).toContain('apiKeyEncrypted')
    expect(raw).not.toContain('sk-encrypted-secret-xyz')
    const persisted = JSON.parse(raw) as { agent: { apiKeyEncrypted: string } }
    expect(Buffer.from(persisted.agent.apiKeyEncrypted, 'base64').toString('utf8')).toBe('enc:sk-encrypted-secret-xyz')

    // survives a restart and decrypts through the cipher
    const reloaded = new SettingsStore({ dataDir, cipher: fakeCipher })
    expect(reloaded.getSettings().agent.hasApiKey).toBe(true)
    expect(reloaded.getAgentConfig().apiKey).toBe('sk-encrypted-secret-xyz')
    expect(reloaded.getWarning()).toBeNull()

    // undefined keeps, null clears
    reloaded.applyPatch({ agent: { model: 'other-model' } })
    expect(reloaded.getAgentConfig().apiKey).toBe('sk-encrypted-secret-xyz')
    reloaded.applyPatch({ agent: { apiKey: null } })
    expect(reloaded.getAgentConfig().apiKey).toBeNull()
    expect(reloaded.getSettings().agent.hasApiKey).toBe(false)
    const cleared = new SettingsStore({ dataDir, cipher: fakeCipher })
    expect(cleared.getAgentConfig().apiKey).toBeNull()

    // empty string also clears
    cleared.applyPatch({ agent: { apiKey: 'sk-again' } })
    expect(cleared.getSettings().agent.hasApiKey).toBe(true)
    cleared.applyPatch({ agent: { apiKey: '   ' } })
    expect(cleared.getAgentConfig().apiKey).toBeNull()
  })

  it('survives undecryptable ciphertext and surfaces a warning instead of crashing', () => {
    const dataDir = makeTempDir()
    const seed = new SettingsStore({ dataDir, cipher: fakeCipher })
    seed.applyPatch({ agent: { apiKey: 'sk-will-break' } })

    const brokenCipher: SecretCipher = {
      isAvailable: () => true,
      encrypt: fakeCipher.encrypt,
      decrypt: () => {
        throw new Error('boom')
      }
    }
    const store = new SettingsStore({ dataDir, cipher: brokenCipher })
    expect(store.getAgentConfig().apiKey).toBeNull()
    expect(store.getWarning()).toContain('无法解密')
  })

  it('does not crash on corrupt settings.json', () => {
    const dataDir = makeTempDir()
    fs.writeFileSync(path.join(dataDir, 'settings.json'), '{ this is not json', 'utf8')
    const store = new SettingsStore({ dataDir })
    expect(store.getSettings().theme).toBe('system')
    expect(store.getSettings().agent.model).toBe('deepseek-flash')
    // and it can still be written again
    expect(store.applyPatch({ theme: 'dark' }).theme).toBe('dark')
  })
})

describe('RecentStore', () => {
  it('keeps at most 8 projects, dedupes and moves re-opened projects to the top', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const recent = new RecentStore({ dataDir })
    const dirs = Array.from({ length: 10 }, (_, i) => {
      const dir = path.join(tmp, `proj-${i}`)
      fs.mkdirSync(dir)
      return fs.realpathSync(dir)
    })
    for (const dir of dirs) recent.add(dir)
    const list = recent.list()
    expect(list).toHaveLength(8)
    expect(list[0].root).toBe(dirs[9])
    expect(list.map((p) => p.root)).not.toContain(dirs[0])
    expect(list.map((p) => p.root)).not.toContain(dirs[1])
    expect(list[0].name).toBe('proj-9')
    expect(typeof list[0].lastOpenedAt).toBe('string')

    // re-adding an existing project moves it to the top without duplicating
    recent.add(dirs[5])
    const after = recent.list()
    expect(after).toHaveLength(8)
    expect(after[0].root).toBe(dirs[5])
    expect(after.filter((p) => p.root === dirs[5])).toHaveLength(1)

    // persisted across instances
    const reloaded = new RecentStore({ dataDir })
    expect(reloaded.list().map((p) => p.root)).toEqual(after.map((p) => p.root))

    // remove is idempotent
    expect(reloaded.remove(dirs[5]).map((p) => p.root)).not.toContain(dirs[5])
    expect(reloaded.remove(dirs[5])).toHaveLength(7)
    expect(reloaded.list()).toHaveLength(7)
  })
})

/* -------------------------------------------------------------------------- */
/*  4. SessionStore                                                           */
/* -------------------------------------------------------------------------- */

describe('SessionStore', () => {
  it('saves atomically, lists newest-first and removes idempotently', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const root = path.join(tmp, 'workspace')
    const otherRoot = path.join(tmp, 'other-workspace')
    fs.mkdirSync(root)
    fs.mkdirSync(otherRoot)
    const store = new SessionStore({ dataDir })

    expect(store.list(root)).toEqual([])

    store.save(root, makeSession('s-old', '2026-01-01T00:00:00.000Z', '旧会话'))
    store.save(root, makeSession('s-new', '2026-03-01T00:00:00.000Z', '新会话'))
    store.save(root, makeSession('s-mid', '2026-02-01T00:00:00.000Z', '中间会话'))
    store.save(otherRoot, makeSession('s-other', '2026-04-01T00:00:00.000Z', '别的项目'))

    const list = store.list(root)
    expect(list.map((s) => s.id)).toEqual(['s-new', 's-mid', 's-old'])
    expect(list[0].title).toBe('新会话')
    expect(store.list(otherRoot).map((s) => s.id)).toEqual(['s-other'])

    // session directory is keyed by sha1(root) and holds only json files (no temp leftovers)
    const dir = store.dirFor(root)
    expect(dir).toBe(path.join(dataDir, 'sessions', store.dirFor(root).split(path.sep).pop() as string))
    expect(dir).not.toBe(store.dirFor(otherRoot))
    const files = fs.readdirSync(dir)
    expect(files.sort()).toEqual(['s-mid.json', 's-new.json', 's-old.json'])
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 's-new.json'), 'utf8')) as ChatSession
    expect(raw.id).toBe('s-new')
    expect(raw.messages).toHaveLength(2)
    expect(raw.messages[0]).toEqual({ id: 'm1', role: 'user', content: '你好', createdAt: '2026-01-01T00:00:00.000Z' })

    // overwriting updates content in place
    store.save(root, makeSession('s-old', '2026-05-01T00:00:00.000Z', '已更新'))
    expect(store.list(root).map((s) => s.id)).toEqual(['s-old', 's-new', 's-mid'])
    expect(store.list(root)[0].title).toBe('已更新')

    // remove existing + remove again (idempotent)
    store.remove(root, 's-old')
    expect(store.list(root).map((s) => s.id)).toEqual(['s-new', 's-mid'])
    expect(() => store.remove(root, 's-old')).not.toThrow()
    expect(fs.existsSync(path.join(dir, 's-old.json'))).toBe(false)
    expect(store.list(root)).toHaveLength(2)

    // invalid ids never touch the filesystem
    expect(() => store.remove(root, '../s-new')).toThrow('会话 ID 无效')
    expect(() => store.remove(root, 'a/b')).toThrow('会话 ID 无效')
    expect(() => store.save(root, { ...makeSession('bad', '2026-01-01T00:00:00.000Z'), id: '../evil' })).toThrow(
      '会话数据格式无效'
    )
    expect(() => store.save(root, { ...makeSession('bad', '2026-01-01T00:00:00.000Z'), messages: null as never })).toThrow(
      '会话数据格式无效'
    )
  })

  it('fails safely when the workspace root does not exist (save/remove) and lists []', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const missingRoot = path.join(tmp, 'gone-workspace')
    const store = new SessionStore({ dataDir })

    expect(store.list(missingRoot)).toEqual([])
    expect(() => store.save(missingRoot, makeSession('s1', '2026-01-01T00:00:00.000Z'))).toThrow('工作区目录不存在')
    expect(() => store.remove(missingRoot, 's1')).toThrow('工作区目录不存在')

    // nothing was created for the missing workspace
    expect(fs.existsSync(path.join(dataDir, 'sessions'))).toBe(false)

    const fileAsRoot = path.join(tmp, 'file.txt')
    fs.writeFileSync(fileAsRoot, 'x', 'utf8')
    expect(() => store.save(fileAsRoot, makeSession('s1', '2026-01-01T00:00:00.000Z'))).toThrow('工作区路径不是文件夹')
  })
})

/* -------------------------------------------------------------------------- */
/*  5. SSE parsing & streaming                                                */
/* -------------------------------------------------------------------------- */

describe('parseSseChunk', () => {
  it('parses a complete event and leaves an incomplete tail as rest', () => {
    const first = parseSseChunk('data: {"a":1}\n\n')
    expect(first.events).toEqual([{ data: '{"a":1}' }])
    expect(first.rest).toBe('')

    const partial = parseSseChunk('data: {"choices":')
    expect(partial.events).toEqual([])
    expect(partial.rest).toBe('data: {"choices":')

    const completed = parseSseChunk(`${partial.rest}[{"delta":{"content":"你"}}]}\n\n`)
    expect(completed.events).toEqual([{ data: '{"choices":[{"delta":{"content":"你"}}]}' }])
    expect(completed.rest).toBe('')
  })

  it('handles multi-line data, CRLF, comments, event names, [DONE] and colon-containing payloads', () => {
    const multi = parseSseChunk('data: line1\ndata: line2\n\n')
    expect(multi.events).toEqual([{ data: 'line1\nline2' }])

    const crlf = parseSseChunk('data: {"x":1}\r\n\r\n')
    expect(crlf.events).toEqual([{ data: '{"x":1}' }])
    expect(crlf.rest).toBe('')

    const withComment = parseSseChunk(': keep-alive\n\nevent: message\ndata: {"x":1}\n\n')
    expect(withComment.events).toEqual([{ event: 'message', data: '{"x":1}' }])

    const noSpace = parseSseChunk('data:{"x":1}\n\n')
    expect(noSpace.events).toEqual([{ data: '{"x":1}' }])

    const url = parseSseChunk('data: {"url":"http://example.com:8080/a"}\n\n')
    expect(url.events).toEqual([{ data: '{"url":"http://example.com:8080/a"}' }])

    const done = parseSseChunk('data: [DONE]\n\n')
    expect(done.events).toEqual([{ data: '[DONE]' }])

    const blank = parseSseChunk('\n\n\n: ping\n\n')
    expect(blank.events).toEqual([])
    expect(blank.rest).toBe('')
  })

  it('does not throw on malformed blocks and keeps valid events around them', () => {
    const parsed = parseSseChunk('data: not-json\n\ndata: {"ok":true}\n\ndata:\n\n')
    expect(parsed.events).toEqual([{ data: 'not-json' }, { data: '{"ok":true}' }])
  })
})

describe('applyToolCallDeltas', () => {
  it('accumulates fragmented tool calls by index, interleaved and out of order', () => {
    const acc = new Map<number, StreamedToolCall>()
    applyToolCallDeltas(acc, [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '' } }])
    applyToolCallDeltas(acc, [{ index: 1, id: 'call_b', type: 'function', function: { name: 'list_files', arguments: '' } }])
    applyToolCallDeltas(acc, [{ index: 0, function: { arguments: '{"path":' } }])
    applyToolCallDeltas(acc, [{ index: 0, function: { arguments: '"a.md"}' } }])
    applyToolCallDeltas(acc, [{ index: 1, function: { arguments: '{}' } }])
    // repeated id and repeated full name fragments are tolerated
    applyToolCallDeltas(acc, [{ index: 0, id: 'call_a', function: { name: 'read_file', arguments: '' } }])

    const sorted = [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)
    expect(sorted).toEqual([
      { id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.md"}' } },
      { id: 'call_b', type: 'function', function: { name: 'list_files', arguments: '{}' } }
    ])
    expect(() => applyToolCallDeltas(acc, undefined)).not.toThrow()
  })
})

describe('streamOpenAIChat', () => {
  const baseOptions = {
    baseUrl: 'https://api.example.com',
    apiKey: 'sk-stream-test-key',
    model: 'deepseek-chat',
    temperature: 0.7,
    messages: [{ role: 'user' as const, content: '你好' }]
  }

  it('streams text and reasoning deltas, usage, finish_reason and stops at [DONE]', async () => {
    const chunks = [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"思',
      '考"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"你好"}}]}\n\ndata: {"choices":[{"index":0,"delta":{"cont',
      'ent":"，世界"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n',
      'data: [DONE]\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"不应出现"}}]}\n\n'
    ]
    const { fetchImpl, requests } = makeFetch([streamResponse(chunks)])
    const deltas: string[] = []
    const thinking: string[] = []
    const result = await streamOpenAIChat({
      ...baseOptions,
      fetchImpl,
      onDelta: (t) => deltas.push(t),
      onThinking: (t) => thinking.push(t)
    })

    expect(result.content).toBe('你好，世界')
    expect(result.reasoning).toBe('思考')
    expect(result.finishReason).toBe('stop')
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 })
    expect(result.toolCalls).toEqual([])
    expect(deltas).toEqual(['你好', '，世界'])
    expect(thinking).toEqual(['思考'])

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://api.example.com/v1/chat/completions')
    expect(requests[0].method).toBe('POST')
    expect(requests[0].headers.authorization).toBe('Bearer sk-stream-test-key')
    expect(requests[0].headers.accept).toBe('text/event-stream')
    expect(requests[0].body.model).toBe('deepseek-chat')
    expect(requests[0].body.stream).toBe(true)
    expect(requests[0].body.messages).toEqual([{ role: 'user', content: '你好' }])
    expect(requests[0].body.tools).toBeUndefined()
  })

  it('accumulates fragmented tool_calls across chunks', async () => {
    const part = (delta: Record<string, unknown>, finish?: string): string =>
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`
    const chunks = [
      part({
        role: 'assistant',
        content: null,
        tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '' } }]
      }),
      part({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'list_files', arguments: '' } }] }),
      part({ tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] }),
      part({ tool_calls: [{ index: 1, function: { arguments: '{}' } }] }),
      part({ tool_calls: [{ index: 0, function: { arguments: '"a.md"}' } }] }),
      part({}, 'tool_calls'),
      'data: [DONE]\n\n'
    ]
    const { fetchImpl, requests } = makeFetch([streamResponse(chunks)])
    const result = await streamOpenAIChat({ ...baseOptions, fetchImpl })

    expect(result.finishReason).toBe('tool_calls')
    expect(result.content).toBe('')
    expect(result.toolCalls).toEqual([
      { id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.md"}' } },
      { id: 'call_b', type: 'function', function: { name: 'list_files', arguments: '{}' } }
    ])
    // a tool call without any id still gets a usable fallback id
    expect(requests[0].body.stream_options).toEqual({ include_usage: true })
  })

  it('skips malformed SSE data blocks and tolerates a stream without [DONE]', async () => {
    const chunks = [
      'data: {broken json\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"仍然"}}]}\n\n',
      ': keep-alive\n\n',
      'data: {also broken\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"可用"}}]}\n\n'
    ]
    const { fetchImpl } = makeFetch([streamResponse(chunks)])
    const result = await streamOpenAIChat({ ...baseOptions, fetchImpl })
    expect(result.content).toBe('仍然可用')
    expect(result.finishReason).toBeNull()
  })

  it('supports non-streaming JSON responses (proxies that ignore stream:true)', async () => {
    const { fetchImpl } = makeFetch([
      jsonResponse({
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: '完整回答',
              reasoning_content: '推理',
              tool_calls: [{ id: 'call_x', type: 'function', function: { name: 'list_files', arguments: '{}' } }]
            }
          }
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }
      })
    ])
    const result = await streamOpenAIChat({ ...baseOptions, fetchImpl })
    expect(result.content).toBe('完整回答')
    expect(result.reasoning).toBe('推理')
    expect(result.finishReason).toBe('stop')
    expect(result.usage).toEqual({ promptTokens: 3, completionTokens: 4, totalTokens: 7 })
    expect(result.toolCalls).toEqual([{ id: 'call_x', type: 'function', function: { name: 'list_files', arguments: '{}' } }])
  })

  it('maps HTTP 401 / 429 / 500 to readable Chinese AgentErrors without leaking the key', async () => {
    const cases: Array<{ status: number; body: unknown; expected: string[] }> = [
      { status: 401, body: { error: { message: 'Authentication Fails' } }, expected: ['401', '密钥'] },
      { status: 429, body: { error: { message: 'Rate limit reached' } }, expected: ['429', '频繁'] },
      { status: 500, body: { error: { message: 'server exploded' } }, expected: ['500', '暂时不可用'] },
      { status: 404, body: 'Not Found', expected: ['404', 'Base URL'] },
      { status: 403, body: '', expected: ['403', '权限'] }
    ]
    for (const c of cases) {
      const { fetchImpl } = makeFetch([jsonResponse(c.body, c.status)])
      let caught: unknown = null
      try {
        await streamOpenAIChat({ ...baseOptions, fetchImpl })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AgentError)
      const error = caught as AgentError
      expect(error.code).toBe('http')
      expect(error.status).toBe(c.status)
      expect(error.message).not.toContain('sk-stream-test-key')
      for (const fragment of c.expected) expect(error.message).toContain(fragment)
    }
  })

  it('maps network failures and timeouts to readable errors', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    await expect(streamOpenAIChat({ ...baseOptions, fetchImpl: failing })).rejects.toMatchObject({ code: 'network' })
    try {
      await streamOpenAIChat({ ...baseOptions, fetchImpl: failing })
    } catch (err) {
      expect((err as Error).message).toContain('无法连接模型服务')
    }

    const hanging = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })) as unknown as typeof fetch
    let timedOut: unknown = null
    try {
      await streamOpenAIChat({ ...baseOptions, fetchImpl: hanging, connectTimeoutMs: 20 })
    } catch (err) {
      timedOut = err
    }
    expect(timedOut).toBeInstanceOf(AgentError)
    expect((timedOut as AgentError).code).toBe('timeout')
    expect((timedOut as AgentError).message).toContain('超时')
  })

  it('rejects with aborted for a pre-aborted signal and when aborted mid-stream', async () => {
    const controller = new AbortController()
    controller.abort()
    const { fetchImpl } = makeFetch([])
    await expect(streamOpenAIChat({ ...baseOptions, fetchImpl, signal: controller.signal })).rejects.toMatchObject({
      code: 'aborted'
    })

    const midController = new AbortController()
    const encoder = new TextEncoder()
    const abortableFetch = (async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(
            encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '部分' } }] })}\n\n`)
          )
          init?.signal?.addEventListener('abort', () => streamController.error(new Error('aborted')))
        }
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch

    const deltas: string[] = []
    let caught: unknown = null
    try {
      await streamOpenAIChat({
        ...baseOptions,
        fetchImpl: abortableFetch,
        signal: midController.signal,
        onDelta: (text) => {
          deltas.push(text)
          midController.abort()
        }
      })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AgentError)
    expect((caught as AgentError).code).toBe('aborted')
    expect(deltas).toEqual(['部分'])
  })

  it('treats an empty 200 stream as a protocol error', async () => {
    const { fetchImpl } = makeFetch([streamResponse([])])
    await expect(streamOpenAIChat({ ...baseOptions, fetchImpl })).rejects.toMatchObject({ code: 'protocol' })
  })
})

/* -------------------------------------------------------------------------- */
/*  6. AgentService (tools, proposals, abort, errors, testConnection)         */
/* -------------------------------------------------------------------------- */

const ORIGINAL_WORLD = '# 世界观\n雾海不是海。'
const SENTINEL = '(function(){ const x = "没有闭合的字符串'

interface AgentFixture {
  root: string
  dataDir: string
  workspace: WorkspaceService
  store: SettingsStore
  agent: AgentService
  requests: CapturedRequest[]
  setFetch: (handlers: Array<FetchHandler | Response>) => void
}

function createChatFixture(
  handlers: Array<FetchHandler | Response>,
  options: { key?: string | null; baseUrl?: string; serviceOptions?: Partial<ConstructorParameters<typeof AgentService>[0]> } = {}
): AgentFixture {
  const tmp = makeTempDir()
  const dataDir = path.join(tmp, 'data')
  const root = path.join(tmp, 'workspace')
  fs.mkdirSync(root, { recursive: true })
  writeFileDeep(root, '00-世界观总览.md', ORIGINAL_WORLD)
  writeFileDeep(root, '01-地理/雾海群岛.md', '# 雾海群岛\n沉钟礁在群岛最北。')
  const workspace = new WorkspaceService()
  const store =
    options.key === null && options.baseUrl === undefined
      ? new SettingsStore({ dataDir }) // noopCipher, no key at all
      : makeStore(dataDir, { key: options.key === undefined ? 'sk-test-key' : options.key, ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}) })
  const queue = [...handlers]
  const { fetchImpl, requests } = makeFetch(queue)
  let idCounter = 0
  const agent = new AgentService({
    store,
    workspace,
    fetchImpl,
    makeId: (prefix) => `${prefix}_${++idCounter}`,
    connectTimeoutMs: 2000,
    idleTimeoutMs: 2000,
    ...options.serviceOptions
  })
  return {
    root,
    dataDir,
    workspace,
    store,
    agent,
    requests,
    setFetch: (next) => {
      const replaced = makeFetch([...next])
      queue.length = 0
      for (const req of replaced.requests) requests.push(req)
      // rewire: AgentService captured the original fetchImpl; use a mutable proxy instead
      ;(agent as unknown as { fetchImpl: typeof fetch }).fetchImpl = replaced.fetchImpl
    }
  }
}

function chatInput(root: string, overrides: Partial<AgentChatInput> = {}): AgentChatInput {
  return { requestId: 'req-1', root, prompt: '请扩写世界观。', history: [], ...overrides }
}

describe('AgentService.chat', () => {
  it('runs read → propose_file → final answer with strict event ordering and an unsaved proposal', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse(
          [{ id: 'call_read', name: 'read_file', args: { path: '00-世界观总览.md' } }],
          { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
        )
      ),
      sseResponse(
        toolSse(
          [
            {
              id: 'call_prop',
              name: 'propose_file',
              args: {
                path: '00-世界观总览',
                mode: 'replace',
                content: '# 世界观·新\n雾海是一匹尚未织完的布。',
                summary: '扩写世界观开头',
                rationale: '让核心意象更具体'
              }
            }
          ],
          { prompt_tokens: 150, completion_tokens: 40, total_tokens: 190 }
        )
      ),
      sseResponse(textSse('我建议把开头的意象写得更具体，候选已生成，请确认。', { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 }))
    ])
    const { agent, root, workspace, requests } = fixture
    const { result, events } = await runChat(
      agent,
      chatInput(root, {
        requestId: 'req-flow',
        history: [
          { role: 'user', content: '之前的问题' },
          { role: 'assistant', content: '之前的回答' }
        ],
        contextFiles: ['00-世界观总览.md']
      })
    )

    // result & event order: start → (delta/thinking/tool/proposal)* → usage → done
    expect(result).toEqual({ content: '我建议把开头的意象写得更具体，候选已生成，请确认。' })
    expect(events[0]).toEqual({ type: 'start', requestId: 'req-flow' })
    expect(events[events.length - 1]).toMatchObject({
      type: 'done',
      requestId: 'req-flow',
      content: result.content,
      aborted: false
    })
    expect(events[events.length - 2]).toEqual({
      type: 'usage',
      requestId: 'req-flow',
      usage: expect.objectContaining({
        promptTokens: 450,
        completionTokens: 90,
        rounds: 3,
        toolCalls: 2
      })
    })
    expect(events.filter((e) => e.type === 'start')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'error')).toHaveLength(0)
    expect(events.every((e) => e.requestId === 'req-flow')).toBe(true)

    // tool activity: running → done pairs sharing the same id
    const tools = toolEventsOf(events)
    expect(tools.map((t) => `${t.status}:${t.name}:${t.id}`)).toEqual([
      'running:read_file:act_1',
      'done:read_file:act_1',
      'running:propose_file:act_2',
      'done:propose_file:act_2'
    ])
    expect(tools[0].label).toBe('读取文件')
    expect(tools[0].detail).toContain('00-世界观总览.md')
    expect(tools[1].detail).toContain('已读取')
    expect(tools[2].label).toBe('生成修改提案')
    expect(tools[3].detail).toBe('候选：00-世界观总览.md')

    // proposal payload
    const proposals = proposalsOf(events)
    expect(proposals).toHaveLength(1)
    const proposal = proposals[0]
    expect(proposal).toMatchObject({
      requestId: 'req-flow',
      path: '00-世界观总览.md', // extension auto-appended
      mode: 'replace',
      baseContent: ORIGINAL_WORLD,
      content: '# 世界观·新\n雾海是一匹尚未织完的布。',
      summary: '扩写世界观开头',
      rationale: '让核心意象更具体',
      status: 'pending'
    })
    expect(typeof proposal.baseMtime).toBe('number')
    expect(proposal.baseMtime).toBe((await workspace.readFile(root, '00-世界观总览.md')).mtime)
    expect(Number.isNaN(Date.parse(proposal.createdAt))).toBe(false)
    expect(proposal.id).toBeTruthy()

    // the proposal is emitted between the running and done tool events
    const proposalIndex = events.findIndex((e) => e.type === 'proposal')
    const toolIndexes = events.map((e, i) => (e.type === 'tool' ? i : -1)).filter((i) => i >= 0)
    expect(proposalIndex).toBeGreaterThan(toolIndexes[2])
    expect(proposalIndex).toBeLessThan(toolIndexes[3])

    // delta events reconstruct the final content
    const streamed = events
      .filter((e): e is Extract<AgentEvent, { type: 'delta' }> => e.type === 'delta')
      .map((e) => e.text)
      .join('')
    expect(streamed).toBe(result.content)

    // nothing was written to the workspace
    expect(fs.readFileSync(path.join(root, '00-世界观总览.md'), 'utf8')).toBe(ORIGINAL_WORLD)
    expect(fs.existsSync(path.join(root, '01-地理'))).toBe(true)

    // HTTP requests
    expect(requests).toHaveLength(3)
    for (const req of requests) {
      expect(req.url).toBe('https://api.deepseek.com/v1/chat/completions')
      expect(req.headers.authorization).toBe('Bearer sk-test-key')
      expect(req.body.model).toBe('deepseek-flash')
      expect(req.body.stream).toBe(true)
      expect(req.body.temperature).toBe(0.7)
      expect(req.body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
        'list_files',
        'read_file',
        'search_project',
        'find_files',
        'get_editor_context',
        'propose_file',
        'propose_edit',
        'web_search'
      ])
    }

    // first request: system prompt + history + context files + prompt
    const firstMessages = requests[0].body.messages as Array<{ role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string }>
    expect(firstMessages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(firstMessages[0].content).toContain('propose_file')
    expect(firstMessages[0].content).toContain('00-世界观总览.md')
    expect(firstMessages[1].content).toBe('之前的问题')
    expect(firstMessages[2].content).toBe('之前的回答')
    expect(firstMessages[3].content).toContain('<context_file path="00-世界观总览.md">')
    expect(firstMessages[3].content).toContain('雾海不是海。')
    expect(firstMessages[3].content).toContain('请扩写世界观。')

    // second request carries the assistant tool call + tool result (real file content)
    const secondMessages = requests[1].body.messages as typeof firstMessages
    expect(secondMessages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'tool'])
    expect(secondMessages[4].tool_calls).toHaveLength(1)
    expect(secondMessages[5].tool_call_id).toBe('call_read')
    expect(secondMessages[5].content).toContain('文件：00-世界观总览.md')
    expect(secondMessages[5].content).toContain('雾海不是海。')

    // third request: tool result tells the model the proposal awaits confirmation
    const thirdMessages = requests[2].body.messages as typeof firstMessages
    const lastTool = thirdMessages[thirdMessages.length - 1]
    expect(lastTool.role).toBe('tool')
    expect(lastTool.tool_call_id).toBe('call_prop')
    expect(lastTool.content).toContain('已生成候选提案')
    expect(lastTool.content).toContain('尚未保存')
    expect(lastTool.content).toContain('等待作者')

    expect(agent.activeRequests()).toEqual([])
  })

  it('builds append proposals from the existing content and treats append-on-missing as a new file', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse([
          {
            id: 'call_a1',
            name: 'propose_file',
            args: { path: '00-世界观总览.md', mode: 'append', content: '## 新增\n潮历以十九日为一潮。', summary: '追加潮历说明' }
          },
          {
            id: 'call_a2',
            name: 'propose_file',
            args: { path: '02-势力/织港行会', mode: 'append', content: '# 织港行会', summary: '新建行会文档' }
          }
        ])
      ),
      sseResponse(textSse('两个候选都已准备好。'))
    ])
    const { agent, root, requests } = fixture
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-append' }))
    expect(result.content).toBe('两个候选都已准备好。')
    expect(requests).toHaveLength(2)

    const proposals = proposalsOf(events)
    expect(proposals).toHaveLength(2)
    expect(proposals[0]).toMatchObject({
      path: '00-世界观总览.md',
      mode: 'append',
      baseContent: ORIGINAL_WORLD,
      content: `${ORIGINAL_WORLD}\n\n## 新增\n潮历以十九日为一潮。`
    })
    expect(typeof proposals[0].baseMtime).toBe('number')
    expect(proposals[0].rationale).toBeUndefined()
    expect(proposals[1]).toMatchObject({
      path: '02-势力/织港行会.md',
      mode: 'append',
      baseContent: '',
      baseMtime: null,
      content: '# 织港行会'
    })
    // proposals never touch the disk
    expect(fs.existsSync(path.join(root, '02-势力'))).toBe(false)
    expect(fs.readFileSync(path.join(root, '00-世界观总览.md'), 'utf8')).toBe(ORIGINAL_WORLD)

    // one usage event per turn, accumulated across tool rounds:
    // tool round (20/10) + final answer round (11/7) = 31/17
    const usage = events.find((e) => e.type === 'usage')
    expect(usage).toEqual({
      type: 'usage',
      requestId: 'req-append',
      usage: expect.objectContaining({
        promptTokens: 31,
        completionTokens: 17,
        rounds: 2,
        toolCalls: 2
      })
    })
  })

  it('allows any number of proposals in one turn (no per-turn proposal cap)', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse([
          { id: 'c1', name: 'propose_file', args: { path: 'a.md', mode: 'create', content: 'A', summary: '新建 A' } },
          { id: 'c2', name: 'propose_file', args: { path: 'b.md', mode: 'create', content: 'B', summary: '新建 B' } },
          { id: 'c3', name: 'propose_file', args: { path: 'c.md', mode: 'create', content: 'C', summary: '新建 C' } },
          { id: 'c4', name: 'propose_file', args: { path: 'd.md', mode: 'create', content: 'D', summary: '新建 D' } }
        ])
      ),
      sseResponse(textSse('四个候选都准备好了，等待你确认。'))
    ])
    const { agent, root, requests } = fixture
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-unlimited' }))

    expect(result.content).toBe('四个候选都准备好了，等待你确认。')
    expect(requests).toHaveLength(2)
    const proposals = proposalsOf(events)
    expect(proposals.map((p) => p.path)).toEqual(['a.md', 'b.md', 'c.md', 'd.md'])
    const finished = toolEventsOf(events).filter((t) => t.status !== 'running')
    expect(finished.map((t) => `${t.name}:${t.status}`)).toEqual([
      'propose_file:done',
      'propose_file:done',
      'propose_file:done',
      'propose_file:done'
    ])
    // proposals never touch the disk
    expect(fs.existsSync(path.join(root, 'a.md'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'd.md'))).toBe(false)
  })

  it('reports create-on-existing and replace-on-missing as tool errors without emitting proposals', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse([
          { id: 'c1', name: 'propose_file', args: { path: '00-世界观总览.md', mode: 'create', content: 'X', summary: '重复创建' } },
          { id: 'c2', name: 'propose_file', args: { path: '不存在.md', mode: 'replace', content: 'Y', summary: '替换不存在' } },
          { id: 'c3', name: 'propose_file', args: { path: 'bad.exe', mode: 'create', content: 'Z', summary: '非法扩展名' } },
          { id: 'c4', name: 'propose_file', args: { path: '../escape.md', mode: 'create', content: 'Z', summary: '越界路径' } },
          { id: 'c5', name: 'propose_file', args: { path: 'ok.md', mode: 'create', content: 'Z', summary: '' } }
        ])
      ),
      sseResponse(textSse('这些修改暂时无法生成候选。'))
    ])
    const { agent, root, requests } = fixture
    const { events } = await runChat(agent, chatInput(root, { requestId: 'req-invalid' }))

    expect(proposalsOf(events)).toHaveLength(0)
    const finished = toolEventsOf(events).filter((t) => t.status !== 'running')
    expect(finished.map((t) => t.status)).toEqual(['error', 'error', 'error', 'error', 'error'])
    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string }>
    const toolResults = secondMessages.filter((m) => m.role === 'tool').map((m) => m.content)
    expect(toolResults[0]).toContain('文件已存在')
    expect(toolResults[1]).toContain('文件不存在')
    expect(toolResults[2]).toContain('仅支持 .md、.markdown、.txt 文件')
    expect(toolResults[3]).toContain('相对路径')
    expect(toolResults[4]).toContain('summary')
    expect(requests).toHaveLength(2)
  })

  it('exposes list_files, read_file (with line range) and search_project results to the model', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse([
          { id: 'l1', name: 'list_files', args: {} },
          { id: 'l2', name: 'list_files', args: { path: '01-地理' } },
          { id: 'r1', name: 'read_file', args: { path: '01-地理/雾海群岛.md', start_line: 2, end_line: 2 } },
          { id: 's1', name: 'search_project', args: { query: '沉钟礁' } },
          { id: 's2', name: 'search_project', args: { query: '不存在的词' } },
          { id: 'e1', name: 'read_file', args: { path: '../secret.md' } },
          { id: 'e2', name: 'unknown_tool', args: {} }
        ])
      ),
      sseResponse(textSse('我已查看工作区。'))
    ])
    const { agent, root, requests } = fixture
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-tools' }))

    expect(result.content).toBe('我已查看工作区。')
    expect(proposalsOf(events)).toHaveLength(0)
    const finished = toolEventsOf(events).filter((t) => t.status !== 'running')
    expect(finished.map((t) => t.status)).toEqual(['done', 'done', 'done', 'done', 'done', 'error', 'error'])

    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string; tool_call_id?: string }>
    const results = new Map(secondMessages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]))
    expect(results.get('l1')).toContain('[文件] 00-世界观总览.md')
    expect(results.get('l1')).toContain('[目录] 01-地理/')
    expect(results.get('l1')).toContain('[文件] 01-地理/雾海群岛.md')
    expect(results.get('l2')).toContain('[文件] 01-地理/雾海群岛.md')
    expect(results.get('l2')).not.toContain('00-世界观总览.md')
    expect(results.get('r1')).toContain('文件：01-地理/雾海群岛.md')
    expect(results.get('r1')).toContain('以下为第 2–2 行')
    expect(results.get('r1')).toContain('沉钟礁在群岛最北。')
    expect(results.get('r1')).not.toContain('# 雾海群岛')
    expect(results.get('s1')).toContain('01-地理/雾海群岛.md:2:1')
    expect(results.get('s1')).toContain('沉钟礁')
    expect(results.get('s2')).toContain('没有在工作区中找到')
    expect(results.get('e1')).toContain('工具执行失败')
    expect(results.get('e1')).toContain('相对路径')
    expect(results.get('e2')).toContain('未知工具')
  })

  it('answers directly without tools, keeps the full history and injects context files', async () => {
    const fixture = createChatFixture([sseResponse(textSse('直接回答即可。'))])
    const { agent, root, requests } = fixture
    const history = Array.from({ length: 34 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `历史-${i}`
    }))
    history.push({ role: 'system' as never, content: '会被过滤' })
    const { result, events } = await runChat(
      agent,
      chatInput(root, { requestId: 'req-direct', prompt: '给个名字建议', history, contextFiles: ['missing.md', '01-地理/雾海群岛.md'] })
    )
    expect(result.content).toBe('直接回答即可。')
    expect(requests).toHaveLength(1)
    expect(events.map((e) => e.type)).toEqual(['start', 'delta', 'usage', 'done'])
    expect(toolEventsOf(events)).toHaveLength(0)

    const messages = requests[0].body.messages as Array<{ role: string; content: string }>
    expect(messages).toHaveLength(1 + 34 + 1)
    const historyMessages = messages.slice(1, 35)
    expect(historyMessages[0].content).toBe('历史-0') // every valid history turn is kept
    expect(historyMessages[33].content).toBe('历史-33')
    expect(historyMessages.some((m) => m.content === '会被过滤')).toBe(false)
    const userMessage = messages[35]
    expect(userMessage.role).toBe('user')
    expect(userMessage.content).toContain('<context_file path="01-地理/雾海群岛.md">')
    expect(userMessage.content).toContain('沉钟礁在群岛最北。')
    expect(userMessage.content).not.toContain('missing.md')
    expect(userMessage.content.endsWith('给个名字建议')).toBe(true)
  })

  it('continues tool rounds beyond the old 6-round limit when the calls vary (12 distinct rounds)', async () => {
    const responses: Response[] = []
    const dirs = ['', '01-地理', '02-势力', '03-人物']
    for (let i = 0; i < 12; i += 1) {
      responses.push(sseResponse(toolSse([{ id: `call_${i}`, name: 'list_files', args: { path: dirs[i % 4] } }])))
    }
    responses.push(sseResponse(textSse('十二轮工具调用后的最终回答。')))
    const fixture = createChatFixture(responses)
    writeFileDeep(fixture.root, '02-势力/织港行会.md', '# 织港行会')
    writeFileDeep(fixture.root, '03-人物/林栖.md', '# 林栖')
    const { agent, root, requests } = fixture
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-many-rounds' }))
    expect(requests).toHaveLength(13)
    expect(result.content).toBe('十二轮工具调用后的最终回答。')
    expect(toolEventsOf(events).filter((t) => t.status === 'done')).toHaveLength(12)
    expect(events[events.length - 1]).toMatchObject({ type: 'done', aborted: false })
  })

  it('skips identical repeated tool calls after 4 occurrences and aborts the turn at 8', async () => {
    const endlessList = (): Response => sseResponse(toolSse([{ id: 'call_loop', name: 'list_files', args: {} }]))
    const fixture = createChatFixture([
      endlessList(),
      endlessList(),
      endlessList(),
      endlessList(),
      endlessList(),
      endlessList(),
      endlessList(),
      endlessList()
    ])
    const { agent, root, requests } = fixture
    let caught: unknown = null
    const events: AgentEvent[] = []
    try {
      await agent.chat(chatInput(root, { requestId: 'req-loop' }), (e) => events.push(e))
    } catch (err) {
      caught = err
    }
    expect(requests).toHaveLength(8)
    expect(caught).toBeInstanceOf(AgentError)
    expect((caught as AgentError).code).toBe('loop')
    expect((caught as AgentError).message).toContain('反复调用同一个工具')
    const finished = toolEventsOf(events).filter((t) => t.status !== 'running')
    expect(finished.map((t) => t.status)).toEqual(['done', 'done', 'done', 'error', 'error', 'error', 'error', 'error'])
    expect(finished[3].detail).toContain('重复调用已跳过')
    expect(finished[7].detail).toContain('检测到重复循环')
    expect(events[events.length - 1]).toMatchObject({ type: 'error', requestId: 'req-loop' })
    // the 4th+ calls are answered with a hint instead of running the tool again
    const fifthMessages = requests[4].body.messages as Array<{ role: string; content: string }>
    const lastTool = fifthMessages[fifthMessages.length - 1]
    expect(lastTool.role).toBe('tool')
    expect(lastTool.content).toContain('重复调用同一个工具')
    expect(agent.activeRequests()).toEqual([])
  })

  it('rejects with a readable config error (and an error event) when no API key is configured', async () => {
    const fixture = createChatFixture([], { key: null })
    const { agent, root, requests } = fixture
    let caught: unknown = null
    const events: AgentEvent[] = []
    try {
      await agent.chat(chatInput(root, { requestId: 'req-nokey' }), (e) => events.push(e))
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AgentError)
    expect((caught as AgentError).code).toBe('config')
    expect((caught as AgentError).message).toContain('尚未配置 API 密钥')
    expect(requests).toHaveLength(0)
    expect(events.map((e) => e.type)).toEqual(['start', 'error'])
    const last = events[events.length - 1]
    expect(last.type).toBe('error')
    if (last.type === 'error') expect(last.message).toBe((caught as AgentError).message)
    expect(agent.activeRequests()).toEqual([])
  })

  it('allows a keyless local endpoint (localhost) and sends no Authorization header', async () => {
    const fixture = createChatFixture([sseResponse(textSse('本地模型回答'))], { key: null, baseUrl: 'http://localhost:11434' })
    const { agent, root, requests } = fixture
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-local' }))
    expect(result.content).toBe('本地模型回答')
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('http://localhost:11434/v1/chat/completions')
    expect(requests[0].headers.authorization).toBeUndefined()
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('emits thinking and delta events in order with requestId isolation', async () => {
    const fixture = createChatFixture([
      sseResponse(
        sseOf([
          { choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '先想一想' } }] },
          { choices: [{ index: 0, delta: { reasoning_content: '，再回答' } }] },
          { choices: [{ index: 0, delta: { content: '答案' } }] },
          { choices: [{ index: 0, delta: { content: '如下' } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
        ])
      )
    ])
    const { agent, root } = fixture
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-thinking' }))
    expect(result.content).toBe('答案如下')
    expect(
      events
        .filter((e) => !['start', 'done', 'usage'].includes(e.type))
        .map((e) => `${e.type}:${e.requestId}`)
    ).toEqual([
      'thinking:req-thinking',
      'thinking:req-thinking',
      'delta:req-thinking',
      'delta:req-thinking'
    ])
    // usage is now always reported, even when the stream carries no usage chunk
    const usage = events.find((e) => e.type === 'usage')
    expect(usage).toMatchObject({ type: 'usage', requestId: 'req-thinking' })
    expect(events[events.length - 1]).toMatchObject({ type: 'done', aborted: false })
  })

  it('rejects duplicate concurrent requestIds before emitting any event', async () => {
    // A duplicate requestId is refused while the first call is in flight.
    const fixture = createChatFixture([sseResponse(textSse('第一路'))])
    const { agent, root } = fixture
    const first = agent.chat(chatInput(root, { requestId: 'req-dup' }), () => {})
    const secondEvents: AgentEvent[] = []
    await expect(agent.chat(chatInput(root, { requestId: 'req-dup' }), (e) => secondEvents.push(e))).rejects.toThrow(
      '该请求正在处理中'
    )
    expect(secondEvents).toEqual([])
    const firstResult = await first
    expect(firstResult.content).toBe('第一路')
    expect(agent.activeRequests()).toEqual([])
  })

  it('aborts an in-flight stream: resolves { content, aborted } and emits done(aborted) without error', async () => {
    const fixture = createChatFixture([], { key: 'sk-abort-key' })
    const { agent, root } = fixture
    const encoder = new TextEncoder()
    const abortableFetch = (async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(
            encoder.encode(
              sseOf([
                { choices: [{ index: 0, delta: { role: 'assistant', content: '第一段' } }] },
                { choices: [{ index: 0, delta: { content: '第二段' } }] },
                { choices: [{ index: 0, delta: { content: '第三段' } }] }
              ])
            )
          )
          init?.signal?.addEventListener('abort', () => streamController.error(new Error('aborted')))
        }
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    ;(agent as unknown as { fetchImpl: typeof fetch }).fetchImpl = abortableFetch

    const events: AgentEvent[] = []
    const result = await agent.chat(chatInput(root, { requestId: 'req-abort' }), (event) => {
      events.push(event)
      if (event.type === 'delta') agent.abort('req-abort')
    })
    expect(result).toEqual({ content: '第一段', aborted: true })
    expect(events[0]).toEqual({ type: 'start', requestId: 'req-abort' })
    expect(events[events.length - 1]).toEqual({ type: 'done', requestId: 'req-abort', content: '第一段', aborted: true })
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(agent.activeRequests()).toEqual([])
    // aborting an unknown request id is a no-op
    expect(agent.abort('does-not-exist')).toBe(false)
  })

  it('turns HTTP errors into an error event and a rejected promise with the same message', async () => {
    const fixture = createChatFixture([
      jsonResponse({ error: { message: 'Authentication Fails' } }, 401),
      jsonResponse({ error: { message: 'Rate limit' } }, 429)
    ])
    const { agent, root } = fixture
    const events: AgentEvent[] = []
    let caught: unknown = null
    try {
      await agent.chat(chatInput(root, { requestId: 'req-401' }), (e) => events.push(e))
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AgentError)
    expect((caught as AgentError).code).toBe('http')
    expect((caught as AgentError).status).toBe(401)
    expect((caught as AgentError).message).toContain('401')
    expect((caught as AgentError).message).toContain('密钥')
    expect(events.map((e) => e.type)).toEqual(['start', 'error'])
    const last = events[events.length - 1]
    if (last.type === 'error') expect(last.message).toBe((caught as AgentError).message)

    let second: unknown = null
    try {
      await agent.chat(chatInput(root, { requestId: 'req-429' }), () => {})
    } catch (err) {
      second = err
    }
    expect((second as AgentError).message).toContain('429')
    expect((second as AgentError).message).toContain('频繁')
    expect(agent.activeRequests()).toEqual([])
  })

  it('rejects invalid chat input before emitting any event', async () => {
    const fixture = createChatFixture([])
    const { agent, root } = fixture
    const events: AgentEvent[] = []
    await expect(agent.chat(chatInput(root, { prompt: '   ' }), (e) => events.push(e))).rejects.toThrow('请输入想让协作者做的事情')
    await expect(agent.chat(chatInput(root, { requestId: '  ' }), () => {})).rejects.toThrow('请求标识无效')
    await expect(agent.chat(chatInput('   '), () => {})).rejects.toThrow('尚未打开工作区')
    expect(events).toEqual([])
  })
})

describe('buildSystemPrompt', () => {
  it('encodes the collaboration rules and lists the real workspace files', () => {
    const prompt = buildSystemPrompt(['00-世界观总览.md', '03-人物/林栖.md'])
    expect(prompt).toContain('Worldloom')
    expect(prompt).toContain('先查再答')
    expect(prompt).toContain('不得假装读取')
    expect(prompt).toContain('所有写入只能通过 propose_file 或 propose_edit')
    expect(prompt).toContain('propose_edit')
    expect(prompt).not.toContain('每轮最多 2 个提案')
    expect(prompt).not.toContain('每轮最多')
    expect(prompt).toContain('保留原意与既有设定')
    expect(prompt).toContain('正典')
    expect(prompt).toContain('直接回答')
    expect(prompt).toContain('- 03-人物/林栖.md')
    expect(buildSystemPrompt([])).toContain('工作区暂时没有任何文件')
  })

  it('includes the editor snapshot (active file, dirty state, cursor, selection, tabs) when provided', () => {
    const snapshot = {
      activePath: '03-人物/林栖.md',
      dirty: true,
      selectionText: '她记得潮水的味道。',
      cursorLine: 12,
      cursorColumn: 7,
      openPaths: ['03-人物/林栖.md', '00-世界观总览.md']
    }
    const block = formatEditorContextBlock(snapshot)
    expect(block).toContain('当前编辑器状态')
    expect(block).toContain('03-人物/林栖.md')
    expect(block).toContain('有未保存的修改')
    expect(block).toContain('第 12 行，第 7 列')
    expect(block).toContain('她记得潮水的味道。')
    expect(block).toContain('打开的文件标签（共 2 个）')
    expect(block).toContain('00-世界观总览.md')
    expect(formatEditorContextBlock(null)).toBe('')
    expect(formatEditorContextBlock(undefined)).toBe('')

    const prompt = buildSystemPrompt(['03-人物/林栖.md'], snapshot)
    expect(prompt).toContain('当前编辑器状态')
    expect(prompt).toContain('get_editor_context')
    const idle = buildSystemPrompt([], { ...snapshot, activePath: null, dirty: false, selectionText: '' })
    expect(idle).toContain('当前没有激活的文件')
    expect(idle).not.toContain('有未保存的修改')
  })
})

describe('matchesFindPattern', () => {
  it('matches substrings case-insensitively and supports simple globs', () => {
    expect(matchesFindPattern('03-人物/林栖.md', '人物')).toBe(true)
    expect(matchesFindPattern('03-人物/林栖.md', 'LIN')).toBe(false)
    expect(matchesFindPattern('notes/World.md', 'world')).toBe(true)
    expect(matchesFindPattern('03-人物/林栖.md', '*.md')).toBe(true)
    expect(matchesFindPattern('03-人物/林栖.md', '*.txt')).toBe(false)
    expect(matchesFindPattern('03-人物/林栖.md', '03-*/林*.md')).toBe(true)
    expect(matchesFindPattern('03-人物/林栖.md', '**/*.md')).toBe(true)
    expect(matchesFindPattern('03-人物/林栖.md', '01-*')).toBe(false)
    expect(matchesFindPattern('03-人物/林栖.md', '??')).toBe(false)
    expect(matchesFindPattern('03-人物/林栖.md', '')).toBe(false)
    expect(matchesFindPattern('03-人物/林栖.md', '林栖')).toBe(true)
  })
})

describe('AgentService.testConnection', () => {
  it('reports a readable failure when no API key is configured for a remote endpoint', async () => {
    const fixture = createChatFixture([], { key: null }) // store without key (noopCipher); default remote baseUrl
    const result = await fixture.agent.testConnection()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('尚未配置 API 密钥')
    expect(typeof result.latencyMs).toBe('number')
    expect(fixture.requests).toHaveLength(0)
  })

  it('calls GET {base}/models with Bearer auth and reports success + latency', async () => {
    const fixture = createChatFixture([jsonResponse({ object: 'list', data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] })])
    const result = await fixture.agent.testConnection()
    expect(result.ok).toBe(true)
    expect(result.message).toContain('连接成功')
    expect(result.message).toContain('2 个模型')
    expect(result.message).toContain('deepseek-flash')
    expect(typeof result.latencyMs).toBe('number')
    expect(result.latencyMs).toBeGreaterThanOrEqual(0)

    expect(fixture.requests).toHaveLength(1)
    expect(fixture.requests[0].method).toBe('GET')
    expect(fixture.requests[0].url).toBe('https://api.deepseek.com/v1/models')
    expect(fixture.requests[0].headers.authorization).toBe('Bearer sk-test-key')
  })

  it('normalizes patch baseUrl (strip /chat/completions, add /v1) and never persists the patch', async () => {
    const fixture = createChatFixture([jsonResponse({ data: [] }), jsonResponse({ data: [] })])
    const result = await fixture.agent.testConnection({
      baseUrl: 'http://localhost:11434/v1/chat/completions',
      model: 'qwen2.5',
      apiKey: null
    })
    expect(result.ok).toBe(true)
    expect(fixture.requests[0].url).toBe('http://localhost:11434/v1/models')
    expect(fixture.requests[0].headers.authorization).toBeUndefined()
    expect(result.message).toContain('qwen2.5')

    const second = await fixture.agent.testConnection({ baseUrl: 'https://gateway.example.com/' })
    expect(second.ok).toBe(true)
    expect(fixture.requests[1].url).toBe('https://gateway.example.com/v1/models')
    expect(fixture.requests[1].headers.authorization).toBe('Bearer sk-test-key')

    // stored settings untouched (default baseUrl still on disk)
    expect(fixture.store.getSettings().agent.baseUrl).toBe('https://api.deepseek.com')
    expect(new SettingsStore({ dataDir: fixture.dataDir, cipher: fakeCipher }).getSettings().agent.baseUrl).toBe(
      'https://api.deepseek.com'
    )
  })

  it('falls back to a minimal chat request when /models returns 404', async () => {
    const fixture = createChatFixture([
      new Response('404 page not found', { status: 404 }),
      jsonResponse({ choices: [{ message: { role: 'assistant', content: 'pong' } }] })
    ])
    const result = await fixture.agent.testConnection()
    expect(result.ok).toBe(true)
    expect(result.message).toContain('连接成功')
    expect(result.message).toContain('最小对话请求')
    expect(fixture.requests).toHaveLength(2)
    expect(fixture.requests[0].url).toBe('https://api.deepseek.com/v1/models')
    expect(fixture.requests[1].url).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(fixture.requests[1].method).toBe('POST')
    expect(fixture.requests[1].headers.authorization).toBe('Bearer sk-test-key')
    expect(fixture.requests[1].body.model).toBe('deepseek-flash')
    expect(fixture.requests[1].body.stream).toBe(false)
    expect(fixture.requests[1].body.max_tokens).toBe(1)
    expect(fixture.requests[1].body.messages).toEqual([{ role: 'user', content: 'ping' }])
  })

  it('reports a clear error when /models 404 and the fallback chat request fails', async () => {
    const fixture = createChatFixture([
      new Response('not found', { status: 404 }),
      jsonResponse({ error: { message: 'invalid model' } }, 404)
    ])
    const result = await fixture.agent.testConnection()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('404')
    expect(result.message).toContain('/models')

    const authFixture = createChatFixture([
      new Response('not found', { status: 405 }),
      jsonResponse({ error: { message: 'bad key' } }, 401)
    ])
    const authResult = await authFixture.agent.testConnection()
    expect(authResult.ok).toBe(false)
    expect(authResult.message).toContain('401')
    expect(authResult.message).toContain('密钥')
  })

  it('maps 401 / 403 / 429 / 500 / network / timeout to readable messages without throwing', async () => {
    const fixture = createChatFixture([
      jsonResponse({ error: { message: 'bad key' } }, 401),
      jsonResponse({ error: { message: 'forbidden' } }, 403),
      jsonResponse({ error: { message: 'limit' } }, 429),
      jsonResponse({ error: { message: 'boom' } }, 500),
      (async () => {
        throw new TypeError('fetch failed')
      }) as unknown as FetchHandler
    ])
    const r401 = await fixture.agent.testConnection()
    expect(r401).toMatchObject({ ok: false })
    expect(r401.message).toContain('401')
    expect(r401.message).toContain('密钥')
    expect((await fixture.agent.testConnection()).message).toContain('403')
    const r429 = await fixture.agent.testConnection()
    expect(r429.message).toContain('429')
    expect(r429.message).toContain('频繁')
    const r500 = await fixture.agent.testConnection()
    expect(r500.message).toContain('500')
    expect(r500.message).toContain('暂时不可用')
    const network = await fixture.agent.testConnection()
    expect(network.ok).toBe(false)
    expect(network.message).toContain('无法连接模型服务')

    // invalid baseUrl → readable failure, no fetch
    const bad = await fixture.agent.testConnection({ baseUrl: 'not a url' })
    expect(bad.ok).toBe(false)
    expect(bad.message).toContain('API 地址无效')
    expect(fixture.requests).toHaveLength(5)

    // timeout: server never answers, 10s budget is injected as 30ms here
    const hangingFetch = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })) as unknown as typeof fetch
    const timeoutFixture = createChatFixture([], { serviceOptions: { modelsTimeoutMs: 30 } })
    ;(timeoutFixture.agent as unknown as { fetchImpl: typeof fetch }).fetchImpl = hangingFetch
    const timedOut = await timeoutFixture.agent.testConnection()
    expect(timedOut.ok).toBe(false)
    expect(timedOut.message).toContain('超时')
    expect(typeof timedOut.latencyMs).toBe('number')
  })

  it('abortAll() aborts every active request', async () => {
    const fixture = createChatFixture([], { key: 'sk-abortall' })
    const encoder = new TextEncoder()
    const abortableFetch = (async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '嗯' } }] })}\n\n`))
          init?.signal?.addEventListener('abort', () => streamController.error(new Error('aborted')))
        }
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    ;(fixture.agent as unknown as { fetchImpl: typeof fetch }).fetchImpl = abortableFetch

    const events: AgentEvent[] = []
    const result = await fixture.agent.chat(chatInput(fixture.root, { requestId: 'req-all' }), (event) => {
      events.push(event)
      if (event.type === 'delta') {
        expect(fixture.agent.activeRequests()).toEqual(['req-all'])
        fixture.agent.abortAll()
      }
    })
    expect(result).toEqual({ content: '嗯', aborted: true })
    expect(events[events.length - 1]).toMatchObject({ type: 'done', aborted: true })
  })

  it('does not leak the API key into error messages for bad keys', async () => {
    const fixture = createChatFixture([jsonResponse({ error: { message: 'Authentication Fails' } }, 401)])
    const result = await fixture.agent.testConnection()
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain('sk-test-key')
    expect(JSON.stringify(result)).not.toContain('sk-test-key')

    const chatFixture = createChatFixture([jsonResponse({ error: { message: 'Authentication Fails' } }, 401)])
    try {
      await chatFixture.agent.chat(chatInput(chatFixture.root, { requestId: 'req-key-leak' }), () => {})
    } catch (err) {
      expect((err as Error).message).not.toContain('sk-test-key')
    }
  })
})

/* -------------------------------------------------------------------------- */
/*  7. Sample workspace                                                       */
/* -------------------------------------------------------------------------- */

describe('ensureSampleWorkspace', () => {
  it('creates the original 《雾海纪年》 workspace with 7 files of 300–600 characters', () => {
    const dataDir = makeTempDir()
    const result = ensureSampleWorkspace(dataDir)
    const root = sampleWorkspaceRoot(dataDir)
    expect(result.root).toBe(path.join(dataDir, 'sample-workspaces', 'zhongzhou-v1'))
    expect(root).toBe(result.root)
    expect(result.created).toBe(true)

    expect(SAMPLE_FILES).toHaveLength(7)
    expect(SAMPLE_FILES.map((f) => f.path)).toEqual([
      'README.md',
      '00-世界观总览.md',
      '01-地理/雾海群岛.md',
      '02-势力/织港行会.md',
      '03-人物/林栖.md',
      '04-场景/沉钟礁之夜.md',
      '05-时间线/潮历纪年.md'
    ])

    const allText = SAMPLE_FILES.map((f) => f.content).join('\n')
    expect(allText).toContain('雾海纪年')
    expect(allText).toContain('林栖')
    expect(allText).toContain('织港行会')
    expect(allText).toContain('沉钟礁')

    for (const file of SAMPLE_FILES) {
      const abs = path.join(root, ...file.path.split('/'))
      expect(fs.existsSync(abs)).toBe(true)
      expect(fs.readFileSync(abs, 'utf8')).toBe(file.content)
      expect(file.content.split(/\r?\n/)[0].startsWith('#')).toBe(true) // every file has a title
      const nonWhitespace = file.content.replace(/\s+/g, '').length
      expect(nonWhitespace, `${file.path} length`).toBeGreaterThanOrEqual(300)
      expect(nonWhitespace, `${file.path} length`).toBeLessThanOrEqual(600)
    }

    // no stray files
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full, out)
        else out.push(full)
      }
      return out
    }
    expect(walk(root)).toHaveLength(7)
  })

  it('never overwrites user edits: existing directory is returned untouched', () => {
    const dataDir = makeTempDir()
    const first = ensureSampleWorkspace(dataDir)
    expect(first.created).toBe(true)
    const readme = path.join(first.root, 'README.md')
    fs.writeFileSync(readme, '我的改写', 'utf8')
    removeTree(path.join(first.root, '03-人物'))

    const second = ensureSampleWorkspace(dataDir)
    expect(second.created).toBe(false)
    expect(second.root).toBe(first.root)
    expect(fs.readFileSync(readme, 'utf8')).toBe('我的改写')
    expect(fs.existsSync(path.join(first.root, '03-人物'))).toBe(false)

    // even an empty pre-existing directory is not filled
    const dataDir2 = makeTempDir()
    fs.mkdirSync(sampleWorkspaceRoot(dataDir2), { recursive: true })
    const third = ensureSampleWorkspace(dataDir2)
    expect(third.created).toBe(false)
    expect(fs.readdirSync(third.root)).toEqual([])
  })

  it('opens the generated sample workspace through WorkspaceService', async () => {
    const dataDir = makeTempDir()
    const sample = ensureSampleWorkspace(dataDir)
    const ws = new WorkspaceService()
    const opened = await ws.openProject(sample.root)
    expect(opened.tree.map((n) => n.name)).toEqual(['01-地理', '02-势力', '03-人物', '04-场景', '05-时间线', '00-世界观总览.md', 'README.md'])
    expect(opened.info.stats.files).toBe(7)
    expect(opened.info.stats.folders).toBe(5)
    expect(opened.info.stats.characters).toBeGreaterThan(0)
    const hits = await ws.search(sample.root, '林栖')
    expect(hits.length).toBeGreaterThan(0)
  })
})


/* -------------------------------------------------------------------------- */
/*  11. v0.3: moveEntry / onboarding / new tools / listModels                 */
/* -------------------------------------------------------------------------- */

describe('WorkspaceService.moveEntry', () => {
  it('moves files and folders between directories and returns the new path + tree', async () => {
    const ws = new WorkspaceService()
    const root = makeTempDir()
    writeFileDeep(root, '00-世界观总览.md', '# 世界观')
    writeFileDeep(root, '03-人物/林栖.md', '# 林栖')
    writeFileDeep(root, '01-地理/雾海群岛.md', '# 雾海群岛')

    // file → a sub folder
    const movedFile = await ws.moveEntry(root, '00-世界观总览.md', '01-地理')
    expect(movedFile.path).toBe('01-地理/00-世界观总览.md')
    expect(fs.existsSync(path.join(root, '00-世界观总览.md'))).toBe(false)
    expect(fs.readFileSync(path.join(root, '01-地理/00-世界观总览.md'), 'utf8')).toBe('# 世界观')
    expect(movedFile.tree.some((n) => n.name === '01-地理' && n.children?.some((c) => c.name === '00-世界观总览.md'))).toBe(
      true
    )

    // folder → root (empty string means workspace root)
    const movedFolder = await ws.moveEntry(root, '03-人物', '')
    expect(movedFolder.path).toBe('03-人物')
    expect(fs.existsSync(path.join(root, '03-人物/林栖.md'))).toBe(true)

    // folder → another folder
    const nested = await ws.moveEntry(root, '03-人物', '01-地理')
    expect(nested.path).toBe('01-地理/03-人物')
    expect(fs.existsSync(path.join(root, '01-地理/03-人物/林栖.md'))).toBe(true)

    // move back to root
    const back = await ws.moveEntry(root, '01-地理/03-人物', '')
    expect(back.path).toBe('03-人物')
    expect(back.tree.filter((n) => n.name === '03-人物' && n.type === 'folder')).toHaveLength(1)
  })

  it('treats a move into the same parent as a no-op', async () => {
    const ws = new WorkspaceService()
    const root = makeTempDir()
    writeFileDeep(root, 'a.md', 'A')
    const same = await ws.moveEntry(root, 'a.md', '.')
    expect(same.path).toBe('a.md')
    expect(fs.readFileSync(path.join(root, 'a.md'), 'utf8')).toBe('A')
  })

  it('rejects invalid moves with readable errors', async () => {
    const ws = new WorkspaceService()
    const root = makeTempDir()
    writeFileDeep(root, 'a.md', 'A')
    writeFileDeep(root, 'folder/x.md', 'X')
    writeFileDeep(root, 'target/a.md', 'EXISTING')

    await expect(ws.moveEntry(root, 'folder', 'folder')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(ws.moveEntry(root, 'folder', 'folder/inner')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(ws.moveEntry(root, 'f.md', 'folder')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(ws.moveEntry(root, 'a.md', 'target')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    await expect(ws.moveEntry(root, 'folder', 'missing-dir')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(ws.moveEntry(root, '../escape.md', '')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(ws.moveEntry(root, 'a.md', 'target/../target')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    expect(fs.readFileSync(path.join(root, 'folder/x.md'), 'utf8')).toBe('X')
    expect(fs.readFileSync(path.join(root, 'target/a.md'), 'utf8')).toBe('EXISTING')
  })
})

describe('SettingsStore onboarding', () => {
  it('defaults all onboarding steps to false and persists individual toggles', () => {
    const dataDir = makeTempDir()
    const store = new SettingsStore({ dataDir })
    expect(store.getSettings().onboarding).toEqual({
      dismissed: false,
      workspace: false,
      write: false,
      model: false,
      chat: false,
      review: false
    })
    const next = store.applyPatch({ onboarding: { workspace: true, write: true, dismissed: true } })
    expect(next.onboarding).toEqual({
      dismissed: true,
      workspace: true,
      write: true,
      model: false,
      chat: false,
      review: false
    })
    // other steps are preserved on partial patches
    expect(store.applyPatch({ onboarding: { chat: true } }).onboarding).toEqual({
      dismissed: true,
      workspace: true,
      write: true,
      model: false,
      chat: true,
      review: false
    })
    const reloaded = new SettingsStore({ dataDir })
    expect(reloaded.getSettings().onboarding).toEqual({
      dismissed: true,
      workspace: true,
      write: true,
      model: false,
      chat: true,
      review: false
    })
    expect(() => store.applyPatch({ onboarding: { workspace: 'yes' as never } })).toThrow('必须是布尔值')
    expect(() => store.applyPatch({ onboarding: 'yes' as never })).toThrow('引导进度格式无效')
  })
})

describe('AgentService v0.3 tools (find_files / editor context / propose_edit)', () => {
  it('find_files supports substring and wildcard patterns', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse([
          { id: 'f1', name: 'find_files', args: { pattern: '人物' } },
          { id: 'f2', name: 'find_files', args: { pattern: '*.md' } },
          { id: 'f3', name: 'find_files', args: { pattern: '03-*/林*.md' } },
          { id: 'f4', name: 'find_files', args: { pattern: 'no-such-file' } }
        ])
      ),
      sseResponse(textSse('找到了。'))
    ])
    writeFileDeep(fixture.root, '03-人物/林栖.md', '# 林栖')
    const { agent, root, requests } = fixture
    await runChat(agent, chatInput(root, { requestId: 'req-find' }))
    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string }>
    const results = secondMessages.filter((m) => m.role === 'tool').map((m) => m.content)
    expect(results[0]).toContain('匹配「人物」的路径共')
    expect(results[0]).toContain('03-人物/林栖.md')
    expect(results[1]).toContain('00-世界观总览.md')
    expect(results[1]).toContain('雾海群岛.md')
    expect(results[2]).toContain('03-人物/林栖.md')
    expect(results[3]).toContain('没有找到匹配')
  })

  it('injects the editor snapshot into the prompt and lets the model call get_editor_context', async () => {
    const fixture = createChatFixture([
      sseResponse(toolSse([{ id: 'ctx1', name: 'get_editor_context', args: {} }])),
      sseResponse(textSse('已读取编辑器状态。'))
    ])
    const { agent, root, requests } = fixture
    const editorContext = {
      activePath: '00-世界观总览.md',
      dirty: true,
      selectionText: '雾海不是海。',
      cursorLine: 3,
      cursorColumn: 5,
      openPaths: ['00-世界观总览.md', '01-地理/雾海群岛.md']
    }
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-editor', editorContext }))
    expect(result.content).toBe('已读取编辑器状态。')
    expect(requests).toHaveLength(2)
    const firstMessages = requests[0].body.messages as Array<{ role: string; content: string }>
    const system = firstMessages[0].content
    expect(system).toContain('当前编辑器状态')
    expect(system).toContain('00-世界观总览.md')
    expect(system).toContain('有未保存的修改')
    expect(system).toContain('第 3 行，第 5 列')
    expect(system).toContain('雾海不是海。')
    const userMessage = firstMessages[firstMessages.length - 1]
    expect(userMessage.role).toBe('user')
    // v0.4: the editor snapshot lives in the system prompt only; the user turn stays clean.
    expect(userMessage.content).toBe('请扩写世界观。')
    expect(userMessage.content).not.toContain('当前编辑器状态')
    const finished = toolEventsOf(events).filter((t) => t.status !== 'running')
    expect(finished.map((t) => `${t.name}:${t.status}`)).toEqual(['get_editor_context:done'])
    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string }>
    const toolResult = secondMessages[secondMessages.length - 1]
    expect(toolResult.role).toBe('tool')
    expect(toolResult.content).toContain('当前编辑器状态')
    expect(toolResult.content).toContain('有未保存的修改')
    expect(toolResult.content).toContain('雾海不是海。')
  })

  it('propose_edit builds a localized replace proposal and reports missing old_text / missing files', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse([
          {
            id: 'e1',
            name: 'propose_edit',
            args: {
              path: '00-世界观总览.md',
              old_text: '雾海不是海。',
              new_text: '雾海是一片会流动的陆地。',
              summary: '改写开篇'
            }
          },
          { id: 'e2', name: 'propose_edit', args: { path: '00-世界观总览.md', old_text: '不存在的句子', new_text: 'X', summary: '找不到原文' } },
          { id: 'e3', name: 'propose_edit', args: { path: '不存在.md', old_text: 'A', new_text: 'B', summary: '文件不存在' } },
          { id: 'e4', name: 'propose_edit', args: { path: '00-世界观总览.md', old_text: '', new_text: 'B', summary: '空原文' } }
        ])
      ),
      sseResponse(textSse('已给出一个局部修改候选。'))
    ])
    const { agent, root, requests } = fixture
    const { result, events } = await runChat(agent, chatInput(root, { requestId: 'req-edit' }))
    expect(result.content).toBe('已给出一个局部修改候选。')
    const proposals = proposalsOf(events)
    expect(proposals).toHaveLength(1)
    expect(proposals[0]).toMatchObject({
      path: '00-世界观总览.md',
      mode: 'replace',
      baseContent: ORIGINAL_WORLD,
      content: '# 世界观\n雾海是一片会流动的陆地。',
      summary: '改写开篇'
    })
    expect(typeof proposals[0].baseMtime).toBe('number')
    expect(fs.readFileSync(path.join(root, '00-世界观总览.md'), 'utf8')).toBe(ORIGINAL_WORLD)
    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string }>
    const results = secondMessages.filter((m) => m.role === 'tool').map((m) => m.content)
    expect(results[0]).toContain('已生成候选局部修改提案')
    expect(results[0]).toContain('尚未保存')
    expect(results[1]).toContain('没有在 00-世界观总览.md 中找到 old_text')
    expect(results[2]).toContain('文件不存在')
    expect(results[3]).toContain('old_text')
    const finished = toolEventsOf(events).filter((t) => t.status !== 'running')
    expect(finished.map((t) => t.status)).toEqual(['done', 'error', 'error', 'error'])
  })

  it('propose_edit rejects ambiguous matches unless replace_all is true', async () => {
    const fixture = createChatFixture([
      sseResponse(
        toolSse([
          {
            id: 'm1',
            name: 'propose_edit',
            args: { path: 'dup.md', old_text: '潮汐', new_text: '潮信', summary: '改一处' }
          },
          {
            id: 'm2',
            name: 'propose_edit',
            args: { path: 'dup.md', old_text: '潮汐', new_text: '潮信', replace_all: true, summary: '全部替换' }
          }
        ])
      ),
      sseResponse(textSse('已给出全部替换的候选。'))
    ])
    writeFileDeep(fixture.root, 'dup.md', '潮汐 潮汐 潮汐')
    const { agent, root, requests } = fixture
    const { events } = await runChat(agent, chatInput(root, { requestId: 'req-edit-all' }))
    const proposals = proposalsOf(events)
    expect(proposals).toHaveLength(1)
    expect(proposals[0]).toMatchObject({ path: 'dup.md', content: '潮信 潮信 潮信', baseContent: '潮汐 潮汐 潮汐' })
    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string }>
    const results = secondMessages.filter((m) => m.role === 'tool').map((m) => m.content)
    expect(results[0]).toContain('出现了 3 次')
    expect(results[0]).toContain('replace_all')
    expect(results[1]).toContain('共替换 3 处')
    expect(fs.readFileSync(path.join(root, 'dup.md'), 'utf8')).toBe('潮汐 潮汐 潮汐')
  })

  it('get_editor_context reports that no snapshot is available when none was provided', async () => {
    const fixture = createChatFixture([
      sseResponse(toolSse([{ id: 'ctx0', name: 'get_editor_context', args: {} }])),
      sseResponse(textSse('好的。'))
    ])
    const { agent, root, requests } = fixture
    await runChat(agent, chatInput(root, { requestId: 'req-no-editor' }))
    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string }>
    const toolResult = secondMessages[secondMessages.length - 1]
    expect(toolResult.role).toBe('tool')
    expect(toolResult.content).toContain('当前没有编辑器状态快照')
  })
})

describe('AgentService.listModels', () => {
  it('GETs {base}/models with Bearer auth and returns sorted unique model ids', async () => {
    const fixture = createChatFixture([
      jsonResponse({ object: 'list', data: [{ id: 'deepseek-reasoner' }, { id: 'deepseek-flash' }, { id: 'deepseek-reasoner' }] })
    ])
    const result = await fixture.agent.listModels()
    expect(result).toEqual({ ok: true, models: ['deepseek-flash', 'deepseek-reasoner'] })
    expect(fixture.requests).toHaveLength(1)
    expect(fixture.requests[0].method).toBe('GET')
    expect(fixture.requests[0].url).toBe('https://api.deepseek.com/v1/models')
    expect(fixture.requests[0].headers.authorization).toBe('Bearer sk-test-key')
  })

  it('honors the patch baseUrl/apiKey without persisting anything', async () => {
    const fixture = createChatFixture([jsonResponse({ data: [{ id: 'qwen2.5' }, { name: 'qwen3' }] })])
    const result = await fixture.agent.listModels({ baseUrl: 'http://localhost:11434', apiKey: null })
    expect(result).toEqual({ ok: true, models: ['qwen2.5', 'qwen3'] })
    expect(fixture.requests[0].url).toBe('http://localhost:11434/v1/models')
    expect(fixture.requests[0].headers.authorization).toBeUndefined()
    expect(fixture.store.getSettings().agent.baseUrl).toBe('https://api.deepseek.com')
  })

  it('reports readable failures for missing key, 401, 429, 404, invalid JSON, empty lists and bad baseUrl', async () => {
    const noKey = createChatFixture([], { key: null })
    const missing = await noKey.agent.listModels()
    expect(missing).toEqual({
      ok: false,
      models: [],
      message: '尚未配置 API 密钥：请先填写密钥再获取模型列表（本地模型服务可留空）。'
    })
    expect(noKey.requests).toHaveLength(0)

    const unauthorized = createChatFixture([jsonResponse({ error: { message: 'bad key' } }, 401)])
    expect((await unauthorized.agent.listModels()).message).toContain('API 密钥无效')

    const limited = createChatFixture([jsonResponse({}, 429)])
    expect((await limited.agent.listModels()).message).toContain('请求过于频繁')

    const noModels = createChatFixture([new Response('not found', { status: 404 })])
    const notFound = await noModels.agent.listModels()
    expect(notFound.ok).toBe(false)
    expect(notFound.message).toContain('未提供 /models 接口')

    const badJson = createChatFixture([new Response('<html>oops</html>', { status: 200 })])
    expect((await badJson.agent.listModels()).message).toContain('不是合法的 JSON')

    const empty = createChatFixture([jsonResponse({ data: [] })])
    expect((await empty.agent.listModels()).message).toContain('空的模型列表')

    const invalidBase = createChatFixture([])
    expect((await invalidBase.agent.listModels({ baseUrl: 'ftp://example.com' })).message).toContain('API 地址无效')
  })
})
