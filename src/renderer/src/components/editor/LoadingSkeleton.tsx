/**
 * 读取磁盘时的硬切骨架：静态色条，不做闪烁或脉动。
 */
export function LoadingSkeleton() {
  return (
    <div className="wl-editor-loading" role="status" aria-busy="true" aria-live="polite">
      <span className="sr-only">正在载入稿件…</span>
      <div className="wl-skeleton-sheet" aria-hidden="true">
        <span className="wl-skeleton-line wl-skeleton-title" />
        <span className="wl-skeleton-line" style={{ width: '92%' }} />
        <span className="wl-skeleton-line" style={{ width: '86%' }} />
        <span className="wl-skeleton-line" style={{ width: '94%' }} />
        <span className="wl-skeleton-line" style={{ width: '64%' }} />
        <span className="wl-skeleton-line wl-skeleton-gap" style={{ width: '78%' }} />
        <span className="wl-skeleton-line" style={{ width: '88%' }} />
        <span className="wl-skeleton-line" style={{ width: '52%' }} />
      </div>
    </div>
  )
}

export default LoadingSkeleton
