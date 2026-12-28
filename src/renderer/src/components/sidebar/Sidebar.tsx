import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  Clock3,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type { ProjectInfo, SearchHit, TreeNode } from '@shared/types'
import { basename, dirname, normalizeMarkdownName, sanitizeNewName } from '@shared/paths'
import { formatCount, truncatePath } from '../../lib/format'
import { errorMessage } from '../../lib/errors'
import { ConfirmDialog, PromptDialog } from '../common/Modal'
import { MoveDialog } from './MoveDialog'
import './sidebar.css'

export type SidebarSortMode = 'name' | 'mtime'

export interface SidebarProps {
  info: ProjectInfo
  tree: TreeNode[]
  activePath: string | null
  dirtyPaths: ReadonlySet<string>
  searchInputRef?: RefObject<HTMLInputElement | null>
  /** 由命令面板触发的「新建」请求；nonce 变化时打开对应对话框。 */
  createRequest?: { type: 'file' | 'folder'; parentPath: string; nonce: number } | null
  onOpenFile: (path: string) => void
  onOpenFolder: () => void
  onRefresh: () => void
  onCreate: (parentPath: string, type: 'file' | 'folder', name: string) => Promise<void>
  onRename: (path: string, newName: string) => Promise<void>
  onDelete: (path: string) => Promise<void>
  /**
   * v0.3：把稿件或文件夹移动到目标目录（'' 表示项目根目录）。
   * 不传时不显示任何移动入口（拖拽、右键「移动到…」），保持旧行为。
   */
  onMove?: (path: string, targetDir: string) => Promise<void> | void
}

interface ContextMenuState {
  x: number
  y: number
  node: TreeNode
}

interface EntryDialogState {
  type: 'file' | 'folder'
  parentPath: string
}

interface DragInfo {
  path: string
  name: string
}

const SORT_STORAGE_KEY = 'wl.sidebar.sort'
/** 搜索结果分页展示：一次最多渲染这么多条，其余由「显示全部」展开。 */
const SEARCH_PAGE_SIZE = 60
/** 拖拽时写入 DataTransfer 的自定义类型，避免与外部纯文本拖拽混淆。 */
const DRAG_MIME = 'application/x-worldloom-path'
/** 拖到项目根目录时的界面状态标记（'' 本身是合法目标，需要单独的悬停哨兵）。 */
const ROOT_DROP = '\u0000root'

const SORT_LABELS: Record<SidebarSortMode, string> = { name: '名称', mtime: '最近修改' }
/** 按中文习惯排序：数字按大小（第2章 < 第10章），忽略大小写。 */
const sortCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function readSortMode(): SidebarSortMode {
  try {
    const stored = window.localStorage.getItem(SORT_STORAGE_KEY)
    if (stored === 'mtime' || stored === 'name') return stored
  } catch {
    /* 本地存储在受限环境里可能不可用，回退到名称排序 */
  }
  return 'name'
}

function persistSortMode(mode: SidebarSortMode): void {
  try {
    window.localStorage.setItem(SORT_STORAGE_KEY, mode)
  } catch {
    /* 忽略持久化失败 */
  }
}

function modifiedAt(node: TreeNode): number {
  return typeof node.mtime === 'number' && Number.isFinite(node.mtime) ? node.mtime : Number.NEGATIVE_INFINITY
}

/**
 * 文件夹始终排在文件前；「名称」用中文数字感知排序，
 * 「最近修改」按 mtime 从新到旧（缺少 mtime 的条目排在同类的最后，再按名称）。
 */
function compareTreeNodes(a: TreeNode, b: TreeNode, mode: SidebarSortMode): number {
  if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
  if (mode === 'mtime') {
    const left = modifiedAt(a)
    const right = modifiedAt(b)
    if (left !== right) return left > right ? -1 : 1
  }
  return sortCollator.compare(a.name, b.name)
}

/** 深拷贝一份树并按当前规则排序（只克隆有子节点的文件夹，其余节点复用）。 */
function sortTree(nodes: TreeNode[], mode: SidebarSortMode): TreeNode[] {
  const next = nodes.map((node) =>
    node.children ? { ...node, children: sortTree(node.children, mode) } : node
  )
  next.sort((a, b) => compareTreeNodes(a, b, mode))
  return next
}

function collectFolderPaths(nodes: TreeNode[]): string[] {
  const result: string[] = []
  const walk = (items: TreeNode[]) => {
    for (const node of items) {
      if (node.type === 'folder') {
        result.push(node.path)
        if (node.children) walk(node.children)
      }
    }
  }
  walk(nodes)
  return result
}

function collectFilePaths(nodes: TreeNode[]): string[] {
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

function searchTree(nodes: TreeNode[], query: string): boolean {
  const q = query.toLowerCase()
  const walk = (items: TreeNode[]): boolean =>
    items.some((node) => {
      if (node.name.toLowerCase().includes(q)) return true
      return node.type === 'folder' && node.children ? walk(node.children) : false
    })
  return walk(nodes)
}

function fullPath(root: string, relative: string): string {
  const base = root.replace(/[\\/]+$/, '')
  if (!relative) return base
  return `${base}\\${relative.replace(/\//g, '\\')}`
}

export function Sidebar({
  info,
  tree,
  activePath,
  dirtyPaths,
  searchInputRef,
  createRequest,
  onOpenFile,
  onOpenFolder,
  onRefresh,
  onCreate,
  onRename,
  onDelete,
  onMove
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selectedDir, setSelectedDir] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [menu, setMenu] = useState<ContextMenuState | null>(null)
  const [entryDialog, setEntryDialog] = useState<EntryDialogState | null>(null)
  const [renameNode, setRenameNode] = useState<TreeNode | null>(null)
  const [deleteNode, setDeleteNode] = useState<TreeNode | null>(null)
  const [sortMode, setSortMode] = useState<SidebarSortMode>(() => readSortMode())
  const [visibleResults, setVisibleResults] = useState(SEARCH_PAGE_SIZE)
  const [moveNode, setMoveNode] = useState<TreeNode | null>(null)
  const [dragInfo, setDragInfo] = useState<DragInfo | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [moveError, setMoveError] = useState('')
  const localSearchRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const dragInfoRef = useRef<DragInfo | null>(null)
  const sortedTree = useMemo(() => sortTree(tree, sortMode), [tree, sortMode])
  const folderPaths = useMemo(() => collectFolderPaths(sortedTree), [sortedTree])
  const filePaths = useMemo(() => collectFilePaths(sortedTree), [sortedTree])
  const canMove = typeof onMove === 'function'
  const projectWords = useMemo(() => {
    // Word totals come from the main process via info.stats; this local count is
    // only used to colour the search results, so no extra work is needed here.
    return info.stats.words
  }, [info.stats.words])

  useEffect(() => {
    setExpanded(new Set(collectFolderPaths(tree)))
    setSelectedDir('')
    setQuery('')
    setResults(null)
    setMenu(null)
    setEntryDialog(null)
    setRenameNode(null)
    setDeleteNode(null)
    setMoveNode(null)
    setDragInfo(null)
    dragInfoRef.current = null
    setDropTarget(null)
    setMoveError('')
    setVisibleResults(SEARCH_PAGE_SIZE)
    // Only reset navigation state when the workspace root changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.root])

  // 移动失败提示：8 秒后自动消退；拖拽进行中不计时，避免提示条在拖拽途中消失把条目顶走
  useEffect(() => {
    if (!moveError || dragInfo) return
    const timer = window.setTimeout(() => setMoveError(''), 8000)
    return () => window.clearTimeout(timer)
  }, [moveError, dragInfo])

  useEffect(() => {
    if (!createRequest) return
    setEntryDialog({ type: createRequest.type, parentPath: createRequest.parentPath })
    if (createRequest.parentPath) {
      setSelectedDir(createRequest.parentPath)
      setExpanded((previous) => new Set(previous).add(createRequest.parentPath))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createRequest?.nonce])

  useEffect(() => {
    if (selectedDir && !folderPaths.includes(selectedDir)) setSelectedDir('')
  }, [folderPaths, selectedDir])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(event.target as Node)) return
      close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  useEffect(() => {
    const text = query.trim()
    if (!text) {
      setResults(null)
      setSearching(false)
      setSearchError('')
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(async () => {
      try {
        const hits = await window.worldloom.files.search(info.root, text)
        if (!cancelled) {
          setResults(hits)
          setSearchError('')
        }
      } catch (cause) {
        if (!cancelled) {
          setResults([])
          setSearchError(errorMessage(cause, '搜索没有完成，请稍后重试。'))
        }
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 240)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, info.root, tree])

  // 搜索词变化时回到第一页结果
  useEffect(() => {
    setVisibleResults(SEARCH_PAGE_SIZE)
  }, [query])

  // 正在「移动到…」的对象已被删除或移走（例如外部刷新）时关闭对话框
  useEffect(() => {
    if (!moveNode) return
    if (!folderPaths.includes(moveNode.path) && !filePaths.includes(moveNode.path)) {
      setMoveNode(null)
    }
  }, [folderPaths, filePaths, moveNode])

  const toggleFolder = (path: string) => {
    setSelectedDir(path)
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  // ---- 排序 / 展开 / 折叠 ----
  const allFoldersExpanded = folderPaths.length > 0 && folderPaths.every((path) => expanded.has(path))
  const anyFolderExpanded = folderPaths.some((path) => expanded.has(path))

  const toggleSortMode = () => {
    const next: SidebarSortMode = sortMode === 'name' ? 'mtime' : 'name'
    persistSortMode(next)
    setSortMode(next)
  }

  const expandAllFolders = () => setExpanded(new Set(folderPaths))
  const collapseAllFolders = () => setExpanded(new Set())

  // ---- 移动（拖拽 + 右键「移动到…」共用同一条路径） ----
  const setDrag = (next: DragInfo | null) => {
    dragInfoRef.current = next
    setDragInfo(next)
  }

  const clearDrag = () => {
    setDrag(null)
    setDropTarget(null)
  }

  /** 目标是否合法：不能是自身、自己的子文件夹或当前所在目录；目标必须存在（或为根目录）。 */
  const isValidMoveTarget = (sourcePath: string, targetDir: string): boolean => {
    if (!canMove) return false
    if (!folderPaths.includes(sourcePath) && !filePaths.includes(sourcePath)) return false
    if (targetDir === dirname(sourcePath) || targetDir === sourcePath) return false
    if (sourcePath && targetDir.startsWith(`${sourcePath}/`)) return false
    if (targetDir !== '' && !folderPaths.includes(targetDir)) return false
    return true
  }

  const remapMovedPath = (path: string, sourcePath: string, newPath: string): string =>
    path === sourcePath ? newPath : path.startsWith(`${sourcePath}/`) ? `${newPath}${path.slice(sourcePath.length)}` : path

  /** 移动成功后先在本地迁移展开状态与“新建位置”，不等上层重新下发整棵树（App 的刷新随后会覆盖成一致结果）。 */
  const applyMoveToLocalState = (sourcePath: string, targetDir: string) => {
    const newPath = targetDir ? `${targetDir}/${basename(sourcePath)}` : basename(sourcePath)
    setExpanded((previous) => {
      const next = new Set<string>()
      let changed = false
      for (const path of previous) {
        const mapped = remapMovedPath(path, sourcePath, newPath)
        if (mapped !== path) changed = true
        next.add(mapped)
      }
      if (targetDir && !next.has(targetDir)) {
        next.add(targetDir)
        changed = true
      }
      return changed ? next : previous
    })
    setSelectedDir((previous) => {
      if (!previous) return previous
      return remapMovedPath(previous, sourcePath, newPath)
    })
  }

  const handleMove = async (path: string, targetDir: string): Promise<void> => {
    const mover = onMove
    if (!mover) return
    if (!isValidMoveTarget(path, targetDir)) throw new Error('这个位置不能作为移动目标，请重新选择。')
    setMoveError('')
    setDropTarget(null)
    await mover(path, targetDir)
    applyMoveToLocalState(path, targetDir)
  }

  const reportMoveError = (cause: unknown) => {
    setMoveError(errorMessage(cause, '移动没有完成，请稍后重试。'))
  }

  const handleRowDragStart = (event: ReactDragEvent<HTMLDivElement>, node: TreeNode) => {
    if (!canMove) return
    // 注意：不要在这里清掉 moveError。上方提示条一旦消失，文件树会整体上移，
    // 拖拽中的指针就会落到别的条目上。失败提示留到下一次成功移动或自动消退。
    setDrag({ path: node.path, name: node.name })
    try {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(DRAG_MIME, node.path)
      // 某些环境（合成事件、测试）只认 text/plain，额外写一份便于兜底
      event.dataTransfer.setData('text/plain', node.path)
    } catch {
      /* DataTransfer 在个别环境下不可写，拖拽状态仍由组件状态兜底 */
    }
  }

  const handleRowDragEnd = () => {
    clearDrag()
  }

  const handleFolderDragOver = (event: ReactDragEvent<HTMLDivElement>, node: TreeNode) => {
    const info = dragInfoRef.current
    if (!info) return
    // 文件夹行始终截住事件：落在无效的文件夹（自身、子目录、当前父目录）上不应该冒泡成“移动到根目录”
    event.stopPropagation()
    if (!isValidMoveTarget(info.path, node.path)) {
      setDropTarget((previous) => (previous === node.path ? null : previous))
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropTarget((previous) => (previous === node.path ? previous : node.path))
  }

  const handleFolderDragLeave = (event: ReactDragEvent<HTMLDivElement>, node: TreeNode) => {
    const next = event.relatedTarget as Node | null
    if (next && event.currentTarget.contains(next)) return
    setDropTarget((previous) => (previous === node.path ? null : previous))
  }

  const readDraggedSource = (event: ReactDragEvent): string => {
    let raw = ''
    try {
      raw = event.dataTransfer.getData(DRAG_MIME) || event.dataTransfer.getData('text/plain')
    } catch {
      raw = ''
    }
    const source = raw || dragInfoRef.current?.path || ''
    if (!source) return ''
    if (!folderPaths.includes(source) && !filePaths.includes(source)) return ''
    return source
  }

  const handleFolderDrop = (event: ReactDragEvent<HTMLDivElement>, node: TreeNode) => {
    const info = dragInfoRef.current
    if (!info) return
    event.stopPropagation()
    const source = readDraggedSource(event)
    clearDrag()
    if (!source || !isValidMoveTarget(source, node.path)) return
    event.preventDefault()
    void handleMove(source, node.path).catch(reportMoveError)
  }

  const handleRootDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    const info = dragInfoRef.current
    if (!info) return
    if (!isValidMoveTarget(info.path, '')) {
      setDropTarget((previous) => (previous === ROOT_DROP ? null : previous))
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropTarget((previous) => (previous === ROOT_DROP ? previous : ROOT_DROP))
  }

  const handleRootDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null
    if (next && event.currentTarget.contains(next)) return
    setDropTarget((previous) => (previous === ROOT_DROP ? null : previous))
  }

  const handleRootDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const info = dragInfoRef.current
    if (!info) return
    const source = readDraggedSource(event)
    clearDrag()
    if (!source || !isValidMoveTarget(source, '')) return
    event.preventDefault()
    void handleMove(source, '').catch(reportMoveError)
  }

  const openContextMenu = (event: ReactMouseEvent, node: TreeNode, anchor?: DOMRect) => {
    event.preventDefault()
    event.stopPropagation()
    const x = anchor ? anchor.left : event.clientX
    const y = anchor ? anchor.bottom + 4 : event.clientY
    setMenu({
      x: Math.max(8, Math.min(x, window.innerWidth - 208)),
      y: Math.max(8, Math.min(y, window.innerHeight - 230)),
      node
    })
  }

  const openEntryDialogFromMenu = (node: TreeNode, type: 'file' | 'folder') => {
    setMenu(null)
    const parent = node.type === 'folder' ? node.path : dirname(node.path)
    if (node.type === 'folder') {
      setSelectedDir(parent)
      setExpanded((previous) => new Set(previous).add(parent))
    }
    setEntryDialog({ type, parentPath: parent })
  }

  const handleContextAction = (
    action: 'new-file' | 'new-folder' | 'rename' | 'delete' | 'open' | 'reveal' | 'move',
    node: TreeNode
  ) => {
    setMenu(null)
    if (action === 'new-file') openEntryDialogFromMenu(node, 'file')
    else if (action === 'new-folder') openEntryDialogFromMenu(node, 'folder')
    else if (action === 'rename') setRenameNode(node)
    else if (action === 'delete') setDeleteNode(node)
    else if (action === 'open') onOpenFile(node.path)
    else if (action === 'move') setMoveNode(node)
    else if (action === 'reveal') {
      void window.worldloom.app.revealPath(info.root, node.path).catch(() => undefined)
    }
  }

  const highlight = info.name
  const fileCount = filePaths.length
  const rootDropAllowed = canMove && dragInfo ? isValidMoveTarget(dragInfo.path, '') : false
  const rootDropActive = dropTarget === ROOT_DROP
  const visibleHits = results ? results.slice(0, visibleResults) : []

  const renderNodes = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const isFolder = node.type === 'folder'
      const isExpanded = isFolder && expanded.has(node.path)
      const isActive = !isFolder && node.path === activePath
      const isDirty = !isFolder && dirtyPaths.has(node.path)
      const isSelectedDir = isFolder && node.path === selectedDir
      const isDragging = canMove && dragInfo?.path === node.path
      const isDropTarget = canMove && isFolder && dropTarget === node.path
      return (
        <div key={node.path} className="tree-branch">
          <div
            className={`tree-row${isActive ? ' is-active' : ''}${isSelectedDir ? ' is-selected-dir' : ''}${
              isDragging ? ' is-dragging' : ''
            }${isDropTarget ? ' is-drop-target' : ''}`}
            style={{ paddingLeft: 6 + depth * 14 }}
            data-path={node.path}
            onContextMenu={(event) => openContextMenu(event, node)}
            draggable={canMove ? true : undefined}
            onDragStart={canMove ? (event) => handleRowDragStart(event, node) : undefined}
            onDragEnd={canMove ? handleRowDragEnd : undefined}
            onDragOver={canMove && isFolder ? (event) => handleFolderDragOver(event, node) : undefined}
            onDragLeave={canMove && isFolder ? (event) => handleFolderDragLeave(event, node) : undefined}
            onDrop={canMove && isFolder ? (event) => handleFolderDrop(event, node) : undefined}
          >
            <button
              type="button"
              className="tree-main"
              aria-expanded={isFolder ? isExpanded : undefined}
              aria-current={isActive ? 'page' : undefined}
              title={node.path}
              onClick={() => {
                if (isFolder) toggleFolder(node.path)
                else {
                  setSelectedDir(dirname(node.path))
                  onOpenFile(node.path)
                }
              }}
            >
              <span className="tree-chevron" aria-hidden="true">
                {isFolder ? (
                  isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />
                ) : null}
              </span>
              <span className={`tree-icon${isFolder ? ' is-folder' : ''}`} aria-hidden="true">
                {isFolder ? (
                  isExpanded ? <FolderOpen size={15} /> : <Folder size={15} />
                ) : (
                  <FileText size={14} />
                )}
              </span>
              <span className="tree-name">{node.name}</span>
              {isDirty && <i className="tree-dirty" title="有未保存的修改" aria-label="有未保存的修改" />}
            </button>
            <button
              type="button"
              className="tree-more"
              aria-label={`${node.name} 的更多操作`}
              title="更多操作"
              onClick={(event) => openContextMenu(event, node, event.currentTarget.getBoundingClientRect())}
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
          </div>
          {isFolder && isExpanded && node.children && node.children.length > 0 && (
            <div role="group">{renderNodes(node.children, depth + 1)}</div>
          )}
        </div>
      )
    })

  const isFiltering = query.trim().length > 0

  return (
    <nav
      className={`sidebar${dragInfo ? ' is-dragging-item' : ''}`}
      aria-label="创作空间导航"
      data-dragging={dragInfo ? 'true' : undefined}
    >
      <header className="side-head">
        <div className="side-head-top">
          <span className="ef-eyebrow">WORKSPACE</span>
          <div className="side-head-actions">
            <button type="button" className="icon-btn side-icon" title="切换创作空间" aria-label="切换创作空间" onClick={onOpenFolder}>
              <FolderOpen size={16} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn side-icon" title="刷新文件树" aria-label="刷新文件树" onClick={onRefresh}>
              <RefreshCw size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
        <h1 className="side-title" title={info.name}>
          {info.name}
        </h1>
        <p className="side-path mono" title={info.root}>
          {truncatePath(info.root, 46)}
        </p>
        <div className="side-stats">
          <span>
            <b className="num">{fileCount}</b> 个文件
          </span>
          <i aria-hidden="true" />
          <span>
            <b className="num">{formatCount(projectWords)}</b> 字
          </span>
          <i aria-hidden="true" />
          <span>
            <b className="num">{Math.max(0, info.stats.folders)}</b> 个目录
          </span>
        </div>
      </header>

      <div className="side-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={searchInputRef ?? localSearchRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setQuery('')
              event.currentTarget.blur()
            }
          }}
          placeholder="搜索全部稿件…"
          aria-label="搜索全部稿件"
          spellCheck={false}
          autoComplete="off"
        />
        {searching ? (
          <LoaderCircle size={14} className="is-spin side-search-spin" aria-label="正在搜索" />
        ) : (
          query && (
            <button type="button" className="side-search-clear" aria-label="清空搜索" title="清空搜索" onClick={() => setQuery('')}>
              <X size={13} aria-hidden="true" />
            </button>
          )
        )}
      </div>

      {isFiltering ? (
        <section className="side-results" aria-label="搜索结果">
          <div className="side-section-head">
            <span className="ef-eyebrow">SEARCH</span>
            <span className="side-section-count num">
              {searching && results === null ? '搜索中…' : `${results?.length ?? 0} 处匹配`}
            </span>
          </div>
          {searchError && (
            <div className="notice is-error side-notice" role="alert">
              {searchError}
            </div>
          )}
          {results && results.length > 0 ? (
            <>
              <ul className="result-list">
                {visibleHits.map((hit, index) => (
                  <li key={`${hit.path}:${hit.line}:${hit.column}:${index}`}>
                    <button
                      type="button"
                      className="result-row"
                      onClick={() => {
                        setSelectedDir(dirname(hit.path))
                        onOpenFile(hit.path)
                      }}
                      title={`${hit.path}:${hit.line}:${hit.column}`}
                    >
                      <span className="result-meta">
                        <span className="result-file">{hit.path}</span>
                        <span className="result-line num">
                          L{hit.line}:{hit.column}
                        </span>
                      </span>
                      <span className="result-preview">
                        <Highlighted text={hit.preview} query={query.trim()} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {results.length > visibleResults ? (
                <div className="result-more">
                  <button
                    type="button"
                    className="btn btn-small result-more-btn"
                    onClick={() => setVisibleResults(results.length)}
                  >
                    显示全部 {results.length} 处匹配
                  </button>
                  <span className="result-more-hint num">
                    已显示 {visibleHits.length} / {results.length}
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            !searching &&
            !searchError && (
              <div className="side-blank">
                <span className="ef-eyebrow">NO MATCH</span>
                <p>
                  没有在稿件里找到“{query.trim()}”。
                  <br />
                  换一个关键词，或清空搜索回到文件树。
                </p>
              </div>
            )
          )}
        </section>
      ) : (
        <section className="side-files" aria-label="稿件">
          <div className="side-section-head">
            <span className="ef-eyebrow">MANUSCRIPTS</span>
            <span className="side-section-count num">{fileCount} 个</span>
          </div>
          <div className="side-tools">
            <button
              type="button"
              className="side-new"
              onClick={() => setEntryDialog({ type: 'file', parentPath: selectedDir })}
            >
              <FilePlus2 size={14} aria-hidden="true" /> 新建稿件
            </button>
            <button
              type="button"
              className="icon-btn side-tool-icon"
              title="新建文件夹"
              aria-label="新建文件夹"
              onClick={() => setEntryDialog({ type: 'folder', parentPath: selectedDir })}
            >
              <FolderPlus size={15} aria-hidden="true" />
            </button>
          </div>
          {tree.length > 0 && (
            <div className="side-view-tools" role="group" aria-label="文件树工具">
              <button
                type="button"
                className="side-sort"
                data-sort={sortMode}
                aria-label="切换排序方式"
                title={`当前按${SORT_LABELS[sortMode]}排序，点击切换到按${SORT_LABELS[sortMode === 'name' ? 'mtime' : 'name']}排序`}
                onClick={toggleSortMode}
              >
                {sortMode === 'name' ? (
                  <ArrowUpDown size={12} aria-hidden="true" />
                ) : (
                  <Clock3 size={12} aria-hidden="true" />
                )}
                <span className="side-sort-label">排序</span>
                <span className="side-sort-value">{SORT_LABELS[sortMode]}</span>
              </button>
              <button
                type="button"
                className="icon-btn side-tool-icon side-view-icon"
                title="展开全部文件夹"
                aria-label="展开全部文件夹"
                onClick={expandAllFolders}
                disabled={folderPaths.length === 0 || allFoldersExpanded}
              >
                <ChevronsDown size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn side-tool-icon side-view-icon"
                title="折叠全部文件夹"
                aria-label="折叠全部文件夹"
                onClick={collapseAllFolders}
                disabled={!anyFolderExpanded}
              >
                <ChevronsUp size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          {moveError && (
            <div className="notice is-error side-notice" role="alert">
              {moveError}
            </div>
          )}
          <div
            className="tree-scroll"
            onDragOver={(event) => {
              // 只有落在文件树的空白处（不是某一行）才把根目录当作目标
              if (event.target !== event.currentTarget) {
                // 指针在具体条目上：撤掉根目录高亮（文件夹行会在此前自己设置落点）
                setDropTarget((previous) => (previous === ROOT_DROP ? null : previous))
                return
              }
              handleRootDragOver(event)
            }}
            onDragLeave={(event) => {
              if (event.target !== event.currentTarget) return
              handleRootDragLeave(event)
            }}
            onDrop={(event) => {
              if (event.target !== event.currentTarget) return
              handleRootDrop(event)
            }}
          >
            {tree.length === 0 ? (
              <div className="side-blank">
                <span className="ef-eyebrow">EMPTY</span>
                <p>
                  这里还没有文件。
                  <br />
                  新建一份 Markdown / TXT，或把 DOCX、PDF、图片与代码文件放进这个文件夹。
                </p>
                <button type="button" className="btn btn-small" onClick={() => setEntryDialog({ type: 'file', parentPath: '' })}>
                  写第一份稿件
                </button>
              </div>
            ) : (
              <div className="tree" role="tree" aria-label="文件树">
                {renderNodes(sortedTree, 0)}
              </div>
            )}
          </div>
        </section>
      )}

      <footer className="side-foot">
        {/* 根目录落点覆盖在页脚之上：不参与布局，拖拽开始/结束时文件树里的条目不会被顶动，滚动位置也不会被挤掉 */}
        {canMove && dragInfo && (
          <div
            className={`tree-root-drop${rootDropActive ? ' is-drop-target' : ''}${rootDropAllowed ? '' : ' is-disabled'}`}
            aria-hidden="true"
            onDragOver={handleRootDragOver}
            onDragLeave={handleRootDragLeave}
            onDrop={handleRootDrop}
          >
            <FolderInput size={14} aria-hidden="true" />
            <span>{rootDropAllowed ? '拖到此处移动到项目根目录' : '已在项目根目录'}</span>
          </div>
        )}
        <div className="side-foot-loc">
          <span className="ef-eyebrow">NEW IN</span>
          <span className="side-foot-path mono" title={selectedDir || '项目根目录'}>
            /{selectedDir || ' 项目根目录'}
          </span>
        </div>
        {selectedDir && (
          <button type="button" className="side-foot-reset" onClick={() => setSelectedDir('')} title="回到项目根目录新建">
            回到根目录
          </button>
        )}
        <p className="side-foot-hint">
          {canMove
            ? '在文件夹上点一下，可把新建位置切到那里。拖动条目可移动，右键可重命名或删除。'
            : '在文件夹上点一下，可把新建位置切到那里。右键文件可重命名或删除。'}
        </p>
      </footer>

      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className="side-menu"
            style={{ left: menu.x, top: menu.y }}
            role="menu"
            aria-label={`${menu.node.name} 的操作`}
            onContextMenu={(event) => event.preventDefault()}
          >
            {menu.node.type === 'file' && (
              <button type="button" role="menuitem" onClick={() => handleContextAction('open', menu.node)}>
                <FileText size={14} aria-hidden="true" /> 打开稿件
              </button>
            )}
            {menu.node.type === 'folder' && (
              <>
                <button type="button" role="menuitem" onClick={() => handleContextAction('new-file', menu.node)}>
                  <FilePlus2 size={14} aria-hidden="true" /> 在此新建稿件
                </button>
                <button type="button" role="menuitem" onClick={() => handleContextAction('new-folder', menu.node)}>
                  <FolderPlus size={14} aria-hidden="true" /> 新建子文件夹
                </button>
                <div className="side-menu-rule" role="separator" />
              </>
            )}
            <button type="button" role="menuitem" onClick={() => handleContextAction('rename', menu.node)}>
              <Pencil size={13} aria-hidden="true" /> 重命名
            </button>
            {canMove && (
              <button type="button" role="menuitem" onClick={() => handleContextAction('move', menu.node)}>
                <FolderInput size={14} aria-hidden="true" /> 移动到…
              </button>
            )}
            <button type="button" role="menuitem" onClick={() => handleContextAction('reveal', menu.node)}>
              <FolderOpen size={14} aria-hidden="true" /> 在资源管理器中显示
            </button>
            <div className="side-menu-rule" role="separator" />
            <button type="button" role="menuitem" className="is-danger" onClick={() => handleContextAction('delete', menu.node)}>
              <Trash2 size={14} aria-hidden="true" /> 删除
            </button>
          </div>,
          document.body
        )}

      <PromptDialog
        open={entryDialog !== null}
        eyebrow={entryDialog?.type === 'folder' ? 'NEW FOLDER' : 'NEW MANUSCRIPT'}
        title={entryDialog?.type === 'folder' ? '新建文件夹' : '新建稿件'}
        description={
          entryDialog ? (
            <>
              位置：<code>/{entryDialog.parentPath || ' 项目根目录'}</code>
            </>
          ) : undefined
        }
        label="名称"
        placeholder={entryDialog?.type === 'folder' ? '例如：04-时间线' : '例如：林栖，或 林栖.md'}
        confirmLabel={entryDialog?.type === 'folder' ? '创建文件夹' : '创建并打开'}
        hint={
          entryDialog?.type === 'folder'
            ? '将创建在当前位置下。'
            : '只支持 Markdown（.md / .markdown）与纯文本（.txt）。没有写扩展名时会自动补成 .md。'
        }
        validate={(value) => {
          if (!value) return '请填写名称。'
          const clean = sanitizeNewName(value)
          if (!clean) return '名称不能包含 \\ / : * ? " < > | 或结尾的句点。'
          if (entryDialog?.type === 'file') {
            const normalized = normalizeMarkdownName(clean)
            if (!/\.(md|markdown|txt)$/i.test(normalized)) {
              return '只支持 Markdown（.md / .markdown）与纯文本（.txt）文件。'
            }
          }
          return null
        }}
        onClose={() => setEntryDialog(null)}
        onSubmit={async (value) => {
          if (!entryDialog) return
          const name = entryDialog.type === 'file' ? normalizeMarkdownName(value) : value
          const parent = entryDialog.parentPath
          await onCreate(parent, entryDialog.type, name)
          if (parent) setExpanded((previous) => new Set(previous).add(parent))
          if (entryDialog.type === 'folder') {
            const created = parent ? `${parent}/${name}` : name
            setSelectedDir(created)
            setExpanded((previous) => new Set(previous).add(created))
          }
        }}
      />

      <PromptDialog
        open={renameNode !== null}
        eyebrow="RENAME"
        title={renameNode?.type === 'folder' ? '重命名文件夹' : '重命名稿件'}
        description={renameNode ? `当前路径：${renameNode.path}` : undefined}
        label="新名称"
        initialValue={renameNode?.name ?? ''}
        confirmLabel="保存名称"
        hint={
          renameNode?.type === 'file'
            ? '扩展名决定文件类型，可改为 .md / .markdown / .txt。已打开的标签会同步更新。'
            : '文件夹里的内容不会被改名，仍在新的文件夹路径下。'
        }
        validate={(value) => {
          if (!value) return '请填写名称。'
          const clean = sanitizeNewName(value)
          if (!clean) return '名称不能包含 \\ / : * ? " < > | 或结尾的句点。'
          if (renameNode?.type === 'file' && !/\.(md|markdown|txt)$/i.test(clean)) {
            return '文件需要保留 .md、.markdown 或 .txt 扩展名。'
          }
          if (renameNode && clean === renameNode.name) return '名称没有变化。'
          return null
        }}
        onClose={() => setRenameNode(null)}
        onSubmit={async (value) => {
          if (!renameNode) return
          await onRename(renameNode.path, value)
        }}
      />

      <ConfirmDialog
        open={deleteNode !== null}
        eyebrow="DELETE"
        title={deleteNode?.type === 'folder' ? '删除文件夹' : '删除稿件'}
        danger
        confirmLabel="确认删除"
        description={
          deleteNode ? (
            <>
              将删除 <strong>{deleteNode.name}</strong>（<code>{deleteNode.path}</code>）。
              {deleteNode.type === 'folder' ? ' 文件夹里的全部稿件会一并删除。' : ' 如果它正在编辑器里打开，对应的标签会被关闭。'}
              <br />
              文件会先被移入系统回收站；若回收站不可用，则会从项目中移除。此操作无法在织界内撤销。
            </>
          ) : (
            ''
          )
        }
        onClose={() => setDeleteNode(null)}
        onConfirm={async () => {
          if (!deleteNode) return
          const target = deleteNode
          await onDelete(target.path)
          if (selectedDir === target.path || selectedDir.startsWith(`${target.path}/`)) setSelectedDir('')
        }}
      />

      <MoveDialog
        open={moveNode !== null}
        node={moveNode}
        folderPaths={folderPaths}
        onClose={() => setMoveNode(null)}
        onMove={handleMove}
      />
    </nav>
  )
}

function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text || ' '}</>
  const lower = text.toLowerCase()
  const index = lower.indexOf(query.toLowerCase())
  if (index === -1) return <>{text || ' '}</>
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  )
}

export default Sidebar
