import { test, expect } from '@playwright/test'
import { launchWorldloom, openSample, readProjectFile, type LaunchedApp } from './helpers'

let ctx: LaunchedApp

test.afterEach(async () => {
  await ctx?.close()
})

async function triggerSampleSwitch(page: LaunchedApp['page']): Promise<void> {
  await page.keyboard.press('Control+K')
  const palette = page.getByRole('dialog', { name: '快速跳转与命令' })
  await expect(palette).toBeVisible()
  await palette.getByLabel('搜索稿件或命令').fill('新建示例世界')
  await palette.getByRole('option', { name: /新建示例世界/ }).click()
}

test('project switch guard: unsaved drafts stay put while deciding; cancel, save and discard each behave as labeled', async () => {
  ctx = await launchWorldloom()
  const { page, sampleRoot, errors } = ctx
  await openSample(page)

  const editor = page.locator('.cm-content')
  const prompt = page.getByRole('dialog', { name: '切换前还有未保存的稿件' })
  const readmePath = 'README.md'

  // --- Cancel: drafts neither disappear nor autosave while the prompt is open ---
  const markerA = '\n\n切换守卫取消标记。'
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(markerA)
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')
  await triggerSampleSwitch(page)
  await expect(prompt).toBeVisible()
  await expect(prompt.locator('.wl-close-list')).toContainText('README.md')
  await expect(prompt.locator('.wl-close-list-tag')).toHaveCount(0)

  // Autosave is paused for the prompt: after >1.1s the draft is still dirty on
  // disk and still listed in the dialog.
  await page.waitForTimeout(1400)
  await expect(prompt.locator('.wl-close-list')).toContainText('README.md')
  expect(readProjectFile(sampleRoot, readmePath)).not.toContain('切换守卫取消标记')

  await prompt.getByRole('button', { name: '取消' }).click()
  await expect(prompt).toBeHidden()
  await expect(editor).toContainText('切换守卫取消标记')
  // Closing the prompt resumes autosave, so the kept draft lands on disk.
  await expect.poll(() => readProjectFile(sampleRoot, readmePath)).toContain('切换守卫取消标记')

  // --- Save and continue: edits are flushed before the project reloads ---
  const markerB = '\n\n切换守卫保存标记。'
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(markerB)
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')
  await triggerSampleSwitch(page)
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button', { name: '保存并继续' }).click()
  await expect(prompt).toBeHidden()
  await expect.poll(() => readProjectFile(sampleRoot, readmePath)).toContain('切换守卫保存标记')
  await expect.poll(() => readProjectFile(sampleRoot, readmePath)).toContain('切换守卫取消标记')
  await expect(page.locator('.wl-appbar')).toBeVisible()
  await expect(page.locator('.wl-header-name')).toHaveText('README.md')

  // --- Discard and continue: edits are dropped and the tab reloads from disk ---
  const markerC = '\n\n切换守卫放弃标记。'
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(markerC)
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')
  await triggerSampleSwitch(page)
  await expect(prompt).toBeVisible()
  await expect(prompt.locator('.wl-close-list')).toContainText('README.md')
  await prompt.getByRole('button', { name: '放弃并继续' }).click()
  await expect(prompt).toBeHidden()
  await expect(editor).not.toContainText('切换守卫放弃标记')
  await expect(editor).toContainText('切换守卫保存标记')
  expect(readProjectFile(sampleRoot, readmePath)).not.toContain('切换守卫放弃标记')

  expect(errors).toEqual([])
})
