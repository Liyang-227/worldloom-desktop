import { useMemo, type MouseEvent } from 'react'
import { openExternalLink, renderMarkdown } from '../../lib/editor/markdown'

export interface MarkdownPreviewProps {
  source: string
}

/**
 * 只读 Markdown 预览：marked(gfm) → DOMPurify → 受限外链。
 * 外链点击由这里统一拦截并交给预加载桥，不在页面内导航。
 */
export function MarkdownPreview({ source }: MarkdownPreviewProps) {
  const hasContent = source.trim().length > 0
  const html = useMemo(() => (hasContent ? renderMarkdown(source) : ''), [hasContent, source])

  const interceptLink = (event: MouseEvent<HTMLDivElement>): boolean => {
    const target = event.target as Element | null
    const anchor = target && typeof target.closest === 'function' ? target.closest('a') : null
    if (!anchor) return false
    event.preventDefault()
    const href = anchor.getAttribute('href') ?? ''
    openExternalLink(href)
    return true
  }

  return (
    <div className="wl-preview-scroll" role="region" aria-label="Markdown 预览" tabIndex={0}>
      {html ? (
        <article
          className="wl-markdown"
          onClick={interceptLink}
          onAuxClick={interceptLink}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <div className="wl-preview-empty">
          <span className="ef-eyebrow">PREVIEW</span>
          <p>这里还没有可预览的内容。</p>
        </div>
      )}
    </div>
  )
}

export default MarkdownPreview
