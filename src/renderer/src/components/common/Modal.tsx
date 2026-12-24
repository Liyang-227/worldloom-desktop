import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { errorMessage } from '../../lib/errors'
import './modals.css'

interface ModalProps {
  open: boolean
  eyebrow?: string
  title: string
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  onClose: () => void
  busy?: boolean
  width?: number
  className?: string
}

export function Modal({
  open,
  eyebrow,
  title,
  description,
  children,
  footer,
  onClose,
  busy = false,
  width = 460,
  className = ''
}: ModalProps) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const panel = panelRef.current
    const focusTarget =
      panel?.querySelector<HTMLElement>('[data-autofocus]') ??
      panel?.querySelector<HTMLElement>('input, textarea, select, button:not([disabled])')
    const timer = window.setTimeout(() => {
      // If the user (or an autofocus child) has already moved focus into the
      // dialog, keep it there. Re-focusing collapses any selection the input
      // just made, which made fast typing append to the prefilled value.
      if (panel && panel.contains(document.activeElement)) return
      focusTarget?.focus()
    }, 30)
    return () => {
      window.clearTimeout(timer)
      restoreRef.current?.focus?.()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!busy) onClose()
        return
      }
      if (event.key !== 'Tab') return
      const panel = panelRef.current
      if (!panel) return
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null || el === document.activeElement)
      if (focusable.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, busy])

  if (!open) return null

  return createPortal(
    <div
      className="modal-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        ref={panelRef}
        className={`modal-panel ef-cut-top ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ maxWidth: width }}
      >
        <div className="ef-tri modal-tri" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <header className="modal-head">
          <div className="modal-head-text">
            {eyebrow && <span className="ef-eyebrow">{eyebrow}</span>}
            <h2 id={titleId}>{title}</h2>
          </div>
          <button
            type="button"
            className="icon-btn modal-close"
            onClick={() => !busy && onClose()}
            aria-label="关闭"
            title="关闭（Esc）"
            disabled={busy}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="modal-body">
          {description && <div className="modal-desc">{description}</div>}
          {children}
        </div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body
  )
}

interface ConfirmDialogProps {
  open: boolean
  eyebrow?: string
  title: string
  description: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  onClose: () => void
  onConfirm: () => Promise<void> | void
}

export function ConfirmDialog({
  open,
  eyebrow = 'CONFIRM',
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  onClose,
  onConfirm
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (open) {
      setError('')
      setBusy(false)
    }
  }, [open])

  const handleConfirm = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      eyebrow={eyebrow}
      title={title}
      onClose={onClose}
      busy={busy}
      width={430}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={handleConfirm}
            disabled={busy}
            data-autofocus={danger ? undefined : true}
          >
            {busy ? '正在处理…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="modal-desc">{description}</div>
      {error && (
        <div className="notice is-error modal-error" role="alert">
          {error}
        </div>
      )}
    </Modal>
  )
}

interface PromptDialogProps {
  open: boolean
  eyebrow?: string
  title: string
  description?: ReactNode
  label: string
  placeholder?: string
  initialValue?: string
  confirmLabel?: string
  hint?: string
  validate?: (value: string) => string | null
  onClose: () => void
  onSubmit: (value: string) => Promise<void> | void
}

export function PromptDialog({
  open,
  eyebrow = 'NEW',
  title,
  description,
  label,
  placeholder,
  initialValue = '',
  confirmLabel = '创建',
  hint,
  validate,
  onClose,
  onSubmit
}: PromptDialogProps) {
  const [value, setValue] = useState(initialValue)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const [resetState, setResetState] = useState({ open, initialValue })
  const selectOnFocusRef = useRef(true)

  // Reset the form synchronously when the dialog opens or targets a different
  // entry, so the first painted value is already the real initial value. The
  // previous effect-based reset could land after a fast user/test input and
  // restore the prefilled name, which made typing append to it.
  if (resetState.open !== open || resetState.initialValue !== initialValue) {
    setResetState({ open, initialValue })
    if (open) {
      setValue(initialValue)
      setError('')
      setBusy(false)
    }
  }

  useEffect(() => {
    if (open) selectOnFocusRef.current = true
  }, [open, initialValue])

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (busy) return
    const trimmed = value.trim()
    const validation = validate?.(trimmed) ?? (trimmed ? null : '请填写名称。')
    if (validation) {
      setError(validation)
      return
    }
    setBusy(true)
    setError('')
    try {
      await onSubmit(trimmed)
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      eyebrow={eyebrow}
      title={title}
      description={description}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" form="wl-prompt-form" className="btn btn-primary" disabled={busy}>
            {busy ? '正在处理…' : confirmLabel}
          </button>
        </>
      }
    >
      <form id="wl-prompt-form" onSubmit={handleSubmit} noValidate>
        <label className="field-label" htmlFor="wl-prompt-input">
          {label}
        </label>
        <input
          ref={inputRef}
          id="wl-prompt-input"
          className="field"
          data-autofocus
          value={value}
          placeholder={placeholder}
          onFocus={(event) => {
            // Select only the stem of the suggested name, once per opening.
            // Never schedule a second focus/selection after the user starts typing.
            if (!selectOnFocusRef.current) return
            selectOnFocusRef.current = false
            const el = event.currentTarget
            if (el.value !== initialValue) return
            const dot = initialValue.lastIndexOf('.')
            if (dot > 0) el.setSelectionRange(0, dot)
            else el.select()
          }}
          onChange={(event) => {
            setValue(event.target.value)
            if (error) setError('')
          }}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
        />
        {hint && <p className="modal-hint">{hint}</p>}
        {error && (
          <div className="notice is-error modal-error" role="alert">
            {error}
          </div>
        )}
      </form>
    </Modal>
  )
}
