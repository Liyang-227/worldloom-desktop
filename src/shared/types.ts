/**
 * Worldloom shared contracts.
 * These types are imported by the main process, preload, renderer and tests.
 */

export type ThemePreference = 'light' | 'dark' | 'system'

/** How a file can be consumed by the app. Only markdown/text/code are editable. */
export type FileKind = 'markdown' | 'text' | 'code' | 'document' | 'image' | 'pdf'

export interface AgentSettings {
  baseUrl: string
  model: string
  temperature: number
  hasApiKey: boolean
  /** User-declared context window (tokens) used by the budget meter and history compaction. */
  contextWindow: number
  webSearchEnabled: boolean
  visionEnabled: boolean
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
    contextWindow?: number
    webSearchEnabled?: boolean
    visionEnabled?: boolean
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
  fileKind?: FileKind
  size?: number
  mtime?: number
  children?: TreeNode[]
}

export interface FileContent {
  path: string
  content: string
  mtime: number
  size: number
  /** v0.4: present on reads. Non text formats are read-only extracted views. */
  fileKind?: FileKind
  readOnly?: boolean
  /** Image MIME type when `fileKind === 'image'`. */
  mediaType?: string
  /** Data URL for images (only on direct read; never persisted with sessions). */
  dataUrl?: string
  /** True when long extracted content was clipped. */
  truncated?: boolean
  /** Extra human-readable note, e.g. "由 DOCX 提取". */
  note?: string
}

export interface WriteResult {
  ok: boolean
  conflict?: boolean
  file?: FileContent
  /** Present when a write conflicted with an external change. */
  current?: FileContent
  error?: string
  /** Stable errno code (e.g. ENOSPC, EACCES) for renderer-side guidance. */
  errorCode?: string
}

/** A file outside the workspace that the author explicitly granted for agent reading. */
export interface ExternalGrant {
  id: string
  path: string
  name: string
  size: number
  mtime: number
  grantedAt: string
  fileKind: FileKind
}

/** Reference carried in a chat message to a granted external file. */
export interface ExternalFileAttachment {
  id: string
  name: string
  path: string
  grantId: string
  size?: number
  mtime?: number
  fileKind?: FileKind
}

export interface DroppedFilesResult {
  /** Paths that resolved inside the current workspace (converted to relative paths). */
  workspacePaths: string[]
  /** External files that were granted and can be attached. */
  attachments: ExternalFileAttachment[]
  rejected: { path: string; reason: string }[]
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
  /** v0.4: abbreviated call arguments / result summary for the tool timeline. */
  args?: string
  result?: string
  durationMs?: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  thinking?: string
  contextFiles?: string[]
  /** v0.4: explicitly granted files from outside the workspace. */
  attachments?: ExternalFileAttachment[]
  toolActivity?: ToolActivity[]
  proposals?: FileProposal[]
  error?: string
  aborted?: boolean
  durationMs?: number
  usage?: {
    promptTokens?: number
    completionTokens?: number
    cachedTokens?: number
    rounds?: number
    toolCalls?: number
    /** Prompt + completion tokens of the most recent model round (estimated live context). */
    contextTokens?: number
  }
  /** Present when earlier turns were compacted for the model context. */
  contextNotice?: ContextTrimNotice
}

export interface ChatSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: ChatMessage[]
  /** v0.4: pinned sessions sort first. */
  pinned?: boolean
}

export interface HistoryTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface ContextTrimNotice {
  /** Number of older history turns that were replaced by a compact digest for the model. */
  trimmedTurns: number
  /** Character length of the digest that replaced them. */
  summaryChars: number
  /** Estimated token budget that triggered compaction. */
  budgetTokens: number
  /** Estimated token count of the history before compaction. */
  originalTokens: number
  /**
   * Where compaction happened. Missing/`history` = older history replaced by a
   * deterministic digest; `tool-loop` = extra model rounds hit the budget and
   * old tool results / images / turns were removed from the live request.
   */
  reason?: 'history' | 'tool-loop'
  /** Estimated tokens of the compacted message list (tool-loop compaction). */
  finalTokens?: number
  droppedToolRounds?: number
  droppedImages?: number
  droppedTurns?: number
}

export interface AgentChatInput {
  requestId: string
  root: string
  prompt: string
  history: HistoryTurn[]
  contextFiles?: string[]
  attachments?: ExternalFileAttachment[]
  editorContext?: EditorContextSnapshot
}

export interface AgentUsage {
  promptTokens?: number
  completionTokens?: number
  cachedTokens?: number
  rounds?: number
  toolCalls?: number
  /** Prompt + completion tokens of the most recent model round. */
  contextTokens?: number
}

export type AgentEvent =
  | { type: 'start'; requestId: string }
  | { type: 'delta'; requestId: string; text: string }
  | { type: 'thinking'; requestId: string; text: string }
  | { type: 'tool'; requestId: string; activity: ToolActivity }
  | { type: 'proposal'; requestId: string; proposal: FileProposal }
  | { type: 'usage'; requestId: string; usage: AgentUsage }
  | { type: 'context'; requestId: string; notice: ContextTrimNotice }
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
    /** Open a system picker for files outside the workspace and grant read access. */
    pickExternal(root: string): Promise<DroppedFilesResult>
    /**
     * Grant temporary read access for OS files dropped onto the chat. The
     * preload resolves File objects with webUtils; raw paths are never accepted
     * from renderer code.
     */
    grantDropped(root: string, files: File[]): Promise<DroppedFilesResult>
  }
  grants: {
    list(): Promise<ExternalGrant[]>
    revoke(id: string): Promise<ExternalGrant[]>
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
  filesPickExternal: 'files:pick-external',
  filesGrantDropped: 'files:grant-dropped',
  grantsList: 'grants:list',
  grantsRevoke: 'grants:revoke',
  sessionsList: 'sessions:list',
  sessionsSave: 'sessions:save',
  sessionsRemove: 'sessions:remove',
  agentChat: 'agent:chat',
  agentAbort: 'agent:abort',
  agentModels: 'agent:models',
  agentTest: 'agent:test',
  agentEvent: 'agent:event'
} as const
