/**
 * Pure token-budget helpers shared by the main process, renderer and tests.
 *
 * The estimates are deliberately conservative and model-agnostic: CJK characters
 * are roughly one token each, Latin text roughly four characters per token.
 * They are used to keep the prompt inside the user-declared context window and
 * to drive the UI context meter; real providers still report exact usage.
 */
import type { ContextTrimNotice, HistoryTurn } from './types'

export const MIN_CONTEXT_WINDOW = 8192
export const DEFAULT_CONTEXT_WINDOW = 65536
export const MAX_CONTEXT_WINDOW = 2_000_000
/** Flat estimate for one downscaled vision input. */
export const IMAGE_TOKEN_ESTIMATE = 900
/** Approximate characters per token used when turning a token budget into a digest cap. */
export const CHARS_PER_TOKEN = 0.85

export function clampContextWindow(value: unknown): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : DEFAULT_CONTEXT_WINDOW
  return Math.min(MAX_CONTEXT_WINDOW, Math.max(MIN_CONTEXT_WINDOW, numeric))
}

export function isCjkCode(code: number): boolean {
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x20000 && code <= 0x2fa1f)
  )
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  for (let i = 0; i < text.length; i += 1) {
    if (isCjkCode(text.charCodeAt(i))) cjk += 1
  }
  const other = text.length - cjk
  return Math.ceil(cjk * 1.05 + other * 0.28)
}

/** Small per-message overhead for role markers and separators. */
export const MESSAGE_OVERHEAD_TOKENS = 4

export function estimateHistoryTokens(history: HistoryTurn[]): number {
  let total = 0
  for (const turn of history) total += MESSAGE_OVERHEAD_TOKENS + estimateTokens(turn.content)
  return total
}

/** Output tokens reserved for the model's reply; the rest is the input budget. */
export function outputReserveFor(contextWindow: number): number {
  const clamped = clampContextWindow(contextWindow)
  return Math.min(8192, Math.max(1024, Math.round(clamped * 0.15)))
}

export function inputBudgetFor(contextWindow: number): number {
  const clamped = clampContextWindow(contextWindow)
  return Math.max(2048, clamped - outputReserveFor(clamped) - 256)
}

export interface ContextBudgetInput {
  contextWindow: number
  systemPrompt: string
  history: HistoryTurn[]
  /** Current user prompt (without editor/context blocks). */
  prompt: string
  /** Editor snapshot block that will accompany the current user turn. */
  editorBlock?: string
  /** Explicit context-file block that will accompany the current user turn. */
  contextBlock?: string
  /** Number of images attached to the current turn (each estimated as IMAGE_TOKEN_ESTIMATE). */
  imageCount?: number
}

export interface ContextBudgetResult {
  history: HistoryTurn[]
  notice?: ContextTrimNotice
  /** Estimated prompt tokens after compaction (system + history + current user turn + images). */
  estimatedInputTokens: number
  budgetTokens: number
  outputReserveTokens: number
  systemTokens: number
  historyTokens: number
  userTokens: number
  /** How many older turns were replaced by the digest. */
  trimmedTurns: number
}

export const CONTEXT_DIGEST_HEADER = '[早期对话摘要]'
const DIGEST_TURN_CLIP = 90
const DIGEST_MIN_CHARS = 160
const DIGEST_MAX_CHARS = 4800

function clipForDigest(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

/**
 * Condense older turns into a compact, deterministic digest (no extra model call).
 * User intents are clipped less aggressively than assistant replies so the thread's
 * goals and constraints survive compaction.
 */
export function buildHistoryDigest(turns: HistoryTurn[], charBudget: number): string {
  if (!turns.length || charBudget < 40) return ''
  const header = `${CONTEXT_DIGEST_HEADER} 为节省上下文，较早的 ${turns.length} 条消息已自动压缩为以下要点（仅作参考，细节可能缺失；如需原文请重新询问作者）：\n`
  let body = ''
  let included = 0
  let omitted = 0
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i]
    const clip = turn.role === 'user' ? DIGEST_TURN_CLIP : Math.round(DIGEST_TURN_CLIP * 0.75)
    const line = `- ${turn.role === 'user' ? '作者' : '协作者'}：${clipForDigest(turn.content, clip)}\n`
    // Always reserve room for the omission marker.
    if (header.length + body.length + line.length + 20 > charBudget) {
      omitted = turns.length - included
      break
    }
    body += line
    included += 1
  }
  if (included === 0) return ''
  const marker = omitted > 0 ? `- …另有 ${omitted} 条更早消息未展开。\n` : ''
  return `${header}${body}${marker}`.trimEnd()
}

/**
 * Fit conversation history into the declared context window.
 * - Keeps the newest turns verbatim (at highest priority).
 * - Replaces older turns with a compact digest when the full history would not fit.
 * - Never drops the newest user/assistant exchange unless a single turn is larger
 *   than the remaining budget.
 */
export function fitContextBudget(input: ContextBudgetInput): ContextBudgetResult {
  const contextWindow = clampContextWindow(input.contextWindow)
  const outputReserveTokens = outputReserveFor(contextWindow)
  const budgetTokens = inputBudgetFor(contextWindow)
  const systemTokens = estimateTokens(input.systemPrompt) + MESSAGE_OVERHEAD_TOKENS
  const imageTokens = Math.max(0, input.imageCount ?? 0) * IMAGE_TOKEN_ESTIMATE
  const currentParts = [input.editorBlock ?? '', input.contextBlock ?? '', input.prompt].filter((p) => p.length > 0).join('\n\n')
  const userTokens = MESSAGE_OVERHEAD_TOKENS + estimateTokens(currentParts) + imageTokens
  const originalHistory = input.history
  const originalHistoryTokens = estimateHistoryTokens(originalHistory)
  const fixed = systemTokens + userTokens
  const historyBudget = Math.max(0, budgetTokens - fixed)

  if (originalHistoryTokens <= historyBudget) {
    return {
      history: originalHistory,
      estimatedInputTokens: fixed + originalHistoryTokens,
      budgetTokens,
      outputReserveTokens,
      systemTokens,
      historyTokens: originalHistoryTokens,
      userTokens,
      trimmedTurns: 0
    }
  }

  // Reserve at most ~62% of the history budget for verbatim recent turns.
  const keepBudget = Math.max(0, Math.floor(historyBudget * 0.62))
  let split = originalHistory.length
  let keptTokens = 0
  let keptCount = 0
  for (let i = originalHistory.length - 1; i >= 0; i -= 1) {
    const cost = MESSAGE_OVERHEAD_TOKENS + estimateTokens(originalHistory[i].content)
    // Always keep at least the newest turn if it can fit at all; otherwise keep nothing extra.
    if (keptCount > 0 && keptTokens + cost > keepBudget) break
    if (keptTokens + cost > historyBudget) break
    keptTokens += cost
    keptCount += 1
    split = i
  }
  const older = originalHistory.slice(0, split)
  const kept = originalHistory.slice(split)
  if (older.length === 0) {
    return {
      history: originalHistory,
      estimatedInputTokens: fixed + originalHistoryTokens,
      budgetTokens,
      outputReserveTokens,
      systemTokens,
      historyTokens: originalHistoryTokens,
      userTokens,
      trimmedTurns: 0
    }
  }

  const remaining = Math.max(0, historyBudget - keptTokens)
  const maxDigestChars = Math.min(DIGEST_MAX_CHARS, Math.floor(remaining * CHARS_PER_TOKEN))
  const digest = maxDigestChars >= DIGEST_MIN_CHARS ? buildHistoryDigest(older, maxDigestChars) : ''
  const history: HistoryTurn[] = digest
    ? [{ role: 'user', content: digest }, ...kept]
    : kept
  const historyTokens = estimateHistoryTokens(history)
  const notice: ContextTrimNotice = {
    trimmedTurns: older.length,
    summaryChars: digest.length,
    budgetTokens,
    originalTokens: originalHistoryTokens
  }
  return {
    history,
    notice,
    estimatedInputTokens: fixed + historyTokens,
    budgetTokens,
    outputReserveTokens,
    systemTokens,
    historyTokens,
    userTokens,
    trimmedTurns: older.length
  }
}

/** Trim plain text so its estimate fits within maxTokens (used for oversized file blocks). */
export function fitTextToTokens(text: string, maxTokens: number, suffix = '\n…（已按上下文预算截断）'): string {
  if (maxTokens <= 0) return ''
  if (estimateTokens(text) <= maxTokens) return text
  const suffixCost = estimateTokens(suffix)
  const target = Math.max(0, maxTokens - suffixCost)
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(text.slice(0, mid)) <= target) low = mid
    else high = mid - 1
  }
  return `${text.slice(0, low)}${suffix}`
}

/**
 * Lightweight UI estimate for the context meter: system/tool-schema overhead +
 * the session messages that are actually re-sent next turn + draft prompt.
 *
 * Deliberately excluded:
 * - thinking text and proposals (never re-sent);
 * - historical image attachments (history is text-only, images are only sent
 *   in the turn they were attached to);
 * - live reference-file blocks, tool results and the output reserve (the
 *   main-process budget accounts for those; the footer labels this meter 粗估).
 * `maxTokens` is the input budget rather than the raw context window.
 */
export function estimateUiContextUsage(input: {
  contextWindow: number
  messages: { role: 'user' | 'assistant'; content: string; attachments?: { fileKind?: string }[] }[]
  draft?: string
}): { usedTokens: number; maxTokens: number; ratio: number } {
  const maxTokens = inputBudgetFor(input.contextWindow)
  // System prompt + tool schemas + project file list: a rough floor, not exact.
  let used = 900
  for (const message of input.messages) {
    used += MESSAGE_OVERHEAD_TOKENS + estimateTokens(message.content)
  }
  if (input.draft) used += estimateTokens(input.draft)
  return { usedTokens: used, maxTokens, ratio: Math.min(1, used / maxTokens) }
}
