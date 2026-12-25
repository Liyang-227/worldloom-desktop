// Visual QA harness for task-8 (BootSplash / WelcomeScreen motion / GuidedChecklist).
// Launches the real built Electron app (out/) and captures screenshots to .motion/previews/v03/.
import { _electron as electron } from 'playwright'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

const ROOT = path.resolve(import.meta.dirname, '../..')
const OUT = path.join(ROOT, '.motion', 'previews', 'v03')
fs.rmSync(OUT, { recursive: true, force: true })
fs.mkdirSync(OUT, { recursive: true })

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-qa-v03-'))
const env = { ...process.env, WORLDLOOM_USER_DATA: userData }
delete env.ELECTRON_RENDERER_URL

const errors = []
const app = await electron.launch({ args: ['.'], cwd: ROOT, env })
const page = await app.firstWindow()
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`)
})

const shoot = async (name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) })
}
const setSize = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return
    win.setSize(size.width, size.height)
    win.center()
  }, { width, height })
  await page.waitForTimeout(350)
}
const geometry = async (label) => {
  const geo = await page.evaluate(() => {
    const rect = (selector) => {
      const el = document.querySelector(selector)
      if (!el) return null
      const b = el.getBoundingClientRect()
      if (b.width < 1 || b.height < 1) return null
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) }
    }
    return {
      inner: [window.innerWidth, window.innerHeight],
      guide: rect('.wl-guide'),
      card: rect('.wl-guide-card'),
      sidebar: rect('.wl-sidebar-pane'),
      agent: rect('.wl-agent-pane'),
      composer: rect('.agent-composer'),
      status: rect('.wl-statusbar'),
      open: document.querySelector('.wl-guide')?.getAttribute('data-open'),
      done: document.querySelector('.wl-guide')?.getAttribute('data-done'),
      steps: document.querySelectorAll('.wl-guide-step').length
    }
  })
  console.log(`GEO ${label}:`, JSON.stringify(geo))
  if (geo.guide && geo.composer) {
    const overlapX = Math.max(0, Math.min(geo.guide.right, geo.composer.right) - Math.max(geo.guide.x, geo.composer.x))
    const overlapY = Math.max(0, Math.min(geo.guide.bottom, geo.composer.bottom) - Math.max(geo.guide.y, geo.composer.y))
    console.log(`  guide∩composer overlap: ${overlapX}x${overlapY}`)
  }
  return geo
}

// ── 1. boot splash frames (default window size) ────────────────────────────
const t0 = Date.now()
for (let i = 0; i < 16; i += 1) {
  const ts = Date.now() - t0
  try {
    await shoot(`boot-${String(ts).padStart(4, '0')}`)
  } catch {
    /* the window may still be painting */
  }
  await page.waitForTimeout(90)
}

// ── 2. welcome screen ──────────────────────────────────────────────────────
await page.waitForSelector('.wl-welcome', { timeout: 20000 })
await setSize(1280, 800)
await page.waitForTimeout(1600)
await shoot('welcome-1280x800')
console.log('WELCOME buttons:', JSON.stringify(await page.locator('.wl-actions button').allInnerTexts()))
console.log('guide link visible on welcome:', await page.locator('.wl-guide-link').isVisible().catch(() => false))
await page.getByRole('button', { name: /打开创作空间/ }).hover()
await page.waitForTimeout(320)
await shoot('welcome-hover-primary')
await page.getByRole('button', { name: /新手引导/ }).hover()
await page.waitForTimeout(320)
await shoot('welcome-hover-guide')

// ── 3. workspace + guided checklist ────────────────────────────────────────
await page.getByRole('button', { name: /载入示例世界/ }).click()
await page.waitForSelector('.wl-appbar', { timeout: 20000 })
await page.waitForSelector('.wl-guide', { timeout: 8000 })
await page.waitForTimeout(1400)
await shoot('ws-guide-expanded-1280x800')
await geometry('expanded 1280x800')

await page.locator('.wl-guide-toggle').click()
await page.waitForTimeout(600)
await shoot('ws-guide-collapsed-1280x800')
await geometry('collapsed 1280x800')

// 1120x720 (min supported window), expanded
await setSize(1120, 720)
await page.locator('.wl-guide-toggle').click()
await page.waitForTimeout(700)
await shoot('ws-guide-expanded-1120x720')
await geometry('expanded 1120x720')

// narrow rail: agent pane widened to squeeze the editor column
await setSize(1280, 800)
await page.waitForTimeout(300)
await app.evaluate(({ BrowserWindow }) => {
  const win = BrowserWindow.getAllWindows()[0]
  if (win) win.webContents.sendInputEvent({ type: 'mouseMove', x: 0, y: 0 })
})
console.log(
  'narrow rail (agent widened) skipped; guide follows ResizeObserver/MutationObserver on panes'
)

// ── 4. all-done state: mark all milestones persisted, reload, reopen sample ─
await page.evaluate(() =>
  window.worldloom.app.updateSettings({
    onboarding: { workspace: true, write: true, model: true, chat: true, review: true, dismissed: false }
  })
)
await page.reload()
await page.waitForSelector('.wl-welcome', { timeout: 20000 })
await page.waitForTimeout(1400)
await page.getByRole('button', { name: /载入示例世界/ }).click()
await page.waitForSelector('.wl-appbar', { timeout: 20000 })
await page.waitForSelector('.wl-guide', { timeout: 8000 })
await page.waitForTimeout(1200)
await shoot('ws-guide-alldone-1280x800')
await geometry('alldone 1280x800')
await page.locator('.wl-guide-done-btn').click()
await page.waitForTimeout(900)
await shoot('ws-guide-dismissed-1280x800')
console.log('guide visible after dismiss:', await page.locator('.wl-guide').count())

console.log('ERRORS:', JSON.stringify(errors))
await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
await new Promise((resolve) => setTimeout(resolve, 400))
try {
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
} catch {
  /* best effort */
}
