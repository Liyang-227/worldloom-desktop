import { useState } from 'react'
import { ArrowRight, BookOpen, FolderOpen, Play, Settings2 } from 'lucide-react'
import { motion, useReducedMotion, type MotionProps } from 'motion/react'
import type { RecentProject } from '@shared/types'
import './welcome.css'

export interface WelcomeScreenProps {
  recentProjects: RecentProject[]
  version: string
  busy?: boolean
  onOpenFolder: () => void
  onCreateSample: () => void
  onOpenRecent: (root: string) => void
  onOpenSettings: () => void
  /** Opt-in MotionHarness brand ident (5 s), opened from the art plate or the command palette. */
  onPlayIdent?: () => void
}

/* Motion curves mirror styles/tokens.css: snap / mech / ease. */
const SNAP: [number, number, number, number] = [0.16, 1, 0.3, 1]
const MECH: [number, number, number, number] = [0.7, 0, 0.2, 1]
const EASE: [number, number, number, number] = [0.2, 0.7, 0.1, 1]

/** A quiet rise + fade for fields, buttons and workflow columns. */
function rise(reduce: boolean | null, delay: number, duration = 0.34, distance = 10): MotionProps {
  if (reduce) return { initial: false }
  return {
    initial: { opacity: 0, y: distance },
    animate: { opacity: 1, y: 0 },
    transition: { duration, ease: SNAP, delay }
  }
}

/** Uncover a block behind a hard edge. */
function wipeIn(
  reduce: boolean | null,
  delay: number,
  duration = 0.34,
  from: 'left' | 'right' | 'top' = 'left'
): MotionProps {
  if (reduce) return { initial: false }
  const hidden =
    from === 'left'
      ? 'inset(0 100% 0 0)'
      : from === 'right'
        ? 'inset(0 0 0 100%)'
        : 'inset(0 0 100% 0)'
  const shown = from === 'top' ? 'inset(-4% 0 0 0)' : 'inset(0 -4% 0 0)'
  return {
    initial: { opacity: 0, clipPath: hidden },
    animate: { opacity: 1, clipPath: shown },
    transition: { duration, ease: MECH, delay }
  }
}

/** The wordmark is driven in behind a shutter: clip + a short push. */
function driveIn(reduce: boolean | null, delay: number): MotionProps {
  if (reduce) return { initial: false }
  return {
    initial: { clipPath: 'inset(0 100% 0 0)', x: -16 },
    animate: { clipPath: 'inset(0 -6% 0 0)', x: 0 },
    transition: { duration: 0.62, ease: MECH, delay }
  }
}

function pad2(value: number): string {
  return String(Math.max(0, value)).padStart(2, '0')
}

/** 2026.12.24 22:10 — local time; unparseable timestamps degrade to a dash. */
function formatOpened(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}.${two(date.getMonth() + 1)}.${two(date.getDate())} ${two(
    date.getHours()
  )}:${two(date.getMinutes())}`
}

/* Fallback loom drawing — only drawn while ./brand/welcome-weave.svg is absent. */
const LOOM_WARP_X = Array.from({ length: 23 }, (_, index) => 24 + index * 24)
const LOOM_WEFT_Y = Array.from({ length: 26 }, (_, index) => 20 + index * 24)
const LOOM_SPOKES = Array.from({ length: 24 }, (_, index) => (index * Math.PI) / 12)
const LOOM_PAPER_Y = Array.from({ length: 6 }, (_, index) => 482 + index * 19)
const LOOM_BARS_X = Array.from({ length: 5 }, (_, index) => 72 + index * 34)
const LOOM_HATCH = Array.from({ length: 12 }, (_, index) => index)

function LoomFallback(): React.JSX.Element {
  return (
    <svg
      className="wl-loom"
      viewBox="0 0 560 640"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <g className="wl-loom-grid">
        {LOOM_WARP_X.map((x) => (
          <line key={`w${x}`} x1={x} y1="0" x2={x} y2="640" />
        ))}
        {LOOM_WEFT_Y.map((y) => (
          <line key={`f${y}`} x1="0" y1={y} x2="560" y2={y} />
        ))}
      </g>
      <g className="wl-loom-rings">
        <circle cx="352" cy="236" r="232" />
        <circle cx="352" cy="236" r="188" strokeDasharray="2 7" />
        <circle cx="352" cy="236" r="144" />
        <circle cx="352" cy="236" r="100" />
        <circle cx="352" cy="236" r="56" />
      </g>
      <g className="wl-loom-spokes">
        {LOOM_SPOKES.map((angle, index) => (
          <line
            key={`s${index}`}
            x1={352 + Math.cos(angle) * 56}
            y1={236 + Math.sin(angle) * 56}
            x2={352 + Math.cos(angle) * 232}
            y2={236 + Math.sin(angle) * 232}
          />
        ))}
      </g>
      <g className="wl-loom-axis">
        <line x1="352" y1="0" x2="352" y2="640" strokeDasharray="4 6" />
        <line x1="0" y1="236" x2="560" y2="236" strokeDasharray="4 6" />
      </g>
      <path className="wl-loom-ink" d="M36 438 H248 V598 H66 L36 568 Z" />
      <g className="wl-loom-paper-bars">
        {LOOM_BARS_X.map((x) => (
          <rect key={`b${x}`} x={x} y="452" width="14" height="14" />
        ))}
      </g>
      <g className="wl-loom-paper-lines">
        {LOOM_PAPER_Y.map((y) => (
          <line key={`p${y}`} x1="36" y1={y} x2="248" y2={y} />
        ))}
      </g>
      <path className="wl-loom-signal" d="M278 494 H372 V562 H278 Z" />
      <rect className="wl-loom-signal" x="36" y="36" width="16" height="16" />
      <g className="wl-loom-hatch">
        {LOOM_HATCH.map((index) => (
          <line key={`d${index}`} x1={424 + index * 14} y1="606" x2="560" y2="470" />
        ))}
      </g>
      <circle className="wl-loom-ring-solid" cx="96" cy="264" r="34" />
    </svg>
  )
}

function BrandMark(): React.JSX.Element {
  const [ok, setOk] = useState(true)
  if (ok) {
    return (
      <img
        className="wl-mark-img"
        /* Relative path: works both on the Vite dev server and under file:// in the packaged app. */
        src="./brand/worldloom-mark.svg"
        alt=""
        draggable={false}
        onError={() => setOk(false)}
      />
    )
  }
  return (
    <span className="wl-mark-fallback" aria-hidden="true">
      <svg viewBox="0 0 20 20" width="20" height="20" focusable="false">
        <rect x="1.5" y="1.5" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M1.5 7H18.5M1.5 13H18.5M7 1.5V18.5M13 1.5V18.5" stroke="currentColor" strokeWidth="1.1" />
        <rect x="13" y="13" width="5.5" height="5.5" fill="var(--signal)" stroke="currentColor" strokeWidth="1" />
      </svg>
    </span>
  )
}

const WORKFLOWS: ReadonlyArray<{ no: string; cn: string; en: string; copy: string }> = [
  {
    no: '01',
    cn: '写',
    en: 'WRITE',
    copy: '本地 Markdown/TXT，自动保存，离开也不丢。'
  },
  {
    no: '02',
    cn: '问',
    en: 'ASK',
    copy: '项目智能体先读你的设定，再把建议交给你确认。'
  },
  {
    no: '03',
    cn: '留',
    en: 'KEEP',
    copy: '所有采纳的修改都留在普通文件里，不使用私有格式。'
  }
]

export function WelcomeScreen({
  recentProjects,
  version,
  busy = false,
  onOpenFolder,
  onCreateSample,
  onOpenRecent,
  onOpenSettings,
  onPlayIdent
}: WelcomeScreenProps): React.JSX.Element {
  const reduce = useReducedMotion()
  const year = new Date().getFullYear()
  const [artState, setArtState] = useState<'loading' | 'ok' | 'failed'>('loading')
  const recentCount = recentProjects.length

  return (
    <div className="wl-welcome loom-ground">
      <motion.div
        className="ef-tri wl-tribar"
        aria-hidden="true"
        initial={reduce ? false : { scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ duration: reduce ? 0 : 0.6, ease: EASE }}
      >
        <i />
        <i />
        <i />
      </motion.div>

      <header className="wl-topbar">
        <motion.div className="wl-brand" {...wipeIn(reduce, 0.05, 0.34)}>
          <BrandMark />
          <span className="wl-brand-name">WORLDLOOM</span>
          <span className="wl-brand-rule" aria-hidden="true" />
          <span className="wl-brand-cn">织界</span>
        </motion.div>

        <motion.p className="wl-meta" {...wipeIn(reduce, 0.1, 0.34)}>
          <span className="wl-meta-sq" aria-hidden="true" />
          <span className="num">{year}</span>
          <span className="wl-meta-sep" aria-hidden="true">
            │
          </span>
          <span className="num">v{version || '—'}</span>
        </motion.p>
      </header>

      <main className="wl-main">
        <div className="wl-hero">
          <motion.p className="ef-eyebrow wl-eyebrow" {...wipeIn(reduce, 0.12, 0.32)}>
            WORLD WEAVING WORKSPACE
          </motion.p>

          <h1 className="wl-wordmark">
            <motion.span className="wl-wordmark-solid" aria-hidden="true" {...driveIn(reduce, 0)}>
              WORLDLOOM
            </motion.span>
            <span className="sr-only">WORLDLOOM 织界</span>
            <span className="wl-wordmark-row">
              <motion.span
                className="wl-wordmark-hollow"
                aria-hidden="true"
                {...driveIn(reduce, 0.14)}
              >
                织界
              </motion.span>
              <motion.span
                className="wl-wordmark-side"
                aria-hidden="true"
                {...wipeIn(reduce, 0.26, 0.34, 'left')}
              >
                <i className="wl-side-rule" />
                <span>WORLD / LOOM</span>
                <i className="wl-side-sq" />
              </motion.span>
            </span>
          </h1>

          <motion.p className="wl-tagline" {...rise(reduce, 0.24, 0.36, 8)}>
            面向
            <motion.span
              className="wl-mark"
              initial={reduce ? false : { backgroundSize: '0% 40%' }}
              animate={{ backgroundSize: '100% 40%' }}
              transition={reduce ? { duration: 0 } : { duration: 0.42, ease: MECH, delay: 0.42 }}
            >
              长线世界设定与 IP 创作
            </motion.span>
            的本地写作工作台。
          </motion.p>

          <div className="wl-actions">
            <motion.button
              type="button"
              className={`btn btn-primary wl-cta wl-cta-primary${busy ? ' is-busy' : ''}`}
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={onOpenFolder}
              {...rise(reduce, 0.3, 0.32, 8)}
            >
              <FolderOpen size={16} strokeWidth={2} aria-hidden="true" />
              <span>打开创作空间</span>
              <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
            </motion.button>

            <motion.button
              type="button"
              className="btn wl-cta wl-cta-second"
              disabled={busy}
              onClick={onCreateSample}
              {...rise(reduce, 0.34, 0.32, 8)}
            >
              <BookOpen size={15} strokeWidth={2} aria-hidden="true" />
              <span>载入示例世界</span>
            </motion.button>

            <motion.button
              type="button"
              className="wl-setlink"
              disabled={busy}
              onClick={onOpenSettings}
              {...rise(reduce, 0.38, 0.32, 8)}
            >
              <Settings2 size={14} strokeWidth={2} aria-hidden="true" />
              <span>模型设置</span>
            </motion.button>

            <span className="wl-busy" role="status" aria-live="polite">
              {busy ? '正在打开，请稍候…' : ''}
            </span>
          </div>

          <section className="wl-recent" aria-labelledby="wl-recent-title">
            <div className="wl-recent-head">
              <motion.h2
                id="wl-recent-title"
                className="ef-eyebrow wl-recent-eyebrow"
                {...wipeIn(reduce, 0.38, 0.32)}
              >
                RECENT
              </motion.h2>
              <motion.span className="wl-recent-note" {...rise(reduce, 0.4, 0.3, 6)}>
                最近项目
              </motion.span>
            </div>

            {recentCount === 0 ? (
              <motion.p className="wl-empty" {...rise(reduce, 0.42, 0.34, 8)}>
                还没有打开过创作空间。打开一个本地文件夹，或先载入示例世界看看织界如何工作。
              </motion.p>
            ) : (
              <ul className="wl-recent-list">
                {recentProjects.map((project, index) => (
                  <motion.li
                    key={`${project.root}-${index}`}
                    {...wipeIn(reduce, 0.42 + Math.min(index, 4) * 0.038, 0.32)}
                  >
                    <button
                      type="button"
                      className="wl-recent-row"
                      onClick={() => onOpenRecent(project.root)}
                      disabled={busy}
                      title={project.root}
                    >
                      <span className="wl-recent-no num">{pad2(index + 1)}</span>
                      <span className="wl-recent-body">
                        <span className="wl-recent-name">{project.name}</span>
                        <span className="wl-recent-path">{project.root}</span>
                      </span>
                      <time className="wl-recent-date num" dateTime={project.lastOpenedAt}>
                        {formatOpened(project.lastOpenedAt)}
                      </time>
                    </button>
                  </motion.li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <motion.aside className="wl-art" {...wipeIn(reduce, 0.08, 0.52, 'right')}>
          <div className="wl-art-stage">
            {artState !== 'ok' && <LoomFallback />}
            <img
              className={`wl-art-img${artState === 'ok' ? ' is-loaded' : ''}`}
              src="./brand/welcome-weave.svg"
              alt=""
              draggable={false}
              onLoad={() => setArtState('ok')}
              onError={() => setArtState('failed')}
            />
            <div className="wl-art-label">
              <span className="wl-art-label-sq" />
              <span>WORLD / LOOM</span>
            </div>
            {onPlayIdent && (
              <button
                type="button"
                className="wl-art-play"
                onClick={onPlayIdent}
                aria-label="播放品牌片头"
                title="播放由 MotionHarness 导出的品牌片头（00:05）"
              >
                <Play size={10} strokeWidth={2.5} fill="currentColor" aria-hidden="true" />
                <span>品牌片头</span>
                <span className="wl-art-play-time num" aria-hidden="true">
                  00:05
                </span>
              </button>
            )}
          </div>
          <div className="wl-art-foot">
            <div>
              <p className="ef-eyebrow wl-art-eyebrow">SPACES</p>
              <p className="wl-art-foot-copy">最近打开的空间</p>
            </div>
            <div className="wl-art-count">
              <span className="wl-art-count-no num">{pad2(recentCount)}</span>
              <span className="wl-art-count-unit">个</span>
            </div>
          </div>
        </motion.aside>
      </main>

      <footer className="wl-flow" aria-label="工作方式">
        <ul className="wl-flow-list">
          {WORKFLOWS.map((flow, index) => (
            <motion.li
              key={flow.no}
              className="wl-flow-item"
              {...wipeIn(reduce, 0.46 + index * 0.045, 0.32)}
            >
              <span className="wl-flow-no num" aria-hidden="true">
                {flow.no}
              </span>
              <div className="wl-flow-copy">
                <div className="wl-flow-head">
                  <h2 className="wl-flow-title">{flow.cn}</h2>
                  <span className="wl-flow-en" aria-hidden="true">
                    {flow.en}
                  </span>
                </div>
                <p className="wl-flow-desc">{flow.copy}</p>
              </div>
            </motion.li>
          ))}
        </ul>
      </footer>
    </div>
  )
}

export default WelcomeScreen
