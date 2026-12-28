import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchWorldloom, openSample, openSettings, connectModel, readProjectFile, type LaunchedApp } from './helpers'
import { MockLmServer } from './mock-lm'

let ctx: LaunchedApp
let mock: MockLmServer | undefined

test.afterEach(async () => {
  await ctx?.close()
  await mock?.close()
  mock = undefined
})

function collectFiles(dir: string, files: string[] = []): string[] {
  if (!fs.existsSync(dir)) return files
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectFiles(full, files)
    else files.push(full)
  }
  return files
}

test('agent tool loop: read_file → propose_file create → pending proposal → 采纳 writes the file and updates the workspace', async () => {
  const proposalText =
    '# 织灯\n\n掌灯人，负责在雾夜为织港引航。\n\n## 设定\n\n- 身份：雾海群岛的掌灯人\n- 习惯：在潮汐前夜点亮七盏织灯\n'
  mock = new MockLmServer({
    path: '03-人物/织灯.md',
    mode: 'create',
    content: proposalText,
    summary: '新增人物「织灯」的档案',
    rationale: '补全雾海群岛的掌灯人设定，与织港行会的夜航传统呼应。',
    finalText: '我读过了项目总览，并整理了一份「织灯」的人物档案提案。请审阅差异后决定是否采纳。'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, errors, sampleRoot, userData } = ctx
  await openSample(page)

  // Before configuration the panel explains the missing key.
  await expect(page.locator('.agent-keyhint')).toContainText('还没有配置模型连接')

  await openSettings(page)
  await connectModel(page, {
    baseUrl: mock.baseUrl,
    model: 'mock-weaver',
    apiKey: 'sk-e2e-mock-key',
    testFirst: true
  })
  await expect(page.locator('.agent-keyhint')).toHaveCount(0)
  await expect(page.locator('.agent-model')).toHaveText('mock-weaver')
  await expect(page.locator('.agent-conn')).toContainText('连接已配置')

  const prompt = '请先读一下项目设定，再为雾海群岛新增一位掌灯人「织灯」，整理成人物档案提案。'
  // v0.4: the active manuscript is never auto-attached; one click attaches it explicitly.
  await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 0')
  await page.getByRole('button', { name: '附上当前稿' }).click()
  await expect(page.locator('.agent-context-btn').first()).toContainText('附上稿件 1')
  const input = page.getByLabel('给协作者的消息')
  await input.fill(prompt)
  await page.getByRole('button', { name: '发送消息' }).click()

  const card = page.getByRole('region', { name: '文件修改提案 03-人物/织灯.md' })
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(card).toHaveClass(/is-pending/)
  await expect(card.locator('.proposal-status')).toHaveText('待确认')
  await expect(card.locator('.proposal-mode')).toHaveText('新建')
  await expect(card).toContainText('新增人物「织灯」的档案')
  await expect(card.locator('.proposal-diffwrap')).toContainText('掌灯人，负责在雾夜为织港引航。')
  await expect(page.locator('.msg-content').last()).toContainText('人物档案提案')
  await expect(page.locator('.tool-row.is-done')).toHaveCount(2)
  await expect(page.locator('.msg-user-context')).toContainText('README.md')

  // A proposal never touches disk until the author approves it.
  expect(fs.existsSync(path.join(sampleRoot, '03-人物', '织灯.md'))).toBe(false)

  // Inspect what the app actually sent to the model endpoint.
  expect(mock.chatRequests).toHaveLength(3)
  for (const request of mock.chatRequests) {
    expect(request.headers.authorization).toBe('Bearer sk-e2e-mock-key')
    const body = request.body as { model: string; tools: { function: { name: string } }[]; messages: { role: string }[] }
    expect(body.model).toBe('mock-weaver')
    expect(body.tools.map((tool) => tool.function.name)).toEqual([
      'list_files',
      'read_file',
      'search_project',
      'find_files',
      'get_editor_context',
      'propose_file',
      'propose_edit',
      'web_search'
    ])
  }
  const second = mock.chatRequests[1].body as { messages: { role: string; tool_call_id?: string }[] }
  const third = mock.chatRequests[2].body as { messages: { role: string; tool_call_id?: string }[] }
  expect(second.messages.some((message) => message.role === 'tool' && message.tool_call_id === 'call_read_1')).toBe(true)
  expect(third.messages.some((message) => message.role === 'tool' && message.tool_call_id === 'call_prop_1')).toBe(true)
  expect(third.messages.filter((message) => message.role === 'tool')).toHaveLength(2)

  // Approve → written, tab opens, tree refreshes, toast confirms.
  await card.getByRole('button', { name: '采纳修改' }).click()
  await expect(card).toHaveClass(/is-applied/)
  await expect(card.locator('.proposal-status')).toHaveText('已写入')
  await expect(card.locator('.proposal-done')).toContainText('已写入项目文件')
  await expect.poll(() => fs.existsSync(path.join(sampleRoot, '03-人物', '织灯.md'))).toBe(true)
  expect(readProjectFile(sampleRoot, '03-人物/织灯.md')).toBe(proposalText)
  await expect(page.locator('.wl-header-name')).toHaveText('织灯.md')
  await expect(page.locator('.tree-name', { hasText: '织灯.md' })).toBeVisible()
  await expect(page.locator('.wl-toast-text', { hasText: '已采纳提案并写入《织灯.md》' })).toBeVisible()

  // The session, including the applied proposal, is persisted on disk for this workspace.
  const sessionFiles = collectFiles(path.join(userData, 'sessions')).filter((file) => file.endsWith('.json'))
  expect(sessionFiles.length).toBeGreaterThan(0)
  const persisted = sessionFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n')
  expect(persisted).toContain('03-人物/织灯.md')
  expect(persisted).toMatch(/"status":\s*"applied"/)
  expect(persisted).toContain('掌灯人，负责在雾夜为织港引航。')

  // The history dropdown exposes the saved session.
  await page.getByRole('button', { name: '历史对话' }).click()
  const history = page.locator('.history-menu')
  await expect(history).toBeVisible()
  await expect(history.locator('.history-item')).toHaveCount(1)
  await expect(history).toContainText('1 则回复')

  expect(errors).toEqual([])
})

test('stale proposals turn into conflicts (no silent overwrite), retry overwrites, and 放弃 leaves the file untouched', async () => {
  const target = '03-人物/林栖.md'
  const replacement = '# 林栖\n\n十九岁的记名织师。\n\n> 本稿由端到端提案替换。\n'
  mock = new MockLmServer({
    path: target,
    mode: 'replace',
    content: replacement,
    summary: '重写林栖的人物档案',
    finalText: '已整理林栖档案的替换提案，请确认。'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, sampleRoot } = ctx
  await openSample(page)

  await openSettings(page)
  await connectModel(page, { baseUrl: mock.baseUrl, model: 'mock-weaver', apiKey: 'sk-e2e-mock-key' })

  const input = page.getByLabel('给协作者的消息')
  await input.fill('请把 03-人物/林栖.md 重写为更简洁的人物档案。')
  await page.getByRole('button', { name: '发送消息' }).click()

  const replaceCard = page.getByRole('region', { name: '文件修改提案 03-人物/林栖.md' })
  await expect(replaceCard).toBeVisible({ timeout: 20_000 })
  await expect(replaceCard).toHaveClass(/is-pending/)
  await expect(replaceCard.locator('.proposal-mode')).toHaveText('替换')

  // Someone (or another app) edits the target after the proposal was generated.
  const before = readProjectFile(sampleRoot, target)
  expect(before).not.toBe(replacement)
  await page.waitForTimeout(60)
  fs.writeFileSync(path.join(sampleRoot, '03-人物', '林栖.md'), `${before}\n<!-- 外部修改 -->\n`, 'utf8')

  await replaceCard.getByRole('button', { name: '采纳修改' }).click()
  await expect(replaceCard).toHaveClass(/is-conflict/)
  await expect(replaceCard.locator('.proposal-status')).toHaveText('有冲突')
  await expect(replaceCard.locator('.proposal-conflict')).toContainText('目标文件在你审阅期间发生了改动')
  await expect(page.locator('.wl-toast-text', { hasText: '已发生变化，提案未写入' })).toBeVisible()
  const afterConflict = readProjectFile(sampleRoot, target)
  expect(afterConflict).toContain('<!-- 外部修改 -->')
  expect(afterConflict).not.toBe(replacement)

  // Explicit overwrite retry is allowed, and only then the file changes.
  await replaceCard.getByRole('button', { name: '再次采纳（覆盖）' }).click()
  await expect(replaceCard).toHaveClass(/is-applied/)
  await expect.poll(() => readProjectFile(sampleRoot, target)).toBe(replacement)
  await expect(replaceCard.getByRole('button', { name: '采纳修改' })).toHaveCount(0)

  // Follow-up turn: an append proposal that the author discards must not touch disk.
  const appended = '\n## 附记\n\n雾夜的钟声从织港传来。\n'
  mock.setScenario({ path: target, mode: 'append', content: appended, summary: '在文末追加一段附记', finalText: '附记提案已生成。' })
  await input.fill('请在林栖档案末尾追加一段雾夜附记。')
  await page.getByRole('button', { name: '发送消息' }).click()

  const appendCard = page.getByRole('region', { name: '文件修改提案 03-人物/林栖.md' }).last()
  await expect(appendCard).toBeVisible({ timeout: 20_000 })
  await expect(appendCard).toHaveClass(/is-pending/)
  await expect(appendCard.locator('.proposal-mode')).toHaveText('追加')
  await expect(page.locator('.msg-content').last()).toContainText('附记提案已生成')
  // The new proposal's diff starts from the already-applied replacement.
  const diskBeforeDiscard = readProjectFile(sampleRoot, target)
  expect(diskBeforeDiscard).toBe(replacement)
  expect(diskBeforeDiscard).not.toContain('雾夜的钟声')

  await appendCard.getByRole('button', { name: '放弃' }).click()
  await expect(appendCard).toHaveClass(/is-discarded/)
  await expect(appendCard.locator('.proposal-status')).toHaveText('已放弃')
  await expect(appendCard.locator('.proposal-discarded')).toContainText('项目文件未改动')
  await page.waitForTimeout(300)
  expect(readProjectFile(sampleRoot, target)).toBe(replacement)
  await expect(appendCard.getByRole('button', { name: '放弃' })).toHaveCount(0)
})

test('a conflicted proposal retry refuses to overwrite unsaved editor text', async () => {
  const target = '03-人物/林栖.md'
  const replacement = '# 林栖\n\n重写版本。\n\n> 只有作者主动覆盖才允许落盘。\n'
  mock = new MockLmServer({
    path: target,
    mode: 'replace',
    content: replacement,
    summary: '重写林栖的人物档案',
    finalText: '替换提案已生成，请确认。'
  })
  await mock.start()
  ctx = await launchWorldloom()
  const { page, sampleRoot, errors } = ctx
  await openSample(page)

  await openSettings(page)
  await connectModel(page, { baseUrl: mock.baseUrl, model: 'mock-weaver', apiKey: 'sk-e2e-mock-key' })

  await page.getByLabel('给协作者的消息').fill('请把 03-人物/林栖.md 重写为更简洁的人物档案。')
  await page.getByRole('button', { name: '发送消息' }).click()

  const card = page.getByRole('region', { name: '文件修改提案 03-人物/林栖.md' })
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(card).toHaveClass(/is-pending/)

  // The file changes on disk after the proposal was produced, so the first accept conflicts.
  await page.waitForTimeout(60)
  fs.writeFileSync(
    path.join(sampleRoot, '03-人物', '林栖.md'),
    `${readProjectFile(sampleRoot, target)}\n<!-- 外部修改 -->\n`,
    'utf8'
  )
  await card.getByRole('button', { name: '采纳修改' }).click()
  await expect(card).toHaveClass(/is-conflict/)

  // Open the manuscript and type something that has not been saved yet.
  const linqiFile = page.locator('.tree-name', { hasText: /^林栖\.md$/ })
  if ((await linqiFile.count()) === 0) {
    await page.getByRole('button', { name: '03-人物', exact: true }).click()
  }
  await linqiFile.click()
  await expect(page.locator('.wl-header-name')).toHaveText('林栖.md')
  const editor = page.locator('.cm-content')
  await expect(editor).toContainText('外部修改')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n编辑器中尚未保存的新段落。')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'dirty')

  // Retrying the overwrite while the tab is dirty must be refused, not force-written.
  await card.getByRole('button', { name: '再次采纳（覆盖）' }).click()
  await expect(card).toHaveClass(/is-conflict/)
  await expect(card.locator('.proposal-conflict')).toContainText('还有未保存的改动')
  await expect(editor).toContainText('编辑器中尚未保存的新段落。')
  expect(readProjectFile(sampleRoot, target)).not.toBe(replacement)

  // Once the draft is saved, the explicit overwrite goes through.
  await editor.click()
  await page.keyboard.press('Control+S')
  await expect(page.locator('.wl-header-status')).toHaveAttribute('data-state', 'saved')
  await card.getByRole('button', { name: '再次采纳（覆盖）' }).click()
  await expect(card).toHaveClass(/is-applied/)
  await expect.poll(() => readProjectFile(sampleRoot, target)).toBe(replacement)

  expect(errors).toEqual([])
})
