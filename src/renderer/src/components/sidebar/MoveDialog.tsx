import { useEffect, useId, useMemo, useState } from 'react'
import { CornerRightDown, Folder } from 'lucide-react'
import type { TreeNode } from '@shared/types'
import { dirname } from '@shared/paths'
import { errorMessage } from '../../lib/errors'
import { Modal } from '../common/Modal'

export interface MoveDialogProps {
  open: boolean
  node: TreeNode | null
  /** 项目里全部文件夹（按当前文件树顺序，POSIX 相对路径）。 */
  folderPaths: string[]
  onClose: () => void
  onMove: (path: string, targetDir: string) => Promise<void> | void
}

interface MoveDestination {
  /** '' 表示项目根目录 */
  path: string
  depth: number
  disabled: boolean
}

const ROOT_KEY = '\u0000root'

/**
 * 「移动到…」对话框：
 * - 目标列表 = 项目根目录 + 全部文件夹（排除自身与自己的子文件夹）；
 * - 当前所在目录置灰并标注「当前位置」，避免原地移动；
 * - 只负责选择目标并调用上层传入的 onMove，磁盘写入由上层完成。
 */
export function MoveDialog({ open, node, folderPaths, onClose, onMove }: MoveDialogProps) {
  const [target, setTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const radioName = useId()
  const nodePath = node?.path ?? ''

  const destinations = useMemo<MoveDestination[]>(() => {
    if (!node) return []
    const currentParent = dirname(node.path)
    const list: MoveDestination[] = [{ path: '', depth: 0, disabled: currentParent === '' }]
    for (const folderPath of folderPaths) {
      if (node.type === 'folder' && (folderPath === node.path || folderPath.startsWith(`${node.path}/`))) continue
      list.push({
        path: folderPath,
        depth: folderPath.split('/').length,
        disabled: folderPath === currentParent
      })
    }
    return list
  }, [node, folderPaths])

  const currentParent = node ? dirname(node.path) : ''
  const firstEnabled = destinations.find((item) => !item.disabled)?.path ?? null
  const hasEnabled = firstEnabled !== null
  // 选择的目标必须在当前列表里仍然有效（防止对话框打开期间外部刷新把目标文件夹删掉）
  const targetValid = target !== null && destinations.some((item) => item.path === target && !item.disabled)

  // 每次打开（或换了对象）都重置选择与错误，避免沿用上一次的目标。
  useEffect(() => {
    if (!open) return
    setTarget(null)
    setBusy(false)
    setError('')
  }, [open, nodePath])

  const handleClose = () => {
    if (busy) return
    onClose()
  }

  const handleConfirm = async () => {
    if (!node || !targetValid || busy) return
    setBusy(true)
    setError('')
    try {
      await onMove(node.path, target)
      onClose()
    } catch (cause) {
      setError(errorMessage(cause, '移动没有完成，请稍后重试。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open && node !== null}
      eyebrow="MOVE"
      title="移动到…"
      busy={busy}
      width={440}
      onClose={handleClose}
      description={
        node ? (
          <>
            把 <strong>{node.name}</strong> 移动到：
          </>
        ) : undefined
      }
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={handleClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleConfirm()}
            disabled={busy || !targetValid || !node}
          >
            {busy ? '正在移动…' : '移动到这里'}
          </button>
        </>
      }
    >
      <div className="move-current">
        <span className="ef-eyebrow">当前位置</span>
        <code className="move-current-path mono" title={node?.path}>
          /{currentParent || ' 项目根目录'}
        </code>
      </div>
      <div className="move-list" role="radiogroup" aria-label="目标文件夹">
        {destinations.map((option) => {
          const checked = target === option.path
          return (
            <label
              key={option.path === '' ? ROOT_KEY : option.path}
              className={`move-option${checked ? ' is-checked' : ''}${option.disabled ? ' is-disabled' : ''}`}
              style={{ paddingLeft: 10 + option.depth * 14 }}
              title={option.path === '' ? '项目根目录' : option.path}
            >
              <input
                type="radio"
                name={radioName}
                value={option.path}
                checked={checked}
                disabled={option.disabled || busy}
                onChange={() => setTarget(option.path)}
                data-autofocus={option.path === firstEnabled ? 'true' : undefined}
              />
              <span className="move-option-icon" aria-hidden="true">
                {option.path === '' ? <CornerRightDown size={13} /> : <Folder size={13} />}
              </span>
              <span className="move-option-name">{option.path === '' ? '项目根目录' : option.path}</span>
              {option.disabled && <span className="move-option-tag">当前位置</span>}
            </label>
          )
        })}
      </div>
      {!hasEnabled && (
        <p className="move-hint">没有其他可移动到的文件夹。可以先新建一个文件夹，再回来移动。</p>
      )}
      {error && (
        <div className="notice is-error modal-error" role="alert">
          {error}
        </div>
      )}
    </Modal>
  )
}

export default MoveDialog
