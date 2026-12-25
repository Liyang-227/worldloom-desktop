import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchWorldloom, openSample, type LaunchedApp } from './helpers'

let ctx: LaunchedApp

test.afterEach(async () => {
  await ctx?.close()
})

async function collapseGuide(page: LaunchedApp['page']): Promise<void> {
  const guide = page.locator('.wl-guide')
  if ((await guide.count()) > 0 && (await guide.getAttribute('data-open')) === 'true') {
    await guide.locator('.wl-guide-toggle').click()
    await expect(guide).toHaveAttribute('data-open', 'false')
  }
}

test('sidebar: sort mode, expand/collapse all, and paginated full-text search', async () => {
  test.setTimeout(90_000)
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot } = ctx
  await openSample(page)
  await collapseGuide(page)

  // Sort control starts on 名称 and toggles to 最近修改, persisting the mode.
  const sort = page.locator('.side-sort')
  await expect(sort).toHaveAttribute('data-sort', 'name')
  await expect(sort.locator('.side-sort-value')).toHaveText('名称')
  const rootPaths = () =>
    page
      .locator('.tree > .tree-branch > .tree-row')
      .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.path ?? ''))
  await expect
    .poll(rootPaths)
    .toEqual(['01-地理', '02-势力', '03-人物', '04-场景', '05-时间线', '00-世界观总览.md', 'README.md'])

  await sort.click()
  await expect(sort).toHaveAttribute('data-sort', 'mtime')
  await expect(sort.locator('.side-sort-value')).toHaveText('最近修改')
  const stored = await page.evaluate(() => window.localStorage.getItem('wl.sidebar.sort'))
  expect(stored).toBe('mtime')
  // Folders still come first regardless of sort mode.
  const afterSort = await rootPaths()
  expect(afterSort).toHaveLength(7)
  expect(afterSort.slice(0, 5).every((item) => !item.includes('.'))).toBe(true)
  expect(afterSort.slice(5).sort()).toEqual(['00-世界观总览.md', 'README.md'])

  // Collapse all folders, then expand them all again.
  const child = page.locator('.tree-row[data-path="01-地理/雾海群岛.md"]')
  await expect(child).toBeVisible()
  await page.getByRole('button', { name: '折叠全部文件夹' }).click()
  await expect(child).toBeHidden()
  await expect(page.locator('.tree-row[data-path="01-地理"] .tree-main')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: '展开全部文件夹' })).toBeEnabled()
  await page.getByRole('button', { name: '展开全部文件夹' }).click()
  await expect(child).toBeVisible()
  await expect(page.locator('.tree-row[data-path="01-地理"] .tree-main')).toHaveAttribute('aria-expanded', 'true')

  // Search returns 70 matches in a synthetic manuscript; only the first 60 render at first.
  const phrase = '潮汐分页检索'
  const lines = Array.from({ length: 70 }, (_, index) => `第 ${index + 1} 行：${phrase} · 保持潮汐记录。`)
  fs.writeFileSync(path.join(sampleRoot, '99-检索.md'), lines.join('\n'), 'utf8')
  const search = page.getByLabel('搜索全部稿件')
  await search.fill(phrase)
  const results = page.locator('.result-row')
  await expect(page.locator('.side-results .side-section-count')).toHaveText('70 处匹配')
  await expect(results).toHaveCount(60)
  const more = page.locator('.result-more-btn')
  await expect(more).toHaveText('显示全部 70 处匹配')
  await expect(page.locator('.result-more-hint')).toContainText('已显示 60 / 70')
  await more.click()
  await expect(results).toHaveCount(70)
  await expect(more).toHaveCount(0)

  await page.getByRole('button', { name: '清空搜索' }).click()
  await expect(search).toHaveValue('')
  await expect(page.locator('.side-results')).toHaveCount(0)
  await expect(page.locator('.side-files')).toBeVisible()
  expect(errors).toEqual([])
})

test('sidebar: move a folder and an open file through the move dialog, then drag another file to a folder', async () => {
  test.setTimeout(90_000)
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot } = ctx
  await openSample(page)
  await collapseGuide(page)

  const oldScene = '04-场景/沉钟礁之夜.md'
  const movedScene = '02-势力/04-场景/沉钟礁之夜.md'
  const openScene = page.locator('.tree-row[data-path="04-场景/沉钟礁之夜.md"] .tree-main')
  await openScene.click()
  const activeRow = page.locator('.tree-row.is-active')
  await expect(activeRow).toHaveAttribute('data-path', oldScene)
  await expect(page.locator('.wl-header-name')).toHaveText('沉钟礁之夜.md')

  // Folder move: 04-场景 cannot target itself or its current parent (root).
  await page.locator('.tree-row[data-path="04-场景"] .tree-more').click()
  const menu = page.getByRole('menu')
  await menu.getByRole('menuitem', { name: '移动到…' }).click()
  let dialog = page.getByRole('dialog', { name: '移动到…' })
  await expect(dialog).toBeVisible()
  const rootFolderOption = dialog.locator('.move-option').filter({ hasText: '项目根目录' })
  await expect(rootFolderOption.locator('input[type=radio]')).toBeDisabled()
  await expect(rootFolderOption).toContainText('当前位置')
  await expect(dialog.locator('.move-option-name').filter({ hasText: /^04-场景$/ })).toHaveCount(0)
  const targetOption = dialog.locator('.move-option').filter({ hasText: '02-势力' })
  await targetOption.locator('input[type=radio]').check()
  await dialog.getByRole('button', { name: '移动到这里' }).click()
  await expect(dialog).toBeHidden()
  await expect(activeRow).toHaveAttribute('data-path', movedScene)
  await expect.poll(() => fs.existsSync(path.join(sampleRoot, movedScene))).toBe(true)
  expect(fs.existsSync(path.join(sampleRoot, oldScene))).toBe(false)

  // The open tab was remapped: typing and saving must land in the new path, not recreate the old one.
  const markerA = '\n\n移动后写入的标记-A。'
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(markerA)
  await page.keyboard.press('Control+S')
  await expect.poll(() => fs.readFileSync(path.join(sampleRoot, movedScene), 'utf8')).toContain(markerA)
  expect(fs.existsSync(path.join(sampleRoot, oldScene))).toBe(false)
  expect(errors).toEqual([])

  // Move the same open file back to the project root; the root option is now enabled, current parent disabled.
  await page.locator(`.tree-row[data-path="${movedScene}"] .tree-more`).click()
  await page.getByRole('menu').getByRole('menuitem', { name: '移动到…' }).click()
  dialog = page.getByRole('dialog', { name: '移动到…' })
  await expect(dialog).toBeVisible()
  const rootOption = dialog.locator('.move-option').filter({ hasText: '项目根目录' })
  const parentOption = dialog.locator('.move-option').filter({ hasText: '02-势力/04-场景' })
  await expect(parentOption.locator('input[type=radio]')).toBeDisabled()
  await expect(parentOption).toContainText('当前位置')
  await rootOption.locator('input[type=radio]').check()
  await dialog.getByRole('button', { name: '移动到这里' }).click()
  await expect(dialog).toBeHidden()
  await expect(activeRow).toHaveAttribute('data-path', '沉钟礁之夜.md')
  await expect.poll(() => fs.existsSync(path.join(sampleRoot, '沉钟礁之夜.md'))).toBe(true)
  expect(fs.existsSync(path.join(sampleRoot, movedScene))).toBe(false)
  const markerB = '\n\n根目录保存标记-B。'
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(markerB)
  await page.keyboard.press('Control+S')
  await expect.poll(() => fs.readFileSync(path.join(sampleRoot, '沉钟礁之夜.md'), 'utf8')).toContain(markerA)
  await expect.poll(() => fs.readFileSync(path.join(sampleRoot, '沉钟礁之夜.md'), 'utf8')).toContain(markerB)
  expect(fs.existsSync(path.join(sampleRoot, movedScene))).toBe(false)

  // HTML5 drag and drop: drag a file row onto a folder row.
  const dragSource = page.locator('.tree-row[data-path="02-势力/织港行会.md"]')
  const dropTarget = page.locator('.tree-row[data-path="03-人物"]')
  await expect(dragSource).toBeVisible()
  await dragSource.scrollIntoViewIfNeeded()
  await dragSource.dragTo(dropTarget)
  const draggedTo = '03-人物/织港行会.md'
  await expect.poll(() => fs.existsSync(path.join(sampleRoot, draggedTo))).toBe(true)
  expect(fs.existsSync(path.join(sampleRoot, '02-势力/织港行会.md'))).toBe(false)
  await expect(page.locator(`.tree-row[data-path="${draggedTo}"]`)).toBeVisible()
  await expect(page.locator('.wl-toast-text', { hasText: '已移动到「03-人物」' })).toBeVisible()
  expect(errors).toEqual([])
})
