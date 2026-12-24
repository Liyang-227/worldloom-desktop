import { diffLines } from 'diff'

export type DiffRowType = 'add' | 'del' | 'ctx'

export interface DiffRow {
  type: DiffRowType
  text: string
  oldNo: number | null
  newNo: number | null
}

export interface DiffStats {
  added: number
  removed: number
}

/**
 * Line diff for proposal previews. Returns every row in order (no hunk folding):
 * the manuscript files are expected to fit comfortably in the agent panel.
 */
export function computeLineDiff(before: string, after: string): DiffRow[] {
  const rows: DiffRow[] = []
  if (before === after) {
    const lines = splitLines(after)
    return lines.map((text, i) => ({ type: 'ctx', text, oldNo: i + 1, newNo: i + 1 }))
  }

  let oldNo = 1
  let newNo = 1
  for (const part of diffLines(before, after)) {
    const lines = splitLines(part.value)
    // diffLines keeps the trailing newline inside the last chunk; drop the
    // phantom empty line it creates so numbering matches the editor.
    if (lines.length > 0 && lines[lines.length - 1] === '' && part.value.endsWith('\n')) {
      lines.pop()
    }
    for (const text of lines) {
      if (part.added) {
        rows.push({ type: 'add', text, oldNo: null, newNo: newNo++ })
      } else if (part.removed) {
        rows.push({ type: 'del', text, oldNo: oldNo++, newNo: null })
      } else {
        rows.push({ type: 'ctx', text, oldNo: oldNo++, newNo: newNo++ })
      }
    }
  }
  return rows
}

export function diffStats(rows: DiffRow[]): DiffStats {
  let added = 0
  let removed = 0
  for (const row of rows) {
    if (row.type === 'add') added++
    else if (row.type === 'del') removed++
  }
  return { added, removed }
}

function splitLines(value: string): string[] {
  if (value === '') return []
  return value.replace(/\r\n?/g, '\n').split('\n')
}
