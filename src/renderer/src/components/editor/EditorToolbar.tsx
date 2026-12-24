import type { ComponentType, KeyboardEvent, MouseEvent } from 'react'
import {
  Bold,
  Code,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Quote,
  Search
} from 'lucide-react'
import { modKeyLabel } from '../../lib/format'
import type { FormatCommand } from '../../lib/editor/format'

export interface EditorToolbarProps {
  /** 0 正文 / 1–6 标题 / -1 选区混合 */
  headingLevel: number
  onCommand(command: FormatCommand): void
  onFind(): void
}

interface ToolSpec {
  command: FormatCommand
  title: string
  icon: ComponentType<{ size?: number | string; strokeWidth?: number; 'aria-hidden'?: boolean | 'true' | 'false' }>
}

const INLINE_TOOLS: readonly ToolSpec[] = [
  { command: 'bold', title: '粗体', icon: Bold },
  { command: 'italic', title: '斜体', icon: Italic },
  { command: 'inline-code', title: '行内代码', icon: Code }
]

const BLOCK_TOOLS: readonly ToolSpec[] = [
  { command: 'bullet-list', title: '无序列表', icon: List },
  { command: 'ordered-list', title: '有序列表', icon: ListOrdered },
  { command: 'quote', title: '引用', icon: Quote }
]

/**
 * Markdown 编辑工具栏：只做源码级包裹/行前缀，不做通用富文本。
 * mousedown 阻止默认行为，点击后焦点留在编辑器里。
 */
export function EditorToolbar({ headingLevel, onCommand, onFind }: EditorToolbarProps) {
  const mod = modKeyLabel()
  const shownLevel = headingLevel === 1 ? 1 : headingLevel === 2 ? 2 : headingLevel === 3 ? 3 : 0
  const HeadingIcon = shownLevel === 1 ? Heading1 : shownLevel === 2 ? Heading2 : shownLevel === 3 ? Heading3 : Heading
  const headingTitle =
    shownLevel === 0
      ? '标题 1'
      : shownLevel === 1
        ? '标题 1（再次点击切到标题 2）'
        : shownLevel === 2
          ? '标题 2（再次点击切到标题 3）'
          : '标题 3（再次点击切回正文）'

  const handleMouseDown = (event: MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault()
  }

  const handleToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const { key } = event
    if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (current < 0 || buttons.length === 0) return
    event.preventDefault()
    let next = current
    if (key === 'ArrowRight') next = (current + 1) % buttons.length
    else if (key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length
    else if (key === 'Home') next = 0
    else next = buttons.length - 1
    buttons[next]?.focus()
  }

  return (
    <div
      className="wl-toolbar"
      role="toolbar"
      aria-label="格式工具栏"
      aria-orientation="horizontal"
      onKeyDown={handleToolbarKeyDown}
    >
      <button
        type="button"
        className="icon-btn wl-tool-btn"
        aria-label={headingTitle}
        aria-pressed={shownLevel > 0}
        title={headingTitle}
        onMouseDown={handleMouseDown}
        onClick={() => onCommand('heading')}
      >
        <HeadingIcon size={17} strokeWidth={1.9} aria-hidden="true" />
      </button>

      <span className="wl-toolbar-sep" role="separator" aria-orientation="vertical" />

      {INLINE_TOOLS.map((tool) => {
        const Icon = tool.icon
        const shortcut = tool.command === 'bold' ? `（${mod}+B）` : tool.command === 'italic' ? `（${mod}+I）` : tool.command === 'inline-code' ? `（${mod}+E）` : ''
        const title = `${tool.title}${shortcut}`
        return (
          <button
            key={tool.command}
            type="button"
            className="icon-btn wl-tool-btn"
            aria-label={tool.title}
            title={title}
            onMouseDown={handleMouseDown}
            onClick={() => onCommand(tool.command)}
          >
            <Icon size={17} strokeWidth={1.9} aria-hidden="true" />
          </button>
        )
      })}

      <span className="wl-toolbar-sep" role="separator" aria-orientation="vertical" />

      {BLOCK_TOOLS.map((tool) => {
        const Icon = tool.icon
        return (
          <button
            key={tool.command}
            type="button"
            className="icon-btn wl-tool-btn"
            aria-label={tool.title}
            title={tool.title}
            onMouseDown={handleMouseDown}
            onClick={() => onCommand(tool.command)}
          >
            <Icon size={17} strokeWidth={1.9} aria-hidden="true" />
          </button>
        )
      })}

      <span className="wl-toolbar-sep" role="separator" aria-orientation="vertical" />

      <button
        type="button"
        className="icon-btn wl-tool-btn"
        aria-label="分隔线"
        title="分隔线"
        onMouseDown={handleMouseDown}
        onClick={() => onCommand('hr')}
      >
        <Minus size={17} strokeWidth={1.9} aria-hidden="true" />
      </button>

      <span className="wl-toolbar-spacer" />

      <button
        type="button"
        className="icon-btn wl-tool-btn"
        aria-label="在当前稿件中查找"
        title={`在当前稿件中查找（${mod}+F）`}
        onMouseDown={handleMouseDown}
        onClick={onFind}
      >
        <Search size={16} strokeWidth={1.9} aria-hidden="true" />
      </button>
    </div>
  )
}

export default EditorToolbar
