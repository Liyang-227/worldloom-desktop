import { test, expect } from '@playwright/test'
import { launchWorldloom, openSample, openSettings, connectModel, type LaunchedApp } from './helpers'
import { MockLmServer } from './mock-lm'

let ctx: LaunchedApp
let mock: MockLmServer | undefined

test.afterEach(async () => {
  await ctx?.close()
  await mock?.close()
  mock = undefined
})

test('agent: context attachments are not capped at six; every selected manuscript and the live editor snapshot reach the model', async () => {
  test.setTimeout(90_000)
  mock = new MockLmServer({
    path: '03-人物/潮汐守望者.md',
    mode: 'create',
    content: '# 潮汐守望者\n\n在观测塔记录潮汐更替的人。\n',
    summary: '新增人物「潮汐守望者」',
    finalText: '已阅读随附稿件与编辑器状态，并整理成提案。'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)
  await openSettings(page)
  await connectModel(page, { baseUrl: mock.baseUrl, model: 'mock-weaver', apiKey: 'sk-e2e-context' })

  const allFiles = [
    'README.md',
    '00-世界观总览.md',
    '01-地理/雾海群岛.md',
    '02-势力/织港行会.md',
    '03-人物/林栖.md',
    '04-场景/沉钟礁之夜.md',
    '05-时间线/潮历纪年.md'
  ]
  const guide = page.locator('.wl-guide')
  if ((await guide.getAttribute('data-open')) === 'true') await guide.locator('.wl-guide-toggle').click()

  // All seven project files can be attached at once: one is auto-attached as the active file, the other six via 全选.
  await expect(page.locator('.agent-context-btn')).toContainText('附上稿件 0')
  await page.getByRole('button', { name: '附上稿件' }).click()
  const picker = page.getByRole('dialog', { name: '选择附上的稿件' })
  await expect(picker).toBeVisible()
  await expect(picker.locator('.context-pop-count')).toContainText('已附 0 篇 + 当前稿件')
  await expect(picker.locator('.context-pop-note')).toContainText('7 / 7')
  await picker.getByRole('button', { name: '全选' }).click()
  await expect(picker.locator('.context-pop-count')).toContainText('已附 6 篇 + 当前稿件')
  await expect(picker.locator('.context-file')).toHaveCount(7)
  await expect(picker.locator('.context-file.is-checked')).toHaveCount(7)
  await page.getByRole('button', { name: '附上稿件' }).click()
  await expect(picker).toBeHidden()
  await expect(page.locator('.agent-context-btn')).toContainText('附上稿件 6')
  await expect(page.locator('.agent-chips .agent-chip')).toHaveCount(6)
  await expect(page.locator('.agent-context-btn')).not.toContainText('/6')
  await expect(page.locator('.agent-composer')).not.toContainText('最多')

  // Put a dirty selection in the editor so the live snapshot is non-trivial.
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n未保存片段：守夜人正在记录潮汐。')
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('Shift+ArrowLeft')
  await expect(page.locator('.agent-editor-ctx .ctx-tag.is-dirty')).toContainText('未保存')
  await expect(page.locator('.agent-editor-ctx .ctx-chip.is-sel')).toContainText('已选 6 字')

  await page.getByLabel('给协作者的消息').fill('请阅读我附上的全部稿件，并新增一位潮汐守望者。')
  await page.getByRole('button', { name: '发送消息' }).click()
  const card = page.getByRole('region', { name: '文件修改提案 03-人物/潮汐守望者.md' })
  await expect(card).toBeVisible({ timeout: 20_000 })
  // Wait for the whole three-round mock turn to settle before tearing the app and server down;
  // leaving an SSE response mid-flight can keep the worker's HTTP server alive past teardown.
  await expect(page.locator('.msg-content').last()).toContainText('已阅读随附稿件与编辑器状态')
  await expect(page.locator('.msg-usage').last()).toContainText('↓120 tokens')

  // The user bubble lists all seven attached files and the first request carries each as <context_file>.
  await expect(page.locator('.msg-user-file')).toHaveCount(7)
  for (const file of allFiles) await expect(page.locator('.msg-user-file', { hasText: file })).toBeVisible()
  const firstBody = mock.chatRequests[0].body as { messages: { role: string; content?: string }[] }
  const firstRequestText = firstBody.messages.map((message) => message.content ?? '').join('\n')
  for (const file of allFiles) expect(firstRequestText).toContain(`<context_file path="${file}">`)
  expect(firstRequestText).toContain('当前编辑器状态')
  expect(firstRequestText).toContain('当前激活文件：README.md')
  expect(firstRequestText).toContain('未保存')
  expect(firstRequestText).toContain('守夜人正在记录潮汐')
  expect(errors).toEqual([])
})
