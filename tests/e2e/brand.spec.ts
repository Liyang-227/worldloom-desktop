import { test, expect } from '@playwright/test'
import { launchWorldloom, openSample, type LaunchedApp } from './helpers'

let ctx: LaunchedApp

test.afterEach(async () => {
  await ctx?.close()
})

test('brand ident: plays the MotionHarness export from the welcome plate, focuses skip, and auto-closes', async () => {
  ctx = await launchWorldloom()
  const { page } = ctx

  await expect(page.getByRole('button', { name: '播放品牌片头' })).toBeVisible()
  await page.getByRole('button', { name: '播放品牌片头' }).click()

  const dialog = page.getByRole('dialog', { name: 'Worldloom 品牌片头' })
  await expect(dialog).toBeVisible()
  const gif = dialog.locator('.wl-ident-gif')
  await expect(gif).toBeVisible()
  // MotionHarness exports the loop at 960×540; the poster plate is 1600×900.
  await expect.poll(async () => gif.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(960)
  expect(await gif.evaluate((img) => (img as HTMLImageElement).naturalHeight)).toBe(540)

  const skip = dialog.getByRole('button', { name: /跳过片头/ })
  await expect(skip).toBeFocused()
  await expect(dialog.locator('.wl-ident-skip kbd')).toHaveText('Esc')

  // Five-second clip + grace period; the overlay must dismiss itself without input.
  const startedAt = Date.now()
  await expect(dialog).toBeHidden({ timeout: 9000 })
  expect(Date.now() - startedAt).toBeGreaterThan(3500)
  await expect(page.getByRole('button', { name: '播放品牌片头' })).toBeVisible()
  await expect(page.getByRole('button', { name: /载入示例世界/ })).toBeEnabled()
  expect(ctx.errors).toEqual([])
})

test('brand ident: replayable from the command palette, traps global shortcuts and closes with Esc', async () => {
  ctx = await launchWorldloom()
  const { page } = ctx
  await openSample(page)

  const palette = page.getByRole('dialog', { name: '快速跳转与命令' })
  await page.keyboard.press('Control+K')
  await expect(palette).toBeVisible()
  await palette.getByLabel('搜索稿件或命令').fill('品牌片头')
  await expect(palette.getByRole('option', { name: /播放品牌片头/ })).toBeVisible()
  await palette.getByRole('option', { name: /播放品牌片头/ }).click()
  await expect(palette).toBeHidden()

  const dialog = page.getByRole('dialog', { name: 'Worldloom 品牌片头' })
  await expect(dialog).toBeVisible()
  await expect.poll(async () => dialog.locator('.wl-ident-gif').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(960)

  // Global workspace shortcuts must not fire underneath the modal ident.
  await page.keyboard.press('Control+K')
  await expect(palette).toBeHidden()
  await page.keyboard.press('Control+,')
  await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden()
  await expect(dialog).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.locator('.wl-appbar')).toBeVisible()
  await expect(page.locator('.wl-header-name')).toHaveText('README.md')
  expect(ctx.errors).toEqual([])
})

test('brand ident: reduced-motion mode shows the static poster and still closes with Esc', async () => {
  ctx = await launchWorldloom()
  const { page } = ctx
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('button', { name: '播放品牌片头' }).click()

  const dialog = page.getByRole('dialog', { name: 'Worldloom 品牌片头' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.wl-ident-gif')).toHaveCount(0)
  const poster = dialog.locator('.wl-ident-img')
  await expect(poster).toBeVisible()
  await expect.poll(async () => poster.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1600)
  await expect(dialog.getByRole('button', { name: /跳过片头/ })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(ctx.errors).toEqual([])
})
