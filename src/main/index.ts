import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '@shared/types'
import type {
  AgentChatInput,
  AgentChatResult,
  AgentEvent,
  AppSettings,
  BootstrapPayload,
  ChatSession,
  CreateEntryInput,
  DroppedFilesResult,
  EditorContextSnapshot,
  ExternalGrant,
  FileContent,
  ModelListResult,
  OpenProjectResult,
  SearchHit,
  SettingsPatch,
  TestConnectionResult,
  ThemePreference,
  TreeNode,
  WindowState,
  WriteResult
} from '@shared/types'
import { AgentService, type AgentModelsPatch, type AgentTestPatch } from './agent'
import { ExternalGrantStore } from './grants'
import { ensureSampleWorkspace } from './sample'
import { RecentStore, SecretCipher, SessionStore, SettingsStore } from './storage'
import { WorkspaceService } from './workspace'
import { READABLE_EXTENSIONS } from '@shared/paths'

/* -------------------------------------------------------------------------- */
/*  Constants                                                                 */
/* -------------------------------------------------------------------------- */

const WINDOW_BACKGROUND = '#111110'
const WINDOW_TITLE = 'Worldloom 织界'
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'"
].join('; ')

/* -------------------------------------------------------------------------- */
/*  Paths & environment (must run before app is ready)                        */
/* -------------------------------------------------------------------------- */

const customUserData = process.env.WORLDLOOM_USER_DATA?.trim()
if (customUserData) {
  try {
    app.setPath('userData', path.resolve(customUserData))
  } catch (err) {
    console.error('[worldloom] 无法设置自定义数据目录：', err instanceof Error ? err.message : String(err))
  }
}

const devServerUrl = process.env.ELECTRON_RENDERER_URL?.trim() || ''
const isDev = Boolean(devServerUrl)

/* -------------------------------------------------------------------------- */
/*  Service singletons                                                        */
/* -------------------------------------------------------------------------- */

let settingsStore: SettingsStore | null = null
let recentStore: RecentStore | null = null
let sessionStore: SessionStore | null = null
let workspaceService: WorkspaceService | null = null
let agentService: AgentService | null = null
let mainWindow: BrowserWindow | null = null

/**
 * Unsaved-changes state for each window. The renderer reports whether any
 * manuscript is dirty; a close attempt is then paused and handed back to the
 * renderer, which offers "save and close / discard / cancel".
 */
interface WindowCloseState {
  hasUnsaved: boolean
  allowClose: boolean
}
const windowCloseStates = new WeakMap<BrowserWindow, WindowCloseState>()

function requireServices(): {
  store: SettingsStore
  recent: RecentStore
  sessions: SessionStore
  workspace: WorkspaceService
  agent: AgentService
} {
  if (!settingsStore || !recentStore || !sessionStore || !workspaceService || !agentService) {
    throw new Error('应用尚未完成初始化，请稍后重试。')
  }
  return {
    store: settingsStore,
    recent: recentStore,
    sessions: sessionStore,
    workspace: workspaceService,
    agent: agentService
  }
}

/** safeStorage-backed cipher: the API key is only ever persisted encrypted (Base64 of OS ciphertext). */
const safeStorageCipher: SecretCipher = {
  isAvailable: () => {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  },
  encrypt: (plainText: string) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统不支持安全存储，无法加密保存 API 密钥。')
    return safeStorage.encryptString(plainText).toString('base64')
  },
  decrypt: (cipherText: string) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统不支持安全存储，无法解密 API 密钥。')
    return safeStorage.decryptString(Buffer.from(cipherText, 'base64'))
  }
}

function initServices(): void {
  const dataDir = app.getPath('userData')
  fs.mkdirSync(dataDir, { recursive: true })
  settingsStore = new SettingsStore({ dataDir, cipher: safeStorageCipher })
  recentStore = new RecentStore({ dataDir, limit: 8 })
  sessionStore = new SessionStore({ dataDir })
  workspaceService = new WorkspaceService({
    recent: recentStore,
    grants: new ExternalGrantStore(path.join(dataDir, 'external-grants.json')),
    trashItem: async (absolutePath: string) => {
      await shell.trashItem(absolutePath)
    }
  })
  agentService = new AgentService({ store: settingsStore, workspace: workspaceService })
  nativeTheme.themeSource = settingsStore.getSettings().theme
}

/* -------------------------------------------------------------------------- */
/*  Window                                                                    */
/* -------------------------------------------------------------------------- */

function resolvePreloadPath(): string {
  // electron-vite emits preload as ESM (`index.mjs`) because package.json has "type": "module";
  // fall back to `.js` for CJS builds.
  const candidates = [path.join(__dirname, '../preload/index.mjs'), path.join(__dirname, '../preload/index.js')]
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* ignore */
    }
  }
  return candidates[0]
}

function resolveIconPath(): string | null {
  const candidates = [
    path.join(app.getAppPath(), 'resources', 'icon.png'),
    path.join(__dirname, '../../resources/icon.png'),
    path.join(process.resourcesPath ?? '', 'icon.png')
  ]
  for (const candidate of candidates) {
    if (!candidate.startsWith(path.sep) && !/^[A-Za-z]:[\\/]/.test(candidate)) continue
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* ignore */
    }
  }
  return null
}

function rendererIndexPath(): string {
  return path.join(__dirname, '../renderer/index.html')
}

function isAllowedInternalUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  if (isDev) {
    try {
      const dev = new URL(devServerUrl)
      return url.protocol === dev.protocol && url.origin === dev.origin
    } catch {
      return false
    }
  }
  if (url.protocol !== 'file:') return false
  try {
    return url.href === pathToFileURL(rendererIndexPath()).href
  } catch {
    return false
  }
}

function isExternalHttpUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

function installSecurityHandlers(): void {
  // Permissions (camera, mic, notifications, …) are never needed by the renderer.
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)

  // Production: lock the renderer down with a strict CSP.
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const responseHeaders: Record<string, string[]> = { ...details.responseHeaders }
      for (const key of Object.keys(responseHeaders)) {
        if (key.toLowerCase() === 'content-security-policy') delete responseHeaders[key]
      }
      responseHeaders['Content-Security-Policy'] = [CSP]
      callback({ responseHeaders })
    })
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (isAllowedInternalUrl(url)) return
      event.preventDefault()
      if (isExternalHttpUrl(url)) void shell.openExternal(url)
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
    })
  })
}

function createWindow(): BrowserWindow {
  const icon = resolveIconPath()
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    title: WINDOW_TITLE,
    backgroundColor: WINDOW_BACKGROUND,
    // Fully self-drawn title bar: the renderer owns the 44px drag region and
    // window buttons via `window.worldloom.window.*`.
    frame: false,
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  })

  const closeState: WindowCloseState = { hasUnsaved: false, allowClose: false }
  windowCloseStates.set(win, closeState)
  win.on('close', (event) => {
    if (closeState.allowClose || !closeState.hasUnsaved) return
    // A dead renderer cannot show the guard; never trap the window.
    if (win.webContents.isDestroyed()) {
      closeState.allowClose = true
      return
    }
    event.preventDefault()
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    win.webContents.send(IPC.windowCloseRequested)
  })

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show()
  })
  const notifyWindowState = (): void => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send(IPC.windowMaximizeChanged, win.isMaximized())
  }
  win.on('maximize', notifyWindowState)
  win.on('unmaximize', notifyWindowState)
  win.on('enter-full-screen', notifyWindowState)
  win.on('leave-full-screen', notifyWindowState)
  win.on('closed', () => {
    agentService?.abortAll()
    if (mainWindow === win) mainWindow = null
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[worldloom] 渲染进程退出：', details.reason)
    closeState.allowClose = true
  })

  if (isDev) {
    void win.loadURL(devServerUrl)
  } else {
    void win.loadFile(rendererIndexPath())
  }
  return win
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/* -------------------------------------------------------------------------- */
/*  IPC argument validation                                                   */
/* -------------------------------------------------------------------------- */

function assertString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  return value
}

function assertNonEmptyString(value: unknown, label: string): string {
  const text = assertString(value, label)
  if (!text.trim()) throw new Error(`${label}不能为空。`)
  return text
}

function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label}格式无效。`)
  return value as Record<string, unknown>
}

function assertFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}必须是数字。`)
  return value
}

/** Validate the editor snapshot sent from the renderer before it reaches the model context. */
function parseEditorContext(value: unknown): EditorContextSnapshot {
  const record = assertRecord(value, '编辑器状态')
  const activePath = record.activePath === null ? null : assertString(record.activePath, '编辑器状态中的文件路径')
  if (typeof record.dirty !== 'boolean') throw new Error('编辑器状态中的 dirty 必须是布尔值。')
  const selectionText = assertString(record.selectionText, '编辑器状态中的选中文本')
  const cursorLine = Math.max(1, Math.floor(assertFiniteNumber(record.cursorLine, '编辑器状态中的光标行号')))
  const cursorColumn = Math.max(1, Math.floor(assertFiniteNumber(record.cursorColumn, '编辑器状态中的光标列号')))
  if (!Array.isArray(record.openPaths)) throw new Error('编辑器状态中的 openPaths 必须是数组。')
  const openPaths: string[] = []
  for (const item of record.openPaths) {
    if (typeof item !== 'string') throw new Error('编辑器状态中的 openPaths 只能包含文本路径。')
    openPaths.push(item)
  }
  return { activePath, dirty: record.dirty, selectionText, cursorLine, cursorColumn, openPaths }
}

/* -------------------------------------------------------------------------- */
/*  IPC handlers                                                              */
/* -------------------------------------------------------------------------- */

function requireSenderWindow(sender: WebContents): BrowserWindow {
  const win = BrowserWindow.fromWebContents(sender)
  if (!win || win.isDestroyed()) throw new Error('找不到对应的应用窗口。')
  return win
}

/**
 * Register an invoke handler that only accepts calls from a live Worldloom window.
 * Passing the original listener preserves its typed IPC arguments.
 */
function handleIpc<T extends unknown[]>(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: T) => unknown
): void {
  ipcMain.handle(channel, (event, ...args) => {
    requireSenderWindow(event.sender)
    return listener(event, ...(args as T))
  })
}

function registerIpcHandlers(): void {
  /* -------------------------------- window -------------------------------- */

  ipcMain.on(IPC.windowMinimize, (event) => {
    try {
      requireSenderWindow(event.sender).minimize()
    } catch (err) {
      console.error('[worldloom] window minimize failed:', err instanceof Error ? err.message : err)
    }
  })
  ipcMain.on(IPC.windowMaximize, (event) => {
    try {
      requireSenderWindow(event.sender).maximize()
    } catch (err) {
      console.error('[worldloom] window maximize failed:', err instanceof Error ? err.message : err)
    }
  })
  ipcMain.on(IPC.windowUnmaximize, (event) => {
    try {
      requireSenderWindow(event.sender).unmaximize()
    } catch (err) {
      console.error('[worldloom] window unmaximize failed:', err instanceof Error ? err.message : err)
    }
  })
  ipcMain.on(IPC.windowToggleMaximize, (event) => {
    try {
      const win = requireSenderWindow(event.sender)
      if (win.isMaximized()) win.unmaximize()
      else win.maximize()
    } catch (err) {
      console.error('[worldloom] window toggle failed:', err instanceof Error ? err.message : err)
    }
  })
  ipcMain.on(IPC.windowClose, (event) => {
    try {
      requireSenderWindow(event.sender).close()
    } catch (err) {
      console.error('[worldloom] window close failed:', err instanceof Error ? err.message : err)
    }
  })
  ipcMain.on(IPC.windowSetUnsaved, (event, dirty: unknown) => {
    try {
      const win = requireSenderWindow(event.sender)
      const state = windowCloseStates.get(win)
      if (state) state.hasUnsaved = Boolean(dirty)
    } catch (err) {
      console.error('[worldloom] window dirty flag failed:', err instanceof Error ? err.message : err)
    }
  })
  ipcMain.on(IPC.windowForceClose, (event) => {
    try {
      const win = requireSenderWindow(event.sender)
      const state = windowCloseStates.get(win)
      if (state) {
        state.allowClose = true
        state.hasUnsaved = false
      }
      win.close()
    } catch (err) {
      console.error('[worldloom] window force close failed:', err instanceof Error ? err.message : err)
    }
  })
  handleIpc(IPC.windowIsMaximized, (event): boolean => requireSenderWindow(event.sender).isMaximized())
  handleIpc(IPC.windowGetState, (event): WindowState => {
    const win = requireSenderWindow(event.sender)
    return { maximized: win.isMaximized(), fullscreen: win.isFullScreen() }
  })

  /* --------------------------------- app --------------------------------- */

  handleIpc(IPC.appBootstrap, (): BootstrapPayload => {
    const { store, recent } = requireServices()
    return {
      settings: store.getSettings(),
      recentProjects: recent.list(),
      version: app.getVersion(),
      platform: process.platform,
      userDataPath: app.getPath('userData')
    }
  })

  handleIpc(IPC.appUpdateSettings, (_event: IpcMainInvokeEvent, patch: unknown): AppSettings => {
    const { store } = requireServices()
    const record = assertRecord(patch, '设置内容')
    if (record.theme !== undefined && !['light', 'dark', 'system'].includes(record.theme as string)) {
      throw new Error('主题设置无效，只能是 light、dark 或 system。')
    }
    const settings = store.applyPatch(record as unknown as SettingsPatch)
    nativeTheme.themeSource = settings.theme as ThemePreference
    return settings
  })

  handleIpc(IPC.appOpenExternal, async (_event, rawUrl: unknown): Promise<void> => {
    const url = assertNonEmptyString(rawUrl, '链接')
    if (!isExternalHttpUrl(url)) throw new Error('仅支持打开 http/https 链接。')
    await shell.openExternal(url)
  })

  handleIpc(IPC.appRevealPath, async (_event, root: unknown, rawPath: unknown): Promise<void> => {
    const { workspace } = requireServices()
    const resolved = await workspace.resolveRevealTarget(
      assertNonEmptyString(root, '工作区路径'),
      assertNonEmptyString(rawPath, '文件路径')
    )
    shell.showItemInFolder(resolved)
  })

  /* ------------------------------ workspace ------------------------------ */

  handleIpc(IPC.workspacePick, async (): Promise<OpenProjectResult | null> => {
    const { workspace } = requireServices()
    const options: Electron.OpenDialogOptions = {
      title: '选择或新建创作空间文件夹',
      properties: ['openDirectory', 'createDirectory']
    }
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return workspace.openProject(result.filePaths[0])
  })

  handleIpc(IPC.workspaceOpen, async (_event, root: unknown): Promise<OpenProjectResult> => {
    const { workspace } = requireServices()
    return workspace.openProject(assertNonEmptyString(root, '工作区路径'))
  })

  handleIpc(IPC.workspaceRefresh, async (_event, root: unknown): Promise<OpenProjectResult> => {
    const { workspace } = requireServices()
    return workspace.refreshProject(assertNonEmptyString(root, '工作区路径'))
  })

  handleIpc(IPC.workspaceSample, async (): Promise<OpenProjectResult> => {
    const { workspace } = requireServices()
    const dataDir = app.getPath('userData')
    const sample = ensureSampleWorkspace(dataDir)
    return workspace.openProject(sample.root)
  })

  /* -------------------------------- files -------------------------------- */

  handleIpc(IPC.filesRead, async (_event, root: unknown, filePath: unknown): Promise<FileContent> => {
    const { workspace } = requireServices()
    return workspace.readFile(assertNonEmptyString(root, '工作区路径'), assertNonEmptyString(filePath, '文件路径'))
  })

  handleIpc(
    IPC.filesWrite,
    async (_event, root: unknown, filePath: unknown, content: unknown, expectedMtime: unknown): Promise<WriteResult> => {
      const { workspace } = requireServices()
      const rootPath = assertNonEmptyString(root, '工作区路径')
      const relPath = assertNonEmptyString(filePath, '文件路径')
      const text = assertString(content, '文件内容')
      let expected: number | null | undefined
      if (expectedMtime === undefined) {
        expected = undefined
      } else if (expectedMtime === null) {
        expected = null
      } else if (typeof expectedMtime === 'number' && Number.isFinite(expectedMtime)) {
        expected = expectedMtime
      } else {
        throw new Error('expectedMtime 参数无效：应为数字、null 或省略。')
      }
      return workspace.writeFile(rootPath, relPath, text, expected)
    }
  )

  handleIpc(IPC.filesCreate, async (_event, input: unknown): Promise<{ path: string; tree: TreeNode[] }> => {
    const { workspace } = requireServices()
    const record = assertRecord(input, '创建参数')
    const createInput: CreateEntryInput = {
      root: assertNonEmptyString(record.root, '工作区路径'),
      parentPath: typeof record.parentPath === 'string' ? record.parentPath : '',
      name: assertNonEmptyString(record.name, '名称'),
      type: record.type === 'folder' ? 'folder' : record.type === 'file' ? 'file' : (() => {
        throw new Error('条目类型无效，只能是 file 或 folder。')
      })(),
      ...(record.initialContent !== undefined ? { initialContent: assertString(record.initialContent, '初始内容') } : {})
    }
    return workspace.createEntry(createInput)
  })

  handleIpc(
    IPC.filesRename,
    async (_event, root: unknown, filePath: unknown, newName: unknown): Promise<{ path: string; tree: TreeNode[] }> => {
      const { workspace } = requireServices()
      return workspace.renameEntry(
        assertNonEmptyString(root, '工作区路径'),
        assertNonEmptyString(filePath, '文件路径'),
        assertNonEmptyString(newName, '新名称')
      )
    }
  )

  handleIpc(
    IPC.filesMove,
    async (
      _event,
      root: unknown,
      filePath: unknown,
      targetDir: unknown
    ): Promise<{ path: string; tree: TreeNode[] }> => {
      const { workspace } = requireServices()
      return workspace.moveEntry(
        assertNonEmptyString(root, '工作区路径'),
        assertNonEmptyString(filePath, '文件路径'),
        assertString(targetDir, '目标文件夹')
      )
    }
  )

  handleIpc(IPC.filesRemove, async (_event, root: unknown, filePath: unknown): Promise<{ tree: TreeNode[] }> => {
    const { workspace } = requireServices()
    return workspace.removeEntry(assertNonEmptyString(root, '工作区路径'), assertNonEmptyString(filePath, '文件路径'))
  })

  handleIpc(IPC.filesSearch, async (_event, root: unknown, query: unknown): Promise<SearchHit[]> => {
    const { workspace } = requireServices()
    return workspace.search(assertNonEmptyString(root, '工作区路径'), assertString(query, '搜索关键词'))
  })

  handleIpc(IPC.filesPickExternal, async (_event, root: unknown): Promise<DroppedFilesResult> => {
    const { workspace } = requireServices()
    const rootPath = assertNonEmptyString(root, '工作区路径')
    const options: Electron.OpenDialogOptions = {
      title: '选择要授权给智能体读取的外部文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '支持的文件',
          extensions: READABLE_EXTENSIONS.map((ext) => ext.replace(/^\./, ''))
        },
        { name: '所有文件', extensions: ['*'] }
      ]
    }
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return { workspacePaths: [], attachments: [], rejected: [] }
    }
    return workspace.grantDroppedFiles(rootPath, result.filePaths)
  })

  handleIpc(IPC.filesGrantDropped, async (_event, root: unknown, paths: unknown): Promise<DroppedFilesResult> => {
    const { workspace } = requireServices()
    if (!Array.isArray(paths)) throw new Error('文件路径列表格式无效。')
    const onlyStrings = paths.filter((item): item is string => typeof item === 'string')
    return workspace.grantDroppedFiles(assertNonEmptyString(root, '工作区路径'), onlyStrings)
  })

  handleIpc(IPC.grantsList, async (): Promise<ExternalGrant[]> => {
    const { workspace } = requireServices()
    return workspace.listGrants()
  })

  handleIpc(IPC.grantsRevoke, async (_event, id: unknown): Promise<ExternalGrant[]> => {
    const { workspace } = requireServices()
    return workspace.revokeGrant(assertNonEmptyString(id, '授权 ID'))
  })

  /* ------------------------------- sessions ------------------------------- */

  handleIpc(IPC.sessionsList, (_event, root: unknown): ChatSession[] => {
    const { sessions } = requireServices()
    return sessions.list(assertNonEmptyString(root, '工作区路径'))
  })

  handleIpc(IPC.sessionsSave, (_event, root: unknown, session: unknown): void => {
    const { sessions } = requireServices()
    const record = assertRecord(session, '会话数据')
    if (!Array.isArray(record.messages)) throw new Error('会话数据格式无效：缺少消息列表。')
    sessions.save(assertNonEmptyString(root, '工作区路径'), record as unknown as ChatSession)
  })

  handleIpc(IPC.sessionsRemove, (_event, root: unknown, id: unknown): void => {
    const { sessions } = requireServices()
    sessions.remove(assertNonEmptyString(root, '工作区路径'), assertNonEmptyString(id, '会话 ID'))
  })

  /* --------------------------------- agent -------------------------------- */

  handleIpc(IPC.agentChat, async (event: IpcMainInvokeEvent, input: unknown): Promise<AgentChatResult> => {
    const { agent } = requireServices()
    const record = assertRecord(input, '对话参数')
    const chatInput: AgentChatInput = {
      requestId: assertNonEmptyString(record.requestId, '请求标识'),
      root: assertNonEmptyString(record.root, '工作区路径'),
      prompt: assertNonEmptyString(record.prompt, '提示内容'),
      history: Array.isArray(record.history) ? (record.history as AgentChatInput['history']) : [],
      ...(Array.isArray(record.contextFiles) ? { contextFiles: record.contextFiles as string[] } : {}),
      ...(Array.isArray(record.attachments)
        ? {
            attachments: (record.attachments as unknown[])
              .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
              .map((item) => ({
                id: String(item.id ?? ''),
                grantId: String(item.grantId ?? item.id ?? ''),
                name: String(item.name ?? ''),
                path: String(item.path ?? ''),
                ...(typeof item.size === 'number' ? { size: item.size } : {}),
                ...(typeof item.mtime === 'number' ? { mtime: item.mtime } : {}),
                ...(typeof item.fileKind === 'string' ? { fileKind: item.fileKind as ExternalGrant['fileKind'] } : {})
              }))
          }
        : {}),
      ...(record.editorContext !== undefined && record.editorContext !== null
        ? { editorContext: parseEditorContext(record.editorContext) }
        : {})
    }
    return agent.chat(chatInput, (evt: AgentEvent) => {
      if (event.sender.isDestroyed()) return
      try {
        event.sender.send(IPC.agentEvent, evt)
      } catch {
        /* the window may have been closed mid-stream */
      }
    })
  })

  handleIpc(IPC.agentAbort, (_event, requestId: unknown): boolean => {
    const { agent } = requireServices()
    return agent.abort(assertNonEmptyString(requestId, '请求标识'))
  })

  handleIpc(IPC.agentModels, async (_event, patch: unknown): Promise<ModelListResult> => {
    const { agent } = requireServices()
    if (patch === undefined || patch === null) return agent.listModels()
    const record = assertRecord(patch, '模型列表参数')
    const modelsPatch: AgentModelsPatch = {}
    if (record.baseUrl !== undefined) modelsPatch.baseUrl = assertString(record.baseUrl, 'API 地址')
    if (record.apiKey !== undefined) {
      if (record.apiKey === null) modelsPatch.apiKey = null
      else modelsPatch.apiKey = assertString(record.apiKey, 'API 密钥')
    }
    return agent.listModels(modelsPatch)
  })

  handleIpc(IPC.agentTest, async (_event, patch: unknown): Promise<TestConnectionResult> => {
    const { agent } = requireServices()
    if (patch === undefined || patch === null) return agent.testConnection()
    const record = assertRecord(patch, '连接测试参数')
    const testPatch: AgentTestPatch = {}
    if (record.baseUrl !== undefined) testPatch.baseUrl = assertString(record.baseUrl, 'API 地址')
    if (record.model !== undefined) testPatch.model = assertString(record.model, '模型名称')
    if (record.apiKey !== undefined) {
      if (record.apiKey === null) testPatch.apiKey = null
      else testPatch.apiKey = assertString(record.apiKey, 'API 密钥')
    }
    return agent.testConnection(testPatch)
  })
}

/* -------------------------------------------------------------------------- */
/*  App lifecycle                                                             */
/* -------------------------------------------------------------------------- */

function bootstrapApp(): void {
  app.on('second-instance', () => {
    focusMainWindow()
  })

  app.on('before-quit', () => {
    agentService?.abortAll()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  void app.whenReady().then(() => {
    if (process.platform === 'win32') {
      try {
        app.setAppUserModelId('com.worldloom.desktop')
      } catch {
        /* not fatal */
      }
    }
    Menu.setApplicationMenu(null)
    initServices()
    installSecurityHandlers()
    registerIpcHandlers()
    mainWindow = createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createWindow()
      } else {
        focusMainWindow()
      }
    })
  })
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  bootstrapApp()
}
