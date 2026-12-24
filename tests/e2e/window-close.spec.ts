import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchWorldloom, openSample, readProjectFile, type LaunchedApp } from './helpers'

let ctx: LaunchedApp

test.afterEach(async () => {
  await ctx?.close()
})

test('close guard: conflict pauses close, cancel keeps the window, save-and-close refuses to overwrite, discard exits', async () => {
  ctx = await launchWorldloom()
  const { page, app, sampleRoot } = ctx
  await openSample(page)

  const readmePath = path.join(sampleRoot, 'README.md')
  const external = `${readProjectFile(sampleRoot, 'README.md')}\n\n外部编辑标记：只应保留磁盘版本。`
  fs.writeFileSync(readmePath, external, 'utf8')

  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n内部未保存标记：不应自动覆盖磁盘。')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')
  await expect(page.locator('.wl-toast').filter({ hasText: '在磁盘上已发生变化' })).toBeVisible({ timeout: 6000 })

  const closeBtn = page.locator('.wl-win-btn[data-action="close"]')
  const prompt = page.getByRole('dialog', { name: '还有未保存的稿件' })

  // A dirty close pauses and lists the manuscript plus its unresolved conflict.
  await closeBtn.click()
  await expect(prompt).toBeVisible()
  await expect(prompt.locator('.wl-close-list')).toContainText('README.md')
  await expect(prompt.locator('.wl-close-list-tag')).toHaveText('保存冲突')

  // Cancel returns to the workspace without closing the app or touching disk.
  await prompt.getByRole('button', { name: '取消' }).click()
  await expect(prompt).toBeHidden()
  await expect(page.locator('.wl-appbar')).toBeVisible()
  expect(readProjectFile(sampleRoot, 'README.md')).toBe(external)

  // The guard must be reachable above the settings dialog (which sits at z-index 2000).
  await page.getByRole('button', { name: '打开设置' }).click()
  const settings = page.getByRole('dialog', { name: '设置' })
  await expect(settings).toBeVisible()
  await closeBtn.click()
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button', { name: '取消' }).click()
  await expect(prompt).toBeHidden()
  await expect(settings).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()

  // "Save and close" refuses to silently overwrite a conflicted manuscript.
  await closeBtn.click()
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button', { name: '保存并关闭' }).click()
  await expect(prompt.locator('.modal-error')).toContainText('与磁盘内容冲突')
  await expect(prompt).toBeVisible()
  expect(readProjectFile(sampleRoot, 'README.md')).toBe(external)

  // Only an explicit discard closes the window; the external file stays intact.
  const closed = app.waitForEvent('close')
  // The app exits as soon as the click is handled, so Playwright may lose the page
  // before its click promise settles. Wait for the process to close and absorb that
  // expected teardown error; the click still has to wait for the button to be enabled.
  const discard = prompt
    .getByRole('button', { name: '放弃并关闭' })
    .click()
    .catch(() => undefined)
  await closed
  await discard
  expect(readProjectFile(sampleRoot, 'README.md')).toBe(external)
  expect(readProjectFile(sampleRoot, 'README.md')).not.toContain('内部未保存标记')
})

test('close guard: a native window close saves pending edits when the user chooses save-and-close', async () => {
  ctx = await launchWorldloom()
  const { page, app, sampleRoot } = ctx
  await openSample(page)

  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n关窗时保存的标记。')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')
  // Let React flush the dirty flag to the main process, but stay far below the 1100ms autosave delay.
  await page.waitForTimeout(80)

  // Simulate Alt+F4 / taskbar close: main-process BrowserWindow.close(), not the in-app button.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close()
  })
  const prompt = page.getByRole('dialog', { name: '还有未保存的稿件' })
  await expect(prompt).toBeVisible()
  await expect(prompt.locator('.wl-close-list')).toContainText('README.md')
  await expect(prompt.locator('.wl-close-list-tag')).toHaveCount(0)

  const closed = app.waitForEvent('close')
  const saveAndClose = prompt
    .getByRole('button', { name: '保存并关闭' })
    .click()
    .catch(() => undefined)
  await closed
  await saveAndClose
  expect(readProjectFile(sampleRoot, 'README.md')).toContain('关窗时保存的标记。')
})
