import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent
} from 'react'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  History,
  LoaderCircle,
  Lock,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  Square,
  Trash2,
  TriangleAlert,
  Upload,
  X
} from 'lucide-react'
import type {
  ChatMessage,
  ChatSession,
  EditorContextSnapshot,
  ExternalFileAttachment,
  ExternalGrant,
  FileProposal
} from '@shared/types'
import { estimateUiContextUsage } from '@shared/context-budget'
import { formatClock } from '../../lib/format'
import ProposalCard from './ProposalCard'
import './agent.css'

const FILE_PAGE_SIZE = 60
const SELECTION_PREVIEW_LIMIT = 80
const MAX_ATTACHMENTS = 8

/** Fallback labels for tool rows whose backend activity label is missing. */
const TOOL_LABEL_FALLBACK: Record<string, string> = {
  list_files: '查看工作区文件',
  read_file: '读取文件',
  search_project: '搜索工作区',
  find_files: '查找文件',
  get_editor_context: '读取编辑器上下文',
  propose_file: '生成修改提案',
  propose_edit: '局部改写',
  web_search: '联网搜索',
  read_external_file: '读取外部授权文件'
}

const tokenFormatter = new Intl.NumberFormat('en-US')

function formatTokenCount(value: number | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return tokenFormatter.format(Math.round(value))
}

function formatTokensCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`
  if (value >= 10_000) return `${Math.round(value / 1000)}k`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.max(0, Math.round(value)))
}

function formatDuration(ms: number | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
}

function formatUsage(usage: ChatMessage['usage']): { text: string; title: string; meta: string } | null {
  if (!usage) return null
  const prompt = formatTokenCount(usage.promptTokens)
  const completion = formatTokenCount(usage.completionTokens)
  if (!prompt && !completion) return null
  const parts: string[] = []
  if (prompt) parts.push(`↑${prompt}`)
  if (completion) parts.push(`↓${completion}`)
  const text = `${parts.join(' · ')} tokens`
  const metaParts: string[] = []
  if (usage.rounds != null) metaParts.push(`${usage.rounds} 轮`)
  if (usage.toolCalls != null) metaParts.push(`${usage.toolCalls} 次工具`)
  if (usage.contextTokens != null) metaParts.push(`上下文约 ${formatTokensCompact(usage.contextTokens)}`)
  const titleParts = [
    `本轮累计：输入 ${prompt ?? '—'} / 输出 ${completion ?? '—'} tokens`,
    usage.cachedTokens != null ? `缓存命中 ${formatTokenCount(usage.cachedTokens)} tokens` : null,
    usage.rounds != null ? `模型轮次 ${usage.rounds}` : null,
    usage.toolCalls != null ? `工具调用 ${usage.toolCalls} 次` : null,
    usage.contextTokens != null ? `最近一轮上下文约 ${formatTokenCount(usage.contextTokens)} tokens` : null
  ].filter(Boolean)
  return { text, title: titleParts.join('\n'), meta: metaParts.join(' · ') }
}

interface AgentPanelProps {
  root: string
  modelLabel: string
  hasApiKey: boolean
  activeFile: string | null
  /** Live snapshot of the built-in editor. Optional until App wires it; falls back to activeFile. */
  editorContext?: EditorContextSnapshot | null
  activeFileEditable?: boolean
  contextWindow: number
  contextFiles: string[]
  projectFiles: string[]
  sessions: ChatSession[]
  activeSession: ChatSession | null
  streaming: { requestId: string; sessionId: string; messageId: string } | null
  applyingProposalId: string | null
  onClose: () => void
  onSelectSession: (id: string | null) => void
  onNewSession: () => void
  onDeleteSession: (id: string) => void
  onTogglePinSession?: (id: string, pinned: boolean) => void
  onRenameSession?: (id: string, title: string) => void
  onAttachActive?: () => void
  onSend: (prompt: string, attachments?: ExternalFileAttachment[]) => void
  onAbort: () => void
  onSetContext: (files: string[]) => void
  onOpenFile: (path: string) => void
  onApplyProposal: (proposal: FileProposal) => void
  onDiscardProposal: (proposal: FileProposal) => void
  onOpenSettings: () => void
}

const STARTERS: { title: string; body: string; prompt: string }[] = [
  {
    title: '通读项目',
    body: '扫描全部稿件，整理一份设定索引。',
    prompt: '通读这个创作空间里的全部稿件，为我整理一份设定索引：列出核心世界规则、地点、势力与人物，并标注每条信息所在的文件。'
  },
  {
    title: '检查人物',
    body: '检查主要人物的动机与关系是否自洽。',
    prompt: '基于项目中的现有设定，检查主要人物的动机、关系与行为是否自洽，指出需要补齐的铺垫。'
  },
  {
    title: '续写场景',
    body: '延续当前稿件语气，写一段约 400 字的候选稿。',
    prompt: '延续当前稿件的语气和视角，写一段约 400 字的场景草稿。请把结果作为候选提案交给我确认后再写入。'
  },
  {
    title: '寻找矛盾',
    body: '列出设定里时间、地理和人物上的冲突。',
    prompt: '检索项目里的稿件，找出设定中可能矛盾的地方，例如时间线、地理距离、人物关系与能力限制，并引用对应的原文位置。'
  }
]

function hasFileDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).includes('Files')
}

export function AgentPanel({
  root,
  modelLabel,
  hasApiKey,
  activeFile,
  editorContext,
  activeFileEditable = true,
  contextWindow,
  contextFiles,
  projectFiles,
  sessions,
  activeSession,
  streaming,
  applyingProposalId,
  onClose,
  onSelectSession,
  onNewSession,
  onDeleteSession,
  onTogglePinSession,
  onRenameSession,
  onAttachActive,
  onSend,
  onAbort,
  onSetContext,
  onOpenFile,
  onApplyProposal,
  onDiscardProposal,
  onOpenSettings
}: AgentPanelProps) {
  const [draft, setDraft] = useState('')
  const [menu, setMenu] = useState<'history' | 'context' | null>(null)
  const [fileFilter, setFileFilter] = useState('')
  const [visibleFileCount, setVisibleFileCount] = useState(FILE_PAGE_SIZE)
  const [contextHint, setContextHint] = useState('')
  const [attachments, setAttachments] = useState<ExternalFileAttachment[]>([])
  const [grants, setGrants] = useState<ExternalGrant[]>([])
  const [attachNotice, setAttachNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [picking, setPicking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [historyQuery, setHistoryQuery] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const dragDepth = useRef(0)
  const messages = activeSession?.messages ?? []
  const messagesRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const activeSessionKey = activeSession?.id ?? 'draft'
  const isStreamingHere = Boolean(streaming && activeSession && streaming.sessionId === activeSession.id)
  const currentPath = editorContext?.activePath ?? activeFile
  const selectionText = editorContext?.selectionText ?? ''
  const hasSelection = selectionText.length > 0
  const isDirty = Boolean(editorContext?.dirty)
  const cursorLine = editorContext?.cursorLine ?? 1
  const openPaths = editorContext?.openPaths ?? []
  const selectionPreview = useMemo(() => {
    if (!selectionText) return ''
    const compact = selectionText.replace(/\s+/g, ' ').trim() || selectionText
    return compact.length > SELECTION_PREVIEW_LIMIT
      ? `${compact.slice(0, SELECTION_PREVIEW_LIMIT - 1)}…`
      : compact
  }, [selectionText])
  const attachedSet = useMemo(() => new Set(contextFiles), [contextFiles])

  useEffect(() => {
    setDraft('')
    setMenu(null)
    setAttachments([])
    setAttachNotice(null)
    setHistoryQuery('')
    setRenamingId(null)
    setConfirmDeleteId(null)
    stickToBottom.current = true
    const frame = requestAnimationFrame(() => {
      if (messagesRef.current) messagesRef.current.scrollTop = messagesRef.current.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [activeSessionKey, root])

  useLayoutEffect(() => {
    if (!stickToBottom.current) return
    const el = messagesRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, isStreamingHere])

  useEffect(() => {
    if (!attachNotice) return
    const timer = window.setTimeout(() => setAttachNotice(null), 5400)
    return () => window.clearTimeout(timer)
  }, [attachNotice])

  useEffect(() => {
    if (!menu) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (menu === 'context') {
        // The context picker lives above the composer, outside the header's menuRef.
        // Ignore pointer downs inside either the popover or its toggle button so
        // options like 全选 / 清空 / 单篇勾选 can actually be clicked.
        if (target instanceof Element && target.closest('.agent-context-popover, .agent-context-btn')) return
        setMenu(null)
        return
      }
      if (menuRef.current && !menuRef.current.contains(target)) setMenu(null)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menu])

  const refreshGrants = useCallback(async () => {
    try {
      const list = await window.worldloom.grants.list()
      setGrants(list)
    } catch {
      /* the manage section simply hides when grants are unavailable */
    }
  }, [])

  useEffect(() => {
    if (menu === 'context') void refreshGrants()
  }, [menu, refreshGrants])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`
  }, [draft])

  useEffect(() => {
    if (!contextHint) return
    const timer = window.setTimeout(() => setContextHint(''), 2600)
    return () => window.clearTimeout(timer)
  }, [contextHint])

  const filteredFiles = useMemo(() => {
    const query = fileFilter.trim().toLowerCase()
    return query ? projectFiles.filter((path) => path.toLowerCase().includes(query)) : projectFiles
  }, [fileFilter, projectFiles])

  const visibleFiles = useMemo(
    () => filteredFiles.slice(0, visibleFileCount),
    [filteredFiles, visibleFileCount]
  )
  const hiddenFileCount = Math.max(0, filteredFiles.length - visibleFiles.length)
  const selectableFiltered = filteredFiles
  const pendingFiltered = useMemo(
    () => selectableFiltered.filter((path) => !attachedSet.has(path)),
    [selectableFiltered, attachedSet]
  )

  const sortedSessions = useMemo(() => {
    const query = historyQuery.trim().toLowerCase()
    return [...sessions]
      .filter((session) => {
        if (!query) return true
        if (session.title.toLowerCase().includes(query)) return true
        return session.messages.some((message) => message.content.toLowerCase().includes(query))
      })
      .sort((a, b) => {
        const pinDelta = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
        if (pinDelta !== 0) return pinDelta
        return b.updatedAt.localeCompare(a.updatedAt)
      })
  }, [sessions, historyQuery])

  const contextEstimate = useMemo(
    () =>
      estimateUiContextUsage({
        contextWindow: contextWindow || 65536,
        messages: messages.map((message) => ({
          role: message.role,
          content: message.content || '',
          attachments: message.attachments
        })),
        draft
      }),
    [contextWindow, messages, draft]
  )

  const focusComposer = useCallback(() => {
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  const handleSuggestion = (prompt: string) => {
    setDraft(prompt)
    focusComposer()
  }

  const handleSend = () => {
    const prompt = draft.trim()
    if (!prompt || streaming) return
    onSend(prompt, attachments.length > 0 ? attachments : undefined)
    setDraft('')
    setAttachments([])
    setAttachNotice(null)
    stickToBottom.current = true
    focusComposer()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      handleSend()
    }
  }

  const toggleContext = (path: string) => {
    setContextHint('')
    if (contextFiles.includes(path)) {
      onSetContext(contextFiles.filter((item) => item !== path))
      return
    }
    onSetContext([...contextFiles, path])
  }

  const selectAllFiltered = () => {
    if (pendingFiltered.length === 0) return
    onSetContext(Array.from(new Set([...contextFiles, ...selectableFiltered])))
    setContextHint(`已补全筛选结果中的 ${pendingFiltered.length} 篇稿件。`)
  }

  const clearContext = () => {
    if (contextFiles.length === 0) return
    onSetContext([])
    setContextHint('已清空附上的项目稿件。')
  }

  const handleAttachCurrent = () => {
    if (!currentPath) return
    if (!activeFileEditable) {
      setAttachNotice({
        tone: 'error',
        text: '当前文件是只读预览格式，不能作为项目稿件附上；可拖入对话框或点击“添加文件”授权读取。'
      })
      return
    }
    if (attachedSet.has(currentPath)) {
      setAttachNotice({ tone: 'info', text: '当前稿件已经在附上列表里了。' })
      return
    }
    if (onAttachActive) onAttachActive()
    else onSetContext([...contextFiles, currentPath])
    setAttachNotice({ tone: 'info', text: `已手动附上当前稿件：${currentPath}` })
  }

  const applyAttachmentResult = (
    result: {
      workspacePaths: string[]
      attachments: ExternalFileAttachment[]
      rejected: { path: string; reason: string }[]
    },
    source: string
  ) => {
    const addedWorkspace = result.workspacePaths.filter((path) => !contextFiles.includes(path))
    if (addedWorkspace.length > 0) onSetContext([...contextFiles, ...addedWorkspace])
    const freshAttachments = result.attachments.filter(
      (item) => !attachments.some((existing) => existing.grantId === item.grantId)
    )
    const room = Math.max(0, MAX_ATTACHMENTS - attachments.length)
    const accepted = freshAttachments.slice(0, room)
    const overflow = freshAttachments.length - accepted.length
    if (accepted.length > 0) setAttachments([...attachments, ...accepted])
    if (result.attachments.length > 0) void refreshGrants()
    const parts: string[] = []
    if (addedWorkspace.length > 0) parts.push(`附上 ${addedWorkspace.length} 篇项目稿件`)
    if (accepted.length > 0) parts.push(`授权读取 ${accepted.length} 个外部文件`)
    if (addedWorkspace.length === 0 && accepted.length === 0 && result.rejected.length === 0) {
      parts.push('没有新增文件')
    }
    let text = `${source}：${parts.join('，') || '没有新增文件'}`
    if (result.rejected.length > 0) {
      const extra = result.rejected.length > 1 ? ` 等 ${result.rejected.length} 个` : ''
      text += `；跳过${extra}（${result.rejected[0].reason}）`
    }
    if (overflow > 0) text += `；外部文件最多附 ${MAX_ATTACHMENTS} 个，另有 ${overflow} 个未加入`
    setAttachNotice({ tone: result.rejected.length > 0 || overflow > 0 ? 'error' : 'info', text })
  }

  const handlePickExternal = async () => {
    if (picking) return
    setPicking(true)
    try {
      const result = await window.worldloom.files.pickExternal(root)
      if (result) applyAttachmentResult(result, '已选择文件')
    } catch (error) {
      setAttachNotice({
        tone: 'error',
        text: `无法添加文件：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setPicking(false)
    }
  }

  const handleDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!hasFileDrag(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasFileDrag(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!hasFileDrag(event)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }

  const handleDrop = async (event: DragEvent<HTMLElement>) => {
    if (!hasFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepth.current = 0
    setDragging(false)
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length === 0) return
    try {
      const result = await window.worldloom.files.grantDropped(root, files)
      if (
        result.workspacePaths.length === 0 &&
        result.attachments.length === 0 &&
        result.rejected.length > 0 &&
        result.rejected.every((item) => /无法解析|本地路径|路径/.test(item.reason))
      ) {
        setAttachNotice({
          tone: 'error',
          text: '没有读取到拖入文件的本地路径，请改用“添加文件”按钮选择文件。'
        })
        return
      }
      applyAttachmentResult(result, '拖入文件')
    } catch (error) {
      setAttachNotice({
        tone: 'error',
        text: `无法读取拖入的文件：${error instanceof Error ? error.message : String(error)}`
      })
    }
  }

  const handleRevokeGrant = async (grantId: string, name: string) => {
    try {
      // Wait until the grant is durably removed from disk before updating the
      // chips. A failed revoke must not look like success.
      const remaining = await window.worldloom.grants.revoke(grantId)
      const stillAllowed = new Set(remaining.map((grant) => grant.id))
      setAttachments((prev) => prev.filter((entry) => stillAllowed.has(entry.grantId)))
      await refreshGrants()
      setAttachNotice({ tone: 'info', text: `已撤销外部文件读取授权：${name}` })
    } catch (error) {
      setAttachNotice({
        tone: 'error',
        text: `撤销外部文件授权失败：${error instanceof Error ? error.message : String(error)}`
      })
    }
  }

  const removeAttachment = (item: ExternalFileAttachment) => {
    handleRevokeGrant(item.grantId, item.name)
  }

  const handleSelectSession = (id: string | null) => {
    setMenu(null)
    onSelectSession(id)
  }

  const handleNewSession = () => {
    setMenu(null)
    onNewSession()
    focusComposer()
  }

  const commitRename = (id: string) => {
    const next = renameDraft.trim()
    if (next && onRenameSession) onRenameSession(id, next)
    setRenamingId(null)
    setRenameDraft('')
  }

  const currentAttached = Boolean(currentPath && attachedSet.has(currentPath))
  const usedPercent = Math.round(contextEstimate.ratio * 100)
  const remainingTokens = Math.max(0, contextEstimate.maxTokens - contextEstimate.usedTokens)

  return (
    <aside
      className={`agent-panel${dragging ? ' is-dropping' : ''}`}
      aria-label="创作协作者"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
    >
      <header className="agent-head">
        <div className="agent-head-text">
          <span className="ef-eyebrow">AGENT</span>
          <h2>叙事协作者</h2>
        </div>
        <span className="agent-head-rule" aria-hidden="true" />
        <div className="agent-head-actions" ref={menuRef}>
          <button
            type="button"
            className="icon-btn agent-icon"
            title="历史对话"
            aria-label="历史对话"
            aria-haspopup="menu"
            aria-expanded={menu === 'history'}
            onClick={() => setMenu(menu === 'history' ? null : 'history')}
          >
            <History size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn agent-icon"
            title="开始新对话"
            aria-label="开始新对话"
            onClick={handleNewSession}
          >
            <Plus size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn agent-icon"
            title="收起协作者"
            aria-label="收起协作者"
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>

          {menu === 'history' && (
            <div className="agent-menu history-menu" role="menu" aria-label="历史对话">
              <div className="agent-menu-head">
                <span className="ef-eyebrow">HISTORY</span>
                <span className="num">{sortedSessions.length}</span>
              </div>
              <div className="history-search-wrap">
                <Search size={13} aria-hidden="true" />
                <input
                  type="search"
                  className="history-search"
                  placeholder="搜索标题或对话内容…"
                  value={historyQuery}
                  onChange={(event) => setHistoryQuery(event.target.value)}
                  aria-label="搜索历史对话"
                />
              </div>
              {sortedSessions.length === 0 ? (
                <p className="agent-menu-empty">
                  {sessions.length === 0
                    ? '还没有历史对话。发出第一条消息后，对话会自动保存在本机。'
                    : '没有匹配的历史对话。'}
                </p>
              ) : (
                <ul className="history-list">
                  {sortedSessions.map((session) => {
                    const active = session.id === activeSession?.id
                    const count = session.messages.filter((m) => m.role === 'assistant' && m.content).length
                    const renaming = renamingId === session.id
                    const confirming = confirmDeleteId === session.id
                    return (
                      <li
                        key={session.id}
                        className={`${active ? 'is-active' : ''}${session.pinned ? ' is-pinned' : ''}${
                          confirming ? ' is-confirming' : ''
                        }`}
                      >
                        <div className="history-row">
                          {renaming ? (
                            <input
                              type="text"
                              className="history-rename-input"
                              value={renameDraft}
                              maxLength={60}
                              autoFocus
                              aria-label={`重命名对话：${session.title}`}
                              onChange={(event) => setRenameDraft(event.target.value)}
                              onBlur={() => commitRename(session.id)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault()
                                  commitRename(session.id)
                                } else if (event.key === 'Escape') {
                                  event.preventDefault()
                                  setRenamingId(null)
                                  setRenameDraft('')
                                }
                              }}
                            />
                          ) : (
                            <button
                              type="button"
                              role="menuitem"
                              className="history-item"
                              onClick={() => handleSelectSession(session.id)}
                            >
                              <span className="history-title">
                                {session.pinned && (
                                  <Pin size={10} fill="currentColor" aria-label="已置顶" className="history-pin-mark" />
                                )}
                                {session.title}
                              </span>
                              <span className="history-meta num">
                                {formatClock(session.updatedAt)} · {count} 则回复
                              </span>
                            </button>
                          )}
                          {!renaming && (
                            <div className="history-actions">
                              <button
                                type="button"
                                className={`history-action${session.pinned ? ' is-on' : ''}`}
                                aria-label={session.pinned ? `取消置顶对话：${session.title}` : `置顶对话：${session.title}`}
                                title={session.pinned ? '取消置顶' : '置顶对话'}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  onTogglePinSession?.(session.id, !session.pinned)
                                }}
                              >
                                {session.pinned ? (
                                  <PinOff size={13} aria-hidden="true" />
                                ) : (
                                  <Pin size={13} aria-hidden="true" />
                                )}
                              </button>
                              <button
                                type="button"
                                className="history-action"
                                aria-label={`重命名对话：${session.title}`}
                                title="重命名"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  setConfirmDeleteId(null)
                                  setRenamingId(session.id)
                                  setRenameDraft(session.title)
                                }}
                              >
                                <Pencil size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="history-action history-delete"
                                aria-label={`删除对话：${session.title}`}
                                title="删除对话"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  setConfirmDeleteId(session.id)
                                }}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                        {confirming && (
                          <div className="history-confirm" role="alertdialog" aria-label="确认删除对话">
                            <span>删除「{session.title}」？此操作不可撤销。</span>
                            <button
                              type="button"
                              className="history-confirm-cancel"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="history-confirm-delete"
                              onClick={() => {
                                setConfirmDeleteId(null)
                                onDeleteSession(session.id)
                              }}
                            >
                              删除
                            </button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="agent-meta">
        <span className="agent-model" title={modelLabel}>
          {modelLabel || '未配置模型'}
        </span>
        <span className={`agent-conn ${hasApiKey ? 'is-ready' : ''}`}>
          <i aria-hidden="true" />
          {hasApiKey ? '连接已配置' : '尚未配置密钥'}
        </span>
      </div>

      <div
        className="agent-messages"
        ref={messagesRef}
        onScroll={(event) => {
          const el = event.currentTarget
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 56
        }}
      >
        {messages.length === 0 ? (
          <div className="agent-empty">
            <div className="agent-empty-mark" aria-hidden="true">
              <span>//</span>
              <strong>
                先问，
                <br />
                再落笔。
              </strong>
            </div>
            <p className="agent-empty-copy">
              协作者会先读取你附上的稿件，再回答或给出候选修改。
              <b>任何写入，都需要你点下“采纳”。</b>
            </p>
            <div className="agent-starters">
              <div className="agent-section-label">
                <span className="ef-eyebrow">START FROM HERE</span>
                <span className="agent-section-hint">点击填入，可再编辑</span>
              </div>
              {STARTERS.map((starter, index) => (
                <button
                  type="button"
                  key={starter.title}
                  className="agent-starter"
                  onClick={() => handleSuggestion(starter.prompt)}
                  disabled={isStreamingHere}
                >
                  <span className="agent-starter-no num">{String(index + 1).padStart(2, '0')}</span>
                  <span className="agent-starter-text">
                    <strong>{starter.title}</strong>
                    <span>{starter.body}</span>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              ))}
            </div>
            {!hasApiKey && (
              <button type="button" className="agent-setup" onClick={onOpenSettings}>
                <Settings2 size={15} aria-hidden="true" />
                <span>
                  <strong>先连接模型</strong>
                  <span>填写兼容接口的 API Key 后，才能收到回复。你的稿件与密钥都留在这台电脑上。</span>
                </span>
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          <div className="agent-thread">
            {messages.map((message) => (
              <MessageItem
                key={message.id}
                message={message}
                streamingMessageId={isStreamingHere ? streaming?.messageId ?? null : null}
                applyingProposalId={applyingProposalId}
                onApplyProposal={onApplyProposal}
                onDiscardProposal={onDiscardProposal}
                onOpenFile={onOpenFile}
              />
            ))}
          </div>
        )}
      </div>

      <div className="agent-composer">
        <div className="agent-context-bar">
          <button
            type="button"
            className="agent-context-btn"
            aria-haspopup="dialog"
            aria-expanded={menu === 'context'}
            aria-label="附上稿件"
            onClick={() => {
              setMenu(menu === 'context' ? null : 'context')
              setFileFilter('')
              setVisibleFileCount(FILE_PAGE_SIZE)
              setContextHint('')
            }}
            disabled={projectFiles.length === 0}
            title="选择要交给协作者完整读取的项目稿件"
          >
            <FileText size={14} aria-hidden="true" />
            附上稿件 <span className="num">{contextFiles.length}</span>
          </button>
          <button
            type="button"
            className="agent-context-btn agent-file-btn"
            onClick={() => void handlePickExternal()}
            disabled={picking}
            title="选择工作区外的文件并授权本次读取（支持 DOCX、PDF、图片、代码等）"
            aria-label="添加外部文件"
          >
            <Paperclip size={13} aria-hidden="true" />
            {picking ? '选择中…' : '添加文件'}
          </button>
          <button
            type="button"
            className="agent-context-btn agent-current-btn"
            onClick={handleAttachCurrent}
            disabled={!currentPath || !activeFileEditable || currentAttached}
            title={
              !currentPath
                ? '先打开一篇项目稿件'
                : !activeFileEditable
                  ? '只读格式不能作为项目稿件附上，可直接拖入或添加文件'
                  : currentAttached
                    ? '当前稿件已附上'
                    : '把当前稿件加入本次参考内容'
            }
          >
            <Plus size={13} aria-hidden="true" />
            附上当前稿
          </button>
          <span
            className={`agent-context-active${currentPath ? ' is-ready' : ''}`}
            title={currentPath ?? undefined}
          >
            {currentPath
              ? currentAttached
                ? '当前稿已手动附上'
                : '当前稿未附 · 仅感知选区'
              : '未打开稿件'}
          </span>
        </div>

        {currentPath && (
          <div className="agent-editor-ctx" role="group" aria-label="编辑器上下文">
            <div className="ctx-row">
              <span className="ctx-eyebrow" aria-hidden="true">EDITOR</span>
              <span className="ctx-file" title={currentPath}>{currentPath}</span>
              {isDirty && (
                <span className="ctx-tag is-dirty" title="编辑器中有尚未保存的改动">未保存</span>
              )}
              {hasSelection && (
                <span className="ctx-chip is-sel ef-cut" title={selectionPreview || undefined}>
                  <i aria-hidden="true" />
                  已选 {selectionText.length} 字 · L{cursorLine}
                </span>
              )}
            </div>
            <p className="ctx-hint">
              协作者会感知当前稿件的选区与未保存状态；只有“附上”的稿件才会作为完整参考内容提交
              {openPaths.length > 1 && (
                <span className="ctx-open num"> · 已开 {openPaths.length} 篇</span>
              )}
            </p>
          </div>
        )}

        {contextFiles.length > 0 && (
          <div className="agent-chips" aria-label="已附上的稿件">
            {contextFiles.map((path) => (
              <span className={`agent-chip ef-cut${path === currentPath ? ' is-current' : ''}`} key={path}>
                <button
                  type="button"
                  className="agent-chip-name"
                  title={`打开 ${path}`}
                  onClick={() => onOpenFile(path)}
                >
                  {path}
                </button>
                <button
                  type="button"
                  className="agent-chip-remove"
                  aria-label={`移除 ${path}`}
                  title="从上下文中移除"
                  onClick={() => onSetContext(contextFiles.filter((item) => item !== path))}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="agent-chips agent-chips-external" aria-label="已授权读取的外部文件">
            {attachments.map((item) => (
              <span
                className="agent-chip ef-cut is-external"
                key={item.grantId}
                title={`${item.path} · 已授权本次只读访问`}
              >
                <Lock size={10} aria-hidden="true" />
                <span className="agent-chip-name is-static">{item.name}</span>
                <button
                  type="button"
                  className="agent-chip-remove"
                  aria-label={`移除并撤销授权：${item.name}`}
                  title="移除文件并撤销读取授权"
                  onClick={() => removeAttachment(item)}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}

        {attachNotice && (
          <div className={`agent-attach-notice is-${attachNotice.tone}`} role="status">
            <span>{attachNotice.text}</span>
            <button
              type="button"
              className="agent-attach-notice-close"
              aria-label="关闭提示"
              onClick={() => setAttachNotice(null)}
            >
              <X size={11} aria-hidden="true" />
            </button>
          </div>
        )}

        <div
          className={`agent-budget${usedPercent >= 85 ? ' is-high' : usedPercent >= 65 ? ' is-warm' : ''}`}
          title={`按当前会话消息与附上内容估算（实际以模型返回为准）：已用约 ${formatTokenCount(
            contextEstimate.usedTokens
          )} / ${formatTokenCount(contextEstimate.maxTokens)} tokens，预算上限包含回复预留与压缩摘要空间。`}
        >
          <span className="agent-budget-label ef-eyebrow">CONTEXT</span>
          <div className="agent-budget-track" aria-hidden="true">
            <i style={{ width: `${Math.max(2, Math.min(100, usedPercent))}%` }} />
          </div>
          <span className="agent-budget-text num">
            约 {formatTokensCompact(contextEstimate.usedTokens)} / {formatTokensCompact(contextEstimate.maxTokens)}
            {' · '}余 {formatTokensCompact(remainingTokens)} · {usedPercent}%
          </span>
        </div>

        {menu === 'context' && (
          <div className="agent-context-popover" role="dialog" aria-label="选择附上的稿件">
            <div className="context-pop-head">
              <span className="ef-eyebrow">CONTEXT</span>
              <span className="context-pop-count num">已附 {contextFiles.length} 篇</span>
            </div>
            <div className="context-pop-actions">
              <button
                type="button"
                className="context-bulk"
                title="全选当前筛选出的稿件"
                disabled={pendingFiltered.length === 0}
                onClick={selectAllFiltered}
              >
                全选
              </button>
              <button
                type="button"
                className="context-bulk"
                title="清空要附上的项目稿件"
                disabled={contextFiles.length === 0}
                onClick={clearContext}
              >
                清空
              </button>
              <span className="context-pop-note num">
                {filteredFiles.length} / {projectFiles.length}
              </span>
            </div>
            <input
              type="search"
              className="field context-pop-search"
              placeholder="筛选稿件…"
              value={fileFilter}
              onChange={(event) => {
                setFileFilter(event.target.value)
                setVisibleFileCount(FILE_PAGE_SIZE)
              }}
              aria-label="筛选稿件"
            />
            {contextHint && (
              <div className="context-pop-hint is-info" role="status">
                {contextHint}
              </div>
            )}
            <div className="context-pop-list">
              {visibleFiles.length === 0 ? (
                <p className="agent-menu-empty">
                  {projectFiles.length === 0 ? '创作空间里还没有可读取的稿件。' : '没有匹配的稿件。'}
                </p>
              ) : (
                <>
                  {visibleFiles.map((path) => {
                    const checked = attachedSet.has(path)
                    const isCurrent = path === currentPath
                    return (
                      <button
                        type="button"
                        key={path}
                        className={`context-file${checked ? ' is-checked' : ''}${
                          isCurrent ? ' is-current' : ''
                        }`}
                        onClick={() => toggleContext(path)}
                        role="menuitemcheckbox"
                        aria-checked={checked}
                        title={isCurrent ? '当前稿件不会自动附上，勾选后才作为完整参考提交' : undefined}
                      >
                        <span className="context-check" aria-hidden="true">
                          {checked && <Check size={11} />}
                        </span>
                        <span className="context-file-name">{path}</span>
                        {isCurrent && <span className="context-current">当前 · 手动选择</span>}
                      </button>
                    )
                  })}
                  {hiddenFileCount > 0 && (
                    <button
                      type="button"
                      className="context-showmore"
                      onClick={() => setVisibleFileCount((count) => count + FILE_PAGE_SIZE)}
                    >
                      显示更多（还有 {hiddenFileCount} 篇）
                    </button>
                  )}
                </>
              )}
            </div>
            {grants.length > 0 && (
              <div className="context-ext-section" aria-label="已授权的外部文件">
                <div className="context-ext-head">
                  <span className="ef-eyebrow">PERMISSIONS</span>
                  <span className="num">{grants.length} 个外部授权</span>
                </div>
                <ul className="context-ext-list">
                  {grants.map((grant) => (
                    <li key={grant.id} className="context-ext-item">
                      <Lock size={11} className="context-ext-lock" aria-hidden="true" />
                      <span className="context-ext-text">
                        <span className="context-ext-name">{grant.name}</span>
                        <span className="context-ext-path" title={grant.path}>
                          {grant.path}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="context-ext-revoke"
                        title={`撤销对 ${grant.name} 的读取授权`}
                        onClick={() => handleRevokeGrant(grant.id, grant.name)}
                      >
                        撤销
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="context-ext-note">
                  仅对以上文件保持只读授权，随时可撤销；授权不会提供工作区外其他路径的访问。
                </p>
              </div>
            )}
          </div>
        )}

        {!hasApiKey && (
          <div className="agent-keyhint">
            <span>还没有配置模型连接，发送后会提示你先完成设置。</span>
            <button type="button" onClick={onOpenSettings}>
              去设置
            </button>
          </div>
        )}

        <div className={`agent-input-wrap ef-cut${streaming ? ' is-streaming' : ''}`}>
          <textarea
            ref={textareaRef}
            className="agent-input"
            rows={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isStreamingHere
                ? '协作者正在回复…'
                : '向协作者提问，或描述你想修改的内容…（可拖入文件）'
            }
            aria-label="给协作者的消息"
            readOnly={isStreamingHere}
          />
          {streaming ? (
            <button
              type="button"
              className="agent-send is-stop"
              onClick={onAbort}
              title="中止生成"
              aria-label="中止生成"
            >
              <Square size={13} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className="agent-send"
              onClick={handleSend}
              disabled={!draft.trim()}
              title="发送（Enter）"
              aria-label="发送消息"
            >
              <ArrowUp size={17} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="agent-footnote">
          <span>
            <kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行 · 拖入文件即授权读取
          </span>
          <span>写入前必经你确认</span>
        </div>
      </div>

      {dragging && (
        <div className="agent-drop-overlay" aria-hidden="true">
          <div className="agent-drop-card">
            <Upload size={24} aria-hidden="true" />
            <strong>松开以附上文件</strong>
            <span>
              工作区文件加入“附上稿件”；工作区外的文件会获得只读授权，并可在发送前随时移除撤销。
            </span>
          </div>
        </div>
      )}
    </aside>
  )
}

interface MessageItemProps {
  message: ChatMessage
  streamingMessageId: string | null
  applyingProposalId: string | null
  onApplyProposal: (proposal: FileProposal) => void
  onDiscardProposal: (proposal: FileProposal) => void
  onOpenFile: (path: string) => void
}

function MessageItem({
  message,
  streamingMessageId,
  applyingProposalId,
  onApplyProposal,
  onDiscardProposal,
  onOpenFile
}: MessageItemProps) {
  const isStreamingMessage = streamingMessageId === message.id
  const [thinkingOpen, setThinkingOpen] = useState(true)
  const [openTools, setOpenTools] = useState<Record<string, boolean>>({})

  if (message.role === 'user') {
    return (
      <article className="msg msg-user">
        {message.contextFiles && message.contextFiles.length > 0 && (
          <div className="msg-user-context">
            <span>附上</span>
            {message.contextFiles.map((path) => (
              <button
                type="button"
                key={path}
                className="msg-user-file"
                title={`打开 ${path}`}
                onClick={() => onOpenFile(path)}
              >
                {path}
              </button>
            ))}
          </div>
        )}
        {message.attachments && message.attachments.length > 0 && (
          <div className="msg-user-context msg-user-external">
            <span>授权外部文件</span>
            {message.attachments.map((item) => (
              <span
                key={item.id}
                className="msg-user-file is-static"
                title={`${item.path} · 本次对话只读授权`}
              >
                <Lock size={10} aria-hidden="true" />
                {item.name}
              </span>
            ))}
          </div>
        )}
        <div className="msg-user-bubble">{message.content}</div>
        <div className="msg-user-time num">{formatClock(message.createdAt)}</div>
      </article>
    )
  }

  const hasBody = Boolean(
    message.content ||
      message.error ||
      message.proposals?.length ||
      message.toolActivity?.length ||
      message.contextNotice
  )
  const isWaiting = isStreamingMessage && !hasBody && !message.thinking
  const tools = message.toolActivity ?? []
  const toolDoneCount = tools.filter((item) => item.status === 'done').length
  const usageInfo = formatUsage(message.usage)
  const showFooter = !isStreamingMessage && (message.durationMs != null || usageInfo !== null)
  const thinkingChars = message.thinking?.length ?? 0

  return (
    <article className="msg msg-assistant">
      <header className="msg-assistant-head">
        <span className="msg-avatar" aria-hidden="true">
          WL
        </span>
        <span className="msg-author">WORLDLOOM</span>
        <span className="msg-time num">{formatClock(message.createdAt)}</span>
        {message.aborted && <span className="msg-aborted">已中止</span>}
      </header>

      {message.thinking && (
        <div className={`msg-thinking${isStreamingMessage && !message.content ? ' is-live' : ''}`}>
          <button
            type="button"
            className="msg-thinking-toggle"
            onClick={() => setThinkingOpen((value) => !value)}
            aria-expanded={thinkingOpen}
          >
            {thinkingOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {isStreamingMessage && !message.content ? '正在推演…' : '思考过程'}
            <span className="msg-thinking-meta num">· {thinkingChars} 字</span>
          </button>
          {thinkingOpen && (
            <div className="msg-thinking-body">
              {message.thinking}
              {isStreamingMessage && !message.content && <span className="msg-thinking-caret" aria-hidden="true" />}
            </div>
          )}
        </div>
      )}

      {tools.length > 0 && (
        <div className="msg-tools" aria-label="协作者读取过的内容">
          <div className="msg-tools-head" aria-hidden="true">
            <span className="msg-tools-title">TOOL LOG</span>
            <span className="msg-tools-count num">
              {toolDoneCount}/{tools.length}
            </span>
          </div>
          {tools.map((activity) => {
            const label = activity.label || TOOL_LABEL_FALLBACK[activity.name] || activity.name
            const stateText =
              activity.status === 'running' ? '进行中' : activity.status === 'done' ? '完成' : '失败'
            const expandable = Boolean(activity.args || activity.result)
            const expanded = Boolean(openTools[activity.id])
            const duration = formatDuration(activity.durationMs)
            return (
              <div className={`tool-entry is-${activity.status}`} key={activity.id}>
                <button
                  type="button"
                  className={`tool-row wl-agent-tool is-${activity.status}${expandable ? ' is-expandable' : ''}`}
                  onClick={() => {
                    if (!expandable) return
                    setOpenTools((prev) => ({ ...prev, [activity.id]: !prev[activity.id] }))
                  }}
                  aria-expanded={expandable ? expanded : undefined}
                  disabled={!expandable}
                  title={expandable ? '展开调用参数与结果' : undefined}
                >
                  <span className="tool-icon" aria-hidden="true">
                    {activity.status === 'running' ? (
                      <LoaderCircle size={13} className="is-spin" />
                    ) : activity.status === 'done' ? (
                      <Check size={13} />
                    ) : (
                      <TriangleAlert size={13} />
                    )}
                  </span>
                  <span className="tool-label">{label}</span>
                  {activity.detail && (
                    <span className="tool-detail" title={activity.detail}>
                      {activity.detail}
                    </span>
                  )}
                  {duration && <span className="tool-duration num">{duration}</span>}
                  <span className="tool-state num">{stateText}</span>
                  {expandable && (
                    <span className="tool-caret" aria-hidden="true">
                      {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </span>
                  )}
                </button>
                {expanded && (
                  <div className="tool-expand">
                    {activity.args && (
                      <div className="tool-expand-block">
                        <span className="ef-eyebrow">ARGS</span>
                        <pre>{activity.args}</pre>
                      </div>
                    )}
                    {activity.result && (
                      <div className="tool-expand-block">
                        <span className="ef-eyebrow">RESULT</span>
                        <pre>{activity.result}</pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {isWaiting && (
        <div className="msg-waiting" aria-live="polite">
          <span className="wait-bars" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          正在组织思路
        </div>
      )}

      {message.contextNotice && (
        <div
          className="msg-context-notice"
          role="status"
          title={
            message.contextNotice.reason === 'tool-loop'
              ? '工具调用轮次过多，较早的工具结果/图片已自动移除以腾出上下文'
              : '较早的对话已替换为确定性摘要，以节省上下文'
          }
        >
          <span className="ef-eyebrow">AUTO COMPACT</span>
          {message.contextNotice.reason === 'tool-loop' ? (
            <span>
              工具轮次超出预算：省略 {(message.contextNotice.droppedToolRounds ?? 0)} 轮较早的工具往返
              {(message.contextNotice.droppedImages ?? 0) > 0
                ? `、${message.contextNotice.droppedImages} 张历史图片`
                : ''}
              {(message.contextNotice.droppedTurns ?? 0) > 0
                ? `、${message.contextNotice.droppedTurns} 条较早消息`
                : ''}
              ；输入估算 {formatTokensCompact(message.contextNotice.originalTokens)} →{' '}
              {formatTokensCompact(message.contextNotice.finalTokens ?? 0)} tokens，预算约{' '}
              {formatTokensCompact(message.contextNotice.budgetTokens)}
            </span>
          ) : (
            <span>
              已压缩 {message.contextNotice.trimmedTurns} 条较早消息 · 摘要约 {message.contextNotice.summaryChars} 字 ·
              历史估算 {formatTokensCompact(message.contextNotice.originalTokens)} tokens，本轮输入上限约{' '}
              {formatTokensCompact(message.contextNotice.budgetTokens)}
            </span>
          )}
        </div>
      )}

      {message.content && <div className="msg-content">{message.content}</div>}
      {isStreamingMessage && message.content && <span className="msg-caret" aria-hidden="true" />}

      {message.proposals && message.proposals.length > 0 && (
        <div className="msg-proposals">
          {message.proposals.map((proposal) => (
            <ProposalCard
              key={proposal.id}
              proposal={proposal}
              busy={applyingProposalId === proposal.id}
              onApply={onApplyProposal}
              onDiscard={onDiscardProposal}
            />
          ))}
        </div>
      )}

      {message.error && (
        <div className="notice is-error msg-error" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <span>{message.error}</span>
        </div>
      )}

      {showFooter && (
        <div className="msg-assistant-foot">
          {message.durationMs != null && (
            <span className="msg-duration num" title="本轮耗时">
              {(message.durationMs / 1000).toFixed(1)}s
            </span>
          )}
          {usageInfo && (
            <>
              <span className="msg-usage num" title={usageInfo.title}>
                {usageInfo.text}
              </span>
              {usageInfo.meta && (
                <span className="msg-usage-meta num" title={usageInfo.title}>
                  {usageInfo.meta}
                </span>
              )}
            </>
          )}
        </div>
      )}
    </article>
  )
}

export default AgentPanel
