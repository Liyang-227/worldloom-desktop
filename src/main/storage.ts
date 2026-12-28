import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AgentSettings,
  AppSettings,
  ChatSession,
  OnboardingProgress,
  RecentProject,
  SettingsPatch,
  ThemePreference
} from '@shared/types'
import { writeFileAtomicSync } from './fs-utils'
import { DEFAULT_AGENT_BASE_URL, DEFAULT_AGENT_MODEL, DEFAULT_AGENT_TEMPERATURE, normalizeBaseUrl } from './url'

/* --------------------------------- Shared --------------------------------- */

const THEMES: readonly ThemePreference[] = ['light', 'dark', 'system']
const MAX_RECENT_PROJECTS = 8
const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/

/**
 * Abstraction over Electron `safeStorage` (or a test double).
 * Encryption results are stored as text (the Electron adapter uses base64).
 */
export interface SecretCipher {
  isAvailable(): boolean
  encrypt(plainText: string): string
  decrypt(cipherText: string): string
}

/** Cipher used when no secure storage is available; never persists secrets. */
export const noopCipher: SecretCipher = {
  isAvailable: () => false,
  encrypt: () => {
    throw new Error('当前环境不支持安全存储')
  },
  decrypt: () => {
    throw new Error('当前环境不支持安全存储')
  }
}

function readJsonFile(filePath: string): unknown {
  try {
    const text = fs.readFileSync(filePath, 'utf8')
    if (!text.trim()) return null
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clampTemperature(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_AGENT_TEMPERATURE
  return Math.min(2, Math.max(0, value))
}

/** Case-insensitive on Windows so the same folder opened with different casing dedupes. */
function rootKey(root: string): string {
  const resolved = path.resolve(root).replace(/[\\/]+$/, '') || path.resolve(root)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function writeJsonTolerant(filePath: string, value: unknown, label: string): boolean {
  try {
    writeFileAtomicSync(filePath, `${JSON.stringify(value, null, 2)}\n`)
    return true
  } catch (err) {
    console.error(`[worldloom] 无法写入${label}：${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

/* ------------------------------ SettingsStore ----------------------------- */

interface PersistedAgentSettings {
  baseUrl: string
  model: string
  temperature: number
  contextWindow: number
  webSearchEnabled: boolean
  visionEnabled: boolean
  /** Base64 safeStorage ciphertext; never plaintext. */
  apiKeyEncrypted?: string
}

interface PersistedSettings {
  theme: ThemePreference
  agent: PersistedAgentSettings
  onboarding: OnboardingProgress
}

const ONBOARDING_KEYS: readonly (keyof OnboardingProgress)[] = ['dismissed', 'workspace', 'write', 'model', 'chat', 'review']

function defaultOnboarding(): OnboardingProgress {
  return { dismissed: false, workspace: false, write: false, model: false, chat: false, review: false }
}

export interface SettingsStoreOptions {
  dataDir: string
  cipher?: SecretCipher
}

export interface AgentRuntimeConfig {
  baseUrl: string
  model: string
  temperature: number
  apiKey: string | null
  contextWindow: number
  webSearchEnabled: boolean
  visionEnabled: boolean
}

export const DEFAULT_CONTEXT_WINDOW = 65_536
export const MIN_CONTEXT_WINDOW = 8_192
export const MAX_CONTEXT_WINDOW = 2_000_000

function clampContextWindow(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONTEXT_WINDOW
  return Math.min(MAX_CONTEXT_WINDOW, Math.max(MIN_CONTEXT_WINDOW, Math.round(value)))
}

/**
 * Persists app settings in `<dataDir>/settings.json`.
 * The API key is only ever written encrypted through the injected cipher.
 * When no cipher is available the key is kept in memory for the current session
 * only (hasApiKey reports false so the UI knows it will not survive a restart).
 */
export class SettingsStore {
  private readonly filePath: string
  private readonly cipher: SecretCipher
  private data: PersistedSettings
  private memoryApiKey: string | null = null
  /** Last non-fatal issue (e.g. undecryptable key), surfaced for diagnostics. */
  private lastWarning: string | null = null

  constructor(options: SettingsStoreOptions) {
    this.filePath = path.join(options.dataDir, 'settings.json')
    this.cipher = options.cipher ?? noopCipher
    this.data = this.load()
    if (this.data.agent.apiKeyEncrypted && !this.cipher.isAvailable()) {
      this.lastWarning = '系统安全存储当前不可用，已保存的 API 密钥暂时无法读取；请重新填写密钥。'
      console.warn('[worldloom] 系统安全存储不可用，无法解密已保存的 API 密钥。')
    }
  }

  private defaults(): PersistedSettings {
    return {
      theme: 'system',
      agent: {
        baseUrl: DEFAULT_AGENT_BASE_URL,
        model: DEFAULT_AGENT_MODEL,
        temperature: DEFAULT_AGENT_TEMPERATURE,
        contextWindow: DEFAULT_CONTEXT_WINDOW,
        webSearchEnabled: true,
        visionEnabled: true
      },
      onboarding: defaultOnboarding()
    }
  }

  private load(): PersistedSettings {
    const result = this.defaults()
    const raw = readJsonFile(this.filePath)
    if (!isRecord(raw)) return result
    if (THEMES.includes(raw.theme as ThemePreference)) result.theme = raw.theme as ThemePreference
    if (isRecord(raw.agent)) {
      const agent = raw.agent
      if (typeof agent.baseUrl === 'string' && agent.baseUrl.trim()) {
        // Validate with normalizeBaseUrl but persist the trimmed raw value so
        // the saved setting round-trips unchanged.
        try {
          normalizeBaseUrl(agent.baseUrl)
          result.agent.baseUrl = agent.baseUrl.trim()
        } catch {
          /* keep default for invalid persisted values */
        }
      }
      if (typeof agent.model === 'string' && agent.model.trim()) {
        result.agent.model = agent.model.trim().slice(0, 120)
      }
      if (typeof agent.temperature === 'number') {
        result.agent.temperature = clampTemperature(agent.temperature)
      }
      if (typeof agent.contextWindow === 'number') {
        result.agent.contextWindow = clampContextWindow(agent.contextWindow)
      }
      if (typeof agent.webSearchEnabled === 'boolean') {
        result.agent.webSearchEnabled = agent.webSearchEnabled
      }
      if (typeof agent.visionEnabled === 'boolean') {
        result.agent.visionEnabled = agent.visionEnabled
      }
      if (typeof agent.apiKeyEncrypted === 'string' && agent.apiKeyEncrypted) {
        result.agent.apiKeyEncrypted = agent.apiKeyEncrypted
      }
    }
    if (isRecord(raw.onboarding)) {
      for (const key of ONBOARDING_KEYS) {
        const value = raw.onboarding[key]
        if (typeof value === 'boolean') result.onboarding[key] = value
      }
    }
    return result
  }

  /** Public settings shape — never includes the API key itself. */
  getSettings(): AppSettings {
    const agent: AgentSettings = {
      baseUrl: this.data.agent.baseUrl,
      model: this.data.agent.model,
      temperature: this.data.agent.temperature,
      hasApiKey: this.hasApiKey(),
      contextWindow: this.data.agent.contextWindow,
      webSearchEnabled: this.data.agent.webSearchEnabled,
      visionEnabled: this.data.agent.visionEnabled
    }
    return { theme: this.data.theme, agent, onboarding: { ...this.data.onboarding } }
  }

  /** True only when the key can be (or is already) stored safely. */
  hasApiKey(): boolean {
    if (!this.cipher.isAvailable()) return false
    return Boolean(this.memoryApiKey || this.data.agent.apiKeyEncrypted)
  }

  /** Internal config used by the agent — includes the decrypted key. */
  getAgentConfig(): AgentRuntimeConfig {
    return {
      baseUrl: this.data.agent.baseUrl,
      model: this.data.agent.model,
      temperature: this.data.agent.temperature,
      apiKey: this.getApiKey(),
      contextWindow: this.data.agent.contextWindow,
      webSearchEnabled: this.data.agent.webSearchEnabled,
      visionEnabled: this.data.agent.visionEnabled
    }
  }

  /** Decrypted API key, or null. Keeps a session-only key in memory when encryption is unavailable. */
  getApiKey(): string | null {
    if (this.memoryApiKey) return this.memoryApiKey
    const encrypted = this.data.agent.apiKeyEncrypted
    if (!encrypted || !this.cipher.isAvailable()) return null
    try {
      const key = this.cipher.decrypt(encrypted)
      return typeof key === 'string' && key.trim() ? key : null
    } catch {
      this.lastWarning = 'API 密钥无法解密（系统凭据环境可能已变化），请重新填写并保存密钥。'
      console.warn('[worldloom] API 密钥解密失败，请重新填写。')
      return null
    }
  }

  getWarning(): string | null {
    return this.lastWarning
  }

  /**
   * Apply a partial update.
   * - `agent.apiKey` undefined keeps the stored key, null (or '') clears it, a string replaces it.
   * - theme is validated, temperature is clamped to 0–2.
   */
  applyPatch(patch: SettingsPatch): AppSettings {
    if (!isRecord(patch)) throw new Error('设置内容格式无效。')
    const next: PersistedSettings = {
      theme: this.data.theme,
      agent: { ...this.data.agent },
      onboarding: { ...this.data.onboarding }
    }

    let keyOp: 'keep' | 'clear' | 'set' = 'keep'
    let newKey: string | null = null

    const rawTheme: unknown = patch.theme
    if (rawTheme !== undefined) {
      if (typeof rawTheme !== 'string' || !THEMES.includes(rawTheme as ThemePreference)) {
        throw new Error('主题设置无效，只能是 light、dark 或 system。')
      }
      next.theme = rawTheme as ThemePreference
    }

    const agent = patch.agent as unknown
    if (agent !== undefined) {
      if (!isRecord(agent)) throw new Error('Agent 设置格式无效。')
      if (agent.baseUrl !== undefined) {
        if (typeof agent.baseUrl !== 'string') throw new Error('API 地址必须是文本。')
        const trimmed = agent.baseUrl.trim()
        next.agent.baseUrl = trimmed ? normalizeBaseUrl(trimmed) : DEFAULT_AGENT_BASE_URL
      }
      if (agent.model !== undefined) {
        if (typeof agent.model !== 'string') throw new Error('模型名称必须是文本。')
        const model = agent.model.trim()
        if (!model) throw new Error('模型名称不能为空。')
        if (model.length > 120) throw new Error('模型名称过长（最多 120 个字符）。')
        next.agent.model = model
      }
      if (agent.temperature !== undefined) {
        if (typeof agent.temperature !== 'number' || !Number.isFinite(agent.temperature)) {
          throw new Error('温度必须是 0 到 2 之间的数字。')
        }
        next.agent.temperature = clampTemperature(agent.temperature)
      }
      if (agent.contextWindow !== undefined) {
        if (typeof agent.contextWindow !== 'number' || !Number.isFinite(agent.contextWindow)) {
          throw new Error('上下文窗口必须是数字（单位：tokens）。')
        }
        if (agent.contextWindow < MIN_CONTEXT_WINDOW || agent.contextWindow > MAX_CONTEXT_WINDOW) {
          throw new Error(`上下文窗口需在 ${MIN_CONTEXT_WINDOW.toLocaleString('en-US')} 到 ${MAX_CONTEXT_WINDOW.toLocaleString('en-US')} tokens 之间。`)
        }
        next.agent.contextWindow = clampContextWindow(agent.contextWindow)
      }
      if (agent.webSearchEnabled !== undefined) {
        if (typeof agent.webSearchEnabled !== 'boolean') throw new Error('联网搜索开关必须是布尔值。')
        next.agent.webSearchEnabled = agent.webSearchEnabled
      }
      if (agent.visionEnabled !== undefined) {
        if (typeof agent.visionEnabled !== 'boolean') throw new Error('视觉理解开关必须是布尔值。')
        next.agent.visionEnabled = agent.visionEnabled
      }
      if (agent.apiKey !== undefined) {
        if (agent.apiKey === null) {
          keyOp = 'clear'
        } else if (typeof agent.apiKey === 'string') {
          const key = agent.apiKey.trim()
          if (key === '') {
            keyOp = 'clear'
          } else {
            if (key.length > 4096) throw new Error('API 密钥过长。')
            keyOp = 'set'
            newKey = key
          }
        } else {
          throw new Error('API 密钥格式无效。')
        }
      }
    }

    const onboarding = patch.onboarding as unknown
    if (onboarding !== undefined) {
      if (!isRecord(onboarding)) throw new Error('引导进度格式无效。')
      for (const key of ONBOARDING_KEYS) {
        const value = onboarding[key]
        if (value === undefined) continue
        if (typeof value !== 'boolean') throw new Error(`引导进度字段 ${key} 必须是布尔值。`)
        next.onboarding[key] = value
      }
    }

    if (keyOp === 'clear') {
      next.agent.apiKeyEncrypted = undefined
      this.memoryApiKey = null
    } else if (keyOp === 'set' && newKey) {
      this.memoryApiKey = newKey
      if (this.cipher.isAvailable()) {
        try {
          const encrypted = this.cipher.encrypt(newKey)
          if (typeof encrypted !== 'string' || !encrypted) throw new Error('empty cipher text')
          next.agent.apiKeyEncrypted = encrypted
        } catch {
          // Never persist plaintext: fall back to memory-only.
          next.agent.apiKeyEncrypted = undefined
          this.lastWarning = '系统安全存储不可用，API 密钥仅保存在本次会话内存中，重启后需要重新填写。'
          console.warn('[worldloom] 加密 API 密钥失败，已改为仅内存保存（不落盘）。')
        }
      } else {
        // Cannot encrypt: do not write plaintext, drop any stale ciphertext, keep in memory.
        next.agent.apiKeyEncrypted = undefined
        this.lastWarning = '系统安全存储不可用，API 密钥仅保存在本次会话内存中，重启后需要重新填写。'
      }
    }

    const changed = JSON.stringify(next) !== JSON.stringify(this.data)
    this.data = next
    if (changed) writeJsonTolerant(this.filePath, this.data, '设置文件')
    return this.getSettings()
  }
}

/* ------------------------------- RecentStore ------------------------------ */

export interface RecentStoreOptions {
  dataDir: string
  limit?: number
}

/** Recently opened workspaces stored in `<dataDir>/recent.json` (deduped, newest first). */
export class RecentStore {
  private readonly filePath: string
  private readonly limit: number
  private items: RecentProject[]

  constructor(options: RecentStoreOptions) {
    this.filePath = path.join(options.dataDir, 'recent.json')
    this.limit = Math.max(1, options.limit ?? MAX_RECENT_PROJECTS)
    this.items = this.load()
  }

  private load(): RecentProject[] {
    const raw = readJsonFile(this.filePath)
    const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.projects) ? raw.projects : []
    const seen = new Set<string>()
    const items: RecentProject[] = []
    for (const entry of list) {
      if (!isRecord(entry)) continue
      if (typeof entry.root !== 'string' || !entry.root.trim()) continue
      let real = entry.root
      try {
        real = path.resolve(entry.root)
      } catch {
        continue
      }
      let key: string
      try {
        key = rootKey(real)
      } catch {
        continue
      }
      if (seen.has(key)) continue
      seen.add(key)
      items.push({
        root: real,
        name: typeof entry.name === 'string' && entry.name ? entry.name : path.basename(real) || real,
        lastOpenedAt:
          typeof entry.lastOpenedAt === 'string' && entry.lastOpenedAt
            ? entry.lastOpenedAt
            : new Date(0).toISOString()
      })
      if (items.length >= this.limit) break
    }
    return items
  }

  private persist(): void {
    writeJsonTolerant(this.filePath, this.items, '最近项目记录')
  }

  /** Existing projects, newest first; missing folders are pruned. */
  list(): RecentProject[] {
    const existing = this.items.filter((item) => {
      try {
        return fs.statSync(item.root).isDirectory()
      } catch {
        return false
      }
    })
    if (existing.length !== this.items.length) {
      this.items = existing
      this.persist()
    }
    return this.items.map((item) => ({ ...item }))
  }

  /** Add (or move to the top) a workspace root. Returns the updated list. */
  add(root: string): RecentProject[] {
    if (typeof root !== 'string' || !root.trim()) throw new Error('工作区路径不能为空。')
    const resolved = path.resolve(root.trim())
    let real = resolved
    try {
      real = fs.realpathSync(resolved)
    } catch {
      /* keep resolved path; caller normally passes an existing folder */
    }
    const key = rootKey(real)
    const rest = this.items.filter((item) => rootKey(item.root) !== key)
    const entry: RecentProject = {
      root: real,
      name: path.basename(real) || real,
      lastOpenedAt: new Date().toISOString()
    }
    this.items = [entry, ...rest].slice(0, this.limit)
    this.persist()
    return this.list()
  }

  remove(root: string): RecentProject[] {
    if (typeof root !== 'string' || !root.trim()) throw new Error('工作区路径不能为空。')
    const key = rootKey(root)
    const before = this.items.length
    this.items = this.items.filter((item) => rootKey(item.root) !== key)
    if (this.items.length !== before) this.persist()
    return this.list()
  }
}

/* ------------------------------- SessionStore ----------------------------- */

export interface SessionStoreOptions {
  dataDir: string
}

function normalizeSession(session: unknown, fallbackId?: string): ChatSession | null {
  if (!isRecord(session)) return null
  const id = typeof session.id === 'string' && session.id ? session.id : fallbackId
  if (!id || !SAFE_SESSION_ID.test(id)) return null
  if (!Array.isArray(session.messages)) return null
  const now = new Date().toISOString()
  const messages: ChatSession['messages'] = []
  for (const message of session.messages) {
    if (!isRecord(message)) return null
    if (message.role !== 'user' && message.role !== 'assistant') return null
    if (typeof message.content !== 'string') return null
    messages.push(message as unknown as ChatSession['messages'][number])
  }
  const title = typeof session.title === 'string' && session.title.trim() ? session.title.trim().slice(0, 200) : '未命名会话'
  const createdAt = typeof session.createdAt === 'string' && session.createdAt ? session.createdAt : now
  const updatedAt = typeof session.updatedAt === 'string' && session.updatedAt ? session.updatedAt : now
  return {
    ...(session as unknown as ChatSession),
    id,
    title,
    createdAt,
    updatedAt,
    pinned: session.pinned === true ? true : undefined,
    messages
  }
}

/** Chat sessions stored as `<dataDir>/sessions/<sha1(root)>/<sessionId>.json`. */
export class SessionStore {
  private readonly baseDir: string

  constructor(options: SessionStoreOptions) {
    this.baseDir = path.join(options.dataDir, 'sessions')
  }

  /** Stable directory for a workspace root. */
  dirFor(root: string): string {
    if (typeof root !== 'string' || !root.trim()) throw new Error('工作区路径不能为空。')
    const hash = createHash('sha1').update(rootKey(root)).digest('hex')
    return path.join(this.baseDir, hash)
  }

  /** All valid sessions for the workspace, newest updatedAt first. Unreadable files are skipped. */
  list(root: string): ChatSession[] {
    const dir = this.dirFor(root)
    let names: string[]
    try {
      names = fs.readdirSync(dir)
    } catch {
      return []
    }
    const sessions: ChatSession[] = []
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.json')) continue
      const raw = readJsonFile(path.join(dir, name))
      const session = normalizeSession(raw, name.slice(0, -5))
      if (session) sessions.push(session)
    }
    sessions.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      const byTime = String(b.updatedAt).localeCompare(String(a.updatedAt))
      return byTime !== 0 ? byTime : b.id.localeCompare(a.id)
    })
    return sessions
  }

  /** Atomically create or overwrite a session. Throws a readable error on failure. */
  save(root: string, session: ChatSession): void {
    this.assertRootExists(root)
    const normalized = normalizeSession(session)
    if (!normalized) {
      throw new Error('会话数据格式无效：需要合法的 id、title 与消息列表。')
    }
    const dir = this.dirFor(root)
    try {
      fs.mkdirSync(dir, { recursive: true })
      writeFileAtomicSync(path.join(dir, `${normalized.id}.json`), `${JSON.stringify(normalized, null, 2)}\n`)
    } catch (err) {
      throw new Error(`保存会话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  remove(root: string, id: string): void {
    this.assertRootExists(root)
    if (typeof id !== 'string' || !SAFE_SESSION_ID.test(id)) throw new Error('会话 ID 无效。')
    try {
      fs.unlinkSync(path.join(this.dirFor(root), `${id}.json`))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new Error(`删除会话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** The workspace folder must still exist before a session is written or removed. */
  private assertRootExists(root: string): void {
    if (typeof root !== 'string' || !root.trim()) throw new Error('工作区路径不能为空。')
    let stat: fs.Stats
    try {
      stat = fs.statSync(path.resolve(root.trim()))
    } catch {
      throw new Error('工作区目录不存在，请重新打开项目。')
    }
    if (!stat.isDirectory()) throw new Error('工作区路径不是文件夹。')
  }
}
