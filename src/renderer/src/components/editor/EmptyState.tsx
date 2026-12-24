/**
 * 无标签或没有当前稿件时的空状态。
 * 不放按钮：选择与新建由左侧稿件栏负责；这里只用细线、空心编号与两行短文案占位。
 */
export function EmptyState() {
  return (
    <div className="wl-editor-empty loom-ground">
      <div className="wl-empty-frame" aria-hidden="true">
        <span className="wl-empty-num">00</span>
        <span className="wl-empty-axis" />
      </div>
      <div className="wl-empty-copy">
        <span className="ef-eyebrow">MANUSCRIPT</span>
        <h2 className="wl-empty-title">尚未打开稿件</h2>
        <p className="wl-empty-text">从左侧选择一篇稿件，或新建一份 Markdown。</p>
        <span className="ef-label wl-empty-meta">No manuscript open</span>
      </div>
    </div>
  )
}

export default EmptyState
