import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Copy, Minus, Square, X } from 'lucide-react'

export interface WindowControlsProps {
  /** Which top strip the buttons float over. */
  tone?: 'command' | 'paper'
}

/**
 * Frameless-window controls. The main process hides the native frame; these
 * buttons sit in the top-right 138×44 strip on every screen (splash, welcome
 * and workspace). They opt out of the native drag region so clicks land.
 */
export function WindowControls({ tone = 'command' }: WindowControlsProps): ReactNode {
  const [maximized, setMaximized] = useState(false)
  const api = typeof window !== 'undefined' ? window.worldloom?.window : undefined

  useEffect(() => {
    const win = window.worldloom?.window
    if (!win) return
    let alive = true
    if (typeof win.isMaximized === 'function') {
      void win
        .isMaximized()
        .then((value) => {
          if (alive) setMaximized(Boolean(value))
        })
        .catch(() => {
          /* state stays at its last known value */
        })
    }
    const off =
      typeof win.onMaximizeChange === 'function'
        ? win.onMaximizeChange((value) => {
            if (alive) setMaximized(Boolean(value))
          })
        : undefined
    return () => {
      alive = false
      off?.()
    }
  }, [])

  if (!api) return null

  // Render into <body> so the frameless window chrome stays above the shell
  // (which owns an isolation stacking context) and above modal scrims.
  return createPortal(
    <div
      className={`wl-win-controls is-${tone}`}
      role="group"
      aria-label="窗口控制"
      data-maximized={maximized ? 'true' : 'false'}
    >
      <button
        type="button"
        className="wl-win-btn"
        data-action="minimize"
        aria-label="最小化窗口"
        title="最小化"
        onClick={() => api.minimize()}
      >
        <Minus size={15} strokeWidth={1.8} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="wl-win-btn"
        data-action="maximize"
        aria-label={maximized ? '还原窗口' : '最大化窗口'}
        title={maximized ? '还原' : '最大化'}
        onClick={() => api.toggleMaximize()}
      >
        {maximized ? (
          <Copy size={13} strokeWidth={1.7} aria-hidden="true" />
        ) : (
          <Square size={12} strokeWidth={1.7} aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        className="wl-win-btn is-close"
        data-action="close"
        aria-label="关闭窗口"
        title="关闭"
        onClick={() => api.close()}
      >
        <X size={16} strokeWidth={1.8} aria-hidden="true" />
      </button>
    </div>,
    document.body
  )
}

export default WindowControls
