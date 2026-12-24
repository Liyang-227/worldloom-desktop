import { useEffect, useId, useRef, useState } from 'react'
import type {
  CSSProperties,
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent
} from 'react'
import { createPortal } from 'react-dom'
import { Activity, Check, Eraser, Eye, EyeOff, TriangleAlert, X } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import type { AppSettings, SettingsPatch, ThemePreference } from '@shared/types'
import './settings.css'

export interface SettingsDialogProps {
  open: boolean
  settings: AppSettings
  onClose: () => void
  onSaved: (settings: AppSettings) => void
}

type PresetId = 'deepseek' | 'openai' | 'ollama' | 'custom'

interface Preset {
  id: PresetId
  label: string
  baseUrl: string | null
  model: string | null
}

const PRESETS: readonly Preset[] = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen3:8b'
  },
  // 自定义 keeps whatever the user has already typed.
  { id: 'custom', label: '自定义', baseUrl: null, model: null }
]

const THEME_ORDER: readonly ThemePreference[] = ['light', 'dark', 'system']

const THEME_OPTIONS: readonly { id: ThemePreference; label: string; en: string }[] = [
  { id: 'light', label: '浅色', en: 'LIGHT' },
  { id: 'dark', label: '深色', en: 'DARK' },
  { id: 'system', label: '跟随系统', en: 'SYSTEM' }
]

const FOCUSABLE_SELECTOR = 'a[href], area[href], button, input, select, textarea, [tabindex]'

const BASE_URL_REQUIRED = '请填写接口地址，例如 https://api.deepseek.com。'
const BASE_URL_INVALID = '接口地址需要是以 http:// 或 https:// 开头的完整网址。'
const MODEL_REQUIRED = '请填写模型名称，例如 deepseek-chat。'

interface FieldErrors {
  baseUrl?: string
  model?: string
}

interface Notice {
  kind: 'ok' | 'error'
  text: string
}

function clampTemperature(value: number): number {
  if (!Number.isFinite(value)) return 0.7
  return Math.min(2, Math.max(0, Math.round(value * 10) / 10))
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0
    )
  } catch {
    return false
  }
}

function validateForm(baseUrl: string, model: string): FieldErrors {
  const errors: FieldErrors = {}
  if (!baseUrl.trim()) errors.baseUrl = BASE_URL_REQUIRED
  else if (!isValidHttpUrl(baseUrl)) errors.baseUrl = BASE_URL_INVALID
  if (!model.trim()) errors.model = MODEL_REQUIRED
  return errors
}

function detectPreset(baseUrl: string, model: string): PresetId {
  const url = baseUrl.trim()
  const name = model.trim()
  const match = PRESETS.find(
    (preset) => preset.baseUrl !== null && preset.baseUrl === url && preset.model === name
  )
  return match ? match.id : 'custom'
}

/** Error messages never include the API key: only the thrown message or a fallback. */
function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  return fallback
}

function formatLatency(latencyMs: number | undefined): string {
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs)) return ''
  return `（${Math.max(0, Math.round(latencyMs))} ms）`
}

/**
 * Main's testConnection result carries its own verdict prefix, which the
 * dialog re-renders with the measured latency. Strip that prefix (including
 * the `（baseUrl）` some results carry) so the notice never reads
 * "连接成功（35 ms）：连接成功（url）…" or "连接失败（…）：连接失败：…".
 */
export function stripConnectionVerdict(message: string): string {
  return message
    .trim()
    .replace(/^连接(?:成功|失败)\s*(?:[（(][^）)]*[）)])?\s*(?:[：:，,]\s*)?/, '')
    .replace(/^[：:，,]\s*/, '')
    .trim()
}

export function SettingsDialog({
  open,
  settings,
  onClose,
  onSaved
}: SettingsDialogProps): JSX.Element | null {
  const reduce = useReducedMotion()
  const uid = useId()

  const [mounted, setMounted] = useState(open)
  const [phase, setPhase] = useState<'open' | 'closing'>(open ? 'open' : 'closing')

  /* Form state — reset from settings each time the dialog opens. */
  const [theme, setTheme] = useState<ThemePreference>(settings.theme)
  const [baseUrl, setBaseUrl] = useState(settings.agent.baseUrl)
  const [model, setModel] = useState(settings.agent.model)
  const [temperature, setTemperature] = useState(() =>
    clampTemperature(settings.agent.temperature)
  )
  const [apiKey, setApiKey] = useState('')
  const [keyTouched, setKeyTouched] = useState(false)
  const [pendingClear, setPendingClear] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [notice, setNotice] = useState<Notice | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)

  const panelRef = useRef<HTMLDivElement>(null)
  const baseUrlRef = useRef<HTMLInputElement>(null)
  const modelRef = useRef<HTMLInputElement>(null)
  const themeRefs = useRef<Record<ThemePreference, HTMLButtonElement | null>>({
    light: null,
    dark: null,
    system: null
  })
  const restoreRef = useRef<HTMLElement | null>(null)
  const testSeqRef = useRef(0)
  const onCloseRef = useRef(onClose)
  const savingRef = useRef(saving)
  onCloseRef.current = onClose
  savingRef.current = saving

  /* Mount, play the exit, then unmount. */
  useEffect(() => {
    if (open) {
      setMounted(true)
      setPhase('open')
      return
    }
    if (!mounted) return
    setPhase('closing')
    const timer = window.setTimeout(() => setMounted(false), reduce ? 0 : 180)
    return () => window.clearTimeout(timer)
  }, [open, mounted, reduce])

  /* Reset the form only when the dialog opens; later settings updates must not
     clobber what the user is typing. */
  useEffect(() => {
    if (!open) return
    testSeqRef.current += 1
    setTheme(settings.theme)
    setBaseUrl(settings.agent.baseUrl)
    setModel(settings.agent.model)
    setTemperature(clampTemperature(settings.agent.temperature))
    setApiKey('')
    setKeyTouched(false)
    setPendingClear(false)
    setShowKey(false)
    setErrors({})
    setNotice(null)
    setTesting(false)
    setSaving(false)
    // Intentionally only reacts to `open`; see comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  /* Remember and restore the trigger element across the open/close cycle. */
  useEffect(() => {
    if (open) {
      if (restoreRef.current === null) {
        restoreRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null
      }
      return
    }
    const target = restoreRef.current
    restoreRef.current = null
    if (target && document.contains(target)) target.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    return () => {
      const target = restoreRef.current
      restoreRef.current = null
      if (target && document.contains(target)) target.focus({ preventScroll: true })
    }
  }, [])

  /* Move focus into the dialog once it is in the DOM. */
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => {
      const target = baseUrlRef.current ?? panelRef.current
      target?.focus({ preventScroll: true })
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open])

  /* Esc to close (unless saving) + a simple Tab focus loop. */
  useEffect(() => {
    if (!mounted || phase !== 'open') return

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (savingRef.current) return
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const panel = panelRef.current
      if (!panel) return
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((element) => {
        if (element.getAttribute('tabindex') === '-1') return false
        if (element.hasAttribute('disabled')) return false
        if (element.getAttribute('aria-hidden') === 'true') return false
        if (element.closest('[inert]')) return false
        return element.getClientRects().length > 0
      })

      if (focusables.length === 0) {
        event.preventDefault()
        panel.focus({ preventScroll: true })
        return
      }

      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement

      if (!(active instanceof HTMLElement) || active === panel || !panel.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }
      if (event.shiftKey) {
        if (active === first) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [mounted, phase])

  const presetId = detectPreset(baseUrl, model)
  const hasSavedKey = settings.agent.hasApiKey
  const trimmedKey = apiKey.trim()

  let keyState: 'set' | 'pending' | 'empty'
  let keyStateLabel: string
  if (pendingClear) {
    keyState = 'pending'
    keyStateLabel = '保存后清除'
  } else if (keyTouched && trimmedKey !== '') {
    keyState = 'pending'
    keyStateLabel = hasSavedKey ? '待替换' : '待保存'
  } else if (hasSavedKey) {
    keyState = 'set'
    keyStateLabel = '已保存'
  } else {
    keyState = 'empty'
    keyStateLabel = '未保存'
  }

  const keyPlaceholder = pendingClear
    ? '保存后将清除已保存的密钥'
    : hasSavedKey
      ? '已保存，留空则保持不变'
      : '输入 API Key'

  const baseUrlId = `${uid}-baseurl`
  const baseUrlErrorId = `${uid}-baseurl-error`
  const modelId = `${uid}-model`
  const modelErrorId = `${uid}-model-error`
  const keyId = `${uid}-apikey`
  const keyHintId = `${uid}-key-hint`
  const tempId = `${uid}-temperature`
  const titleId = `${uid}-title`
  const modelTitleId = `${uid}-model-title`
  const themeTitleId = `${uid}-theme-title`

  const invalidateTest = (): void => {
    testSeqRef.current += 1
    setTesting(false)
  }

  const clearFeedback = (): void => {
    setNotice(null)
    setErrors((prev) => (prev.baseUrl || prev.model ? {} : prev))
    invalidateTest()
  }

  const handleBaseUrlChange = (value: string): void => {
    setBaseUrl(value)
    clearFeedback()
  }

  const handleModelChange = (value: string): void => {
    setModel(value)
    clearFeedback()
  }

  const handleBaseUrlBlur = (): void => {
    const value = baseUrl.trim()
    setErrors((prev) => ({
      ...prev,
      baseUrl: value === '' ? BASE_URL_REQUIRED : isValidHttpUrl(value) ? undefined : BASE_URL_INVALID
    }))
  }

  const handleModelBlur = (): void => {
    setErrors((prev) => ({
      ...prev,
      model: model.trim() === '' ? MODEL_REQUIRED : undefined
    }))
  }

  const applyPreset = (id: PresetId): void => {
    if (saving) return
    const preset = PRESETS.find((item) => item.id === id)
    // 自定义 keeps the current baseUrl/model and never touches the key.
    if (!preset || preset.baseUrl === null || preset.model === null) return
    setBaseUrl(preset.baseUrl)
    setModel(preset.model)
    setErrors((prev) => (prev.baseUrl || prev.model ? {} : prev))
    setNotice(null)
    invalidateTest()
  }

  const handleKeyChange = (value: string): void => {
    setApiKey(value)
    setKeyTouched(true)
    setPendingClear(false)
    clearFeedback()
  }

  const handleClearSavedKey = (): void => {
    if (saving) return
    setPendingClear(true)
    setApiKey('')
    setKeyTouched(false)
    setShowKey(false)
    clearFeedback()
  }

  const handleUndoClear = (): void => {
    if (saving) return
    setPendingClear(false)
    setApiKey('')
    setKeyTouched(false)
    clearFeedback()
  }

  const handleThemeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const { key } = event
    if (
      key !== 'ArrowLeft' &&
      key !== 'ArrowRight' &&
      key !== 'ArrowUp' &&
      key !== 'ArrowDown' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return
    }
    if (saving) return
    event.preventDefault()
    const current = THEME_ORDER.indexOf(theme)
    let nextIndex = current
    if (key === 'Home') nextIndex = 0
    else if (key === 'End') nextIndex = THEME_ORDER.length - 1
    else if (key === 'ArrowLeft' || key === 'ArrowUp') {
      nextIndex = (current - 1 + THEME_ORDER.length) % THEME_ORDER.length
    } else {
      nextIndex = (current + 1) % THEME_ORDER.length
    }
    const nextTheme = THEME_ORDER[nextIndex]
    setTheme(nextTheme)
    themeRefs.current[nextTheme]?.focus()
  }

  const requestClose = (): void => {
    if (savingRef.current) return
    onCloseRef.current()
  }

  const handleScrimMouseDown = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return
    if (savingRef.current || phase !== 'open') return
    // Keep the browser's default mousedown focus change from stealing focus
    // back to <body> after the close effect has restored it to the trigger.
    event.preventDefault()
    onCloseRef.current()
  }

  const handleTest = async (): Promise<void> => {
    if (testing || saving) return
    const nextErrors = validateForm(baseUrl, model)
    if (nextErrors.baseUrl || nextErrors.model) {
      setErrors(nextErrors)
      setNotice({ kind: 'error', text: '请先填写有效的接口地址与模型名称，再测试连接。' })
      ;(nextErrors.baseUrl ? baseUrlRef : modelRef).current?.focus()
      return
    }

    setErrors({})
    setNotice(null)
    setTesting(true)
    const requestId = testSeqRef.current + 1
    testSeqRef.current = requestId

    // Same key resolution as save: untouched key is omitted, cleared key is null.
    const keyPart = pendingClear
      ? { apiKey: null }
      : keyTouched
        ? { apiKey: trimmedKey || null }
        : {}

    try {
      const result = await window.worldloom.agent.testConnection({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...keyPart
      })
      if (requestId !== testSeqRef.current) return
      setTesting(false)
      const latency = formatLatency(result.latencyMs)
      const message = stripConnectionVerdict(result.message)
      if (result.ok) {
        setNotice({
          kind: 'ok',
          text: `连接成功${latency}${message ? `：${message}` : '。'}`
        })
      } else {
        setNotice({
          kind: 'error',
          text: `连接失败${latency}：${message || '请检查接口地址、模型名称与 API Key。'}`
        })
      }
    } catch (error) {
      if (requestId !== testSeqRef.current) return
      setTesting(false)
      setNotice({
        kind: 'error',
        text: `连接测试没有完成：${describeError(error, '请检查网络与接口地址后重试')}。`
      })
    }
  }

  const handleSave = async (): Promise<void> => {
    if (saving) return
    const nextErrors = validateForm(baseUrl, model)
    if (nextErrors.baseUrl || nextErrors.model) {
      setErrors(nextErrors)
      setNotice({ kind: 'error', text: '请先修正标出的字段，再保存设置。' })
      ;(nextErrors.baseUrl ? baseUrlRef : modelRef).current?.focus()
      return
    }

    setErrors({})
    setNotice(null)
    setSaving(true)
    // A late test result must not overwrite the save flow.
    invalidateTest()

    const agentPatch: NonNullable<SettingsPatch['agent']> = {
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      temperature: clampTemperature(temperature)
    }
    if (pendingClear) agentPatch.apiKey = null
    else if (keyTouched) agentPatch.apiKey = trimmedKey || null

    const patch: SettingsPatch = { theme, agent: agentPatch }

    let updated: AppSettings
    try {
      updated = await window.worldloom.app.updateSettings(patch)
    } catch (error) {
      setSaving(false)
      setNotice({
        kind: 'error',
        text: `保存失败：${describeError(error, '没有写入设置，请稍后再试')}。设置尚未保存，你可以修正后重试。`
      })
      return
    }

    setSaving(false)
    setPendingClear(false)
    setKeyTouched(false)
    setApiKey('')
    setShowKey(false)
    setNotice({ kind: 'ok', text: '设置已保存。' })
    onSaved(updated)
    // The parent only stores the new settings; closing is owned here.
    onCloseRef.current()
  }

  if (!mounted) return null

  return createPortal(
    <div className="stg-root" data-phase={phase}>
      <div className="stg-scrim" aria-hidden="true" onMouseDown={handleScrimMouseDown} />
      <div className="stg-frame">
        <div
          ref={panelRef}
          className="stg-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-busy={saving || undefined}
          tabIndex={-1}
        >
          <header className="stg-head">
            <div className="stg-head-copy">
              <p className="stg-head-eyebrow">
                <span aria-hidden="true">//</span> MODEL &amp; APPEARANCE
              </p>
              <h2 className="stg-title" id={titleId}>
                设置
              </h2>
            </div>
            <button
              type="button"
              className="stg-close"
              aria-label="关闭设置"
              onClick={requestClose}
              disabled={saving}
            >
              <X size={18} strokeWidth={2} aria-hidden="true" />
            </button>
          </header>
          <div className="ef-tri stg-tri" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>

          <div className="stg-body">
            <section className="stg-section" aria-labelledby={modelTitleId}>
              <div className="stg-section-head">
                <span className="stg-section-no num" aria-hidden="true">
                  01
                </span>
                <div className="stg-section-titles">
                  <p className="ef-eyebrow stg-eyebrow">MODEL CONNECTION</p>
                  <h3 className="stg-section-title" id={modelTitleId}>
                    模型连接
                  </h3>
                </div>
              </div>

              <p className="stg-desc">
                织界通过 OpenAI 兼容接口调用你选择的模型。API Key 仅保存在本机并由系统密钥能力加密，不写入项目文件。
              </p>

              <div className="stg-presets" role="group" aria-label="模型服务预设">
                {PRESETS.map((preset) => {
                  const active = presetId === preset.id
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`stg-chip${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      disabled={saving}
                      title={
                        preset.id === 'custom'
                          ? '保留当前填写的接口地址与模型'
                          : `填入 ${preset.baseUrl} / ${preset.model}`
                      }
                      onClick={() => applyPreset(preset.id)}
                    >
                      {active && <Check size={11} strokeWidth={3} aria-hidden="true" />}
                      <span>{preset.label}</span>
                    </button>
                  )
                })}
              </div>

              <div className="stg-grid-fields">
                <div className="stg-field">
                  <label className="stg-label" htmlFor={baseUrlId}>
                    接口地址 <span className="stg-req" aria-hidden="true">*</span>
                    <span className="sr-only">（必填）</span>
                  </label>
                  <input
                    ref={baseUrlRef}
                    id={baseUrlId}
                    className={`field stg-input${errors.baseUrl ? ' is-invalid' : ''}`}
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder="https://api.deepseek.com"
                    value={baseUrl}
                    disabled={saving}
                    aria-required="true"
                    aria-invalid={errors.baseUrl ? true : undefined}
                    aria-describedby={errors.baseUrl ? baseUrlErrorId : undefined}
                    onChange={(event) => handleBaseUrlChange(event.target.value)}
                    onBlur={handleBaseUrlBlur}
                  />
                  {errors.baseUrl && (
                    <p id={baseUrlErrorId} className="stg-error" role="alert">
                      {errors.baseUrl}
                    </p>
                  )}
                </div>

                <div className="stg-field">
                  <label className="stg-label" htmlFor={modelId}>
                    模型 <span className="stg-req" aria-hidden="true">*</span>
                    <span className="sr-only">（必填）</span>
                  </label>
                  <input
                    ref={modelRef}
                    id={modelId}
                    className={`field stg-input${errors.model ? ' is-invalid' : ''}`}
                    type="text"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder="deepseek-chat"
                    value={model}
                    disabled={saving}
                    aria-required="true"
                    aria-invalid={errors.model ? true : undefined}
                    aria-describedby={errors.model ? modelErrorId : undefined}
                    onChange={(event) => handleModelChange(event.target.value)}
                    onBlur={handleModelBlur}
                  />
                  {errors.model && (
                    <p id={modelErrorId} className="stg-error" role="alert">
                      {errors.model}
                    </p>
                  )}
                </div>
              </div>

              <div className="stg-field stg-field-key">
                <div className="stg-label-row">
                  <label className="stg-label" htmlFor={keyId}>
                    API Key
                  </label>
                  <span className={`stg-key-state is-${keyState}`}>{keyStateLabel}</span>
                </div>
                <div className="stg-key-wrap">
                  <input
                    id={keyId}
                    className="field stg-input stg-input-key"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder={keyPlaceholder}
                    value={apiKey}
                    disabled={saving}
                    aria-describedby={keyHintId}
                    onChange={(event) => handleKeyChange(event.target.value)}
                  />
                  <button
                    type="button"
                    className="stg-key-eye"
                    aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                    aria-pressed={showKey}
                    disabled={saving}
                    onClick={() => setShowKey((value) => !value)}
                  >
                    {showKey ? (
                      <EyeOff size={14} strokeWidth={2} aria-hidden="true" />
                    ) : (
                      <Eye size={14} strokeWidth={2} aria-hidden="true" />
                    )}
                    <span>{showKey ? '隐藏' : '显示'}</span>
                  </button>
                </div>
                <div className="stg-key-foot">
                  {hasSavedKey && !pendingClear && (
                    <button
                      type="button"
                      className="stg-textbtn"
                      disabled={saving}
                      onClick={handleClearSavedKey}
                    >
                      <Eraser size={12} strokeWidth={2} aria-hidden="true" />
                      <span>清除已保存密钥</span>
                    </button>
                  )}
                  {pendingClear && (
                    <span className="stg-key-note is-pending">
                      <span className="stg-key-note-sq" aria-hidden="true" />
                      <span>保存后清除已保存的密钥。</span>
                      <button
                        type="button"
                        className="stg-textbtn stg-textbtn-inline"
                        disabled={saving}
                        onClick={handleUndoClear}
                      >
                        撤销
                      </button>
                    </span>
                  )}
                  {!pendingClear && keyTouched && trimmedKey !== '' && (
                    <span className="stg-key-note is-pending">
                      <span className="stg-key-note-sq" aria-hidden="true" />
                      <span>
                        {hasSavedKey
                          ? '保存后将用新密钥替换已保存的密钥。'
                          : '保存后启用，仅保存在本机。'}
                      </span>
                    </span>
                  )}
                  <span id={keyHintId} className="sr-only">
                    API Key 仅保存在本机并由系统密钥能力加密，不写入项目文件。
                  </span>
                </div>
              </div>

              <div className="stg-field stg-field-temp">
                <div className="stg-label-row">
                  <label className="stg-label" htmlFor={tempId}>
                    温度 <span className="stg-label-en">TEMPERATURE</span>
                  </label>
                  <output className="stg-temp-value num" htmlFor={tempId} aria-label="当前温度值">
                    {temperature.toFixed(1)}
                  </output>
                </div>
                <div className="stg-temp-row">
                  <span className="stg-temp-end num" aria-hidden="true">
                    0
                  </span>
                  <input
                    id={tempId}
                    className="stg-range"
                    type="range"
                    min={0}
                    max={2}
                    step={0.1}
                    value={temperature}
                    disabled={saving}
                    aria-valuetext={`温度 ${temperature.toFixed(1)}`}
                    style={{ '--stg-temp': `${(temperature / 2) * 100}%` } as CSSProperties}
                    onChange={(event) => setTemperature(clampTemperature(Number(event.target.value)))}
                  />
                  <span className="stg-temp-end num" aria-hidden="true">
                    2
                  </span>
                </div>
                <p className="stg-hint">数值越低越稳定，越高越发散。</p>
              </div>
            </section>

            <section className="stg-section stg-section-look" aria-labelledby={themeTitleId}>
              <div className="stg-section-head">
                <span className="stg-section-no num" aria-hidden="true">
                  02
                </span>
                <div className="stg-section-titles">
                  <p className="ef-eyebrow stg-eyebrow">APPEARANCE</p>
                  <h3 className="stg-section-title" id={themeTitleId}>
                    外观
                  </h3>
                </div>
              </div>

              <p className="stg-desc">外观只影响本机界面。保存后生效。</p>

              <div
                className="stg-themes"
                role="radiogroup"
                aria-labelledby={themeTitleId}
                onKeyDown={handleThemeKeyDown}
              >
                {THEME_OPTIONS.map((option) => {
                  const checked = theme === option.id
                  return (
                    <button
                      key={option.id}
                      ref={(node) => {
                        themeRefs.current[option.id] = node
                      }}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      className={`stg-theme${checked ? ' is-on' : ''}`}
                      disabled={saving}
                      onClick={() => setTheme(option.id)}
                    >
                      <span className={`stg-swatch stg-swatch-${option.id}`} aria-hidden="true">
                        <i className="sw-a" />
                        <i className="sw-b" />
                        <i className="sw-c" />
                      </span>
                      <span className="stg-theme-copy">
                        <span className="stg-theme-cn">{option.label}</span>
                        <span className="stg-theme-en">{option.en}</span>
                      </span>
                      <span className="stg-theme-mark" aria-hidden="true">
                        {checked && <Check size={12} strokeWidth={3} />}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          </div>

          <footer className="stg-foot">
            <div className="stg-foot-notice" aria-live="polite" aria-atomic="true">
              {notice && (
                <div
                  key={`${notice.kind}-${notice.text}`}
                  className={`stg-notice is-${notice.kind}`}
                  role={notice.kind === 'error' ? 'alert' : 'status'}
                >
                  {notice.kind === 'ok' ? (
                    <Check size={14} strokeWidth={2.5} aria-hidden="true" />
                  ) : (
                    <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
                  )}
                  <span>{notice.text}</span>
                </div>
              )}
            </div>
            <div className="stg-foot-actions">
              <button
                type="button"
                className={`btn stg-btn stg-btn-test${testing ? ' is-busy' : ''}`}
                disabled={testing || saving}
                aria-busy={testing || undefined}
                onClick={() => void handleTest()}
              >
                <Activity size={14} strokeWidth={2} aria-hidden="true" />
                <span>{testing ? '测试中…' : '测试连接'}</span>
              </button>
              <div className="stg-foot-right">
                <button
                  type="button"
                  className="btn btn-ghost stg-btn"
                  disabled={saving}
                  onClick={requestClose}
                >
                  取消
                </button>
                <button
                  type="button"
                  className={`btn btn-primary stg-btn stg-btn-save${saving ? ' is-busy' : ''}`}
                  disabled={saving}
                  aria-busy={saving || undefined}
                  onClick={() => void handleSave()}
                >
                  <span>{saving ? '保存中…' : '保存设置'}</span>
                </button>
              </div>
            </div>
          </footer>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default SettingsDialog
