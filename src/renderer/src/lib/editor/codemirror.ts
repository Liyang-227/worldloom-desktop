import { HighlightStyle } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import type { Extension } from '@codemirror/state'
import { tags } from '@lezer/highlight'
import { fileKindFor } from '@shared/paths'

/** CodeMirror 内置搜索面板的中文文案 */
export const editorPhrases: Record<string, string> = {
  'Control character': '控制字符',
  'Go to line': '前往行',
  go: '前往',
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则表达式',
  'by word': '全词匹配',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'on line': '第',
  'replaced match on line $': '已替换第 $ 行的匹配项',
  'replaced $ matches': '已替换 $ 处匹配',
  'Delete line': '删除行',
  'Select line': '选择行',
  'Go to matching bracket': '跳到匹配括号',
  'fold line': '折叠',
  'unfold line': '展开'
}

export const editorPlaceholder = '在这里开始书写。'

/**
 * 编辑器内的 Markdown 语法高亮：只用 token 色（墨色梯度 + 纸色），
 * 标题粗体、强调、引用、代码、链接、列表、分隔线都用色彩变量，不引入彩色。
 */
export const editorHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: '700', fontSize: '1.32em', color: 'var(--ink)' },
  { tag: tags.heading2, fontWeight: '700', fontSize: '1.18em', color: 'var(--ink)' },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: '700', color: 'var(--ink)' },
  { tag: tags.strong, fontWeight: '700', color: 'var(--ink)' },
  { tag: tags.emphasis, fontStyle: 'italic', color: 'var(--ink-2)' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: 'var(--ink-3)' },
  { tag: tags.quote, color: 'var(--ink-2)' },
  { tag: [tags.monospace], fontFamily: 'var(--font-mono)', fontSize: '0.9em', color: 'var(--ink-2)' },
  { tag: [tags.link, tags.labelName], color: 'var(--ink-2)' },
  { tag: tags.url, color: 'var(--ink-3)' },
  { tag: [tags.processingInstruction, tags.contentSeparator], color: 'var(--ink-3)' },
  { tag: tags.list, color: 'var(--ink-3)' },
  { tag: tags.meta, color: 'var(--ink-3)' },
  { tag: tags.string, color: 'var(--ink-2)' }
])

/** Markdown 文件用 GFM 语言支持；.txt 等纯文本不加语法。 */
export function languageForPath(path: string): Extension {
  return fileKindFor(path) === 'text' ? [] : markdown({ base: markdownLanguage })
}
