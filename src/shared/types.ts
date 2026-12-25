/**
 * Worldloom shared contracts.
 * These types are imported by the main process, preload, renderer and tests.
 */

export type ThemePreference = 'light' | 'dark' | 'system'

export interface AgentSettings {
  baseUrl: string
  model: string
  temperature: number
  hasApiKey: boolean
}

export interface OnboardingProgress {
  dismissed: boolean
  workspace: boolean
  write: boolean
  model: boolean
  chat: boolean
  review: boolean
}

export interface AppSettings {
  theme: ThemePreference
  agent: AgentSettings
  onboarding: OnboardingProgress
}

export interface SettingsPatch {
  theme?: ThemePreference
  agent?: {
    baseUrl?: string
    model?: string
    /** undefined keeps the stored key; null clears it; a string replaces it. */
    apiKey?: string | null
    temperature?: number
  }
  onboarding?: Partial<OnboardingProgress>
}

/** Snapshot of the built-in editor surface, forwarded with each chat turn. */
export interface EditorContextSnapshot {
  activePath: string | null
  dirty: boolean
  selectionText: string
  cursorLine: number
  cursorColumn: number
  openPaths: string[]
}

export interface RecentProject {
  root: string
  name: string
  lastOpenedAt: string
}

export interface ProjectStats {
  files: number
  folders: number
  words: number
  characters: number
}

export interface ProjectInfo {
  root: string
  name: string
  stats: ProjectStats
}

export interface TreeNode {
  name: string
  /** Workspace-relative POSIX path. */
  path: string
  type: 'file' | 'folder'
  fileKind?: 'markdown' | 'text'
  size?: number
  mtime?: number
  children?: TreeNode[]
}

export interface FileContent {
  path: string
  content: string
  mtime: number
  size: number
}

export interface WriteResult {
  ok: boolean
  conflict?: boolean
  file?: FileContent
  /** Present when a write conflicted with an external change. */
  current?: FileContent
  error?: string
}

export interface SearchHit {
  path: string
  line: number
  column: number
  preview: string
  match: string
}

export interface BootstrapPayload {
  settings: AppSettings
  recentProjects: RecentProject[]
  version: string
  platform: NodeJS.Platform
  userDataPath: string
}

export interface OpenProjectResult {
  info: ProjectInfo
  tree: TreeNode[]
  recentProjects: RecentProject[]
}

export interface CreateEntryInput {
  root: string
  /** Parent directory relative path, '' for root. */
  parentPath: string
  name: string
  type: 'file' | 'folder'
  initialContent?: string
}

export interface TestConnectionResult {
  ok: boolean
  message: string
  latencyMs?: number
}

export interface ModelListResult {
  ok: boolean
  models: string[]
  message?: string
}

/* -------------------------------- Sessions -------------------------------- */

export type ProposalStatus = 'pending' | 'applied' | 'discarded' | 'conflict'

export type ProposalMode = 'create' | 'replace' | 'append'

export interface FileProposal {
  id: string
  path: string
  mode: ProposalMode
  /** Content of the target before the proposal ('' for new files). */
  baseContent: string
  /** mtime of the target before the proposal; null when the file did not exist. */
  baseMtime: number | null
  /** Full resulting content, ready to diff and save. */
  content: string
  summary: string
  rationale?: string
  status: ProposalStatus
  createdAt: string
  requestId?: string
  error?: string
}

export interface ToolActivity {
  id: string
  name: string
  label: string
  status: 'running' | 'done' | 'error'
  detail?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  thinking?: string
  contextFiles?: string[]
  toolActivity?: ToolActivity[]
  proposals?: FileProposal[]
  error?: string
  aborted?: boolean
  durationMs?: number
  usage?: { promptTokens?: number; completionTokens?: number }
}

export interface ChatSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: ChatMessage[]
}

export interface HistoryTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface AgentChatInput {
  requestId: string
  root: string
  prompt: string
  history: HistoryTurn[]
  contextFiles?: string[]
  editorContext?: EditorContextSnapshot
}

export type AgentEvent =
  | { type: 'start'; requestId: string }
  | { type: 'delta'; requestId: string; text: string }
  | { type: 'thinking'; requestId: string; text: string }
  | { type: 'tool'; requestId: string; activity: ToolActivity }
  | { type: 'proposal'; requestId: string; proposal: FileProposal }
  | {
      type: 'usage'
      requestId: string
      usage: { promptTokens?: number; completionTokens?: number }
    }
  | { type: 'done'; requestId: string; content: string; aborted?: boolean }
  | { type: 'error'; requestId: string; message: string }

export interface AgentChatResult {
  content: string
  aborted?: boolean
}

export interface WindowState {
  maximized: boolean
  fullscreen: boolean
}

export interface WorldloomApi {
  app: {
    bootstrap(): Promise<BootstrapPayload>
    updateSettings(patch: SettingsPatch): Promise<AppSettings>
    openExternal(url: string): Promise<void>
    revealPath(root: string, path: string): Promise<void>
  }
  window: {
    minimize(): void
    maximize(): void
    unmaximize(): void
    toggleMaximize(): void
    close(): void
    /**
     * Tell the main process whether any manuscript has unsaved changes.
     * When true, closing the window pauses and asks the renderer first.
     */
    setUnsaved(dirty: boolean): void
    /** Close immediately, bypassing the unsaved-changes guard. */
    forceClose(): void
    /** Fired when the user tries to close the window while unsaved changes exist. */
    onCloseRequested(listener: () => void): () => void
    isMaximized(): Promise<boolean>
    getWindowState(): Promise<WindowState>
    onMaximizeChange(listener: (maximized: boolean) => void): () => void
  }
  workspace: {
    pickFolder(): Promise<OpenProjectResult | null>
    open(root: string): Promise<OpenProjectResult>
    refresh(root: string): Promise<OpenProjectResult>
    createSample(): Promise<OpenProjectResult>
  }
  files: {
    read(root: string, path: string): Promise<FileContent>
    write(
      root: string,
      path: string,
      content: string,
      expectedMtime?: number | null
    ): Promise<WriteResult>
    create(input: CreateEntryInput): Promise<{ path: string; tree: TreeNode[] }>
    rename(root: string, path: string, newName: string): Promise<{ path: string; tree: TreeNode[] }>
    move(root: string, path: string, targetDir: string): Promise<{ path: string; tree: TreeNode[] }>
    remove(root: string, path: string): Promise<{ tree: TreeNode[] }>
    search(root: string, query: string): Promise<SearchHit[]>
  }
  sessions: {
    list(root: string): Promise<ChatSession[]>
    save(root: string, session: ChatSession): Promise<void>
    remove(root: string, id: string): Promise<void>
  }
  agent: {
    chat(input: AgentChatInput): Promise<AgentChatResult>
    abort(requestId: string): Promise<void>
    listModels(patch?: { baseUrl?: string; apiKey?: string | null }): Promise<ModelListResult>
    testConnection(patch?: {
      baseUrl?: string
      model?: string
      apiKey?: string | null
    }): Promise<TestConnectionResult>
    onEvent(listener: (event: AgentEvent) => void): () => void
  }
}

export const IPC = {
  appBootstrap: 'app:bootstrap',
  appUpdateSettings: 'app:update-settings',
  appOpenExternal: 'app:open-external',
  appRevealPath: 'app:reveal-path',
  windowMinimize: 'window:minimize',
  windowMaximize: 'window:maximize',
  windowUnmaximize: 'window:unmaximize',
  windowToggleMaximize: 'window:toggle-maximize',
  windowClose: 'window:close',
  windowSetUnsaved: 'window:set-unsaved',
  windowForceClose: 'window:force-close',
  windowCloseRequested: 'window:close-requested',
  windowIsMaximized: 'window:is-maximized',
  windowGetState: 'window:get-state',
  windowMaximizeChanged: 'window:maximize-changed',
  workspacePick: 'workspace:pick',
  workspaceOpen: 'workspace:open',
  workspaceRefresh: 'workspace:refresh',
  workspaceSample: 'workspace:sample',
  filesRead: 'files:read',
  filesWrite: 'files:write',
  filesCreate: 'files:create',
  filesRename: 'files:rename',
  filesMove: 'files:move',
  filesRemove: 'files:remove',
  filesSearch: 'files:search',
  sessionsList: 'sessions:list',
  sessionsSave: 'sessions:save',
  sessionsRemove: 'sessions:remove',
  agentChat: 'agent:chat',
  agentAbort: 'agent:abort',
  agentModels: 'agent:models',
  agentTest: 'agent:test',
  agentEvent: 'agent:event'
} as const
