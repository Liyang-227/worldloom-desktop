import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
  Plus,
  Settings2,
  Square,
  Trash2,
  TriangleAlert,
  X
} from 'lucide-react'
import type { ChatMessage, ChatSession, EditorContextSnapshot, FileProposal } from '@shared/types'
import { formatClock } from '../../lib/format'
import ProposalCard from './ProposalCard'
import './agent.css'

const FILE_PAGE_SIZE = 60
const SELECTION_PREVIEW_LIMIT = 80

/** Fallback labels for tool rows whose backend activity label is missing. */
const TOOL_LABEL_FALLBACK: Record<string, string> = {
  list_files: '查看工作区文件',
  read_file: '读取文件',
  search_project: '搜索工作区',
  find_files: '查找文件',
  get_editor_context: '读取编辑器上下文',
  propose_file: '生成修改提案',
  propose_edit: '局部改写'
}

const tokenFormatter = new Intl.NumberFormat('en-US')

function formatTokenCount(value: number | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return tokenFormatter.format(Math.round(value))
}

function formatUsage(usage: ChatMessage['usage']): { text: string; title: string } | null {
  if (!usage) return null
  const prompt = formatTokenCount(usage.promptTokens)
  const completion = formatTokenCount(usage.completionTokens)
  if (!prompt && !completion) return null
  const parts: string[] = []
  if (prompt) parts.push(`↑${prompt}`)
  if (completion) parts.push(`↓${completion}`)
  return {
    text: `${parts.join(' · ')} tokens`,
    title: `本轮用量：输入 ${prompt ?? '—'} / 输出 ${completion ?? '—'} tokens`
  }
}

interface AgentPanelProps {
  root: string
  modelLabel: string
  hasApiKey: boolean
  activeFile: string | null
  /** Live snapshot of the built-in editor. Optional until App wires it; falls back to activeFile. */
  editorContext?: EditorContextSnapshot | null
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
  onSend: (prompt: string) => void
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

export function AgentPanel({
  root,
  modelLabel,
  hasApiKey,
  activeFile,
  editorContext,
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

  useEffect(() => {
    setDraft('')
    setMenu(null)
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
  const attachedSet = useMemo(() => new Set(contextFiles), [contextFiles])
  const selectableFiltered = useMemo(
    () => filteredFiles.filter((path) => path !== currentPath),
    [filteredFiles, currentPath]
  )
  const pendingFiltered = useMemo(
    () => selectableFiltered.filter((path) => !attachedSet.has(path)),
    [selectableFiltered, attachedSet]
  )

  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [sessions]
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
    onSend(prompt)
    setDraft('')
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
    if (path === currentPath) return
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
    setContextHint(currentPath ? '已清空手动附上的稿件，当前稿件仍会自动附上。' : '已清空附上的稿件。')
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

  return (
    <aside className="agent-panel" aria-label="创作协作者">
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
              {sortedSessions.length === 0 ? (
                <p className="agent-menu-empty">还没有历史对话。发出第一条消息后，对话会自动保存在本机。</p>
              ) : (
                <ul className="history-list">
                  {sortedSessions.map((session) => {
                    const active = session.id === activeSession?.id
                    const count = session.messages.filter((m) => m.role === 'assistant' && m.content).length
                    return (
                      <li key={session.id} className={active ? 'is-active' : ''}>
                        <button
                          type="button"
                          role="menuitem"
                          className="history-item"
                          onClick={() => handleSelectSession(session.id)}
                        >
                          <span className="history-title">{session.title}</span>
                          <span className="history-meta num">
                            {formatClock(session.updatedAt)} · {count} 则回复
                          </span>
                        </button>
                        <button
                          type="button"
                          className="history-delete"
                          aria-label={`删除对话：${session.title}`}
                          title="删除对话"
                          onClick={(event) => {
                            event.stopPropagation()
                            onDeleteSession(session.id)
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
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

      <div className="agent-messages" ref={messagesRef} onScroll={(event) => {
        const el = event.currentTarget
        stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 56
      }}>
        {messages.length === 0 ? (
          <div className="agent-empty">
            <div className="agent-empty-mark" aria-hidden="true">
              <span>//</span>
              <strong>先问，<br />再落笔。</strong>
            </div>
            <p className="agent-empty-copy">
              协作者会先读取项目里的相关稿件，再回答或给出候选修改。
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
            title="选择要交给协作者读取的稿件"
          >
            <FileText size={14} aria-hidden="true" />
            附上稿件{' '}
            <span className="num">{contextFiles.length}</span>
          </button>
          <span
            className={`agent-context-active${currentPath ? ' is-ready' : ''}`}
            title={currentPath ?? undefined}
          >
            {currentPath ? '当前稿件已自动附上' : '未打开稿件'}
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
              协作者会自动感知当前稿件、光标选区与未保存状态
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

        {menu === 'context' && (
          <div className="agent-context-popover" role="dialog" aria-label="选择附上的稿件">
            <div className="context-pop-head">
              <span className="ef-eyebrow">CONTEXT</span>
              <span className="context-pop-count num">
                已附 {contextFiles.length} 篇{currentPath ? ' + 当前稿件' : ''}
              </span>
            </div>
            <div className="context-pop-actions">
              <button
                type="button"
                className="context-bulk"
                title="全选当前筛选出的稿件（不含当前稿件）"
                disabled={pendingFiltered.length === 0}
                onClick={selectAllFiltered}
              >
                全选
              </button>
              <button
                type="button"
                className="context-bulk"
                title="清空要附上的稿件"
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
                    const isAuto = path === currentPath
                    const checked = isAuto || attachedSet.has(path)
                    return (
                      <button
                        type="button"
                        key={path}
                        className={`context-file${checked ? ' is-checked' : ''}${isAuto ? ' is-auto' : ''}`}
                        onClick={() => toggleContext(path)}
                        role="menuitemcheckbox"
                        aria-checked={checked}
                        aria-disabled={isAuto || undefined}
                        title={isAuto ? '当前稿件会自动附上，无需手动选择' : undefined}
                      >
                        <span className="context-check" aria-hidden="true">
                          {checked && <Check size={11} />}
                        </span>
                        <span className="context-file-name">{path}</span>
                        {isAuto && <span className="context-current">当前 · 自动附上</span>}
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
            placeholder={isStreamingHere ? '协作者正在回复…' : '向协作者提问，或描述你想修改的稿件…'}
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
            <kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行
          </span>
          <span>写入前必经你确认</span>
        </div>
      </div>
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
  const [thinkingOpen, setThinkingOpen] = useState(false)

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
        <div className="msg-user-bubble">{message.content}</div>
        <div className="msg-user-time num">{formatClock(message.createdAt)}</div>
      </article>
    )
  }

  const hasBody = Boolean(message.content || message.error || message.proposals?.length || message.toolActivity?.length)
  const isWaiting = isStreamingMessage && !hasBody && !message.thinking
  const tools = message.toolActivity ?? []
  const toolDoneCount = tools.filter((item) => item.status === 'done').length
  const usageInfo = formatUsage(message.usage)
  const showFooter = !isStreamingMessage && (message.durationMs != null || usageInfo !== null)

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

      {(message.thinking || isStreamingMessage) && message.thinking && (
        <div className="msg-thinking">
          <button
            type="button"
            className="msg-thinking-toggle"
            onClick={() => setThinkingOpen((value) => !value)}
            aria-expanded={thinkingOpen}
          >
            {thinkingOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {isStreamingMessage && !message.content ? '正在推演…' : '思考过程'}
          </button>
          {thinkingOpen && <div className="msg-thinking-body">{message.thinking}</div>}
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
            return (
              <div className={`tool-row wl-agent-tool is-${activity.status}`} key={activity.id}>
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
                <span className="tool-state num">{stateText}</span>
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

      {message.content && (
        <div className="msg-content">{message.content}</div>
      )}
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
            <span className="msg-usage num" title={usageInfo.title}>
              {usageInfo.text}
            </span>
          )}
        </div>
      )}
    </article>
  )
}

export default AgentPanel
