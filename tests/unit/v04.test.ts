import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CONTEXT_DIGEST_HEADER,
  clampContextWindow,
  estimateTokens,
  estimateUiContextUsage,
  fitContextBudget,
  fitTextToTokens,
  inputBudgetFor,
  outputReserveFor
} from '@shared/context-budget'
import type { AgentChatInput, AgentEvent, ChatSession, ExternalFileAttachment, SettingsPatch } from '@shared/types'
import {
  AgentService,
  buildSystemPrompt,
  clipToolResult,
  estimateMessagesTokens,
  fitMessagesToBudget,
  parseBingRss,
  parseDuckDuckGoHtml,
  sanitizeAttachments,
  toolsForConfig
} from '@main/agent'
import { ExternalGrantStore } from '@main/grants'
import { SessionStore, SettingsStore, type SecretCipher } from '@main/storage'
import { WorkspaceError, WorkspaceService } from '@main/workspace'

const tempDirs: string[] = []

function makeTempDir(prefix = 'worldloom-v04-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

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
    /* best effort */
  }
}

afterEach(() => {
  while (tempDirs.length) removeTree(tempDirs.pop() as string)
})

const fakeCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
  decrypt: (cipher) => {
    const decoded = Buffer.from(cipher, 'base64').toString('utf8')
    if (!decoded.startsWith('enc:')) throw new Error('cannot decrypt')
    return decoded.slice(4)
  }
}

/** 1×1 transparent PNG. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

function writeFileDeep(root: string, rel: string, content: string | Buffer): string {
  const abs = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
  return abs
}

function makeStore(dataDir: string): SettingsStore {
  const store = new SettingsStore({ dataDir, cipher: fakeCipher })
  const agent: NonNullable<SettingsPatch['agent']> = {
    baseUrl: 'http://mock.local/v1',
    model: 'mock-weaver',
    apiKey: 'sk-test-key',
    contextWindow: 65536,
    webSearchEnabled: true,
    visionEnabled: true
  }
  store.applyPatch({ agent })
  return store
}

function buildMinimalPdf(text: string): Buffer {
  const stream = `BT\n/F1 12 Tf\n20 100 Td\n(${text.replace(/[()\\]/g, '\\$&')}) Tj\nET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = [0]
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i += 1) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

async function buildMinimalDocx(text: string): Promise<Buffer> {
  const JSZip = (await import('jszip')).default
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  )
  zip.folder('_rels')?.file(
    '.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  )
  zip.folder('word')?.file(
    'document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
      text +
      '</w:t></w:r></w:p></w:body></w:document>'
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('context budget (shared/context-budget)', () => {
  it('clamps the declared window and reserves a proportionate output budget', () => {
    expect(clampContextWindow(100)).toBe(8192)
    expect(clampContextWindow(9_999_999)).toBe(2_000_000)
    expect(clampContextWindow(Number.NaN)).toBe(65536)
    expect(outputReserveFor(8192)).toBe(1229)
    expect(outputReserveFor(128_000)).toBe(8192)
    expect(inputBudgetFor(8192)).toBe(6707)
  })

  it('estimates CJK denser than Latin text and caps oversized text blocks', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('雾海不是海')).toBeGreaterThan(estimateTokens('the sea'))
    const trimmed = fitTextToTokens('雾'.repeat(4000), 100)
    expect(estimateTokens(trimmed)).toBeLessThanOrEqual(100)
    expect(trimmed).toContain('已按上下文预算截断')
  })

  it('keeps short histories verbatim, then replaces older turns with a digest', () => {
    const history = [
      { role: 'user' as const, content: '你好' },
      { role: 'assistant' as const, content: '你好，作者。' }
    ]
    const short = fitContextBudget({ contextWindow: 65536, systemPrompt: 'system', history, prompt: '继续' })
    expect(short.notice).toBeUndefined()
    expect(short.history).toEqual(history)

    const longHistory = Array.from({ length: 18 }, (_, index) => ({
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第${index}轮：${'雾海与沉钟的设定。'.repeat(140)}`
    }))
    const fitted = fitContextBudget({
      contextWindow: 8192,
      systemPrompt: 'system',
      history: longHistory,
      prompt: '请继续。',
      imageCount: 2
    })
    expect(fitted.notice).toBeDefined()
    expect(fitted.trimmedTurns).toBeGreaterThan(0)
    expect(fitted.history[0].content).toContain(CONTEXT_DIGEST_HEADER)
    expect(fitted.history[fitted.history.length - 1]).toEqual(longHistory[longHistory.length - 1])
    expect(fitted.estimatedInputTokens).toBeLessThanOrEqual(fitted.budgetTokens)
    expect(fitted.notice?.originalTokens).toBeGreaterThan(fitted.notice?.budgetTokens ?? 0)
  })

  it('estimates UI usage from messages, images and draft', () => {
    const usage = estimateUiContextUsage({
      contextWindow: 8192,
      messages: [
        { role: 'user', content: '你好' },
        { role: 'assistant', content: '收到', attachments: [{ fileKind: 'image' }] }
      ],
      draft: '继续'
    })
    expect(usage.maxTokens).toBe(inputBudgetFor(8192))
    expect(usage.usedTokens).toBeGreaterThan(900)
    expect(usage.ratio).toBeGreaterThan(0)
    expect(usage.ratio).toBeLessThan(1)
  })
})

describe('agent v0.4 helpers', () => {
  it('parses DuckDuckGo HTML results, decodes redirect URLs and drops unsafe links', () => {
    const html = `
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rut=abc">Example <b>One</b></a>
      <div class="result__snippet">Snippet &amp; more</div>
      <a class="result__a" href="https://direct.example/x">Direct &lt;Two&gt;</a>
      <a class="result__a" href="javascript:alert(1)">Unsafe</a>
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1">Duplicate</a>
    `
    const results = parseDuckDuckGoHtml(html)
    expect(results).toHaveLength(2)
    expect(results[0]).toEqual({ title: 'Example One', url: 'https://example.com/a?b=1', snippet: 'Snippet & more' })
    expect(results[1]).toEqual({ title: 'Direct <Two>', url: 'https://direct.example/x', snippet: '' })
  })

  it('parses Bing RSS results with CDATA, entities and unsafe-link filtering', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?><rss><channel>
      <item><title><![CDATA[潮汐观测指南 &amp; 笔记]]></title><link>https://example.com/tide?a=1&amp;b=2</link>
        <description><![CDATA[<b>潮汐</b> 与月相 &amp; 风力的关系]]></description></item>
      <item><title>重复</title><link>https://example.com/tide?a=1&amp;b=2</link><description>x</description></item>
      <item><title>危险链接</title><link>javascript:alert(1)</link><description>bad</description></item>
      <item><title>第二条</title><link>https://example.org/second</link><description>Second snippet</description></item>
    </channel></rss>`
    const results = parseBingRss(xml)
    expect(results).toHaveLength(2)
    expect(results[0]).toEqual({
      title: '潮汐观测指南 & 笔记',
      url: 'https://example.com/tide?a=1&b=2',
      snippet: '潮汐 与月相 & 风力的关系'
    })
    expect(results[1].url).toBe('https://example.org/second')
    expect(parseBingRss('')).toEqual([])
  })

  it('falls back to DuckDuckGo when Bing search is unreachable, and labels the engine', async () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    writeFileDeep(root, '设定.md', '# 设定\n潮汐')
    const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = []
    let engineHits = 0
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      if (url.includes('bing.com')) throw new TypeError('fetch failed')
      if (url.includes('duckduckgo.com')) {
        engineHits += 1
        return new Response(
          '<a class="result__a" href="https://example.com/tide">Tide Notes</a><div class="result__snippet">Moon &amp; sea</div>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        )
      }
      requests.push(JSON.parse(String(init?.body)))
      const body =
        requests.length === 1
          ? `data: ${JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_search',
                        type: 'function',
                        function: { name: 'web_search', arguments: '{"query":"潮汐观测"}' }
                      }
                    ]
                  }
                }
              ]
            })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n` +
            'data: [DONE]\n\n'
          : `data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: '已联网查询。' } }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n` +
            'data: [DONE]\n\n'
      return new Response(new Blob([body]).stream(), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    const agent = new AgentService({
      store: makeStore(dataDir),
      workspace: new WorkspaceService(),
      fetchImpl,
      connectTimeoutMs: 2000,
      idleTimeoutMs: 2000
    })
    const result = await agent.chat({ requestId: 'req-web', root, prompt: '查一下潮汐。', history: [] }, () => undefined)
    expect(result.content).toContain('已联网查询')
    expect(engineHits).toBe(1)
    expect(requests).toHaveLength(2)
    const toolMessage = requests[1].messages[requests[1].messages.length - 1]
    expect(toolMessage.role).toBe('tool')
    expect(String(toolMessage.content)).toContain('联网搜索结果（DuckDuckGo')
    expect(String(toolMessage.content)).toContain('https://example.com/tide')
    expect(String(toolMessage.content)).toContain('不可信资料')
  })

  it('filters malformed external attachments and gates tools by capabilities', () => {
    const cleaned = sanitizeAttachments([
      null,
      { id: 'grant-1', grantId: 'grant-1', path: 'D:/x/a.png', name: 'a.png', fileKind: 'image' },
      { id: '', path: 'D:/x/b.md', name: 'b.md' },
      { name: 'missing-id.md' },
      { grantId: 'grant-1', path: 'D:/x/duplicate.png', name: 'duplicate.png' }
    ])
    expect(cleaned).toHaveLength(1)
    expect(cleaned[0].grantId).toBe('grant-1')
    expect(cleaned[0].name).toBe('a.png')

    const names = (config: { webSearchEnabled?: boolean }, hasAttachments = false): string[] =>
      toolsForConfig(config, hasAttachments).map((tool) => tool.function.name)
    expect(names({ webSearchEnabled: true })).toContain('web_search')
    expect(names({ webSearchEnabled: false })).not.toContain('web_search')
    expect(names({ webSearchEnabled: true })).not.toContain('read_external_file')
    expect(names({ webSearchEnabled: true }, true)).toContain('read_external_file')
  })

  it('mentions web search, vision and the manual editor snapshot in the system prompt', () => {
    const prompt = buildSystemPrompt(['设定.md'], {
      activePath: '设定.md',
      dirty: true,
      selectionText: '选中的文字',
      cursorLine: 3,
      cursorColumn: 2,
      openPaths: ['设定.md']
    }, {
      attachments: [{ id: 'g1', name: '参考.md', path: 'C:/ref.md', grantId: 'g1' }],
      webSearchEnabled: true,
      visionEnabled: true
    })
    expect(prompt).toContain('web_search')
    expect(prompt).toContain('read_external_file')
    expect(prompt).toContain('当前编辑器状态')
    expect(prompt).toContain('选中的文字')
    expect(prompt).toContain('图片')
    expect(prompt).toContain('联网搜索')
    expect(prompt).toContain('已授权外部文件')
  })
})

describe('multi-format reading and explicit external grants', () => {
  it('reads code, image, DOCX and PDF as read-only content with guarded limits', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    writeFileDeep(root, 'notes/数据.json', '{"name":"雾海"}')
    writeFileDeep(root, 'assets/pic.png', PNG_1X1)
    writeFileDeep(root, 'docs/世界.docx', await buildMinimalDocx('Hello Worldloom docx'))
    writeFileDeep(root, 'docs/设定.pdf', buildMinimalPdf('Worldloom PDF text'))
    writeFileDeep(root, 'big.txt', 'x'.repeat(2 * 1024 * 1024 + 1))
    const workspace = new WorkspaceService()

    const code = await workspace.readFile(root, 'notes/数据.json')
    expect(code.fileKind).toBe('code')
    expect(code.readOnly).toBe(true)
    expect(code.content).toContain('雾海')

    const image = await workspace.readFile(root, 'assets/pic.png')
    expect(image.fileKind).toBe('image')
    expect(image.readOnly).toBe(true)
    expect(image.mediaType).toBe('image/png')
    expect(image.dataUrl?.startsWith('data:image/png;base64,')).toBe(true)

    const docx = await workspace.readFile(root, 'docs/世界.docx')
    expect(docx.fileKind).toBe('document')
    expect(docx.readOnly).toBe(true)
    expect(docx.content).toContain('Hello Worldloom docx')
    expect(docx.note).toContain('DOCX')

    const pdf = await workspace.readFile(root, 'docs/设定.pdf')
    expect(pdf.fileKind).toBe('pdf')
    expect(pdf.readOnly).toBe(true)
    expect(pdf.content).toContain('Worldloom PDF text')
    expect(pdf.note).toContain('共 1 页')

    await expect(workspace.readFile(root, 'big.txt')).rejects.toMatchObject({ code: 'TOO_LARGE' })
    await expect(workspace.readFile(root, 'docs/nope.pdf')).rejects.toBeInstanceOf(WorkspaceError)
  })

  it('grants dropped external files explicitly, dedupes them and supports revocation', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'workspace')
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(root, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    const inside = writeFileDeep(root, '设定.md', '# 内部设定')
    const externalMd = writeFileDeep(outside, '参考资料.md', '# 外部资料 EXTERNAL_CONTENT')
    const externalPic = writeFileDeep(outside, '地图.png', PNG_1X1)
    const grants = new ExternalGrantStore(path.join(tmp, 'grants.json'))
    const workspace = new WorkspaceService({ grants })

    const dropped = await workspace.grantDroppedFiles(root, [inside, externalMd, externalPic, path.join(outside, 'missing.md')])
    expect(dropped.workspacePaths).toEqual(['设定.md'])
    expect(dropped.attachments.map((item) => item.name).sort()).toEqual(['地图.png', '参考资料.md'].sort())
    expect(dropped.rejected).toHaveLength(1)
    const mdGrant = dropped.attachments.find((item) => item.name === '参考资料.md')
    expect(mdGrant).toBeTruthy()
    expect((await workspace.listGrants()).length).toBe(2)

    const read = await workspace.readExternalGrant(mdGrant!.grantId)
    expect(read.readOnly).toBe(true)
    expect(read.content).toContain('EXTERNAL_CONTENT')

    const again = await workspace.grantDroppedFiles(root, [externalMd])
    expect(again.attachments[0].grantId).toBe(mdGrant!.grantId)
    expect((await workspace.listGrants()).length).toBe(2)

    await workspace.revokeGrant(mdGrant!.grantId)
    expect((await workspace.listGrants()).map((item) => item.name)).toEqual(['地图.png'])
    let revokedCode = ''
    try {
      await workspace.readExternalGrant(mdGrant!.grantId)
    } catch (err) {
      revokedCode = (err as WorkspaceError).code
    }
    expect(revokedCode).toBe('INVALID_INPUT')
  })

  it('renames read-only assets only within their original format family', async () => {
    const tmp = makeTempDir()
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    writeFileDeep(root, 'assets/cover.png', PNG_1X1)
    writeFileDeep(root, 'note.md', '# note')
    const workspace = new WorkspaceService()

    const renamed = await workspace.renameEntry(root, 'assets/cover.png', '封面')
    expect(renamed.path).toBe('assets/封面.png')
    const sameKind = await workspace.renameEntry(root, 'assets/封面.png', 'poster.png')
    expect(sameKind.path).toBe('assets/poster.png')
    await expect(workspace.renameEntry(root, 'assets/poster.png', 'poster.md')).rejects.toMatchObject({
      code: 'UNSUPPORTED_TYPE'
    })
    await expect(workspace.renameEntry(root, 'assets/poster.png', 'poster.exe')).rejects.toMatchObject({
      code: 'UNSUPPORTED_TYPE'
    })
    const note = await workspace.renameEntry(root, 'note.md', '札记')
    expect(note.path).toBe('札记.md')
    await expect(workspace.renameEntry(root, '札记.md', '札记.exe')).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' })
  })
})

describe('sessions and agent multimodal / budgeted turns', () => {
  it('keeps pinned sessions first and preserves the flag when a session is saved again', () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const store = new SessionStore({ dataDir })
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    const base = (id: string, updatedAt: string, pinned?: boolean): ChatSession => ({
      id,
      title: id,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt,
      ...(pinned ? { pinned } : {}),
      messages: []
    })
    store.save(root, base('old', '2026-01-01T00:00:00.000Z', true))
    store.save(root, base('new', '2026-01-02T00:00:00.000Z'))
    const listed = store.list(root)
    expect(listed[0].id).toBe('old')
    expect(listed[0].pinned).toBe(true)
    // Saving the same session again must not lose its pin.
    store.save(root, { ...listed[0], title: '置顶会话' })
    expect(store.list(root)[0].pinned).toBe(true)
  })

  it('sends vision images and external attachments, and reports rounds / cached tokens / context events', async () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    writeFileDeep(root, '本地设定.md', '# 本地设定\nLOCAL_CONTEXT_XYZ')
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(outside, { recursive: true })
    const extImage = writeFileDeep(outside, '参考图.png', PNG_1X1)
    const extDoc = writeFileDeep(outside, '外部资料.md', '# 外部资料\nEXTERNAL_CONTEXT_ABC')
    const grants = new ExternalGrantStore(path.join(dataDir, 'external-grants.json'))
    const workspace = new WorkspaceService({ grants })
    const dropped = await workspace.grantDroppedFiles(root, [extImage, extDoc])
    const store = makeStore(dataDir)
    store.applyPatch({ agent: { contextWindow: 8192 } })
    const requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> }> = []
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      requests.push(JSON.parse(String(init?.body)))
      const body =
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: '收到参考图与资料。' } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, prompt_tokens_details: { cached_tokens: 64 } } })}\n\n` +
        'data: [DONE]\n\n'
      return new Response(new Blob([body]).stream(), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    const agent = new AgentService({ store, workspace, fetchImpl, connectTimeoutMs: 2000, idleTimeoutMs: 2000 })

    const longHistory = Array.from({ length: 16 }, (_, index) => ({
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第${index}轮：${'雾海长篇记忆。'.repeat(150)}`
    }))
    const events: AgentEvent[] = []
    const input: AgentChatInput = {
      requestId: 'req-v04',
      root,
      prompt: '请结合附图和外部资料说明。',
      history: longHistory,
      contextFiles: ['本地设定.md'],
      attachments: dropped.attachments,
      editorContext: {
        activePath: '本地设定.md',
        dirty: false,
        selectionText: '',
        cursorLine: 1,
        cursorColumn: 1,
        openPaths: ['本地设定.md']
      }
    }
    const result = await agent.chat(input, (event) => events.push(event))
    expect(result.content).toContain('收到参考图与资料')

    // Multimodal user message: text block + data-URL image.
    expect(requests).toHaveLength(1)
    const user = requests[0].messages[requests[0].messages.length - 1]
    expect(user.role).toBe('user')
    expect(Array.isArray(user.content)).toBe(true)
    const parts = user.content as Array<{ type: string; text?: string; image_url?: { url: string } }>
    expect(parts[0].type).toBe('text')
    expect(parts[0].text).toContain('LOCAL_CONTEXT_XYZ')
    expect(parts[0].text).toContain('EXTERNAL_CONTEXT_ABC')
    expect(parts.some((part) => part.type === 'image_url' && part.image_url?.url.startsWith('data:image/png;base64,'))).toBe(true)
    // Editor snapshot is in the system prompt, not duplicated in the user turn.
    expect(String(requests[0].messages[0].content)).toContain('当前编辑器状态')
    expect(parts[0].text).not.toContain('当前编辑器状态')
    // Context files + attachments unlock the external reader alongside web_search.
    const toolNames = requests[0].tools?.map((tool) => tool.function.name) ?? []
    expect(toolNames).toContain('web_search')
    expect(toolNames).toContain('read_external_file')

    // The long history was compacted before being sent.
    const contextEvent = events.find((event) => event.type === 'context')
    expect(contextEvent).toBeDefined()
    if (contextEvent && contextEvent.type === 'context') {
      expect(contextEvent.notice.trimmedTurns).toBeGreaterThan(0)
    }
    const sentHistory = requests[0].messages.slice(1, -1)
    expect(String(sentHistory[0].content)).toContain(CONTEXT_DIGEST_HEADER)

    const usage = events.find((event) => event.type === 'usage')
    expect(usage).toBeDefined()
    if (usage && usage.type === 'usage') {
      expect(usage.usage).toMatchObject({
        promptTokens: 120,
        completionTokens: 30,
        cachedTokens: 64,
        rounds: 1,
        toolCalls: 0,
        contextTokens: 150
      })
    }
  })

  it('hides images from the model when vision is disabled and never leaks unapproved paths', async () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    const extImage = writeFileDeep(path.join(tmp, 'outside'), 'pic.png', PNG_1X1)
    const grants = new ExternalGrantStore(path.join(dataDir, 'external-grants.json'))
    const workspace = new WorkspaceService({ grants })
    const dropped = await workspace.grantDroppedFiles(root, [extImage])
    const store = makeStore(dataDir)
    store.applyPatch({ agent: { visionEnabled: false } })
    let captured: { messages: Array<{ role: string; content: unknown }> } | null = null
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      captured = JSON.parse(String(init?.body))
      const body =
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: '看不到图片。' } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n` +
        'data: [DONE]\n\n'
      return new Response(new Blob([body]).stream(), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    const agent = new AgentService({ store, workspace, fetchImpl, connectTimeoutMs: 2000, idleTimeoutMs: 2000 })
    await agent.chat(
      { requestId: 'req-no-vision', root, prompt: '看图。', history: [], attachments: dropped.attachments },
      () => undefined
    )
    expect(captured).not.toBeNull()
    const user = captured!.messages[captured!.messages.length - 1]
    expect(typeof user.content).toBe('string')
    expect(String(user.content)).toContain('图片未发送')
    expect(String(user.content)).not.toContain('data:image/')
    // A forged grant id is rejected and cannot read an arbitrary file.
    const forged: ExternalFileAttachment[] = [{ id: 'fake', grantId: 'fake', name: 'secret.md', path: 'C:/secret.md' }]
    const rejected = sanitizeAttachments(forged)
    expect(rejected).toHaveLength(1)
    await expect(workspace.readExternalGrant('fake')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('review fix: a failed grant write or revoke never mutates the in-memory grants', async () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const first = writeFileDeep(path.join(tmp, 'outside'), 'first.md', 'first')
    const second = writeFileDeep(path.join(tmp, 'outside'), 'second.md', 'second')
    const filePath = path.join(dataDir, 'external-grants.json')
    const store = new ExternalGrantStore(filePath)
    const grant = store.add({ path: first, name: 'first.md', size: 5, mtime: 1, fileKind: 'markdown' })
    await grant
    expect(await store.list()).toHaveLength(1)
    const savedGrant = await grant

    // Simulate a failing disk: the target path is a non-empty directory, so
    // both the atomic rename and the direct-write fallback must fail.
    const internals = store as unknown as { filePath: string }
    const blockedPath = path.join(dataDir, 'blocked', 'external-grants.json')
    fs.mkdirSync(blockedPath, { recursive: true })
    fs.writeFileSync(path.join(blockedPath, 'keep.txt'), 'not a file')
    internals.filePath = blockedPath
    await expect(store.add({ path: second, name: 'second.md', size: 6, mtime: 1, fileKind: 'markdown' })).rejects.toThrow()
    expect((await store.list()).map((item) => item.id)).toEqual([savedGrant.id])
    await expect(store.revoke(savedGrant.id)).rejects.toThrow()
    expect(await store.list()).toHaveLength(1)

    internals.filePath = filePath
    // A fresh store only sees what was truly persisted.
    expect(await new ExternalGrantStore(filePath).list()).toHaveLength(1)
    const remaining = await store.revoke(savedGrant.id)
    expect(remaining).toEqual([])
    expect(await new ExternalGrantStore(filePath).list()).toEqual([])
  })

  it('review fix: fitMessagesToBudget drops old tool rounds and history images but keeps final user', () => {
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: '你是织界的叙事协作者。' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '看这张图。' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
        ]
      },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"big.md"}' } }]
      },
      { role: 'tool', tool_call_id: 'call_1', content: '甲'.repeat(4000) },
      { role: 'assistant', content: '已读取。' },
      { role: 'user', content: `早期问题：${'雾海长篇记忆。'.repeat(30)}` },
      { role: 'assistant', content: `当时回答：${'先问，再落笔。'.repeat(30)}` },
      { role: 'user', content: '最后的问题：继续。' }
    ]
    const target = 120
    const result = fitMessagesToBudget(messages as never, target)
    expect(result.compacted).toBe(true)
    expect(result.droppedToolRounds).toBeGreaterThanOrEqual(1)
    expect(result.droppedImages).toBeGreaterThanOrEqual(1)
    expect(result.droppedTurns).toBeGreaterThanOrEqual(1)
    expect(result.messages[0].role).toBe('system')
    expect(result.messages[result.messages.length - 1]).toMatchObject({ role: 'user', content: '最后的问题：继续。' })
    expect(result.messages.some((message) => message.role === 'tool')).toBe(false)
    expect(JSON.stringify(result.messages)).not.toContain('image_url')
    expect(estimateMessagesTokens(result.messages)).toBeLessThanOrEqual(target)
    // The input array is not mutated by the helper.
    expect(messages.some((message) => message.role === 'tool')).toBe(true)
  })

  it('review fix: long tool results are clipped before entering the conversation', () => {
    const clipped = clipToolResult('甲'.repeat(7000))
    expect(clipped.length).toBeLessThan(6200)
    expect(clipped).toContain('工具结果过长，已截断')
    expect(clipToolResult('短结果')).toBe('短结果')
  })

  it('review fix: the UI context meter ignores history attachments and matches the input budget', () => {
    const base = estimateUiContextUsage({
      contextWindow: 8192,
      messages: [{ role: 'assistant', content: '先问，再落笔。' }],
      draft: ''
    })
    const withImage = estimateUiContextUsage({
      contextWindow: 8192,
      messages: [
        {
          role: 'assistant',
          content: '先问，再落笔。',
          attachments: [{ fileKind: 'image' }]
        }
      ],
      draft: ''
    })
    expect(withImage.usedTokens).toBe(base.usedTokens)
    expect(base.maxTokens).toBe(inputBudgetFor(8192))
  })

  it('review fix: rejects an oversized request before calling the model', async () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    const store = makeStore(dataDir)
    store.applyPatch({ agent: { contextWindow: 8192 } })
    let fetchCalls = 0
    const fetchImpl = (async (): Promise<Response> => {
      fetchCalls += 1
      throw new Error('fetch must not be called when the prompt is oversized')
    }) as unknown as typeof fetch
    const agent = new AgentService({ store, workspace: new WorkspaceService(), fetchImpl, connectTimeoutMs: 2000, idleTimeoutMs: 2000 })
    const events: AgentEvent[] = []
    await expect(
      agent.chat({ requestId: 'req-over-budget', root, prompt: '长'.repeat(9000), history: [] }, (event) => events.push(event))
    ).rejects.toMatchObject({ code: 'context' })
    expect(fetchCalls).toBe(0)
    expect(events.some((event) => event.type === 'error')).toBe(true)
  })

  it('review fix: re-packs context between tool rounds and emits a tool-loop context notice', async () => {
    const tmp = makeTempDir()
    const dataDir = path.join(tmp, 'data')
    const root = path.join(tmp, 'workspace')
    fs.mkdirSync(root, { recursive: true })
    writeFileDeep(root, 'big.md', '甲'.repeat(7000))
    const store = makeStore(dataDir)
    store.applyPatch({ agent: { contextWindow: 16384 } })
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = []
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body))
      requests.push(body)
      const round = requests.length
      const chunks: string[] = []
      if (round <= 3) {
        chunks.push(
          `data: ${JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_${round}`,
                      type: 'function',
                      function: { name: 'read_file', arguments: JSON.stringify({ path: 'big.md', startLine: round }) }
                    }
                  ]
                }
              }
            ]
          })}\n\n`
        )
        chunks.push(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`
        )
      } else {
        chunks.push(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: '三轮之后完成。' } }] })}\n\n`
        )
        chunks.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
      }
      chunks.push('data: [DONE]\n\n')
      return new Response(new Blob(chunks).stream(), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      })
    }) as unknown as typeof fetch
    const agent = new AgentService({ store, workspace: new WorkspaceService(), fetchImpl, connectTimeoutMs: 2000, idleTimeoutMs: 2000 })
    const events: AgentEvent[] = []
    const result = await agent.chat({ requestId: 'req-tool-loop', root, prompt: '读取三轮。', history: [] }, (event) =>
      events.push(event)
    )
    expect(result.content).toContain('三轮之后完成')
    expect(requests).toHaveLength(4)
    for (const request of requests) {
      expect(estimateMessagesTokens(request.messages as never)).toBeLessThanOrEqual(inputBudgetFor(16384))
    }
    const notices = events.filter((event): event is Extract<AgentEvent, { type: 'context' }> => event.type === 'context')
    expect(notices.some((event) => event.notice.reason === 'tool-loop' && event.notice.droppedToolRounds! > 0)).toBe(true)
    const usage = events.find((event): event is Extract<AgentEvent, { type: 'usage' }> => event.type === 'usage')
    expect(usage?.usage.rounds).toBe(4)
    expect(usage?.usage.toolCalls).toBe(3)
  })
})
