# 织界架构说明

本文描述 Worldloom 织界 v0.2.0 的真实实现：进程边界、IPC 契约、工作区与写入模型、Agent 工具循环、提案状态机、本地存储以及关窗守卫。文中路径均相对于仓库根目录。

## 1. 设计约束

- **文件即项目**：用户打开的普通文件夹就是唯一真源，稿件只以 `.md` / `.markdown` / `.txt` 存在，不引入数据库或私有工程格式。
- **写入必须人类确认**：模型只能提出 `FileProposal`，不能直接落盘；只有用户在提案卡片上点击「采纳修改」才会调用写入 IPC。
- **本地优先**：设置、API Key（系统安全存储加密）、会话与最近项目都在本机用户数据目录；渲染进程不直接访问网络或文件系统。
- **Electron 安全基线**：`contextIsolation: true`、`nodeIntegration: false`、禁用权限请求、严格 CSP、导航与新窗口拦截，渲染层只拿到 preload 暴露的白名单 API。

## 2. 技术栈与目录

| 层 | 技术 | 位置 |
| --- | --- | --- |
| 桌面壳 | Electron 39.8.10（`frame: false` 自绘标题栏） | `src/main/index.ts`、`src/preload/index.ts` |
| 构建 | electron-vite + Vite 7 + TypeScript 5.9 | `electron.vite.config.ts`、`tsconfig*.json` |
| 渲染层 | React 19、CodeMirror 6、`marked` + `DOMPurify`、`motion` | `src/renderer/src/` |
| 主进程服务 | 工作区服务、Agent、存储、示例世界 | `src/main/{workspace,agent,storage,sample,url,fs-utils}.ts` |
| 共享契约 | 类型、IPC 常量、路径与文本工具 | `src/shared/{types,paths,text}.ts` |
| 测试 | Vitest（单元/契约 61 项）+ Playwright Electron（E2E 18 项） | `tests/unit/`、`tests/e2e/` |
| 打包 | electron-builder（NSIS x64） | `electron-builder.yml`、`build/` |

渲染层结构：

- `App.tsx`：应用状态机与编排者。负责启动与恢复会话、项目打开/切换与未保存守卫、标签页与保存队列、冲突检测、提案采纳/放弃（含冲突重试守卫）、会话持久化、统一快捷键、命令面板、布局拖拽与 toast。
- `components/welcome/`：欢迎页（品牌主视觉、品牌片头入口、最近空间、打开/示例/设置入口）。
- `components/sidebar/`：稿件栏（文件树、新建/重命名/删除、全库搜索及结果高亮）。
- `components/editor/`：多标签、CodeMirror 编辑区、格式工具栏、冲突条、Markdown 预览与分栏。
- `components/agent/`：叙事协作者面板、会话历史、上下文选择器、流式消息、工具轨迹、提案卡与统一 diff。
- `components/settings/`：设置弹窗（模型连接、测试连接、明暗主题），通过 portal 渲染。
- `components/BrandIdent.tsx`：显式触发的品牌片头播放层（MotionHarness 导出的 5 秒 GIF、跳过/自动关闭、焦点归还、快捷键隔离、`prefers-reduced-motion` 动态降级）。
- `components/CommandPalette.tsx`、`common/Modal.tsx`、`WindowControls.tsx`、`lib/`（diff、错误文案、时间/路径格式化、编辑器适配）。

## 3. 进程边界与 IPC

渲染层 `window.worldloom` 由 `src/preload/index.ts` 通过 `contextBridge` 暴露，所有 IPC 通道名集中在 `src/shared/types.ts` 的 `IPC` 常量。主进程注册每个 `ipcMain.handle` 时统一经过 `handleIpc()` 包装：先调用 `requireSenderWindow(event.sender)` 确认发送者是当前应用窗口，再进入处理函数；处理函数内继续对入参做类型与范围校验。

| 命名空间 | 方法与通道 | 说明 |
| --- | --- | --- |
| `app` | `bootstrap`、`update-settings`、`open-external`、`reveal-path` | 启动载荷（设置、最近项目、版本、数据目录）、保存设置、仅允许 http/https 外链交给系统浏览器、资源管理器定位（仅限当前工作区内已存在的路径） |
| `window` | `minimize` / `maximize` / `unmaximize` / `toggle-maximize` / `close`、`is-maximized`、`get-state`、`on-maximize-change` | 自绘窗口控制；最大化状态由主进程事件推送 |
| `window`（守卫） | `set-unsaved`、`force-close`、`close-requested` | 未保存状态同步、强制关闭、主进程请求渲染层弹出确认框；见第 8 节 |
| `workspace` | `pick-folder`、`open`、`refresh`、`create-sample` | 原生目录选择、打开/刷新项目并返回 `ProjectInfo` + `TreeNode[]`、生成示例世界 |
| `files` | `read`、`write`、`create`、`rename`、`remove`、`search` | 全部经 `WorkspaceService` 校验；写入支持乐观并发参数 `expectedMtime` |
| `sessions` | `list`、`save`、`remove` | 按工作区分目录的会话 JSON 持久化 |
| `agent` | `chat`、`abort`、`test-connection`、`on-event` | 发起一轮对话并流式推送事件、按 `requestId` 中止、连接测试 |

`agent:chat` 通过 `ipcMain.handle` 返回最终 `AgentChatResult`，期间用 `event.sender.send('agent:event', evt)` 推送 `start / delta / thinking / tool / proposal / usage / done / error`。渲染层按 `requestId` 过滤，切换项目时会中止上一项目的活动请求。

## 4. 工作区与路径安全（`src/main/workspace.ts`）

- **根路径**：`requireRoot()` 要求路径存在且是目录，统一解析为真实路径（`realpath`），项目名取目录 basename。
- **相对路径**：所有文件路径均为相对根的 POSIX 风格路径。`resolveExisting()` / `resolveExistingDir()` 在真实根内解析并复核真实路径，阻断 `..` 与符号链接逃逸；写入前由 `resolveParentForWrite()` 校验父目录。
- **资源管理器定位**：`resolveRevealTarget(root, relPath)` 先经 `requireRelPath()` 拒绝绝对路径、`..` 与空路径，再经 `resolveExisting()` 确认文件存在于工作区真实根内；`app:reveal-path` 只把该路径交给 `shell.showItemInFolder`。
- **允许类型**：仅 `.md` / `.markdown` / `.txt`；读取上限 2 MB；名称不得为空、不得包含非法字符，重命名与新建拒绝覆盖同名文件（大小写不敏感）。
- **树与统计**：`buildTree()` 忽略 `.git`、`node_modules`、隐藏目录和锁文件，仅列出允许的文本稿件；`buildInfo()` 统计稿件数、目录数、字数与字符数。
- **删除**：优先 `shell.trashItem` 进入系统回收站；不可用时安全递归删除（逐项 unlink/rmdir，不使用 `fs.rm`）。
- **搜索**：`search()` 对工作区文本稿件做大小写不敏感全文检索，返回含路径、行号、列号、命中片段与预览的 `SearchHit[]`（上限 200 条，`MAX_SEARCH_HITS`），由侧栏渲染。

### 写入冲突模型

`writeFile(root, path, content, expectedMtime?)` 是唯一的稿件写入口：

1. 校验路径与大小，构造候选内容并读取目标当前状态（文件不存在则 `mtime = null`）。
2. 若调用方提供 `expectedMtime` 且与当前 `mtime` 不一致，或新文件在写入前已存在，则**不写入**，返回 `{ ok: false, conflict: true, current }`。
   `expectedMtime` 的语义：`undefined` 表示跳过版本检查；`null` 表示期望文件尚不存在；数字表示要求当前文件存在且 `mtime` 相等。
   因此「数字期望值 + 文件已被外部删除」会返回冲突，而不会把旧内容静默写回磁盘；只有显式传 `null` 的新建流程才会创建文件。
3. 写入使用临时文件 + 原子重命名，并回读新的 `mtime` 与内容，返回 `{ ok: true, file }`。

渲染层对打开的标签维护 `content` / `savedContent` / `mtime` / `dirty` / `saving` / `conflict` / `loading`。保存队列以 `root + path` 串行化；外部修改检测到 `mtime` 变化后进入冲突态，由冲突条提供「覆盖保存」或「重新载入」，不会静默覆盖。自动保存 1100ms 防抖，`Ctrl+S` 立即触发；关闭脏标签前先尝试保存，若处于保存冲突则弹出确认。

## 5. 叙事协作者（`src/main/agent.ts`）

### 工具循环

一次 `chat()` 的流程：

1. 读取配置、校验 Base URL 与 API Key（本地地址允许无 Key），解析工作区真实根。
2. 组装系统提示（含工作区实际文件清单与工具使用约束）、裁剪后的历史（最多 30 轮 / 每轮 4000 字符）、用户选中的上下文稿件（每篇最多 8000 字符、总计最多 24000 字符，超出会截断并告知）与当前提示。
3. 以 OpenAI Chat Completions 兼容接口发起流式请求（带 `tools` 定义）。请求层支持 SSE 增量解析、`reasoning_content`、按 index 聚合分片 `tool_calls`、连接/空闲超时与外部 `AbortSignal`。
4. 若响应含工具调用：逐个执行，向渲染层发 `tool` 活动事件，把结果作为 `role: "tool"` 消息追加，然后进入下一轮模型请求。
5. 无工具调用时结束，返回最终文本；达到 `MAX_TOOL_ROUNDS = 8` 上限时附加说明并停止。

四个工具都只通过 `WorkspaceService` 访问工作区：

| 工具 | 作用 | 约束 |
| --- | --- | --- |
| `list_files` | 列出工作区路径 | 最多返回 300 项 |
| `read_file` | 读取稿件（可选 `start_line`/`end_line`） | 单次最多 12000 字符，超出部分提示分段读取 |
| `search_project` | 全文检索并列出命中 | 最多展示 40 条结果 |
| `propose_file` | 生成 `create` / `replace` / `append` 提案 | 不写盘；每轮最多 2 条，超出则返回错误提示 |

其余安全限制：历史裁剪 `MAX_HISTORY_TURNS = 30`、`MAX_HISTORY_CHARS = 4000`、`MAX_CONTEXT_FILE_CHARS = 8000`、`MAX_CONTEXT_TOTAL_CHARS = 24000`、`MAX_READ_FILE_CHARS = 12000`。调用方通过 `abort(requestId)` 中止；中止信号在连接、SSE 解析和工具循环各阶段检查。

### 提案数据结构与状态机

`FileProposal`（`src/shared/types.ts`）包含：`id`、`path`、`mode`、`baseContent`、`baseMtime`、`content`（应用后的完整文本）、`summary`、`rationale?`、`status`、`createdAt`、`requestId?`、`error?`。

```
pending ──采纳成功──▶ applied
   │                  （重试仅允许来自 conflict）
   ├──用户放弃──▶ discarded
   └──磁盘/标签冲突──▶ conflict ──再次采纳(确认覆盖)──▶ applied
                         └──放弃──▶ discarded
```

- **生成**：`propose_file` 读取目标现状作为基线；`create` 要求目标不存在，`replace` 基于当前内容，`append` 在末尾追加。
- **展示**：提案卡用 `lib/diff.ts` 计算统一 diff，并显示增删行数与摘要；`conflict` 状态下给出明确提示，允许在用户再次确认后重试。
- **采纳**（`App.tsx` 的 `handleApplyProposal`）：
  1. 等待同一路径的挂起保存完成；若目标标签有未保存改动且既不等于提案基线也不等于提案结果，标记冲突并中止。
     冲突重试（`conflict` → 再次采纳）同样执行脏标签守卫：仅当标签无未保存改动或内容仍等于提案结果时才允许重试；
     用户在首次冲突后继续编辑的内容不会被重试静默覆盖。
  2. 读取磁盘现状，与 `baseMtime` 比较；不一致（或新文件路径已被占用）则标为 `conflict`，**不写入**。
  3. 调用 `files.write(root, path, content, expectedMtime)`；若返回冲突则标 `conflict`；其他失败保留提案并提示错误。
  4. 成功后把提案标记为 `applied`，写入/刷新对应编辑器标签（`dirty: false`、更新 `mtime`），刷新文件树；新文件自动在编辑器打开并定位。
- **放弃**：标记 `discarded` 并持久化会话，磁盘不变。

会话（`ChatSession`）保存消息、思考文本、工具活动轨迹（`ToolActivity`）、提案及其最终状态，在写入用户消息、提案状态变更与会话标题/列表更新时写回 `sessions/<sha1(root)>/<sessionId>.json`（界面内防抖）。重新打开项目时加载最近会话并展示历史。

## 6. 本地存储（`src/main/storage.ts`）

| 存储 | 文件 | 说明 |
| --- | --- | --- |
| 设置 | `<userData>/settings.json` | 主题、Agent 配置；原子写入；缺失/损坏时回退默认值 |
| API Key | 同文件内的加密字段 | 通过 `safeStorage.encryptString` 加密；`hasApiKey` 暴露给渲染层，明文只在主进程构造请求时解密；系统安全存储不可用时仅保留本次会话内存，不写明文 |
| 最近项目 | `<userData>/recent.json` | 去重、按最近打开时间倒序，最多 8 条 |
| 会话 | `<userData>/sessions/<sha1(root)>/<sessionId>.json` | 校验会话 id 字符集，跳过损坏文件，按更新时间倒序 |
| 示例世界 | `<userData>/sample-workspaces/zhongzhou-v1/` | 首次生成 7 篇 Markdown；后续启动不覆盖、不重建用户改动 |

预览与截图可用 `WORLDLOOM_USER_DATA` 覆盖用户数据目录。API Key 只作为 `Authorization` 头发往配置的接口地址；应用无遥测。

## 7. 渲染层状态与交互

- **启动**：`App` 调用 `bootstrap()` 获取设置、最近项目与版本；应用主题（`light` / `dark` / `system`）写到 `document.documentElement.dataset.theme`。未打开项目时显示 `WelcomeScreen`，可打开目录、载入示例或打开设置；`openFolder` 进行中会禁用入口并显示 busy 状态。
- **项目打开**：`openProject` 经 IPC 获取 `info` 与树，重置标签、上下文、会话与面板状态，加载历史会话；打开的示例工作区加入最近项目。窗口标题与路径栏显示当前项目名。
  欢迎页打开文件夹、命令面板「打开文件夹」与「载入示例世界」都先经过 `runOpen()`：若当前标签存在未保存改动，先弹出「切换前还有未保存的稿件」弹窗，
  列出待保存文件并暂停自动保存 / 失焦刷新；用户可取消、保存并继续或放弃并继续。保存并继续若遇到磁盘冲突或写入失败，会留在原项目并显示错误，
  不会切换项目或丢失草稿；确认放弃后才真正执行打开。进行中的打开流程由 `openPromptBusy` 串行化，避免重复触发。
- **标签与视图**：`EditorPane` 封装 CodeMirror 6，支持 `edit` / `split` / `preview` 三视图、格式工具栏、查找与 `Ctrl+W` 关闭。预览用 `marked` 渲染后用 `DOMPurify` 净化，并用统一的链接点击拦截阻止应用内导航。
- **布局**：三栏网格（稿件栏 / 编辑区 / 协作者），分隔条可拖拽并支持键盘调整与双击复位；窄屏根据 CSS 媒体查询收起，面板也可通过命令面板或 `Ctrl+Shift+B` / `Ctrl+Shift+A` 显隐。
- **命令面板**：`Ctrl+K` / `Ctrl+P` 打开，聚合稿件跳转、新建、打开文件夹、切换主题、播放品牌片头、面板开关、设置等命令，支持键盘上下选择与回车执行。
- **品牌片头**：`BrandIdent` 以 `createPortal` 挂到 `body`（`z-index: 3000`，独立固定色，不受明暗主题影响），在欢迎页与工作区两条分支末尾挂载，由欢迎页主视觉右上角「品牌片头」或命令面板「播放品牌片头」显式打开。打开后 40ms 聚焦「跳过片头」，`Esc` / 点击遮罩 / 跳过关闭并归还焦点；约 5.28s 自动收束；层内 `keydown` 调用 `stopPropagation()` 拦截 `Ctrl+K`、`Ctrl+,` 等全局快捷键，`Tab` 焦点锁在跳过按钮。`usePrefersReducedMotion()` 订阅 `matchMedia('(prefers-reduced-motion: reduce)')` 的 `change` 事件（不依赖模块初始化快照），减少动态效果时只显示静态海报、不渲染 GIF。组件调用 `onClose` 不使用动画完成的 `onExitComplete`，避免退出动画被打断时丢状态。
- **设置**：`SettingsDialog` 使用 portal 与焦点循环，保存成功先回调 `onSaved` 再关闭；保存中不可关闭；连接测试结果仅在弹窗内提示。
- **反馈**：统一 `toast` 队列（底部居中、自动消退、可手动关闭），状态栏显示保存态、稿件统计、当前模型与版本。

## 8. 关窗守卫

由于窗口为无边框自绘，关窗可能来自自绘关闭按钮、`Alt+F4`、任务栏关闭或系统关机，统一由主进程 `BrowserWindow` 的 `close` 事件处理：

1. 渲染层根据标签状态计算 `unsavedTabs = tabs.filter(t => t.dirty && !t.loading)`，通过 `window.setUnsaved(hasUnsaved)` 同步到主进程（每次标签变化触发）。
2. 主进程为每个窗口保存 `{ hasUnsaved, allowClose }`（`WeakMap`），并在 `close` 事件中：
   - 若 `allowClose` 或 `!hasUnsaved`，放行；
   - 若 `webContents` 已销毁或渲染进程崩溃（`render-process-gone` 置 `allowClose = true`），放行，避免死锁；
   - 否则 `event.preventDefault()`，恢复/聚焦窗口并向渲染层发送 `window:close-requested`。
3. 渲染层收到请求后打开 `Modal`「还有未保存的稿件」（scrim z-index 2200，高于设置弹窗），列出未保存文件与保存冲突标记，提供三种选择：
   - **取消**：仅关闭弹窗；
   - **放弃并关闭**：调用 `window.forceClose()`，主进程置 `allowClose = true` 后关闭；
   - **保存并关闭**：逐篇 `flushTab()`；若全部成功则调用 `forceClose()`；若保存失败或有冲突（`flushTab` 对冲突直接返回 `false`，不会覆盖磁盘），窗口保持打开、弹窗显示错误并聚焦对应标签，用户可先处理冲突。
4. 关闭脏标签本身不走关窗守卫：先 `flushTab()` 保存后再移除；仅当标签处于保存冲突且仍有未保存改动时，弹出「放弃未保存的修改？」确认。

自绘窗口按钮通过 `createPortal` 挂到 `body`，`z-index` 为 2100，因此设置弹窗打开时仍可关闭窗口并触发同一守卫。`tests/e2e/window-close.spec.ts` 覆盖了冲突保存、放弃关闭、弹窗层级及原生关闭路径。
项目切换守卫与关窗守卫共用「先暂停自动保存、再等用户选择」的思路，但范围不同：前者只保护当前应用会话中尚未落盘的内容并在切换前执行，
后者由主进程 `close` 事件拦截系统关窗；点击「保存并继续」时同样不会在未解决冲突的情况下离开当前项目。

## 9. 安全边界

- **窗口与导航**：`will-navigate` 阻止渲染器导航到外部地址，`setWindowOpenHandler` 拒绝新窗口；`app:open-external` 仅允许 `http:`/`https:` 并交给系统浏览器；`app:reveal-path` 只接受工作区真实根内已存在的路径并交给资源管理器。
- **渲染隔离**：`contextIsolation` + preload 白名单；`sandbox: false` 是为 preload 使用打包依赖的取舍，渲染页面本身仍无 Node 访问能力。
- **CSP**（生产注入）：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`。远端图片与脚本不会在预览中加载，也不允许插件对象、`base` 注入或页面被框架嵌入。
- **权限**：`session.defaultSession.setPermissionRequestHandler` 一律拒绝。
- **主进程校验**：路径真实化与扩展名白名单、2 MB 上限、IPC 入参类型校验、统一的窗口发送者校验（`handleIpc` 包装全部 `ipcMain.handle`）、会话 id 字符集校验；工具调用参数解析失败会作为工具错误回传模型而不是崩溃。
- **密钥**：仅在主进程可解密；任何 IPC 响应、日志与界面均不返回明文。

## 10. 构建与打包

- 开发：`npm run dev`（electron-vite + Vite HMR）；生产：`npm run build` 生成 `out/{main,preload,renderer}`，`npm start` 以生产产物运行。
- 打包：`npm run package:win` = `npm run build && electron-builder --win`。`electron-builder.yml` 指定 `electronDist: node_modules/electron/dist`（避免打包时重复下载）、NSIS 中文安装器、`win.icon: build/icon.ico`，产物为 `dist/Worldloom-0.2.0-Setup.exe`、`blockmap` 与 `dist/win-unpacked/Worldloom.exe`；`resources/icon.png` 作为运行时资源随 `files` 进入 asar。`extraResources` 把 `LICENSE`、`THIRD_PARTY_NOTICES.md`、`THIRD_PARTY_LICENSES.txt` 与 `Saira-OFL.txt` 复制到安装目录的 `resources/licenses/`（Electron / Chromium 自带许可仍在安装根目录）。
- 自动化 E2E 由 `tests/e2e/helpers.ts` 启动真实 Electron 并加载当前 `out/` 生产构建；Playwright + Electron 不需要下载浏览器，也没有额外的 `PLAYWRIGHT_BROWSERS_PATH` 步骤。安装包本身不是 E2E 的默认目标，发布前需按 [verification.md](verification.md) 做安装、启动与卸载冒烟。

## 11. 验证与测试策略

- **单元/契约（Vitest，61 项）**：路径穿越与符号链接、扩展名校验、写入冲突、重命名/删除安全、SSE 分片与空 `data:` 保活、中止语义、工具循环（含 8 轮上限与每轮 2 提案上限）、设置加密与回退、会话存储、示例世界不覆盖用户修改等。
- **E2E（Playwright + Electron，18 项）**：`app.spec.ts`（3 项：欢迎页品牌素材与窗口按钮、示例项目、最大化/还原/关闭）、`brand.spec.ts`（3 项：片头从欢迎页与命令面板播放、GIF 尺寸、自动关闭、快捷键隔离、减少动态效果静态海报）、`editor.spec.ts`（2 项：自动保存、`Ctrl+S`、预览、新建/重命名/删除）、`navigation.spec.ts`（4 项：命令面板跳转、主题、面板、`Esc`、全库搜索、设置校验/保存/重载、标签分栏与侧栏拖拽）、`agent.spec.ts`（3 项：本地 Mock OpenAI 服务验证工具循环 → 提案 → 采纳/放弃；历史持久化；冲突覆盖/放弃；冲突重试不覆盖未保存编辑）、`project-switch.spec.ts`（1 项：切换项目时保存 / 放弃 / 取消未保存稿件，保存冲突留在原项目）、`window-close.spec.ts`（2 项：关窗守卫三选一、冲突不覆盖、弹窗层级、原生关闭）。Mock 服务位于 `tests/e2e/mock-lm.ts`。
- 完整结果与已修复问题见 [verification.md](verification.md)。

## 12. 已知边界

- 仅构建/验证 Windows x64；macOS/Linux 未打包。
- 仅支持 `.md` / `.markdown` / `.txt`，不管理富文本、图片资源或 Office 文档。
- 不内置向量索引；检索依赖 `search_project` 与工具按需读文件。
- 安装包未签名、无自动更新与云同步。
- 模型能力取决于所配置的 OpenAI 兼容服务是否支持工具调用与流式响应。
