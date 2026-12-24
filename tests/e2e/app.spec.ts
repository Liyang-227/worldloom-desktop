import { test, expect } from '@playwright/test'
import { launchWorldloom, openSample, type LaunchedApp } from './helpers'

let ctx: LaunchedApp

test.afterEach(async () => {
  await ctx?.close()
})

test('welcome screen: brand assets load, recent list is empty, custom window controls are present', async () => {
  ctx = await launchWorldloom()
  const { page, errors } = ctx

  await expect(page).toHaveTitle('织界 · Worldloom')
  await expect(page.locator('.wl-welcome')).toBeVisible()
  await expect(page.locator('.wl-brand-name')).toHaveText('WORLDLOOM')
  await expect(page.getByRole('heading', { name: 'WORLDLOOM' })).toBeVisible()
  await expect(page.getByText('还没有打开过创作空间')).toBeVisible()

  // The mark and the editorial weave artwork must actually decode (no broken-image fallback).
  const images = page.locator('.wl-welcome img')
  await expect(images.first()).toBeVisible()
  await expect
    .poll(async () =>
      images.evaluateAll((nodes) => nodes.every((node) => (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth > 0))
    )
    .toBe(true)
  await expect(page.locator('.wl-art-img.is-loaded')).toBeVisible()

  // Frameless window: three real controls float over the paper strip.
  const controls = page.getByRole('group', { name: '窗口控制' })
  await expect(controls).toBeVisible()
  await expect(page.getByRole('button', { name: '最小化窗口' })).toBeVisible()
  await expect(page.getByRole('button', { name: '最大化窗口' })).toBeVisible()
  await expect(page.getByRole('button', { name: '关闭窗口' })).toBeVisible()

  expect(errors).toEqual([])
})

test('sample world opens the three-pane workspace with seeded files', async () => {
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)

  await expect(page.getByRole('navigation', { name: '创作空间导航' })).toBeVisible()
  await expect(page.locator('.wl-appbar-project-name')).toHaveText('zhongzhou-v1')
  await expect(page.locator('.tree-name', { hasText: '雾海群岛.md' })).toBeVisible()
  await expect(page.locator('.tree-name', { hasText: '林栖.md' })).toBeVisible()
  await expect(page.locator('.cm-content')).toContainText('雾海纪年')
  await expect(page.getByRole('complementary', { name: '创作协作者' })).toBeVisible()

  // The minimum supported window (1120×720) must not create horizontal page overflow.
  await ctx.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1120, 720)
  })
  await page.waitForTimeout(350)
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
    bodyScroll: document.body.scrollWidth
  }))
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner + 1)
  expect(overflow.bodyScroll).toBeLessThanOrEqual(overflow.inner + 1)

  expect(errors).toEqual([])
})

test('window controls maximize/restore the real BrowserWindow and close the app', async () => {
  ctx = await launchWorldloom()
  const { app, page } = ctx
  await openSample(page)

  const isMaximized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized() ?? false)
  expect(await isMaximized()).toBe(false)

  await page.getByRole('button', { name: '最大化窗口' }).click()
  await expect(page.getByRole('button', { name: '还原窗口' })).toBeVisible()
  expect(await isMaximized()).toBe(true)

  await page.getByRole('button', { name: '还原窗口' }).click()
  await expect(page.getByRole('button', { name: '最大化窗口' })).toBeVisible()
  expect(await isMaximized()).toBe(false)

  const closed = app.waitForEvent('close')
  await page.getByRole('button', { name: '关闭窗口' }).last().click()
  await closed
  expect(await isMaximized().catch(() => false)).toBe(false)
})
