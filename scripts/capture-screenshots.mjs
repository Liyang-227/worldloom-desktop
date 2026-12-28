/**
 * Re-capture the README screenshots from the real Electron build (v0.4).
 *
 *   npm run build && node scripts/capture-screenshots.mjs
 *
 * Uses the repo's MockLmServer so the agent flow is deterministic and needs no
 * API key. Each run starts from a throwaway userData dir under .tmp/.
 */
import { _electron as electron } from 'playwright'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { MockLmServer } from '../tests/e2e/mock-lm.ts'

const root = process.cwd()
const outDir = path.join(root, 'docs', 'screenshots')
const userData = path.join(root, '.tmp', 'userdata-screenshots')
fs.mkdirSync(outDir, { recursive: true })
fs.rmSync(userData, { recursive: true, force: true })

async function buildMinimalDocx(text) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  )
  zip.folder('_rels')?.file(
    '.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  )
  zip.folder('word')?.file(
    'document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
      text +
      '</w:t></w:r></w:p></w:body></w:document>'
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

const proposalText =
  '# 织灯\n\n掌灯人，负责在雾夜为织港引航。\n\n## 设定\n\n- 身份：雾海群岛的掌灯人\n- 习惯：在潮汐前夜点亮七盏织灯\n'
const mock = new MockLmServer({
  path: '03-人物/织灯.md',
  mode: 'create',
  content: proposalText,
  summary: '新增人物「织灯」的档案',
  rationale: '补全雾海群岛的掌灯人设定，与织港行会的夜航传统呼应。',
  reasoningText:
    '先核对项目总览和当前稿件里的设定：雾海群岛以潮汐与织灯为线索，掌灯人应在潮汐前夜点亮织灯，并服务织港行会的夜航传统。再整理一份克制的档案提案，不覆盖已有角色林栖。',
  finalText: '我读过了项目总览和你的编辑器状态，并整理了一份「织灯」的人物档案提案。请审阅差异后决定是否采纳。'
})
await mock.start()

const env = { ...process.env, WORLDLOOM_USER_DATA: userData, WORLDLOOM_E2E: '1' }
delete env.ELECTRON_RENDERER_URL
const app = await electron.launch({ args: ['.'], cwd: root, env })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (error) => errors.push('pageerror: ' + error.message))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push('console: ' + message.text())
})
const shot = async (name, wait = 450) => {
  if (wait > 0) await page.waitForTimeout(wait)
  await page.screenshot({ path: path.join(outDir, name) })
  console.log('captured', name)
}

let exitCode = 0
try {
  await page.waitForLoadState('domcontentloaded')

  // ── 00 · First-run boot splash (capture once the line reveal has settled) ──
  const boot = page.locator('.wl-boot')
  await boot.waitFor({ state: 'visible', timeout: 8000 })
  await shot('00-boot-splash.png', 1250)
  await boot.waitFor({ state: 'hidden', timeout: 12000 })
  await page.waitForTimeout(900)
  await shot('00-welcome.png', 100)

  // ── 10 · Brand ident (MotionHarness export) from the welcome plate ─────────
  await page.getByRole('button', { name: '播放品牌片头' }).click()
  const ident = page.getByRole('dialog', { name: 'Worldloom 品牌片头' })
  await ident.waitFor({ state: 'visible' })
  await ident.locator('.wl-ident-gif').waitFor({ state: 'visible' })
  await page.waitForTimeout(1400)
  await shot('10-brand-ident.png', 0)
  await page.keyboard.press('Escape')
  await ident.waitFor({ state: 'hidden' })
  await page.waitForTimeout(400)

  // ── 11 · Guided checklist (expanded, step 02 current) ──────────────────────
  await page.getByRole('button', { name: /载入示例世界/ }).click()
  await page.locator('.wl-appbar').waitFor({ state: 'visible', timeout: 15000 })
  await page.locator('.cm-content').waitFor({ state: 'visible' })
  const guide = page.locator('.wl-guide')
  await guide.waitFor({ state: 'visible' })
  await shot('11-guided-checklist.png', 900)

  // Collapse it so the classic workspace shots show the rail in its pill state.
  await page.locator('.wl-guide-toggle').click()
  await page.waitForTimeout(600)
  await shot('01-workspace.png', 200)

  // ── 02 · Command palette (new-guide command) ───────────────────────────────
  await page.keyboard.press('Control+K')
  const palette = page.getByRole('dialog', { name: '快速跳转与命令' })
  await palette.waitFor({ state: 'visible' })
  await palette.getByLabel('搜索稿件或命令').fill('新手')
  await page.waitForTimeout(300)
  await shot('02-command-palette.png', 0)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)

  // ── 03 · Full-text search in the manuscript sidebar ────────────────────────
  const search = page.getByLabel('搜索全部稿件')
  await search.fill('潮汐')
  await page.locator('.side-results .result-row').first().waitFor({ state: 'visible', timeout: 10000 })
  await shot('03-search.png', 400)
  await page.getByRole('button', { name: '清空搜索' }).click()
  await page.waitForTimeout(250)

  // ── 14 · Resource management: "move to…" dialog on a folder ────────────────
  await page.locator('.tree-row[data-path="04-场景"] .tree-more').click()
  await page.getByRole('menu').getByRole('menuitem', { name: '移动到…' }).click()
  const move = page.getByRole('dialog', { name: '移动到…' })
  await move.waitFor({ state: 'visible' })
  await move.locator('.move-option').first().waitFor({ state: 'visible' })
  await shot('14-move-dialog.png', 450)
  await move.getByRole('button', { name: '取消' }).click()
  await move.waitFor({ state: 'hidden' })
  await page.waitForTimeout(300)

  // ── 04 / 13 · Settings: provider presets, curated models, live /models ─────
  await page.getByRole('button', { name: '打开设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await dialog.waitFor({ state: 'visible' })
  const presets = dialog.getByRole('group', { name: '模型服务预设' })
  await presets.getByRole('button', { name: 'Kimi', exact: true }).click()
  await shot('04-settings.png', 450)

  await presets.getByRole('button', { name: '自定义', exact: true }).click()
  await dialog.getByLabel(/^接口地址/).fill(mock.baseUrl)
  await dialog.getByLabel(/^模型\s/).fill('mock-weaver')
  await dialog.locator('input[type="password"]').fill('sk-screenshots-key')
  await dialog.getByRole('button', { name: '获取模型' }).click()
  await dialog.locator('.stg-model-status.is-ok').waitFor({ state: 'visible', timeout: 10000 })
  await shot('13-settings-models.png', 350)
  await dialog.locator('.stg-body').evaluate((el) => {
    const heading = Array.from(el.querySelectorAll('h3')).find(
      (node) => node.textContent?.trim() === '代理能力'
    )
    const section = heading?.closest('section')
    if (section) el.scrollTop = Math.max(0, section.offsetTop - 16)
  })
  await page.waitForTimeout(350)
  await shot('17-v04-settings-capabilities.png', 250)
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 10000 })
  await page.waitForTimeout(500)

  // ── 12 · Context picker: manual selection + persistent external permission ─
  const appBoot = await page.evaluate(() => window.worldloom.app.bootstrap())
  const sampleRoot = appBoot.recentProjects[0].root
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldloom-shot-ext-'))
  const extFile = path.join(extDir, '外部人物参考.md')
  fs.writeFileSync(extFile, '# 外部人物参考\n\n掌灯人世代守护织港夜航。\n', 'utf8')
  await page.evaluate(
    ({ root, file }) => window.__worldloomTest.grantDroppedPaths(root, [file]),
    { root: sampleRoot, file: extFile }
  )
  await page.getByRole('button', { name: '附上稿件' }).click()
  const picker = page.getByRole('dialog', { name: '选择附上的稿件' })
  await picker.waitFor({ state: 'visible' })
  await picker.getByRole('button', { name: '全选' }).click()
  await picker.locator('.context-ext-section').waitFor({ state: 'visible' })
  await shot('12-context-picker.png', 400)
  await picker.locator('.context-ext-revoke').click()
  await picker.locator('.context-ext-section').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '附上稿件' }).click()
  await picker.waitFor({ state: 'hidden' })
  fs.unlinkSync(extFile)
  fs.rmdirSync(extDir)
  await page.waitForTimeout(250)

  // ── 05 · Agent proposal with live editor snapshot and real usage totals ─────
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n潮汐记录：守夜人。')
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Shift+ArrowLeft')
  await page.getByLabel('给协作者的消息').fill(
    '请先读一下项目设定和当前稿件，再为雾海群岛新增一位掌灯人「织灯」，整理成人物档案提案。'
  )
  await page.getByRole('button', { name: '发送消息' }).click()
  const card = page.getByRole('region', { name: '文件修改提案 03-人物/织灯.md' })
  await card.waitFor({ state: 'visible', timeout: 20000 })
  await page.locator('.msg-usage').last().waitFor({ state: 'visible', timeout: 15000 })
  await page.waitForTimeout(650)
  await card.scrollIntoViewIfNeeded()
  await shot('05-agent-proposal.png', 450)

  // ── 16 · Visible reasoning, expandable tool log, and context / usage meter ──
  const lastAssistant = page.locator('.msg-assistant').last()
  await lastAssistant.locator('.tool-row').first().click()
  await lastAssistant.locator('.tool-expand').waitFor({ state: 'visible' })
  await lastAssistant.locator('.msg-thinking-toggle').scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await shot('16-v04-transparency.png', 250)

  // ── 15 · Session management: search, rename, pin, delete confirmation ───────
  await page.getByRole('button', { name: '开始新对话' }).click()
  await page.getByLabel('给协作者的消息').fill('给我一段潮汐开场白。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await page.locator('.msg-usage').last().waitFor({ state: 'visible', timeout: 20000 })
  await page.getByRole('button', { name: '历史对话' }).click()
  const history = page.locator('.agent-menu.history-menu')
  await history.waitFor({ state: 'visible' })
  await history.getByRole('button', { name: /^重命名对话/ }).first().click()
  await history.locator('.history-rename-input').fill('潮汐开场')
  await history.locator('.history-rename-input').press('Enter')
  await history.getByRole('button', { name: '置顶对话：潮汐开场' }).click()
  await history.getByRole('button', { name: /^删除对话/ }).last().click()
  await history.getByRole('alertdialog', { name: '确认删除对话' }).waitFor({ state: 'visible' })
  await shot('15-v04-sessions.png', 350)
  await history
    .getByRole('alertdialog', { name: '确认删除对话' })
    .getByRole('button', { name: '取消' })
    .click()
  await history.locator('.history-list > li').last().locator('.history-item').click()
  await history.waitFor({ state: 'hidden' })
  await page.waitForTimeout(350)

  // ── 06 · Dark theme with the proposal still pending ────────────────────────
  await page.keyboard.press('Control+K')
  await page
    .getByRole('dialog', { name: '快速跳转与命令' })
    .getByLabel('搜索稿件或命令')
    .fill('切换至深色主题')
  await page.waitForTimeout(250)
  await page.keyboard.press('Enter')
  // Let the "已切换至深色主题" toast fade out before the shot.
  await page.waitForTimeout(3650)
  await card.scrollIntoViewIfNeeded()
  await shot('06-workspace-dark.png', 400)

  // Back to light, finish onboarding (dismiss guide), close agent, split view.
  await page.keyboard.press('Control+K')
  await page
    .getByRole('dialog', { name: '快速跳转与命令' })
    .getByLabel('搜索稿件或命令')
    .fill('切换至浅色主题')
  await page.waitForTimeout(250)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(3650)
  await page.locator('.wl-guide-dismiss').click()
  await guide.waitFor({ state: 'hidden' })
  // Let the "已收起起步引导" toast fade out so the closing shots stay clean.
  await page.waitForTimeout(3900)
  await page.keyboard.press('Control+Shift+A')
  await page.waitForTimeout(500)
  const modes = page.getByRole('group', { name: '视图模式' })
  await modes.getByRole('button', { name: '分栏' }).click()
  await shot('08-split-preview.png', 550)

  // ── 18 / 19 · New v0.4 read-only previews: DOCX extraction and image vision ──
  fs.writeFileSync(
    path.join(sampleRoot, '资料纪要.docx'),
    await buildMinimalDocx('纪要正文：潮汐观测记录，由文档提取为只读预览。')
  )
  fs.copyFileSync(path.join(root, 'resources', 'icon.png'), path.join(sampleRoot, '海域地图.png'))
  await page.getByRole('button', { name: '刷新文件树' }).click()
  await page.locator('.tree-row[data-path="资料纪要.docx"]').waitFor({ state: 'visible' })
  // Let the "file tree refreshed" toast fade so it does not cover the preview footer.
  await page
    .waitForFunction(() => document.querySelectorAll('.wl-toast').length === 0, null, { timeout: 8000 })
    .catch(() => {})
  await page.locator('.tree-row[data-path="资料纪要.docx"] .tree-main').click()
  await page.locator('.wl-readonly-banner').waitFor({ state: 'visible' })
  await page.waitForTimeout(400)
  await shot('18-v04-readonly-formats.png', 250)

  await page.locator('.tree-row[data-path="海域地图.png"] .tree-main').click()
  await page.locator('.wl-readonly-image').waitFor({ state: 'visible' })
  await page.waitForTimeout(400)
  await shot('19-v04-readonly-image.png', 250)
  await page.locator('.tree-row[data-path="README.md"] .tree-main').click()
  await page.locator('.cm-content').first().waitFor({ state: 'visible' })
  await page.waitForTimeout(350)

  // ── 09 · Close guard: edit and immediately press the custom close button ────
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('（关窗确认截图）')
  await page.getByRole('button', { name: '关闭窗口' }).click()
  const closeDialog = page.getByRole('dialog', { name: '还有未保存的稿件' })
  await closeDialog.waitFor({ state: 'visible', timeout: 5000 })
  await shot('09-close-guard.png', 350)
  await closeDialog.getByRole('button', { name: '取消' }).click()
  await closeDialog.waitFor({ state: 'hidden' })
  // Let the debounced autosave finish so the script can close the app cleanly.
  await page.waitForTimeout(2800)

  // ── 20 · Save failure: one persistent error bar, no retry storm, manual retry ──
  const readmePath = path.join(sampleRoot, 'README.md')
  fs.chmodSync(readmePath, 0o444)
  try {
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('\n\n只读磁盘保存演示。')
    await page.locator('.wl-save-error').waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(450)
    await shot('20-v04-save-error.png', 250)
    fs.chmodSync(readmePath, 0o666)
    await page.locator('.wl-save-error').getByRole('button', { name: /重试保存/ }).click()
    await page.locator('.wl-save-error').waitFor({ state: 'hidden', timeout: 10000 })
    await page.waitForTimeout(600)
  } finally {
    try {
      fs.chmodSync(readmePath, 0o666)
    } catch {
      /* best effort */
    }
  }

  console.log('console/page errors:', JSON.stringify(errors))
  if (errors.length > 0) exitCode = 1
} catch (error) {
  console.error('screenshot capture failed:', error)
  exitCode = 1
} finally {
  await Promise.race([
    app.close().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 4000))
  ])
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
  await mock.close()
}
process.exit(exitCode)
