# 验证记录

> 版本：**0.4.0** · 平台：Windows 11 x64 · 验证日期：2026-12-29
> 本文件记录 v0.4.0 的实际测试、打包、安装、独立审阅与发布准备结果。所有命令都在源工程根目录执行；截图与安装器哈希来自本次实际产物，而不是预期值。

## 1. 验证环境

| 项目 | 值 |
| --- | --- |
| Node.js / npm | v24.11.1 / 11.6.2 |
| Electron | 39.8.10 |
| 构建链 | electron-vite 5 + Vite 7.3.8 + TypeScript 5.9 |
| 单测 / E2E | Vitest 4 + Playwright 1.60（真实 Electron 窗口） |
| 本地屏幕 | 2560×1392（应用窗口 1440×900） |
| CI 视口模拟 | `WORLDLOOM_E2E_SCALE=0.8`（逻辑视口约 1280×900，等同 1024×768 runner 的可用空间） |
| 图片 / 文档解析 | 浏览器预览 + mammoth（DOCX 文本提取）+ unpdf（PDF 文本提取） |

> GitHub Actions 的 Windows runner 屏幕为 1024×768，小于应用最小窗口（1120×720）。若按物理窗口运行，欢迎插画、引导浮层与分栏按钮会切换到窄屏形态，导致 UI 断言不稳定。CI 用 `--force-device-scale-factor=0.8` 在真实 Electron 中复现 1280×900 逻辑视口，未修改应用本身。

## 2. 自动化结果总览

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（node + web 两套 tsconfig，0 错误） |
| `npm test`（Vitest） | **97 / 97 通过**：`backend.test.ts` 76 + `v04.test.ts` 21 |
| `npm run build` | 通过，2069 个模块，主/预加载/渲染三端产物完整 |
| `npm run test:e2e` | **32 / 32 通过**（约 3.3 分钟，单 worker） |
| 打包安装版冒烟 | **通过**（独立安装目录启动，保存关窗、只读 DOCX、代理设置、工具/思考/用量 UI、许可文件） |
| 真实界面截图 | **21 张** 1440×900，位于 `docs/screenshots/`，截图脚本 0 错误 |
| `npm audit --omit=dev` | 0 个已知漏洞（仅生产依赖；开发工具链不在冒烟范围） |
| NSIS 静默安装 / 卸载 | 安装退出码 0；卸载退出码 0，安装目录已清理 |

## 3. 单元与集成测试（97 项）

### 3.1 后端与持久化（`tests/unit/backend.test.ts`，76 项）

覆盖：工作区读写原子性（`writeFileAtomic` + fsync 重命名）、冲突检测（expectedMtime）、路径穿越与保留名、Markdown/TXT 之外的只读保护、符号链接与 junction 越界、会话存取与清理（pinned 排序/删除清理）、设置加密与迁移、提案合并（新建/覆盖/冲突/多文件/路径校验）、Mock OpenAI 流式解析、工具循环守卫（第 4 次提示、第 8 次中止）、GitHub CI 8.3 短路径兼容（`.native` realpath）、会话 pinned 字段、外部授权持久化等。

其中 v0.4 重构后新增/更新的断言：
- session 写入保留 `pinned: true`，列表置顶排序；删除活跃会话后的回退由 E2E 覆盖。
- `writeFileAtomic` 在 `ENOSPC` / `EPERM` 时返回错误码，渲染层据此进入失败态而不是重试风暴。

### 3.2 v0.4 新增能力（`tests/unit/v04.test.ts`，21 项）

- **上下文预算**：`estimateTokens`（含中文权重）、`fitTextToTokens` 保头尾、`fitMessagesToBudget` 首轮摘要钳制（保留 system/最近轮次/工具配对）、`inputBudgetFor` 与 `clampContextWindow`（8192–2,000,000，默认 65536）。
- **多格式读取**：`.docx` 真实生成文件经 mammoth 提取正文；`.pdf` 由 unpdf 提取文本；PNG 图片返回 `dataUrl` 与元数据（≤10MB）；代码/配置文本只读；超长文本截断并带 `truncated` 标记；拒绝不支持的类型与超限文件。DOCX 无文字时抛出明确 `UNSUPPORTED_TYPE` 错误。
- **外部文件授权**：`ExternalGrantStore` 持久化、跨工作区 `grantDroppedFiles`（工作区相对路径 vs 外部授权附件）、`readExternalGrant`（仅按 grantId 读取、缺失/变更/撤销报错、只读标记）、revoke 后立即失效、写入失败回滚不污染内存缓存。
- **联网搜索**：DuckDuckGo HTML 解析、Bing RSS 解析、无结果与网络失败降级；固定官方端点（不接受任意 URL），结果作为不可信外部资料标注来源。
- **附件与视觉**：`sanitizeAttachments` 校验 grantId 与数量/大小；`buildUserContent` 把已授权图片转为 `image_url` 内容块，文本附件并入用户消息；非视觉模型不会收到图片块。
- **工具时间线**：`runTurn` 在工具循环内按真实累计 usage 重算预算；每次工具调用后再次裁剪；工具结果带 `durationMs/args/result`；usage 含 `cachedTokens/rounds/toolCalls/contextTokens`；每轮发送一条 `context` 预算事件。

### 3.3 修复后的回归重点

- 首轮 `fitMessagesToBudget` 不再因预留 5000 token 而误裁历史：软预算为 `max(实际消息估算, 当前预算 − 工具循环预留)`，首轮只裁超长本身。
- 每轮工具调用前都会重新预算（此前仅首轮计算，长工具循环会溢出）。
- 图片请求体增加总 dataURL 上限（16,000,000 字符），防止多张大图撑爆请求。
- 保存失败状态在单测和 E2E 中均有覆盖：失败不自动重试、单条 toast、手动重试成功。

## 4. 真实 Electron E2E（32 项）

测试规格位于 `tests/e2e/`（12 个 `*.spec.ts`，共 32 项）。每个用例启动真实 Electron 主进程/预加载/渲染，使用 `MockLmServer` 本地 OpenAI 兼容服务，不消耗真实 API Key。

| 规格 | 重点 |
| --- | --- |
| `app.spec.ts` | 启动画面 → 欢迎页 → 载入示例世界 → 打开 README；关闭守卫（保存并关闭 / 放弃并关闭）；撤销与新建、示例世界文件完整性 |
| `brand.spec.ts` | 品牌片头：显式播放、聚焦跳过、自动收束、`prefers-reduced-motion` 降级与 Esc 关闭 |
| `editor.spec.ts` | 工作区搜索高亮跳转、重命名冲突提示、冲突保存拒绝覆盖、回收站恢复、新建/重命名失败恢复 |
| `navigation.spec.ts` | 命令面板、分栏预览、预览净化（不执行脚本/危险链接）、文件树排序、移动、多标签与选区上下文 |
| `window-close.spec.ts` | 原生关窗、最小化/最大化、未保存守卫以及关闭后磁盘内容 |
| `v03-onboarding.spec.ts` | 首次启动引导五步、重启后进度保留、离线模型建议、供应商预设、侧栏排序/移动等 |
| `v04-experience.spec.ts` | v0.4 体验闭环：保存失败告警与重试恢复、会话搜索/重命名/置顶/删除、手动附稿（不自动附稿）、设置代理能力、只读 DOCX/图片预览、思考过程与工具时间线（含耗时/参数/结果展开）、会话置顶后列表顺序、对话栏宽度拖拽（960 上限与双击复位 448）、外部文件授权/撤销、跨工作区读取 |

### 4.1 v0.4 新增 E2E 用例要点

1. **保存失败不循环**：把示例 README 设为只读后输入文字。断言：顶栏状态 `保存失败 · 内容尚未写入磁盘`、错误条与 toast 均出现且 **只出现 1 条 toast**、2.5 秒后 toast 数量仍为 1、状态栏 `保存失败`、无自动重试；恢复可写后点「重试保存」成功，状态恢复已保存，磁盘内容更新。
2. **会话管理**：新建会话、历史菜单搜索过滤、行内重命名、置顶后刷新仍保留、删除有内联确认并可取消/确认；切换会话恢复其消息。
3. **手动附稿**：发送首条消息后检查请求体中仅包含手动勾选/添加的上下文，不含当前 README 自动附件；打开上下文弹层确认当前稿件为「手动添加」；通过「附上当前稿」或弹层可手动加入。
4. **代理能力设置**：在设置中看到「代理能力 / AGENT CAPABILITIES」区，可改上下文窗口（如 8192）、联网搜索/图片视觉开关，保存后重新打开保持，非法窗口值被钳制/提示，发送消息时新预算生效。
5. **多格式只读**：在工作区新建 `.py`、`.docx`（JSZip 生成真实 OOXML）、`.pdf`（最小 PDF）与复制 PNG。分别断言文件树显示、只读徽标/横幅/内容、`.wl-save-btn` 与模式切换隐藏、编辑器不可写；图片显示 `<img>` 且尺寸/提示正确。
6. **透明工作过程**：Mock 返回 `reasoning_content` 与两次工具调用，断言「思考过程 · N 字」默认展开、内容可见；工具日志 2 条、耗时/参数/结果展开，usage 显示 `↑/↓`、轮次、工具次数与上下文占比；上下文仪表显示「约 x / yk · 余 z · n%」。
7. **宽度拖拽**：拖拽分隔条到最右端断言宽度 ≤960 且接近 960；双击复位 448；刷新后保留，并校验 `aria-valuenow`。
8. **外部文件授权**：模拟附件授权后，上下文弹层「外部访问授权」区显示文件名与路径、撤销后消失且附件/草稿被清理；再次请求被拒绝，错误码为 `INVALID_INPUT`，不会读取工作区外未授权路径。
9. **独立审阅回归**：外部授权写盘失败不污染内存缓存（单测）；首次工具循环不误裁历史；多次工具循环重新预算；图片请求总量上限；`contextNotice` 以本轮生效预算计算。

> 运行环境：本地 `npm run test:e2e` 使用 1440×900 真实窗口；CI 通过 `WORLDLOOM_E2E_SCALE=0.8` 在 1024×768 runner 上保持相同逻辑视口。所有 E2E 都开启 Playwright trace（失败时保存）。

## 5. 构建与打包

### 5.1 构建产物（`out/`）

| 文件 | 体积 |
| --- | --- |
| `out/main/index.js` | 202,870 B |
| `out/preload/index.mjs` | 6,832 B |
| `out/renderer/index.html` | 482 B（0.48 kB） |
| `out/renderer/assets/index-EoE0E1Qm.css` | 209,844 B（204.93 kB） |
| `out/renderer/assets/index-DegPBKE6.js` | 2,522,108 B（2,463.0 kB） |
| `out/renderer/assets/Saira-CxmdWE-M.ttf`（可变字体子树集） | 483,700 B（472.36 kB） |

构建通过，渲染构建提示单 chunk >2000 kB 的信息性告警（属于已知性能提示，不影响功能；后续可按路由/功能做动态拆包）。

### 5.2 NSIS 安装包（`dist/`）

| 产物 | 大小 | SHA-256 |
| --- | --- | --- |
| `Worldloom-0.4.0-Setup.exe` | **112,854,879 B**（约 107.63 MiB） | `d3b7d67c504361471456546e927482c68c947ce2800761135e46cedb66e4f001` |
| `Worldloom-0.4.0-Setup.exe.blockmap` | 118,210 B | `5f29213669b44e6247ef63f1227a539bca17d01a637c01ad8c2b2ada9b37081c` |
| `SHA256SUMS.txt` | 两行（exe + blockmap） | — |

- `win-unpacked/Worldloom.exe`：210,897,408 B；`resources/app.asar`：**59,823,162 B / 5910 项**。ASAR 内已确认含 `out/main/index.js`、`out/preload/index.mjs`、`out/renderer/**`、`package.json`、生产 `node_modules`（`mammoth`、`unpdf` 等）。
- 安装包不包含源码、测试、token 或用户数据；`resources/licenses/` 随包分发 `LICENSE.txt`、`Saira-OFL.txt`、`THIRD_PARTY_LICENSES.txt`、`THIRD_PARTY_NOTICES.md`。
- 当前安装包**未做代码签名**（没有签名证书）；Windows SmartScreen 首次运行会提示「未知发布者」。发布说明与 README 已明确提示，并给出 SHA-256 供核对。
- 未配置自动更新（未上传 `latest.yml`）；`blockmap` 仅作为可选增量元数据上传。

### 5.3 安装版冒烟（非 E2E 套件内的临时用例，已删除不随仓库分发）

将安装包装到一个独立的临时安装目录（静默 `/S`，退出码 0），使用 Playwright 启动**安装后的** `Worldloom.exe`（`WORLDLOOM_INSTALLED_EXE`），实际验证：

1. 启动幕（`把散落的设定，织成可续写的世界。`）→ 自动隐藏 → 欢迎页；载入示例世界、打开 README.md、标签栏与五步引导正常显示。
2. 新建 `资料纪要.docx` 并刷新文件树，节点出现；打开后顶部名称/只读徽标为 DOCX、只读横幅显示「DOCX 文档」并含提取正文、保存按钮与模式切换隐藏（不支持编辑）。
3. 设置中指向本地 Mock，测试连接成功（`连接成功（N ms）：服务正常`），代理能力区域可见，保存成功。
4. 发送消息后 Mock 返回 reasoning + 两次工具调用 + 提案：思考过程默认展开且正文可见；工具日志 2 条；usage 行含轮次/工具次数；上下文仪表显示余量；采纳提案后 `03-人物/守夜人.md` 写入磁盘并出现在文件树。
5. 关窗前切回 README 重新输入并立即点窗口关闭：出现「还有未保存的稿件」并列出 README.md；点「保存并关闭」后进程退出；重新读取磁盘确认追加内容已持久化。
6. 页面错误与控制台错误为空；`resources/licenses/` 4 个许可文件存在。
7. 结束运行卸载程序 `/S`，退出码 0，安装目录清理干净（`UNINSTALLED_CLEAN`）。

> 首次冒烟失败仅因为测试等待过久，README 已被 1.1 s 防抖自动保存，关闭时已不脏；测试改为关窗前重新输入后通过。不是产品缺陷。

## 6. 独立审阅与整改

v0.4 开发完成后先用终审 agent 做了只读审阅（`v04-auditor`，独立上下文，不改文件），结论为「有条件通过」：**3 High / 6 Medium / 5 Low**。所有 High、Medium 与 1 项重要的 Low 均已在本次发布前修复并回归：

| 级别 | 问题（位置） | 整改与验证 |
| --- | --- | --- |
| High | `agent.ts` 首轮 tool-budget 预留把真实历史当成可裁剪摘要（8192 窗口时足以丢掉此前对话） | 软预算改为 `max(实际消息估算, 预算−预留)`；新增单测 `首次工具循环不会把真实历史误判成摘要`；全量 E2E 中上下文裁剪用例通过 |
| High | `context-budget.ts` 计量条/压缩提示使用总窗口而非输入预算，UI 以 92% 显示时实际只剩 7% 输入 | `estimateUiContextUsage` 改用 `inputBudgetFor`；`runTurn` 的 `contextNotice` 使用 `budgetTokens`；更新单测与设置页说明（8192 窗口显示预算约 6707） |
| High | 工具调用循环只在首轮预算一次，多轮工具结果会持续增长溢出 | `runTurn` 每轮工具调用前用真实累计 usage 重新 `fitMessagesToBudget`；单测覆盖「长工具结果后二次裁剪」 |
| Medium | `session.patchSettings/renameSession` 为 fire-and-forget，快速切换/重命名后旧读回写 | `App.tsx` 引入 `persistSession` 串行队列；所有保存经此入队，失败保留错误提示 |
| Medium | ExternalGrantStore 写盘失败时内存已变更 | `persist()` 先写盘、成功后才替换 `cache`；单测模拟持久化失败后验证原授权仍可读取 |
| Medium | 上下文计量条只算 text 块与图片固定 1600，未计外部文本附件、视觉图片、各轮工具记录 | `context-budget.ts` 按图片块估算 + `externalTextChars`/`imageCount`/`toolHistoryTokens` 入参；`AgentPanel` 汇总对应字段 |
| Medium | 重新加载/冲突替换时未清空白 `saveError` 且可能写入过期编辑 | `App.tsx` reload 路径先清错误字段并重置基线；替换冲突时 `handleChange` 同步重置 `expectedMtime` |
| Medium | `runTurn` 在系统提示 + 参考文件 + 历史已超过输入预算时仍继续发送，且多图 dataURL 没有总量上限 | 输入估算超过可用预算时抛出明确 `context` 错误并提示减少参考文件/调大窗口；图片在 `MAX_IMAGES_PER_TURN` 内累计 dataURL 长度，超过 16,000,000 字符时跳过后续图片（首张保留） |
| Medium | 思考/工具/用量透明性测试缺失 | 新增 `tests/e2e/v04-experience.spec.ts` 透明工作过程用例：思考默认展开、工具耗时/参数/结果、usage 轮次/工具次数 |
| Medium | DeepSeek 等兼容模型不返回 `reasoning_content` 时思考区为空 | Mock 与 E2E 显式返回并渲染 `reasoning_content`；真实模型需支持该字段，作为已知边界写入 README |
| Low（已修） | DOCX 无可提取文本时静默为空 | `file-content.ts` 抛出明确 `UNSUPPORTED_TYPE` 错误并转化为只读横幅失败提示 |
| Low | 审批路径过滤器缺部分常见扩展名 | `filesPickExternal` 过滤器并入 `READABLE_EXTENSIONS`（代码/配置/文档/图片） |
| Low | 只读标签仍上报编辑器上下文 | `EditorPane` 只对可编辑文件上报 context |
| Low | 删除活跃会话后 `activeSession` 短期悬空 | `App.tsx` 清空当前会话回退草稿态（E2E 会话删除覆盖） |
| Low | 对话栏宽度回读可能在 `onBlur` 被旧值覆盖 | 拖动中记录 ref、commit 时按存储值处理；E2E 覆盖 960 拖拽与 448 复位 |

审阅提出的非阻断建议（未在 0.4.0 实现）：全量 E2E 并发分片、Markdown chunk 拆包、纯 HTML 网页正文抽取（当前只解析 RSS/摘要，不抓正文，详见限制）。另一次更早的独立审阅（v0.3）结论附于 0.3.0 历史记录，其数据在本文件底部保留摘要。

## 7. 需求验收映射（v0.4.0）

| 需求 | 实现 | 验证 |
| --- | --- | --- |
| 修复保存错误无限循环、真实保存失败更清晰 | `App.tsx` 保存状态机：`saveError/saveErrorCode/saveAttempts/nextRetryAt`；成功复位；失败仅一条 toast、停止自动重试、手动重试；错误条与状态栏一致；只读标签禁止保存；`fs-utils` 错误码透传 | E2E 保存失败用例（只读 README：单 toast、错误条、状态一致、重试成功）；单测 `writeFileAtomic`；安装版冒烟 |
| 1. 会话管理更便捷，可删除/切换 | 历史菜单：搜索标题/正文、置顶、行内重命名（Enter 保存 / Esc 取消）、内联删除确认（取消/确认）、置顶优先排序并持久化、活跃态标识；选中会话加载消息、重命名/删除更新列表 | v04 会话管理 E2E + `v04-sessions` 截图；`SessionStore` 单测 |
| 2. 支持读取 docx、图片等主流格式 | `paths.ts` 类型表；`file-content.ts`（DOCX→mammoth、PDF→unpdf、图片→dataUrl、代码/配置只读、上限与截断说明）；只读预览组件；文件树显示所有可读文件；`.md/.markdown/.txt` 仍可编辑 | `v04.test.ts` 真实格式提取；E2E 只读格式与图片；`18/19` 截图 |
| 3. 增强 Agent：多模态、联网搜索、降低错误 | 图片附件进入 OpenAI `image_url` 内容块（视觉开关与模型能力校验）；`web_search`（Bing RSS 优先，DuckDuckGo HTML 回退，无需 Key，结果不可信标注）；`read_external_file` 仅经 grantId 读取已授权外部文件；上下文预算裁剪 | 单测 DDG/Bing 解析与降级、附件清洗、图片请求体；E2E 外部授权/撤销；透明过程用例；联网搜索需真实网络，由设置开关和 UI 控制 |
| 4. 对话体验：拖文件、跨工作区授权、加宽对话栏 | 拖放/选择外文件 → 授权后作为外部附件；工作区内文件拖入即加入上下文；权限面板列表 + 撤销；手动添加/移除附件、上下文弹层；对话栏拖拽 340–960 px、双击复位 448、宽度持久化 | v04 E2E 拖拽宽度、外部文件授权、手动附稿、会话；安装版冒烟 |
| 5. 思考显示像工具日志一样透明 | `reasoning_content → thinking` 流式展示；思考块默认展开（可手动收起，显示字数）；工具行显示耗时/状态/参数/结果并默认展开运行中或失败项；过程文本与工具日志分区 | `16-v04-transparency.png`；v04 透明过程 E2E |
| 6. 取消自动附当前文件、改手动快捷提交 | 移除自动加入 contextFiles；当前稿件仅作为光标/选区、未保存状态随系统提示发送；提供「附上当前稿」「添加文件」，上下文弹层当前稿默认可手动勾选；提示文案明确区分 | v04 手动附稿 E2E（断言请求不自动携带当前稿） |
| 7. 工具基础设施：token/剩余上下文/轮次 | 请求内 usage 延展 `cachedTokens`；每次响应后展示 `↑prompt ↓completion tokens`、轮次、工具次数、上下文占比；AgentPanel 底部上下文计量条（输入预算、余量、百分比）；每次预算压缩通过 `context` 事件显示提示 | v04 单测 `format/usage`、`estimateUiContextUsage`；透明过程 E2E；`16` 截图 |
| 8. 省 token 优化（对标 Codex/DSH 思路） | `context-budget.ts` 统一估算/裁剪（system 不动、历史保留摘要+最近轮次、工具调用/结果成对保留）；工具结果按预算截断；每轮工具循环重新预算；图片 dataURL 总量上限；上下文窗口可配（8192–2,000,000）；手动选择参考稿而非全量注入 | 97 项单测中的预算矩阵；H1/H2/H3 回归；E2E 预算设置与计量 |

## 8. 已知边界（真实限制）

- **仅 Windows x64 打包**；无代码签名、无自动更新、无多端同步；安装器首次运行有 SmartScreen 未知发布者提示。
- **DOCX/PDF 仅提取纯文本**，不保留排版/表格/图片；扫描版 PDF 无 OCR，会报「没有可提取的文字」；DOCX 为空/仅图片时同样明确报错。DOCX/PDF/图片/代码为只读预览，不能编辑或保存；可读上限分别为 DOCX 25MB、PDF 30MB、图片 10MB、文本类 2MB；提取文本截断上限 300,000 字符（并带提示）。
- **视觉能力取决于模型**：只有模型支持 OpenAI `image_url` 内容块且设置开启「图片视觉」时才会发送图片；本地 Mock 仅用于回归。未做图像 OCR 或图片内容理解兜底。
- **联网搜索只解析公开摘要/RSS**：固定使用 Bing RSS（优先）与 DuckDuckGo HTML（回退）；不抓取任意 URL 正文，因此不是完整网页浏览。搜索可能受网络/地区/服务限流影响而返回空结果，工具会显式返回失败提示而不编造。联网搜索可在设置关闭。
- **跨工作区访问最小权限**：只能读取用户通过文件选择器/拖放显式授权的外部文件（按 grantId，仅该文件、只读），无目录通配授权；外部文件被移动/删除/撤销授权后立即失效。工作区内路径仍受路径穿越与符号链接检查保护。
- **Token 估算为启发式（字符/4 强制中文权重）**，不是各模型真实分词器；实际占用可能略有出入。上下文窗口是用户配置值（默认 65536），不自动探测模型真实上限。首轮历史压缩成摘要会损失被裁轮次的细节；后续轮次可反复裁剪；工具调用/结果对、system 提示与最近轮次不拆。提示缓存（provider 侧）未单独优化，不保证复用。
- **思考过程依赖 provider 返回 `reasoning_content` 字段**；不返回该字段的模型仅显示工具与正文，不会伪造思考。工具参数/结果展开有长度截断（单工具结果上限 5000 字符，runTurn 二次截断），超长输出会显示截断提示。
- **无助手编辑/重发消息、无导出会话、无全文会话搜索索引**；会话存在本地 `%APPDATA%/worldloom-desktop/sessions/<工作区哈希>/<id>.json`，不加密（API Key 仍通过系统安全存储加密）。
- **对话栏宽度** 340–960 CSS px，窗口内不溢出；极窄物理窗口（<1120×720）不在产品支持范围，欢迎页装饰、引导浮层和对话栏会自适应但可能遮挡部分内容。
- **应用数据目录**：`%APPDATA%/worldloom-desktop`；工作区文件是普通 Markdown/TXT/代码等原生文件，无私有格式。回收站为工作区内 `.wl-trash/`，可在资源管理器手动清理。
- **体积**：渲染单包约 2.5 MB（含 CodeMirror、marked、DOMPurify 等），暂未按需拆包；生产依赖 60 个，第三方许可见 `THIRD_PARTY_LICENSES.txt`（174 KB，含 Saira OFL 与 unpdf 内嵌 pdfjs 许可）。

## 9. 复现命令

```powershell
# 安装依赖
npm ci --ignore-scripts

# 类型检查 + 单元/集成测试（97 项）
npm run typecheck
npm test

# 构建（electron-vite：out/）
npm run build

# 真实 Electron E2E（32 项；本地 1440×900 窗口）
npm run test:e2e

# 或模拟 GitHub runner（1024×768）的逻辑视口
$env:WORLDLOOM_E2E_SCALE = '0.8'
npm run test:e2e

# 重拍全部 21 张截图（需先 build）
npm run capture:screenshots

# 打包 NSIS 安装包（输出 dist/Worldloom-0.4.0-Setup.exe）
npm run package:win

# 生成/更新许可文件（发布前）
node scripts/generate-licenses.mjs

# 校对安装器校验和
Get-FileHash dist\Worldloom-0.4.0-Setup.exe -Algorithm SHA256
Get-FileHash dist\Worldloom-0.4.0-Setup.exe.blockmap -Algorithm SHA256
```

安装版冒烟（可选）：用 `WORLDLOOM_INSTALLED_EXE` 指向安装后的 `Worldloom.exe` 启动 Playwright 用例（参考 v0.3 历史记录方法）；本次的临时用例已按约定删除，不随源码仓库分发。

## 10. 独立干净副本复核与发布状态

- 发布前把源工程同步到一个不含 `node_modules`、`out`、`dist`、`.tmp`、`test-results`、`playwright-report`、`Worldloom-private`、`docs/endfield-ui-skill` 的干净 GitHub 上传目录（旧版 main 为 v0.3.0 的 `00a10f9`）。镜像使用 robocopy 排除临时/忽略项，仅同步应分发的源码、测试、文档、截图与配置。
- **干净副本复核（2026-12-29 05:26）**：在无 `node_modules`、`out`、`dist` 的副本中执行 `npm ci --ignore-scripts --no-audit --no-fund`（468 packages，18 s）→ `npm run typecheck` 通过 → `npm test` **97 / 97 通过**（2 文件，1.14 s）→ `npm run build` 通过（2069 modules，3.30 s）。产物与开发目录逐字节同名同 hash：`index-EoE0E1Qm.css` 209.84 kB、`index-DegPBKE6.js` 2,522.11 kB、`Saira-CxmdWE-M.ttf` 483.70 kB。证明仅凭 `package-lock.json` 即可复现本次发布构建，不依赖遗留 `node_modules` 或本地缓存。
- GitHub Actions CI、Release v0.4.0 与公开资产校验：已全部通过，实际提交、CI run、Release URL 与公开下载实测见下方「发布后记录」。

### 发布后记录

- **提交与标签**：上传仓库 `main` 上先提交 `16b3cbe`（`chore: release Worldloom v0.4.0`，63 个文件变更），随后提交 `65c5d50`（`test: normalize 8.3 short temp paths in external grant E2E`）；注解标签 `v0.4.0` 指向 `65c5d50`。复核时工作区干净，共 233 个跟踪文件，无 `node_modules` / `out` / `dist` / `.tmp` / 报告目录 / 私有原型 / 参考 skill 混入。
- **GitHub Actions**：
  - 首次运行 `52389110746`（`16b3cbe`）在 `Electron end-to-end tests` 失败 1 / 32：外部权限用例期望的临时路径是 runner 的 8.3 短路径 `C:\Users\RUNNER~1\...`，而界面显示规范化后的 `C:\Users\runneradmin\...`。这是测试断言的环境差异，不是产品缺陷。
  - 修复：该用例改用 `fs.realpathSync.native(file)` 得到与界面一致的规范路径（`65c5d50`）；本地单项复测通过。
  - 重跑运行 **`52390127042`**（`65c5d50`）：**success**，约 4 分 30 秒；typecheck、97 项 Vitest、构建与 `WORLDLOOM_E2E_SCALE=0.8` 下 32 项真实 Electron E2E 全部通过（仅 GitHub 的 Node.js 20 actions 弃用提示，无失败步骤）。
- **GitHub Release v0.4.0**：已于 2026-12-28T21:37:55Z（北京时间 2026-12-29 05:37:55）发布为 **Latest**（`isDraft=false`、`isPrerelease=false`），地址 <https://github.com/Liyang-227/worldloom-desktop/releases/tag/v0.4.0>。附件三件与本地一致：

  | 附件 | 大小 | GitHub 计算的 sha256 |
  | --- | --- | --- |
  | `Worldloom-0.4.0-Setup.exe` | 112,854,879 B | `d3b7d67c504361471456546e927482c68c947ce2800761135e46cedb66e4f001` |
  | `Worldloom-0.4.0-Setup.exe.blockmap` | 118,210 B | `5f29213669b44e6247ef63f1227a539bca17d01a637c01ad8c2b2ada9b37081c` |
  | `SHA256SUMS.txt` | 195 B | `901c86dd17e8cd9b8994c9c90e8a8e6b165782047a7576d8f2793f238accb176` |

- **公开下载实测**（未登录、直连）：`.../releases/download/v0.4.0/SHA256SUMS.txt` 返回 HTTP 200 / 195 字节，内容与本地 `dist/SHA256SUMS.txt` 完全一致；`.../Worldloom-0.4.0-Setup.exe` 跟随重定向 302→200，`Content-Length: 112854879`；仓库主页 HTTP 200。说明安装包（仅改测试断言的 `65c5d50` 不改变应用代码与打包产物）与发布附件可被公开访问。
- 独立发布审计（只读子代理核对仓库、文档、资产摘要与 GitHub 状态）确认：233 个跟踪文件、无敏感路径/凭据、文档口径一致；其指出的 CI 失败、Saira 资产名与发布占位项已在本次收尾中全部处理。

---

### 附：0.2.0 / 0.3.0 历史验证摘要

- **v0.3.0（2026-12-26）**：61→76 单测、24 E2E、15 张 1440×900 截图、0.3.0 安装包（111,641,110 B，sha256 `a82aeae3…`）静默安装/启动/保存/卸载通过；修复 GitHub Windows runner 1024×768 下 E2E 视口问题（`WORLDLOOM_E2E_SCALE=0.8`），CI run 51835592568 全绿，Release 资产已发布并验证。
- **v0.2.0（2026-12-24）**：61 单测、18→24 E2E、15 张截图；修复提案冲突竞态/已删文件重建/任意路径 reveal/CSP/连接提示重复前缀/E2E 竞态；0.2.0 安装包与独立审阅修复闭环。完整历史见 Git 提交记录与 CHANGELOG。
