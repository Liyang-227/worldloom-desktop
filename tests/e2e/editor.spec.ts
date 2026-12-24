import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchWorldloom, openSample, readProjectFile, type LaunchedApp } from './helpers'

let ctx: LaunchedApp

test.afterEach(async () => {
  await ctx?.close()
})

test('typing autosaves to disk, Ctrl+S works, and the Markdown preview renders the new heading', async () => {
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot } = ctx
  await openSample(page)

  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n## 织机补遗\n\n自动保存由端到端测试验证。')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')
  await expect
    .poll(() => readProjectFile(sampleRoot, 'README.md'), { timeout: 8_000 })
    .toContain('自动保存由端到端测试验证。')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'saved')
  await expect(page.locator('.wl-header-status')).toContainText('已保存于')
  const onDisk = readProjectFile(sampleRoot, 'README.md')
  expect(onDisk).toContain('## 织机补遗')
  // No duplicate save warning / dirty marker lingers.
  await expect(page.locator('.tree-dirty')).toHaveCount(0)

  // Preview mode hides the editor and renders sanitized Markdown.
  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '预览' }).click()
  await expect(page.locator('.wl-preview-stage')).toBeVisible()
  await expect(page.locator('.wl-editor-stage')).toHaveAttribute('data-hidden', 'true')
  await expect(page.locator('.wl-markdown h2', { hasText: '织机补遗' })).toBeVisible()
  await expect(page.locator('.wl-markdown')).toContainText('自动保存由端到端测试验证。')

  // Back to edit, then an explicit Ctrl+S must flush immediately.
  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '编辑' }).click()
  await expect(page.locator('.wl-editor-stage')).not.toHaveAttribute('data-hidden', 'true')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n手动保存回执。')
  await page.keyboard.press('Control+S')
  await expect
    .poll(() => readProjectFile(sampleRoot, 'README.md'), { timeout: 4_000 })
    .toContain('手动保存回执。')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'saved')

  expect(errors).toEqual([])
})

test('create, rename and delete a manuscript from the sidebar tree', async () => {
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot } = ctx
  await openSample(page)

  // Create a root-level manuscript.
  await page.getByRole('button', { name: '新建稿件' }).click()
  const createDialog = page.getByRole('dialog', { name: '新建稿件' })
  await expect(createDialog).toBeVisible()
  await createDialog.getByLabel('名称').fill('织机札记')
  await createDialog.getByRole('button', { name: '创建并打开' }).click()
  await expect(createDialog).toBeHidden()
  await expect(page.locator('.wl-header-name')).toHaveText('织机札记.md')
  expect(fs.existsSync(path.join(sampleRoot, '织机札记.md'))).toBe(true)

  // Write into the fresh file and let autosave flush.
  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.insertText('# 织机札记\n\n第一条记录。')
  await expect
    .poll(() => readProjectFile(sampleRoot, '织机札记.md'), { timeout: 8_000 })
    .toContain('第一条记录。')

  // Rename through the row's context menu; the open tab and disk both follow.
  await page.getByRole('button', { name: '织机札记.md 的更多操作' }).click()
  await page.getByRole('menuitem', { name: '重命名' }).click()
  const renameDialog = page.getByRole('dialog', { name: '重命名稿件' })
  // The prompt intentionally preselects only the filename stem (keeping the
  // extension), so simulate a deliberate replace-all rather than fill(),
  // which would replace only the current selection and leave a second ".md".
  await renameDialog.getByLabel('新名称').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText('织机新名.md')
  await renameDialog.getByRole('button', { name: '保存名称' }).click()
  await expect(renameDialog).toBeHidden()
  await expect.poll(() => fs.existsSync(path.join(sampleRoot, '织机新名.md'))).toBe(true)
  expect(fs.existsSync(path.join(sampleRoot, '织机札记.md'))).toBe(false)
  await expect(page.locator('.wl-header-name')).toHaveText('织机新名.md')
  await expect(page.locator('.tree-name', { hasText: '织机新名.md' })).toBeVisible()

  // Delete with confirmation; the file and its tab are gone.
  await page.getByRole('button', { name: '织机新名.md 的更多操作' }).click()
  await page.getByRole('menuitem', { name: '删除' }).click()
  await expect(page.getByRole('dialog', { name: '删除稿件' })).toBeVisible()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect.poll(() => fs.existsSync(path.join(sampleRoot, '织机新名.md'))).toBe(false)
  await expect(page.locator('.tree-name', { hasText: '织机新名.md' })).toHaveCount(0)
  await expect(page.locator('.wl-header-name')).not.toHaveText('织机新名.md')

  // A new folder shows up in the tree too.
  await page.getByRole('button', { name: '新建文件夹' }).click()
  const folderDialog = page.getByRole('dialog', { name: '新建文件夹' })
  await folderDialog.getByLabel('名称').fill('设定补遗')
  await folderDialog.getByRole('button', { name: '创建文件夹' }).click()
  await expect(folderDialog).toBeHidden()
  await expect.poll(() => fs.statSync(path.join(sampleRoot, '设定补遗')).isDirectory()).toBe(true)
  await expect(page.locator('.tree-name', { hasText: '设定补遗' })).toBeVisible()

  expect(errors).toEqual([])
})
