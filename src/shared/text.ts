/** Count CJK characters as words and contiguous Latin/number runs as one word. */
export function countWords(text: string): number {
  if (!text) return 0
  const cjk = text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g)?.length ?? 0
  const latin = text.match(/[A-Za-z0-9\u00c0-\u024f]+(?:['’-][A-Za-z0-9\u00c0-\u024f]+)*/g)?.length ?? 0
  return cjk + latin
}

/** Count non-whitespace characters (what Chinese writers call 字符). */
export function countCharacters(text: string): number {
  return text.replace(/\s/g, '').length
}

export function excerpt(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1)}…`
}

export function titleFromMarkdown(content: string, fallback: string): string {
  const heading = content.match(/^#\s+(.+)$/m)?.[1]?.trim()
  if (heading) return heading
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  if (firstLine) return excerpt(firstLine, 32)
  return fallback
}

export function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, '\n')
}
