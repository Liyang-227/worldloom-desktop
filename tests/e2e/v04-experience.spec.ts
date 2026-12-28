import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PROJECT_ROOT,
  launchWorldloom,
  openSample,
  openSettings,
  connectModel,
  readProjectFile,
  type LaunchedApp
} from './helpers'
import { MockLmServer } from './mock-lm'

let ctx: LaunchedApp
let mock: MockLmServer | undefined

test.afterEach(async () => {
  await ctx?.close()
  await mock?.close()
  mock = undefined
})

function buildMinimalPdf(text: string): Buffer {
  const stream = `BT\n/F1 12 Tf\n20 100 Td\n(${text.replace(/[()\\]/g, '\\$&')}) Tj\nET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = [0]
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i += 1) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

async function buildMinimalDocx(text: string): Promise<Buffer> {
  const imported: { default?: new () => import('jszip') } = await import('jszip')
  const JSZip = imported.default ?? (imported as unknown as new () => import('jszip'))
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

test('save failure pauses autosave, shows one persistent error, and recovers on explicit retry', async () => {
  test.setTimeout(60_000)
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot } = ctx
  const filePath = path.join(sampleRoot, 'README.md')
  await openSample(page)
  try {
    fs.chmodSync(filePath, 0o444)
    const editor = page.locator('.cm-content')
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('\n\n只读磁盘保存测试。')

    const alertBar = page.locator('.wl-save-error')
    await expect(alertBar).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'error')
    await expect(page.locator('.wl-header-status')).toContainText('保存失败')
    await expect(alertBar).toContainText('保存失败，改动仍暂存在内存中')
    await expect(alertBar).toContainText('已暂停自动重试')
    await expect(page.locator('.wl-toast')).toHaveCount(1)
    await expect(page.locator('.wl-toast').first()).toContainText('保存《README.md》失败')
    expect(readProjectFile(sampleRoot, 'README.md')).not.toContain('只读磁盘保存测试。')

    // No retry storm and no stacked toasts while the disk is still unwritable.
    await page.waitForTimeout(2600)
    await expect(page.locator('.wl-toast')).toHaveCount(1)
    await expect(alertBar).toBeVisible()

    fs.chmodSync(filePath, 0o666)
    await alertBar.getByRole('button', { name: /重试保存/ }).click()
    await expect
      .poll(() => readProjectFile(sampleRoot, 'README.md'), { timeout: 8_000 })
      .toContain('只读磁盘保存测试。')
    await expect(page.locator('.wl-save-error')).toHaveCount(0)
    await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'saved')
    await expect(page.locator('.wl-header-status')).toContainText('已保存于')
    await expect(page.locator('.tree-dirty')).toHaveCount(0)

    // Autosave works again after recovery.
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('\n\n恢复后的自动保存。')
    await expect
      .poll(() => readProjectFile(sampleRoot, 'README.md'), { timeout: 8_000 })
      .toContain('恢复后的自动保存。')
    await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'saved')
    await expect(page.locator('.wl-save-error')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    try {
      fs.chmodSync(filePath, 0o666)
    } catch {
      /* best effort */
    }
  }
})

test('session management: search, rename, pin and confirmed delete', async () => {
  test.setTimeout(120_000)
  mock = new MockLmServer({
    path: '03-人物/织灯.md',
    mode: 'create',
    content: '# 织灯\n',
    summary: '新增人物「织灯」',
    finalText: '提案已经准备好，请审阅差异后决定是否采纳。'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)
  await openSettings(page)
  await connectModel(page, { baseUrl: mock.baseUrl, model: 'mock-weaver', apiKey: 'sk-e2e-sessions' })

  const input = page.getByLabel('给协作者的消息')
  await input.fill('潮汐档案整理')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('.msg-usage').last()).toContainText('tokens', { timeout: 20_000 })
  await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible()

  await page.getByRole('button', { name: '开始新对话' }).click()
  await input.fill('织灯人物设定')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('.msg-usage').last()).toContainText('tokens', { timeout: 20_000 })
  await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible()

  await page.getByRole('button', { name: '历史对话' }).click()
  const menu = page.getByRole('menu', { name: '历史对话' })
  await expect(menu).toBeVisible()
  await expect(menu.locator('.history-item')).toHaveCount(2)
  await expect(menu.locator('.history-item', { hasText: '潮汐档案整理' })).toHaveCount(1)
  await expect(menu.locator('.history-item', { hasText: '织灯人物设定' })).toHaveCount(1)

  const search = menu.getByLabel('搜索历史对话')
  await search.fill('潮汐档案整理')
  await expect(menu.locator('.history-item')).toHaveCount(1)
  await expect(menu.locator('.history-item')).toContainText('潮汐档案整理')
  await search.fill('')
  await expect(menu.locator('.history-item')).toHaveCount(2)

  await menu.getByRole('button', { name: '重命名对话：织灯人物设定' }).click()
  const renameInput = menu.locator('.history-rename-input')
  await expect(renameInput).toBeVisible()
  await renameInput.fill('织灯档案')
  await renameInput.press('Enter')
  const renamed = menu.locator('.history-item', { hasText: '织灯档案' })
  await expect(renamed).toHaveCount(1)
  await expect(menu.locator('.history-item', { hasText: '织灯人物设定' })).toHaveCount(0)

  await menu.getByRole('button', { name: '置顶对话：织灯档案' }).click()
  await expect(menu.locator('.history-item').first()).toContainText('织灯档案')
  await expect(menu.locator('.history-list > li').first()).toHaveClass(/is-pinned/)
  await expect(menu.getByRole('button', { name: '取消置顶对话：织灯档案' })).toBeVisible()

  await menu.getByRole('button', { name: '删除对话：织灯档案' }).click()
  const confirm = menu.getByRole('alertdialog', { name: '确认删除对话' })
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('删除「织灯档案」？')
  await confirm.getByRole('button', { name: '取消' }).click()
  await expect(menu.locator('.history-item', { hasText: '织灯档案' })).toHaveCount(1)

  await menu.getByRole('button', { name: '删除对话：织灯档案' }).click()
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '删除' }).click()
  await expect(menu.locator('.history-item', { hasText: '织灯档案' })).toHaveCount(0)
  await expect(page.locator('.wl-toast', { hasText: '已删除这段对话' })).toBeVisible()
  // 删除当前对话后菜单会关闭并切回剩余对话；重新打开确认剩余对话仍在。
  if (!(await menu.isVisible())) await page.getByRole('button', { name: '历史对话' }).click()
  await expect(menu).toBeVisible()
  await expect(menu.locator('.history-item')).toHaveCount(1)
  await expect(menu.locator('.history-item')).toContainText('潮汐档案整理')
  expect(errors).toEqual([])
})

test('manual attachment: the active manuscript is never auto-attached and can be toggled explicitly', async () => {
  test.setTimeout(60_000)
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)

  await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 0')
  await expect(page.locator('.agent-context-active')).toHaveText('当前稿未附 · 仅感知选区')
  await expect(page.locator('.agent-editor-ctx')).toContainText('README.md')
  await expect(page.locator('.agent-chips[aria-label="已附上的稿件"]')).toHaveCount(0)

  await page.getByRole('button', { name: '附上稿件' }).click()
  const picker = page.getByRole('dialog', { name: '选择附上的稿件' })
  await expect(picker).toBeVisible()
  const current = picker.locator('.context-file.is-current')
  await expect(current).toHaveCount(1)
  await expect(current).toContainText('README.md')
  await expect(current).toContainText('当前 · 手动选择')
  await expect(current).toHaveAttribute('aria-checked', 'false')
  await current.click()
  await expect(current).toHaveAttribute('aria-checked', 'true')
  await expect(picker.locator('.context-pop-count')).toContainText('已附 1 篇')
  await page.getByRole('button', { name: '附上稿件' }).click()
  await expect(picker).toBeHidden()

  await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 1')
  const chips = page.locator('.agent-chips[aria-label="已附上的稿件"] .agent-chip')
  await expect(chips).toHaveCount(1)
  await expect(chips).toContainText('README.md')
  await expect(page.locator('.agent-context-active')).toHaveText('当前稿已手动附上')
  await expect(page.getByRole('button', { name: '附上当前稿' })).toBeDisabled()

  await page.getByRole('button', { name: '移除 README.md' }).click()
  await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 0')
  await expect(page.locator('.agent-chips[aria-label="已附上的稿件"]')).toHaveCount(0)
  await expect(page.locator('.agent-context-active')).toHaveText('当前稿未附 · 仅感知选区')

  await page.getByRole('button', { name: '附上当前稿' }).click()
  await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 1')
  await expect(page.locator('.agent-chips[aria-label="已附上的稿件"] .agent-chip')).toHaveCount(1)
  await expect(page.locator('.agent-context-active')).toHaveText('当前稿已手动附上')
  expect(errors).toEqual([])
})

test('settings: agent capabilities validate, persist, and drive the context budget meter', async () => {
  test.setTimeout(60_000)
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)
  await openSettings(page)
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog.getByRole('heading', { name: '代理能力' })).toBeVisible()

  const contextInput = dialog.getByLabel(/上下文窗口/)
  await expect(contextInput).toHaveValue('65536')
  await contextInput.fill('100')
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(dialog.locator('.stg-error')).toContainText('上下文窗口需要是 8,192 到 2,000,000 之间的整数')
  await expect(dialog).toBeVisible()

  await contextInput.fill('16384')
  const webSwitch = dialog.getByRole('switch', { name: /联网搜索/ })
  const visionSwitch = dialog.getByRole('switch', { name: /图片视觉/ })
  await expect(webSwitch).toHaveAttribute('aria-checked', 'true')
  await expect(visionSwitch).toHaveAttribute('aria-checked', 'true')
  await webSwitch.click()
  await visionSwitch.click()
  await expect(webSwitch).toHaveAttribute('aria-checked', 'false')
  await expect(visionSwitch).toHaveAttribute('aria-checked', 'false')
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(dialog).toBeHidden()

  // The meter and its tooltip show the effective input budget (context window minus the output reserve).
  await expect(page.locator('.agent-budget-text')).toContainText('/ 14k')
  await expect(page.locator('.agent-budget')).toHaveAttribute('title', /13,670 tokens/)

  await openSettings(page)
  await expect(dialog.getByLabel(/上下文窗口/)).toHaveValue('16384')
  await expect(dialog.getByRole('switch', { name: /联网搜索/ })).toHaveAttribute('aria-checked', 'false')
  await expect(dialog.getByRole('switch', { name: /图片视觉/ })).toHaveAttribute('aria-checked', 'false')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
  expect(errors).toEqual([])
})

test('readable formats: DOCX, PDF, code and images open as read-only previews from the tree', async () => {
  test.setTimeout(90_000)
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot } = ctx
  await openSample(page)

  fs.writeFileSync(
    path.join(sampleRoot, '资料纪要.docx'),
    await buildMinimalDocx('纪要正文：潮汐观测记录')
  )
  fs.writeFileSync(
    path.join(sampleRoot, '潮汐说明.pdf'),
    buildMinimalPdf('Tide observation notes')
  )
  fs.writeFileSync(path.join(sampleRoot, '守夜脚本.py'), 'print("night watch")\n')
  fs.copyFileSync(path.join(PROJECT_ROOT, 'resources', 'icon.png'), path.join(sampleRoot, '海域地图.png'))
  await page.getByRole('button', { name: '刷新文件树' }).click()
  await expect(page.locator('.tree-name', { hasText: '资料纪要.docx' })).toBeVisible()

  // Code/config text is readable but never writable.
  await page.locator('.tree-row[data-path="守夜脚本.py"] .tree-main').click()
  await expect(page.locator('.wl-header-name')).toHaveText('守夜脚本.py')
  await expect(page.locator('.wl-readonly-badge')).toContainText('只读预览')
  await expect(page.locator('.wl-editor-body')).toHaveAttribute('data-mode', 'readonly')
  await expect(page.locator('.wl-readonly-text')).toContainText('night watch')
  await expect(page.locator('.wl-mode-switch')).toHaveCount(0)
  await expect(page.locator('.wl-save-btn')).toHaveCount(0)

  // DOCX is extracted with mammoth and shown as read-only text.
  await page.locator('.tree-row[data-path="资料纪要.docx"] .tree-main').click()
  await expect(page.locator('.wl-header-name')).toHaveText('资料纪要.docx')
  await expect(page.locator('.wl-readonly-badge')).toContainText('只读预览')
  await expect(page.locator('.wl-readonly-banner')).toContainText('DOCX')
  await expect(page.locator('.wl-readonly-text')).toContainText('纪要正文：潮汐观测记录')
  await expect(page.locator('.wl-save-btn')).toHaveCount(0)

  // PDF text is extracted with unpdf.
  await page.locator('.tree-row[data-path="潮汐说明.pdf"] .tree-main').click()
  await expect(page.locator('.wl-header-name')).toHaveText('潮汐说明.pdf')
  await expect(page.locator('.wl-readonly-banner')).toContainText('PDF')
  await expect(page.locator('.wl-readonly-text')).toContainText('Tide observation notes')
  await expect(page.locator('.wl-mode-switch')).toHaveCount(0)

  // Images open as a direct read-only preview.
  await page.locator('.tree-row[data-path="海域地图.png"] .tree-main').click()
  await expect(page.locator('.wl-header-name')).toHaveText('海域地图.png')
  await expect(page.locator('.wl-readonly-badge')).toContainText('只读预览')
  await expect(page.locator('.wl-readonly-doc.is-image')).toBeVisible()
  const img = page.locator('.wl-readonly-image')
  await expect(img).toBeVisible()
  await expect(img).toHaveAttribute('alt', '海域地图.png 预览')
  await expect(page.locator('.wl-editor-body')).toHaveAttribute('data-mode', 'readonly')
  await expect(page.locator('.wl-save-btn')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('agent transparency: reasoning is visible, tool calls expand to args/result, and usage/context are reported', async () => {
  test.setTimeout(90_000)
  mock = new MockLmServer({
    path: '03-人物/织灯.md',
    mode: 'create',
    content: '# 织灯\n\n掌灯人。\n',
    summary: '新增人物「织灯」',
    reasoningText: '先核对 README 里的设定，再起草一份简洁提案，避免复述全文。',
    finalText: '提案已经准备好，请审阅差异后决定是否采纳。'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)
  await openSettings(page)
  await connectModel(page, { baseUrl: mock.baseUrl, model: 'mock-weaver', apiKey: 'sk-e2e-thinking' })

  await page.getByLabel('给协作者的消息').fill('请为雾海群岛新增一位掌灯人「织灯」。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('.msg-usage').last()).toContainText('tokens', { timeout: 25_000 })
  await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible()

  const assistant = page.locator('.msg-assistant').last()
  // Thinking is expanded by default and shows the streamed reasoning trace.
  const thinkingToggle = assistant.locator('.msg-thinking-toggle')
  await expect(thinkingToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(assistant.locator('.msg-thinking-body')).toContainText('先核对 README 里的设定')
  await thinkingToggle.click()
  await expect(thinkingToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(assistant.locator('.msg-thinking-body')).toHaveCount(0)

  // Tool timeline lists each call as done and expands to arguments + result.
  const rows = assistant.locator('.tool-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('读取文件')
  await expect(rows.nth(0)).toContainText('完成')
  await expect(rows.nth(1)).toContainText('生成修改提案')
  await rows.nth(0).click()
  const expanded = assistant.locator('.tool-expand')
  await expect(expanded).toBeVisible()
  await expect(expanded).toContainText('ARGS')
  await expect(expanded).toContainText('README.md')
  await expect(expanded).toContainText('RESULT')
  await rows.nth(1).click()
  await expect(assistant.locator('.tool-expand')).toHaveCount(2)

  // Token usage carries rounds / tool-call counts, and the context meter reports remaining capacity.
  const meta = assistant.locator('.msg-usage-meta')
  await expect(meta).toContainText('轮')
  await expect(meta).toContainText('次工具')
  const meter = page.locator('.agent-budget-text')
  await expect(meter).toContainText('余')
  await expect(meter).toContainText('%')
  expect(errors).toEqual([])
})

test('external permissions: granted files are listed in the context popover and can be revoked', async () => {
  test.setTimeout(60_000)
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldloom-ext-'))
  const outsideFile = path.join(outsideDir, '外部设定.md')
  fs.writeFileSync(outsideFile, '# 外部设定\n只应被授权后读取。\n', 'utf8')
  // CI runners hand out the 8.3 short form (RUNNER~1); the app displays the
  // canonical path, so assert against the same long form the renderer sees.
  const realOutsideFile = fs.realpathSync.native(outsideFile)
  try {
    ctx = await launchWorldloom()
    const { page, errors, sampleRoot } = ctx
    await openSample(page)
    const granted = await page.evaluate(
      ({ root, file }) => window.__worldloomTest!.grantDroppedPaths(root, [file]),
      { root: sampleRoot, file: outsideFile }
    )
    expect(granted.attachments).toHaveLength(1)
    expect(granted.attachments[0].name).toBe('外部设定.md')
    // Granting does not auto-attach the file as a project manuscript.
    await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 0')

    await page.getByRole('button', { name: '附上稿件' }).click()
    const picker = page.getByRole('dialog', { name: '选择附上的稿件' })
    await expect(picker).toBeVisible()
    const extSection = picker.locator('.context-ext-section')
    await expect(extSection).toBeVisible()
    await expect(extSection).toContainText('1 个外部授权')
    await expect(extSection.locator('.context-ext-item')).toContainText('外部设定.md')
    await expect(extSection.locator('.context-ext-item')).toContainText(realOutsideFile)

    await extSection.getByRole('button', { name: /撤销/ }).click()
    await expect(picker.locator('.context-ext-section')).toHaveCount(0)
    const remaining = await page.evaluate(() => window.worldloom.grants.list())
    expect(remaining).toHaveLength(0)
    await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 0')
    expect(errors).toEqual([])
  } finally {
    try {
      fs.unlinkSync(outsideFile)
      fs.rmdirSync(outsideDir)
    } catch {
      /* best effort */
    }
  }
})

test('agent pane widens by dragging up to 960px and resets to 448px on double click', async () => {
  test.setTimeout(60_000)
  ctx = await launchWorldloom()
  const { page, errors } = ctx
  await openSample(page)
  const resizer = page.getByRole('separator', { name: '调整叙事协作者宽度' })
  await expect(resizer).toHaveAttribute('aria-valuemax', '960')
  await expect(resizer).toHaveAttribute('aria-valuenow', '448')
  const pane = page.locator('.wl-agent-pane')
  await expect.poll(async () => Math.round((await pane.boundingBox())?.width ?? 0)).toBe(448)

  const box = await resizer.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(box!.x - 700, box!.y + box!.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect(resizer).toHaveAttribute('aria-valuenow', '960')
  await expect.poll(async () => Math.round((await pane.boundingBox())?.width ?? 0)).toBe(960)
  expect(await page.evaluate(() => localStorage.getItem('wl.agentWidth'))).toBe('960')

  await resizer.dblclick()
  await expect(resizer).toHaveAttribute('aria-valuenow', '448')
  await expect.poll(async () => Math.round((await pane.boundingBox())?.width ?? 0)).toBe(448)
  expect(await page.evaluate(() => localStorage.getItem('wl.agentWidth'))).toBe('448')
  expect(errors).toEqual([])
})
