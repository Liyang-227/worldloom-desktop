import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  Clapperboard,
  Compass,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderPlus,
  Info,
  PanelLeft,
  RefreshCw,
  Save,
  Search,
  Settings,
  Sparkles,
  SunMoon,
  TriangleAlert,
  X
} from 'lucide-react'
import type {
  AgentEvent,
  AppSettings,
  ChatMessage,
  ChatSession,
  EditorContextSnapshot,
  ExternalFileAttachment,
  FileContent,
  FileProposal,
  OnboardingProgress,
  OpenProjectResult,
  ProjectInfo,
  RecentProject,
  TreeNode
} from '@shared/types'
import { basename } from '@shared/paths'
import { countCharacters, countWords } from '@shared/text'
import { formatCount, modKeyLabel } from './lib/format'
import { errorMessage } from './lib/errors'
import { AgentPanel } from './components/agent/AgentPanel'
import { EditorPane } from './components/editor/EditorPane'
import type { EditorTab } from './components/editor/types'
import { Sidebar } from './components/sidebar/Sidebar'
import { WelcomeScreen } from './components/welcome/WelcomeScreen'
import { SettingsDialog } from './components/settings/SettingsDialog'
import { CommandPalette, type PaletteCommand } from './components/CommandPalette'
import { BrandIdent } from './components/BrandIdent'
import { BootSplash } from './components/splash/BootSplash'
import { GuidedChecklist } from './components/onboarding/GuidedChecklist'
import { ConfirmDialog, Modal } from './components/common/Modal'
import { WindowControls } from './components/WindowControls'
import './styles/app.css'

const SIDEBAR_MIN = 220
const SIDEBAR_MAX = 430
const SIDEBAR_DEFAULT = 272
const AGENT_MIN = 340
const AGENT_MAX = 960
const AGENT_DEFAULT = 448

const COLLAPSE_SIDEBAR_KEY = 'wl.sidebarOpen'
const COLLAPSE_AGENT_KEY = 'wl.agentOpen'
const SIDEBAR_WIDTH_KEY = 'wl.sidebarWidth'
const AGENT_WIDTH_KEY = 'wl.agentWidth'
const GUIDE_OPEN_KEY = 'wl.guideOpen'
const SPLASH_MIN_MS = 1650
const ONBOARDING_DEFAULTS: OnboardingProgress = {
  dismissed: false,
  workspace: false,
  write: false,
  model: false,
  chat: false,
  review: false
}

const EMPTY_EDITOR_CONTEXT: EditorContextSnapshot = {
  activePath: null,
  dirty: false,
  selectionText: '',
  cursorLine: 1,
  cursorColumn: 1,
  openPaths: []
}

/** v0.4: 将主进程读取结果（含文档/图片/代码等只读格式）映射到编辑器标签字段。 */
function tabFieldsFromFile(file: FileContent): Partial<EditorTab> {
  const kind = file.fileKind ?? 'markdown'
  return {
    fileKind: kind,
    readOnly: file.readOnly ?? (kind !== 'markdown' && kind !== 'text'),
    note: file.note,
    dataUrl: file.dataUrl,
    mediaType: file.mediaType,
    truncated: file.truncated,
    saveError: null,
    saveErrorCode: null,
    saveAttempts: 0,
    nextRetryAt: undefined
  }
}

type BusyKind = 'pick' | 'sample' | 'recent' | 'refresh' | null
type ToastTone = 'info' | 'success' | 'error'
type DragKind = 'sidebar' | 'agent'
type CreateRequest = { type: 'file' | 'folder'; parentPath: string; nonce: number }

interface ToastItem {
  id: string
  message: string
  tone: ToastTone
}

interface StreamingState {
  requestId: string
  sessionId: string
  messageId: string
}

interface StreamingRefState extends StreamingState {
  root: string
  startedAt: number
}

interface SaveOutcome {
  content?: string
  aborted?: boolean
  error?: string
}

function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
    return bare === 'localhost' || bare === '127.0.0.1' || bare === '::1' || bare === '0.0.0.0' || bare.endsWith('.localhost')
  } catch {
    return false
  }
}

function hasUsableKeyFor(settings: AppSettings): boolean {
  return settings.agent.hasApiKey || isLocalEndpoint(settings.agent.baseUrl)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === '1') return true
    if (raw === '0') return false
  } catch {
    // localStorage can be unavailable in hardened Electron profiles.
  }
  return fallback
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = Number(window.localStorage.getItem(key))
    if (Number.isFinite(raw) && raw > 0) return clamp(raw, min, max)
  } catch {
    // ignore storage failures
  }
  return fallback
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // ignore storage failures
  }
}

function collectFiles(nodes: TreeNode[]): string[] {
  const result: string[] = []
  const walk = (items: TreeNode[]) => {
    for (const node of items) {
      if (node.type === 'file') result.push(node.path)
      else if (node.children) walk(node.children)
    }
  }
  walk(nodes)
  return result
}

function pickInitialFile(tree: TreeNode[]): string | null {
  const files = collectFiles(tree)
  const rootReadme = files.find((path) => /^readme\.(md|txt)$/i.test(path))
  if (rootReadme) return rootReadme
  const anyReadme = files.find((path) => /(^|\/)readme\.(md|txt)$/i.test(path))
  if (anyReadme) return anyReadme
  return files.find((path) => path.toLowerCase().endsWith('.md')) ?? files[0] ?? null
}

function makeSessionTitle(prompt: string): string {
  const flat = prompt.replace(/\s+/g, ' ').trim()
  if (!flat) return '新对话'
  return flat.length > 22 ? `${flat.slice(0, 22)}…` : flat
}

function saveKey(root: string, path: string): string {
  return `${root}\u0000${path}`
}

/** Exponential backoff for failed autosaves: 2s, 4s, 8s … capped at 60s. */
function retryDelayFor(attempts: number): number {
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, attempts - 1))
}

function ToastStack({
  toasts,
  onDismiss
}: {
  toasts: ToastItem[]
  onDismiss: (id: string) => void
}): React.JSX.Element {
  return (
    <div className="wl-toasts" aria-live="polite" aria-relevant="additions">
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <motion.div
            key={toast.id}
            layout
            className={`wl-toast is-${toast.tone}`}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            initial={{ opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          >
            <span className="wl-toast-icon" aria-hidden="true">
              {toast.tone === 'error' ? (
                <TriangleAlert size={14} />
              ) : toast.tone === 'success' ? (
                <CheckCircle2 size={14} />
              ) : (
                <Info size={14} />
              )}
            </span>
            <span className="wl-toast-text">{toast.message}</span>
            <button
              type="button"
              className="wl-toast-close"
              onClick={() => onDismiss(toast.id)}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}

export default function App(): React.JSX.Element {
  /* ------------------------------- boot / settings ------------------------------ */
  const [boot, setBoot] = useState<'loading' | 'ready' | 'error'>('loading')
  const [bootError, setBootError] = useState('')
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([])
  const [version, setVersion] = useState('')
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>('light')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [identOpen, setIdentOpen] = useState(false)
  const [splashVisible, setSplashVisible] = useState(true)
  const [splashMinElapsed, setSplashMinElapsed] = useState(false)

  /* --------------------------------- workspace -------------------------------- */
  const [project, setProject] = useState<ProjectInfo | null>(null)
  const [tree, setTree] = useState<TreeNode[]>([])
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [recentFiles, setRecentFiles] = useState<string[]>([])
  const [busy, setBusy] = useState<BusyKind>(null)
  const [pendingCloseTab, setPendingCloseTab] = useState<string | null>(null)
  const [closePromptOpen, setClosePromptOpen] = useState(false)
  const [closeBusy, setCloseBusy] = useState(false)
  const [closePromptError, setClosePromptError] = useState('')
  const [openPrompt, setOpenPrompt] = useState<{
    kind: Exclude<BusyKind, 'refresh' | null>
    action: () => Promise<OpenProjectResult | null>
  } | null>(null)
  const [openPromptBusy, setOpenPromptBusy] = useState(false)
  const [openPromptError, setOpenPromptError] = useState('')
  const [createRequest, setCreateRequest] = useState<CreateRequest | null>(null)
  const [savedPulse, setSavedPulse] = useState(0)

  /* ---------------------------------- agent ----------------------------------- */
  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [contextFiles, setContextFiles] = useState<string[]>([])
  const [streaming, setStreaming] = useState<StreamingState | null>(null)
  const [applyingProposalId, setApplyingProposalId] = useState<string | null>(null)
  const [editorContext, setEditorContext] = useState<EditorContextSnapshot>(EMPTY_EDITOR_CONTEXT)

  /* ---------------------------------- layout ---------------------------------- */
  const [sidebarOpen, setSidebarOpen] = useState(() => readStoredBool(COLLAPSE_SIDEBAR_KEY, true))
  const [agentOpen, setAgentOpen] = useState(() => readStoredBool(COLLAPSE_AGENT_KEY, true))
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    readStoredWidth(SIDEBAR_WIDTH_KEY, SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX)
  )
  const [agentWidth, setAgentWidth] = useState(() =>
    readStoredWidth(AGENT_WIDTH_KEY, AGENT_DEFAULT, AGENT_MIN, AGENT_MAX)
  )
  const [guideOpen, setGuideOpen] = useState(() => readStoredBool(GUIDE_OPEN_KEY, true))
  const [dragging, setDragging] = useState<DragKind | null>(null)

  /* ---------------------------------- toasts ---------------------------------- */
  const [toasts, setToasts] = useState<ToastItem[]>([])

  /* ----------------------------------- refs ----------------------------------- */
  const projectRef = useRef<ProjectInfo | null>(null)
  const treeRef = useRef<TreeNode[]>([])
  const tabsRef = useRef<EditorTab[]>([])
  const activePathRef = useRef<string | null>(null)
  const recentFilesRef = useRef<string[]>([])
  const sessionsRef = useRef<ChatSession[]>([])
  const activeSessionIdRef = useRef<string | null>(null)
  const contextFilesRef = useRef<string[]>([])
  const streamingRef = useRef<StreamingRefState | null>(null)
  const sendingRef = useRef(false)
  const busyRef = useRef<BusyKind>(null)
  const applyingRef = useRef<string | null>(null)
  const abortTimerRef = useRef<number | null>(null)
  const savePromisesRef = useRef(new Map<string, Promise<boolean>>())
  const sessionSaveQueueRef = useRef(new Map<string, Promise<boolean>>())
  const sessionSaveFailedRef = useRef(new Set<string>())
  const toastTimers = useRef(new Map<string, number>())
  const projectEpochRef = useRef(0)
  const settingsRef = useRef<AppSettings | null>(null)
  const editorContextRef = useRef<EditorContextSnapshot>(EMPTY_EDITOR_CONTEXT)
  const sidebarWidthRef = useRef(sidebarWidth)
  const agentWidthRef = useRef(agentWidth)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  sidebarWidthRef.current = sidebarWidth
  agentWidthRef.current = agentWidth
  settingsRef.current = settings
  editorContextRef.current = editorContext

  const projectRoot = project?.root ?? null

  /* ------------------------------- commit helpers ------------------------------ */
  const commitProject = useCallback((next: ProjectInfo | null) => {
    projectRef.current = next
    setProject(next)
  }, [])

  const commitTree = useCallback((next: TreeNode[]) => {
    treeRef.current = next
    setTree(next)
  }, [])

  const commitTabs = useCallback((value: EditorTab[] | ((prev: EditorTab[]) => EditorTab[])) => {
    const next = typeof value === 'function' ? value(tabsRef.current) : value
    tabsRef.current = next
    setTabs(next)
  }, [])

  const commitActivePath = useCallback((next: string | null) => {
    activePathRef.current = next
    setActivePath(next)
  }, [])

  const commitRecentFiles = useCallback(
    (value: string[] | ((prev: string[]) => string[])) => {
      const next = typeof value === 'function' ? value(recentFilesRef.current) : value
      recentFilesRef.current = next
      setRecentFiles(next)
    },
    []
  )

  const commitSessions = useCallback(
    (value: ChatSession[] | ((prev: ChatSession[]) => ChatSession[])) => {
      const next = typeof value === 'function' ? value(sessionsRef.current) : value
      sessionsRef.current = next
      setSessions(next)
    },
    []
  )

  const commitActiveSessionId = useCallback((next: string | null) => {
    activeSessionIdRef.current = next
    setActiveSessionId(next)
  }, [])

  const commitContextFiles = useCallback(
    (value: string[] | ((prev: string[]) => string[])) => {
      const next = typeof value === 'function' ? value(contextFilesRef.current) : value
      contextFilesRef.current = next
      setContextFiles(next)
    },
    []
  )

  /* ---------------------------------- toasts ---------------------------------- */
  const dismissToast = useCallback((id: string) => {
    const timer = toastTimers.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      toastTimers.current.delete(id)
    }
    setToasts((previous) => previous.filter((toast) => toast.id !== id))
  }, [])

  const pushToast = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setToasts((previous) => [...previous, { id, message, tone }].slice(-4))
    const timer = window.setTimeout(
      () => {
        toastTimers.current.delete(id)
        setToasts((previous) => previous.filter((toast) => toast.id !== id))
      },
      tone === 'error' ? 5200 : 3400
    )
    toastTimers.current.set(id, timer)
  }, [])

  /**
   * Serialize session writes per workspace + session id. Streaming updates and
   * rapid pin/rename/delete actions can otherwise finish out of order and let
   * an older snapshot win. Failures are reported once per streak and the
   * returned promise never rejects (like saveTab), so callers can fire-and-forget.
   */
  const persistSession = useCallback(
    (root: string, session: ChatSession): Promise<boolean> => {
      const key = `${root}\u0000${session.id}`
      const previous = sessionSaveQueueRef.current.get(key) ?? Promise.resolve(true)
      const task = previous.then(async (): Promise<boolean> => {
        try {
          await window.worldloom.sessions.save(root, session)
          if (sessionSaveFailedRef.current.delete(key)) {
            pushToast('对话记录已恢复写入本地。', 'info')
          }
          return true
        } catch (cause) {
          if (!sessionSaveFailedRef.current.has(key)) {
            sessionSaveFailedRef.current.add(key)
            pushToast(`保存对话记录失败：${errorMessage(cause, '本地写入失败。')}`, 'error')
          }
          return false
        }
      })
      sessionSaveQueueRef.current.set(key, task)
      void task.finally(() => {
        if (sessionSaveQueueRef.current.get(key) === task) sessionSaveQueueRef.current.delete(key)
      })
      return task
    },
    [pushToast]
  )

  const markOnboarding = useCallback(
    (patch: Partial<OnboardingProgress>) => {
      const current = settingsRef.current
      if (!current) return
      const onboarding = { ...ONBOARDING_DEFAULTS, ...(current.onboarding ?? {}) }
      const keys = Object.keys(patch) as (keyof OnboardingProgress)[]
      if (!keys.some((key) => patch[key] !== undefined && onboarding[key] !== patch[key])) return
      const nextOnboarding: OnboardingProgress = { ...onboarding, ...patch }
      settingsRef.current = { ...current, onboarding: nextOnboarding }
      setSettings((previous) => (previous ? { ...previous, onboarding: nextOnboarding } : previous))
      void window.worldloom.app.updateSettings({ onboarding: patch }).catch((cause) => {
        pushToast(`保存引导进度失败：${errorMessage(cause, '本地写入失败。')}`, 'error')
      })
    },
    [pushToast]
  )

  useEffect(
    () => () => {
      for (const timer of toastTimers.current.values()) window.clearTimeout(timer)
      toastTimers.current.clear()
    },
    []
  )

  /* ---------------------------------- tabs ------------------------------------ */
  const patchTab = useCallback(
    (path: string, updater: (tab: EditorTab) => EditorTab, expectedRoot?: string) => {
      if (expectedRoot && projectRef.current?.root !== expectedRoot) return
      commitTabs((previous) => {
        const index = previous.findIndex((tab) => tab.path === path)
        if (index < 0) return previous
        const next = [...previous]
        next[index] = updater(previous[index])
        return next
      })
    },
    [commitTabs]
  )

  const removeTab = useCallback(
    (path: string) => {
      const previous = tabsRef.current
      const index = previous.findIndex((tab) => tab.path === path)
      if (index < 0) return
      const next = previous.filter((tab) => tab.path !== path)
      commitTabs(next)
      if (activePathRef.current === path) {
        const fallback = next.length > 0 ? next[Math.min(index, next.length - 1)] ?? null : null
        commitActivePath(fallback?.path ?? null)
      }
    },
    [commitActivePath, commitTabs]
  )

  const openFile = useCallback(
    async (rawPath: string, rootOverride?: string) => {
      const root = rootOverride ?? projectRef.current?.root
      if (!root) return
      const path = rawPath.replace(/\\/g, '/')
      const existing = tabsRef.current.find((tab) => tab.path === path)
      if (existing) {
        commitActivePath(path)
        commitRecentFiles((previous) => [path, ...previous.filter((item) => item !== path)].slice(0, 24))
        return
      }
      commitTabs((previous) => [
        ...previous,
        {
          path,
          content: '',
          savedContent: '',
          mtime: null,
          dirty: false,
          saving: false,
          conflict: null,
          loading: true
        }
      ])
      commitActivePath(path)
      commitRecentFiles((previous) => [path, ...previous.filter((item) => item !== path)].slice(0, 24))
      try {
        const file = await window.worldloom.files.read(root, path)
        if (projectRef.current?.root !== root) return
        patchTab(
          path,
          (tab) => ({
            ...tab,
            ...tabFieldsFromFile(file),
            content: file.content,
            savedContent: file.content,
            mtime: file.mtime,
            dirty: false,
            saving: false,
            conflict: null,
            loading: false
          }),
          root
        )
      } catch (cause) {
        if (projectRef.current?.root !== root) return
        const previous = tabsRef.current
        const index = previous.findIndex((tab) => tab.path === path)
        if (index < 0) return
        const next = previous.filter((tab) => tab.path !== path)
        commitTabs(next)
        if (activePathRef.current === path) {
          const fallback = next.length > 0 ? next[Math.min(index, next.length - 1)] ?? null : null
          commitActivePath(fallback?.path ?? null)
        }
        pushToast(`无法打开《${basename(path)}》：${errorMessage(cause, '读取稿件失败。')}`, 'error')
      }
    },
    [commitActivePath, commitRecentFiles, commitTabs, patchTab, pushToast]
  )

  /* ------------------------------- save pipeline ------------------------------- */
  const performSave = useCallback(
    async (path: string, options: { force?: boolean }): Promise<boolean> => {
      const root = projectRef.current?.root
      if (!root) return false
      const tab = tabsRef.current.find((item) => item.path === path)
      if (!tab || tab.loading) return false
      if (tab.readOnly) return false
      if (tab.conflict && !options.force) return false
      if (!tab.dirty && !options.force) {
        // A manual retry after a successful fallback save (or a late retry
        // timer that lost its dirty state) must clear the stale error banner.
        if (tab.saveError) {
          patchTab(
            path,
            (current) => ({
              ...current,
              saveError: null,
              saveErrorCode: null,
              saveAttempts: 0,
              nextRetryAt: undefined
            }),
            root
          )
        }
        return true
      }

      const sent = tab.content
      const expectedMtime = options.force ? undefined : tab.mtime
      patchTab(path, (current) => ({ ...current, saving: true }), root)

      try {
        const result = await window.worldloom.files.write(root, path, sent, expectedMtime)
        if (projectRef.current?.root !== root) return false
        if (result.ok && result.file) {
          const file = result.file
          patchTab(
            path,
            (current) => ({
              ...current,
              content: current.content,
              savedContent: sent,
              mtime: file.mtime,
              dirty: current.content !== sent,
              saving: false,
              conflict: null,
              saveError: null,
              saveErrorCode: null,
              saveAttempts: 0,
              nextRetryAt: undefined,
              loading: false
            }),
            root
          )
          setSavedPulse((value) => value + 1)
          return true
        }
        if (result.conflict) {
          patchTab(
            path,
            (current) => ({
              ...current,
              saving: false,
              saveError: null,
              saveErrorCode: null,
              saveAttempts: 0,
              nextRetryAt: undefined,
              conflict: '稿件在磁盘上已发生变化。请对比后选择「覆盖保存」或「重新载入」。'
            }),
            root
          )
          pushToast(`《${basename(path)}》在磁盘上已发生变化，未保存。`, 'error')
          return false
        }
        const message = result.error ?? '未知错误'
        const attempts = (tab.saveAttempts ?? 0) + 1
        const nextRetryAt = Date.now() + retryDelayFor(attempts)
        patchTab(
          path,
          (current) => ({
            ...current,
            saving: false,
            saveError: message,
            saveErrorCode: result.errorCode ?? null,
            saveAttempts: attempts,
            nextRetryAt
          }),
          root
        )
        // Only the first failure (or a changed error) raises a toast; automatic retries stay quiet.
        if (!tab.saveError) pushToast(`保存《${basename(path)}》失败：${message}`, 'error')
        return false
      } catch (cause) {
        if (projectRef.current?.root === root) {
          const message = errorMessage(cause, '写入稿件失败。')
          const attempts = (tab.saveAttempts ?? 0) + 1
          const nextRetryAt = Date.now() + retryDelayFor(attempts)
          patchTab(
            path,
            (current) => ({
              ...current,
              saving: false,
              saveError: message,
              saveErrorCode: null,
              saveAttempts: attempts,
              nextRetryAt
            }),
            root
          )
          if (!tab.saveError) pushToast(`保存《${basename(path)}》失败：${message}`, 'error')
        }
        return false
      }
    },
    [patchTab, pushToast]
  )

  const saveTab = useCallback(
    (path: string, options: { force?: boolean } = {}): Promise<boolean> => {
      const root = projectRef.current?.root
      if (!root) return Promise.resolve(false)
      const key = saveKey(root, path)
      const pending = savePromisesRef.current.get(key)
      if (pending) return pending
      const promise = performSave(path, options)
      savePromisesRef.current.set(key, promise)
      void promise.finally(() => {
        if (savePromisesRef.current.get(key) === promise) savePromisesRef.current.delete(key)
      })
      return promise
    },
    [performSave]
  )

  const flushTab = useCallback(
    async (path: string): Promise<boolean> => {
      const root = projectRef.current?.root
      if (!root) return false
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const pending = savePromisesRef.current.get(saveKey(root, path))
        if (pending) {
          const ok = await pending
          if (!ok) return false
          continue
        }
        const tab = tabsRef.current.find((item) => item.path === path)
      if (!tab) return false
      if (tab.loading || tab.conflict || tab.readOnly) return false
        if (!tab.dirty) return true
        const ok = await saveTab(path)
        if (!ok) return false
      }
      const finalTab = tabsRef.current.find((item) => item.path === path)
      return Boolean(finalTab && !finalTab.dirty && !finalTab.conflict)
    },
    [saveTab]
  )

  const reloadTab = useCallback(
    async (path: string) => {
      const root = projectRef.current?.root
      if (!root) return
      const snapshot = tabsRef.current.find((item) => item.path === path)
      try {
        const file = await window.worldloom.files.read(root, path)
        if (projectRef.current?.root !== root) return
        const current = tabsRef.current.find((item) => item.path === path)
        if (current && snapshot && current.content !== snapshot.content) {
          // The author kept typing while the disk read was in flight; never
          // clobber those newer edits with stale disk content.
          pushToast(`《${basename(path)}》在载入期间有新的修改，已保留你的内容。`, 'info')
          return
        }
        patchTab(
          path,
          (tab) => ({
            ...tab,
            ...tabFieldsFromFile(file),
            content: file.content,
            savedContent: file.content,
            mtime: file.mtime,
            dirty: false,
            saving: false,
            conflict: null,
            saveError: null,
            saveErrorCode: null,
            saveAttempts: 0,
            nextRetryAt: undefined,
            loading: false
          }),
          root
        )
        pushToast(`已重新载入《${basename(path)}》的磁盘内容。`, 'info')
      } catch (cause) {
        if (projectRef.current?.root === root) {
          pushToast(`重新载入《${basename(path)}》失败：${errorMessage(cause, '读取稿件失败。')}`, 'error')
        }
      }
    },
    [patchTab, pushToast]
  )

  const handleChange = useCallback(
    (path: string, value: string) => {
      const before = tabsRef.current.find((tab) => tab.path === path)
      if (before?.readOnly) return
      const dirty = before ? value !== before.savedContent : false
      patchTab(path, (tab) => ({
        ...tab,
        content: value,
        dirty: value !== tab.savedContent,
        saveError: null,
        saveErrorCode: null,
        nextRetryAt: undefined
      }))
      if (dirty) markOnboarding({ write: true })
    },
    [markOnboarding, patchTab]
  )

  const handleSave = useCallback(
    (path: string) => {
      void saveTab(path)
    },
    [saveTab]
  )

  const handleCloseTab = useCallback(
    (path: string) => {
      const tab = tabsRef.current.find((item) => item.path === path)
      if (!tab) return
      if (tab.loading) {
        removeTab(path)
        return
      }
      if (tab.saving) {
        pushToast('稿件正在保存，请稍候片刻再关闭。', 'info')
        return
      }
      if (tab.conflict && tab.dirty) {
        setPendingCloseTab(path)
        return
      }
      if (tab.dirty) {
        void (async () => {
          const ok = await flushTab(path)
          if (!ok) return
          const current = tabsRef.current.find((item) => item.path === path)
          if (current && !current.dirty && !current.conflict) removeTab(path)
        })()
        return
      }
      removeTab(path)
    },
    [flushTab, pushToast, removeTab]
  )

  const handleResolveConflict = useCallback(
    (path: string, action: 'overwrite' | 'reload') => {
      if (action === 'overwrite') void saveTab(path, { force: true })
      else void reloadTab(path)
    },
    [reloadTab, saveTab]
  )

  const handleActivate = useCallback(
    (path: string) => {
      commitActivePath(path)
      commitRecentFiles((previous) => [path, ...previous.filter((item) => item !== path)].slice(0, 24))
    },
    [commitActivePath, commitRecentFiles]
  )

  /* ------------------------------ sessions / streaming ------------------------- */
  const mutateSession = useCallback(
    (root: string, sessionId: string, updater: (session: ChatSession) => ChatSession): ChatSession | null => {
      if (projectRef.current?.root !== root) return null
      const previous = sessionsRef.current
      const index = previous.findIndex((session) => session.id === sessionId)
      if (index < 0) return null
      const updated = updater(previous[index])
      const next = [...previous]
      next[index] = updated
      sessionsRef.current = next
      setSessions(next)
      return updated
    },
    []
  )

  const mutateStreamMessage = useCallback(
    (current: StreamingRefState, updater: (message: ChatMessage) => ChatMessage): ChatSession | null => {
      return mutateSession(current.root, current.sessionId, (session) => ({
        ...session,
        updatedAt: new Date().toISOString(),
        messages: session.messages.map((message) =>
          message.id === current.messageId ? updater(message) : message
        )
      }))
    },
    [mutateSession]
  )

  const finishStreaming = useCallback(
    (requestId: string, outcome: SaveOutcome = {}) => {
      const current = streamingRef.current
      if (!current || current.requestId !== requestId) return
      streamingRef.current = null
      setStreaming(null)
      if (abortTimerRef.current !== null) {
        window.clearTimeout(abortTimerRef.current)
        abortTimerRef.current = null
      }
      const durationMs = Math.max(0, Date.now() - current.startedAt)
      const updated = mutateStreamMessage(current, (message) => {
        const content =
          typeof outcome.content === 'string' && outcome.content.length > 0 ? outcome.content : message.content
        return {
          ...message,
          content,
          error: outcome.error,
          aborted: outcome.aborted,
          durationMs,
          proposals: message.proposals ?? [],
          toolActivity: (message.toolActivity ?? []).map((activity) =>
            activity.status === 'running'
              ? { ...activity, status: 'error', detail: outcome.error ? '未完成' : '已中断' }
              : activity
          )
        }
      })
      if (updated) void persistSession(current.root, updated)
    },
    [mutateStreamMessage, persistSession]
  )

  useEffect(() => {
    const unsubscribe = window.worldloom.agent.onEvent((event: AgentEvent) => {
      const current = streamingRef.current
      if (!current || current.requestId !== event.requestId) return

      if (event.type === 'delta') {
        const text = event.text
        mutateStreamMessage(current, (message) => ({ ...message, content: message.content + text }))
        return
      }
      if (event.type === 'thinking') {
        const text = event.text
        mutateStreamMessage(current, (message) => ({
          ...message,
          thinking: (message.thinking ?? '') + text
        }))
        return
      }
      if (event.type === 'tool') {
        const activity = event.activity
        mutateStreamMessage(current, (message) => {
          const list = message.toolActivity ?? []
          return {
            ...message,
            toolActivity: list.some((item) => item.id === activity.id)
              ? list.map((item) => (item.id === activity.id ? activity : item))
              : [...list, activity]
          }
        })
        return
      }
      if (event.type === 'proposal') {
        const proposal = event.proposal
        mutateStreamMessage(current, (message) => {
          const list = message.proposals ?? []
          return {
            ...message,
            proposals: list.some((item) => item.id === proposal.id)
              ? list.map((item) => (item.id === proposal.id ? proposal : item))
              : [...list, proposal]
          }
        })
        return
      }
      if (event.type === 'usage') {
        mutateStreamMessage(current, (message) => ({ ...message, usage: event.usage }))
        return
      }
      if (event.type === 'context') {
        mutateStreamMessage(current, (message) => ({ ...message, contextNotice: event.notice }))
        return
      }
      if (event.type === 'done') {
        finishStreaming(current.requestId, { content: event.content, aborted: event.aborted })
        return
      }
      if (event.type === 'error') {
        finishStreaming(current.requestId, { error: event.message || 'Agent 请求失败。' })
      }
      // `start` carries no state we need to surface.
    })
    return unsubscribe
  }, [finishStreaming, mutateStreamMessage])

  const handleAbort = useCallback(() => {
    const current = streamingRef.current
    if (!current) return
    const requestId = current.requestId
    if (abortTimerRef.current !== null) window.clearTimeout(abortTimerRef.current)
    abortTimerRef.current = window.setTimeout(() => {
      abortTimerRef.current = null
      if (streamingRef.current?.requestId === requestId) {
        finishStreaming(requestId, { aborted: true })
      }
    }, 5000)
    void window.worldloom.agent.abort(requestId).catch((cause) => {
      if (streamingRef.current?.requestId === requestId) {
        finishStreaming(requestId, { error: errorMessage(cause, '中止生成失败。') })
      }
    })
  }, [finishStreaming])

  const handleSend = useCallback(
    async (rawPrompt: string, attachments: ExternalFileAttachment[] = []) => {
      const root = projectRef.current?.root
      const prompt = rawPrompt.trim()
      if (!root || !prompt || sendingRef.current || streamingRef.current) return
      sendingRef.current = true
      try {
        const active = activePathRef.current
          ? tabsRef.current.find((tab) => tab.path === activePathRef.current) ?? null
          : null
        if (active) {
          if (active.loading) {
            pushToast('当前稿件仍在载入，请稍候再发送。', 'info')
            return
          }
          if (active.conflict) {
            pushToast('当前稿件存在保存冲突，请先处理后再让协作者参考它。', 'error')
            return
          }
          if (active.dirty) {
            const ok = await flushTab(active.path)
            if (!ok) {
              // v0.4: 写盘失败不阻塞对话，但必须如实告知：磁盘仍是旧内容，
              // 协作者只能通过编辑器快照看到最新的未保存修改。
              pushToast(
                '当前稿件保存失败，磁盘上仍是旧内容；本次对话会使用编辑器中的未保存快照作为上下文。',
                'error'
              )
            }
          }
          if (projectRef.current?.root !== root) return
        }
        if (streamingRef.current) return

        const now = new Date().toISOString()
        const activeId = activeSessionIdRef.current
        const existing = activeId ? sessionsRef.current.find((session) => session.id === activeId) ?? null : null
        const sessionId = existing?.id ?? crypto.randomUUID()
        const requestId = crypto.randomUUID()
        // v0.4: 当前稿件不再自动附上；只发送用户手动选择的参考稿。
        const attached = Array.from(new Set(contextFilesRef.current))
        const contextPayload = attached.length > 0 ? attached : undefined
        const attachmentPayload = attachments.length > 0 ? attachments : undefined
        const userMessage: ChatMessage = {
          id: crypto.randomUUID(),
          role: 'user',
          content: prompt,
          createdAt: now,
          contextFiles: contextPayload,
          attachments: attachmentPayload
        }
        const assistantMessage: ChatMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: '',
          createdAt: now,
          toolActivity: [],
          proposals: []
        }
        const history = (existing?.messages ?? [])
          .filter((message) => message.content.trim().length > 0 && !message.error)
          .map((message) => ({ role: message.role, content: message.content }))
        const nextSession: ChatSession = existing
          ? {
              ...existing,
              updatedAt: now,
              messages: [...existing.messages, userMessage, assistantMessage]
            }
          : {
              id: sessionId,
              title: makeSessionTitle(prompt),
              createdAt: now,
              updatedAt: now,
              messages: [userMessage, assistantMessage]
            }
        commitSessions((previous) =>
          existing ? previous.map((session) => (session.id === sessionId ? nextSession : session)) : [nextSession, ...previous]
        )
        commitActiveSessionId(sessionId)
        void persistSession(root, nextSession)

        const streamState: StreamingState = {
          requestId,
          sessionId,
          messageId: assistantMessage.id
        }
        streamingRef.current = { ...streamState, root, startedAt: Date.now() }
        setStreaming(streamState)
        markOnboarding({ chat: true })

        window.worldloom.agent
          .chat({
            requestId,
            root,
            prompt,
            history,
            contextFiles: contextPayload,
            editorContext: editorContextRef.current,
            attachments: attachmentPayload
          })
          .then((result) => {
            if (streamingRef.current?.requestId === requestId) {
              finishStreaming(requestId, { content: result.content, aborted: result.aborted })
            }
          })
          .catch((cause) => {
            if (streamingRef.current?.requestId === requestId) {
              finishStreaming(requestId, { error: errorMessage(cause, 'Agent 请求失败。') })
            }
          })
      } catch (cause) {
        pushToast(`发送消息失败：${errorMessage(cause, '未知错误。')}`, 'error')
      } finally {
        sendingRef.current = false
      }
    },
    [commitActiveSessionId, commitSessions, finishStreaming, flushTab, markOnboarding, persistSession, pushToast]
  )

  const handleSelectSession = useCallback(
    (id: string | null) => {
      if (id && id === activeSessionIdRef.current) return
      if (streamingRef.current) {
        pushToast('正在生成回复，请先中止或等待完成。', 'info')
        return
      }
      if (id === null) {
        commitActiveSessionId(null)
        commitContextFiles([])
        return
      }
      commitActiveSessionId(id)
    },
    [commitActiveSessionId, commitContextFiles, pushToast]
  )

  const handleNewSession = useCallback(() => {
    if (streamingRef.current) {
      pushToast('正在生成回复，请先中止或等待完成。', 'info')
      return
    }
    commitActiveSessionId(null)
    commitContextFiles([])
  }, [commitActiveSessionId, commitContextFiles, pushToast])

  const handleDeleteSession = useCallback(
    async (id: string) => {
      const root = projectRef.current?.root
      if (!root) return
      const activeStream = streamingRef.current
      if (activeStream && activeStream.sessionId === id) {
        const requestId = activeStream.requestId
        finishStreaming(requestId, { aborted: true })
        void window.worldloom.agent.abort(requestId).catch(() => undefined)
      }
      try {
        // Let any in-flight save for this session (e.g. the aborted stream's
        // final snapshot) land before removing the file, otherwise the queued
        // save could recreate a session the author just deleted.
        const pendingSave = sessionSaveQueueRef.current.get(`${root}\u0000${id}`)
        if (pendingSave) await pendingSave
        await window.worldloom.sessions.remove(root, id)
        if (projectRef.current?.root !== root) return
        const remaining = sessionsRef.current
          .filter((session) => session.id !== id)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        commitSessions(remaining)
        if (activeSessionIdRef.current === id) {
          commitActiveSessionId(remaining[0]?.id ?? null)
        }
        pushToast('已删除这段对话。', 'info')
      } catch (cause) {
        if (projectRef.current?.root === root) {
          pushToast(errorMessage(cause, '删除对话失败。'), 'error')
        }
      }
    },
    [commitActiveSessionId, commitSessions, finishStreaming, pushToast]
  )

  const handleTogglePinSession = useCallback(
    (id: string, pinned: boolean) => {
      const root = projectRef.current?.root
      const session = sessionsRef.current.find((item) => item.id === id)
      if (!root || !session) return
      const updated: ChatSession = { ...session, pinned: pinned || undefined }
      commitSessions((previous) => previous.map((item) => (item.id === id ? updated : item)))
      void persistSession(root, updated)
    },
    [commitSessions, persistSession]
  )

  const handleRenameSession = useCallback(
    (id: string, rawTitle: string) => {
      const root = projectRef.current?.root
      const title = rawTitle.trim().slice(0, 60)
      const session = sessionsRef.current.find((item) => item.id === id)
      if (!root || !session || !title) return
      const updated: ChatSession = { ...session, title }
      commitSessions((previous) => previous.map((item) => (item.id === id ? updated : item)))
      void persistSession(root, updated)
    },
    [commitSessions, persistSession]
  )

  /* ------------------------------- workspace ---------------------------------- */
  const refreshWorkspace = useCallback(
    async (options: { silent?: boolean; root?: string; preserveTabs?: boolean } = {}): Promise<boolean> => {
      const root = options.root ?? projectRef.current?.root
      if (!root) return false
      if (!options.silent) {
        if (busyRef.current) return false
        busyRef.current = 'refresh'
        setBusy('refresh')
      }
      try {
        const result = await window.worldloom.workspace.refresh(root)
        if (projectRef.current?.root !== root) return false
        commitTree(result.tree)
        commitProject(result.info)
        setRecentProjects(result.recentProjects)
        const files = new Set(collectFiles(result.tree))
        if (!options.preserveTabs) {
          const previous = tabsRef.current
          const removed = previous.filter(
            (tab) => !tab.loading && !tab.dirty && !tab.conflict && !files.has(tab.path)
          )
          if (removed.length > 0) {
            const removedPaths = new Set(removed.map((tab) => tab.path))
            const next = previous.filter((tab) => !removedPaths.has(tab.path))
            const activeBefore = activePathRef.current
            commitTabs(next)
            if (activeBefore && removedPaths.has(activeBefore)) {
              const index = previous.findIndex((tab) => tab.path === activeBefore)
              const fallback = next.length > 0 ? next[Math.min(index, next.length - 1)] ?? null : null
              commitActivePath(fallback?.path ?? null)
            }
          }
        }
        const nextContext = contextFilesRef.current.filter((path) => files.has(path))
        if (nextContext.length !== contextFilesRef.current.length) {
          commitContextFiles(nextContext)
        }
        const nextRecent = recentFilesRef.current.filter((path) => files.has(path))
        if (nextRecent.length !== recentFilesRef.current.length) {
          commitRecentFiles(nextRecent)
        }
        if (!options.silent) pushToast('文件树已刷新。', 'info')
        return true
      } catch (cause) {
        if (projectRef.current?.root === root && !options.silent) {
          pushToast(errorMessage(cause, '刷新文件树失败。'), 'error')
        }
        return false
      } finally {
        if (!options.silent) {
          busyRef.current = null
          setBusy(null)
        }
      }
    },
    [commitActivePath, commitContextFiles, commitProject, commitRecentFiles, commitTabs, commitTree, pushToast]
  )

  /* ------------------------------- proposals ---------------------------------- */
  const findProposalLocation = useCallback((proposalId: string) => {
    for (const session of sessionsRef.current) {
      for (const message of session.messages) {
        if (message.proposals?.some((proposal) => proposal.id === proposalId)) {
          return { sessionId: session.id, messageId: message.id }
        }
      }
    }
    return null
  }, [])

  const updateProposalState = useCallback(
    (
      root: string,
      sessionId: string,
      messageId: string,
      proposalId: string,
      updater: (proposal: FileProposal) => FileProposal
    ): ChatSession | null => {
      const updated = mutateSession(root, sessionId, (session) => ({
        ...session,
        updatedAt: new Date().toISOString(),
        messages: session.messages.map((message) =>
          message.id !== messageId
            ? message
            : {
                ...message,
                proposals: (message.proposals ?? []).map((proposal) =>
                  proposal.id === proposalId ? updater(proposal) : proposal
                )
              }
        )
      }))
      if (updated) void persistSession(root, updated)
      return updated
    },
    [mutateSession, persistSession]
  )

  const handleApplyProposal = useCallback(
    async (proposal: FileProposal) => {
      const root = projectRef.current?.root
      if (!root) return
      if (proposal.status === 'applied' || proposal.status === 'discarded') return
      if (applyingRef.current) {
        pushToast('正在处理上一条提案，请稍候。', 'info')
        return
      }
      const location = findProposalLocation(proposal.id)
      if (!location) {
        pushToast('找不到这条提案所属的对话，无法采纳。', 'error')
        return
      }
      applyingRef.current = proposal.id
      setApplyingProposalId(proposal.id)
      const markConflict = (message: string) => {
        updateProposalState(root, location.sessionId, location.messageId, proposal.id, (item) => ({
          ...item,
          status: 'conflict',
          error: message
        }))
        pushToast(`《${basename(proposal.path)}》已发生变化，提案未写入。`, 'error')
      }
      try {
        const pendingSave = savePromisesRef.current.get(saveKey(root, proposal.path))
        if (pendingSave) await pendingSave
        if (projectRef.current?.root !== root) return

        const retry = proposal.status === 'conflict'
        const guardedTab = tabsRef.current.find((tab) => tab.path === proposal.path)
        if (guardedTab && guardedTab.dirty) {
          // The first pass tolerates an untouched draft that still equals the baseline
          // (for example after an external formatter ran). A retry overwrite must never
          // discard any unsaved editor text: the user may have edited while the proposal
          // was already in conflict.
          const safeToWrite = retry
            ? guardedTab.content === proposal.content
            : guardedTab.content === proposal.baseContent || guardedTab.content === proposal.content
          if (!safeToWrite) {
            markConflict('稿件在编辑器中还有未保存的改动，提案未写入。请先保存或撤销改动，再重新采纳。')
            return
          }
        }
        if (!retry) {
          let disk: FileContent | null = null
          let missing = false
          try {
            disk = await window.worldloom.files.read(root, proposal.path)
          } catch {
            missing = true
          }
          if (projectRef.current?.root !== root) return
          const changed =
            proposal.baseMtime === null
              ? !missing
              : missing || !disk || disk.mtime !== proposal.baseMtime
          if (changed) {
            markConflict('稿件在提案生成后已被修改或出现。请检查差异后再次采纳以覆盖，或放弃提案。')
            return
          }
        }

        const expectedMtime: number | null | undefined = retry ? undefined : proposal.baseMtime
        const result = await window.worldloom.files.write(root, proposal.path, proposal.content, expectedMtime)
        if (projectRef.current?.root !== root) return
        if (!result.ok || !result.file) {
          if (result.conflict) {
            updateProposalState(root, location.sessionId, location.messageId, proposal.id, (item) => ({
              ...item,
              status: 'conflict',
              error: result.error ?? '目标稿件在写入前发生了变化。'
            }))
            pushToast(`《${basename(proposal.path)}》在写入前发生变化，提案未写入。`, 'error')
          } else {
            pushToast(`写入《${basename(proposal.path)}》失败：${result.error ?? '未知错误'}`, 'error')
          }
          return
        }

        const file = result.file
        updateProposalState(root, location.sessionId, location.messageId, proposal.id, (item) => ({
          ...item,
          status: 'applied',
          error: undefined
        }))
        markOnboarding({ review: true })

        const existingTab = tabsRef.current.find((tab) => tab.path === proposal.path)
        if (existingTab) {
          patchTab(
            proposal.path,
            (tab) => ({
              ...tab,
              ...tabFieldsFromFile(file),
              content: file.content,
              savedContent: file.content,
              mtime: file.mtime,
              dirty: false,
              saving: false,
              conflict: null,
              loading: false
            }),
            root
          )
        } else {
          commitTabs((previous) =>
            previous.some((tab) => tab.path === proposal.path)
              ? previous
              : [
                  ...previous,
                  {
                    path: proposal.path,
                    ...tabFieldsFromFile(file),
                    content: file.content,
                    savedContent: file.content,
                    mtime: file.mtime,
                    dirty: false,
                    saving: false,
                    conflict: null,
                    loading: false
                  }
                ]
          )
        }
        commitActivePath(proposal.path)
        commitRecentFiles((previous) => [proposal.path, ...previous.filter((item) => item !== proposal.path)].slice(0, 24))
        pushToast(`已采纳提案并写入《${basename(proposal.path)}》。`, 'success')
        void refreshWorkspace({ silent: true, root, preserveTabs: true })
      } catch (cause) {
        if (projectRef.current?.root === root) {
          pushToast(`采纳提案失败：${errorMessage(cause, '未知错误。')}`, 'error')
        }
      } finally {
        applyingRef.current = null
        setApplyingProposalId(null)
      }
    },
    [
      commitActivePath,
      commitRecentFiles,
      commitTabs,
      findProposalLocation,
      markOnboarding,
      patchTab,
      pushToast,
      refreshWorkspace,
      updateProposalState
    ]
  )

  const handleDiscardProposal = useCallback(
    (proposal: FileProposal) => {
      const root = projectRef.current?.root
      if (!root || proposal.status === 'applied' || proposal.status === 'discarded') return
      const location = findProposalLocation(proposal.id)
      if (!location) return
      updateProposalState(root, location.sessionId, location.messageId, proposal.id, (item) => ({
        ...item,
        status: 'discarded',
        error: undefined
      }))
      markOnboarding({ review: true })
      pushToast('已放弃这条提案。', 'info')
    },
    [findProposalLocation, markOnboarding, pushToast, updateProposalState]
  )

  const applyProjectResult = useCallback(
    (result: OpenProjectResult) => {
      const epoch = projectEpochRef.current + 1
      projectEpochRef.current = epoch
      const currentStream = streamingRef.current
      if (currentStream) {
        const requestId = currentStream.requestId
        finishStreaming(requestId, { aborted: true })
        void window.worldloom.agent.abort(requestId).catch(() => undefined)
      }
      setPaletteOpen(false)
      setPendingCloseTab(null)
      setCreateRequest(null)
      commitTabs([])
      commitActivePath(null)
      commitRecentFiles([])
      commitSessions([])
      commitActiveSessionId(null)
      commitContextFiles([])
      setEditorContext(EMPTY_EDITOR_CONTEXT)
      commitTree(result.tree)
      commitProject(result.info)
      setRecentProjects(result.recentProjects)
      markOnboarding({ workspace: true })

      const root = result.info.root
      void (async () => {
        try {
          const loaded = await window.worldloom.sessions.list(root)
          if (projectEpochRef.current !== epoch || projectRef.current?.root !== root) return
          const sorted = [...loaded].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          const current = sessionsRef.current
          const merged = [
            ...current,
            ...sorted.filter((session) => !current.some((item) => item.id === session.id))
          ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          commitSessions(merged)
          if (!activeSessionIdRef.current && merged.length > 0) {
            commitActiveSessionId(merged[0].id)
          }
        } catch (cause) {
          if (projectEpochRef.current === epoch && projectRef.current?.root === root) {
            pushToast(errorMessage(cause, '读取对话记录失败。'), 'error')
          }
        }
      })()

      const initial = pickInitialFile(result.tree)
      if (initial) void openFile(initial, root)
    },
    [
      commitActivePath,
      commitActiveSessionId,
      commitContextFiles,
      commitProject,
      commitRecentFiles,
      commitSessions,
      commitTabs,
      commitTree,
      finishStreaming,
      markOnboarding,
      openFile,
      pushToast
    ]
  )

  /* --------------------------------- welcome / open ---------------------------- */
  const performOpen = useCallback(
    async (kind: Exclude<BusyKind, 'refresh' | null>, action: () => Promise<OpenProjectResult | null>) => {
      if (busyRef.current) return
      busyRef.current = kind
      setBusy(kind)
      try {
        const result = await action()
        if (result) applyProjectResult(result)
      } catch (cause) {
        pushToast(errorMessage(cause, '打开创作空间失败。'), 'error')
      } finally {
        busyRef.current = null
        setBusy(null)
      }
    },
    [applyProjectResult, pushToast]
  )

  const runOpen = useCallback(
    (
      kind: Exclude<BusyKind, 'refresh' | null>,
      action: () => Promise<OpenProjectResult | null>
    ) => {
      if (busyRef.current) return
      // Switching workspaces replaces every open tab. If any manuscript has
      // unflushed edits, ask the author to save or explicitly discard them first
      // instead of silently dropping the drafts.
      const pending = tabsRef.current.filter((tab) => tab.dirty && !tab.loading)
      if (pending.length > 0) {
        setOpenPromptError('')
        setOpenPromptBusy(false)
        setOpenPrompt({ kind, action })
        return
      }
      void performOpen(kind, action)
    },
    [performOpen]
  )

  const handleOpenPromptCancel = useCallback(() => {
    if (openPromptBusy) return
    setOpenPrompt(null)
    setOpenPromptError('')
  }, [openPromptBusy])

  const handleOpenPromptDiscard = useCallback(() => {
    if (openPromptBusy || !openPrompt) return
    const next = openPrompt
    setOpenPrompt(null)
    setOpenPromptError('')
    void performOpen(next.kind, next.action)
  }, [openPrompt, openPromptBusy, performOpen])

  const handleOpenPromptSave = useCallback(async () => {
    if (openPromptBusy || !openPrompt) return
    setOpenPromptBusy(true)
    setOpenPromptError('')
    try {
      const pending = tabsRef.current.filter((tab) => tab.dirty && !tab.loading)
      for (const tab of pending) {
        if (tab.conflict) {
          throw new Error(`《${basename(tab.path)}》与磁盘内容冲突，请先取消并处理冲突后再切换。`)
        }
        const ok = await flushTab(tab.path)
        if (!ok) {
          const current = tabsRef.current.find((item) => item.path === tab.path)
          if (current?.conflict) {
            throw new Error(`《${basename(tab.path)}》与磁盘内容冲突，请先取消并处理冲突后再切换。`)
          }
          throw new Error(`《${basename(tab.path)}》保存失败，创作空间保持打开。请稍后重试。`)
        }
      }
      if (tabsRef.current.some((tab) => tab.dirty && !tab.loading)) {
        throw new Error('仍有稿件尚未保存，创作空间保持打开。')
      }
      const next = openPrompt
      setOpenPrompt(null)
      void performOpen(next.kind, next.action)
    } catch (cause) {
      setOpenPromptError(errorMessage(cause, '保存失败，保持当前创作空间。'))
      const unresolved = tabsRef.current.find((tab) => tab.dirty && !tab.loading)
      if (unresolved) handleActivate(unresolved.path)
    } finally {
      setOpenPromptBusy(false)
    }
  }, [flushTab, handleActivate, openPrompt, openPromptBusy, performOpen])

  const handleOpenFolder = useCallback(() => {
    void runOpen('pick', () => window.worldloom.workspace.pickFolder())
  }, [runOpen])

  const handleCreateSample = useCallback(() => {
    void runOpen('sample', () => window.worldloom.workspace.createSample())
  }, [runOpen])

  const handleOpenRecent = useCallback(
    (root: string) => {
      void runOpen('recent', () => window.worldloom.workspace.open(root))
    },
    [runOpen]
  )

  /* --------------------------------- file tree ops ----------------------------- */
  const handleCreate = useCallback(
    async (parentPath: string, type: 'file' | 'folder', name: string) => {
      const root = projectRef.current?.root
      if (!root) throw new Error('尚未打开创作空间。')
      const result = await window.worldloom.files.create({ root, parentPath, name, type })
      if (projectRef.current?.root !== root) return
      commitTree(result.tree)
      if (type === 'file') {
        await openFile(result.path, root)
        pushToast(`已新建并打开《${basename(result.path)}》。`, 'success')
      } else {
        pushToast(`已新建文件夹「${name}」。`, 'success')
      }
      void refreshWorkspace({ silent: true, root, preserveTabs: true })
    },
    [commitTree, openFile, pushToast, refreshWorkspace]
  )

  const handleRename = useCallback(
    async (oldPath: string, newName: string) => {
      const root = projectRef.current?.root
      if (!root) throw new Error('尚未打开创作空间。')
      const result = await window.worldloom.files.rename(root, oldPath, newName)
      if (projectRef.current?.root !== root) return
      const newPath = result.path
      const changed = (path: string): string => {
        if (path === oldPath) return newPath
        if (path.startsWith(`${oldPath}/`)) return `${newPath}${path.slice(oldPath.length)}`
        return path
      }
      const previousTabs = tabsRef.current
      const mappedTabs: EditorTab[] = []
      const reloadPaths: string[] = []
      for (const tab of previousTabs) {
        const mapped = changed(tab.path)
        if (mapped === tab.path) {
          mappedTabs.push(tab)
        } else if (tab.loading) {
          reloadPaths.push(mapped)
        } else {
          mappedTabs.push({ ...tab, path: mapped })
        }
      }
      const activeBefore = activePathRef.current
      const mappedActive = activeBefore ? changed(activeBefore) : null
      commitTabs(mappedTabs)
      commitActivePath(mappedActive)
      commitContextFiles((previous) => Array.from(new Set(previous.map(changed))))
      commitRecentFiles((previous) => {
        const seen = new Set<string>()
        const next: string[] = []
        for (const path of previous) {
          const mapped = changed(path)
          if (!seen.has(mapped)) {
            seen.add(mapped)
            next.push(mapped)
          }
        }
        return next
      })
      commitTree(result.tree)
      for (const path of reloadPaths) void openFile(path, root)
      commitActivePath(mappedActive)
      pushToast(`已重命名为「${basename(newPath)}」。`, 'success')
      void refreshWorkspace({ silent: true, root, preserveTabs: true })
    },
    [commitActivePath, commitContextFiles, commitRecentFiles, commitTabs, commitTree, openFile, pushToast, refreshWorkspace]
  )

  const handleMove = useCallback(
    async (oldPath: string, targetDir: string) => {
      const root = projectRef.current?.root
      if (!root) throw new Error('尚未打开创作空间。')
      const result = await window.worldloom.files.move(root, oldPath, targetDir)
      if (projectRef.current?.root !== root) return
      const newPath = result.path
      if (newPath === oldPath) return
      const changed = (path: string): string => {
        if (path === oldPath) return newPath
        if (path.startsWith(`${oldPath}/`)) return `${newPath}${path.slice(oldPath.length)}`
        return path
      }
      const previousTabs = tabsRef.current
      const mappedTabs: EditorTab[] = []
      const reloadPaths: string[] = []
      for (const tab of previousTabs) {
        const mapped = changed(tab.path)
        if (mapped === tab.path) {
          mappedTabs.push(tab)
        } else if (tab.loading) {
          reloadPaths.push(mapped)
        } else {
          mappedTabs.push({ ...tab, path: mapped })
        }
      }
      const activeBefore = activePathRef.current
      const mappedActive = activeBefore ? changed(activeBefore) : null
      commitTabs(mappedTabs)
      commitActivePath(mappedActive)
      commitContextFiles((previous) => Array.from(new Set(previous.map(changed))))
      commitRecentFiles((previous) => {
        const seen = new Set<string>()
        const next: string[] = []
        for (const path of previous) {
          const mapped = changed(path)
          if (!seen.has(mapped)) {
            seen.add(mapped)
            next.push(mapped)
          }
        }
        return next
      })
      commitTree(result.tree)
      for (const path of reloadPaths) void openFile(path, root)
      commitActivePath(mappedActive)
      pushToast(`已移动到「${targetDir ? basename(targetDir) : '项目根目录'}」。`, 'success')
      void refreshWorkspace({ silent: true, root, preserveTabs: true })
    },
    [commitActivePath, commitContextFiles, commitRecentFiles, commitTabs, commitTree, openFile, pushToast, refreshWorkspace]
  )

  const handleDelete = useCallback(
    async (path: string) => {
      const root = projectRef.current?.root
      if (!root) throw new Error('尚未打开创作空间。')
      const result = await window.worldloom.files.remove(root, path)
      if (projectRef.current?.root !== root) return
      const affects = (item: string): boolean => item === path || item.startsWith(`${path}/`)
      const previousTabs = tabsRef.current
      const keptTabs = previousTabs.filter((tab) => !affects(tab.path))
      const activeBefore = activePathRef.current
      const removedActive = activeBefore ? affects(activeBefore) : false
      commitTabs(keptTabs)
      if (removedActive) {
        const index = previousTabs.findIndex((tab) => tab.path === activeBefore)
        const fallback = keptTabs.length > 0 ? keptTabs[Math.min(index, keptTabs.length - 1)] ?? null : null
        commitActivePath(fallback?.path ?? null)
      }
      commitContextFiles((previous) => previous.filter((item) => !affects(item)))
      commitRecentFiles((previous) => previous.filter((item) => !affects(item)))
      commitTree(result.tree)
      pushToast(`已删除「${basename(path)}」。`, 'info')
      void refreshWorkspace({ silent: true, root, preserveTabs: true })
    },
    [commitActivePath, commitContextFiles, commitRecentFiles, commitTabs, commitTree, pushToast, refreshWorkspace]
  )

  const handleRefresh = useCallback(() => {
    void refreshWorkspace()
  }, [refreshWorkspace])

  /* --------------------------- window close guard --------------------------- */
  const unsavedTabs = useMemo(() => tabs.filter((tab) => tab.dirty && !tab.loading), [tabs])
  const hasUnsavedDrafts = unsavedTabs.length > 0

  // Keep the main process informed so it can pause a native close (OS shortcut,
  // taskbar "Close window", Alt+F4 or our custom close button) before data is lost.
  useEffect(() => {
    window.worldloom.window.setUnsaved(hasUnsavedDrafts)
  }, [hasUnsavedDrafts])

  useEffect(() => {
    const api = window.worldloom?.window
    if (!api || typeof api.onCloseRequested !== 'function') return
    return api.onCloseRequested(() => {
      setClosePromptError('')
      setCloseBusy(false)
      setClosePromptOpen(true)
    })
  }, [])

  const handleClosePromptCancel = useCallback(() => {
    if (closeBusy) return
    setClosePromptOpen(false)
    setClosePromptError('')
  }, [closeBusy])

  const handleDiscardAndClose = useCallback(() => {
    if (closeBusy) return
    setCloseBusy(true)
    window.worldloom.window.forceClose()
  }, [closeBusy])

  const handleSaveAndClose = useCallback(async () => {
    if (closeBusy) return
    setCloseBusy(true)
    setClosePromptError('')
    try {
      const pending = tabsRef.current.filter((tab) => tab.dirty && !tab.loading)
      for (const tab of pending) {
        if (tab.conflict) {
          throw new Error(`《${basename(tab.path)}》与磁盘内容冲突，请先取消并处理冲突后再关闭。`)
        }
        const ok = await flushTab(tab.path)
        if (!ok) {
          const current = tabsRef.current.find((item) => item.path === tab.path)
          if (current?.conflict) {
            throw new Error(`《${basename(tab.path)}》与磁盘内容冲突，请先取消并处理冲突后再关闭。`)
          }
          throw new Error(`《${basename(tab.path)}》保存失败，窗口保持打开。请稍后重试。`)
        }
      }
      if (tabsRef.current.some((tab) => tab.dirty && !tab.loading)) {
        throw new Error('仍有稿件尚未保存，窗口保持打开。')
      }
      window.worldloom.window.forceClose()
    } catch (cause) {
      setClosePromptError(errorMessage(cause, '保存失败，窗口保持打开。'))
      // Bring the first unresolved manuscript forward for after the dialog closes.
      const unresolved = tabsRef.current.find((tab) => tab.dirty && !tab.loading)
      if (unresolved) handleActivate(unresolved.path)
    } finally {
      setCloseBusy(false)
    }
  }, [closeBusy, flushTab, handleActivate])

  /* -------------------------------- settings/theme ----------------------------- */
  useEffect(() => {
    const timer = window.setTimeout(() => setSplashMinElapsed(true), SPLASH_MIN_MS)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (boot !== 'ready' || !settings || !splashMinElapsed) return
    const timer = window.setTimeout(() => setSplashVisible(false), 220)
    return () => window.clearTimeout(timer)
  }, [boot, settings, splashMinElapsed])

  useEffect(() => {
    if (!settings || settings.onboarding?.model) return
    if (!hasUsableKeyFor(settings)) return
    markOnboarding({ model: true })
  }, [markOnboarding, settings])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const payload = await window.worldloom.app.bootstrap()
        if (cancelled) return
        setSettings(payload.settings)
        setRecentProjects(payload.recentProjects)
        setVersion(payload.version)
        setBoot('ready')
      } catch (cause) {
        if (!cancelled) {
          setBootError(errorMessage(cause, '无法读取本地配置与最近项目。'))
          setBoot('error')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!settings) return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      setResolvedTheme(settings.theme === 'system' ? (media.matches ? 'dark' : 'light') : settings.theme)
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [settings])

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
  }, [resolvedTheme])

  useEffect(() => {
    document.title = project ? `${project.name} · 织界` : '织界 · Worldloom'
  }, [project])

  const handleToggleTheme = useCallback(async () => {
    if (!settings) return
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark'
    try {
      const updated = await window.worldloom.app.updateSettings({ theme: nextTheme })
      setSettings(updated)
      pushToast(nextTheme === 'dark' ? '已切换至深色主题。' : '已切换至浅色主题。', 'info')
    } catch (cause) {
      pushToast(errorMessage(cause, '切换主题失败。'), 'error')
    }
  }, [pushToast, settings])

  /* ------------------------------- layout persistence -------------------------- */
  useEffect(() => {
    writeStored(COLLAPSE_SIDEBAR_KEY, sidebarOpen ? '1' : '0')
  }, [sidebarOpen])

  useEffect(() => {
    writeStored(COLLAPSE_AGENT_KEY, agentOpen ? '1' : '0')
  }, [agentOpen])

  useEffect(() => {
    writeStored(SIDEBAR_WIDTH_KEY, String(Math.round(sidebarWidth)))
  }, [sidebarWidth])

  useEffect(() => {
    writeStored(AGENT_WIDTH_KEY, String(Math.round(agentWidth)))
  }, [agentWidth])

  useEffect(() => {
    writeStored(GUIDE_OPEN_KEY, guideOpen ? '1' : '0')
  }, [guideOpen])

  const startResize = useCallback((kind: DragKind, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = kind === 'sidebar' ? sidebarWidthRef.current : agentWidthRef.current
    document.body.classList.add('is-resizing')
    setDragging(kind)
    const onMove = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientX - startX
      if (kind === 'sidebar') {
        const next = clamp(startWidth + delta, SIDEBAR_MIN, SIDEBAR_MAX)
        sidebarWidthRef.current = next
        setSidebarWidth(next)
      } else {
        const next = clamp(startWidth - delta, AGENT_MIN, AGENT_MAX)
        agentWidthRef.current = next
        setAgentWidth(next)
      }
    }
    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.classList.remove('is-resizing')
      setDragging(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }, [])

  const handleResizerKey = useCallback((kind: DragKind, event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const direction = event.key === 'ArrowRight' ? 1 : -1
    if (kind === 'sidebar') {
      setSidebarWidth((value) => clamp(value + direction * 12, SIDEBAR_MIN, SIDEBAR_MAX))
    } else {
      setAgentWidth((value) => clamp(value - direction * 12, AGENT_MIN, AGENT_MAX))
    }
  }, [])

  useEffect(() => {
    const onPointerUp = () => {
      document.body.classList.remove('is-resizing')
      setDragging(null)
    }
    window.addEventListener('blur', onPointerUp)
    return () => window.removeEventListener('blur', onPointerUp)
  }, [])

  /* ---------------------------------- shortcuts -------------------------------- */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Modal overlays own keyboard input. In particular the brand ident may
      // still be moving focus to its skip button when the first key arrives,
      // so guard by state/DOM rather than relying on keydown bubbling alone.
      if (identOpen || closePromptOpen || openPrompt !== null) return
      if (document.querySelector('.modal-scrim')) return
      const mod = event.metaKey || event.ctrlKey
      if (!mod || event.altKey) return
      const key = event.key.toLowerCase()
      if (!event.shiftKey && (key === 'k' || key === 'p')) {
        event.preventDefault()
        if (projectRef.current) setPaletteOpen((open) => !open)
        return
      }
      if (event.shiftKey && key === 'b') {
        event.preventDefault()
        setSidebarOpen((open) => !open)
        return
      }
      if (event.shiftKey && key === 'a') {
        event.preventDefault()
        setAgentOpen((open) => !open)
        return
      }
      if (!event.shiftKey && (event.key === ',' || event.code === 'Comma')) {
        event.preventDefault()
        setSettingsOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [identOpen, closePromptOpen, openPrompt])

  /* ------------------------------ autosave + refresh ---------------------------- */
  useEffect(() => {
    // Pause background writes while a save/discard prompt or a workspace switch
    // is in flight, so the manuscripts listed in the prompt stay accurate until
    // the author makes an explicit choice.
    if (!projectRoot || busy !== null || openPrompt !== null || closePromptOpen) return
    const now = Date.now()
    const pending = tabs.filter(
      (tab) =>
        tab.dirty &&
        !tab.saving &&
        !tab.conflict &&
        !tab.loading &&
        !tab.readOnly &&
        (!tab.saveError || now >= (tab.nextRetryAt ?? 0))
    )
    if (pending.length === 0) return
    const timers = pending.map((tab) =>
      window.setTimeout(() => {
        void saveTab(tab.path)
      }, tab.saveError ? Math.max(0, (tab.nextRetryAt ?? now) - now) : 1100)
    )
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [busy, closePromptOpen, openPrompt, projectRoot, saveTab, tabs])

  useEffect(() => {
    if (!savedPulse || !projectRoot) return
    const timer = window.setTimeout(() => {
      void refreshWorkspace({ silent: true, root: projectRoot, preserveTabs: true })
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [projectRoot, refreshWorkspace, savedPulse])

  useEffect(() => {
    if (busy !== null || openPrompt !== null || closePromptOpen) return
    const flushVisible = () => {
      if (busyRef.current) return
      for (const tab of tabsRef.current) {
        if (
          tab.dirty &&
          !tab.saving &&
          !tab.conflict &&
          !tab.loading &&
          !tab.readOnly &&
          (!tab.saveError || Date.now() >= (tab.nextRetryAt ?? 0))
        ) {
          void saveTab(tab.path)
        }
      }
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushVisible()
    }
    window.addEventListener('blur', flushVisible)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('blur', flushVisible)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [busy, closePromptOpen, openPrompt, saveTab])

  /* ---------------------------------- derived ---------------------------------- */
  const activeTab = useMemo(
    () => tabs.find((tab) => tab.path === activePath) ?? null,
    [activePath, tabs]
  )
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionId) ?? null,
    [activeSessionId, sessions]
  )
  const projectFiles = useMemo(() => collectFiles(tree), [tree])
  const dirtyPaths = useMemo(
    () => new Set(tabs.filter((tab) => tab.dirty).map((tab) => tab.path)),
    [tabs]
  )
  const wordCount = useMemo(() => (activeTab ? countWords(activeTab.content) : 0), [activeTab])
  const characterCount = useMemo(() => (activeTab ? countCharacters(activeTab.content) : 0), [activeTab])

  const modelLabel = settings?.agent.model || '未配置模型'
  const hasUsableKey = settings ? hasUsableKeyFor(settings) : false
  const onboarding = settings ? { ...ONBOARDING_DEFAULTS, ...(settings.onboarding ?? {}) } : ONBOARDING_DEFAULTS

  const saveState = activeTab
    ? activeTab.loading
      ? { tone: 'busy', label: '正在载入稿件…' }
      : activeTab.conflict
        ? { tone: 'danger', label: '保存冲突 · 待处理' }
        : activeTab.saving
          ? { tone: 'busy', label: '正在保存…' }
          : activeTab.saveError && activeTab.dirty
            ? { tone: 'danger', label: '保存失败 · 内容尚未写入磁盘' }
          : activeTab.dirty
            ? { tone: 'busy', label: '未保存 · 即将自动保存' }
            : { tone: 'ok', label: '已保存' }
    : { tone: 'idle', label: '就绪' }

  const requestCreateEntry = useCallback((type: 'file' | 'folder') => {
    const request: CreateRequest = { type, parentPath: '', nonce: Date.now() }
    setSidebarOpen(true)
    setCreateRequest(request)
    window.setTimeout(() => {
      setCreateRequest((current) => (current?.nonce === request.nonce ? null : current))
    }, 700)
  }, [])

  const handleEditorContext = useCallback((snapshot: EditorContextSnapshot) => {
    setEditorContext(snapshot)
  }, [])

  const handleSettingsSaved = useCallback(
    (updated: AppSettings) => {
      settingsRef.current = updated
      setSettings(updated)
      if (hasUsableKeyFor(updated)) markOnboarding({ model: true })
    },
    [markOnboarding]
  )

  const focusComposer = useCallback(() => {
    window.setTimeout(() => {
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="给协作者的消息"]')?.focus()
    }, 160)
  }, [])

  const handleOpenGuide = useCallback(() => {
    setGuideOpen(true)
    const current = settingsRef.current
    if (current?.onboarding?.dismissed) markOnboarding({ dismissed: false })
    if (!projectRef.current) {
      pushToast('打开创作空间后，工作区会显示五步起步引导。', 'info')
    }
  }, [markOnboarding, pushToast])

  const handleDismissGuide = useCallback(() => {
    setGuideOpen(false)
    markOnboarding({ dismissed: true })
    pushToast('已收起起步引导，可在命令面板中重新打开。', 'info')
  }, [markOnboarding, pushToast])

  const handleGoStep = useCallback(
    (step: 'workspace' | 'write' | 'model' | 'chat' | 'review') => {
      if (step === 'workspace') {
        if (!projectRef.current) handleOpenFolder()
        return
      }
      if (step === 'write') {
        if (!activePathRef.current) {
          requestCreateEntry('file')
          return
        }
        setSidebarOpen(true)
        window.setTimeout(() => {
          document.querySelector<HTMLElement>('.wl-stage .cm-content')?.focus()
        }, 120)
        return
      }
      if (step === 'model') {
        setSettingsOpen(true)
        return
      }
      if (step === 'chat') {
        setAgentOpen(true)
        focusComposer()
        return
      }
      let pendingProposal: { sessionId: string } | null = null
      for (const session of sessionsRef.current) {
        for (const message of session.messages) {
          if (message.proposals?.some((item) => item.status === 'pending' || item.status === 'conflict')) {
            pendingProposal = { sessionId: session.id }
            break
          }
        }
        if (pendingProposal) break
      }
      if (pendingProposal) {
        if (streamingRef.current) {
          pushToast('协作者正在生成回复，提案出现后即可审阅。', 'info')
          return
        }
        handleSelectSession(pendingProposal.sessionId)
        setAgentOpen(true)
        window.setTimeout(() => {
          document.querySelector<HTMLElement>('.msg-proposals')?.scrollIntoView({
            block: 'center',
            behavior: 'smooth'
          })
        }, 180)
        pushToast('已定位到待确认的提案，请比较差异后选择采纳或放弃。', 'info')
        return
      }
      const current = settingsRef.current
      if (!current || !hasUsableKeyFor(current)) {
        setSettingsOpen(true)
        pushToast('先连接模型，协作者才能生成提案。', 'info')
        return
      }
      if (streamingRef.current) {
        pushToast('协作者正在生成回复，请稍候。', 'info')
        return
      }
      setAgentOpen(true)
      void handleSend('请先阅读项目总览，然后提出一条具体、可审阅的修改提案，等我确认后再写入。')
    },
    [focusComposer, handleOpenFolder, handleSelectSession, handleSend, pushToast, requestCreateEntry]
  )

  const commands = useMemo<PaletteCommand[]>(() => {
    if (!project) return []
    return [
      {
        id: 'new-file',
        label: '新建稿件',
        hint: '在项目根目录创建 Markdown 稿件',
        icon: <FilePlus2 size={14} />,
        run: () => requestCreateEntry('file')
      },
      {
        id: 'new-folder',
        label: '新建文件夹',
        hint: '在项目根目录创建文件夹',
        icon: <FolderPlus size={14} />,
        run: () => requestCreateEntry('folder')
      },
      {
        id: 'save-file',
        label: '保存当前稿件',
        hint: '立即写入磁盘',
        icon: <Save size={14} />,
        run: () => {
          if (activePathRef.current) void saveTab(activePathRef.current)
        }
      },
      {
        id: 'open-project',
        label: '打开创作空间…',
        hint: '选择本地文件夹作为项目',
        icon: <FolderOpen size={14} />,
        run: handleOpenFolder
      },
      {
        id: 'create-sample',
        label: '新建示例世界',
        hint: '生成《雾海纪年》示例项目',
        icon: <Sparkles size={14} />,
        run: handleCreateSample
      },
      {
        id: 'refresh',
        label: '刷新文件树',
        hint: '重新扫描磁盘并更新统计',
        icon: <RefreshCw size={14} />,
        run: handleRefresh
      },
      {
        id: 'focus-search',
        label: '聚焦全文搜索',
        hint: '在稿件栏搜索标题与正文',
        icon: <Search size={14} />,
        run: () => {
          setSidebarOpen(true)
          window.setTimeout(() => searchInputRef.current?.focus(), 90)
        }
      },
      {
        id: 'toggle-sidebar',
        label: sidebarOpen ? '收起稿件栏' : '展开稿件栏',
        hint: 'Ctrl+Shift+B',
        icon: <PanelLeft size={14} />,
        run: () => setSidebarOpen((open) => !open)
      },
      {
        id: 'toggle-agent',
        label: agentOpen ? '收起叙事协作者' : '展开叙事协作者',
        hint: 'Ctrl+Shift+A',
        icon: <Bot size={14} />,
        run: () => setAgentOpen((open) => !open)
      },
      {
        id: 'toggle-theme',
        label: resolvedTheme === 'dark' ? '切换至浅色主题' : '切换至深色主题',
        hint: '界面配色',
        icon: <SunMoon size={14} />,
        run: () => {
          void handleToggleTheme()
        }
      },
      {
        id: 'settings',
        label: '打开设置',
        hint: '模型、API 与界面偏好',
        icon: <Settings size={14} />,
        run: () => setSettingsOpen(true)
      },
      {
        id: 'open-guide',
        label: '打开新手引导',
        hint: '五步完成第一次创作流程',
        icon: <Compass size={14} />,
        run: handleOpenGuide
      },
      {
        id: 'play-ident',
        label: '播放品牌片头',
        hint: 'MotionHarness 动效 · 00:05',
        icon: <Clapperboard size={14} />,
        run: () => setIdentOpen(true)
      }
    ]
  }, [
    agentOpen,
    handleCreateSample,
    handleOpenGuide,
    handleOpenFolder,
    handleRefresh,
    handleToggleTheme,
    project,
    requestCreateEntry,
    resolvedTheme,
    saveTab,
    sidebarOpen
  ])

  /* ---------------------------------- render ---------------------------------- */
  if (boot === 'loading') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="wl-boot-stage" aria-hidden="true" />
        <WindowControls tone="command" />
        <BootSplash visible={splashVisible} ready={false} />
      </MotionConfig>
    )
  }

  if (boot === 'error' || !settings) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="wl-boot-error" role="alert">
          <span className="ef-eyebrow">BOOT INTERRUPTED</span>
          <h1>工作台未能启动</h1>
          <p>{bootError || '本地配置不可用，请重试。'}</p>
          <button type="button" className="wl-boot-retry" onClick={() => window.location.reload()}>
            <RefreshCw size={14} />
            重新启动
          </button>
        </div>
        <WindowControls tone="paper" />
      </MotionConfig>
    )
  }

  const toastsLayer = <ToastStack toasts={toasts} onDismiss={dismissToast} />
  const settingsDialog = (
    <SettingsDialog
      open={settingsOpen}
      settings={settings}
      onClose={() => setSettingsOpen(false)}
      onSaved={handleSettingsSaved}
    />
  )
  const brandIdent = <BrandIdent open={identOpen} onClose={() => setIdentOpen(false)} />

  if (!project) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="wl-app is-welcome">
          <WelcomeScreen
            key={splashVisible ? 'welcome-booting' : 'welcome-ready'}
            recentProjects={recentProjects}
            version={version}
            busy={busy !== null}
            onOpenFolder={handleOpenFolder}
            onCreateSample={handleCreateSample}
            onOpenRecent={handleOpenRecent}
            onOpenSettings={() => setSettingsOpen(true)}
            onPlayIdent={() => setIdentOpen(true)}
            onOpenGuide={handleOpenGuide}
          />
          {settingsDialog}
          {brandIdent}
          {toastsLayer}
        </div>
        <WindowControls tone={splashVisible ? 'command' : 'paper'} />
        <BootSplash visible={splashVisible} ready />
      </MotionConfig>
    )
  }

  const activeFile = activeTab && !activeTab.loading ? activePath : null
  const shellStyle = { '--wl-accent': '#ecff3a' } as CSSProperties

  return (
    <MotionConfig reducedMotion="user">
      <div className="wl-app" style={shellStyle}>
        <header className="wl-appbar" role="banner">
          <div className="wl-appbar-left">
            <button
              type="button"
              className="wl-appbar-icon"
              aria-label={sidebarOpen ? '收起稿件栏' : '展开稿件栏'}
              aria-pressed={sidebarOpen}
              title="稿件栏 (Ctrl+Shift+B)"
              onClick={() => setSidebarOpen((open) => !open)}
            >
              <PanelLeft size={16} />
            </button>
            <div className="wl-appbar-brand" aria-label="Worldloom 织界">
              <img
                className="wl-appbar-mark"
                src="./brand/worldloom-mark.svg"
                alt=""
                draggable={false}
                onError={(event) => {
                  event.currentTarget.style.display = 'none'
                }}
              />
              <span className="wl-appbar-word">WORLDLOOM</span>
              <span className="wl-appbar-cn">织界</span>
            </div>
            <span className="wl-appbar-divider" aria-hidden="true" />
            <button
              type="button"
              className="wl-appbar-project"
              onClick={handleOpenFolder}
              title="切换创作空间"
              disabled={busy !== null}
            >
              <FolderOpen size={13} />
              <span className="wl-appbar-project-name">{project.name}</span>
              <ChevronDown size={12} />
            </button>
          </div>

          <div className="wl-appbar-center" aria-hidden="true">
            {activeTab ? (
              <>
                <FileText size={12} />
                <span className="wl-crumb">{activeTab.path}</span>
              </>
            ) : (
              <span className="wl-crumb is-idle">尚未打开稿件</span>
            )}
          </div>

          <div className="wl-appbar-right">
            <button
              type="button"
              className="wl-command-trigger"
              onClick={() => setPaletteOpen(true)}
              title={`快速跳转与命令 (${modKeyLabel()}K)`}
            >
              <Search size={13} />
              <span className="wl-command-label">跳转 / 命令</span>
              <kbd>{modKeyLabel()}K</kbd>
            </button>
            <button
              type="button"
              className={`wl-appbar-text-btn${agentOpen ? ' is-on' : ''}`}
              aria-pressed={agentOpen}
              title="叙事协作者 (Ctrl+Shift+A)"
              onClick={() => setAgentOpen((open) => !open)}
            >
              <Bot size={15} />
              <span>协作者</span>
            </button>
            <button
              type="button"
              className="wl-appbar-icon"
              onClick={() => setSettingsOpen(true)}
              aria-label="打开设置"
              title="设置 (Ctrl+,)"
            >
              <Settings size={16} />
            </button>
          </div>
        </header>
        <div className="wl-body">
          {sidebarOpen && (
            <>
              <aside className="wl-side-pane wl-sidebar-pane" style={{ width: sidebarWidth }} aria-label="稿件栏">
                <Sidebar
                  info={project}
                  tree={tree}
                  activePath={activePath}
                  dirtyPaths={dirtyPaths}
                  searchInputRef={searchInputRef}
                  createRequest={createRequest}
                  onOpenFile={(path) => void openFile(path)}
                  onOpenFolder={handleOpenFolder}
                  onRefresh={handleRefresh}
                  onCreate={handleCreate}
                  onRename={handleRename}
                  onMove={handleMove}
                  onDelete={handleDelete}
                />
              </aside>
              <div
                className={`wl-resizer${dragging === 'sidebar' ? ' is-dragging' : ''}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="调整稿件栏宽度"
                aria-valuemin={SIDEBAR_MIN}
                aria-valuemax={SIDEBAR_MAX}
                aria-valuenow={Math.round(sidebarWidth)}
                tabIndex={0}
                title="拖动调整宽度，双击复位"
                onPointerDown={(event) => startResize('sidebar', event)}
                onKeyDown={(event) => handleResizerKey('sidebar', event)}
                onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT)}
              />
            </>
          )}

          <main className="wl-stage" aria-label="稿件编辑器">
            <EditorPane
              tabs={tabs}
              activePath={activePath}
              theme={resolvedTheme}
              onChange={handleChange}
              onSave={handleSave}
              onClose={handleCloseTab}
              onActivate={handleActivate}
              onResolveConflict={handleResolveConflict}
              onRetrySave={handleSave}
              onContextChange={handleEditorContext}
            />
          </main>

          {agentOpen && (
            <>
              <div
                className={`wl-resizer${dragging === 'agent' ? ' is-dragging' : ''}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="调整叙事协作者宽度"
                aria-valuemin={AGENT_MIN}
                aria-valuemax={AGENT_MAX}
                aria-valuenow={Math.round(agentWidth)}
                tabIndex={0}
                title="拖动调整宽度，双击复位"
                onPointerDown={(event) => startResize('agent', event)}
                onKeyDown={(event) => handleResizerKey('agent', event)}
                onDoubleClick={() => setAgentWidth(AGENT_DEFAULT)}
              />
              <aside className="wl-side-pane wl-agent-pane" style={{ width: agentWidth }} aria-label="叙事协作者">
                <AgentPanel
                  root={project.root}
                  modelLabel={modelLabel}
                  hasApiKey={hasUsableKey}
                  activeFile={activeFile}
                  editorContext={editorContext}
                  contextFiles={contextFiles}
                  projectFiles={projectFiles}
                  sessions={sessions}
                  activeSession={activeSession}
                  contextWindow={settings?.agent.contextWindow ?? 65536}
                  activeFileEditable={activeTab?.readOnly !== true}
                  streaming={streaming}
                  applyingProposalId={applyingProposalId}
                  onClose={() => setAgentOpen(false)}
                  onSelectSession={handleSelectSession}
                  onNewSession={handleNewSession}
                  onDeleteSession={(id) => {
                    void handleDeleteSession(id)
                  }}
                  onTogglePinSession={handleTogglePinSession}
                  onRenameSession={handleRenameSession}
                  onAttachActive={() => {
                    if (activePath && !contextFilesRef.current.includes(activePath)) {
                      commitContextFiles([...contextFilesRef.current, activePath])
                    }
                  }}
                  onSend={(prompt, attachments) => {
                    void handleSend(prompt, attachments)
                  }}
                  onAbort={handleAbort}
                  onSetContext={(files) => commitContextFiles(files)}
                  onOpenFile={(path) => void openFile(path)}
                  onApplyProposal={(proposal) => {
                    void handleApplyProposal(proposal)
                  }}
                  onDiscardProposal={handleDiscardProposal}
                  onOpenSettings={() => setSettingsOpen(true)}
                />
              </aside>
            </>
          )}
        </div>

        <footer className="wl-statusbar" aria-label="状态栏">
          <div className="wl-status-left">
            <span className={`wl-status-dot is-${saveState.tone}`} aria-hidden="true" />
            <span className="wl-status-state">{saveState.label}</span>
            {activeTab && (
              <>
                <span className="wl-status-sep" aria-hidden="true" />
                <span className="wl-status-path mono" title={activeTab.path}>
                  {activeTab.path}
                </span>
              </>
            )}
          </div>
          <div className="wl-status-right">
            {activeTab && (
              <>
                <span className="wl-status-metric">
                  字数 <b className="wl-num">{formatCount(wordCount)}</b>
                </span>
                <span className="wl-status-sep" aria-hidden="true" />
                <span className="wl-status-metric">
                  字符 <b className="wl-num">{formatCount(characterCount)}</b>
                </span>
                <span className="wl-status-sep" aria-hidden="true" />
              </>
            )}
            <span className="wl-status-agent" title={`模型：${modelLabel}`}>
              <span className="wl-status-tag">AGENT</span>
              <span className="wl-status-model">{modelLabel}</span>
            </span>
            <span className="wl-status-sep" aria-hidden="true" />
            <span className="mono wl-status-ver">v{version || '0.4.0'}</span>
          </div>
        </footer>

        <CommandPalette
          open={paletteOpen}
          files={projectFiles}
          recentFiles={recentFiles}
          activePath={activePath}
          commands={commands}
          onOpenFile={(path) => {
            setPaletteOpen(false)
            void openFile(path)
          }}
          onClose={() => setPaletteOpen(false)}
        />

        <ConfirmDialog
          open={pendingCloseTab !== null}
          eyebrow="UNSAVED MANUSCRIPT"
          title="放弃未保存的修改？"
          description={
            <span>
              《{pendingCloseTab ? basename(pendingCloseTab) : ''}》还有未保存的修改，并存在保存冲突。关闭后将丢失这些修改。
            </span>
          }
          confirmLabel="放弃并关闭"
          danger
          onClose={() => setPendingCloseTab(null)}
          onConfirm={() => {
            if (pendingCloseTab) removeTab(pendingCloseTab)
            setPendingCloseTab(null)
          }}
        />

        <Modal
          open={openPrompt !== null}
          eyebrow="UNSAVED MANUSCRIPTS"
          title="切换前还有未保存的稿件"
          description={
            <span>
              切换到其他创作空间会关闭当前所有标签页。请先保存，或明确放弃以下稿件中尚未写入磁盘的修改。
            </span>
          }
          onClose={handleOpenPromptCancel}
          busy={openPromptBusy}
          width={480}
          className="wl-close-dialog"
          footer={
            <>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleOpenPromptCancel}
                disabled={openPromptBusy}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleOpenPromptDiscard}
                disabled={openPromptBusy}
              >
                放弃并继续
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleOpenPromptSave()}
                disabled={openPromptBusy}
                data-autofocus
              >
                {openPromptBusy ? '正在保存…' : '保存并继续'}
              </button>
            </>
          }
        >
          <ul className="wl-close-list" aria-label="未保存的稿件">
            {unsavedTabs.map((tab) => (
              <li key={tab.path}>
                <FileText size={13} aria-hidden="true" />
                <span className="wl-close-list-name">{basename(tab.path)}</span>
                {tab.conflict && <span className="wl-close-list-tag">保存冲突</span>}
              </li>
            ))}
          </ul>
          <p className="modal-hint">
            「保存并继续」会先逐篇写入磁盘；若某篇稿件与磁盘内容冲突，切换会中止并停留在当前创作空间，不会自动覆盖磁盘。
          </p>
          {openPromptError && (
            <div className="notice is-error modal-error" role="alert">
              {openPromptError}
            </div>
          )}
        </Modal>

        <Modal
          open={closePromptOpen}
          eyebrow="UNSAVED MANUSCRIPTS"
          title="还有未保存的稿件"
          description={<span>以下稿件还有未保存的修改。请先保存，或明确放弃这些修改后再离开。</span>}
          onClose={handleClosePromptCancel}
          busy={closeBusy}
          width={480}
          className="wl-close-dialog"
          footer={
            <>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleClosePromptCancel}
                disabled={closeBusy}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleDiscardAndClose}
                disabled={closeBusy}
              >
                放弃并关闭
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleSaveAndClose()}
                disabled={closeBusy}
                data-autofocus
              >
                {closeBusy ? '正在保存…' : '保存并关闭'}
              </button>
            </>
          }
        >
          <ul className="wl-close-list" aria-label="未保存的稿件">
            {unsavedTabs.map((tab) => (
              <li key={tab.path}>
                <FileText size={13} aria-hidden="true" />
                <span className="wl-close-list-name">{basename(tab.path)}</span>
                {tab.conflict && <span className="wl-close-list-tag">保存冲突</span>}
              </li>
            ))}
          </ul>
          <p className="modal-hint">
            「保存并关闭」会先逐篇写入磁盘；若某篇稿件与磁盘内容冲突，保存会中止并保留窗口，不会自动覆盖磁盘。
          </p>
          {closePromptError && (
            <div className="notice is-error modal-error" role="alert">
              {closePromptError}
            </div>
          )}
        </Modal>

        {!onboarding.dismissed && (
          <GuidedChecklist
            progress={onboarding}
            open={guideOpen}
            onOpenChange={setGuideOpen}
            onDismiss={handleDismissGuide}
            onGoStep={handleGoStep}
          />
        )}

        {settingsDialog}
        {brandIdent}
        {toastsLayer}
      </div>
      <WindowControls tone="command" />
      <BootSplash visible={splashVisible} ready />
    </MotionConfig>
  )
}
