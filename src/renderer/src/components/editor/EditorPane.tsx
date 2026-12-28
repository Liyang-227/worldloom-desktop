import { useEffect, useMemo, useRef, useState } from 'react'
import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state'
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder,
  type ViewUpdate
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands'
import { closeSearchPanel, openSearchPanel, search, searchKeymap, searchPanelOpen } from '@codemirror/search'
import { syntaxHighlighting } from '@codemirror/language'
import { AlertTriangle, FileText, Image as ImageIcon, RotateCw } from 'lucide-react'
import { ConflictBar } from './ConflictBar'
import { EditorHeader } from './EditorHeader'
import { EditorToolbar } from './EditorToolbar'
import { EmptyState } from './EmptyState'
import { FileTabs } from './FileTabs'
import { LoadingSkeleton } from './LoadingSkeleton'
import { MarkdownPreview } from './MarkdownPreview'
import {
  editorHighlightStyle,
  editorPhrases,
  editorPlaceholder,
  languageForPath
} from '../../lib/editor/codemirror'
import { formatKeymap, getHeadingLevel, runFormatCommand, type FormatCommand } from '../../lib/editor/format'
import { fileNameOf } from '../../lib/editor/path'
import { isEditableFileName } from '@shared/paths'
import type { EditorContextSnapshot } from '@shared/types'
import type { EditorPaneProps, EditorTab, EditorViewMode } from './types'
import './editor.css'

export type { EditorPaneProps, EditorTab } from './types'

const NARROW_BREAKPOINT = 760

interface SaveFlash {
  path: string
  nonce: number
}

function isInDialog(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return !!target.closest('dialog, [role="dialog"], [aria-modal="true"]')
}

const KIND_TITLES: Record<string, string> = {
  code: '代码 / 配置文本',
  document: 'DOCX 文档',
  pdf: 'PDF 文档',
  image: '图片'
}

/** v0.4：非 Markdown/TXT 格式只读展示（图片直显，文档/PDF/代码提取文本）。 */
function ReadOnlyDocument({ tab }: { tab: EditorTab }) {
  const kind = tab.fileKind ?? 'code'
  const title = KIND_TITLES[kind] ?? '只读文档'
  if (kind === 'image') {
    return (
      <div className="wl-readonly-doc is-image">
        {tab.dataUrl ? (
          <img
            className="wl-readonly-image"
            src={tab.dataUrl}
            alt={`${fileNameOf(tab.path)} 预览`}
            draggable={false}
          />
        ) : (
          <div className="wl-readonly-empty">
            <ImageIcon size={28} strokeWidth={1.4} />
            <span>无法预览这张图片</span>
          </div>
        )}
        <p className="wl-readonly-note">{tab.note ?? '图片仅作只读预览，可拖入对话框让协作者查看。'}</p>
      </div>
    )
  }
  const note =
    tab.note ??
    (kind === 'code'
      ? '代码与配置文件以只读文本打开，不会回写。'
      : '该文档以只读文本提取显示，不会修改原始文件。')
  return (
    <div className="wl-readonly-doc">
      <div className="wl-readonly-banner">
        <FileText size={15} strokeWidth={1.8} aria-hidden="true" />
        <div className="wl-readonly-banner-copy">
          <strong>{title}</strong>
          <span>{note}</span>
        </div>
        {tab.truncated ? <span className="wl-readonly-tag">已截断</span> : null}
      </div>
      <pre className="wl-readonly-text" tabIndex={0} aria-label={`${title}只读内容`}>
        {tab.content || '（未提取到可显示的文字）'}
      </pre>
    </div>
  )
}

/**
 * 稿件编辑面板：
 * - 标签栏 + 文件头 + 格式工具栏 + CodeMirror 6 编辑器 + Markdown 预览 + 空/载入/冲突态；
 * - 每个标签在内存里保留一份 EditorState（撤销历史、选区、滚动都随标签切换保留）；
 * - 文件读写与自动保存全部由上层负责：这里仅通过 onChange / onSave 通知，不直接写盘。
 */
export function EditorPane({
  tabs,
  activePath,
  theme,
  onChange,
  onSave,
  onClose,
  onActivate,
  onResolveConflict,
  onRetrySave,
  onContextChange
}: EditorPaneProps) {
  const [mode, setMode] = useState<EditorViewMode>('edit')
  const [recentSide, setRecentSide] = useState<'edit' | 'preview'>('edit')
  const [wide, setWide] = useState(true)
  const [headingLevel, setHeadingLevel] = useState(0)
  const [flash, setFlash] = useState<SaveFlash | null>(null)

  const activeTab = useMemo(
    () => (activePath ? (tabs.find((tab) => tab.path === activePath) ?? null) : null),
    [tabs, activePath]
  )
  const activeReady = !!activeTab && !activeTab.loading
  const activeContent = activeTab?.content ?? ''
  const editableKind = !activeTab?.fileKind || activeTab.fileKind === 'markdown' || activeTab.fileKind === 'text'
  const readOnly = !!activeTab && (activeTab.readOnly === true || !editableKind)
  const editableReady = activeReady && !readOnly

  // ---- 稳定的回调/最新值转发，避免 effect 捕获旧闭包 ----
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activePathPropRef = useRef(activePath)
  activePathPropRef.current = activePath
  const themeRef = useRef(theme)
  themeRef.current = theme
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const onResolveConflictRef = useRef(onResolveConflict)
  onResolveConflictRef.current = onResolveConflict
  const onContextChangeRef = useRef(onContextChange)
  onContextChangeRef.current = onContextChange
  /** 上一次已上报的上下文快照（序列化后），相同则不再打扰上层 */
  const lastContextKeyRef = useRef<string | null>(null)

  // ---- 编辑器实例与缓存 ----
  const hostRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  /** 每个标签一份 EditorState，切换标签时直接换回 */
  const statesRef = useRef<Map<string, EditorState>>(new Map())
  /** EditorState → 所属路径（用于清理与校验） */
  const pathByStateRef = useRef<WeakMap<EditorState, string>>(new WeakMap())
  /** 本次本地输入已通知给上层、尚未从 props 回流的文档值 */
  const pendingRef = useRef<Map<string, Set<string>>>(new Map())
  /** 上一次从 props 观察到的 content；用来区分“外部改动”和“本地输入后的旧 prop” */
  const baselineRef = useRef<Map<string, string>>(new Map())
  /** 当前真正装载在视图里的标签路径（loading 时为 null） */
  const activePathRef = useRef<string | null>(null)
  const themeCompartmentRef = useRef(new Compartment())
  const headingLevelRef = useRef(0)

  // ---- 模式/响应式 ----
  const modeRef = useRef(mode)
  modeRef.current = mode
  const recentSideRef = useRef(recentSide)
  recentSideRef.current = recentSide
  const wideRef = useRef(wide)
  wideRef.current = wide

  const requestSaveRef = useRef<() => void>(() => {})
  const requestCloseRef = useRef<() => void>(() => {})
  const openFindRef = useRef<() => void>(() => {})
  const editorVisibleRef = useRef(false)

  // ---- 保存反馈：仅对用户主动发起的保存做“已保存”闪烁 ----
  const savingSnapshotRef = useRef<Set<string>>(new Set())
  const saveIntentRef = useRef<string | null>(null)

  const effectiveMode: EditorViewMode = mode === 'split' && !wide ? recentSide : mode
  const showEditor = editableReady && effectiveMode !== 'preview'
  const showPreview = editableReady && effectiveMode !== 'edit'
  const showReadOnly = activeReady && readOnly
  const showSkeleton = !!activeTab && !!activeTab.loading
  const activeFlash =
    flash &&
    activeTab &&
    !readOnly &&
    flash.path === activeTab.path &&
    !activeTab.dirty &&
    !activeTab.saving &&
    !activeTab.loading
      ? flash
      : null
  editorVisibleRef.current = showEditor

  const setViewMode = (next: EditorViewMode): void => {
    modeRef.current = next
    setMode(next)
    if (next === 'edit') {
      recentSideRef.current = 'edit'
      setRecentSide('edit')
    } else if (next === 'preview') {
      recentSideRef.current = 'preview'
      setRecentSide('preview')
    }
  }

  const syncHeading = (state: EditorState): void => {
    const next = getHeadingLevel(state)
    if (next !== headingLevelRef.current) {
      headingLevelRef.current = next
      setHeadingLevel(next)
    }
  }

  const handleUpdate = (path: string, update: ViewUpdate): void => {
    if (!update.docChanged && !update.selectionSet && update.state === update.startState) return
    pathByStateRef.current.set(update.state, path)
    statesRef.current.set(path, update.state)
    if (update.docChanged) {
      let remote = false
      for (const tr of update.transactions) {
        if (tr.annotation(Transaction.remote) === true) {
          remote = true
          break
        }
      }
      if (!remote && activePathRef.current === path) {
        const value = update.state.doc.toString()
        let pending = pendingRef.current.get(path)
        if (!pending) {
          pending = new Set<string>()
          pendingRef.current.set(path, pending)
        }
        if (pending.size > 64) pending.clear()
        pending.add(value)
        onChangeRef.current(path, value)
      }
    }
    if (activePathRef.current === path && (update.docChanged || update.selectionSet)) {
      syncHeading(update.state)
      emitContext(update.state)
    }
  }

  // ---- 上下文快照：当前稿件 / 脏标记 / 选区原文 / 光标行列 / 打开列表 ----
  const emitContext = (stateOverride?: EditorState | null): void => {
    const callback = onContextChangeRef.current
    if (!callback) {
      lastContextKeyRef.current = null
      return
    }
    const path = activePathPropRef.current
    const list = tabsRef.current
    const openPaths = list
      .filter((tab) => !tab.readOnly && isEditableFileName(tab.path))
      .map((tab) => tab.path)
    let snapshot: EditorContextSnapshot
    if (!path) {
      snapshot = { activePath: null, dirty: false, selectionText: '', cursorLine: 1, cursorColumn: 1, openPaths }
    } else {
      const tab = list.find((item) => item.path === path) ?? null
      if (!tab || tab.readOnly || !isEditableFileName(tab.path)) {
        // Images, DOCX, PDF and code are read-only: they are never reported as the live manuscript
        // snapshot (their content reaches the agent through explicit context files / attachments).
        const snapshotWithoutEditor: EditorContextSnapshot = {
          activePath: null,
          dirty: false,
          selectionText: '',
          cursorLine: 1,
          cursorColumn: 1,
          openPaths
        }
        const key = JSON.stringify(snapshotWithoutEditor)
        if (lastContextKeyRef.current === key) return
        lastContextKeyRef.current = key
        callback(snapshotWithoutEditor)
        return
      }
      const dirty = !!tab?.dirty
      let state: EditorState | null = null
      if (tab && !tab.loading) {
        const view = viewRef.current
        const viewIsCurrent = !!view && activePathRef.current === path
        const candidate = stateOverride ?? (viewIsCurrent ? view.state : null) ?? statesRef.current.get(path) ?? null
        // 只采用确实属于这份稿件的状态；视图里若是别的标签，以缓存为准
        if (candidate && (stateOverride === candidate || pathByStateRef.current.get(candidate) === path)) {
          state = candidate
        }
      }
      if (state) {
        const selection = state.selection.main
        const head = Math.min(state.doc.length, Math.max(0, selection.head))
        const line = state.doc.lineAt(head)
        snapshot = {
          activePath: path,
          dirty,
          selectionText: selection.empty ? '' : state.sliceDoc(selection.from, selection.to),
          cursorLine: line.number,
          cursorColumn: head - line.from + 1,
          openPaths
        }
      } else {
        snapshot = { activePath: path, dirty, selectionText: '', cursorLine: 1, cursorColumn: 1, openPaths }
      }
    }
    const key = JSON.stringify(snapshot)
    if (lastContextKeyRef.current === key) return
    lastContextKeyRef.current = key
    callback(snapshot)
  }

  const createState = (path: string, content: string): EditorState => {
    const isDark = themeRef.current === 'dark'
    const state = EditorState.create({
      doc: content,
      extensions: [
        EditorState.phrases.of(editorPhrases),
        EditorState.tabSize.of(2),
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        search({ top: true }),
        placeholder(editorPlaceholder),
        EditorView.lineWrapping,
        syntaxHighlighting(editorHighlightStyle),
        languageForPath(path),
        themeCompartmentRef.current.of(EditorView.darkTheme.of(isDark)),
        Prec.high(
          keymap.of([
            ...formatKeymap,
            {
              key: 'Mod-f',
              run: (view) => {
                openSearchPanel(view)
                return true
              },
              preventDefault: true
            }
          ])
        ),
        keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
        EditorView.updateListener.of((update) => handleUpdate(path, update)),
        EditorView.contentAttributes.of({
          'aria-label': `稿件内容：${fileNameOf(path)}`,
          spellcheck: 'false',
          autocapitalize: 'off',
          autocorrect: 'off'
        })
      ]
    })
    pathByStateRef.current.set(state, path)
    return state
  }

  const replaceViewDoc = (view: EditorView, incoming: string): void => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: incoming },
      // 外部替换（Agent 提案、磁盘重载）单独成为一个撤销步骤，不和本地输入合并，
      // 这样撤销替换时不会连带丢掉替换前的本地改动。
      annotations: [Transaction.remote.of(true), isolateHistory.of('full')]
    })
  }

  /**
   * 把 props 里的 content 与当前视图对齐：
   * - 一致：记录基线并清掉待回流值；
   * - 命中待回流值（上层回显本地输入，但用户又往前敲了）：只更新基线；
   * - 与基线相同（旧 prop 造成的重渲染）：不动，避免光标/文档被拉回；
   * - 其余：外部改动（Agent 应用提案、磁盘重载等）→ 整文档替换，保留撤销历史。
   */
  const syncViewWithTab = (path: string, tab: EditorTab, view: EditorView): void => {
    if (tab.loading) return
    const current = view.state.doc.toString()
    const incoming = tab.content
    const pending = pendingRef.current.get(path)
    const baseline = baselineRef.current.get(path)

    if (incoming === current) {
      baselineRef.current.set(path, incoming)
      pending?.clear()
      return
    }
    if (pending && pending.has(incoming)) {
      pending.delete(incoming)
      baselineRef.current.set(path, incoming)
      return
    }
    if (baseline === undefined) {
      baselineRef.current.set(path, incoming)
      pending?.clear()
      if (incoming !== current) replaceViewDoc(view, incoming)
      return
    }
    if (incoming === baseline) return
    pending?.clear()
    baselineRef.current.set(path, incoming)
    replaceViewDoc(view, incoming)
  }

  const requestSave = (): void => {
    const path = activePathRef.current
    if (!path) return
    const tab = tabsRef.current.find((item) => item.path === path)
    if (!tab || tab.readOnly || tab.loading || tab.saving || !tab.dirty || tab.conflict) return
    saveIntentRef.current = path
    onSaveRef.current(path)
  }

  const openFind = (): void => {
    const view = viewRef.current
    if (!view) return
    const current = activePathPropRef.current
      ? tabsRef.current.find((item) => item.path === activePathPropRef.current)
      : null
    if (!current || current.readOnly || (current.fileKind && current.fileKind !== 'markdown' && current.fileKind !== 'text')) return
    const currentMode = modeRef.current === 'split' && !wideRef.current ? recentSideRef.current : modeRef.current
    if (currentMode === 'preview') {
      if (wideRef.current) {
        setViewMode('split')
        recentSideRef.current = 'edit'
        setRecentSide('edit')
      } else {
        setViewMode('edit')
      }
    }
    window.requestAnimationFrame(() => {
      const target = viewRef.current
      if (!target) return
      target.requestMeasure()
      target.focus()
      openSearchPanel(target)
    })
  }

  const handleCommand = (command: FormatCommand): void => {
    const view = viewRef.current
    if (!view) return
    if (!editorVisibleRef.current) return
    runFormatCommand(view, command)
  }

  requestSaveRef.current = requestSave
  requestCloseRef.current = () => {
    const path = activePathPropRef.current
    if (path) onCloseRef.current(path)
  }
  openFindRef.current = openFind

  // ---- 生命周期：每个挂载只创建一次 EditorView；StrictMode 二次挂载也安全 ----
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const view = new EditorView({
      state: EditorState.create({ doc: '', extensions: [EditorState.phrases.of(editorPhrases)] }),
      parent: host
    })
    viewRef.current = view
    // CodeMirror 的查找面板只在 keyup/change 时提交查询；输入法选词、粘贴等只触发 input 事件，
    // 这里补发一次 keyup，让面板立刻刷新匹配（面板自身的提交逻辑会忽略多余事件）。
    const onPanelInput = (event: Event): void => {
      const target = event.target
      if (!(target instanceof HTMLInputElement)) return
      if (target.name !== 'search' && target.name !== 'replace') return
      if (!target.closest('.cm-search')) return
      target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true }))
    }
    view.dom.addEventListener('input', onPanelInput)
    return () => {
      view.dom.removeEventListener('input', onPanelInput)
      const path = activePathRef.current
      if (path && pathByStateRef.current.get(view.state) === path) {
        statesRef.current.set(path, view.state)
      }
      if (viewRef.current === view) viewRef.current = null
      view.destroy()
    }
  }, [])

  // ---- 切换当前标签 / 载入完成：换入缓存的 EditorState ----
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const path = activePath
    const tab = path ? (tabsRef.current.find((item) => item.path === path) ?? null) : null
    if (!path || !tab || tab.loading || tab.readOnly || !isEditableFileName(tab.path)) {
      activePathRef.current = null
      return
    }
    const isDark = themeRef.current === 'dark'
    let state = statesRef.current.get(path)
    if (!state) {
      state = createState(path, tab.content)
      baselineRef.current.set(path, tab.content)
      pendingRef.current.delete(path)
    } else if (state.facet(EditorView.darkTheme) !== isDark) {
      state = state.update({
        effects: themeCompartmentRef.current.reconfigure(EditorView.darkTheme.of(isDark))
      }).state
    }
    statesRef.current.set(path, state)
    pathByStateRef.current.set(state, path)
    activePathRef.current = path
    if (view.state !== state) view.setState(state)
    syncHeading(view.state)
    syncViewWithTab(path, tab, view)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, activeReady])

  // ---- 外部 content 变化对齐（本地输入引发的 prop 回流在这里被识别并跳过） ----
  useEffect(() => {
    const view = viewRef.current
    const path = activePath
    if (!view || !path || !activeReady) return
    const tab = tabsRef.current.find((item) => item.path === path)
    if (!tab || tab.readOnly) return
    syncViewWithTab(path, tab, view)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, activeContent, activeReady])

  // ---- 上下文上报：切换稿件、打开/关闭标签、脏标记变化（保存/外部改动）时重新计算 ----
  useEffect(() => {
    emitContext()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, tabs])

  // 上层开始（或重新）订阅上下文时，立即补发一次当前快照
  useEffect(() => {
    emitContext()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onContextChange])

  // ---- 主题切换：用 Compartment 重配 darkTheme ----
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const isDark = theme === 'dark'
    if (view.state.facet(EditorView.darkTheme) !== isDark) {
      view.dispatch({
        effects: themeCompartmentRef.current.reconfigure(EditorView.darkTheme.of(isDark))
      })
      const path = activePathRef.current
      if (path && pathByStateRef.current.get(view.state) === path) {
        statesRef.current.set(path, view.state)
      }
    }
  }, [theme])

  // ---- 容器宽度：窄于 760px 时 split 自动退化为最近使用的一侧 ----
  useEffect(() => {
    const element = bodyRef.current
    if (!element) return
    const apply = (width: number): void => {
      const next = width >= NARROW_BREAKPOINT
      if (next !== wideRef.current) {
        wideRef.current = next
        setWide(next)
      }
    }
    const initial = element.getBoundingClientRect().width
    if (initial > 0) apply(initial)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width
        if (width > 0) apply(width)
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // ---- 编辑器从隐藏（预览/骨架）重新显示后重新测量 ----
  useEffect(() => {
    if (!showEditor) return
    const frame = window.requestAnimationFrame(() => {
      viewRef.current?.requestMeasure()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [showEditor, effectiveMode, wide])

  // ---- 标签关闭后清掉缓存，避免再次打开同名文件时沿用旧状态 ----
  const tabPathKey = tabs.map((tab) => tab.path).join('\u0000')
  useEffect(() => {
    const openPaths = new Set(tabsRef.current.map((tab) => tab.path))
    for (const path of Array.from(statesRef.current.keys())) {
      if (!openPaths.has(path)) {
        statesRef.current.delete(path)
        pendingRef.current.delete(path)
        baselineRef.current.delete(path)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabPathKey])

  // ---- 载入中标记：清掉基线，读取完成后强制对齐磁盘内容（保留撤销历史） ----
  useEffect(() => {
    for (const tab of tabs) {
      if (tab.loading) baselineRef.current.delete(tab.path)
    }
  }, [tabs])

  // ---- 保存完成反馈：saving true→false 且 dirty 清空、无冲突 ----
  useEffect(() => {
    const previous = savingSnapshotRef.current
    const next = new Set<string>()
    let finished: string | null = null
    for (const tab of tabs) {
      if (tab.saving) next.add(tab.path)
      if (
        previous.has(tab.path) &&
        !tab.saving &&
        !tab.dirty &&
        !tab.conflict &&
        !tab.loading &&
        saveIntentRef.current === tab.path
      ) {
        finished = tab.path
      }
    }
    savingSnapshotRef.current = next
    if (finished) {
      saveIntentRef.current = null
      setFlash({ path: finished, nonce: Date.now() + Math.random() })
    }
  }, [tabs])

  useEffect(() => {
    if (!flash) return
    const timer = window.setTimeout(() => {
      setFlash((current) => (current && current.nonce === flash.nonce ? null : current))
    }, 1800)
    return () => window.clearTimeout(timer)
  }, [flash])

  // ---- 全局快捷键：Ctrl/Cmd+S 保存、Ctrl/Cmd+W 关闭、Ctrl/Cmd+F 查找、Esc 关查找 ----
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        const view = viewRef.current
        if (view && searchPanelOpen(view.state)) {
          closeSearchPanel(view)
          if (editorVisibleRef.current) view.focus()
        }
        return
      }
      const mod = event.ctrlKey || event.metaKey
      if (!mod || event.altKey) return
      if (isInDialog(event.target)) return
      const lower = event.key.toLowerCase()
      if (lower === 's' && !event.shiftKey) {
        event.preventDefault()
        requestSaveRef.current()
        return
      }
      if (lower === 'w' && !event.shiftKey) {
        event.preventDefault()
        requestCloseRef.current()
        return
      }
      if (lower === 'f' && !event.shiftKey) {
        const view = viewRef.current
        if (!view) return
        if (event.target instanceof Node && view.dom.contains(event.target)) return
        event.preventDefault()
        openFindRef.current()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  return (
    <section className="wl-editor-pane" data-theme={theme} aria-label="稿件编辑">
      {tabs.length > 0 ? (
        <FileTabs tabs={tabs} activePath={activePath} onActivate={onActivate} onClose={onClose} />
      ) : null}

      {activeTab ? (
        <EditorHeader
          tab={activeTab}
          effectiveMode={effectiveMode}
          wide={wide}
          flash={activeFlash}
          onModeChange={setViewMode}
          onSave={requestSave}
        />
      ) : null}

      {activeTab && activeTab.conflict && !activeTab.loading && activePath ? (
        <ConflictBar
          path={activePath}
          canResolve={typeof onResolveConflict === 'function'}
          onResolve={(path, action) => onResolveConflictRef.current?.(path, action)}
        />
      ) : null}

      {activeTab && activeTab.saveError && !activeTab.loading ? (
        <div className="wl-save-error" role="alert">
          <AlertTriangle size={16} strokeWidth={1.9} aria-hidden="true" />
          <div className="wl-save-error-copy">
            <strong>保存失败，改动仍暂存在内存中</strong>
            <span>
              {activeTab.saveError} · 已暂停自动重试。请先释放磁盘空间或检查文件占用，再点击“重试保存”；继续编辑也会重新尝试。
            </span>
          </div>
          {onRetrySave ? (
            <button
              type="button"
              className="wl-save-error-retry"
              onClick={() => onRetrySave(activeTab.path)}
              title="立即重新尝试写入磁盘（不会丢失当前编辑）"
            >
              <RotateCw size={13} strokeWidth={2} aria-hidden="true" />
              <span>重试保存</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {showEditor ? (
        <EditorToolbar headingLevel={headingLevel} onCommand={handleCommand} onFind={openFind} />
      ) : null}

      <div
        className="wl-editor-body"
        ref={bodyRef}
        data-mode={showReadOnly ? 'readonly' : effectiveMode}
        data-wide={wide ? 'true' : 'false'}
      >
        <div
          className="wl-editor-stage"
          data-hidden={!showEditor ? 'true' : undefined}
          aria-hidden={!showEditor ? true : undefined}
        >
          <div className="wl-editor-host" ref={hostRef} />
        </div>

        {showPreview ? (
          <div className="wl-preview-stage" data-split={effectiveMode === 'split' ? 'true' : undefined}>
            <MarkdownPreview source={activeContent} />
          </div>
        ) : null}

        {showReadOnly && activeTab ? <ReadOnlyDocument tab={activeTab} /> : null}

        {showSkeleton ? <LoadingSkeleton /> : null}
        {!activeTab ? <EmptyState /> : null}
      </div>
    </section>
  )
}

export default EditorPane
