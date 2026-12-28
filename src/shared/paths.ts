/** Pure path helpers shared by main and tests. Paths use POSIX separators. */
import type { FileKind } from './types'

/** Extensions that the built-in editor may create and save. */
export const ALLOWED_EXTENSIONS = ['.md', '.markdown', '.txt'] as const

export const MARKDOWN_EXTENSIONS = ['.md', '.markdown'] as const
export const TEXT_EXTENSIONS = ['.txt'] as const
export const CODE_EXTENSIONS = [
  '.json',
  '.jsonl',
  '.csv',
  '.tsv',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.go',
  '.rs',
  '.sh',
  '.bash',
  '.ps1',
  '.sql',
  '.log',
  '.ini',
  '.toml'
] as const
export const DOCUMENT_EXTENSIONS = ['.docx'] as const
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'] as const
export const PDF_EXTENSIONS = ['.pdf'] as const

export const EDITABLE_EXTENSIONS = [...MARKDOWN_EXTENSIONS, ...TEXT_EXTENSIONS] as const
export const TEXT_READABLE_EXTENSIONS = [...EDITABLE_EXTENSIONS, ...CODE_EXTENSIONS] as const
export const READABLE_EXTENSIONS = [
  ...TEXT_READABLE_EXTENSIONS,
  ...DOCUMENT_EXTENSIONS,
  ...IMAGE_EXTENSIONS,
  ...PDF_EXTENSIONS
] as const

/** Per-format read limits. Editable text keeps the v0.3 2MB cap. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024
export const MAX_DOCUMENT_FILE_BYTES = 25 * 1024 * 1024
export const MAX_PDF_FILE_BYTES = 30 * 1024 * 1024
export const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024

export function fileKindFor(name: string): FileKind | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown'
  if (lower.endsWith('.txt')) return 'text'
  if (CODE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'code'
  if (DOCUMENT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'document'
  if (IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'image'
  if (PDF_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'pdf'
  return null
}

/** True for formats that CodeMirror may edit and save. */
export function isEditableFileName(name: string): boolean {
  const kind = fileKindFor(name)
  return kind === 'markdown' || kind === 'text'
}

/** True for any format the app can show or feed to the agent. */
export function isReadableFileName(name: string): boolean {
  return fileKindFor(name) !== null
}

/** @deprecated use isEditableFileName; kept as the read/write gate for editable drafts. */
export function isAllowedFileName(name: string): boolean {
  return isEditableFileName(name)
}

export function isSupportedImageName(name: string): boolean {
  return fileKindFor(name) === 'image'
}

export function mimeForImageName(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  return 'image/jpeg'
}

export function maxBytesForKind(kind: FileKind): number {
  if (kind === 'document') return MAX_DOCUMENT_FILE_BYTES
  if (kind === 'pdf') return MAX_PDF_FILE_BYTES
  if (kind === 'image') return MAX_IMAGE_FILE_BYTES
  return MAX_FILE_BYTES
}

/** Normalize a workspace-relative path; returns null for unsafe paths. */
export function sanitizeRelativePath(input: string): string | null {
  if (typeof input !== 'string') return null
  const raw = input.trim().replace(/\\/g, '/')
  if (!raw || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw) || raw.includes('\0')) return null
  const parts: string[] = []
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return null
    if (/[<>:"|?*]/.test(part)) return null
    parts.push(part)
  }
  if (parts.length === 0) return null
  return parts.join('/')
}

export function sanitizeNewName(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return null
  if (/[\\/:*?"<>|]/.test(trimmed)) return null
  if (trimmed.endsWith('.') || trimmed.endsWith(' ')) return null
  return trimmed
}

export function normalizeMarkdownName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '未命名.md'
  if (/\.[a-z0-9]{1,8}$/i.test(trimmed)) return trimmed
  return `${trimmed}.md`
}

export function basename(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? path : path.slice(index + 1)
}

export function dirname(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? '' : path.slice(0, index)
}

export function parentPath(path: string): string {
  return dirname(path)
}

export function stripExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '')
}
