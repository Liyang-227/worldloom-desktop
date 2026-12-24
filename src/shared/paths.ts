/** Pure path helpers shared by main and tests. Paths use POSIX separators. */

export const ALLOWED_EXTENSIONS = ['.md', '.markdown', '.txt'] as const

export function fileKindFor(name: string): 'markdown' | 'text' | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown'
  if (lower.endsWith('.txt')) return 'text'
  return null
}

export function isAllowedFileName(name: string): boolean {
  return fileKindFor(name) !== null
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
