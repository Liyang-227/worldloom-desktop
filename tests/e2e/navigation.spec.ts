import { test, expect } from '@playwright/test'
import { launchWorldloom, openSample, openSettings, type LaunchedApp } from './helpers'
import fs from 'node:fs'
import path from 'node:path'

let launched: LaunchedApp

test.beforeEach(async () => {
  launched = await launchWorldloom()
  await openSample(launched.page)
})

test.afterEach(async () => {
  expect(launched.errors, `renderer errors: ${launched.errors.join(' | ')}`).toEqual([])
  await launched.close()
})

test('command palette jumps between files, toggles theme and panels, and closes with Escape', async () => {
  const { page, app } = launched
  const palette = page.getByRole('dialog', { name: '快速跳转与命令' })

  await page.keyboard.press('Control+K')
  await expect(palette).toBeVisible()
  await palette.getByLabel('搜索稿件或命令').fill('林栖')
  const fileOption = palette.getByRole('option', { name: /林栖\.md/ })
  await expect(fileOption).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
  await expect(page.locator('.wl-header-name')).toHaveText('林栖.md')
  await expect(page.locator('.wl-crumb')).toHaveText('03-人物/林栖.md')
  await expect(page.locator('.cm-content')).toContainText('林栖')

  // Theme command from the palette updates DOM, toast and persisted settings.
  await page.keyboard.press('Control+K')
  await palette.getByLabel('搜索稿件或命令').fill('切换至深色主题')
  await palette.getByRole('option', { name: /切换至深色主题/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('.wl-toast').filter({ hasText: '已切换至深色主题。' })).toBeVisible()
  const boot = await page.evaluate(() => window.worldloom.app.bootstrap())
  expect(boot.settings.theme).toBe('dark')

  // Sidebar command, then keyboard shortcuts for the panels.
  await page.keyboard.press('Control+K')
  await palette.getByLabel('搜索稿件或命令').fill('收起稿件栏')
  await palette.getByRole('option', { name: /收起稿件栏/ }).click()
  await expect(page.locator('aside[aria-label="稿件栏"]')).toHaveCount(0)
  await page.keyboard.press('Control+Shift+B')
  await expect(page.locator('aside[aria-label="稿件栏"]')).toBeVisible()
  await page.keyboard.press('Control+Shift+A')
  await expect(page.locator('aside[aria-label="创作协作者"]')).toHaveCount(0)
  await page.keyboard.press('Control+Shift+A')
  await expect(page.locator('aside[aria-label="创作协作者"]')).toBeVisible()

  // Escape closes the palette.
  await page.keyboard.press('Control+P')
  await expect(palette).toBeVisible()
  await expect(palette.getByLabel('搜索稿件或命令')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()

  // Unrelated renderer errors should not appear while toggling.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('full-text search lists matches, jumps to a hit, reports no matches and clears', async () => {
  const { page } = launched
  const search = page.getByLabel('搜索全部稿件')
  const results = page.locator('.side-results')

  await search.fill('潮汐')
  await expect(results).toBeVisible()
  await expect(results.locator('.side-section-count')).toContainText('处匹配', { timeout: 8_000 })
  await expect(results.getByText(/0 处匹配/)).toHaveCount(0)
  const rows = results.locator('.result-row')
  await expect(rows.first()).toBeVisible()
  expect(await rows.count()).toBeGreaterThan(0)
  await rows.first().click()
  await expect(page.locator('.wl-header-name')).not.toHaveText('README.md')
  await expect(page.locator('.cm-content')).toContainText('潮汐', { timeout: 8_000 })

  await search.fill('没有这个设定xyz')
  await expect(results.locator('.side-section-count')).toHaveText('0 处匹配', { timeout: 8_000 })
  await expect(results.locator('.side-blank')).toContainText('没有在稿件里找到')
  await page.getByRole('button', { name: '清空搜索' }).click()
  await expect(results).toHaveCount(0)
  await expect(page.locator('.tree')).toBeVisible()
  await expect(search).toHaveValue('')
})

test('settings validates fields, saves a connection and theme, and persists across reload', async () => {
  const { page } = launched
  await openSettings(page)
  const dialog = page.getByRole('dialog', { name: '设置' })
  const baseUrl = dialog.getByLabel(/^接口地址/)
  const model = dialog.getByLabel(/^模型\s/)

  await baseUrl.fill('not-a-url')
  await model.fill('')
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('alert').first()).toBeVisible()
  await expect(dialog.getByText('请先修正标出的字段，再保存设置。')).toBeVisible()
  await expect(baseUrl).toHaveAttribute('aria-invalid', 'true')
  await expect(model).toHaveAttribute('aria-invalid', 'true')

  await baseUrl.fill('http://127.0.0.1:59999/v1')
  await model.fill('demo-model')
  await dialog.locator('input[type="password"]').fill('sk-nav-key')
  await dialog.getByRole('radio', { name: /深色/ }).click()
  await expect(dialog.getByRole('radio', { name: /深色/ })).toHaveAttribute('aria-checked', 'true')
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

  const boot = await page.evaluate(() => window.worldloom.app.bootstrap())
  expect(boot.settings.theme).toBe('dark')
  expect(boot.settings.agent.baseUrl).toBe('http://127.0.0.1:59999/v1')
  expect(boot.settings.agent.model).toBe('demo-model')
  expect(boot.settings.agent.hasApiKey).toBe(true)
  const onDisk = fs.readFileSync(path.join(launched.userData, 'settings.json'), 'utf8')
  const persisted = JSON.parse(onDisk) as { theme: string; agent: { baseUrl: string; model: string; apiKeyEncrypted?: string } }
  expect(persisted.theme).toBe('dark')
  expect(persisted.agent.baseUrl).toBe('http://127.0.0.1:59999/v1')
  expect(persisted.agent.model).toBe('demo-model')
  expect(persisted.agent.apiKeyEncrypted).toBeTruthy()
  expect(onDisk).not.toContain('sk-nav-key')

  // Reload from disk: theme and connection settings must be restored.
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark', { timeout: 8_000 })
  await page.getByRole('button', { name: /模型设置/ }).click()
  const again = page.getByRole('dialog', { name: '设置' })
  await expect(again).toBeVisible()
  await expect(again.getByLabel(/^接口地址/)).toHaveValue('http://127.0.0.1:59999/v1')
  await expect(again.getByLabel(/^模型\s/)).toHaveValue('demo-model')
  await expect(again.getByRole('radio', { name: /深色/ })).toHaveAttribute('aria-checked', 'true')
  await again.getByRole('button', { name: '取消' }).click()
  await expect(again).toBeHidden()
})

test('editor tabs, split preview and resizable sidebar work together', async () => {
  const { page } = launched
  // Close the agent pane so the editor has room for the split mode.
  await page.keyboard.press('Control+Shift+A')
  await expect(page.locator('aside[aria-label="创作协作者"]')).toHaveCount(0)

  const palette = page.getByRole('dialog', { name: '快速跳转与命令' })
  await page.keyboard.press('Control+K')
  await palette.getByLabel('搜索稿件或命令').fill('林栖')
  await palette.getByRole('option', { name: /林栖\.md/ }).click()
  await expect(page.locator('.wl-header-name')).toHaveText('林栖.md')
  await page.keyboard.press('Control+K')
  await palette.getByLabel('搜索稿件或命令').fill('README')
  await palette.getByRole('option', { name: /README\.md/ }).click()
  await expect(page.locator('.wl-header-name')).toHaveText('README.md')
  await expect(page.getByRole('tab')).toHaveCount(2)
  await page.getByRole('tab', { name: /林栖\.md/ }).click()
  await expect(page.locator('.wl-header-name')).toHaveText('林栖.md')

  const modes = page.getByRole('group', { name: '视图模式' })
  await modes.getByRole('button', { name: '分栏' }).click()
  const preview = page.locator('.wl-preview-stage')
  await expect(preview).toBeVisible()
  await expect(preview).toHaveAttribute('data-split', 'true')
  await expect(page.locator('.wl-editor-stage')).toBeVisible()
  await expect(page.locator('.wl-markdown')).toContainText('林栖')
  await modes.getByRole('button', { name: '预览' }).click()
  await expect(page.locator('.wl-editor-stage')).toBeHidden()
  await expect(preview).not.toHaveAttribute('data-split', 'true')
  await modes.getByRole('button', { name: '编辑' }).click()
  await expect(preview).toBeHidden()

  // Keyboard resizing on the sidebar separator and double-click reset.
  const resizer = page.getByRole('separator', { name: '调整稿件栏宽度' })
  const before = Number(await resizer.getAttribute('aria-valuenow'))
  await resizer.focus()
  await page.keyboard.press('ArrowRight')
  await expect(resizer).toHaveAttribute('aria-valuenow', String(before + 12))
  await resizer.dblclick()
  await expect(resizer).toHaveAttribute('aria-valuenow', String(before))
})
