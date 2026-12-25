import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type {
  AgentChatInput,
  AgentChatResult,
  AgentEvent,
  EditorContextSnapshot,
  FileProposal,
  HistoryTurn,
  ModelListResult,
  ProposalMode,
  TestConnectionResult,
  ToolActivity
} from '@shared/types'
import { sanitizeRelativePath } from '@shared/paths'
import { formatBytes } from './fs-utils'
import type { SettingsStore } from './storage'
import { DEFAULT_AGENT_MODEL, isLocalBaseUrl, modelsUrl, normalizeBaseUrl } from './url'
import { MAX_FILE_BYTES, WorkspaceError, normalizeProposalPath, type WorkspaceService } from './workspace'
import type { TreeNode } from '@shared/types'

/* -------------------------------------------------------------------------- */
/*  Tunables                                                                  */
/* -------------------------------------------------------------------------- */

/** A repeated identical tool call is rejected from this repetition on. */
export const LOOP_GUARD_ERROR_AT = 4
/** Reaching this many identical repetitions aborts the whole turn. */
export const LOOP_GUARD_ABORT_AT = 8
export const MAX_CONTEXT_FILE_CHARS = 8000
export const MAX_READ_FILE_CHARS = 12000
export const MAX_LIST_ENTRIES = 300
export const MAX_SEARCH_RESULTS_SHOWN = 40
export const MAX_FIND_RESULTS_SHOWN = 60
export const SELECTION_TEXT_LIMIT = 4000
export const MODELS_TIMEOUT_MS = 10_000
export const CONNECT_TIMEOUT_MS = 30_000
export const IDLE_TIMEOUT_MS = 90_000

/* -------------------------------------------------------------------------- */
/*  Errors                                                                    */
/* -------------------------------------------------------------------------- */

export type AgentErrorCode =
  | 'config'
  | 'network'
  | 'timeout'
  | 'http'
  | 'aborted'
  | 'protocol'
  | 'workspace'
  | 'tool'
  | 'loop'

/** Error carrying a stable code and an already user-readable (Chinese) message. */
export class AgentError extends Error {
  readonly code: AgentErrorCode
  readonly status?: number

  constructor(code: AgentErrorCode, message: string, status?: number) {
    super(message)
    this.name = 'AgentError'
    this.code = code
    if (status !== undefined) this.status = status
  }
}

/* -------------------------------------------------------------------------- */
/*  OpenAI-compatible wire types                                              */
/* -------------------------------------------------------------------------- */

export interface ChatToolCallDelta {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

export interface ChatDelta {
  role?: string
  content?: string | null
  reasoning_content?: string | null
  tool_calls?: ChatToolCallDelta[]
}

export interface ChatUsageRaw {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
}

export interface ChatCompletionChunk {
  choices?: {
    index?: number
    delta?: ChatDelta
    message?: ChatDelta
    finish_reason?: string | null
  }[]
  usage?: ChatUsageRaw | null
  error?: { message?: string; type?: string; code?: string | number | null } | string | null
}

export interface StreamedToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface StreamUsage {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
}

export interface OpenAIToolDef {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export type OpenAIMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: StreamedToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

export interface StreamChatResult {
  content: string
  reasoning: string
  toolCalls: StreamedToolCall[]
  finishReason: string | null
  usage: StreamUsage | null
}

/* -------------------------------------------------------------------------- */
/*  SSE parsing                                                               */
/* -------------------------------------------------------------------------- */

export interface SseEvent {
  event?: string
  data: string
}

/**
 * Parse complete Server-Sent Events from a text buffer.
 * Returns the parsed events plus the unconsumed tail (an event split across chunks).
 * Never throws: blank blocks, comments (`: keep-alive`) and blocks without `data` are skipped.
 */
export function parseSseChunk(buffer: string): { events: SseEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const blocks = normalized.split('\n\n')
  const rest = blocks.pop() ?? ''
  const events: SseEvent[] = []
  for (const block of blocks) {
    if (!block.trim()) continue
    let eventName: string | undefined
    const dataLines: string[] = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'data') dataLines.push(value)
      else if (field === 'event') eventName = value
    }
    if (dataLines.length === 0) continue
    const data = dataLines.join('\n')
    if (!data) continue // a bare `data:` block carries no payload; treat as keep-alive
    events.push(eventName ? { event: eventName, data } : { data })
  }
  return { events, rest }
}

/**
 * Accumulate streamed `delta.tool_calls` fragments into complete calls keyed by index.
 * `id` is taken from the first non-empty fragment; `name` is set once (or appended when a
 * provider splits it) and `arguments` is concatenated in arrival order.
 */
export function applyToolCallDeltas(
  accumulator: Map<number, StreamedToolCall>,
  deltas: ChatToolCallDelta[] | undefined
): void {
  if (!Array.isArray(deltas)) return
  for (const delta of deltas) {
    if (!delta || typeof delta !== 'object') continue
    const index = typeof delta.index === 'number' && Number.isFinite(delta.index) ? delta.index : accumulator.size
    let entry = accumulator.get(index)
    if (!entry) {
      entry = { id: '', type: 'function', function: { name: '', arguments: '' } }
      accumulator.set(index, entry)
    }
    if (typeof delta.id === 'string' && delta.id && !entry.id) entry.id = delta.id
    const name = delta.function?.name
    if (typeof name === 'string' && name) {
      if (!entry.function.name) entry.function.name = name
      else if (name !== entry.function.name) entry.function.name += name
    }
    const args = delta.function?.arguments
    if (typeof args === 'string' && args) entry.function.arguments += args
  }
}

function mapUsage(raw: ChatUsageRaw | null | undefined): StreamUsage | null {
  if (!raw || typeof raw !== 'object') return null
  const usage: StreamUsage = {}
  if (typeof raw.prompt_tokens === 'number' && Number.isFinite(raw.prompt_tokens)) usage.promptTokens = raw.prompt_tokens
  if (typeof raw.completion_tokens === 'number' && Number.isFinite(raw.completion_tokens)) {
    usage.completionTokens = raw.completion_tokens
  }
  if (typeof raw.total_tokens === 'number' && Number.isFinite(raw.total_tokens)) usage.totalTokens = raw.total_tokens
  return Object.keys(usage).length ? usage : null
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

function extractErrorMessage(bodyText: string): string {
  const text = (bodyText ?? '').trim()
  if (!text) return ''
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown }
    const candidate =
      typeof parsed?.error === 'object' && parsed.error
        ? parsed.error.message
        : typeof parsed?.error === 'string'
          ? parsed.error
          : parsed?.message
    if (typeof candidate === 'string' && candidate.trim()) return truncate(candidate.trim().replace(/\s+/g, ' '), 200)
  } catch {
    /* not JSON */
  }
  return truncate(text.replace(/\s+/g, ' '), 200)
}

/** Map an HTTP error status from an OpenAI-compatible endpoint to a readable Chinese message. */
export function httpErrorMessage(status: number, bodyText: string): string {
  const excerpt = extractErrorMessage(bodyText)
  switch (status) {
    case 400:
      return `请求参数有误（HTTP 400）${excerpt ? `：${excerpt}` : '，请检查模型名称或接口地址。'}`
    case 401:
      return 'API 密钥无效或已失效（HTTP 401），请在设置中检查密钥是否正确。'
    case 403:
      return `没有权限访问该模型或接口（HTTP 403）${excerpt ? `：${excerpt}` : '，请检查密钥权限。'}`
    case 404:
      return '接口地址或模型不存在（HTTP 404），请检查 Base URL 与模型名称。'
    case 429:
      return '请求过于频繁或账户额度不足（HTTP 429），请稍后重试。'
    default:
      if (status >= 500) return `模型服务暂时不可用（HTTP ${status}），请稍后重试。`
      return `请求失败（HTTP ${status}）${excerpt ? `：${excerpt}` : '。'}`
  }
}

/* -------------------------------------------------------------------------- */
/*  Streaming chat completion                                                 */
/* -------------------------------------------------------------------------- */

export interface StreamChatOptions {
  baseUrl: string
  apiKey?: string | null
  model: string
  temperature?: number
  messages: OpenAIMessage[]
  tools?: OpenAIToolDef[]
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  onDelta?: (text: string) => void
  onThinking?: (text: string) => void
}

/**
 * POST an OpenAI-compatible streaming chat completion and accumulate the result.
 * - emits text deltas (`delta.content`) and reasoning (`delta.reasoning_content`)
 * - accumulates fragmented `delta.tool_calls` by index
 * - stops at `data: [DONE]`, tolerates malformed SSE blocks
 * - maps HTTP / network / timeout failures to readable Chinese `AgentError`s
 * - falls back to a non-streaming JSON body if a proxy ignores `stream: true`
 */
export async function streamOpenAIChat(options: StreamChatOptions): Promise<StreamChatResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  let baseUrl: string
  try {
    baseUrl = normalizeBaseUrl(options.baseUrl)
  } catch (err) {
    throw new AgentError('config', err instanceof Error ? err.message : 'API 地址配置无效。')
  }
  const external = options.signal
  if (external?.aborted) throw new AgentError('aborted', '已中止生成。')

  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const arm = (ms: number): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, ms)
  }
  const onExternalAbort = (): void => controller.abort()
  external?.addEventListener('abort', onExternalAbort, { once: true })
  const cleanup = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    external?.removeEventListener('abort', onExternalAbort)
  }

  const idleMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS
  try {
    arm(options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS)
    const body: Record<string, unknown> = {
      model: options.model,
      messages: options.messages,
      temperature: typeof options.temperature === 'number' ? options.temperature : 0.7,
      stream: true,
      stream_options: { include_usage: true }
    }
    if (options.tools && options.tools.length) {
      body.tools = options.tools
      body.tool_choice = 'auto'
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream'
    }
    if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`

    let res: Response
    try {
      res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      })
    } catch {
      if (timedOut) throw new AgentError('timeout', '连接模型服务超时，请检查网络或稍后重试。')
      if (external?.aborted) throw new AgentError('aborted', '已中止生成。')
      throw new AgentError('network', '无法连接模型服务，请检查网络连接与 Base URL 是否正确。')
    }
    arm(idleMs)

    if (!res.ok) {
      let text = ''
      try {
        text = await res.text()
      } catch {
        /* body may be unavailable */
      }
      throw new AgentError('http', httpErrorMessage(res.status, text), res.status)
    }

    const result: StreamChatResult = {
      content: '',
      reasoning: '',
      toolCalls: [],
      finishReason: null,
      usage: null
    }
    const toolAcc = new Map<number, StreamedToolCall>()
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()

    // Some proxies ignore stream:true and answer with a plain JSON completion.
    if (contentType.includes('application/json')) {
      let json: ChatCompletionChunk
      try {
        json = (await res.json()) as ChatCompletionChunk
      } catch {
        throw new AgentError('protocol', '模型服务返回了无法解析的响应。')
      }
      throwIfChunkError(json)
      if (json.usage) result.usage = mapUsage(json.usage)
      const choice = json.choices?.[0]
      const message = choice?.message
      if (message) {
        if (typeof message.content === 'string' && message.content) {
          result.content = message.content
          options.onDelta?.(message.content)
        }
        if (typeof message.reasoning_content === 'string' && message.reasoning_content) {
          result.reasoning = message.reasoning_content
          options.onThinking?.(message.reasoning_content)
        }
        if (Array.isArray(message.tool_calls)) {
          for (const call of message.tool_calls) applyToolCallDeltas(toolAcc, [{ ...call, index: toolAcc.size }])
        }
      }
      if (typeof choice?.finish_reason === 'string') result.finishReason = choice.finish_reason
      result.toolCalls = finishToolCalls(toolAcc)
      return result
    }

    if (!res.body) throw new AgentError('protocol', '模型服务没有返回响应内容。')
    const reader = res.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let done = false
    let sawData = false
    try {
      while (!done) {
        let read: { done: boolean; value?: Uint8Array }
        try {
          read = await reader.read()
        } catch {
          if (timedOut) throw new AgentError('timeout', '等待模型响应超时，请稍后重试。')
          if (external?.aborted) throw new AgentError('aborted', '已中止生成。')
          throw new AgentError('network', '与模型服务的连接中断，请检查网络后重试。')
        }
        if (read.done) break
        arm(idleMs)
        if (read.value) buffer += decoder.decode(read.value, { stream: true })
        const parsed = parseSseChunk(buffer)
        buffer = parsed.rest
        for (const event of parsed.events) {
          if (external?.aborted) throw new AgentError('aborted', '已中止生成。')
          if (event.data === '[DONE]') {
            done = true
            break
          }
          if (event.data.trim() === '') continue
          let chunk: ChatCompletionChunk
          try {
            chunk = JSON.parse(event.data) as ChatCompletionChunk
          } catch {
            continue // tolerate keep-alives / malformed blocks
          }
          sawData = true
          throwIfChunkError(chunk)
          if (chunk.usage) {
            const mapped = mapUsage(chunk.usage)
            if (mapped) result.usage = mapped
          }
          const choice = chunk.choices?.[0]
          if (!choice) continue
          const delta = choice.delta
          if (delta) {
            if (typeof delta.content === 'string' && delta.content) {
              result.content += delta.content
              options.onDelta?.(delta.content)
            }
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
              result.reasoning += delta.reasoning_content
              options.onThinking?.(delta.reasoning_content)
            }
            applyToolCallDeltas(toolAcc, delta.tool_calls)
          }
          if (typeof choice.finish_reason === 'string' && choice.finish_reason) result.finishReason = choice.finish_reason
        }
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        /* already closed */
      }
    }
    if (external?.aborted) throw new AgentError('aborted', '已中止生成。')
    if (!sawData && !result.content && result.toolCalls.length === 0 && !result.finishReason) {
      // An empty 200 stream is not a useful answer; report it instead of silently finishing.
      throw new AgentError('protocol', '模型服务返回了空响应，请检查模型名称或稍后重试。')
    }
    result.toolCalls = finishToolCalls(toolAcc)
    return result
  } finally {
    cleanup()
  }
}

function throwIfChunkError(chunk: ChatCompletionChunk): void {
  const err = chunk?.error
  if (!err) return
  const message =
    typeof err === 'string'
      ? err
      : typeof err.message === 'string' && err.message
        ? err.message
        : '未知错误'
  throw new AgentError('http', `模型服务返回错误：${truncate(message, 200)}`)
}

function finishToolCalls(acc: Map<number, StreamedToolCall>): StreamedToolCall[] {
  return [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, call]) => ({
      id: call.id || `call_${index}_${randomUUID().slice(0, 8)}`,
      type: 'function' as const,
      function: { name: call.function.name.trim(), arguments: call.function.arguments }
    }))
    .filter((call) => call.function.name.length > 0)
}

/* -------------------------------------------------------------------------- */
/*  Tools                                                                     */
/* -------------------------------------------------------------------------- */

export const AGENT_TOOLS: OpenAIToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        '列出工作区中的文件与文件夹（可按子目录过滤）。当你不确定工作区里有哪些文件时，先调用它；不要凭空假设文件名。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '可选：只列出该工作区相对路径下的内容；省略则列出整个工作区。'
          }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        '读取工作区内一个 .md / .markdown / .txt 文件的真实内容（可指定行号范围）。引用文件内容前必须先读取它，绝不能假装读取。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区相对路径，例如 03-人物/林栖.md' },
          start_line: { type: 'integer', description: '可选：起始行号（从 1 开始，包含）' },
          end_line: { type: 'integer', description: '可选：结束行号（包含）' }
        },
        required: ['path'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_project',
      description: '在工作区的所有 Markdown/文本文件中搜索关键词（大小写不敏感），返回文件路径、行号与匹配片段。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要搜索的关键词或短语' }
        },
        required: ['query'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'find_files',
      description:
        '按关键词或简单通配符查找工作区里的文件与文件夹，只返回路径（不读取内容）。pattern 可以是普通子串（如 林栖、雾海），也可以包含 *、**、? 通配符（如 03-人物/*.md、*.txt）。',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: '要匹配的关键词或通配模式，例如 人物、*.md、03-*/林*.md'
          }
        },
        required: ['pattern'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_editor_context',
      description:
        '获取作者编辑器当前的状态快照（无参数）：激活的文件、是否有未保存修改、光标行列、选中文本（可能截断）、已打开的文件标签。每次对话开始时系统消息中也会附带最新快照。',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'propose_file',
      description:
        '生成一个“候选文件提案”交给作者确认（提案不会自动保存，作者在界面上确认后才会写入工作区）。所有对工作区文件的写入都必须通过本工具，禁止直接声称已保存。路径没有扩展名时自动补 .md。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '工作区相对路径，例如 03-人物/林栖.md。没有扩展名时自动补 .md；仅支持 .md/.markdown/.txt。'
          },
          mode: {
            type: 'string',
            enum: ['create', 'replace', 'append'],
            description:
              'create：新建文件（目标必须尚不存在）；replace：整文件替换（目标必须已存在，content 为完整新内容）；append：在已有内容末尾追加（content 仅为追加的部分）。'
          },
          content: { type: 'string', description: '要写入的完整文本（append 模式下仅为追加的部分）' },
          summary: { type: 'string', description: '一句话说明这次改动，会显示在提案卡片上' },
          rationale: { type: 'string', description: '可选：为什么这样改（改动理由）' }
        },
        required: ['path', 'mode', 'content', 'summary'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'propose_edit',
      description:
        '通过“局部替换”生成一个候选修改提案交给作者确认（不会自动保存）。先用 read_file 读取文件最新内容，再给出要查找的原文片段 old_text 和新片段 new_text。old_text 必须在文件中恰好出现一次（除非 replace_all 为 true）；找不到或出现多次都会报错，不会生成提案。仅支持 .md / .markdown / .txt 文件。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区相对路径，例如 03-人物/林栖.md（无扩展名时自动补 .md）' },
          old_text: {
            type: 'string',
            description: '要在文件中原样查找的文本（区分大小写与空白，必须与 read_file 看到的内容一致，不能为空）'
          },
          new_text: { type: 'string', description: '用来替换 old_text 的新文本' },
          replace_all: {
            type: 'boolean',
            description: '可选：为 true 时替换所有出现位置（默认 false，此时 old_text 必须只出现一次）'
          },
          summary: { type: 'string', description: '一句话说明这次改动，会显示在提案卡片上' },
          rationale: { type: 'string', description: '可选：为什么这样改（改动理由）' }
        },
        required: ['path', 'old_text', 'new_text', 'summary'],
        additionalProperties: false
      }
    }
  }
]

const TOOL_LABELS: Record<string, string> = {
  list_files: '查看工作区文件',
  read_file: '读取文件',
  search_project: '搜索工作区',
  find_files: '查找文件',
  get_editor_context: '查看编辑器状态',
  propose_file: '生成修改提案',
  propose_edit: '生成局部修改提案'
}

/* -------------------------------------------------------------------------- */
/*  System prompt                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Build the system prompt for the writing collaborator.
 * `filePaths` is the actual current file list of the workspace (may be empty).
 */
export function formatEditorContextBlock(editorContext?: EditorContextSnapshot | null): string {
  if (!editorContext || typeof editorContext !== 'object') return ''
  const active = typeof editorContext.activePath === 'string' && editorContext.activePath.trim() ? editorContext.activePath.trim() : null
  const openPaths = Array.isArray(editorContext.openPaths)
    ? editorContext.openPaths.filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim())
    : []
  const lineNo =
    typeof editorContext.cursorLine === 'number' && Number.isFinite(editorContext.cursorLine) && editorContext.cursorLine > 0
      ? Math.floor(editorContext.cursorLine)
      : 1
  const colNo =
    typeof editorContext.cursorColumn === 'number' && Number.isFinite(editorContext.cursorColumn) && editorContext.cursorColumn > 0
      ? Math.floor(editorContext.cursorColumn)
      : 1
  const dirty = editorContext.dirty === true
  const selection = typeof editorContext.selectionText === 'string' ? editorContext.selectionText : ''

  const lines: string[] = []
  lines.push('## 当前编辑器状态（作者编辑器的实时快照，仅代表快照时刻，可能已变化）')
  if (active) {
    lines.push(`- 当前激活文件：${active}（${dirty ? '有未保存的修改' : '已保存'}）`)
  } else {
    lines.push('- 当前没有激活的文件。')
  }
  lines.push(`- 光标位置：第 ${lineNo} 行，第 ${colNo} 列`)
  if (selection.trim()) {
    const clipped = selection.length > SELECTION_TEXT_LIMIT
    const shown = clipped ? selection.slice(0, SELECTION_TEXT_LIMIT) : selection
    lines.push(`- 当前选中的文本${clipped ? `（已截断，仅保留前 ${SELECTION_TEXT_LIMIT} 个字符）` : ''}：`)
    lines.push('```text')
    lines.push(shown)
    lines.push('```')
  } else {
    lines.push('- 当前没有选中文本。')
  }
  if (openPaths.length) {
    const shownPaths = openPaths.slice(0, 30)
    lines.push(`- 打开的文件标签（共 ${openPaths.length} 个）：${shownPaths.join('、')}${openPaths.length > shownPaths.length ? ' …' : ''}`)
  }
  if (dirty) {
    lines.push(
      '- 注意：当前激活文件有未保存的修改。除了上面展示的选中文本，你无法看到未保存的缓冲区内容；如需读取内容，请用 read_file 读取磁盘上已保存的版本，并不要声称看到了未保存的全文。'
    )
  } else {
    lines.push('- 快照不包含文件全文；如需读取文件内容，请使用 read_file（以磁盘已保存版本为准）。')
  }
  return lines.join('\n')
}

/**
 * Build the system prompt for the writing collaborator.
 * `filePaths` is the actual current file list of the workspace (may be empty).
 * `editorContext` is the editor snapshot forwarded with the chat turn (optional).
 */
export function buildSystemPrompt(filePaths: string[] = [], editorContext?: EditorContextSnapshot | null): string {
  const MAX_LISTED = 200
  const listed = filePaths.slice(0, MAX_LISTED).map((p) => `- ${p}`)
  if (filePaths.length > MAX_LISTED) listed.push(`- …（其余 ${filePaths.length - MAX_LISTED} 个文件未列出，可用 list_files 或 find_files 查看）`)
  const filesBlock = listed.length ? listed.join('\n') : '（工作区暂时没有任何文件）'
  const editorBlock = formatEditorContextBlock(editorContext)
  const editorSection = editorBlock ? `\n\n${editorBlock}` : ''
  return `你是 Worldloom（织界）的中文写作协作者，陪伴作者进行世界观、人物、设定、场景与正文的创作。

## 工作原则

1. **先查再答**：需要了解工作区内容时，先调用 list_files / find_files / read_file / search_project 获取真实内容。不得假装读取文件，也不得编造文件里不存在的设定、句子或文件路径。引用作品内容时以工具返回的结果为准。
2. **所有写入只能通过 propose_file 或 propose_edit**：你无法直接修改、创建或删除文件。这两个工具只会生成“候选提案”，由作者在界面上确认后才会写入；在提案被确认前，绝不要声称文件已经保存、已修改或已创建。
3. **提案数量**：一轮对话中可以提出多处候选提案，数量不限，但每一处都应当是必要且克制的修改；不要用多个提案重复同一文件的同一修改，也不要为了凑数而拆分提案。
4. **保留原意与既有设定**：尊重作者的语气、视角、用词与原文结构；默认做增量、克制的修改。发现与既有设定冲突时，先指出冲突并询问，不要擅自覆盖正典（canon）设定，也不要删除作者已有的内容，除非作者明确要求。
5. **直接回答无需工具**：一般的问答、头脑风暴、起名、评价或润色建议，直接在回复中回答即可，不必调用工具，也不必为了“看起来认真”而反复读取文件。
6. **工具使用要克制**：先定位再精读；同一文件不要无目的地反复读取；搜索无结果时换更短的关键词再试。同一工具用相同参数重复调用不会得到新结果——如果结果已经足够，就直接继续下一步或作答。
7. **编辑器状态**：每条用户消息前都附带了作者编辑器的当前快照（激活文件、是否有未保存修改、光标行列、选中文本、打开的文件标签）。你也可以随时调用无参数的 get_editor_context 获取随本次对话附带的最新快照。快照只包含选中文本，不代表文件全文；不要把未保存的缓冲区内容当成已保存的文件内容。
8. **提案写法**：
   - propose_file：create 新建文件（目标必须不存在）；replace 整文件替换（content 必须是完整的新内容，目标必须已存在）；append 在文件末尾追加（content 只是追加的部分）。
   - propose_edit：局部替换。先用 read_file 读取文件最新内容，old_text 必须与文件中的原文完全一致（区分大小写与空白），且默认必须只出现一次；确实需要替换多处时才把 replace_all 设为 true；找不到或出现多次时工具会报错，不会生成提案。
   - path 使用工作区内的相对路径（如 \`03-人物/林栖.md\`），不要使用绝对路径或 ..；没有扩展名时自动补 .md。
   - summary 用一句话说明改了什么；rationale 说明为什么改。
   - 修改已有文件前必须先 read_file 读取最新内容；提案后请在回复中简要说明改动要点。

## 回复要求

- 使用中文（除非作者明确要求其他语言）。
- 真诚、具体、不空泛；不要堆砌形容词，不要用“作为一个 AI”之类的套话。
- 如果工具调用失败，读懂错误信息后修正重试；无法完成时如实告诉作者原因。${editorSection}

## 当前工作区文件（实时列表，仅路径；内容请用工具读取）

${filesBlock}`
}

/* -------------------------------------------------------------------------- */
/*  AgentService                                                              */
/* -------------------------------------------------------------------------- */

export interface AgentTestPatch {
  baseUrl?: string
  model?: string
  apiKey?: string | null
}

/** Patch accepted by `listModels`: only the connection fields, never the model name. */
export interface AgentModelsPatch {
  baseUrl?: string
  apiKey?: string | null
}

export interface AgentServiceOptions {
  store: SettingsStore
  workspace: WorkspaceService
  fetchImpl?: typeof fetch
  now?: () => number
  makeId?: (prefix: string) => string
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  modelsTimeoutMs?: number
}

interface FlatEntry {
  path: string
  type: 'file' | 'folder'
  size?: number
}

function flattenTree(nodes: TreeNode[], out: FlatEntry[] = []): FlatEntry[] {
  for (const node of nodes) {
    out.push({ path: node.path, type: node.type, size: node.size })
    if (node.children) flattenTree(node.children, out)
  }
  return out
}

function collectFilePaths(nodes: TreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type === 'file') out.push(node.path)
    else if (node.children) collectFilePaths(node.children, out)
  }
  return out
}

function sanitizeHistory(history: HistoryTurn[] | undefined): HistoryTurn[] {
  if (!Array.isArray(history)) return []
  const turns: HistoryTurn[] = []
  for (const item of history) {
    if (!item || typeof item !== 'object') continue
    const role = (item as HistoryTurn).role
    if (role !== 'user' && role !== 'assistant') continue
    const raw = (item as HistoryTurn).content
    if (typeof raw !== 'string') continue
    const content = raw.trim()
    if (!content) continue
    // No history cap or truncation: the whole conversation is forwarded so long
    // projects keep their full context.
    turns.push({ role, content })
  }
  return turns
}

function parseToolArguments(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  let text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { ok: true, value: {} }
  // Tolerate arguments wrapped in a markdown code fence.
  const fenced = /^```[A-Za-z0-9_-]*\s*\n([\s\S]*?)\n?```$/.exec(text)
  if (fenced) text = fenced[1].trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    // Second chance: drop trailing commas before `}` / `]` (a common model slip).
    try {
      parsed = JSON.parse(text.replace(/,\s*([}\]])/g, '$1'))
    } catch {
      return { ok: false, error: err instanceof Error ? err.message : 'JSON 解析失败' }
    }
  }
  // Some models double-encode the arguments object as a JSON string.
  if (typeof parsed === 'string') {
    const inner = parsed.trim()
    if (inner.startsWith('{') || inner.startsWith('[')) {
      try {
        parsed = JSON.parse(inner)
      } catch {
        /* keep the string value */
      }
    }
  }
  return { ok: true, value: parsed }
}

function describeRunningDetail(name: string, args: unknown): string {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const clip = (value: unknown, max = 80): string => truncate(String(value ?? '').replace(/\s+/g, ' '), max)
  switch (name) {
    case 'list_files':
      return a.path ? `列出：${clip(a.path)}` : '列出工作区文件'
    case 'read_file':
      return `读取：${clip(a.path)}`
    case 'search_project':
      return `搜索：${clip(a.query)}`
    case 'find_files':
      return `查找：${clip(a.pattern)}`
    case 'get_editor_context':
      return '读取编辑器快照'
    case 'propose_file':
      return `候选：${clip(a.path)}（${clip(a.mode, 20)}）`
    case 'propose_edit':
      return `局部修改候选：${clip(a.path)}`
    default:
      return '执行中'
  }
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function joinAppend(base: string, addition: string): string {
  if (!base) return addition
  if (!addition) return base
  if (base.endsWith('\n\n') || base.endsWith('\r\n\r\n')) return base + addition
  if (addition.startsWith('\n')) return base + addition
  return base.endsWith('\n') ? `${base}\n${addition}` : `${base}\n\n${addition}`
}

function normalizeDirArgument(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\.\/+/, '')
  if (!cleaned || cleaned === '.') return ''
  return cleaned
}

interface ToolContext {
  root: string
  requestId: string
  emit: (event: AgentEvent) => void
  editorContext?: EditorContextSnapshot | null
}

interface ToolOutcome {
  content: string
  detail: string
  proposalCreated?: boolean
}

/** Stable JSON representation of tool arguments (sorted object keys) for loop detection. */
function canonicalArgsKey(value: unknown): string {
  const stable = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(stable)
    if (input && typeof input === 'object') {
      const obj = input as Record<string, unknown>
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(obj).sort()) out[key] = stable(obj[key])
      return out
    }
    return input
  }
  try {
    return JSON.stringify(stable(value ?? {}))
  } catch {
    return String(value)
  }
}

/** Convert a simple glob (`*`, `**`, `?`) into a regular expression source. */
export function globToRegExpSource(glob: string): string {
  let out = ''
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return out
}

/**
 * Match a workspace-relative path against a find_files pattern.
 * - Without `*` / `?` the pattern is a case-insensitive substring match on the full path.
 * - With wildcards it is a simple glob: `*` matches within a path segment, `**` across
 *   segments, `?` matches one non-slash character. A glob without `/` matches against
 *   the entry's own name (as well as the full path).
 */
export function matchesFindPattern(pathValue: string, pattern: string): boolean {
  const normalized = pathValue.replace(/\\/g, '/')
  const pat = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (!pat) return false
  if (!/[*?]/.test(pat)) return normalized.toLowerCase().includes(pat.toLowerCase())
  let regex: RegExp
  try {
    regex = new RegExp(`^${globToRegExpSource(pat)}$`, 'i')
  } catch {
    return false
  }
  if (pat.includes('/')) return regex.test(normalized)
  const base = normalized.includes('/') ? normalized.slice(normalized.lastIndexOf('/') + 1) : normalized
  return regex.test(base) || regex.test(normalized)
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let index = 0
  for (;;) {
    const found = haystack.indexOf(needle, index)
    if (found === -1) break
    count += 1
    index = found + needle.length
  }
  return count
}

function replaceFirst(haystack: string, needle: string, replacement: string): string {
  const index = haystack.indexOf(needle)
  if (index === -1) return haystack
  return haystack.slice(0, index) + replacement + haystack.slice(index + needle.length)
}

export class AgentService {
  private readonly store: SettingsStore
  private readonly workspace: WorkspaceService
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly makeId: (prefix: string) => string
  private readonly connectTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly modelsTimeoutMs: number
  private readonly controllers = new Map<string, AbortController>()

  constructor(options: AgentServiceOptions) {
    this.store = options.store
    this.workspace = options.workspace
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? (() => Date.now())
    this.makeId = options.makeId ?? ((prefix) => `${prefix}_${randomUUID()}`)
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
    this.idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS
    this.modelsTimeoutMs = options.modelsTimeoutMs ?? MODELS_TIMEOUT_MS
  }

  /** Abort an in-flight chat. Returns true when a request with this id was active. */
  abort(requestId: string): boolean {
    const controller = this.controllers.get(requestId)
    if (!controller) return false
    controller.abort()
    return true
  }

  /** Abort every in-flight chat (used when the window closes or the app quits). */
  abortAll(): void {
    for (const controller of this.controllers.values()) controller.abort()
  }

  /** Currently active request ids (diagnostics / tests). */
  activeRequests(): string[] {
    return [...this.controllers.keys()]
  }

  /**
   * Run one chat turn.
   * Event order: start → (delta | thinking | tool | proposal)* → done | error.
   * - success: emits usage (when the provider reported tokens, accumulated over the
   *   whole turn including every tool round) then done, resolves { content }
   * - abort: emits done { aborted: true } and resolves { content, aborted: true }
   * - failure: emits error and rejects with the same readable message
   */
  async chat(input: AgentChatInput, onEvent: (event: AgentEvent) => void): Promise<AgentChatResult> {
    if (!input || typeof input !== 'object') throw new AgentError('config', '对话参数无效。')
    const { requestId, root, prompt } = input
    if (typeof requestId !== 'string' || !requestId.trim()) throw new AgentError('config', '请求标识无效。')
    if (typeof root !== 'string' || !root.trim()) throw new AgentError('workspace', '尚未打开工作区，无法开始对话。')
    if (typeof prompt !== 'string' || !prompt.trim()) throw new AgentError('config', '请输入想让协作者做的事情。')
    if (this.controllers.has(requestId)) throw new AgentError('config', '该请求正在处理中，请勿重复发送。')

    const controller = new AbortController()
    this.controllers.set(requestId, controller)
    const emit = (event: AgentEvent): void => {
      try {
        onEvent(event)
      } catch {
        /* a broken listener (e.g. destroyed window) must not abort the stream */
      }
    }
    emit({ type: 'start', requestId })

    let content = ''
    const usageTotals = { promptTokens: 0, completionTokens: 0, any: false }
    const addUsage = (usage: StreamUsage): void => {
      if (typeof usage.promptTokens === 'number') {
        usageTotals.promptTokens += usage.promptTokens
        usageTotals.any = true
      }
      if (typeof usage.completionTokens === 'number') {
        usageTotals.completionTokens += usage.completionTokens
        usageTotals.any = true
      }
    }

    try {
      await this.runTurn(
        input,
        controller.signal,
        emit,
        (text) => {
          content += text
        },
        addUsage
      )
      if (controller.signal.aborted) {
        emit({ type: 'done', requestId, content, aborted: true })
        return { content, aborted: true }
      }
      if (!content.trim()) {
        const fallback = '（协作者没有返回文字内容，请换个说法再试一次。）'
        content = fallback
        emit({ type: 'delta', requestId, text: fallback })
      }
      if (usageTotals.any) {
        emit({
          type: 'usage',
          requestId,
          usage: {
            promptTokens: usageTotals.promptTokens,
            completionTokens: usageTotals.completionTokens
          }
        })
      }
      emit({ type: 'done', requestId, content, aborted: false })
      return { content }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof AgentError && err.code === 'aborted')) {
        emit({ type: 'done', requestId, content, aborted: true })
        return { content, aborted: true }
      }
      const error = err instanceof AgentError ? err : new AgentError('protocol', `生成回复时出错：${err instanceof Error ? err.message : String(err)}`)
      emit({ type: 'error', requestId, message: error.message })
      throw error
    } finally {
      this.controllers.delete(requestId)
    }
  }

  /* ------------------------------- internals ------------------------------ */

  private async runTurn(
    input: AgentChatInput,
    signal: AbortSignal,
    emit: (event: AgentEvent) => void,
    onDelta: (text: string) => void,
    onUsage: (usage: StreamUsage) => void
  ): Promise<void> {
    const { requestId, root, prompt } = input
    const config = this.store.getAgentConfig()
    let baseUrl: string
    try {
      baseUrl = normalizeBaseUrl(config.baseUrl)
    } catch (err) {
      throw new AgentError(
        'config',
        `API 地址配置无效：${err instanceof Error ? err.message : String(err)}请在设置中检查 Base URL。`
      )
    }
    const apiKey = typeof config.apiKey === 'string' && config.apiKey.trim() ? config.apiKey.trim() : null
    if (!apiKey && !isLocalBaseUrl(baseUrl)) {
      throw new AgentError('config', '尚未配置 API 密钥。请打开设置，填写模型服务的 API Key 后再发起对话。')
    }
    let rootReal: string
    try {
      rootReal = await this.workspace.requireRoot(root)
    } catch (err) {
      throw new AgentError('workspace', err instanceof Error ? err.message : '无法访问工作区。')
    }

    // Actual file list for the system prompt (best effort).
    let filePaths: string[] = []
    try {
      filePaths = collectFilePaths(await this.workspace.getTree(rootReal))
    } catch {
      filePaths = []
    }

    const editorContext = input.editorContext ?? null
    const messages: OpenAIMessage[] = [{ role: 'system', content: buildSystemPrompt(filePaths, editorContext) }]
    for (const turn of sanitizeHistory(input.history)) messages.push({ role: turn.role, content: turn.content })
    const editorBlock = formatEditorContextBlock(editorContext)
    const contextBlock = await this.buildContextBlock(rootReal, input.contextFiles)
    const promptText = prompt.trim()
    const userParts = [editorBlock, contextBlock, promptText].filter((part) => part.length > 0)
    messages.push({ role: 'user', content: userParts.join('\n\n') })

    // Tool rounds continue until the model stops calling tools. The only turn-level
    // guard is the repeated-call detector below (identical tool + identical args).
    const loopCounts = new Map<string, number>()
    for (;;) {
      if (signal.aborted) throw new AgentError('aborted', '已中止生成。')
      const streamed = await streamOpenAIChat({
        baseUrl,
        apiKey,
        model: config.model,
        temperature: config.temperature,
        messages,
        tools: AGENT_TOOLS,
        signal,
        fetchImpl: this.fetchImpl,
        connectTimeoutMs: this.connectTimeoutMs,
        idleTimeoutMs: this.idleTimeoutMs,
        onDelta: (text) => {
          onDelta(text)
          emit({ type: 'delta', requestId, text })
        },
        onThinking: (text) => emit({ type: 'thinking', requestId, text })
      })
      if (streamed.usage) onUsage(streamed.usage)
      if (!streamed.toolCalls.length) return
      if (signal.aborted) throw new AgentError('aborted', '已中止生成。')

      messages.push({ role: 'assistant', content: streamed.content || '', tool_calls: streamed.toolCalls })

      for (const call of streamed.toolCalls) {
        if (signal.aborted) throw new AgentError('aborted', '已中止生成。')
        const toolName = call.function.name
        const label = TOOL_LABELS[toolName] ?? toolName
        const activityId = this.makeId('act')
        const parsedArgs = parseToolArguments(call.function.arguments)
        const running: ToolActivity = {
          id: activityId,
          name: toolName,
          label,
          status: 'running',
          detail: parsedArgs.ok ? describeRunningDetail(toolName, parsedArgs.value) : '参数解析中'
        }
        emit({ type: 'tool', requestId, activity: running })

        let toolText: string
        let finished: ToolActivity
        if (!parsedArgs.ok) {
          const message = `工具调用失败：参数不是合法的 JSON（${parsedArgs.error}）。请修正参数后重试。`
          toolText = message
          finished = { id: activityId, name: toolName, label, status: 'error', detail: '参数格式错误' }
        } else {
          const signature = `${toolName}::${canonicalArgsKey(parsedArgs.value)}`
          const repeatCount = (loopCounts.get(signature) ?? 0) + 1
          loopCounts.set(signature, repeatCount)
          if (repeatCount >= LOOP_GUARD_ABORT_AT) {
            const message = `检测到模型反复调用同一个工具（${toolName}）且参数完全相同（第 ${repeatCount} 次）。为避免死循环，已中止本轮对话，请换一种问法或把任务拆成更小的步骤后再试。`
            emit({
              type: 'tool',
              requestId,
              activity: { id: activityId, name: toolName, label, status: 'error', detail: '检测到重复循环' }
            })
            throw new AgentError('loop', message)
          }
          if (repeatCount >= LOOP_GUARD_ERROR_AT) {
            toolText = `检测到你在本轮中重复调用同一个工具（${toolName}）且参数完全相同（第 ${repeatCount} 次）。重复调用不会得到新结果，请改用其他参数，或直接基于已有信息继续作答。`
            finished = { id: activityId, name: toolName, label, status: 'error', detail: '重复调用已跳过' }
          } else {
            try {
              const outcome = await this.runTool(toolName, parsedArgs.value, {
                root: rootReal,
                requestId,
                emit,
                editorContext
              })
              toolText = outcome.content
              finished = { id: activityId, name: toolName, label, status: 'done', detail: outcome.detail }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err)
              toolText = `工具执行失败：${message}`
              finished = { id: activityId, name: toolName, label, status: 'error', detail: truncate(message, 120) }
            }
          }
        }
        emit({ type: 'tool', requestId, activity: finished })
        messages.push({ role: 'tool', tool_call_id: call.id, content: toolText })
      }
    }
  }

  private async buildContextBlock(root: string, contextFiles?: string[]): Promise<string> {
    const rawPaths = Array.isArray(contextFiles)
      ? contextFiles.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : []
    if (!rawPaths.length) return ''
    const seen = new Set<string>()
    const parts: string[] = []
    for (const raw of rawPaths) {
      const cleaned = raw.trim().replace(/\\/g, '/')
      const rel = sanitizeRelativePath(cleaned)
      if (!rel || seen.has(rel)) continue
      seen.add(rel)
      try {
        const file = await this.workspace.readFile(root, rel)
        const body =
          file.content.length > MAX_CONTEXT_FILE_CHARS ? `${file.content.slice(0, MAX_CONTEXT_FILE_CHARS)}\n…（内容过长，已截断；如需其余内容请使用 read_file）` : file.content
        parts.push(`<context_file path="${escapeAttr(rel)}">\n${body}\n</context_file>`)
      } catch {
        /* context files are hints only: silently skip unreadable ones */
      }
    }
    if (!parts.length) return ''
    return `以下是作者指定随本次对话提供的参考文件（自动读取，单个文件超过 ${MAX_CONTEXT_FILE_CHARS} 字符时已截断；如需完整或最新内容请使用 read_file）：\n${parts.join('\n')}`
  }

  private async runTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolOutcome> {
    const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>
    switch (name) {
      case 'list_files':
        return this.toolListFiles(args, ctx)
      case 'read_file':
        return this.toolReadFile(args, ctx)
      case 'search_project':
        return this.toolSearchProject(args, ctx)
      case 'find_files':
        return this.toolFindFiles(args, ctx)
      case 'get_editor_context':
        return this.toolGetEditorContext(ctx)
      case 'propose_file':
        return this.toolProposeFile(args, ctx)
      case 'propose_edit':
        return this.toolProposeEdit(args, ctx)
      default:
        throw new Error(
          `未知工具：${name}。可用工具：list_files、read_file、search_project、find_files、get_editor_context、propose_file、propose_edit。`
        )
    }
  }

  private async toolListFiles(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
    const prefix = normalizeDirArgument(args.path)
    if (prefix && !sanitizeRelativePath(prefix)) {
      throw new Error('path 无效：只能使用工作区内的相对路径，不能包含 .. 或非法字符。')
    }
    const tree = await this.workspace.getTree(ctx.root)
    const entries = flattenTree(tree)
    if (!entries.length) {
      return { content: '工作区里还没有任何文件。可以先与作者讨论，再用 propose_file 新建文件。', detail: '0 项' }
    }
    let selected: FlatEntry[]
    if (prefix) {
      const exact = entries.find((e) => e.path === prefix)
      if (exact && exact.type === 'file') {
        throw new Error(`path 指向的是文件而不是目录：${prefix}。读取文件请使用 read_file。`)
      }
      selected = entries.filter(
        (e) => e.path !== prefix && (e.path.startsWith(`${prefix}/`) || (e.type === 'folder' && prefix.startsWith(`${e.path}/`)))
      )
      if (!selected.length) throw new Error(`找不到目录或目录为空：${prefix}。可省略 path 查看整个工作区。`)
    } else {
      selected = entries
    }
    const shown = selected.slice(0, MAX_LIST_ENTRIES)
    const lines = shown.map((e) =>
      e.type === 'folder' ? `[目录] ${e.path}/` : `[文件] ${e.path}（${formatBytes(e.size ?? 0)}）`
    )
    let text = `工作区「${path.basename(ctx.root)}」${prefix ? `下 ${prefix} ` : ''}的内容（共 ${selected.length} 项，目录在前）：\n${lines.join('\n')}`
    if (selected.length > shown.length) {
      text += `\n…其余 ${selected.length - shown.length} 项未显示，请用更具体的 path 查看。`
    }
    return { content: text, detail: `共 ${selected.length} 项` }
  }

  private async toolReadFile(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
    if (typeof args.path !== 'string' || !args.path.trim()) throw new Error('缺少 path 参数：请提供工作区相对路径。')
    const cleaned = args.path.trim().replace(/\\/g, '/')
    const rel = sanitizeRelativePath(cleaned)
    if (!rel) throw new Error('path 无效：只能使用工作区内的相对路径，不能是绝对路径或包含 ..。')
    const file = await this.workspace.readFile(ctx.root, rel)
    const allLines = file.content.split(/\r\n|\r|\n/)
    const totalLines = allLines.length
    let start = 1
    let end = totalLines
    if (typeof args.start_line === 'number' && Number.isFinite(args.start_line)) {
      start = Math.max(1, Math.floor(args.start_line))
    }
    if (typeof args.end_line === 'number' && Number.isFinite(args.end_line)) {
      end = Math.min(totalLines, Math.floor(args.end_line))
    }
    if (start > totalLines) start = totalLines
    if (end < start) end = start
    let body = allLines.slice(start - 1, end).join('\n')
    let truncatedNote = ''
    if (body.length > MAX_READ_FILE_CHARS) {
      body = body.slice(0, MAX_READ_FILE_CHARS)
      truncatedNote = `\n…（已截断，仅显示前 ${MAX_READ_FILE_CHARS} 字符；可用 start_line / end_line 继续读取其余部分）`
    }
    let header = `文件：${rel}（共 ${totalLines} 行，${file.content.length} 字符`
    header += start !== 1 || end !== totalLines ? `；以下为第 ${start}–${end} 行）\n---\n` : '）\n---\n'
    return { content: `${header}${body}${truncatedNote}`, detail: `已读取 ${formatBytes(file.size)}` }
  }

  private async toolSearchProject(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) throw new Error('缺少搜索关键词 query。')
    if (query.length > 200) throw new Error('搜索关键词过长（最多 200 个字符）。')
    const hits = await this.workspace.search(ctx.root, query)
    if (!hits.length) {
      return { content: `没有在工作区中找到「${query}」的匹配。可以尝试更短的关键词。`, detail: '0 处匹配' }
    }
    const shown = hits.slice(0, MAX_SEARCH_RESULTS_SHOWN)
    const lines = shown.map((h) => `${h.path}:${h.line}:${h.column}  ${h.preview}`)
    let text = `「${query}」共找到 ${hits.length} 处匹配${hits.length >= 200 ? '（已达上限 200 条）' : ''}：\n${lines.join('\n')}`
    if (hits.length > shown.length) {
      text += `\n…仅显示前 ${shown.length} 条，请用更具体的关键词缩小范围。`
    }
    return { content: text, detail: `找到 ${hits.length} 处匹配` }
  }

  private async toolFindFiles(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
    const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : ''
    if (!pattern) throw new Error('缺少 pattern 参数：请提供要查找的关键词或通配模式（如 人物、*.md、03-*/林*.md）。')
    if (pattern.length > 200) throw new Error('查找模式过长（最多 200 个字符）。')
    const tree = await this.workspace.getTree(ctx.root)
    const entries = flattenTree(tree)
    if (!entries.length) return { content: '工作区里还没有任何文件。', detail: '0 项' }
    const matches = entries.filter((entry) => matchesFindPattern(entry.path, pattern))
    if (!matches.length) {
      return {
        content: `没有找到匹配「${pattern}」的文件或文件夹。可以尝试更短的关键词或通配符（如 *.md），或用 list_files 查看全部文件。`,
        detail: '0 项'
      }
    }
    const shown = matches.slice(0, MAX_FIND_RESULTS_SHOWN)
    const lines = shown.map((e) =>
      e.type === 'folder' ? `[目录] ${e.path}/` : `[文件] ${e.path}（${formatBytes(e.size ?? 0)}）`
    )
    let text = `匹配「${pattern}」的路径共 ${matches.length} 项（含文件与文件夹）：\n${lines.join('\n')}`
    if (matches.length > shown.length) {
      text += `\n…仅显示前 ${shown.length} 项（共 ${matches.length} 项），请用更具体的模式缩小范围。`
    }
    return { content: text, detail: `找到 ${matches.length} 项` }
  }

  private toolGetEditorContext(ctx: ToolContext): Promise<ToolOutcome> | ToolOutcome {
    const block = formatEditorContextBlock(ctx.editorContext)
    if (!block) {
      return {
        content: '当前没有编辑器状态快照（作者可能没有打开任何文件，或客户端未提供）。如需了解工作区内容，请使用 list_files / find_files / read_file。',
        detail: '无编辑器快照'
      }
    }
    const active = ctx.editorContext && typeof ctx.editorContext.activePath === 'string' ? ctx.editorContext.activePath : ''
    return {
      content: block,
      detail: active ? `激活：${truncate(active, 60)}` : '无激活文件'
    }
  }

  private async toolProposeFile(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
    const rawPath = typeof args.path === 'string' ? args.path : ''
    let relPath: string
    try {
      relPath = normalizeProposalPath(rawPath)
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : '文件路径无效。')
    }
    const modeRaw = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : ''
    if (modeRaw !== 'create' && modeRaw !== 'replace' && modeRaw !== 'append') {
      throw new Error("mode 必须是 'create'、'replace' 或 'append' 之一。")
    }
    const mode = modeRaw as ProposalMode
    if (typeof args.content !== 'string') throw new Error('缺少 content 参数（应为文本内容）。')
    const summaryRaw = typeof args.summary === 'string' ? args.summary.trim() : ''
    if (!summaryRaw) throw new Error('缺少 summary 参数：请用一句话概括这次改动。')
    const rationale =
      typeof args.rationale === 'string' && args.rationale.trim() ? truncate(args.rationale.trim().replace(/\s+/g, ' '), 600) : undefined

    // Inspect the current target state (never trusting earlier reads).
    let existing: { content: string; mtime: number } | null = null
    try {
      const file = await this.workspace.readFile(ctx.root, relPath)
      existing = { content: file.content, mtime: file.mtime }
    } catch (err) {
      if (err instanceof WorkspaceError) {
        if (err.code === 'NOT_FOUND') existing = null
        else if (err.code === 'TOO_LARGE') throw new Error(`目标文件超过 2MB，无法作为提案的基础：${relPath}`)
        else throw new Error(err.message)
      } else {
        throw err
      }
    }

    if (mode === 'create' && existing) {
      throw new Error(`文件已存在：${relPath}。如需修改已有文件，请使用 replace（整文件替换）或 append（末尾追加）。`)
    }
    if (mode === 'replace' && !existing) {
      throw new Error(`文件不存在：${relPath}。如要新建文件，请先确认路径，再使用 create 模式。`)
    }

    let baseContent = ''
    let baseMtime: number | null = null
    let content: string
    if (mode === 'create') {
      content = args.content
    } else if (mode === 'replace') {
      baseContent = existing ? existing.content : ''
      baseMtime = existing ? existing.mtime : null
      content = args.content
    } else if (existing) {
      baseContent = existing.content
      baseMtime = existing.mtime
      content = joinAppend(existing.content, args.content)
    } else {
      // append to a missing file: treat as a new file so the model is not blocked
      content = args.content
    }

    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      throw new Error('提案内容过大（超过 2MB），请拆分成更小的修改。')
    }

    const proposal: FileProposal = {
      id: this.makeId('prop'),
      requestId: ctx.requestId,
      path: relPath,
      mode,
      baseContent,
      baseMtime,
      content,
      summary: truncate(summaryRaw.replace(/\s+/g, ' '), 200),
      ...(rationale ? { rationale } : {}),
      status: 'pending',
      createdAt: new Date(this.now()).toISOString()
    }
    ctx.emit({ type: 'proposal', requestId: ctx.requestId, proposal })
    return {
      content: `已生成候选提案（路径：${relPath}，模式：${mode}），等待作者在界面中确认，文件尚未保存或写入工作区。请在回复中向作者说明你提议的改动，不要声称已保存。`,
      detail: `候选：${relPath}`,
      proposalCreated: true
    }
  }

  private async toolProposeEdit(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
    const rawPath = typeof args.path === 'string' ? args.path : ''
    let relPath: string
    try {
      relPath = normalizeProposalPath(rawPath)
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : '文件路径无效。')
    }
    if (typeof args.old_text !== 'string' || args.old_text.length === 0) {
      throw new Error('缺少 old_text 参数：请提供要在文件中查找的原文片段（不能为空）。')
    }
    if (typeof args.new_text !== 'string') throw new Error('缺少 new_text 参数（应为替换后的新文本，可为空字符串表示删除）。')
    const oldText = args.old_text
    const newText = args.new_text
    if (oldText === newText) throw new Error('old_text 与 new_text 完全相同，不需要修改。')
    const replaceAll = args.replace_all === true
    const summaryRaw = typeof args.summary === 'string' ? args.summary.trim() : ''
    if (!summaryRaw) throw new Error('缺少 summary 参数：请用一句话概括这次改动。')
    const rationale =
      typeof args.rationale === 'string' && args.rationale.trim() ? truncate(args.rationale.trim().replace(/\s+/g, ' '), 600) : undefined

    let existing: { content: string; mtime: number }
    try {
      const file = await this.workspace.readFile(ctx.root, relPath)
      existing = { content: file.content, mtime: file.mtime }
    } catch (err) {
      if (err instanceof WorkspaceError) {
        if (err.code === 'NOT_FOUND') {
          throw new Error(`文件不存在：${relPath}。propose_edit 只能修改已存在的文件；新建文件请使用 propose_file（mode=create）。`)
        }
        if (err.code === 'TOO_LARGE') throw new Error(`目标文件超过 2MB，无法生成局部修改提案：${relPath}`)
        throw new Error(err.message)
      }
      throw err
    }

    const occurrences = countOccurrences(existing.content, oldText)
    if (occurrences === 0) {
      throw new Error(
        `没有在 ${relPath} 中找到 old_text 指定的原文片段。请先用 read_file 重新读取文件最新内容，并确保 old_text 与原文完全一致（包括空格、换行、标点与大小写）。`
      )
    }
    if (occurrences > 1 && !replaceAll) {
      throw new Error(
        `old_text 在 ${relPath} 中出现了 ${occurrences} 次，无法确定要替换哪一处。请提供更长、更独特的 old_text 片段，或在确实需要替换全部 ${occurrences} 处时把 replace_all 设为 true。`
      )
    }

    const content = replaceAll ? existing.content.split(oldText).join(newText) : replaceFirst(existing.content, oldText, newText)
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      throw new Error('修改后的内容过大（超过 2MB），请拆分成更小的修改。')
    }

    const proposal: FileProposal = {
      id: this.makeId('prop'),
      requestId: ctx.requestId,
      path: relPath,
      mode: 'replace',
      baseContent: existing.content,
      baseMtime: existing.mtime,
      content,
      summary: truncate(summaryRaw.replace(/\s+/g, ' '), 200),
      ...(rationale ? { rationale } : {}),
      status: 'pending',
      createdAt: new Date(this.now()).toISOString()
    }
    ctx.emit({ type: 'proposal', requestId: ctx.requestId, proposal })
    const replaced = replaceAll ? occurrences : 1
    return {
      content: `已生成候选局部修改提案（路径：${relPath}，模式：replace，共替换 ${replaced} 处），等待作者在界面中确认，文件尚未保存或写入工作区。请在回复中向作者说明你提议的改动，不要声称已保存。`,
      detail: `候选：${relPath}`,
      proposalCreated: true
    }
  }

  /* ------------------------------- listModels ------------------------------ */

  /**
   * GET `${base}/models` and return the available model ids.
   * `patch` may override baseUrl and apiKey (undefined = use stored key, null/'' = no key).
   * Never throws; failures are reported as a readable Chinese message.
   */
  async listModels(patch?: AgentModelsPatch): Promise<ModelListResult> {
    const config = this.store.getAgentConfig()
    let baseUrl: string
    try {
      baseUrl = normalizeBaseUrl(
        patch && typeof patch.baseUrl === 'string' && patch.baseUrl.trim() ? patch.baseUrl : config.baseUrl
      )
    } catch (err) {
      return { ok: false, models: [], message: `API 地址无效：${err instanceof Error ? err.message : String(err)}` }
    }
    let apiKey: string | null
    if (patch && patch.apiKey !== undefined) {
      apiKey = typeof patch.apiKey === 'string' && patch.apiKey.trim() ? patch.apiKey.trim() : null
    } else {
      apiKey = typeof config.apiKey === 'string' && config.apiKey.trim() ? config.apiKey.trim() : null
    }
    if (!apiKey && !isLocalBaseUrl(baseUrl)) {
      return {
        ok: false,
        models: [],
        message: '尚未配置 API 密钥：请先填写密钥再获取模型列表（本地模型服务可留空）。'
      }
    }

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    let res: Response
    try {
      res = await this.fetchWithTimeout(modelsUrl(baseUrl), { method: 'GET', headers })
    } catch (err) {
      if (err instanceof AgentError && err.code === 'timeout') {
        return {
          ok: false,
          models: [],
          message: `连接超时：模型服务在 ${Math.round(this.modelsTimeoutMs / 1000)} 秒内没有响应，请检查网络或 Base URL。`
        }
      }
      return {
        ok: false,
        models: [],
        message: '无法连接模型服务，请检查网络连接与 Base URL 是否正确。'
      }
    }
    let text = ''
    try {
      text = await res.text()
    } catch {
      text = ''
    }
    if (!res.ok) {
      let message: string
      if (res.status === 401) message = '获取模型列表失败：API 密钥无效或已失效（HTTP 401）。'
      else if (res.status === 403) message = '获取模型列表失败：当前密钥没有访问权限（HTTP 403），请检查密钥权限。'
      else if (res.status === 429) message = '获取模型列表失败：请求过于频繁或额度不足（HTTP 429），请稍后再试。'
      else if (res.status === 404 || res.status === 405) {
        message = `该服务未提供 /models 接口（HTTP ${res.status}），无法自动获取模型列表；仍可直接手动填写模型名称。`
      } else message = `获取模型列表失败：${httpErrorMessage(res.status, text)}`
      return { ok: false, models: [], message }
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return { ok: false, models: [], message: '模型服务返回的 /models 响应不是合法的 JSON。' }
    }
    const list = json && typeof json === 'object' && Array.isArray((json as { data?: unknown }).data) ? ((json as { data: unknown[] }).data) : []
    const models = new Set<string>()
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        models.add(item.trim())
      } else if (item && typeof item === 'object') {
        const record = item as { id?: unknown; name?: unknown }
        const id = typeof record.id === 'string' ? record.id.trim() : typeof record.name === 'string' ? record.name.trim() : ''
        if (id) models.add(id)
      }
    }
    const sorted = [...models].sort((a, b) => a.localeCompare(b))
    if (!sorted.length) {
      return { ok: false, models: [], message: '模型服务返回了空的模型列表，请检查 Base URL 或手动填写模型名称。' }
    }
    return { ok: true, models: sorted }
  }

  /* ---------------------------- testConnection ---------------------------- */

  /**
   * Test connectivity without modifying the stored settings.
   * GET `${base}/models` (10s timeout). If /models is missing (404/405) a minimal
   * non-streaming chat request is tried instead. Never throws.
   */
  async testConnection(patch?: AgentTestPatch): Promise<TestConnectionResult> {
    const started = Date.now()
    const config = this.store.getAgentConfig()
    let baseUrl: string
    try {
      baseUrl = normalizeBaseUrl(patch && typeof patch.baseUrl === 'string' && patch.baseUrl.trim() ? patch.baseUrl : config.baseUrl)
    } catch (err) {
      return { ok: false, message: `API 地址无效：${err instanceof Error ? err.message : String(err)}` }
    }
    const model =
      (patch && typeof patch.model === 'string' && patch.model.trim() ? patch.model.trim() : config.model) || DEFAULT_AGENT_MODEL
    let apiKey: string | null
    if (patch && patch.apiKey !== undefined) {
      apiKey = typeof patch.apiKey === 'string' && patch.apiKey.trim() ? patch.apiKey.trim() : null
    } else {
      apiKey = typeof config.apiKey === 'string' && config.apiKey.trim() ? config.apiKey.trim() : null
    }
    if (!apiKey && !isLocalBaseUrl(baseUrl)) {
      return {
        ok: false,
        message: '尚未配置 API 密钥：请先在设置中填写密钥再测试连接（本地模型服务可留空）。',
        latencyMs: Date.now() - started
      }
    }

    let res: Response
    try {
      res = await this.fetchWithTimeout(modelsUrl(baseUrl), {
        method: 'GET',
        headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) }
      })
    } catch (err) {
      const latencyMs = Date.now() - started
      if (err instanceof AgentError && err.code === 'timeout') {
        return { ok: false, message: '连接超时：模型服务在 10 秒内没有响应，请检查网络或 Base URL。', latencyMs }
      }
      return { ok: false, message: '无法连接模型服务，请检查网络连接与 Base URL 是否正确。', latencyMs }
    }
    if (res.ok) {
      let count: number | null = null
      try {
        const data = (await res.json()) as { data?: unknown }
        if (data && Array.isArray(data.data)) count = data.data.length
      } catch {
        /* body is optional */
      }
      const latencyMs = Date.now() - started
      return {
        ok: true,
        message: `连接成功（${baseUrl}）${count !== null ? `，服务正常（列出 ${count} 个模型）` : ''}，当前模型：${model}。`,
        latencyMs
      }
    }
    let errText = ''
    try {
      errText = await res.text()
    } catch {
      /* ignore */
    }
    if (res.status === 404 || res.status === 405) {
      // Some gateways only implement /chat/completions — try a minimal chat request.
      return this.probeChat(baseUrl, apiKey, model, started)
    }
    const latencyMs = Date.now() - started
    if (res.status === 401) return { ok: false, message: '连接失败：API 密钥无效或已失效（HTTP 401）。', latencyMs }
    if (res.status === 403) return { ok: false, message: '连接失败：没有访问权限（HTTP 403），请检查密钥权限。', latencyMs }
    if (res.status === 429) return { ok: false, message: '连接失败：请求过于频繁或额度不足（HTTP 429），请稍后再试。', latencyMs }
    return { ok: false, message: `连接失败：${httpErrorMessage(res.status, errText)}`, latencyMs }
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.modelsTimeoutMs)
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal })
    } catch {
      if (timedOut) throw new AgentError('timeout', '连接超时。')
      throw new AgentError('network', '无法连接模型服务。')
    } finally {
      clearTimeout(timer)
    }
  }

  private async probeChat(baseUrl: string, apiKey: string | null, model: string, started: number): Promise<TestConnectionResult> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    let res: Response
    try {
      res = await this.fetchWithTimeout(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          temperature: 0,
          stream: false
        })
      })
    } catch (err) {
      const latencyMs = Date.now() - started
      if (err instanceof AgentError && err.code === 'timeout') {
        return { ok: false, message: '该服务未提供 /models 接口，最小对话测试也超时（10 秒）。', latencyMs }
      }
      return { ok: false, message: '该服务未提供 /models 接口，最小对话测试也无法连接，请检查 Base URL。', latencyMs }
    }
    const latencyMs = Date.now() - started
    if (res.ok) {
      return {
        ok: true,
        message: `连接成功（${baseUrl}）：该服务未提供 /models 接口，已通过最小对话请求验证，模型：${model}。`,
        latencyMs
      }
    }
    let errText = ''
    try {
      errText = await res.text()
    } catch {
      /* ignore */
    }
    if (res.status === 401) return { ok: false, message: '连接失败：API 密钥无效或已失效（HTTP 401）。', latencyMs }
    if (res.status === 404) {
      return { ok: false, message: '该服务未提供 /models 接口，最小对话请求也返回 404：请检查 Base URL（通常应以 /v1 结尾）与模型名称。', latencyMs }
    }
    if (res.status === 429) return { ok: false, message: '连接失败：请求过于频繁或额度不足（HTTP 429），请稍后再试。', latencyMs }
    return { ok: false, message: `连接失败：${httpErrorMessage(res.status, errText)}`, latencyMs }
  }
}
