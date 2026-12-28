import { useMemo } from 'react'
import { BookOpen, Columns2, Eye, PenLine } from 'lucide-react'
import { countCharacters, countWords } from '@shared/text'
import { formatCount, modKeyLabel } from '../../lib/format'
import { directoryOf, fileNameOf } from '../../lib/editor/path'
import { formatSavedAt } from '../../lib/editor/time'
import type { EditorTab, EditorViewMode } from './types'

export interface EditorHeaderProps {
  tab: EditorTab
  /** 实际生效的模式（窄容器下 split 会退化为最近使用的一侧） */
  effectiveMode: EditorViewMode
  wide: boolean
  /** 仅用户主动保存完成后短暂出现 */
  flash: { nonce: number } | null
  onModeChange(mode: EditorViewMode): void
  onSave(): void
}

interface ModeOption {
  id: EditorViewMode
  label: string
  title: string
  icon: typeof PenLine
}

const MODE_OPTIONS: readonly ModeOption[] = [
  { id: 'edit', label: '编辑', title: '只看编辑区', icon: PenLine },
  { id: 'split', label: '分栏', title: '左侧编辑，右侧预览', icon: Columns2 },
  { id: 'preview', label: '预览', title: '只看排版预览', icon: Eye }
]

const KIND_LABELS: Record<string, string> = {
  markdown: 'Markdown 稿件',
  text: 'TXT 纯文本',
  code: '代码 / 配置文本',
  document: 'DOCX 文档',
  pdf: 'PDF 文档',
  image: '图片预览'
}

/**
 * 文件头：MANUSCRIPT 眉标、文件名/目录、保存状态与字数统计；
 * 右侧是视图模式切换与保存主按钮（每组唯一的黄/墨主按钮）。
 */
export function EditorHeader({
  tab,
  effectiveMode,
  wide,
  flash,
  onModeChange,
  onSave
}: EditorHeaderProps) {
  const mod = modKeyLabel()
  const name = fileNameOf(tab.path)
  const dir = directoryOf(tab.path)
  const loading = !!tab.loading
  const saving = !!tab.saving && !loading
  const editableKind = !tab.fileKind || tab.fileKind === 'markdown' || tab.fileKind === 'text'
  const readOnly = tab.readOnly === true || !editableKind

  const { words, chars } = useMemo(() => {
    if (loading) return { words: 0, chars: 0 }
    return { words: countWords(tab.content), chars: countCharacters(tab.content) }
  }, [loading, tab.content])

  let statusState: 'loading' | 'saving' | 'dirty' | 'saved' | 'error'
  let statusLabel: string
  if (loading) {
    statusState = 'loading'
    statusLabel = '载入中'
  } else if (saving) {
    statusState = 'saving'
    statusLabel = '保存中'
  } else if (tab.saveError && tab.dirty) {
    statusState = 'error'
    statusLabel = '保存失败 · 内容尚未写入磁盘'
  } else if (readOnly) {
    statusState = 'saved'
    statusLabel = `只读 · ${KIND_LABELS[tab.fileKind ?? ''] ?? '外部格式'}`
  } else if (tab.dirty) {
    statusState = 'dirty'
    statusLabel = '未保存'
  } else {
    statusState = 'saved'
    statusLabel = formatSavedAt(tab.mtime)
  }

  const saveDisabled = loading || saving || !tab.dirty || !!tab.conflict
  const saveLabel = saving ? '保存中' : flash ? '已保存' : '保存'
  const saveTitle = tab.conflict
    ? '存在冲突，请先选择保留哪一份'
    : saving
      ? '正在保存…'
      : `保存稿件（${mod}+S）`

  const visibleModes = wide ? MODE_OPTIONS : MODE_OPTIONS.filter((option) => option.id !== 'split')

  return (
    <header className="wl-editor-header">
      <div className="wl-header-id">
        <span className="ef-eyebrow wl-header-eyebrow">MANUSCRIPT</span>
        <div className="wl-header-title-row">
          <h2 className="wl-header-name" title={tab.path}>
            {name}
          </h2>
          {dir ? (
            <span className="wl-header-dir mono" title={tab.path}>
              {dir}
            </span>
          ) : null}
        </div>
        <div className="wl-header-meta">
          <span className="wl-header-status" data-state={statusState} aria-live="polite">
            {statusLabel}
          </span>
          <span className="wl-header-meta-sep" aria-hidden="true" />
          <span
            className="wl-header-count num"
            title={loading ? '正在载入' : `${words} 字，${chars} 字符`}
          >
            {loading ? '—' : `${formatCount(words)} 字 / ${formatCount(chars)} 字符`}
          </span>
        </div>
      </div>

      <div className="wl-header-actions">
        {readOnly ? (
          <span className="wl-readonly-badge" title={tab.note || '该格式只读预览，不会写回原文件'}>
            <BookOpen size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>只读预览 · {KIND_LABELS[tab.fileKind ?? ''] ?? '外部格式'}</span>
          </span>
        ) : (
          <>
            <div className="wl-mode-switch" role="group" aria-label="视图模式">
              {visibleModes.map((option) => {
                const Icon = option.icon
                const active = effectiveMode === option.id
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`wl-mode-btn${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    title={option.title}
                    onClick={() => onModeChange(option.id)}
                  >
                    <Icon size={14} strokeWidth={2} aria-hidden="true" />
                    <span>{option.label}</span>
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              className={`btn btn-primary wl-save-btn${saving ? ' is-saving' : ''}${flash ? ' is-flash' : ''}`}
              disabled={saveDisabled}
              aria-busy={saving || undefined}
              aria-label={saving ? '正在保存稿件' : flash ? '已保存' : '保存稿件'}
              title={saveTitle}
              onClick={onSave}
            >
              <span className="wl-save-overlays" aria-hidden="true">
                {saving ? <span className="wl-save-hatch" /> : null}
                {flash ? <span key={flash.nonce} className="wl-save-sweep" /> : null}
              </span>
              <span className="wl-save-label">{saveLabel}</span>
            </button>
          </>
        )}
      </div>
    </header>
  )
}

export default EditorHeader
