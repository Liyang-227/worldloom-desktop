/**
 * Shared types for the manuscript editor surface.
 */
import type { EditorContextSnapshot, FileKind } from '@shared/types'

export interface EditorTab {
  path: string
  content: string
  savedContent: string
  mtime: number | null
  dirty: boolean
  saving: boolean
  conflict?: string | null
  loading?: boolean
  /** v0.4: empty for Markdown/TXT; document/image/pdf/code are read-only views. */
  fileKind?: FileKind
  readOnly?: boolean
  note?: string
  dataUrl?: string
  mediaType?: string
  /** v0.4: last failed write (e.g. ENOSPC). Stops the autosave retry storm until the next backoff or an edit. */
  saveError?: string | null
  saveErrorCode?: string | null
  saveAttempts?: number
  nextRetryAt?: number
  truncated?: boolean
}

export interface EditorPaneProps {
  tabs: EditorTab[]
  activePath: string | null
  theme: 'light' | 'dark'
  onChange(path: string, value: string): void
  onSave(path: string): void
  onClose(path: string): void
  onActivate(path: string): void
  onResolveConflict?(path: string, action: 'overwrite' | 'reload'): void
  onRetrySave?(path: string): void
  /**
   * v0.3：编辑器上下文快照（当前稿件、脏标记、选区原文、光标行列、已打开稿件）。
   * 仅在内容真正变化时上报（快照内部去重），上层可用于把“选中的段落 / 当前稿件”交给助手。
   */
  onContextChange?(context: EditorContextSnapshot): void
}

export type EditorViewMode = 'edit' | 'split' | 'preview'
