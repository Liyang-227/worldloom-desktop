import { EditorSelection, type EditorState } from '@codemirror/state'
import type { EditorView, KeyBinding } from '@codemirror/view'

export type FormatCommand =
  | 'heading'
  | 'bold'
  | 'italic'
  | 'inline-code'
  | 'bullet-list'
  | 'ordered-list'
  | 'quote'
  | 'hr'

export const FORMAT_COMMANDS: readonly FormatCommand[] = [
  'heading',
  'bold',
  'italic',
  'inline-code',
  'bullet-list',
  'ordered-list',
  'quote',
  'hr'
]

const HEADING_RE = /^([ \t]{0,3})(#{1,6})[ \t]+(.*)$/
const BULLET_RE = /^([ \t]*)[-*+][ \t]+/
const ORDERED_RE = /^([ \t]*)\d+[.)][ \t]+/
const QUOTE_RE = /^([ \t]*>[ \t]?)/
const LEADING_SPACE_RE = /^[ \t]*/

interface LineEdit {
  from: number
  to: number
  oldText: string
  newText: string
}

/** 选区覆盖的完整行区间；若选区恰好停在一行行首，则不把上一行算进去。 */
function selectedLineRange(state: EditorState, from: number, to: number): { first: number; last: number } {
  const doc = state.doc
  const first = doc.lineAt(from).number
  let last = doc.lineAt(to).number
  if (to > from && doc.lineAt(to).from === to && last > first) last -= 1
  return { first, last }
}

function lineEdits(state: EditorState, from: number, to: number): LineEdit[] {
  const { first, last } = selectedLineRange(state, from, to)
  const edits: LineEdit[] = []
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n)
    edits.push({ from: line.from, to: line.to, oldText: line.text, newText: line.text })
  }
  return edits
}

/**
 * 单行内标记增删后，把原有列位置映射到新文本的列位置：
 * 公共前缀之前不动、公共后缀之后按长度差平移，落在改动区间内的位置收敛到区间边界。
 */
function mapColumn(oldText: string, newText: string, col: number): number {
  if (oldText === newText) return col
  if (oldText === '') return newText.length
  const maxPrefix = Math.min(oldText.length, newText.length)
  let prefix = 0
  while (prefix < maxPrefix && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix++
  let suffix = 0
  while (
    suffix < oldText.length - prefix &&
    suffix < newText.length - prefix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++
  }
  const oldEnd = oldText.length - suffix
  const newEnd = newText.length - suffix
  if (col <= prefix) return col
  if (col >= oldEnd) return col + (newText.length - oldText.length)
  return Math.max(prefix, Math.min(newEnd, col))
}

function applyLineEdits(view: EditorView, edits: LineEdit[], userEvent: string): boolean {
  const state = view.state
  const changed = edits.filter((edit) => edit.oldText !== edit.newText)
  if (changed.length === 0) return false
  const changes = state.changes(changed.map((edit) => ({ from: edit.from, to: edit.to, insert: edit.newText })))
  const mapPos = (pos: number): number => {
    for (const edit of changed) {
      if (pos >= edit.from && pos <= edit.to) {
        return edit.from + mapColumn(edit.oldText, edit.newText, pos - edit.from)
      }
    }
    return changes.mapPos(pos, 1)
  }
  const selection = EditorSelection.create(
    state.selection.ranges.map((range) => EditorSelection.range(mapPos(range.anchor), mapPos(range.head))),
    state.selection.mainIndex
  )
  view.dispatch({ changes, selection, userEvent, scrollIntoView: true })
  return true
}

export function headingLevelOf(text: string): number {
  const match = HEADING_RE.exec(text)
  return match ? match[2].length : 0
}

/** 当前光标/选区所在行的标题级别：0 正文，1–6 标题，-1 混合。 */
export function getHeadingLevel(state: EditorState): number {
  const range = state.selection.main
  const { first, last } = selectedLineRange(state, range.from, range.to)
  let level: number | null = null
  for (let n = first; n <= last; n++) {
    const text = state.doc.line(n).text
    if (!text.trim()) continue
    const lineLevel = headingLevelOf(text)
    if (level === null) level = lineLevel
    else if (level !== lineLevel) return -1
  }
  return level ?? 0
}

/** 标题循环：正文 → H1 → H2 → H3 → 正文。 */
export function cycleHeading(view: EditorView): boolean {
  const state = view.state
  const range = state.selection.main
  const edits = lineEdits(state, range.from, range.to)
  const nonEmpty = edits.filter((edit) => edit.oldText.trim().length > 0)
  if (nonEmpty.length === 0) {
    edits[0].newText = '# '
    return applyLineEdits(view, edits, 'input.format.heading')
  }
  const levels = new Set(nonEmpty.map((edit) => headingLevelOf(edit.oldText)))
  const current = levels.size === 1 ? [...levels][0] : 0
  const next = current === 0 ? 1 : current === 1 ? 2 : current === 2 ? 3 : 0
  for (const edit of edits) {
    if (!edit.oldText.trim()) continue
    const match = HEADING_RE.exec(edit.oldText)
    const indent = match ? match[1] : (LEADING_SPACE_RE.exec(edit.oldText)?.[0] ?? '')
    const rest = match ? match[3] : edit.oldText.slice(indent.length)
    edit.newText = next > 0 ? `${indent}${'#'.repeat(next)} ${rest}` : `${indent}${rest}`
  }
  return applyLineEdits(view, edits, 'input.format.heading')
}

function stripListPrefix(text: string): string {
  const match = BULLET_RE.exec(text) ?? ORDERED_RE.exec(text)
  if (!match) return text
  return match[1] + text.slice(match[0].length)
}

export function toggleBulletList(view: EditorView): boolean {
  const state = view.state
  const range = state.selection.main
  const edits = lineEdits(state, range.from, range.to)
  const nonEmpty = edits.filter((edit) => edit.oldText.trim().length > 0)
  if (nonEmpty.length === 0) {
    edits[0].newText = '- '
    return applyLineEdits(view, edits, 'input.format.bullet')
  }
  const allBullet = nonEmpty.every((edit) => BULLET_RE.test(edit.oldText))
  for (const edit of edits) {
    if (!edit.oldText.trim()) continue
    const base = stripListPrefix(edit.oldText)
    if (allBullet) {
      edit.newText = base
    } else {
      const indent = LEADING_SPACE_RE.exec(base)?.[0] ?? ''
      edit.newText = `${indent}- ${base.slice(indent.length)}`
    }
  }
  return applyLineEdits(view, edits, 'input.format.bullet')
}

export function toggleOrderedList(view: EditorView): boolean {
  const state = view.state
  const range = state.selection.main
  const edits = lineEdits(state, range.from, range.to)
  const nonEmpty = edits.filter((edit) => edit.oldText.trim().length > 0)
  if (nonEmpty.length === 0) {
    edits[0].newText = '1. '
    return applyLineEdits(view, edits, 'input.format.ordered')
  }
  const allOrdered = nonEmpty.every((edit) => ORDERED_RE.test(edit.oldText))
  let counter = 0
  for (const edit of edits) {
    if (!edit.oldText.trim()) continue
    const base = stripListPrefix(edit.oldText)
    if (allOrdered) {
      edit.newText = base
    } else {
      counter += 1
      const indent = LEADING_SPACE_RE.exec(base)?.[0] ?? ''
      edit.newText = `${indent}${counter}. ${base.slice(indent.length)}`
    }
  }
  return applyLineEdits(view, edits, 'input.format.ordered')
}

export function toggleQuote(view: EditorView): boolean {
  const state = view.state
  const range = state.selection.main
  const edits = lineEdits(state, range.from, range.to)
  const nonEmpty = edits.filter((edit) => edit.oldText.trim().length > 0)
  if (nonEmpty.length === 0) {
    edits[0].newText = '> '
    return applyLineEdits(view, edits, 'input.format.quote')
  }
  const allQuoted = nonEmpty.every((edit) => QUOTE_RE.test(edit.oldText))
  for (const edit of edits) {
    if (!edit.oldText.trim()) continue
    if (allQuoted) {
      edit.newText = edit.oldText.replace(/^([ \t]*)>[ \t]?/, '$1')
    } else if (!QUOTE_RE.test(edit.oldText)) {
      const indent = LEADING_SPACE_RE.exec(edit.oldText)?.[0] ?? ''
      edit.newText = `${indent}> ${edit.oldText.slice(indent.length)}`
    }
  }
  return applyLineEdits(view, edits, 'input.format.quote')
}

export function insertDivider(view: EditorView): boolean {
  const state = view.state
  const range = state.selection.main
  const { first, last } = selectedLineRange(state, range.from, range.to)
  const firstLine = state.doc.line(first)
  const lastLine = state.doc.line(last)
  const prev = first > 1 ? state.doc.line(first - 1) : null
  const next = last < state.doc.lines ? state.doc.line(last + 1) : null
  const atDocEnd = last === state.doc.lines

  // 光标停在有内容的行中间：在当前行之后另起分隔线，不吞掉原文
  if (range.empty && firstLine.text.trim() !== '') {
    const insert = '\n\n---\n'
    const at = firstLine.to
    view.dispatch({
      changes: { from: at, to: at, insert },
      selection: EditorSelection.cursor(at + insert.length),
      userEvent: 'input.format.hr',
      scrollIntoView: true
    })
    return true
  }

  const lead = prev && prev.text.trim() !== '' ? '\n' : ''
  const trail = next && next.text.trim() !== '' ? '\n' : ''
  const tailNewline = atDocEnd ? '\n' : ''
  const insert = `${lead}---${trail}${tailNewline}`
  const from = firstLine.from
  const to = lastLine.to
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + insert.length),
    userEvent: 'input.format.hr',
    scrollIntoView: true
  })
  return true
}

interface TrimBounds {
  lead: number
  tail: number
}

function trimBounds(text: string): TrimBounds {
  const lead = LEADING_SPACE_RE.exec(text)?.[0].length ?? 0
  let tail = text.length
  while (tail > lead && (text[tail - 1] === ' ' || text[tail - 1] === '\t')) tail--
  return { lead, tail }
}

function toggleInline(view: EditorView, marker: string, userEvent: string): boolean {
  const state = view.state
  const range = state.selection.main
  const { from, to } = range
  const doc = state.doc

  // 折叠光标：插入一对标记，光标落在中间；若正处在已包裹文本的内侧则跳过标记
  if (from === to) {
    const before = state.sliceDoc(Math.max(0, from - marker.length), from)
    const after = state.sliceDoc(to, Math.min(doc.length, to + marker.length))
    if (before === marker && after === marker) {
      view.dispatch({
        selection: EditorSelection.cursor(to + marker.length),
        userEvent,
        scrollIntoView: true
      })
      return true
    }
    view.dispatch({
      changes: { from, to: from, insert: marker + marker },
      selection: EditorSelection.cursor(from + marker.length),
      userEvent,
      scrollIntoView: true
    })
    return true
  }

  const selected = state.sliceDoc(from, to)

  // 多行选区：逐行包裹/取消包裹（保留缩进与行尾空白，空行不动）
  if (selected.includes('\n')) {
    const edits = lineEdits(state, from, to)
    const nonEmpty = edits.filter((edit) => edit.oldText.trim().length > 0)
    if (nonEmpty.length === 0) return false
    const isWrapped = (text: string): boolean => {
      const { lead, tail } = trimBounds(text)
      const content = text.slice(lead, tail)
      return content.length > marker.length * 2 && content.startsWith(marker) && content.endsWith(marker)
    }
    const allWrapped = nonEmpty.every((edit) => isWrapped(edit.oldText))
    for (const edit of edits) {
      if (!edit.oldText.trim()) continue
      const { lead, tail } = trimBounds(edit.oldText)
      const content = edit.oldText.slice(lead, tail)
      const head = edit.oldText.slice(0, lead)
      const end = edit.oldText.slice(tail)
      if (allWrapped) {
        edit.newText = head + content.slice(marker.length, content.length - marker.length) + end
      } else if (!isWrapped(edit.oldText)) {
        edit.newText = head + marker + content + marker + end
      }
    }
    return applyLineEdits(view, edits, userEvent)
  }

  // 单行选区：选区自身带标记 → 去掉；选区紧邻两侧成对标记 → 去掉两侧标记；否则包裹
  if (selected.length > marker.length * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(marker.length, selected.length - marker.length)
    view.dispatch({
      changes: { from, to, insert: inner },
      selection: EditorSelection.range(from, from + inner.length),
      userEvent,
      scrollIntoView: true
    })
    return true
  }
  const before = state.sliceDoc(Math.max(0, from - marker.length), from)
  const after = state.sliceDoc(to, Math.min(doc.length, to + marker.length))
  if (before === marker && after === marker) {
    view.dispatch({
      changes: { from: from - marker.length, to: to + marker.length, insert: selected },
      selection: EditorSelection.range(from - marker.length, from - marker.length + selected.length),
      userEvent,
      scrollIntoView: true
    })
    return true
  }
  view.dispatch({
    changes: { from, to, insert: marker + selected + marker },
    selection: EditorSelection.range(from + marker.length, to + marker.length),
    userEvent,
    scrollIntoView: true
  })
  return true
}

export function toggleBold(view: EditorView): boolean {
  return toggleInline(view, '**', 'input.format.bold')
}

export function toggleItalic(view: EditorView): boolean {
  return toggleInline(view, '*', 'input.format.italic')
}

export function toggleInlineCode(view: EditorView): boolean {
  return toggleInline(view, '`', 'input.format.code')
}

/** 运行工具栏命令；操作后把焦点还给编辑器。 */
export function runFormatCommand(view: EditorView, command: FormatCommand): boolean {
  let handled = false
  switch (command) {
    case 'heading':
      handled = cycleHeading(view)
      break
    case 'bold':
      handled = toggleBold(view)
      break
    case 'italic':
      handled = toggleItalic(view)
      break
    case 'inline-code':
      handled = toggleInlineCode(view)
      break
    case 'bullet-list':
      handled = toggleBulletList(view)
      break
    case 'ordered-list':
      handled = toggleOrderedList(view)
      break
    case 'quote':
      handled = toggleQuote(view)
      break
    case 'hr':
      handled = insertDivider(view)
      break
  }
  view.focus()
  return handled
}

/** 编辑器内的格式快捷键（需以 Prec.high 挂载，优先于 defaultKeymap 的 Mod-i）。 */
export const formatKeymap: readonly KeyBinding[] = [
  { key: 'Mod-b', run: (view) => toggleBold(view), preventDefault: true },
  { key: 'Mod-i', run: (view) => toggleItalic(view), preventDefault: true },
  { key: 'Mod-e', run: (view) => toggleInlineCode(view), preventDefault: true }
]
