/**
 * Base URL helpers for OpenAI-compatible endpoints.
 * Pure functions, safe to unit test without Electron.
 */

const DEFAULT_BASE_PATH = '/v1'

export const DEFAULT_AGENT_BASE_URL = 'https://api.deepseek.com'
export const DEFAULT_AGENT_MODEL = 'deepseek-flash'
export const DEFAULT_AGENT_TEMPERATURE = 0.7

/**
 * Normalize a user supplied base URL:
 * - trims whitespace and trailing slashes
 * - strips a trailing `/chat/completions`
 * - appends `/v1` when the path is empty
 * Returns e.g. `https://api.deepseek.com/v1`.
 * Throws a readable Chinese error for invalid input.
 */
export function normalizeBaseUrl(raw: string): string {
  if (typeof raw !== 'string') throw new Error('API 地址必须是文本。')
  const input = raw.trim()
  if (!input) throw new Error('API 地址不能为空。')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('API 地址格式无效，应为 http:// 或 https:// 开头的完整地址。')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('API 地址仅支持 http:// 或 https:// 协议。')
  }
  if (!url.hostname) throw new Error('API 地址缺少主机名。')
  let pathname = url.pathname.replace(/\/+$/, '')
  pathname = pathname.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '')
  if (!pathname) pathname = DEFAULT_BASE_PATH
  return `${url.protocol}//${url.host}${pathname}`
}

/** True when the base URL points at the local machine (a key is optional there). */
export function isLocalBaseUrl(baseUrl: string): boolean {
  let host: string
  try {
    host = new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return false
  }
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (bare === 'localhost' || bare === '127.0.0.1' || bare === '::1' || bare === '0.0.0.0') return true
  return bare.endsWith('.localhost')
}

export function chatCompletionsUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/chat/completions`
}

export function modelsUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/models`
}
