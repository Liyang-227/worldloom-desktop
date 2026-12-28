import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchWorldloom, openSample, type LaunchedApp } from './helpers'
import { MockLmServer } from './mock-lm'

let ctx: LaunchedApp
let mock: MockLmServer | undefined

test.afterEach(async () => {
  await ctx?.close()
  await mock?.close()
  mock = undefined
})

function readOnboarding(userData: string): Record<string, boolean> {
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')) as {
    onboarding?: Record<string, boolean>
  }
  return saved.onboarding ?? {}
}

test('first-run journey: boot splash → welcome → five-step guide → editor-aware chat → review completes', async () => {
  test.setTimeout(120_000)
  const proposalText = '# 守夜人\n\n在雾海群岛的潮汐观测塔上，记录每一次潮汐更替的守望者。\n'
  mock = new MockLmServer({
    path: '03-人物/守夜人.md',
    mode: 'create',
    content: proposalText,
    summary: '新增人物「守夜人」',
    rationale: '补全雾海群岛观测塔的守望者设定。',
    finalText: '守夜人的人物档案提案已备好，请确认。'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot, userData } = ctx

  // 0) The boot curtain holds the first paint with the real brand copy, then parts cleanly.
  const boot = page.locator('.wl-boot')
  await expect(boot).toBeVisible()
  await expect(boot).toContainText('可续写')
  await expect(boot.getByRole('progressbar', { name: '启动进度' })).toBeVisible()
  await expect(boot).toBeHidden({ timeout: 10_000 })
  await expect(page.locator('.wl-welcome')).toBeVisible()

  // The welcome guide entry explains what will happen when no workspace is open yet.
  await page.locator('.wl-guide-link').click()
  await expect(
    page.locator('.wl-toast-text', { hasText: '打开创作空间后，工作区会显示五步起步引导。' })
  ).toBeVisible()

  await openSample(page)
  const guide = page.locator('.wl-guide')
  const progress = guide.getByRole('progressbar', { name: '引导完成进度' })
  const steps = guide.locator('.wl-guide-step')
  await expect(guide).toBeVisible()
  await expect(guide).toHaveAttribute('data-open', 'true')
  await expect(progress).toHaveAttribute('aria-valuenow', '1')
  await expect(steps.nth(0)).toHaveAttribute('data-state', 'done')

  // 02 Write: typing in the editor completes the step and emits a live editor snapshot.
  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.press('Control+End')
  const marker = '\n\n守夜人记录：潮汐更替测试。'
  await page.keyboard.insertText(marker)
  await expect(steps.nth(1)).toHaveAttribute('data-state', 'done')
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Shift+ArrowLeft')
  const selected = marker.slice(-4)
  const editorContext = page.locator('.agent-editor-ctx')
  await expect(editorContext).toContainText('README.md')
  await expect(editorContext.locator('.ctx-tag.is-dirty')).toContainText('未保存')
  await expect(editorContext.locator('.ctx-chip.is-sel')).toContainText('已选 4 字')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')

  // 03 Model: the guide opens settings; a provider tile + fetched model list + save completes the step.
  await guide.getByRole('button', { name: '去完成：连上协作者' }).click()
  const settings = page.getByRole('dialog', { name: '设置' })
  await expect(settings).toBeVisible()
  const providerGroup = settings.getByRole('group', { name: '模型服务预设' })
  await expect(providerGroup.getByRole('button')).toHaveCount(7)
  for (const name of ['DeepSeek', '智谱 GLM', 'Kimi', 'MiniMax', 'OpenAI', 'Ollama', '自定义']) {
    await expect(providerGroup.getByRole('button', { name, exact: true })).toBeVisible()
  }
  await settings.getByLabel(/^接口地址/).fill(mock.baseUrl)
  await settings.getByLabel(/^模型\s/).fill('mock-weaver')
  await settings.locator('input[type="password"]').fill('sk-e2e-onboarding')
  await settings.getByRole('button', { name: '获取模型' }).click()
  await expect(settings.locator('.stg-model-status.is-ok')).toContainText('已获取 1 个远程模型')
  await expect(
    settings.getByRole('list', { name: '模型建议列表' }).getByRole('button', { name: 'mock-weaver', exact: true })
  ).toBeVisible()
  await settings.getByRole('button', { name: '测试连接' }).click()
  const notice = settings.locator('.stg-notice.is-ok')
  await expect(notice).toContainText('连接成功')
  await expect(notice).not.toContainText('：连接成功')
  await expect(notice).toContainText(/连接成功（\d+ ms）：服务正常/)
  await settings.getByRole('button', { name: '保存设置' }).click()
  await expect(settings).toBeHidden()
  await expect(progress).toHaveAttribute('aria-valuenow', '3')
  await expect(steps.nth(2)).toHaveAttribute('data-state', 'done')

  // 04 Chat: the guide focuses the composer; the request carries the live editor snapshot.
  await guide.getByRole('button', { name: '去完成：和它聊一聊' }).click()
  const composer = page.getByLabel('给协作者的消息')
  await expect(composer).toBeFocused()
  await composer.fill('请认识一下我，并新增一位守夜人。')
  await page.getByRole('button', { name: '发送消息' }).click()
  const card = page.getByRole('region', { name: '文件修改提案 03-人物/守夜人.md' })
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(card).toHaveClass(/is-pending/)
  await expect(progress).toHaveAttribute('aria-valuenow', '4')
  await expect(steps.nth(3)).toHaveAttribute('data-state', 'done')
  const usage = page.locator('.msg-usage').last()
  await expect(usage).toContainText('↑360')
  await expect(usage).toContainText('↓120 tokens')

  expect(mock.chatRequests.length).toBeGreaterThan(0)
  const firstRequest = mock.chatRequests[0].body as {
    messages: { role: string; content?: string }[]
    tools: { function: { name: string } }[]
  }
  expect(firstRequest.tools.map((tool) => tool.function.name)).toEqual([
    'list_files',
    'read_file',
    'search_project',
    'find_files',
    'get_editor_context',
    'propose_file',
    'propose_edit',
    'web_search'
  ])
  const systemText = firstRequest.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content ?? '')
    .join('\n')
  expect(systemText).toContain('当前编辑器状态')
  expect(systemText).toContain('当前激活文件：README.md')
  expect(systemText).toContain(selected)

  // 05 Review: the guide locates the pending proposal; adopting it finishes all five steps.
  await guide.getByRole('button', { name: '去完成：审阅并采纳' }).click()
  await expect(page.locator('.wl-toast-text', { hasText: '已定位到待确认的提案' })).toBeVisible()
  await card.getByRole('button', { name: '采纳修改' }).click()
  await expect(card).toHaveClass(/is-applied/)
  await expect.poll(() => fs.existsSync(path.join(sampleRoot, '03-人物', '守夜人.md'))).toBe(true)
  expect(fs.readFileSync(path.join(sampleRoot, '03-人物', '守夜人.md'), 'utf8')).toBe(proposalText)
  await expect(guide.locator('.wl-guide-done')).toContainText('五步都走完了。')
  await expect(progress).toHaveAttribute('aria-valuenow', '5')
  await guide.getByRole('button', { name: '收起引导' }).click()
  await expect(guide).toHaveCount(0)
  await expect(page.locator('.wl-toast-text', { hasText: '已收起起步引导' })).toBeVisible()
  await expect
    .poll(() => readOnboarding(userData))
    .toMatchObject({ dismissed: true, workspace: true, write: true, model: true, chat: true, review: true })
  expect(errors).toEqual([])
})

test('guide collapses, dismisses without re-tracing earlier steps, and can be reopened from the command palette', async () => {
  ctx = await launchWorldloom()
  const { page, errors, userData } = ctx
  await openSample(page)
  const guide = page.locator('.wl-guide')
  await expect(guide).toHaveAttribute('data-open', 'true')

  // Collapse → only the compact bar remains; expand restores the five steps.
  await guide.locator('.wl-guide-toggle').click()
  await expect(guide).toHaveAttribute('data-open', 'false')
  await expect(guide.locator('.wl-guide-steps')).toHaveCount(0)
  await expect(guide.getByRole('button', { name: /新手引导|展开/ }).first()).toBeVisible()
  await guide.locator('.wl-guide-toggle').click()
  await expect(guide).toHaveAttribute('data-open', 'true')
  await expect(guide.getByRole('list', { name: '五步起步引导' })).toBeVisible()

  // Dismiss: the guide disappears, the choice is persisted, and the toast points to the palette.
  await guide.getByRole('button', { name: '不再显示' }).click()
  await expect(guide).toHaveCount(0)
  await expect(
    page.locator('.wl-toast-text', { hasText: '已收起起步引导，可在命令面板中重新打开。' })
  ).toBeVisible()
  await expect.poll(() => readOnboarding(userData).dismissed).toBe(true)

  // Re-run the guide from the command palette: it reopens and clears the dismissed flag.
  await page.keyboard.press('Control+K')
  const palette = page.getByRole('dialog', { name: '快速跳转与命令' })
  await expect(palette).toBeVisible()
  await palette.getByLabel('搜索稿件或命令').fill('新手引导')
  await palette.getByRole('option', { name: /打开新手引导/ }).click()
  await expect(palette).toBeHidden()
  await expect(guide).toBeVisible()
  await expect(guide).toHaveAttribute('data-open', 'true')
  await expect.poll(() => readOnboarding(userData).dismissed).toBe(false)
  expect(errors).toEqual([])
})
