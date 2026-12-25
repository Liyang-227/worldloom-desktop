import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowRight, Check, ChevronDown, ChevronUp } from 'lucide-react'
import type { OnboardingProgress } from '@shared/types'
import './onboarding.css'

/** The five first-run milestones tracked in AppSettings.onboarding. */
export type GuideStepId = 'workspace' | 'write' | 'model' | 'chat' | 'review'

export interface GuidedChecklistProps {
  progress: OnboardingProgress
  open: boolean
  onOpenChange: (open: boolean) => void
  onDismiss: () => void
  onGoStep?: (step: GuideStepId) => void
}

interface GuideStep {
  id: GuideStepId
  no: string
  title: string
  desc: string
}

const GUIDE_STEPS: ReadonlyArray<GuideStep> = [
  {
    id: 'workspace',
    no: '01',
    title: '搭好工作台',
    desc: '打开一个本地文件夹，或先载入示例世界。'
  },
  {
    id: 'write',
    no: '02',
    title: '写下第一笔',
    desc: '新建一篇稿件，把世界的第一行设定落下来。'
  },
  {
    id: 'model',
    no: '03',
    title: '连上协作者',
    desc: '在模型设置里填入可用的接口与密钥。'
  },
  {
    id: 'chat',
    no: '04',
    title: '和它聊一聊',
    desc: '把想法交给叙事协作者，先聊清楚再落笔。'
  },
  {
    id: 'review',
    no: '05',
    title: '审阅并采纳',
    desc: '提案逐条确认后，才会写进你的本地文件。'
  }
]

const TOTAL = GUIDE_STEPS.length
const STEP_IDS = GUIDE_STEPS.map((step) => step.id)

/** 1–2 digit milestone index, 01 … 05. */
function stepNo(index: number): string {
  return String(index + 1).padStart(2, '0')
}

interface GuideFrame {
  left: number
  width: number
}

const GUIDE_MAX_WIDTH = 800
const GUIDE_MIN_AVAIL = 380
const GUIDE_MARGIN = 12

/*
 * The guide floats at the bottom of the *editor column*: its left/right bounds
 * are read from the sidebar and agent panes, so it is centred over the stage
 * and never sits on the narrative collaborator's composer. If the panes are
 * missing (or too narrow) it degrades to a plain viewport-centred bar.
 */
function readGuideFrame(): GuideFrame {
  const viewport = window.innerWidth
  const paneRect = (selector: string): DOMRect | null => {
    const element = document.querySelector<HTMLElement>(selector)
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return rect.width > 1 ? rect : null
  }
  const sidebar = paneRect('.wl-sidebar-pane')
  const agent = paneRect('.wl-agent-pane')
  const stageLeft = sidebar ? sidebar.right : 0
  const stageRight = agent ? agent.left : viewport
  const available = stageRight - stageLeft
  if (available >= GUIDE_MIN_AVAIL) {
    const width = Math.min(GUIDE_MAX_WIDTH, Math.round(available - GUIDE_MARGIN * 2))
    return {
      left: Math.round(stageLeft + (available - width) / 2),
      width
    }
  }
  const width = Math.min(GUIDE_MAX_WIDTH, Math.max(280, viewport - GUIDE_MARGIN * 2))
  return { left: Math.round((viewport - width) / 2), width }
}

export function GuidedChecklist({
  progress,
  open,
  onOpenChange,
  onDismiss,
  onGoStep
}: GuidedChecklistProps): React.JSX.Element {
  const reduce = useReducedMotion()
  const [frame, setFrame] = useState<GuideFrame | null>(null)
  const cardRef = useRef<HTMLElement | null>(null)

  const doneFlags = useMemo(
    () => STEP_IDS.map((id) => Boolean(progress[id])),
    [progress]
  )
  const doneCount = doneFlags.filter(Boolean).length
  const allDone = doneCount === TOTAL
  const nextIndex = doneFlags.findIndex((done) => !done)
  const pct = Math.round((doneCount / TOTAL) * 100)

  /* Re-measure the editor column whenever the panes mount, close or resize. */
  useEffect(() => {
    let raf = 0
    const measure = (): void => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        const next = readGuideFrame()
        setFrame((previous) =>
          previous && previous.left === next.left && previous.width === next.width
            ? previous
            : next
        )
      })
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = new MutationObserver(measure)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style']
    })
    return () => {
      window.removeEventListener('resize', measure)
      observer.disconnect()
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [])

  /*
   * Reserve a docked lane for the guide under the editor. App publishes the
   * measured card height as `--wl-guide-reserve`, so the writing surface
   * shrinks above the rail instead of hiding the cursor's last lines behind a
   * floating overlay. ResizeObserver follows expand/collapse and all-done
   * height changes; unmounting (dismiss) releases the lane again.
   */
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    const apply = (): void => {
      const height = card.getBoundingClientRect().height
      document.documentElement.style.setProperty(
        '--wl-guide-reserve',
        `${Math.ceil(height + 48)}px`
      )
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(card)
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty('--wl-guide-reserve')
    }
  }, [])

  const toggleOpen = (): void => {
    onOpenChange(!open)
  }

  const statusLabel = allDone ? '全部完成' : open ? '进行中' : '已收起'

  return (
    <div
      className="wl-guide"
      data-open={open ? 'true' : 'false'}
      data-done={allDone ? 'true' : 'false'}
      style={
        frame
          ? { left: frame.left, width: frame.width, transform: 'none' }
          : undefined
      }
    >
      <section ref={cardRef} className="wl-guide-card" aria-label="新手引导">
        <header className="wl-guide-head">
          <div className="wl-guide-headline">
            <span className="wl-guide-glyph" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <h2 className="wl-guide-title">新手引导</h2>
            <span className="wl-guide-en" aria-hidden="true">
              FIRST WEAVE
            </span>
            <span
              className="wl-guide-count"
              aria-label={`已完成 ${doneCount} 步，共 ${TOTAL} 步`}
            >
              <span className="wl-guide-count-done num" aria-hidden="true">
                {String(doneCount).padStart(2, '0')}
              </span>
              <span className="wl-guide-count-sep" aria-hidden="true">
                /
              </span>
              <span className="wl-guide-count-total num" aria-hidden="true">
                {String(TOTAL).padStart(2, '0')}
              </span>
            </span>
            <span className="wl-guide-headline-note">
              {allDone ? '五步已就绪，工作台归你了。' : `${statusLabel} · 把工作台调成你的形状`}
            </span>
          </div>

          <div className="wl-guide-controls">
            <button
              type="button"
              className="wl-guide-ctrl wl-guide-toggle"
              aria-expanded={open}
              aria-controls="wl-guide-body"
              onClick={toggleOpen}
            >
              {open ? (
                <ChevronDown size={13} strokeWidth={2.2} aria-hidden="true" />
              ) : (
                <ChevronUp size={13} strokeWidth={2.2} aria-hidden="true" />
              )}
              <span>{open ? '收起' : '展开'}</span>
            </button>
            <button type="button" className="wl-guide-ctrl wl-guide-dismiss" onClick={onDismiss}>
              <span>不再显示</span>
            </button>
          </div>
        </header>

        <div
          className="wl-guide-progress"
          role="progressbar"
          aria-label="引导完成进度"
          aria-valuemin={0}
          aria-valuemax={TOTAL}
          aria-valuenow={doneCount}
          aria-valuetext={`已完成 ${doneCount} / ${TOTAL}`}
        >
          <i style={{ width: `${pct}%` }} />
        </div>

        <div id="wl-guide-body" className="wl-guide-body">
          <AnimatePresence initial={false} mode="wait">
            {open && allDone ? (
              <motion.div
                key="done"
                className="wl-guide-done"
                initial={reduce ? false : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={reduce ? { duration: 0.12 } : { duration: 0.24, ease: [0.3, 0, 0.1, 1] }}
              >
                <span className="wl-guide-done-mark" aria-hidden="true">
                  <Check size={17} strokeWidth={3} />
                </span>
                <div className="wl-guide-done-copy">
                  <p className="wl-guide-done-title">五步都走完了。</p>
                  <p className="wl-guide-done-desc">
                    工作台、稿件、模型、协作者与审阅都已就位。引导可以继续留在角落，随时展开回看；不需要时选择「不再显示」，之后也能从命令面板重新打开。
                  </p>
                </div>
                <div className="wl-guide-done-actions">
                  <button type="button" className="wl-guide-done-btn" onClick={onDismiss}>
                    <span>收起引导</span>
                    <ArrowRight size={12} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </div>
              </motion.div>
            ) : open ? (
              <motion.ol
                key="steps"
                className="wl-guide-steps"
                aria-label="五步起步引导"
                initial={reduce ? false : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={reduce ? { duration: 0.12 } : { duration: 0.26, ease: [0.3, 0, 0.1, 1] }}
              >
                {GUIDE_STEPS.map((step, index) => {
                  const done = doneFlags[index]
                  const current = !allDone && index === nextIndex
                  return (
                    <li
                      key={step.id}
                      className="wl-guide-step"
                      data-state={done ? 'done' : current ? 'current' : 'todo'}
                      aria-current={current ? 'step' : undefined}
                    >
                      <div className="wl-guide-step-top">
                        <span className="wl-guide-step-no num" aria-hidden="true">
                          {done ? (
                            <Check size={11} strokeWidth={3.2} />
                          ) : (
                            stepNo(index)
                          )}
                        </span>
                        <span className="wl-guide-step-title">{step.title}</span>
                        {current && <span className="wl-guide-step-flag">下一步</span>}
                      </div>
                      <p className="wl-guide-step-desc">{step.desc}</p>
                      <div className="wl-guide-step-foot">
                        <span className="wl-guide-step-status" aria-hidden="true">
                          {done ? '已完成' : current ? '待完成' : '未开始'}
                        </span>
                        {onGoStep && (
                          <button
                            type="button"
                            className="wl-guide-go"
                            onClick={() => onGoStep(step.id)}
                            aria-label={done ? `再看一次：${step.title}` : `去完成：${step.title}`}
                          >
                            <span>{done ? '再看一次' : '去完成'}</span>
                            <ArrowRight size={11} strokeWidth={2.4} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </motion.ol>
            ) : null}
          </AnimatePresence>
        </div>
      </section>
    </div>
  )
}

export default GuidedChecklist
