import { useEffect, useState } from 'react'
import { AnimatePresence, motion, type MotionProps } from 'motion/react'
import './splash.css'

export interface BootSplashProps {
  /** Owned by App. `true` mounts the overlay; flipping to `false` plays the curtain exit. */
  visible: boolean
  /** Bootstrap has finished: every step closes and the progress rail fills to 100%. */
  ready: boolean
}

/* Motion curves mirror styles/tokens.css: snap / mech / ease. */
const SNAP: [number, number, number, number] = [0.16, 1, 0.3, 1]
const MECH: [number, number, number, number] = [0.7, 0, 0.2, 1]
const EASE: [number, number, number, number] = [0.2, 0.7, 0.1, 1]

/** The three real boot phases; each one lasts STEP_MS so the whole sequence runs 1.44 s. */
const BOOT_STEPS: ReadonlyArray<{ label: string; en: string }> = [
  { label: '读取本地设置', en: 'SETTINGS' },
  { label: '整理工作台', en: 'WORKBENCH' },
  { label: '收束稿件索引', en: 'INDEX' }
]
const STEP_MS = 480
const SEQUENCE_MS = STEP_MS * BOOT_STEPS.length

/** Tiny telemetry corners — editorial colophon, not fake system output. */
const TELEMETRY: ReadonlyArray<{ pos: 'tl' | 'tr' | 'bl' | 'br'; text: string }> = [
  { pos: 'tl', text: 'WL / WORLDLOOM' },
  { pos: 'tr', text: 'BOOT · 2026' },
  { pos: 'bl', text: 'WORLDLOOM / 织界' },
  { pos: 'br', text: 'LOCAL-FIRST NARRATIVE DESK' }
]

/**
 * Live `prefers-reduced-motion` subscription. Motion's own hook snapshots the
 * preference once, which would ignore a mid-session OS change or Playwright's
 * media emulation during an e2e run.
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

/** Quiet fade + rise for a block; skipped entirely under reduced motion. */
function enterFade(reduce: boolean, delay: number, distance = 10, duration = 0.36): MotionProps {
  if (reduce) return { initial: false }
  return {
    initial: { opacity: 0, y: distance },
    animate: { opacity: 1, y: 0 },
    transition: { duration, ease: SNAP, delay }
  }
}

/** Headline lines slide up from behind a hard mask edge. */
function lineIn(reduce: boolean, delay: number): MotionProps {
  if (reduce) return { initial: false }
  return {
    initial: { y: '112%' },
    animate: { y: '0%' },
    transition: { duration: 0.64, ease: MECH, delay }
  }
}

function BootMark(): React.JSX.Element {
  const [ok, setOk] = useState(true)
  if (ok) {
    return (
      <img
        className="wl-boot-mark"
        /* Relative path: works on the Vite dev server and under file:// in the packaged app. */
        src="./brand/worldloom-mark.svg"
        alt=""
        draggable={false}
        onError={() => setOk(false)}
      />
    )
  }
  return (
    <span className="wl-boot-mark-fallback" aria-hidden="true">
      <svg viewBox="0 0 30 30" width="30" height="30" focusable="false">
        <rect x="1" y="1" width="28" height="28" fill="var(--signal, #ecff3a)" />
        <path
          d="M5 9 L10 21 L15 13 L20 21 L25 9"
          fill="none"
          stroke="#161616"
          strokeWidth="2.6"
          strokeLinejoin="miter"
        />
      </svg>
    </span>
  )
}

interface SplashLayerProps {
  ready: boolean
  reduce: boolean
}

function SplashLayer({ ready, reduce }: SplashLayerProps): React.JSX.Element {
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (reduce) return
    const started = performance.now()
    const timer = window.setInterval(() => {
      const next = Math.min(performance.now() - started, SEQUENCE_MS + 240)
      setElapsed(next)
      if (next >= SEQUENCE_MS + 240) window.clearInterval(timer)
    }, 70)
    return () => window.clearInterval(timer)
  }, [reduce])

  /*
   * `ready` gates completion, but the three-step pacing lives here: App flips
   * ready the moment bootstrap resolves (often in well under a second) and then
   * keeps the overlay mounted for SPLASH_MIN_MS. Letting the sequence run its
   * full 1.44 s before the rail closes at 100% is what makes the boot states
   * readable; a slow bootstrap simply holds the last step below 100% until it
   * resolves. Reduced motion skips the pacing and shows the final frame at once.
   */
  const sequenceDone = elapsed >= SEQUENCE_MS
  const finished = reduce ? ready : sequenceDone && ready
  const activeIndex = finished
    ? BOOT_STEPS.length
    : reduce
      ? BOOT_STEPS.length - 1
      : Math.min(BOOT_STEPS.length - 1, Math.floor(elapsed / STEP_MS))
  const progress = finished
    ? 1
    : reduce
      ? 0.82
      : Math.min(0.94, 0.08 + 0.86 * Math.min(1, elapsed / SEQUENCE_MS))
  const pct = Math.round(progress * 100)
  const currentStep = BOOT_STEPS[Math.min(activeIndex, BOOT_STEPS.length - 1)]
  const statusText = finished ? '工作台就绪' : `正在${currentStep.label}…`

  return (
    <motion.div
      className="wl-boot"
      role="status"
      aria-live="polite"
      aria-label="正在启动 Worldloom"
      data-ready={finished ? 'true' : 'false'}
      /*
       * Hold the layer for the full curtain beat. The shutters, rail and copy run
       * their own exits underneath; the 1 → 0.999 step is imperceptible but keeps
       * AnimatePresence waiting for the 0.6 s exit even if the browser skips a
       * same-value animation.
       */
      exit={
        reduce
          ? { opacity: 0, transition: { duration: 0.12, ease: EASE } }
          : { opacity: 0.999, transition: { duration: 0.6, ease: EASE } }
      }
    >
      {/* Two ink shutters form the field; on exit they part like a loom curtain. */}
      <motion.div
        className="wl-boot-shutter is-top"
        aria-hidden="true"
        exit={
          reduce
            ? undefined
            : { y: '-101%', transition: { duration: 0.52, ease: MECH, delay: 0.04 } }
        }
      />
      <motion.div
        className="wl-boot-shutter is-bottom"
        aria-hidden="true"
        exit={
          reduce
            ? undefined
            : { y: '101%', transition: { duration: 0.52, ease: MECH, delay: 0.04 } }
        }
      />

      <motion.div
        className="wl-boot-grid"
        aria-hidden="true"
        exit={reduce ? undefined : { opacity: 0, transition: { duration: 0.16, ease: EASE } }}
      />
      <motion.div
        className="wl-boot-beam"
        aria-hidden="true"
        exit={reduce ? undefined : { opacity: 0, transition: { duration: 0.2, ease: EASE } }}
      />

      {/* Tri-colour signal rail, wiped in segment by segment. */}
      <div className="wl-boot-tri" aria-hidden="true">
        {[0, 1, 2].map((index) => (
          <motion.i
            key={index}
            initial={reduce ? false : { scaleX: 0 }}
            animate={{ scaleX: 1 }}
            exit={reduce ? undefined : { scaleX: 0, transition: { duration: 0.2, ease: MECH } }}
            transition={
              reduce ? { duration: 0 } : { duration: 0.46, ease: MECH, delay: 0.04 + index * 0.07 }
            }
          />
        ))}
      </div>

      <motion.div
        className="wl-boot-frame"
        exit={reduce ? undefined : { opacity: 0, y: -12, transition: { duration: 0.2, ease: EASE } }}
      >
        <motion.div className="wl-boot-brand" {...enterFade(reduce, 0.08)}>
          <BootMark />
          <span className="wl-boot-brand-name">WORLDLOOM</span>
          <span className="wl-boot-brand-rule" aria-hidden="true" />
          <span className="wl-boot-brand-cn">织界</span>
        </motion.div>

        <p className="wl-boot-title">
          <span className="wl-boot-line">
            <motion.span className="wl-boot-line-in" {...lineIn(reduce, 0.2)}>
              把散落的设定，
            </motion.span>
          </span>
          <span className="wl-boot-line">
            <motion.span className="wl-boot-line-in" {...lineIn(reduce, 0.3)}>
              织成<span className="wl-boot-hl">可续写</span>的世界。
            </motion.span>
          </span>
        </p>

        <motion.div className="wl-boot-meta" {...enterFade(reduce, 0.44, 8)}>
          <ol className="wl-boot-steps" aria-label="启动步骤">
            {BOOT_STEPS.map((step, index) => {
              const done = ready || index < activeIndex
              const active = !done && index === activeIndex
              return (
                <motion.li
                  key={step.label}
                  className={`wl-boot-step${done ? ' is-done' : ''}${active ? ' is-active' : ''}`}
                  data-state={done ? 'done' : active ? 'active' : 'waiting'}
                  {...enterFade(reduce, 0.46 + index * 0.06, 6, 0.3)}
                >
                  <span className="wl-boot-step-rail" aria-hidden="true">
                    <motion.i
                      initial={false}
                      animate={{ scaleX: done ? 1 : active ? 0.5 : 0 }}
                      transition={reduce ? { duration: 0 } : { duration: 0.34, ease: MECH }}
                    />
                  </span>
                  <span className="wl-boot-step-no num" aria-hidden="true">
                    0{index + 1}
                  </span>
                  <span className="wl-boot-step-label">{step.label}</span>
                  <span className="wl-boot-step-en mono" aria-hidden="true">
                    {step.en}
                  </span>
                </motion.li>
              )
            })}
          </ol>

          <div
            className="wl-boot-rail"
            role="progressbar"
            aria-label="启动进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <motion.i
              className="wl-boot-rail-fill"
              aria-hidden="true"
              initial={false}
              animate={{ scaleX: progress }}
              transition={reduce ? { duration: 0 } : { duration: 0.42, ease: MECH }}
            />
          </div>

          <div className="wl-boot-statusrow">
            <p className="wl-boot-status">{statusText}</p>
            <span className="wl-boot-pct num" aria-hidden="true">
              {String(pct).padStart(3, '0')}%
            </span>
          </div>
        </motion.div>
      </motion.div>

      {TELEMETRY.map((item) => (
        <motion.span
          key={item.pos}
          className={`wl-boot-tele is-${item.pos} mono`}
          aria-hidden="true"
          {...enterFade(reduce, 0.12, 6, 0.4)}
          exit={reduce ? undefined : { opacity: 0, transition: { duration: 0.14, ease: EASE } }}
        >
          {item.text}
        </motion.span>
      ))}
    </motion.div>
  )
}

/**
 * Boot overlay for the first paint. Fills the window above welcome and the
 * workspace, captures pointer input while visible, and parts like a curtain
 * (two ink shutters sliding apart) when App flips `visible` to false.
 *
 * Usage: keep it mounted and toggle props —
 *   <BootSplash visible={splashVisible} ready={bootstrapReady} />
 * App decides the minimum hold (~1.5 s) and when to hide it (also on error).
 */
export function BootSplash({ visible, ready }: BootSplashProps): React.JSX.Element {
  const reduce = usePrefersReducedMotion()
  return (
    <AnimatePresence>
      {visible && <SplashLayer key="boot-splash" ready={ready} reduce={reduce} />}
    </AnimatePresence>
  )
}

export default BootSplash
