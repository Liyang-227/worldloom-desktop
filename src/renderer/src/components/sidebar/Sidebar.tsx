import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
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
import { countWords } from '@shared/text'
import { formatCount, truncatePath } from '../../lib/format'
import { errorMessage } from '../../lib/errors'
import { ConfirmDialog, PromptDialog } from '../common/Modal'
import './sidebar.css'

interface SidebarProps {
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
  onDelete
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
  const localSearchRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const folderPaths = useMemo(() => collectFolderPaths(tree), [tree])
  const filePaths = useMemo(() => collectFilePaths(tree), [tree])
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
    // Only reset navigation state when the workspace root changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.root])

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

  const toggleFolder = (path: string) => {
    setSelectedDir(path)
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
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

  const handleContextAction = (action: 'new-file' | 'new-folder' | 'rename' | 'delete' | 'open' | 'reveal', node: TreeNode) => {
    setMenu(null)
    if (action === 'new-file') openEntryDialogFromMenu(node, 'file')
    else if (action === 'new-folder') openEntryDialogFromMenu(node, 'folder')
    else if (action === 'rename') setRenameNode(node)
    else if (action === 'delete') setDeleteNode(node)
    else if (action === 'open') onOpenFile(node.path)
    else if (action === 'reveal') {
      void window.worldloom.app.revealPath(info.root, node.path).catch(() => undefined)
    }
  }

  const highlight = info.name
  const fileCount = filePaths.length

  const renderNodes = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const isFolder = node.type === 'folder'
      const isExpanded = isFolder && expanded.has(node.path)
      const isActive = !isFolder && node.path === activePath
      const isDirty = !isFolder && dirtyPaths.has(node.path)
      const isSelectedDir = isFolder && node.path === selectedDir
      return (
        <div key={node.path} className="tree-branch">
          <div
            className={`tree-row${isActive ? ' is-active' : ''}${isSelectedDir ? ' is-selected-dir' : ''}`}
            style={{ paddingLeft: 6 + depth * 14 }}
            onContextMenu={(event) => openContextMenu(event, node)}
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
    <nav className="sidebar" aria-label="创作空间导航">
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
            <b className="num">{fileCount}</b> 篇稿件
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
            <ul className="result-list">
              {results.map((hit, index) => (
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
            <span className="side-section-count num">{fileCount} 篇</span>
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
          <div className="tree-scroll">
            {tree.length === 0 ? (
              <div className="side-blank">
                <span className="ef-eyebrow">EMPTY</span>
                <p>
                  这里还没有稿件。
                  <br />
                  新建一份 Markdown，或把已有的文稿放进这个文件夹。
                </p>
                <button type="button" className="btn btn-small" onClick={() => setEntryDialog({ type: 'file', parentPath: '' })}>
                  写第一份稿件
                </button>
              </div>
            ) : (
              <div className="tree" role="tree" aria-label="文件树">
                {renderNodes(tree, 0)}
              </div>
            )}
          </div>
        </section>
      )}

      <footer className="side-foot">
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
          在文件夹上点一下，可把新建位置切到那里。右键文件可重命名或删除。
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
