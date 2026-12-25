/**
 * Built-in OpenAI-compatible provider presets.
 * Pure data + pure helpers so both the renderer and the main process (and tests)
 * can import this module. Model lists are suggestions only: the settings dialog
 * can also fetch the live `/models` list from the configured endpoint.
 */

export type ProviderId = 'deepseek' | 'zhipu' | 'moonshot' | 'minimax' | 'openai' | 'ollama' | 'custom'

export interface ModelSuggestion {
  id: string
  label: string
}

export interface ProviderPreset {
  id: ProviderId
  /** Short display name used on provider chips. */
  name: string
  /** Latin label shown under the name. */
  latin: string
  baseUrl: string
  defaultModel: string
  requiresKey: boolean
  models: ModelSuggestion[]
  /** Where the user can create an API key. */
  keyUrl?: string
  hint: string
}

export const CUSTOM_PROVIDER_ID: ProviderId = 'custom'

export const PROVIDERS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    latin: 'DEEPSEEK',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    requiresKey: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    hint: 'DeepSeek V4.1 Flash 速度快、成本低，适合长线设定与日常续写；也可切换 V4 Pro。',
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash · 更快更省' },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro · 旗舰推理' }
    ]
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    latin: 'ZHIPU',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-5',
    requiresKey: true,
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    hint: '智谱 BigModel 的 OpenAI 兼容接口。GLM-5 面向长程 Agent 与系统工程，GLM-4.6 更轻量。',
    models: [
      { id: 'glm-5', label: 'GLM-5 · 旗舰 Agent' },
      { id: 'glm-4.6', label: 'GLM-4.6 · 均衡通用' }
    ]
  },
  {
    id: 'moonshot',
    name: 'Kimi',
    latin: 'MOONSHOT',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k3.2-flash',
    requiresKey: true,
    keyUrl: 'https://platform.kimi.com/console/api-keys',
    hint: '月之暗面 Kimi 开放平台。Kimi K3.2 Flash 主打高频日常任务，K3.1 Pro 适合复杂规划。',
    models: [
      { id: 'kimi-k3.2-flash', label: 'Kimi K3.2 Flash · 快速高性价比' },
      { id: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro · 深度推理' },
      { id: 'kimi-k3', label: 'Kimi K3 · 上一代旗舰' }
    ]
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    latin: 'MINIMAX',
    baseUrl: 'https://api.minimaxi.com/v1',
    defaultModel: 'MiniMax-M3.1-Flash',
    requiresKey: true,
    keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    hint: 'MiniMax 开放平台。国内站使用 api.minimaxi.com，国际站可改为 api.minimax.io/v1。',
    models: [
      { id: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash · 高吞吐' },
      { id: 'MiniMax-M3', label: 'MiniMax M3 · 旗舰多模态' }
    ]
  },
  {
    id: 'openai',
    name: 'OpenAI',
    latin: 'OPENAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5-mini',
    requiresKey: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    hint: 'OpenAI 官方接口。不同账号可用模型不同，建议点击“获取模型”拉取当前密钥可用的列表。',
    models: [
      { id: 'gpt-5-mini', label: 'GPT-5 mini · 轻量快速' },
      { id: 'gpt-5', label: 'GPT-5 · 旗舰' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini · 经典' }
    ]
  },
  {
    id: 'ollama',
    name: 'Ollama',
    latin: 'LOCAL',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:8b',
    requiresKey: false,
    keyUrl: 'https://ollama.com/download',
    hint: '本机 Ollama 服务，无需 API Key。先执行 ollama pull，再点击“获取模型”读取本机已安装模型。',
    models: [
      { id: 'qwen3:8b', label: 'Qwen3 8B · 本机推荐' },
      { id: 'deepseek-r1:7b', label: 'DeepSeek R1 7B · 本机推理' },
      { id: 'llama3.2:3b', label: 'Llama 3.2 3B · 轻量本机' }
    ]
  },
  {
    id: 'custom',
    name: '自定义',
    latin: 'CUSTOM',
    baseUrl: '',
    defaultModel: '',
    requiresKey: false,
    hint: '任何兼容 OpenAI Chat Completions + Tool Calling 的服务。填写接口地址、模型与可选密钥即可。',
    models: []
  }
]

export function providerById(id: ProviderId): ProviderPreset {
  return PROVIDERS.find((item) => item.id === id) ?? PROVIDERS[PROVIDERS.length - 1]
}

function stripForMatch(raw: string): string {
  let input = raw.trim().replace(/\/+$/, '')
  input = input.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '')
  return input.toLowerCase()
}

/** Match a stored base URL against the built-in presets; unknown URLs are custom. */
export function detectProviderId(baseUrl: string, model?: string): ProviderId {
  const value = stripForMatch(baseUrl)
  if (!value) return CUSTOM_PROVIDER_ID
  for (const provider of PROVIDERS) {
    if (provider.id === 'custom' || !provider.baseUrl) continue
    const base = stripForMatch(provider.baseUrl)
    const withoutV1 = base.endsWith('/v1') ? base.slice(0, -3) : base
    const withV1 = base.endsWith('/v1') ? base : `${base}/v1`
    if (value === base || value === withoutV1 || value === withV1) {
      return provider.id
    }
  }
  // Unknown endpoint: keep the custom preset even if the model happens to match.
  void model
  return CUSTOM_PROVIDER_ID
}

/** Merge live `/models` results with the preset's curated suggestions (curated first). */
export function mergeModelSuggestions(providerId: ProviderId, remote: string[]): ModelSuggestion[] {
  const preset = providerById(providerId)
  const seen = new Set<string>()
  const merged: ModelSuggestion[] = []
  for (const item of preset.models) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  for (const id of remote) {
    const clean = id.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    merged.push({ id: clean, label: clean })
  }
  return merged
}
