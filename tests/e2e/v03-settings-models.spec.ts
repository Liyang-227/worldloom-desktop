import { test, expect } from '@playwright/test'
import { launchWorldloom, openSample, openSettings, type LaunchedApp } from './helpers'
import { MockLmServer } from './mock-lm'

let ctx: LaunchedApp
let mock: MockLmServer | undefined

test.afterEach(async () => {
  await ctx?.close()
  await mock?.close()
  mock = undefined
})

test('settings: seven provider presets, curated suggestions, live /models fetch, and saving the picked model', async () => {
  mock = new MockLmServer({
    path: '03-人物/织灯.md',
    mode: 'create',
    content: '# 织灯\n',
    summary: '占位'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)
  await openSettings(page)

  const dialog = page.getByRole('dialog', { name: '设置' })
  const providerGroup = dialog.getByRole('group', { name: '模型服务预设' })
  const baseUrl = dialog.getByLabel(/^接口地址/)
  const model = dialog.getByLabel(/^模型\s/)
  const providerButton = (name: string) => providerGroup.getByRole('button', { name, exact: true })

  await expect(providerGroup.getByRole('button')).toHaveCount(7)
  // Defaults: DeepSeek Flash is the first-run preset.
  await expect(providerButton('DeepSeek')).toHaveAttribute('aria-pressed', 'true')
  await expect(baseUrl).toHaveValue('https://api.deepseek.com')
  await expect(model).toHaveValue('deepseek-flash')
  const deepseekSuggestions = dialog.getByRole('list', { name: '模型建议列表' })
  await expect(deepseekSuggestions.getByRole('button', { name: /deepseek-flash/ })).toBeVisible()
  await expect(deepseekSuggestions.getByRole('button', { name: /deepseek-v4-pro/ })).toBeVisible()

  // Each built-in provider fills its own endpoint and default model.
  const expected: Array<[string, string, string]> = [
    ['智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4', 'glm-5'],
    ['Kimi', 'https://api.moonshot.cn/v1', 'kimi-k3.2-flash'],
    ['MiniMax', 'https://api.minimaxi.com/v1', 'MiniMax-M3.1-Flash'],
    ['OpenAI', 'https://api.openai.com/v1', 'gpt-5-mini'],
    ['Ollama', 'http://127.0.0.1:11434/v1', 'qwen3:8b']
  ]
  for (const [name, expectedBase, expectedModel] of expected) {
    await providerButton(name).click()
    await expect(providerButton(name)).toHaveAttribute('aria-pressed', 'true')
    await expect(baseUrl).toHaveValue(expectedBase)
    await expect(model).toHaveValue(expectedModel)
  }
  // Ollama is keyless; the provider card says so and links to the installer.
  await expect(dialog.locator('.stg-prov-key')).not.toHaveClass(/is-required/)
  await expect(dialog.getByRole('button', { name: '安装 Ollama' })).toBeVisible()

  // Curated suggestions are clickable and fill the model input (Kimi's Pro option).
  await providerButton('Kimi').click()
  const kimiSuggestions = dialog.getByRole('list', { name: '模型建议列表' })
  await kimiSuggestions.getByRole('button', { name: /kimi-k3\.1-pro/ }).click()
  await expect(model).toHaveValue('kimi-k3.1-pro')
  await expect(kimiSuggestions.getByRole('button', { name: /kimi-k3\.1-pro/ })).toHaveAttribute('aria-pressed', 'true')

  // Custom keeps the current endpoint/model until overwritten.
  await providerButton('自定义').click()
  await expect(providerButton('自定义')).toHaveAttribute('aria-pressed', 'true')
  await expect(baseUrl).toHaveValue('https://api.moonshot.cn/v1')
  await expect(model).toHaveValue('kimi-k3.1-pro')

  // Point at the local mock, pull the live model list, and pick the fetched model.
  await baseUrl.fill(mock.baseUrl)
  await model.fill('before-fetch')
  await dialog.locator('input[type="password"]').fill('sk-e2e-models')
  await dialog.getByRole('button', { name: '获取模型' }).click()
  await expect(dialog.locator('.stg-model-status.is-ok')).toContainText('已获取 1 个远程模型')
  const fetchButton = dialog.getByRole('list', { name: '模型建议列表' }).getByRole('button', {
    name: 'mock-weaver',
    exact: true
  })
  await expect(fetchButton).toBeVisible()
  await fetchButton.click()
  await expect(model).toHaveValue('mock-weaver')
  await expect(fetchButton).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('.stg-model-count')).toContainText('01')

  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('.agent-model')).toHaveText('mock-weaver')
  await expect(page.locator('.agent-conn')).toContainText('连接已配置')
  // The GET /models call really went through the main-process IPC with the custom endpoint.
  expect(mock.requests.some((request) => request.method === 'GET' && request.url === '/v1/models')).toBe(true)
  expect(errors).toEqual([])
})
