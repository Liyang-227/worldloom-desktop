import fs from 'node:fs/promises'
import type { Stats } from 'node:fs'
import type { FileContent, FileKind } from '@shared/types'
import { maxBytesForKind, mimeForImageName } from '@shared/paths'
import { WorkspaceError } from './workspace-error'

/** Extracted prose beyond this length is clipped for display and agent context alike. */
export const MAX_EXTRACTED_CHARS = 300_000

function normalizeExtracted(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Read any supported format into the unified FileContent shape.
 * Only markdown/text are editable; code, documents, PDFs and images are read-only views.
 */
export async function loadReadableFile(
  absPath: string,
  displayPath: string,
  kind: FileKind,
  stat: Stats
): Promise<FileContent> {
  const limit = maxBytesForKind(kind)
  if (stat.size > limit) {
    const mb = Math.round(limit / (1024 * 1024))
    throw new WorkspaceError(
      `文件过大（超过 ${mb}MB），无法读取：${displayPath}`,
      'TOO_LARGE'
    )
  }
  if (kind === 'markdown' || kind === 'text' || kind === 'code') {
    let content: string
    try {
      content = await fs.readFile(absPath, 'utf8')
    } catch (err) {
      throw new WorkspaceError(
        `读取文件失败：${displayPath}（${err instanceof Error ? err.message : String(err)}）`,
        'IO_ERROR'
      )
    }
    const result: FileContent = {
      path: displayPath,
      content,
      mtime: stat.mtimeMs,
      size: Buffer.byteLength(content, 'utf8'),
      fileKind: kind
    }
    if (kind === 'code') {
      result.readOnly = true
      result.note = '代码 / 配置文件以只读方式打开，可作为智能体上下文引用。'
    }
    return result
  }
  if (kind === 'image') {
    let data: Buffer
    try {
      data = await fs.readFile(absPath)
    } catch (err) {
      throw new WorkspaceError(
        `读取图片失败：${displayPath}（${err instanceof Error ? err.message : String(err)}）`,
        'IO_ERROR'
      )
    }
    const mediaType = mimeForImageName(absPath)
    return {
      path: displayPath,
      content: '',
      mtime: stat.mtimeMs,
      size: data.byteLength,
      fileKind: 'image',
      readOnly: true,
      mediaType,
      dataUrl: `data:${mediaType};base64,${data.toString('base64')}`,
      note: '图片以只读方式预览；可随对话发送给支持视觉的模型。'
    }
  }
  if (kind === 'document') {
    let raw: string
    try {
      const mammoth = await import('mammoth')
      const result = await mammoth.extractRawText({ path: absPath })
      raw = result.value
    } catch (err) {
      throw new WorkspaceError(
        `无法解析 DOCX 文件：${displayPath}（${err instanceof Error ? err.message : String(err)}）`,
        'IO_ERROR'
      )
    }
    const normalized = normalizeExtracted(raw)
    if (!normalized) {
      throw new WorkspaceError(
        '这个 DOCX 没有可提取的文字（可能只包含图片或表格），当前版本暂不支持解析。',
        'UNSUPPORTED_TYPE'
      )
    }
    return extractedResult(displayPath, stat, normalized, 'document', 'DOCX 文档 · 只读文本提取')
  }
  if (kind === 'pdf') {
    let text = ''
    let pages = 0
    try {
      const { extractText } = await import('unpdf')
      const data = await fs.readFile(absPath)
      const result = await extractText(new Uint8Array(data), { mergePages: true })
      text = result.text
      pages = result.totalPages
    } catch (err) {
      throw new WorkspaceError(
        `无法解析 PDF 文件：${displayPath}（${err instanceof Error ? err.message : String(err)}）`,
        'IO_ERROR'
      )
    }
    const normalized = normalizeExtracted(text)
    if (!normalized) {
      throw new WorkspaceError(
        '这个 PDF 没有可提取的文字（可能是扫描件或纯图片），当前版本暂不支持 OCR。',
        'UNSUPPORTED_TYPE'
      )
    }
    return extractedResult(
      displayPath,
      stat,
      normalized,
      'pdf',
      `PDF 文本提取 · 共 ${pages} 页 · 只读`
    )
  }
  throw new WorkspaceError(`暂不支持的文件类型：${displayPath}`, 'UNSUPPORTED_TYPE')
}

function extractedResult(
  displayPath: string,
  stat: Stats,
  text: string,
  kind: FileKind,
  label: string
): FileContent {
  const truncated = text.length > MAX_EXTRACTED_CHARS
  const content = truncated
    ? `${text.slice(0, MAX_EXTRACTED_CHARS)}\n\n…（内容过长，已截断；原文约 ${text.length.toLocaleString('zh-CN')} 字）`
    : text
  return {
    path: displayPath,
    content,
    mtime: stat.mtimeMs,
    size: stat.size,
    fileKind: kind,
    readOnly: true,
    truncated,
    note: truncated ? `${label} · 内容已截断` : `${label}`
  }
}
