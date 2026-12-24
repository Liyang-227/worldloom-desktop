import DOMPurify from 'dompurify'
import { Marked } from 'marked'

const marked = new Marked({ gfm: true, breaks: true })

/** 只允许 http/https 的绝对外链，其余（javascript:、data:、相对路径）一律拒绝。 */
export function resolveExternalUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
  } catch {
    return null
  }
  return null
}

interface WorldloomBridge {
  app?: { openExternal?: (url: string) => unknown }
}

/** 通过预加载桥打开外部链接；没有桥或非 http/https 时返回 false。 */
export function openExternalLink(href: string): boolean {
  const url = resolveExternalUrl(href)
  if (!url) return false
  const bridge = (window as unknown as { worldloom?: WorldloomBridge }).worldloom
  const app = bridge?.app
  if (app && typeof app.openExternal === 'function') {
    app.openExternal(url)
    return true
  }
  return false
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 把 Markdown 源文转为可安全渲染的 HTML 字符串。
 * marked(gfm) 解析 → DOMPurify 清洗 → 为预览排版补充少量包装（表格滚动、代码语言标签、
 * 外链校验、图片懒加载、任务复选框只读）。
 */
export function renderMarkdown(source: string): string {
  if (typeof document === 'undefined') return ''
  let rawHtml: string
  try {
    rawHtml = marked.parse(source, { async: false }) as string
  } catch {
    rawHtml = `<pre>${escapeHtml(source)}</pre>`
  }

  const cleaned = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style', 'id', 'tabindex']
  }) as string

  const template = document.createElement('template')
  template.innerHTML = cleaned
  const root = template.content

  // 宽表格用滚动容器包起来，避免撑破版心
  root.querySelectorAll('table').forEach((table) => {
    const wrap = document.createElement('div')
    wrap.className = 'wl-tablewrap'
    table.parentNode?.insertBefore(wrap, table)
    wrap.appendChild(table)
  })

  // 代码块语言标签
  root.querySelectorAll('pre > code').forEach((code) => {
    const match = /(?:^|\s)language-([\w-]+)/.exec(code.getAttribute('class') ?? '')
    if (match) code.parentElement?.setAttribute('data-lang', match[1])
  })

  // 外链只保留 http/https，点击由预览层统一拦截
  root.querySelectorAll('a[href]').forEach((anchor) => {
    const href = resolveExternalUrl(anchor.getAttribute('href') ?? '')
    if (href) {
      anchor.setAttribute('href', href)
      anchor.setAttribute('data-external-link', '')
    } else {
      anchor.removeAttribute('href')
    }
  })

  root.querySelectorAll('img').forEach((img) => {
    img.setAttribute('loading', 'lazy')
    img.setAttribute('decoding', 'async')
  })

  root.querySelectorAll('input[type="checkbox"]').forEach((input) => {
    input.setAttribute('disabled', '')
  })

  const container = document.createElement('div')
  container.appendChild(root)
  return container.innerHTML
}
