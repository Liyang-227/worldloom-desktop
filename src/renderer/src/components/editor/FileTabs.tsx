import { useEffect, useRef, type KeyboardEvent } from 'react'
import { TriangleAlert, X } from 'lucide-react'
import { fileNameOf } from '../../lib/editor/path'
import type { EditorTab } from './types'

export interface FileTabsProps {
  tabs: EditorTab[]
  activePath: string | null
  onActivate(path: string): void
  onClose(path: string): void
}

/**
 * 文件标签栏：横向滚动、当前标签黄底切角、未保存实心点、保存中斜线、关闭 ×。
 * 支持 ←/→/Home/End 轮转与 Delete/Backspace 关闭，中键关闭。
 */
export function FileTabs({ tabs, activePath, onActivate, onClose }: FileTabsProps) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const hasActive = activePath !== null && tabs.some((tab) => tab.path === activePath)

  useEffect(() => {
    const list = listRef.current
    if (!list || !activePath) return
    const elements = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'))
    const current = elements.find((element) => element.dataset.path === activePath)
    current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activePath, tabs.length])

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, path: string): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const key = event.key
    if (key === 'Delete' || key === 'Backspace') {
      event.preventDefault()
      onClose(path)
      return
    }
    if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') return
    const container = event.currentTarget.closest('[role="tablist"]')
    if (!container) return
    const elements = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const currentIndex = elements.indexOf(event.currentTarget)
    if (currentIndex < 0 || elements.length === 0) return
    event.preventDefault()
    let nextIndex = currentIndex
    if (key === 'ArrowRight') nextIndex = (currentIndex + 1) % elements.length
    else if (key === 'ArrowLeft') nextIndex = (currentIndex - 1 + elements.length) % elements.length
    else if (key === 'Home') nextIndex = 0
    else nextIndex = elements.length - 1
    const nextElement = elements[nextIndex]
    const nextPath = nextElement?.dataset.path
    if (nextElement && nextPath) {
      nextElement.focus()
      onActivate(nextPath)
    }
  }

  return (
    <div className="wl-tabs">
      <div ref={listRef} className="wl-tabs-scroll" role="tablist" aria-label="已打开的稿件">
        {tabs.map((tab, index) => {
          const active = tab.path === activePath
          const tabbable = active || (!hasActive && index === 0)
          const name = fileNameOf(tab.path)
          const state = tab.saving ? 'saving' : tab.conflict ? 'conflict' : tab.dirty ? 'dirty' : 'clean'
          return (
            <div
              key={tab.path}
              className={`wl-tab${active ? ' is-active' : ''}`}
              role="presentation"
              data-state={state}
            >
              <button
                type="button"
                role="tab"
                className="wl-tab-main"
                aria-selected={active}
                tabIndex={tabbable ? 0 : -1}
                data-path={tab.path}
                title={tab.path}
                onClick={() => onActivate(tab.path)}
                onKeyDown={(event) => handleTabKeyDown(event, tab.path)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault()
                    onClose(tab.path)
                  }
                }}
              >
                <span className="wl-tab-name">{name}</span>
                {tab.saving ? (
                  <span className="wl-tab-slash" aria-hidden="true" />
                ) : tab.conflict && !tab.loading ? (
                  <span className="wl-tab-conflict" aria-hidden="true">
                    <TriangleAlert size={11} strokeWidth={2.2} />
                  </span>
                ) : tab.dirty ? (
                  <span className="wl-tab-dot" aria-hidden="true" />
                ) : null}
                {tab.saving ? (
                  <span className="sr-only">，保存中</span>
                ) : tab.dirty ? (
                  <span className="sr-only">，未保存</span>
                ) : null}
                {tab.conflict ? <span className="sr-only">，有冲突</span> : null}
              </button>
              <button
                type="button"
                className="wl-tab-close"
                aria-label={`关闭 ${name}`}
                title={`关闭 ${name}`}
                tabIndex={active ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation()
                  onClose(tab.path)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Delete' || event.key === 'Backspace') {
                    event.preventDefault()
                    onClose(tab.path)
                  }
                }}
              >
                <X size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </div>
      <span className="wl-tabs-cap" aria-hidden="true">
        <span className="ef-label">OPEN</span>
        <span className="num">{String(tabs.length).padStart(2, '0')}</span>
      </span>
    </div>
  )
}

export default FileTabs
