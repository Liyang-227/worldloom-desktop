/**
 * Shared types for the manuscript editor surface.
 */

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
}

export type EditorViewMode = 'edit' | 'split' | 'preview'
