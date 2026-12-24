import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CornerDownLeft, FileText, Search, X } from 'lucide-react'
import './command-palette.css'

export interface PaletteCommand {
  id: string
  label: string
  hint?: string
  icon?: ReactNode
  run: () => void
}

interface CommandPaletteProps {
  open: boolean
  files: string[]
  recentFiles: string[]
  activePath: string | null
  commands: PaletteCommand[]
  onOpenFile: (path: string) => void
  onClose: () => void
}

type Row =
  | { kind: 'file'; key: string; path: string; label: string; hint?: string }
  | { kind: 'command'; key: string; command: PaletteCommand }

export function CommandPalette({ open, files, recentFiles, activePath, commands, onOpenFile, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [open])

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase()
    const commandRows: Row[] = commands
      .filter((command) => !q || command.label.toLowerCase().includes(q) || (command.hint ?? '').toLowerCase().includes(q))
      .map((command) => ({ kind: 'command', key: `cmd:${command.id}`, command }))

    const ordered: string[] = []
    const seen = new Set<string>()
    const push = (path: string) => {
      if (seen.has(path) || !files.includes(path)) return
      seen.add(path)
      ordered.push(path)
    }
    if (activePath) push(activePath)
    for (const path of recentFiles) push(path)
    for (const path of files) push(path)
    const fileRows: Row[] = ordered
      .filter((path) => !q || path.toLowerCase().includes(q))
      .slice(0, 9)
      .map((path) => ({
        kind: 'file',
        key: `file:${path}`,
        path,
        label: path.split('/').pop() ?? path,
        hint: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '项目根目录'
      }))

    if (!q) return [...commandRows.slice(0, 5), ...fileRows]
    return [...fileRows, ...commandRows]
  }, [activePath, commands, files, query, recentFiles])

  useEffect(() => {
    setIndex(0)
  }, [query, open])

  useEffect(() => {
    if (index >= rows.length) setIndex(Math.max(0, rows.length - 1))
  }, [rows, index])

  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>('[data-index="' + index + '"]')
    el?.scrollIntoView({ block: 'nearest' })
  }, [index, open, rows.length])

  const runRow = (row: Row | undefined) => {
    if (!row) return
    onClose()
    if (row.kind === 'file') onOpenFile(row.path)
    else row.command.run()
  }

  if (!open) return null

  const fileRowCount = rows.filter((row) => row.kind === 'file').length
  const commandRowStart = rows.findIndex((row) => row.kind === 'command')

  return createPortal(
    <div
      className="palette-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="palette ef-cut"
        role="dialog"
        aria-modal="true"
        aria-label="快速跳转与命令"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            setIndex((value) => (rows.length === 0 ? 0 : (value + 1) % rows.length))
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setIndex((value) => (rows.length === 0 ? 0 : (value - 1 + rows.length) % rows.length))
          } else if (event.key === 'Enter') {
            event.preventDefault()
            runRow(rows[index])
          }
        }}
      >
        <div className="palette-search">
          <Search size={17} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="输入稿件名或命令…"
            aria-label="搜索稿件或命令"
            aria-controls="wl-palette-list"
            aria-activedescendant={rows[index] ? `wl-palette-${index}` : undefined}
            spellCheck={false}
            autoComplete="off"
          />
          <button type="button" className="palette-close" onClick={onClose} aria-label="关闭快速跳转" title="关闭（Esc）">
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="palette-list" id="wl-palette-list" role="listbox" ref={listRef}>
          {rows.length === 0 && (
            <div className="palette-empty">
              <span className="ef-eyebrow">NO RESULT</span>
              <p>没有找到匹配的稿件或命令。试试更短的关键词。</p>
            </div>
          )}
          {rows.map((row, rowIndex) => {
            const active = rowIndex === index
            const showFileLabel = fileRowCount > 0 && rowIndex === 0
            const showCommandLabel = commandRowStart === rowIndex
            const label = row.kind === 'file' ? row.label : row.command.label
            const hint = row.kind === 'file' ? row.hint : row.command.hint
            return (
              <div key={row.key} className="palette-group">
                {showFileLabel && (
                  <div className="palette-label">
                    <span className="ef-eyebrow">JUMP TO</span>
                    <span>{fileRowCount} 个文件</span>
                  </div>
                )}
                {showCommandLabel && (
                  <div className="palette-label">
                    <span className="ef-eyebrow">COMMANDS</span>
                    <span>{rows.length - commandRowStart} 项操作</span>
                  </div>
                )}
                <button
                  type="button"
                  id={`wl-palette-${rowIndex}`}
                  data-index={rowIndex}
                  role="option"
                  aria-selected={active}
                  className={`palette-row${active ? ' is-active' : ''}`}
                  onMouseMove={() => {
                    if (!active) setIndex(rowIndex)
                  }}
                  onClick={() => runRow(row)}
                >
                  <span className="palette-row-icon" aria-hidden="true">
                    {row.kind === 'file' ? <FileText size={15} /> : row.command.icon ?? <CornerDownLeft size={15} />}
                  </span>
                  <span className="palette-row-text">
                    <strong>{label}</strong>
                    {hint && <span>{hint}</span>}
                  </span>
                  {active && <CornerDownLeft size={14} aria-hidden="true" />}
                </button>
              </div>
            )
          })}
        </div>

        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default CommandPalette
