import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import './brand-ident.css'

/** Length of the MotionHarness export (30 fps · 5 s). Keep in sync with the GIF. */
export const BRAND_IDENT_DURATION_MS = 5000
const IDENT_EXIT_MS = 200

export interface BrandIdentProps {
  open: boolean
  onClose: () => void
}

/**
 * Live `prefers-reduced-motion` subscription. Motion's own hook snapshots the
 * preference once at module init, which is fine for CSS-like entrances but would
 * ignore a mid-session OS change (and Playwright's media emulation) for the GIF.
 */
function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)'
  const [reduce, setReduce] = useState<boolean>(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches
  )
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = (): void => setReduce(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return reduce
}

/**
 * Fullscreen brand ident player.
 *
 * The 5 s MotionHarness export is intentionally opt-in (welcome screen link or
 * command palette) rather than an automatic boot screen: writing sessions should
 * open instantly, and users who prefer reduced motion get the static poster.
 */
export function BrandIdent({ open, onClose }: BrandIdentProps): React.JSX.Element {
  const reduce = usePrefersReducedMotion()
  const skipRef = useRef<HTMLButtonElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusTimer = window.setTimeout(() => skipRef.current?.focus({ preventScroll: true }), 40)
    /* Small grace period after the 5 s GIF loop so the final frame lands before the exit fade. */
    const closeTimer = window.setTimeout(
      () => onCloseRef.current(),
      BRAND_IDENT_DURATION_MS + IDENT_EXIT_MS + 80
    )
    return () => {
      window.clearTimeout(focusTimer)
      window.clearTimeout(closeTimer)
      restoreRef.current?.focus?.({ preventScroll: true })
    }
  }, [open])

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="wl-ident"
          role="dialog"
          aria-modal="true"
          aria-label="Worldloom 品牌片头"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0.01 : 0.24, ease: [0.2, 0.7, 0.1, 1] }}
          onKeyDown={(event) => {
            /* The ident is modal: do not let global Ctrl+K / Ctrl+, shortcuts fire underneath. */
            event.stopPropagation()
            if (event.key === 'Escape') {
              event.preventDefault()
              onClose()
              return
            }
            if (event.key === 'Tab') {
              event.preventDefault()
              skipRef.current?.focus({ preventScroll: true })
            }
          }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onClose()
          }}
        >
          <div className="wl-ident-frame">
            <div className="wl-ident-top">
              <span className="wl-ident-tag">
                <i aria-hidden="true" />
                WORLDLOOM / BRAND IDENT
              </span>
              <span className="wl-ident-meta num">MOTIONHARNESS · 20 FPS · 00:05</span>
            </div>

            <div className="wl-ident-stage">
              <img
                className="wl-ident-img"
                src="./motion/worldloom-ident-poster.png"
                alt="Worldloom 织界 2026 品牌片头首帧"
                draggable={false}
              />
              {!reduce && (
                <img
                  key="ident-gif"
                  className="wl-ident-gif"
                  src="./motion/worldloom-ident.gif"
                  alt=""
                  draggable={false}
                />
              )}
              <span className="wl-ident-tick is-tl" aria-hidden="true" />
              <span className="wl-ident-tick is-tr" aria-hidden="true" />
              <span className="wl-ident-tick is-bl" aria-hidden="true" />
              <span className="wl-ident-tick is-br" aria-hidden="true" />
              <div className="wl-ident-progress" aria-hidden="true">
                <motion.i
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{
                    duration: reduce ? 0.01 : BRAND_IDENT_DURATION_MS / 1000,
                    ease: 'linear'
                  }}
                />
              </div>
            </div>

            <div className="wl-ident-foot">
              <p className="wl-ident-caption">
                以织为界 <span aria-hidden="true">/</span> 让片段的灵感彼此成章
              </p>
              <button
                ref={skipRef}
                type="button"
                className="wl-ident-skip"
                onClick={onClose}
                title="跳过片头（Esc）"
              >
                跳过片头
                <kbd>Esc</kbd>
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  )
}

export default BrandIdent
