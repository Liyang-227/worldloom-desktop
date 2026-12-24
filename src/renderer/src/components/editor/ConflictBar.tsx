export interface ConflictBarProps {
  path: string
  canResolve: boolean
  onResolve(path: string, action: 'overwrite' | 'reload'): void
}

/**
 * 冲突提示条：黄旗 + 墨线，不含红色。两个选择：重新载入（丢弃本地改动）或覆盖保存（保留本地）。
 */
export function ConflictBar({ path, canResolve, onResolve }: ConflictBarProps) {
  return (
    <div className="wl-conflict" role="alert" aria-label="保存冲突">
      <span className="wl-conflict-flag" aria-hidden="true">
        !
      </span>
      <div className="wl-conflict-copy">
        <span className="ef-label wl-conflict-label">Conflict</span>
        <p className="wl-conflict-text">磁盘上的内容已被其他程序修改，保存前请选择保留哪一份。</p>
      </div>
      <div className="wl-conflict-actions">
        <button
          type="button"
          className="btn btn-small wl-conflict-btn"
          disabled={!canResolve}
          title="放弃本地改动，载入磁盘上的版本"
          onClick={() => onResolve(path, 'reload')}
        >
          重新载入
        </button>
        <button
          type="button"
          className="btn btn-small btn-primary wl-conflict-btn"
          disabled={!canResolve}
          title="保留本地内容并写入磁盘"
          onClick={() => onResolve(path, 'overwrite')}
        >
          覆盖保存
        </button>
      </div>
    </div>
  )
}

export default ConflictBar
