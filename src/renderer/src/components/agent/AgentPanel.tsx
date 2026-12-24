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
import type { ChatMessage, ChatSession, FileProposal } from '@shared/types'
import { formatClock } from '../../lib/format'
import ProposalCard from './ProposalCard'
import './agent.css'

const MAX_CONTEXT_FILES = 6

interface AgentPanelProps {
  root: string
  modelLabel: string
  hasApiKey: boolean
  activeFile: string | null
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
  const [contextHint, setContextHint] = useState('')
  const messages = activeSession?.messages ?? []
  const messagesRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const activeSessionKey = activeSession?.id ?? 'draft'
  const isStreamingHere = Boolean(streaming && activeSession && streaming.sessionId === activeSession.id)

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
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null)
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
    const list = query
      ? projectFiles.filter((path) => path.toLowerCase().includes(query))
      : projectFiles
    return list.slice(0, 80)
  }, [fileFilter, projectFiles])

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
    setContextHint('')
    if (contextFiles.includes(path)) {
      onSetContext(contextFiles.filter((item) => item !== path))
      return
    }
    if (contextFiles.length >= MAX_CONTEXT_FILES) {
      setContextHint(`最多附带 ${MAX_CONTEXT_FILES} 篇稿件，请先移除一篇。`)
      return
    }
    onSetContext([...contextFiles, path])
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
            title="新对话"
            aria-label="新对话"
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
            onClick={() => {
              setMenu(menu === 'context' ? null : 'context')
              setFileFilter('')
            }}
            disabled={projectFiles.length === 0}
            title="选择要交给协作者读取的稿件"
          >
            <FileText size={14} aria-hidden="true" />
            附上稿件
            <span className="num">
              {contextFiles.length}/{MAX_CONTEXT_FILES}
            </span>
          </button>
          <span className="agent-context-active" title={activeFile ?? undefined}>
            {activeFile ? '当前稿件已自动附上' : '未打开稿件'}
          </span>
        </div>

        {contextFiles.length > 0 && (
          <div className="agent-chips" aria-label="已附上的稿件">
            {contextFiles.map((path) => (
              <span className={`agent-chip ef-cut${path === activeFile ? ' is-current' : ''}`} key={path}>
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
              <span className="context-pop-hint">可多选，最多 {MAX_CONTEXT_FILES} 篇</span>
            </div>
            <input
              type="search"
              className="field context-pop-search"
              placeholder="筛选稿件…"
              value={fileFilter}
              onChange={(event) => setFileFilter(event.target.value)}
              aria-label="筛选稿件"
            />
            {contextHint && (
              <div className="context-pop-hint is-warn" role="status">
                {contextHint}
              </div>
            )}
            <div className="context-pop-list">
              {filteredFiles.length === 0 ? (
                <p className="agent-menu-empty">
                  {projectFiles.length === 0 ? '创作空间里还没有可读取的稿件。' : '没有匹配的稿件。'}
                </p>
              ) : (
                filteredFiles.map((path) => {
                  const checked = contextFiles.includes(path)
                  return (
                    <button
                      type="button"
                      key={path}
                      className={`context-file${checked ? ' is-checked' : ''}`}
                      onClick={() => toggleContext(path)}
                      role="menuitemcheckbox"
                      aria-checked={checked}
                    >
                      <span className="context-check" aria-hidden="true">
                        {checked && <Check size={11} />}
                      </span>
                      <span className="context-file-name">{path}</span>
                      {path === activeFile && <span className="context-current">当前</span>}
                    </button>
                  )
                })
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

  return (
    <article className="msg msg-assistant">
      <header className="msg-assistant-head">
        <span className="msg-avatar" aria-hidden="true">
          WL
        </span>
        <span className="msg-author">WORLDLOOM</span>
        <span className="msg-time num">{formatClock(message.createdAt)}</span>
        {message.durationMs != null && !isStreamingMessage && (
          <span className="msg-duration num">{(message.durationMs / 1000).toFixed(1)}s</span>
        )}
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

      {message.toolActivity && message.toolActivity.length > 0 && (
        <div className="msg-tools" aria-label="协作者读取过的内容">
          {message.toolActivity.map((activity) => (
            <div className={`tool-row is-${activity.status}`} key={activity.id}>
              <span className="tool-icon" aria-hidden="true">
                {activity.status === 'running' ? (
                  <LoaderCircle size={13} className="is-spin" />
                ) : activity.status === 'done' ? (
                  <Check size={13} />
                ) : (
                  <TriangleAlert size={13} />
                )}
              </span>
              <span className="tool-label">{activity.label}</span>
              {activity.detail && <span className="tool-detail">{activity.detail}</span>}
            </div>
          ))}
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
    </article>
  )
}

export default AgentPanel
