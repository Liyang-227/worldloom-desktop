import { useEffect, useId, useRef, useState } from 'react'
import type {
  CSSProperties,
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent
} from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  Check,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  Gauge,
  Globe2,
  Image as ImageIcon,
  RefreshCw,
  TriangleAlert,
  X
} from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import type { AppSettings, SettingsPatch, ThemePreference } from '@shared/types'
import {
  CUSTOM_PROVIDER_ID,
  PROVIDERS,
  detectProviderId,
  mergeModelSuggestions,
  providerById
} from '@shared/providers'
import type { ProviderId } from '@shared/providers'
import './settings.css'

export interface SettingsDialogProps {
  open: boolean
  settings: AppSettings
  onClose: () => void
  onSaved: (settings: AppSettings) => void
}

/** Upper bound for one /models response so a huge gateway cannot flood the list. */
const REMOTE_MODEL_LIMIT = 200

type FetchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; count: number }
  | { status: 'error'; text: string }

const THEME_ORDER: readonly ThemePreference[] = ['light', 'dark', 'system']

const THEME_OPTIONS: readonly { id: ThemePreference; label: string; en: string }[] = [
  { id: 'light', label: '浅色', en: 'LIGHT' },
  { id: 'dark', label: '深色', en: 'DARK' },
  { id: 'system', label: '跟随系统', en: 'SYSTEM' }
]

const FOCUSABLE_SELECTOR = 'a[href], area[href], button, input, select, textarea, [tabindex]'

const BASE_URL_REQUIRED = '请填写接口地址，例如 https://api.deepseek.com。'
const BASE_URL_INVALID = '接口地址需要是以 http:// 或 https:// 开头的完整网址。'
const MODEL_REQUIRED = '请填写模型名称，例如 deepseek-flash。'
const CONTEXT_MIN = 8_192
const CONTEXT_MAX = 2_000_000
const CONTEXT_DEFAULT = 65_536
const CONTEXT_INVALID = '上下文窗口需要是 8,192 到 2,000,000 之间的整数（单位为 tokens）。'

interface FieldErrors {
  baseUrl?: string
  model?: string
  contextWindow?: string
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

/** Error messages never include the API key: only the thrown message or a fallback. */
function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  return fallback
}

/** Mask any accidental echo of a typed secret before a message reaches the UI. */
function maskSecret(text: string, secret: string): string {
  const clean = secret.trim()
  if (clean.length < 4) return text
  return text.split(clean).join('••••••')
}

/** Human label for whether the active provider needs a key. */
function providerKeyLabel(preset: { id: ProviderId; requiresKey: boolean }): string {
  if (preset.requiresKey) return '需要 API Key'
  return preset.id === CUSTOM_PROVIDER_ID ? 'API Key 可选' : '无需 API Key'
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
  const [contextWindowInput, setContextWindowInput] = useState(() =>
    String(settings.agent.contextWindow ?? CONTEXT_DEFAULT)
  )
  const [webSearchEnabled, setWebSearchEnabled] = useState(
    settings.agent.webSearchEnabled ?? true
  )
  const [visionEnabled, setVisionEnabled] = useState(settings.agent.visionEnabled ?? true)
  const [apiKey, setApiKey] = useState('')
  const [keyTouched, setKeyTouched] = useState(false)
  const [pendingClear, setPendingClear] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [notice, setNotice] = useState<Notice | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [remoteModels, setRemoteModels] = useState<string[]>([])
  const [fetchState, setFetchState] = useState<FetchState>({ status: 'idle' })
  // Selected provider tile. Auto-detected from the URL when it changes, but an
  // explicit click on 自定义 stays selected while the current values are kept.
  const [providerId, setProviderId] = useState<ProviderId>(() =>
    detectProviderId(settings.agent.baseUrl, settings.agent.model)
  )

  const panelRef = useRef<HTMLDivElement>(null)
  const baseUrlRef = useRef<HTMLInputElement>(null)
  const modelRef = useRef<HTMLInputElement>(null)
  const contextRef = useRef<HTMLInputElement>(null)
  const themeRefs = useRef<Record<ThemePreference, HTMLButtonElement | null>>({
    light: null,
    dark: null,
    system: null
  })
  const restoreRef = useRef<HTMLElement | null>(null)
  const testSeqRef = useRef(0)
  const fetchSeqRef = useRef(0)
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
    setContextWindowInput(String(settings.agent.contextWindow ?? CONTEXT_DEFAULT))
    setWebSearchEnabled(settings.agent.webSearchEnabled ?? true)
    setVisionEnabled(settings.agent.visionEnabled ?? true)
    setApiKey('')
    setKeyTouched(false)
    setPendingClear(false)
    setShowKey(false)
    setErrors({})
    setNotice(null)
    setTesting(false)
    setSaving(false)
    fetchSeqRef.current += 1
    setProviderId(detectProviderId(settings.agent.baseUrl, settings.agent.model))
    setRemoteModels([])
    setFetchState({ status: 'idle' })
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

  const activeProvider = providerById(providerId)
  const suggestions = mergeModelSuggestions(providerId, remoteModels)
  const fetching = fetchState.status === 'loading'
  const modelTrimmed = model.trim()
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
  const contextId = `${uid}-context-window`
  const contextErrorId = `${uid}-context-error`
  const contextHintId = `${uid}-context-hint`
  const capabilityTitleId = `${uid}-capabilities-title`
  const titleId = `${uid}-title`
  const modelTitleId = `${uid}-model-title`
  const themeTitleId = `${uid}-theme-title`

  const invalidateTest = (): void => {
    testSeqRef.current += 1
    setTesting(false)
  }

  const resetFetch = (): void => {
    fetchSeqRef.current += 1
    setRemoteModels([])
    setFetchState({ status: 'idle' })
  }

  const clearFeedback = (): void => {
    setNotice(null)
    setErrors((prev) => (prev.baseUrl || prev.model ? {} : prev))
    invalidateTest()
  }

  const handleBaseUrlChange = (value: string): void => {
    setBaseUrl(value)
    setProviderId(detectProviderId(value, model))
    // A list fetched for another endpoint would be misleading; drop it.
    resetFetch()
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

  const applyProvider = (id: ProviderId): void => {
    if (saving) return
    // 自定义 keeps the current baseUrl/model; only the tile selection changes.
    // The key fields and any fetched model list are never touched either.
    if (id === CUSTOM_PROVIDER_ID) {
      setProviderId(id)
      return
    }
    const preset = providerById(id)
    if (!preset.baseUrl || !preset.defaultModel) return
    setProviderId(id)
    setBaseUrl(preset.baseUrl)
    setModel(preset.defaultModel)
    setErrors((prev) => (prev.baseUrl || prev.model ? {} : prev))
    setNotice(null)
    resetFetch()
    invalidateTest()
  }

  const pickModel = (id: string): void => {
    if (saving) return
    setModel(id)
    clearFeedback()
  }

  const handleOpenKeyUrl = (url: string | undefined): void => {
    if (!url) return
    try {
      void window.worldloom.app.openExternal(url).catch(() => undefined)
    } catch {
      // Opening the browser is a convenience; it must never break the form.
    }
  }

  const handleFetchModels = async (): Promise<void> => {
    if (fetching || saving) return
    const trimmedBase = baseUrl.trim()
    if (!trimmedBase || !isValidHttpUrl(trimmedBase)) {
      setErrors((prev) => ({
        ...prev,
        baseUrl: trimmedBase === '' ? BASE_URL_REQUIRED : BASE_URL_INVALID
      }))
      baseUrlRef.current?.focus()
      setFetchState({
        status: 'error',
        text: '请先填写有效的接口地址，再获取模型列表。'
      })
      return
    }

    setErrors((prev) => (prev.baseUrl ? { ...prev, baseUrl: undefined } : prev))
    setFetchState({ status: 'loading' })
    const requestId = fetchSeqRef.current + 1
    fetchSeqRef.current = requestId

    // Same key resolution as test/save: untouched → omitted (stored key),
    // typed → string, cleared → null.
    const keyPart = pendingClear
      ? { apiKey: null }
      : keyTouched
        ? { apiKey: trimmedKey || null }
        : {}

    try {
      const agent = window.worldloom?.agent
      if (!agent || typeof agent.listModels !== 'function') {
        if (requestId !== fetchSeqRef.current) return
        setRemoteModels([])
        setFetchState({
          status: 'error',
          text: '当前客户端还不支持读取模型列表，请直接填写模型名称。'
        })
        return
      }
      const result = await agent.listModels({ baseUrl: trimmedBase, ...keyPart })
      if (requestId !== fetchSeqRef.current) return
      const rawModels: unknown = result?.models
      const ids = Array.isArray(rawModels)
        ? rawModels
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter((item) => item !== '')
        : []
      const unique = Array.from(new Set(ids)).slice(0, REMOTE_MODEL_LIMIT)
      if (result?.ok && unique.length > 0) {
        setRemoteModels(unique)
        setFetchState({ status: 'ok', count: unique.length })
        return
      }
      setRemoteModels([])
      if (result?.ok) {
        setFetchState({
          status: 'error',
          text: '接口没有返回可用模型，请手动填写模型名称。'
        })
        return
      }
      // The backend already returns complete, readable sentences
      // ("获取模型列表失败：…" / "尚未配置 API 密钥：…"), so show them verbatim.
      const reason =
        typeof result?.message === 'string' && result.message.trim()
          ? maskSecret(result.message.trim(), trimmedKey)
          : '获取模型失败：请检查接口地址、密钥，以及该服务是否支持 /models。'
      setFetchState({ status: 'error', text: reason })
    } catch (error) {
      if (requestId !== fetchSeqRef.current) return
      setRemoteModels([])
      setFetchState({
        status: 'error',
        text: `获取模型失败：${maskSecret(
          describeError(error, '请检查网络与接口地址后重试'),
          trimmedKey
        )}`
      })
    }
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
      const message = maskSecret(stripConnectionVerdict(result.message), trimmedKey)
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
        text: `连接测试没有完成：${maskSecret(
          describeError(error, '请检查网络与接口地址后重试'),
          trimmedKey
        )}。`
      })
    }
  }

  const handleSave = async (): Promise<void> => {
    if (saving) return
    const nextErrors = validateForm(baseUrl, model)
    const contextValue = contextWindowInput.trim()
    const parsedContext = /^\d+$/.test(contextValue) ? Number(contextValue) : Number.NaN
    const contextValid =
      Number.isFinite(parsedContext) &&
      Number.isInteger(parsedContext) &&
      parsedContext >= CONTEXT_MIN &&
      parsedContext <= CONTEXT_MAX
    if (!contextValid) nextErrors.contextWindow = CONTEXT_INVALID
    if (nextErrors.baseUrl || nextErrors.model || nextErrors.contextWindow) {
      setErrors(nextErrors)
      setNotice({ kind: 'error', text: '请先修正标出的字段，再保存设置。' })
      const target = nextErrors.baseUrl
        ? baseUrlRef
        : nextErrors.model
          ? modelRef
          : contextRef
      target.current?.focus()
      return
    }

    setErrors({})
    setNotice(null)
    setSaving(true)
    // A late test result must not overwrite the save flow.
    invalidateTest()
    // A late /models result must not change the form while it is being saved.
    fetchSeqRef.current += 1
    setFetchState((prev) => (prev.status === 'loading' ? { status: 'idle' } : prev))

    const agentPatch: NonNullable<SettingsPatch['agent']> = {
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      temperature: clampTemperature(temperature),
      contextWindow: parsedContext,
      webSearchEnabled,
      visionEnabled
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
                {PROVIDERS.map((preset) => {
                  const active = providerId === preset.id
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`stg-prov${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      disabled={saving}
                      title={
                        preset.id === CUSTOM_PROVIDER_ID
                          ? '保留当前填写的接口地址与模型'
                          : `填入 ${preset.baseUrl} / ${preset.defaultModel}`
                      }
                      onClick={() => applyProvider(preset.id)}
                    >
                      <span className="stg-prov-top">
                        <span className="stg-prov-name">{preset.name}</span>
                        <span className="stg-prov-mark" aria-hidden="true">
                          {active && <Check size={10} strokeWidth={3.2} />}
                        </span>
                      </span>
                      <span className="stg-prov-latin" aria-hidden="true">
                        {preset.latin}
                      </span>
                    </button>
                  )
                })}
              </div>

              <div className="stg-prov-info" aria-live="polite">
                <p className="stg-prov-hint">
                  <span className="stg-prov-hint-sq" aria-hidden="true" />
                  <span>{activeProvider.hint}</span>
                </p>
                <div className="stg-prov-meta">
                  <span
                    className={`stg-prov-key${activeProvider.requiresKey ? ' is-required' : ''}`}
                  >
                    {providerKeyLabel(activeProvider)}
                  </span>
                  {activeProvider.keyUrl && (
                    <button
                      type="button"
                      className="stg-linkbtn"
                      disabled={saving}
                      title={`在浏览器打开 ${activeProvider.keyUrl}`}
                      onClick={() => handleOpenKeyUrl(activeProvider.keyUrl)}
                    >
                      <span>{activeProvider.requiresKey ? '获取 API Key' : '安装 Ollama'}</span>
                      <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
                    </button>
                  )}
                </div>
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
                    placeholder={activeProvider.baseUrl || 'https://api.example.com/v1'}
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

                <div className="stg-field stg-field-model">
                  <label className="stg-label" htmlFor={modelId}>
                    模型 <span className="stg-req" aria-hidden="true">*</span>
                    <span className="sr-only">（必填）</span>
                  </label>
                  <div className="stg-model-row">
                    <input
                      ref={modelRef}
                      id={modelId}
                      className={`field stg-input${errors.model ? ' is-invalid' : ''}`}
                      type="text"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder={activeProvider.defaultModel || '模型名称'}
                      value={model}
                      disabled={saving}
                      aria-required="true"
                      aria-invalid={errors.model ? true : undefined}
                      aria-describedby={errors.model ? modelErrorId : undefined}
                      onChange={(event) => handleModelChange(event.target.value)}
                      onBlur={handleModelBlur}
                    />
                    <button
                      type="button"
                      className={`stg-fetch-btn${fetching ? ' is-busy' : ''}`}
                      disabled={fetching || saving}
                      aria-busy={fetching || undefined}
                      title="从接口读取可用模型列表"
                      onClick={() => void handleFetchModels()}
                    >
                      <RefreshCw size={12} strokeWidth={2} aria-hidden="true" />
                      <span>{fetching ? '获取中…' : '获取模型'}</span>
                    </button>
                  </div>
                  {errors.model && (
                    <p id={modelErrorId} className="stg-error" role="alert">
                      {errors.model}
                    </p>
                  )}
                </div>
              </div>

              {(suggestions.length > 0 || fetchState.status !== 'idle') && (
                <div className="stg-model-box">
                  {suggestions.length > 0 && (
                    <div className="stg-model-head">
                      <p className="stg-model-title">
                        <span className="stg-model-sq" aria-hidden="true" />
                        建议模型
                        <span className="stg-model-count num">
                          {String(suggestions.length).padStart(2, '0')}
                        </span>
                        <span className="sr-only">共 {suggestions.length} 个模型</span>
                      </p>
                      <p className="stg-model-meta">
                        {remoteModels.length > 0
                          ? `远程 ${remoteModels.length} 个 · 预设 ${activeProvider.models.length} 个`
                          : '点击即可填入模型输入框'}
                      </p>
                    </div>
                  )}
                  {suggestions.length > 0 && (
                    <ul className="stg-model-list" aria-label="模型建议列表">
                      {suggestions.map((item) => {
                        const current = item.id === modelTrimmed
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              className={`stg-model-item${current ? ' is-current' : ''}`}
                              aria-pressed={current}
                              disabled={saving}
                              title={
                                item.label !== item.id ? `${item.id} · ${item.label}` : item.id
                              }
                              onClick={() => pickModel(item.id)}
                            >
                              <span className="stg-model-id">{item.id}</span>
                              {item.label !== item.id && (
                                <span className="stg-model-desc">{item.label}</span>
                              )}
                              {current && (
                                <Check
                                  className="stg-model-check"
                                  size={10}
                                  strokeWidth={3.2}
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                  <div className="stg-model-foot" aria-live="polite">
                    {fetchState.status === 'loading' && (
                      <p className="stg-model-status">
                        <span className="stg-model-sq" aria-hidden="true" />
                        正在从接口读取模型列表…
                      </p>
                    )}
                    {fetchState.status === 'ok' && (
                      <p className="stg-model-status is-ok">
                        <Check size={11} strokeWidth={2.5} aria-hidden="true" />
                        已获取 {fetchState.count} 个远程模型，已合并到上方建议。
                      </p>
                    )}
                    {fetchState.status === 'error' && (
                      <p className="stg-model-status is-error" role="alert">
                        <TriangleAlert size={11} strokeWidth={2} aria-hidden="true" />
                        <span>{fetchState.text}</span>
                      </p>
                    )}
                  </div>
                </div>
              )}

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

            <section className="stg-section" aria-labelledby={capabilityTitleId}>
              <div className="stg-section-head">
                <span className="stg-section-no num" aria-hidden="true">
                  02
                </span>
                <div className="stg-section-titles">
                  <p className="ef-eyebrow stg-eyebrow">AGENT CAPABILITIES</p>
                  <h3 className="stg-section-title" id={capabilityTitleId}>
                    代理能力
                  </h3>
                </div>
              </div>

              <p className="stg-desc">
                控制每次对话的上下文预算与协作者可调用的外部能力。图片与检索内容都会先经过筛选，并把篇幅与消耗计入上下文仪表。
              </p>

              <div className="stg-caps">
                <div className="stg-field stg-field-context">
                  <div className="stg-label-row">
                    <label className="stg-label" htmlFor={contextId}>
                      上下文窗口 <span className="stg-label-en">CONTEXT WINDOW</span>
                    </label>
                    <Gauge size={13} strokeWidth={1.8} aria-hidden="true" />
                  </div>
                  <div className="stg-context-row">
                    <input
                      ref={contextRef}
                      id={contextId}
                      className={`field stg-input${errors.contextWindow ? ' is-invalid' : ''}`}
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      spellCheck={false}
                      value={contextWindowInput}
                      disabled={saving}
                      aria-invalid={errors.contextWindow ? true : undefined}
                      aria-describedby={
                        errors.contextWindow ? contextErrorId : contextHintId
                      }
                      onChange={(event) => {
                        setContextWindowInput(event.target.value.replace(/[^\d]/g, '').slice(0, 7))
                        setErrors((prev) =>
                          prev.contextWindow ? { ...prev, contextWindow: undefined } : prev
                        )
                      }}
                    />
                    <span className="stg-context-unit">TOKENS</span>
                  </div>
                  {errors.contextWindow ? (
                    <p id={contextErrorId} className="stg-error" role="alert">
                      {errors.contextWindow}
                    </p>
                  ) : (
                    <p id={contextHintId} className="stg-hint">
                      模型可接收的上下文长度，范围 8,192 – 2,000,000，默认 65,536。超出预算时自动压缩较早轮次并保留阶段摘要。
                    </p>
                  )}
                </div>

                <div className="stg-cap-grid">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={webSearchEnabled}
                    className={`stg-cap${webSearchEnabled ? ' is-on' : ''}`}
                    disabled={saving}
                    onClick={() => setWebSearchEnabled((value) => !value)}
                  >
                    <span className="stg-cap-head">
                      <Globe2 size={16} strokeWidth={1.8} aria-hidden="true" />
                      <span className="stg-cap-copy">
                        <strong>联网搜索</strong>
                        <em>WEB SEARCH</em>
                      </span>
                      <span className="stg-switch" aria-hidden="true">
                        <i />
                      </span>
                    </span>
                    <span className="stg-cap-desc">
        需要最新资料时通过 Bing / DuckDuckGo 检索网页，并把标题、链接与摘要作为来源列出。无需额外 API Key。
                    </span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={visionEnabled}
                    className={`stg-cap${visionEnabled ? ' is-on' : ''}`}
                    disabled={saving}
                    onClick={() => setVisionEnabled((value) => !value)}
                  >
                    <span className="stg-cap-head">
                      <ImageIcon size={16} strokeWidth={1.8} aria-hidden="true" />
                      <span className="stg-cap-copy">
                        <strong>图片视觉</strong>
                        <em>VISION</em>
                      </span>
                      <span className="stg-switch" aria-hidden="true">
                        <i />
                      </span>
                    </span>
                    <span className="stg-cap-desc">
                      图片可作为附件或直接拖入对话，由支持 image_url 的模型理解；模型不支持时会给出明确提示而不是静默失败。
                    </span>
                  </button>
                </div>
              </div>
            </section>

            <section className="stg-section stg-section-look" aria-labelledby={themeTitleId}>
              <div className="stg-section-head">
                <span className="stg-section-no num" aria-hidden="true">
                  03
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
