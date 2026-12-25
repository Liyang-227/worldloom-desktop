/**
 * Shared types for the manuscript editor surface.
 */
import type { EditorContextSnapshot } from '@shared/types'

export interface EditorTab {
  path: string
  content: string
  savedContent: string
  mtime: number | null
  dirty: boolean
  saving: boolean
  conflict?: string | null
  loading?: boolean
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
  /**
   * v0.3：编辑器上下文快照（当前稿件、脏标记、选区原文、光标行列、已打开稿件）。
   * 仅在内容真正变化时上报（快照内部去重），上层可用于把“选中的段落 / 当前稿件”交给助手。
   */
  onContextChange?(context: EditorContextSnapshot): void
}

export type EditorViewMode = 'edit' | 'split' | 'preview'
