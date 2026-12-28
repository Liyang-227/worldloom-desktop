import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface MockScenario {
  /** Workspace-relative path handed to propose_file. */
  path: string
  mode: 'create' | 'replace' | 'append'
  content: string
  summary: string
  rationale?: string
  /** Text streamed in the final assistant round. */
  finalText?: string
  /** Optional reasoning_content streamed before the first tool round. */
  reasoningText?: string
}

interface LoggedRequest {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: unknown
}

interface ChatMessageLike {
  role?: string
  content?: string
  tool_calls?: unknown[]
  tool_call_id?: string
}

interface ChatRequestBody {
  model?: string
  messages?: ChatMessageLike[]
  tools?: { function?: { name?: string } }[]
  stream?: boolean
}

const CHUNK_DELAY_MS = 18

/**
 * A tiny OpenAI-compatible local server for E2E:
 *   GET  /v1/models             -> model list
 *   POST /v1/chat/completions   -> SSE stream with a deterministic tool loop:
 *     round 0: tool_calls read_file { path: "README.md" }
 *     round 1: tool_calls propose_file (current scenario)
 *     round 2: plain text answer
 * The round is derived from how many assistant tool_calls exist in the incoming
 * message list, so parallel test workers and follow-up turns stay independent.
 */
export class MockLmServer {
  private server: http.Server | null = null
  private _port = 0
  private scenario: MockScenario
  readonly requests: LoggedRequest[] = []

  constructor(scenario: MockScenario) {
    this.scenario = scenario
  }

  setScenario(scenario: MockScenario): void {
    this.scenario = scenario
  }

  get port(): number {
    return this._port
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this._port}/v1`
  }

  get chatRequests(): LoggedRequest[] {
    return this.requests.filter((request) => request.method === 'POST' && request.url === '/v1/chat/completions')
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      void this.handle(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(0, '127.0.0.1', () => resolve())
    })
    this._port = (this.server.address() as AddressInfo).port
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? ''
    if (req.method === 'GET' && url === '/v1/models') {
      this.requests.push({ method: 'GET', url, headers: req.headers, body: null })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-weaver', object: 'model' }] }))
      return
    }
    if (req.method === 'POST' && url === '/v1/chat/completions') {
      const body = await readBody(req)
      let parsed: ChatRequestBody = {}
      try {
        parsed = JSON.parse(body) as ChatRequestBody
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid JSON body' } }))
        return
      }
      this.requests.push({ method: 'POST', url, headers: req.headers, body: parsed })
      await this.streamChat(parsed, res)
      return
    }
    this.requests.push({ method: req.method ?? 'GET', url, headers: req.headers, body: null })
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: `mock: no route for ${req.method} ${url}` } }))
  }

  private async streamChat(body: ChatRequestBody, res: http.ServerResponse): Promise<void> {
    const messages = Array.isArray(body.messages) ? body.messages : []
    const toolRounds = messages.filter((message) => message.role === 'assistant' && Array.isArray(message.tool_calls)).length
    const scenario = this.scenario
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    })
    const write = (payload: unknown): void => {
      res.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`)
    }
    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null): void => {
      write({
        id: 'chatcmpl-mock',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? 'mock-weaver',
        choices: [{ index: 0, delta, finish_reason: finishReason }]
      })
    }
    const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, CHUNK_DELAY_MS))
    const finish = (): void => {
      write({ id: 'chatcmpl-mock', object: 'chat.completion.chunk', model: body.model ?? 'mock-weaver', choices: [], usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 } })
      write('[DONE]')
      res.end()
    }

    await pause()
    chunk({ role: 'assistant', content: '' })

    if (scenario.reasoningText && toolRounds === 0) {
      for (const piece of splitIntoPieces(scenario.reasoningText)) {
        await pause()
        chunk({ reasoning_content: piece })
      }
    }

    if (toolRounds === 0) {
      const call = {
        index: 0,
        id: 'call_read_1',
        type: 'function',
        function: { name: 'read_file', arguments: JSON.stringify({ path: 'README.md' }) }
      }
      await pause()
      chunk({ tool_calls: [call] })
      await pause()
      chunk({}, 'tool_calls')
      finish()
      return
    }

    if (toolRounds === 1) {
      const args = {
        path: scenario.path,
        mode: scenario.mode,
        content: scenario.content,
        summary: scenario.summary,
        ...(scenario.rationale ? { rationale: scenario.rationale } : {})
      }
      const call = {
        index: 0,
        id: 'call_prop_1',
        type: 'function',
        function: { name: 'propose_file', arguments: JSON.stringify(args) }
      }
      await pause()
      chunk({ tool_calls: [call] })
      await pause()
      chunk({}, 'tool_calls')
      finish()
      return
    }

    const text = scenario.finalText ?? '提案已经准备好，请审阅差异后决定是否采纳。'
    const pieces = splitIntoPieces(text)
    for (const piece of pieces) {
      await pause()
      chunk({ content: piece })
    }
    await pause()
    chunk({}, 'stop')
    finish()
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function splitIntoPieces(text: string): string[] {
  const pieces: string[] = []
  const size = 14
  for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size))
  return pieces.length ? pieces : ['']
}
