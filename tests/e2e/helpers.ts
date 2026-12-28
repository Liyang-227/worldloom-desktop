import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { expect } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

export const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url))

/** Recursive delete that avoids Node 24's Windows `rmSync` abort on non-ASCII paths. */
function removeTreeSync(target: string): void {
  try {
    const stat = fs.lstatSync(target)
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target)) removeTreeSync(path.join(target, entry))
      fs.rmdirSync(target)
    } else {
      fs.unlinkSync(target)
    }
  } catch {
    /* best-effort cleanup */
  }
}

export interface LaunchedApp {
  app: ElectronApplication
  page: Page
  errors: string[]
  userData: string
  sampleRoot: string
  close: () => Promise<void>
}

/** Launch the built desktop app against a throwaway userData directory. */
export async function launchWorldloom(extraEnv: Record<string, string> = {}): Promise<LaunchedApp> {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'worldloom-e2e-'))
  // WORLDLOOM_E2E enables a preload-only test hook that grants fixture paths
  // (synthetic DataTransfer files have no OS path in Electron).
  const env = { ...process.env, WORLDLOOM_USER_DATA: userData, WORLDLOOM_E2E: '1', ...extraEnv }
  delete env.ELECTRON_RENDERER_URL
  // CI runners start with a 1024×768 desktop, below the app's 1120×720
  // minimum window. A 0.8 device scale gives the window ~1280×900 logical
  // pixels so the real desktop layout (art plate, docked guide, split mode)
  // is exercised instead of the below-minimum narrow fallback.
  const args = ['.']
  if (process.env.WORLDLOOM_E2E_SCALE) {
    args.push(`--force-device-scale-factor=${process.env.WORLDLOOM_E2E_SCALE}`)
  }
  const app = await electron.launch({ args, cwd: PROJECT_ROOT, env })
  const page = await app.firstWindow()
  // Local mirror of the CI logical viewport for reproducing runner geometry.
  if (process.env.WORLDLOOM_E2E_VIEWPORT) {
    const [width, height] = process.env.WORLDLOOM_E2E_VIEWPORT.split('x').map(Number)
    if (width > 0 && height > 0) {
      await app.evaluate(
        ({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows()[0]
          if (!win) return
          win.setMinimumSize(320, 320)
          win.setSize(size.width, size.height)
        },
        { width, height }
      )
    }
  }
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`)
  })
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(700)
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    let forceTimer: ReturnType<typeof setTimeout> | null = null
    try {
      // If a test ends while a manuscript is still dirty, the app's real close
      // guard correctly pauses Playwright's generic close request. Teardown then
      // force-exits the process instead of waiting for a human decision.
      await Promise.race([
        app.close().catch(() => undefined),
        new Promise<void>((resolve) => {
          forceTimer = setTimeout(() => {
            void (async () => {
              try {
                await app.evaluate(({ app }) => app.exit(0))
              } catch {
                /* the process may have exited in the meantime */
              }
              resolve()
            })()
          }, 2500)
        })
      ])
    } catch {
      /* the app may already have exited through its own close button */
    } finally {
      if (forceTimer) clearTimeout(forceTimer)
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
    try {
      removeTreeSync(userData)
    } catch {
      /* best-effort cleanup; temp dirs live outside the workspace */
    }
  }
  return {
    app,
    page,
    errors,
    userData,
    sampleRoot: path.join(userData, 'sample-workspaces', 'zhongzhou-v1'),
    close
  }
}

/** Click the welcome screen's primary sample action and wait for the workspace. */
export async function openSample(page: Page): Promise<void> {
  await page.getByRole('button', { name: /载入示例世界/ }).click()
  await expect(page.locator('.wl-appbar')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.wl-header-name')).toHaveText('README.md')
  await expect(page.locator('.cm-content')).toBeVisible()
  await page.waitForTimeout(350)
}

/** Read project file contents from disk. */
export function readProjectFile(root: string, relPath: string): string {
  return fs.readFileSync(path.join(root, ...relPath.split('/')), 'utf8')
}

/** Open the settings dialog from the workspace appbar. */
export async function openSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: '打开设置' }).click()
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible()
}

/** Fill the three connection fields and save. */
export async function connectModel(
  page: Page,
  options: { baseUrl: string; model: string; apiKey?: string; testFirst?: boolean }
): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '设置' })
  await dialog.getByLabel(/^接口地址/).fill(options.baseUrl)
  await dialog.getByLabel(/^模型\s/).fill(options.model)
  if (options.apiKey !== undefined) {
    await dialog.locator('input[type="password"]').fill(options.apiKey)
  }
  if (options.testFirst) {
    await dialog.getByRole('button', { name: /测试连接/ }).click()
    const notice = dialog.locator('.stg-notice.is-ok')
    await expect(notice).toContainText('连接成功')
    // The dialog adds its own verdict + latency; main's prefix must be stripped.
    await expect(notice).not.toContainText('：连接成功')
    await expect(notice).toContainText(/连接成功（\d+ ms）：服务正常/)
  }
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden()
}
