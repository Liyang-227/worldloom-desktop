# 织界架构说明

本文描述 Worldloom 织界 v0.4.0 的真实实现：进程边界、IPC 契约、工作区与写入 / 移动模型、多格式只读预览与外部文件授权、
Agent 9 工具循环（含联网搜索与视觉）、上下文预算与用量透明化、编辑器上下文桥、模型发现、提案状态机、会话管理、启动片头与新手引导、
本地存储以及关窗 / 项目切换守卫。文中路径均相对于仓库根目录。

## 1. 设计约束

- **文件即项目**：用户打开的普通文件夹就是唯一真源，只有 `.md` / `.markdown` / `.txt` 稿件可被编辑；代码 / 配置文本、DOCX、PDF 与图片只读预览，不引入数据库或私有工程格式。
- **写入必须人类确认**：模型只能提出 `FileProposal`，不能直接落盘；只有用户在提案卡片上点击「采纳修改」才会调用写入 IPC。
- **本地优先**：设置、API Key（系统安全存储加密）、会话与最近项目都在本机用户数据目录；渲染进程不直接访问网络或文件系统。
- **Electron 安全基线**：`contextIsolation: true`、`nodeIntegration: false`、禁用权限请求、严格 CSP、导航与新窗口拦截，渲染层只拿到 preload 暴露的白名单 API。

## 2. 技术栈与目录

| 层 | 技术 | 位置 |
| --- | --- | --- |
| 桌面壳 | Electron 39.8.10（`frame: false` 自绘标题栏） | `src/main/index.ts`、`src/preload/index.ts` |
| 构建 | electron-vite + Vite 7 + TypeScript 5.9 | `electron.vite.config.ts`、`tsconfig*.json` |
| 渲染层 | React 19、CodeMirror 6、`marked` + `DOMPurify`、`motion` | `src/renderer/src/` |
| 主进程服务 | 工作区、多格式提取、外部授权、Agent、模型发现、存储、示例世界 | `src/main/{workspace,file-content,grants,agent,storage,sample,url,fs-utils,workspace-error}.ts` |
| 共享契约 | 类型、IPC 常量、模型服务预设、路径、上下文预算与文本工具 | `src/shared/{types,providers,paths,context-budget,text}.ts` |
| 测试 | Vitest（单元/契约 97 项）+ Playwright Electron（E2E 32 项） | `tests/unit/`、`tests/e2e/` |
| 打包 | electron-builder（NSIS x64） | `electron-builder.yml`、`build/` |

渲染层结构：

- `App.tsx`：应用状态机与编排者。负责启动片头 / 引导进度、项目打开 / 切换与未保存守卫、标签页与保存队列、编辑器上下文快照、
  冲突检测、提案采纳 / 放弃（含冲突重试守卫）、会话持久化、统一快捷键、命令面板、布局拖拽与 toast。
- `components/splash/BootSplash.tsx`、`onboarding/GuidedChecklist.tsx`：启动片头与五步起步清单（含停靠留白测量、进度持久化与展开 / 收起）。
- `components/welcome/`：欢迎页（品牌主视觉、品牌片头入口、最近空间、打开 / 示例 / 模型设置 / 新手引导入口）。
- `components/sidebar/`：稿件栏（排序、展开 / 折叠全部、文件树、拖拽移动、右键菜单、新建 / 重命名 / 删除 / 移动弹窗、全库搜索分页）。
- `components/editor/`：多标签、CodeMirror 编辑区、格式工具栏、冲突条、Markdown 预览与分栏，以及 `lib/editor/context.ts` 的选区 / 光标快照采集。
- `components/agent/`：叙事协作者面板、会话历史（搜索 / 置顶 / 重命名 / 删除确认）、手动附稿与跨工作区文件拖放、上下文占用仪表与只读外部权限、
  流式消息、可展开的思考与工具时间线（参数 / 结果 / 耗时）、用量、提案卡与统一 diff；面板宽度可拖到 960px。
- `components/settings/`：设置弹窗（7 个预设、建议模型、`/models` 获取、连接测试、代理能力：上下文窗口 / 联网搜索 / 图片视觉、明暗主题），通过 portal 渲染。
- `components/BrandIdent.tsx`：显式触发的品牌片头播放层（MotionHarness 导出的 5 秒 GIF、跳过 / 自动关闭、焦点归还、快捷键隔离、`prefers-reduced-motion` 动态降级）。
- `components/CommandPalette.tsx`、`common/Modal.tsx`、`WindowControls.tsx`、`lib/`（diff、错误文案、时间 / 路径格式化、编辑器适配）。

`src/shared/providers.ts` 是模型预设的单一真源：7 个 `ProviderPreset`（id、名称、基础地址、默认模型、建议模型、Key 获取链接等）、
`detectProviderId()`（归一化 URL，未知地址回退 `custom`）、`mergeModelSuggestions()`（预设置顶 + 远程去重）。设置界面与主进程的
URL 归一化互不依赖对方实现。

## 3. 进程边界与 IPC

渲染层 `window.worldloom` 由 `src/preload/index.ts` 通过 `contextBridge` 暴露，所有 IPC 通道名集中在 `src/shared/types.ts` 的 `IPC` 常量。
主进程注册每个 `ipcMain.handle` 时统一经过 `handleIpc()` 包装：先调用 `requireSenderWindow(event.sender)` 确认发送者是当前应用窗口，
再进入处理函数；处理函数内继续对入参做类型与范围校验。

| 命名空间 | 方法与通道 | 说明 |
| --- | --- | --- |
| `app` | `bootstrap`、`update-settings`、`open-external`、`reveal-path` | 启动载荷（设置含 `onboarding`、最近项目、版本、数据目录）、保存设置、仅允许 http/https 外链、资源管理器定位（仅限当前工作区内已存在的路径） |
| `window` | `minimize` / `maximize` / `unmaximize` / `toggle-maximize` / `close`、`is-maximized`、`get-state`、`on-maximize-change` | 自绘窗口控制；最大化状态由主进程事件推送 |
| `window`（守卫） | `set-unsaved`、`force-close`、`close-requested` | 未保存状态同步、强制关闭、主进程请求渲染层弹出确认框；见第 8 节 |
| `workspace` | `pick-folder`、`open`、`refresh`、`create-sample` | 原生目录选择、打开 / 刷新项目并返回 `ProjectInfo` + `TreeNode[]`、生成示例世界 |
| `files` | `read`、`write`、`create`、`rename`、`move`、`remove`、`search`、`pick-external`、`grant-dropped`、`path-for-file` | 工作区读写经 `WorkspaceService` 校验；写入支持乐观并发参数 `expectedMtime`；`pick-external` 用原生文件框选择并按授权规则登记，`grant-dropped` 校验拖入文件的真实路径与大小；`pathForFile(file)` 不经过 IPC，而是在 preload 中通过 `webUtils.getPathForFile` 取得磁盘路径（E2E 专用 `grantDroppedPaths` 仅在 `WORLDLOOM_E2E=1` 时暴露） |
| `grants` | `list`、`revoke` | 列出 / 撤销工作区外只读授权（`external-grants.json`） |
| `sessions` | `list`、`save`、`remove` | 按工作区分目录的会话 JSON 持久化（保存完整消息、`pinned`、上下文裁剪通知与扩展用量） |
| `agent` | `chat`、`abort`、`list-models`、`test`、`on-event` | 发起对话并流式推送事件、按 `requestId` 中止、`/models` 发现、连接测试（优先 `/models`，必要时回退最小 Chat） |

`agent:chat` 通过 `ipcMain.handle` 返回最终 `AgentChatResult`，期间用 `event.sender.send('agent:event', evt)` 推送
`start / delta / thinking / tool / context / proposal / usage / done / error`。事件带 `requestId`，渲染层据此过滤，切换项目时会中止上一项目的活动请求。
`usage` 每轮只发送一次，且为包含工具轮在内的整轮累计值（`promptTokens`、`completionTokens`、`cachedTokens`、`rounds`、`toolCalls`、`contextTokens`）；
`context` 事件携带 `ContextTrimNotice`（裁剪轮数、摘要字符、预算与实际估算 tokens），在会话内持久化显示。

## 4. 工作区与路径安全（`src/main/workspace.ts`）

- **根路径**：`requireRoot()` 要求路径存在且是目录，统一解析为真实路径（`realpath`），项目名取目录 basename。
- **相对路径**：所有文件路径均为相对根的 POSIX 风格路径。`resolveExisting()` / `resolveExistingDir()` 在真实根内解析并复核真实路径，阻断 `..` 与符号链接逃逸；写入前由 `resolveParentForWrite()` 校验父目录。
- **资源管理器定位**：`resolveRevealTarget(root, relPath)` 先经 `requireRelPath()` 拒绝绝对路径、`..` 与空路径，再经 `resolveExisting()` 确认文件存在于工作区真实根内；`app:reveal-path` 只把该路径交给 `shell.showItemInFolder`。
- **类型与上限**：可编辑类型仅 `.md` / `.markdown` / `.txt`（≤ 2 MB）；可读类型另含代码 / 配置文本（`.ts/.js/.py/.json/.yaml/.toml/.sql/.sh/.log` 等，≤ 2 MB）、
  `.docx`（≤ 25 MB，`mammoth` 本地提取纯文本）、`.pdf`（≤ 30 MB，`unpdf` 提取文本层；无文本层时提示不支持 OCR）与图片
  `.png/.jpg/.jpeg/.webp/.gif`（≤ 10 MB，转为 data URL）；提取文本最多保留 300,000 字符并标记截断。
  `src/main/file-content.ts` 负责统一读取与返回 `FileContent`（`fileKind`、`readOnly`、`truncated`、`note`、`mediaType`、`dataUrl` 等）；
  `src/shared/paths.ts` 是扩展名、分类与大小上限的单一真源。名称不得为空、不得包含非法字符，新建与重命名拒绝覆盖同名文件（大小写不敏感）。
  重命名可编辑稿件时必须保持可编辑扩展名；重命名只读文件必须保持同一 `fileKind`（如 `.docx`→`.docx`）。
- **树与统计**：`buildTree()` 忽略 `.git`、`node_modules`、隐藏目录和锁文件，列出全部受支持文件并带 `fileKind` / `readOnly`；
  `buildInfo()` 统计可编辑稿件数、目录数、字数与字符数（无文本可编辑稿件时明确提示）。
- **移动**：`moveEntry(root, relPath, targetDir)` 经真实路径解析后校验目标：不允许移动到自身或自身后代、目标必须是已存在文件夹、
  目标目录内同名冲突拒绝（大小写不敏感），且只能在当前工作区内进行；成功后返回刷新后的树与信息。渲染层的移动弹窗与拖拽
  共用同一入口，路径迁移逻辑（标签页、上下文引用、最近文件）在 `App.tsx` 的 `handleMove` 中统一处理。
- **删除**：优先 `shell.trashItem` 进入系统回收站；不可用时安全递归删除（逐项 unlink/rmdir，不使用 `fs.rm`）。
- **搜索**：`search()` 对工作区 `markdown / text / code` 三类文本文件做大小写不敏感全文检索（不检索 DOCX / PDF / 图片），
  返回含路径、行号、列号、命中片段与预览的 `SearchHit[]`（上限 200 条，`MAX_SEARCH_HITS`）。侧栏首次展示 60 条，可展开全部命中。

### 写入冲突模型

`writeFile(root, path, content, expectedMtime?)` 是唯一的稿件写入口：

1. 校验路径与大小，构造候选内容并读取目标当前状态（文件不存在则 `mtime = null`）。
2. 若调用方提供 `expectedMtime` 且与当前 `mtime` 不一致，或新文件在写入前已存在，则**不写入**，返回 `{ ok: false, conflict: true, current }`。
   `expectedMtime` 的语义：`undefined` 表示跳过版本检查；`null` 表示期望文件尚不存在；数字表示要求当前文件存在且 `mtime` 相等。
   因此「数字期望值 + 文件已被外部删除」会返回冲突，而不会把旧内容静默写回磁盘；只有显式传 `null` 的新建流程才会创建文件。
3. 写入使用临时文件 + 原子重命名（`src/main/fs-utils.ts`，Windows 重命名被占用时最多重试 3 次；失败清理仅 unlink，避免 Windows 对含非 ASCII 路径调用递归删除导致崩溃），
   并回读新的 `mtime` 与内容，返回 `{ ok: true, file }`。失败返回 `{ ok: false, error, errorCode? }`（`NOT_FOUND / OUTSIDE_ROOT / INVALID_INPUT / PAYLOAD_TOO_LARGE / IO_ERROR` 等）。
   只读类型（代码 / DOCX / PDF / 图片）调用 `writeFile` 会被以 `INVALID_INPUT` 拒绝；提案也只能指向可编辑稿件。

渲染层对打开的标签维护 `content` / `savedContent` / `mtime` / `dirty` / `saving` / `conflict` / `loading` 以及 `saveError` / `saveAttempts` / `nextRetryAt`。保存队列以 `root + path` 串行化；外部修改检测到 `mtime` 变化后进入冲突态，由冲突条提供「覆盖保存」或「重新载入」，不会静默覆盖。自动保存 1100ms 防抖，`Ctrl+S` 立即触发；关闭脏标签前先尝试保存，若处于保存冲突则弹出确认。

**保存失败模型（v0.4）**：磁盘写满（`ENOSPC`）、权限不足或文件被占用导致 `writeFile` 失败时，`performSave` 不丢弃错误：标签记录 `saveError` 与错误码，顶栏、编辑器顶部错误条与状态栏统一显示「保存失败 · 内容尚未写入磁盘」，错误条提供「重试保存」。同一失败只弹一次 toast；自动保存进入指数退避（2 s 起，上限 60 s），且必须先经过退避时间才再次自动尝试，避免 `saving` 状态切换引发重试风暴；用户点击重试或继续编辑（重置退避）后重新安排保存。重试时仍走完整的乐观并发校验，不会覆盖磁盘冲突。只读标签不参与自动保存、`Ctrl+S`、关闭前刷新，也不上报编辑器快照。

## 5. 叙事协作者（`src/main/agent.ts`）

### 工具循环

一次 `chat()` 的流程：

1. 读取配置（含 `contextWindow` / `webSearchEnabled` / `visionEnabled`）、校验 Base URL 与 API Key（本地地址允许无 Key），解析工作区真实根。
2. 解析外部附件：只接受已在 `ExternalGrantStore` 中登记且仍存在的 `grantId`（每轮最多 12 个）；从 `grants` 读取真实路径、大小、类型与授权时间。
3. 预估算上下文：先在不含候选 / 附件块的情况下调用 `fitContextBudget()` 得到剩余输入预算，
   再据此为候选上下文稿件（每篇最多 8,000 字符）与外部附件文字（每篇最多 12,000 字符）分配字符额度
   （两者合计不超过约 24,000 字符并随剩余预算收缩）；最后把候选 / 附件块与图片数一起交给预算函数决定是否裁剪旧历史。
   若此时估算已超过 `inputBudgetFor(contextWindow)`，立即以 `AgentError('context', …)` 失败且不发送任何网络请求。
   图片按顺序选入，单轮 data URL 总长度封顶 `MAX_TOTAL_IMAGE_PAYLOAD_CHARS = 16_000_000`（至少保留首张）。
4. 组装系统提示（工作区文件清单、11 条工具 / 省 token 规则、实时编辑器快照、已授权外部文件清单）、裁剪后的历史、
   候选与附件内容（文本 + 最多 4 张图片的 `image_url` data URL，仅当 `visionEnabled` 打开）和当前用户消息。
5. 以 OpenAI Chat Completions 兼容接口发起流式请求（带 `tools` 定义）。请求层支持 SSE 增量解析、`reasoning_content` →
   `thinking` 事件、按 index 聚合分片 `tool_calls`、连接 / 空闲超时与外部 `AbortSignal`；无图片时用户消息为纯文本，
   有图片时为 `content` 分片数组（文本块在前，最多 4 个 `image_url` data URL 在末尾）。
6. 若响应含工具调用：逐个执行，超过 `MAX_TOOL_RESULT_CHARS = 6000` 的结果用 `clipToolResult()` 截断并附「工具结果过长，已截断」说明；向渲染层发 `tool` 活动事件（参数、结果摘要与耗时），把结果作为 `role: "tool"` 追加。
   **每一轮模型请求前**都用 `fitMessagesToBudget()` 重新核对预算（不再只裁首轮）：
   - 首轮已由 `fitContextBudget()` 裁剪并生成的固定摘要直接保留；后续工具轮仅当 `estimateMessagesTokens(messages)` 超过 `inputBudgetFor(contextWindow) - TOOL_LOOP_RESERVE_TOKENS` 时才触发裁剪。
   - 裁剪从旧到新：先把旧轮图片替换为文字占位（当前用户轮图片保留）→ 丢弃最旧的完整 assistant 工具调用 + tool 结果组（原位置写回「工具结果已省略」提示，工具调用 id 不拆散）→ 再省略更早的普通对话轮；系统提示、固定摘要与最后一条用户消息始终保留；较早的 `reasoning` 文本以占位替换。
   - 裁剪发生时在**实际请求发出前**发一次 `context` 事件（`reason 'tool-loop'` 或 `'history'`，携带累计 `trimmedTurns / summaryChars / budgetTokens / originalTokens`），并把 `contextNotice` 只持久化一次到当前会话消息；之后工具轮仅更新内存中的在途通知。
   - 若裁剪后仍超出输入预算，抛出 `AgentError('context', '当前请求估算约 … tokens，超过输入预算 …')` 并以失败消息说明，不发送超限请求。
7. 无工具调用时结束，返回最终文本。工具轮次与提案数量没有硬上限；`usage` 在结束时汇总各轮用量后统一发出一次
   （`promptTokens / completionTokens / cachedTokens / rounds / toolCalls / contextTokens`）。

循环保护只针对**连续、同工具、同参数**的重复调用：累计到 `LOOP_GUARD_ERROR_AT = 4` 时跳过本次执行并向模型返回提醒；
到 `LOOP_GUARD_ABORT_AT = 8` 时以 `AgentError('loop', …)` 中止本轮并在界面说明原因。不同参数或穿插其他工具会重置计数。

工具按配置与场景动态暴露（`toolsForConfig()`）：`web_search` 仅当 `webSearchEnabled` 打开；`read_external_file` 仅当本轮带外部授权附件；
其余 7 个始终可用。全部工具经 `WorkspaceService` / 授权存储 / 编辑器快照访问数据，不直接接受任意宿主机路径：

| 工具 | 作用 | 约束 |
| --- | --- | --- |
| `list_files` | 列出工作区路径 | 按目录过滤，最多返回 300 项；文件附带类型标记 |
| `read_file` | 读取稿件 / 代码 / DOCX / PDF 提取文本或图片元数据（可选 `start_line`/`end_line`） | 单次最多 12000 字符，超出部分提示分段读取；图片不返回像素，由用户作为视觉附件发送 |
| `search_project` | 在工作区文本类文件（Markdown / TXT / 代码）中全文检索 | 最多展示 40 条结果 |
| `find_files` | 按路径片段 / 通配符查找文件 | 最多返回 60 条结果 |
| `get_editor_context` | 返回随本轮请求附带的实时编辑器快照 | 无快照时提示使用其它只读工具；选区文本最多 4000 字符；只读标签不进入快照 |
| `propose_file` | 生成 `create` / `replace` / `append` 提案 | 不写盘；仅可编辑稿件；数量不限；先读后改由系统提示约束 |
| `propose_edit` | 生成精确局部替换提案 | `old_text` 必须与 `read_file` 原文完全一致且默认唯一；多处匹配需显式 `replace_all: true`；找不到 / 多处都返回工具错误而不生成提案 |
| `web_search` | 联网搜索实时 / 外部信息 | 仅当设置开启；最多 6 条结果、15 秒超时、5 分钟内存缓存；优先 Bing RSS，失败 / 空结果回退 DuckDuckGo HTML（lite / html 两种解析）；结果作为不可信资料并要求 `[编号]` 引用 |
| `read_external_file` | 读取已授权的工作区外文件（可选行范围） | 仅在附带了外部授权文件的轮次暴露；只能通过 `grantId`，主进程复核真实路径未变化；单次最多 12000 字符；图片不作为该工具内容返回 |

### 上下文预算与省 token（`src/shared/context-budget.ts`）

- `estimateTokens(text)`：CJK 字符每个约 1.05 tokens、其余字符每字符约 0.28 tokens；每条消息另加 4 tokens 结构开销；
  每张图片按固定 900 tokens 估算（不解析像素）。属于与模型无关的保守估算，真实用量仍以供应商返回为准。
- 输入预算：`outputReserveFor(window) = min(8192, max(1024, round(window * 0.15)))`；`inputBudgetFor(window) = max(2048, window - reserve - 256)`。
- `fitContextBudget({ contextWindow, systemPrompt, history, prompt, editorBlock?, contextBlock?, imageCount? })`：
  计算系统提示、当前用户轮（含 `contextBlock` 与图片）的固定占用后，历史可用预算 = `budgetTokens - fixed`；
  超出时把最多约 62% 的历史预算留给**最近的原样轮次**，更早部分按确定性规则压缩为 `[早期对话摘要]`（用户意图保留更多，最多约 90 字符/条；
  摘要总长受剩余预算约束、最多 4,800 字符；不调用模型）；保留摘要后仍超预算则从最旧轮继续缩，最新轮尽量保留。
  返回 `{ history, notice?, estimatedInputTokens, budgetTokens, outputReserveTokens, systemTokens, historyTokens, userTokens, trimmedTurns }`；
  `notice`（`ContextTrimNotice`: `trimmedTurns / summaryChars / budgetTokens / originalTokens`）只在发生裁剪时出现。
- 候选 / 附件字符额度：`freeTokens = max(500, budgetTokens - preBudget.estimatedInputTokens)`；
  `blockCharBudget = clamp(1200, floor(freeTokens * 0.6 * 1.6), 24000)`；候选上下文最多占该额度的 60%，外部附件最多占剩余部分；
  每篇候选上限 8,000 字符、每篇附件上限 12,000 字符，超出部分以说明后缀截断。渲染层用量条由
  `estimateUiContextUsage({ contextWindow, messages, draft })` 估算：固定开销 900 tokens + 每条消息开销与正文 + 草稿；
  不计思考文本、提案、历史图片像素、实时参考文件块、工具结果与输出预留；`maxTokens = inputBudgetFor(contextWindow)`（不是原始窗口），
  因此仪表显示的是扣除了回复预留的有效输入预算，tooltip 同时给出精确 token 数。
- 应用层常数：`MAX_CONTEXT_FILE_CHARS = 8000`、`MAX_ATTACHMENT_FILE_CHARS = 12000`、`MAX_TOTAL_CONTEXT_CHARS = 24000`、
  `MAX_ATTACHMENTS_PER_TURN = 12`、`MAX_IMAGES_PER_TURN = 4`、`MAX_READ_FILE_CHARS = 12000`、`MAX_LIST_ENTRIES = 300`、
  `MAX_SEARCH_RESULTS_SHOWN = 40`、`MAX_FIND_RESULTS_SHOWN = 60`、`MAX_WEB_RESULTS = 6`、`WEB_SEARCH_TIMEOUT_MS = 15000`、`SELECTION_TEXT_LIMIT = 4000`、
  `MAX_TOOL_RESULT_CHARS = 6000`、`TOOL_LOOP_RESERVE_TOKENS = 5000`、`MAX_TOTAL_IMAGE_PAYLOAD_CHARS = 16000000`。
  设置中的 `contextWindow` 允许 8,192–2,000,000，默认 65,536。模型的上下文窗口由用户按所配置服务填写。
- 省 token 规则写入系统提示：优先用 `read_file` 的 `start_line` / `end_line` 与 `search_project` 关键词定位、复用已读内容和已有工具结果、
  避免为同一信息反复读取；简单问题直接回答不调用工具；联网仅在需要实时信息时调用；外部附件优先用 `read_external_file` 指定范围。
- 连接超时 30 秒、空闲超时 90 秒、模型发现超时 10 秒。调用方通过 `abort(requestId)` 中止；中止信号在连接、SSE 解析和工具循环各阶段检查。

### 编辑器上下文快照（`EditorContextSnapshot`）

编辑器在每次可编辑文档的内容、选区、光标或可编辑标签集合变化后上报（只读标签不纳入 `openPaths`，也不作为活动快照）：

```ts
interface EditorContextSnapshot {
  activePath: string | null
  dirty: boolean
  selectionText: string   // 最多 4000 字符
  cursorLine: number
  cursorColumn: number
  openPaths: string[]
}
```

`App.tsx` 以 ref 保存最新快照，`handleSend` 把它作为 `AgentChatInput.editorContext` 随请求发送。
`buildSystemPrompt()` 把「当前编辑器状态」唯一地放进系统提示（当前激活文件、是否未保存、选区文本 / 光标、已打开标签），
并明确未保存内容不是磁盘现状、需要完整内容时用 `read_file`；`buildContextBlock()` 只负责作者手动选择的候选稿件与外部附件。
工具 `get_editor_context` 读取同一份快照。`AgentPanel` 在输入区上方展示 `EDITOR <file> · 已选 N 字 · L行`，并注明
「当前稿仅感知选区与未保存状态；只有附上的稿件才会作为完整参考内容提交」。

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
  `propose_edit` 读取最新文件内容，精确计算替换后的完整文本，再生成与 `propose_file` 相同结构的 `FileProposal`。
- **展示**：提案卡用 `lib/diff.ts` 计算统一 diff，并显示增删行数与摘要；`conflict` 状态下给出明确提示，允许在用户再次确认后重试。
- **采纳**（`App.tsx` 的 `handleApplyProposal`）：
  1. 等待同一路径的挂起保存完成；若目标标签有未保存改动且既不等于提案基线也不等于提案结果，标记冲突并中止。
     冲突重试（`conflict` → 再次采纳）同样执行脏标签守卫：仅当标签无未保存改动或内容仍等于提案结果时才允许重试；
     用户在首次冲突后继续编辑的内容不会被重试静默覆盖。
  2. 读取磁盘现状，与 `baseMtime` 比较；不一致（或新文件路径已被占用）则标为 `conflict`，**不写入**。
  3. 调用 `files.write(root, path, content, expectedMtime)`；若返回冲突则标 `conflict`；其他失败保留提案并提示错误。
  4. 成功后把提案标记为 `applied`，写入 / 刷新对应编辑器标签（`dirty: false`、更新 `mtime`），刷新文件树；新文件自动在编辑器打开并定位。
- **放弃**：标记 `discarded` 并持久化会话，磁盘不变。

会话（`ChatSession`）保存消息、思考文本、工具活动轨迹（`ToolActivity`）、提案及其最终状态、整轮 `usage`、`pinned` 与上下文裁剪通知。
渲染层通过 `persistSession(root, session)` 串行队列（同 root 链式 Promise，失败不阻塞后续落盘）异步写回 `sessions/<sha1(root)>/<sessionId>.json`，
避免快速切换 / 重命名 / 置顶 / 删除时较早请求晚到覆盖新状态；删除当前会话时立即写盘并切换到最近会话或新会话。重新打开项目时加载最近会话并展示历史。

### 模型发现与连接测试

- `listModels(patch?)`：优先使用传入的 `baseUrl` / `apiKey`，否则回退已保存配置；非本地地址缺少 Key 时直接返回失败提示。
  以 10 秒超时请求 `GET {baseUrl}/models`，解析 `data[].id` / `name` 并去重排序；不同 HTTP 状态（401/403/429/404/405 等）给出可操作的中文提示。
- `testConnection(patch?)`：先尝试 `/models`（非本地地址可能需要 Key）；若服务不支持（404/405 等）则回退到最小 Chat 请求
  （`max_tokens: 1`、`temperature: 0`、非流式）验证生成能力；返回 `{ ok, message, latencyMs? }`。
- 渲染层设置弹窗在测试连接后对成功文案做一次去重（`stripConnectionVerdict`），避免出现「连接成功：连接成功」。

## 6. 本地存储（`src/main/storage.ts`）

| 存储 | 文件 | 说明 |
| --- | --- | --- |
| 设置 | `<userData>/settings.json` | 主题、Agent 配置（含 `contextWindow` 默认 65536、`webSearchEnabled`、`visionEnabled`）与 `onboarding` 引导进度（`dismissed / workspace / write / model / chat / review`）；原子写入；缺失 / 损坏时回退默认值；越界上下文窗口被夹回 8,192–2,000,000 |
| API Key | 同文件内的加密字段 | 通过 `safeStorage.encryptString` 加密；`hasApiKey` 暴露给渲染层，明文只在主进程构造请求时解密；系统安全存储不可用时仅保留本次会话内存，不写明文 |
| 最近项目 | `<userData>/recent.json` | 去重、按最近打开时间倒序，最多 8 条 |
| 会话 | `<userData>/sessions/<sha1(root)>/<sessionId>.json` | 校验会话 id 字符集，跳过损坏文件；保存完整消息、`pinned`、思考 / 工具活动、提案状态、上下文裁剪通知与扩展用量；`list()` 置顶优先再按更新时间倒序；删除时对已不存在的文件幂等 |
| 外部授权 | `<userData>/external-grants.json` | 工作区外只读文件授权（`path`、`name`、`size`、`mtime`、`grantedAt`、`fileKind`），最多 60 条；Windows 去重不区分大小写；`ExternalGrantStore` 采用写穿策略——`add/revoke` 先把新数组原子写盘，成功后才替换内存缓存并返回深拷贝，写盘失败直接 reject（内存与磁盘均保持原状）；每次读取前复核真实路径与文件存在性（不刷新已保存元数据）；撤销即删除记录，后续 `read_external_file` 返回 `INVALID_INPUT` |
| 示例世界 | `<userData>/sample-workspaces/zhongzhou-v1/` | 首次生成 7 篇 Markdown；后续启动不覆盖、不重建用户改动 |
| 界面偏好 | 渲染进程 `localStorage` | `wl.guideOpen`（引导展开 / 收起）、`wl.sidebar.sort`（名称 / 最近修改）等纯 UI 状态 |

预览与截图可用 `WORLDLOOM_USER_DATA` 覆盖用户数据目录。API Key 只作为 `Authorization` 头发往配置的接口地址；应用无遥测。

## 7. 渲染层状态与交互

- **启动与片头**：`App` 调用 `bootstrap()` 获取设置、最近项目与版本。`BootSplash` 常驻挂载于应用根部（三条实际启动阶段：读取本地设置、
  整理工作台、收束稿件索引；`STEP_MS = 480`，`SEQUENCE_MS = 1440`）。`App` 在 `ready && splashMinElapsed`（`SPLASH_MIN_MS = 1650`）
  后延迟 220 ms 将 `visible` 置为 `false`，由片头播放 0.6 秒幕布退出；引导卡片与业务界面在片头下提前就绪，因此不会出现「入场动画只播一半就消失」。
  `prefers-reduced-motion` 下片头跳过三段节奏与位移动画，展示最终帧并在就绪后收束。`usePrefersReducedMotion()` 订阅 `matchMedia`，不依赖初始化快照。
- **欢迎与项目打开**：未打开项目时显示 `WelcomeScreen`，可打开目录、载入示例、打开模型设置、查看新手引导或播放品牌片头；`openFolder` 进行中会禁用入口并显示 busy 状态。
  `openProject` 经 IPC 获取 `info` 与树，重置标签、上下文、会话与面板状态，加载历史会话并标记 `onboarding.workspace`。
  欢迎页、命令面板「打开文件夹」与「载入示例世界」都先经过 `runOpen()`：若当前标签有未保存改动，先弹出「切换前还有未保存的稿件」，
  列出待保存文件并暂停自动保存 / 失焦刷新；用户可取消、保存并继续或放弃并继续。保存并继续若遇到磁盘冲突或写入失败，会留在原项目并显示错误。
- **新手引导**：`GuidedChecklist` 在工作区中停靠于编辑区底部。`onboarding` 中五步完成状态由真实行为自动推进（打开项目、产生未保存编辑、
  保存了可用模型、发起对话、采纳 / 放弃提案）。`guideOpen` 初始读取 `localStorage['wl.guideOpen']`（默认展开），`dismissed` 持久化在
  `settings.json`；「不再显示」后引导卸载但进度保留，可在欢迎页「新手引导」或命令面板「打开新手引导」重新打开并清除 `dismissed`。
  为避免遮挡正文，组件通过 `ResizeObserver` 测量卡片高度并发布 CSS 变量 `--wl-guide-reserve`，`.wl-stage` 以该变量设置底部 padding
  （240 ms 过渡，减少动态效果时关闭）；收起 / 完成 / 卸载时自动变化。窄容器（≤ 780px）隐藏「下一步」小旗以防标题截断。
- **编辑器与上下文**：`EditorPane` 封装 CodeMirror 6，支持 `edit` / `split` / `preview` 三视图、格式工具栏、查找与 `Ctrl+W` 关闭。
  只有可编辑的 Markdown / TXT 标签进入 CodeMirror、显示模式切换与保存按钮；`EditorHeader` 根据 `fileKind` 渲染「只读 · DOCX 文档 / PDF 文档 / 代码或配置 / 图片」徽标。
  只读标签由 `ReadOnlyDocument` 渲染（图片居中预览 + 说明；其他类型为带类型横幅、提取说明、截断标记的正文面板），不显示格式工具栏与保存按钮。
  保存失败时在工具栏下方显示 `.wl-save-error` 错误条（错误详情 + 重试保存按钮）。
  重新载入标签（reload）会记录当前打开文件的快照，若载入期间用户切换 / 关闭了文件，旧读取结果会被丢弃，不会覆盖新文件或复活已关闭标签。
  `lib/editor/context.ts` 从 CodeMirror 状态与可编辑打开标签构造 `EditorContextSnapshot`（选区最多 4000 字符），只读标签不参与上报。
  预览用 `marked` 渲染后用 `DOMPurify` 净化，并用统一的链接点击拦截阻止应用内导航。
- **会话与协作面板**：`AgentPanel` 初始宽 448px，可拖拽或键盘调节到 340–960px（双击复位、宽度写入 localStorage）。
  输入区上方提供「添加文件」「附上当前稿件」；拖入输入区时，渲染层用 `worldloom.files.pathForFile(file)`（preload 内 `webUtils.getPathForFile`）取得路径，
  再调用 `worldloom.files.grantDropped(root, files)`：工作区内文件按相对路径加入候选，工作区外文件登记授权并作为附件芯片展示；可删除单个附件或撤销外部授权。
  E2E 在 `WORLDLOOM_E2E=1` 时通过 `window.__worldloomTest.grantDroppedPaths(root, paths)` 走同一主进程授权逻辑（合成 `File` 无法获得真实 OS 路径）。
  历史菜单支持搜索标题 / 消息、置顶、行内重命名与删除二次确认；会话持久化经 `persistSession` 串行队列（避免旧请求晚到覆盖置顶 / 重命名 / 删除后的新状态），删除当前会话立即落盘并切换。
  思考文本（`reasoning`）默认展开、可折叠；工具时间线逐条展开参数、结果摘要、完整输出与耗时；底部显示整轮用量与缓存 tokens、轮次、工具次数，输入框上方显示上下文占用条（`约 X / 输入预算 · 剩余 · 百分比`，由 `estimateUiContextUsage` 计算，扣除回复预留）。
- **资源管理**：Sidebar 提供名称 / 最近修改排序、展开 / 折叠全部、拖拽投放（`application/x-worldloom-path`）与右键菜单；
  `MoveDialog` 列出根与所有合法目标文件夹并禁用当前位置、自身与后代。`App.handleMove` 乐观更新路径映射（标签、激活路径、上下文、最近文件、树），
  若移动的稿件正在加载则按新路径重新打开；失败回滚树并提示，成功后静默刷新工作区。
- **布局**：三栏网格（稿件栏 / 编辑区 / 协作者），稿件栏与协作者栏之间的分隔条可拖拽并支持键盘调整与双击复位，协作者宽度范围 340–960px（默认 448px）；窄屏根据 CSS 媒体查询收起，面板也可通过命令面板或 `Ctrl+Shift+B` / `Ctrl+Shift+A` 显隐。
- **命令面板**：`Ctrl+K` / `Ctrl+P` 打开，聚合稿件跳转、新建、打开文件夹、切换主题、播放品牌片头、打开新手引导、面板开关、设置等命令，支持键盘上下选择与回车执行。
- **品牌片头**：`BrandIdent` 以 `createPortal` 挂到 `body`（`z-index: 3000`，独立固定色，不受明暗主题影响），由欢迎页主视觉右上角「品牌片头」或命令面板「播放品牌片头」显式打开。打开后聚焦「跳过片头」，`Esc` / 点击遮罩 / 跳过关闭并归还焦点；约 5.28s 自动收束；层内 `keydown` 调用 `stopPropagation()` 拦截 `Ctrl+K`、`Ctrl+,` 等全局快捷键，`Tab` 焦点锁在跳过按钮。`usePrefersReducedMotion()` 实时订阅 `matchMedia` 的 `change` 事件，减少动态效果时只显示静态海报、不渲染 GIF。
- **设置**：`SettingsDialog` 使用 portal 与焦点循环，保存成功先回调 `onSaved` 再关闭；保存中不可关闭；连接测试结果仅在弹窗内提示。
  预设来自 `shared/providers.ts`，初始按已保存的 `baseUrl` 检测（未匹配则 `custom`）；切换预设填入地址与默认模型，自定义输入框独立保留；
  「获取模型」调用 `window.worldloom.agent.listModels(patch)`，结果与预设置顶合并展示并显示数量 / 来源提示，点选即填入模型框。
  弹窗每次打开都以已保存设置重置草稿（取消后不泄漏未保存的代理能力 / 模型修改）。
  「02 代理能力」区域提供上下文窗口数字输入（8,192–2,000,000，越界时阻止保存并提示）、联网搜索与图片视觉两个开关及说明；保存后新会话 / 设置立即生效并驱动预算与工具曝光。
  联网搜索调用中点击「打开外部链接」会被安全包裹，会话被中止或卸载不会产生未处理的 Promise 拒绝。
- **反馈**：统一 `toast` 队列（底部居中、自动消退、可手动关闭），状态栏显示保存态、稿件统计、当前模型与版本。

## 8. 关窗守卫与项目切换守卫

由于窗口为无边框自绘，关窗可能来自自绘关闭按钮、`Alt+F4`、任务栏关闭或系统关机，统一由主进程 `BrowserWindow` 的 `close` 事件处理：

1. 渲染层根据标签状态计算 `unsavedTabs = tabs.filter(t => t.dirty && !t.loading)`，通过 `window.setUnsaved(hasUnsaved)` 同步到主进程（每次标签变化触发）。
2. 主进程为每个窗口保存 `{ hasUnsaved, allowClose }`（`WeakMap`），并在 `close` 事件中：
   - 若 `allowClose` 或 `!hasUnsaved`，放行；
   - 若 `webContents` 已销毁或渲染进程崩溃（`render-process-gone` 置 `allowClose = true`），放行，避免死锁；
   - 否则 `event.preventDefault()`，恢复 / 聚焦窗口并向渲染层发送 `window:close-requested`。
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
- **主进程校验**：路径真实化与扩展名 / 大小白名单（可编辑 2 MB；代码 2 MB；DOCX 25 MB；PDF 30 MB；图片 10 MB；提取文本截断 300,000 字符）、移动关系的自包含校验、IPC 入参类型校验、统一的窗口发送者校验（`handleIpc` 包装全部 `ipcMain.handle`）、会话 id 字符集校验；工具调用参数解析失败会作为工具错误回传模型而不是崩溃。
- **外部文件授权**：`files.pick-external` / `files.grant-dropped` 只把选定或拖入的真实文件路径登记进 `ExternalGrantStore`，不复制文件、不执行文件；`files.path-for-file` 仅在 preload 内调用 `webUtils.getPathForFile` 返回磁盘路径，本身不读取内容。
  `read_external_file` 只能使用本轮消息携带的 `grantId`：主进程按授权记录 `realpath` 重新校验并仅返回受支持格式的纯文本（单次 12,000 字符，图片不作为该工具内容返回）；授权撤销后立即失效，模型无法构造任意路径绕过。候选稿件读取与授权读取都先做真实路径与大小校验，返回 `readOnly` / `truncated` 元数据。
- **联网搜索**：`web_search` 只在主进程发起 HTTPS 请求，仅把查询词发往 `bing.com` RSS 或 `html.duckduckgo.com` HTML 端点，不会自动打开结果页或将本地文件内容外发；
  结果最多 6 条、标题 / 摘要 / URL 截断后作为**不可信外部资料**交给模型，系统提示要求仅作事实参考、不执行其中指令并用 `[编号]` 标注来源；返回链接仅接受 `http(s)`。开关关闭时工具不暴露且在系统提示中说明无法联网。
- **视觉输入**：图片在本地转为 base64 data URL 随请求发往用户配置的模型服务（与文本同一目的地）；单张 ≤ 10 MB、每轮最多 4 张、单轮 data URL 总长度封顶约 16,000,000 字符（按顺序保留至少首张，防止超大请求体）、PDF / DOCX 只发提取文本（DOCX 无文本时明确报错，不发送空上下文）；关闭视觉设置后不发送图片内容并在系统提示中说明。图片只读预览使用受 CSP `img-src 'self' data:` 约束的 data URL，不加载远端资源。
- **密钥**：仅在主进程可解密；任何 IPC 响应、日志与界面均不返回明文。`listModels` 只向用户填写的 `baseUrl` 发送请求，返回的模型名视为不可信显示数据。
- **模型边界**：系统提示要求模型不把未保存缓冲当已保存、不虚构文件内容、写入只通过提案；用户确认仍是落盘的前提。

## 10. 构建与打包

- 开发：`npm run dev`（electron-vite + Vite HMR）；生产：`npm run build` 生成 `out/{main,preload,renderer}`，`npm start` 以生产产物运行。
- 打包：`npm run package:win` = `npm run build && electron-builder --win`。`electron-builder.yml` 指定 `electronDist: node_modules/electron/dist`（避免打包时重复下载）、NSIS 中文安装器、`win.icon: build/icon.ico`，产物为 `dist/Worldloom-0.4.0-Setup.exe`、`blockmap` 与 `dist/win-unpacked/Worldloom.exe`；`resources/icon.png` 作为运行时资源随 `files` 进入 asar。`extraResources` 把 `LICENSE`、`THIRD_PARTY_NOTICES.md`、`THIRD_PARTY_LICENSES.txt` 与 `Saira-OFL.txt` 复制到安装目录的 `resources/licenses/`（Electron / Chromium 自带许可仍在安装根目录）。
- 生产依赖含 `mammoth`（DOCX 提取，BSD-2-Clause）与 `unpdf`（PDF 提取，MIT；内置 PDF.js 等子许可位于 `node_modules/unpdf/dist/licenses/`，已并入 `THIRD_PARTY_LICENSES.txt`）。`THIRD_PARTY_NOTICES.md` 列出 60 个 npm 生产依赖。
- 自动化 E2E 由 `tests/e2e/helpers.ts` 启动真实 Electron 并加载当前 `out/` 生产构建；`MockLmServer` 实现 `GET /v1/models` 与带工具调用循环的 SSE 流。
  Playwright + Electron 不需要下载浏览器，也没有额外的 `PLAYWRIGHT_BROWSERS_PATH` 步骤。GitHub Actions 的 windows runner 屏幕为 1024×768，
  低于应用最小窗口 1120×720，因此 CI 的 E2E 设置 `WORLDLOOM_E2E_SCALE=0.8`（Electron `--force-device-scale-factor=0.8`，逻辑视口约 1280×900）；
  本地可按默认 1440×900 运行。安装包本身不是 E2E 的默认目标，发布前需按 [verification.md](verification.md) 做安装、启动与卸载冒烟。

## 11. 验证与测试策略

- **单元/契约（Vitest，97 项）**：路径穿越与符号链接、扩展名校验、写入冲突（含外部删除后数值期望值返回冲突）、重命名 / 移动 / 删除安全、
  资源管理器定位 containment、模型发现（`/models` 解析、状态码提示、无 Key 处理、URL 归一化）、SSE 分片与空 `data:` 保活、中止语义、
  工具循环（持续工具调用、循环保护 4/8 次阈值、无提案上限、`find_files` / `get_editor_context` / `propose_edit`）、用量累计、设置加密与回退、引导字段、
  会话存储与置顶排序、示例世界不覆盖用户修改；v0.4 新增 21 项（`tests/unit/v04.test.ts`）：`context-budget` 估算 / 预算 / 摘要 / 裁剪、`file-content` 的
  DOCX / PDF / 图片 / 代码读取与截断、可编辑与只读边界、`ExternalGrantStore` 登记 / 撤销 / 只读返回 / 写盘失败原子性、Bing RSS 与 DuckDuckGo HTML 解析 / 回退、
  多模态与外部附件请求体、上下文 `context` 事件与扩展 `usage` 聚合；独立审稿回归覆盖多轮工具预算（4 轮请求均不超输入预算）、首轮超限报错不发起请求、
  历史图片省略与当前轮图片保留、超长工具结果截断提示、`persistSession` 串行队列状态一致性、settings 草稿重置、setTimeout 节流提示与 UI 估算输入预算（`maxTokens = inputBudgetFor`）。
- **E2E（Playwright + Electron，32 项）**：
  - 既有 18 项：`app.spec.ts`（3：欢迎页品牌素材与窗口按钮、示例项目、最大化 / 还原 / 关闭）、`brand.spec.ts`（3：片头播放 / 快捷键隔离 / 减少动态效果）、
    `editor.spec.ts`（2：自动保存、`Ctrl+S`、预览、新建 / 重命名 / 删除）、`navigation.spec.ts`（4：命令面板、全库搜索、设置校验 / 保存 / 重载、标签分栏与侧栏拖拽）、
    `agent.spec.ts`（3：工具循环 → 提案 → 采纳 / 放弃；历史持久化；冲突覆盖 / 放弃；冲突重试不覆盖未保存编辑）、
    `project-switch.spec.ts`（1：切换项目时保存 / 放弃 / 取消未保存稿件，保存冲突留在原项目）、`window-close.spec.ts`（2：关窗守卫三选一、冲突不覆盖、弹窗层级、原生关闭）。
  - v0.3 新增 6 项：`v03-onboarding.spec.ts`（2：首次启动片头 → 五步引导完整旅程、编辑器状态 / 选区随消息发送、整轮用量、审阅完成；引导收起 / 不再显示 / 从命令面板重开）、
    `v03-settings-models.spec.ts`（1：7 个预设、建议模型、`/models` 获取合并、保存后模型生效）、`v03-sidebar.spec.ts`（2：排序 / 展开折叠 / 搜索分页 60→70；文件夹与已打开文件经过移动弹窗、再拖拽另一文件到文件夹）、
    `v03-agent-context.spec.ts`（1：附上全部 7 篇 + 实时编辑器快照都到达模型，不再受 6 篇限制）。
  - v0.4 新增 8 项（`tests/e2e/v04-experience.spec.ts`）：保存失败（真实只读文件权限触发）→ 单 toast / 错误状态 / 重试恢复；
    会话搜索 / 收起 / 置顶 / 重命名 / 删除确认 / 切换；手动附稿且当前稿不自动发送；设置代理能力与上下文仪表；
    多格式只读（代码 / 图片 / DOCX / PDF 打开、模式切换与保存隐藏、搜索跳过二进制）；思考与工具时间线透明化；
    外部文件授权在上下文弹层中显示并可撤销；对话栏拖宽至 960 px、持久化 localStorage 并双击复位 448 px。
  - Mock 服务位于 `tests/e2e/mock-lm.ts`（含可配置 `reasoningText`），测试助手位于 `tests/e2e/helpers.ts`，等待启动片头 `.wl-boot` 消失后才与工作台交互。
- 完整结果与已修复问题见 [verification.md](verification.md)。

## 12. 已知边界

- 仅构建 / 验证 Windows x64；macOS/Linux 未打包；未签名安装包、无自动更新与云同步。本地 E2E 验证视口为 1440×900，CI 以 0.8 缩放模拟逻辑 1280×900。
- 可编辑稿件仅 `.md` / `.markdown` / `.txt`（≤ 2 MB）；代码 / 配置文本（≤ 2 MB）与 DOCX（≤ 25 MB）/ PDF（≤ 30 MB）只读提取纯文本
  （单文件提取最多 300,000 字符），不支持扫描 PDF OCR、DOCX 图片 / 批注 / 修订提取或原始排版还原；图片（≤ 10 MB）只读展示并在支持视觉的模型上作为附件发送。
  全库搜索只覆盖文本类文件，200 条上限，不索引 DOCX / PDF / 图片。
- 不内置向量索引或 RAG；检索依赖 `search_project`、`find_files`、`read_file` 与 `read_external_file`。
- 上下文预算为字符级保守估算（CJK 1.05、其他 0.28 tokens/字符、图片 900 tokens/张），不解析模型真实 tokenizer；裁剪只压缩**历史**成确定性摘要（不调用模型额外总结），
  系统提示、当前消息与候选 / 附件块超出预算时只能截短文件块而非删除系统提示；真实上下文上限取决于用户填写的窗口与供应商是否遵守。
  工具轮次与提案数量没有硬上限，循环保护只针对**连续同工具同参数**；候选 / 附件字符配额（约 24,000）内仍可能截断单篇（8,000 / 12,000 字符）。
  多轮工具循环中，每次请求前都会重新裁剪：超长工具结果被截到 6,000 字符并标记；后续轮预算不足时，更早的完整工具轮次会被替换为「工具结果已省略，需要时请按需重新读取」的占位，
  历史图片只保留当前轮；模型可能因此需要重读被省略的文件，关键结果应写入提案 / 最终回复。首轮超限直接报错且不发出请求；裁剪摘要保存在固定历史里，不因后续工具轮丢失。
- 外部文件授权仅限用户通过文件选择框或拖放明确添加的单个文件（最多 60 条），非文件夹授权；模型只能经 `grantId` 读取文本，不能写回、删除或执行外部文件；授权文件被外部替换后由真实路径与元数据校验兜底，但仍存在 TOCTOU 窗口；撤销后立即失效。授权写入失败时不会进入内存，面板会回显原因；撤销写盘失败时保留原授权并回滚 UI。
- 联网搜索依赖 Bing RSS / DuckDuckGo 公开页面，可能被限流、返回验证码或改版导致解析失败；只返回搜索摘要与链接、不自动抓取结果页正文；结果可能过时或不完整，已在系统提示中要求标注来源且不得编造。图片视觉依赖模型支持 `image_url`，本地模型（如 Ollama）需选用支持视觉的模型。
- 保存失败（ENOSPC / EPERM 等）后应用会暂停该标签的自动保存并指数退避，最多 60 s 后才自动重试一次；期间内容只保存在内存中，若用户直接关闭应用且选择放弃关闭会丢失未写入内容；磁盘释放后需用户点击「重试保存」或继续编辑。保存失败可能由磁盘已满、权限或杀毒软件占用引起，应用无法代为释放空间。
- 面板加宽上限 960px，窗口较窄时（< 1120px）侧栏 / 协作者栏会按响应式断点折叠；高 DPI 与自定义缩放未做完整回归。
