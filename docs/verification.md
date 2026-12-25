# 验证记录

验证日期：2026-12-26（Asia/Shanghai）  
环境：Windows 11 x64（10.0.22631）、Node.js v24.11.1、npm 11.6.2、Electron 39.8.10（开发与打包运行时）、Playwright 1.66.1、Vitest 4.1.12。  
验证对象：`v0.3.0` 最终源码（含审阅修复）与 `dist/Worldloom-0.3.0-Setup.exe`（2026-12-26 02:44 重新打包）。

## 1. 结论摘要

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript（主进程 + 渲染进程） | `npm run typecheck` | **通过**（exit 0，无错误） |
| 单元 / 契约测试 | `npm test`（`vitest run`） | **76 / 76 通过**，996 ms（测试本体 531 ms） |
| Electron 端到端 | `npm run test:e2e`（先 build 再 `playwright test`） | **24 / 24 通过**，2.6 min，无跳过 / 重试，单 worker |
| 生产构建 | `npm run build` | **通过**（2068 modules，3.31 s，`index-DVxMiG9W.css` 191.26 kB / `index-Tkd4oGwP.js` 2,465.52 kB / `out/preload/index.mjs` 5.39 kB / `out/main/index.js` 148.26 kB） |
| Windows 打包 | `npm run package:win` | **通过**，02:44 产出 NSIS 安装包、blockmap 与 `win-unpacked/` |
| 安装包静默安装 / 卸载 | `Setup.exe /S /D=<temp>`、`Uninstall Worldloom.exe /S` | **通过**（安装 / 卸载退出码 0、卸载后目录已移除） |
| 安装后应用冒烟 | Playwright 启动已安装的 `Worldloom.exe` | **通过**：片头、欢迎页、示例世界、设置（7 预设 + 获取模型 + 保存）、引导 5 步、侧栏排序 / 搜索、Agent 提案采纳（含 2 次工具调用与用量）、关窗守卫「保存并关闭」、落盘与许可文件均正常；错误为空 |
| 文档截图 | `node scripts/capture-screenshots.mjs`（基于最终 `out/`，1440×900） | **通过**，15 张截图重拍，`console/page errors: []` |
| 干净上传源码复核 | 仅使用上传目录源码 + `package-lock.json` 在新目录 `npm ci --ignore-scripts --no-audit --no-fund`，再 `npm run typecheck` / `npm test` / `npm run build` | **通过**：454 packages（17 s，`node_modules` 顶层 295 项）；typecheck exit 0；76 / 76（1.10 s）；构建哈希与正式产物一致（`index-DVxMiG9W.css` / `index-Tkd4oGwP.js`） |

验证命令均为生产构建 + 真实 Electron 窗口；模型调用由本地确定性的 Mock OpenAI 服务（`tests/e2e/mock-lm.ts`）承担，不访问外网、不消耗真实 API Key。

## 2. 单元与契约测试（76 项）

文件：`tests/unit/backend.test.ts`。覆盖范围：

- **路径安全**：`..` 穿越、绝对路径、符号链接逃逸、非法文件名、隐藏 / 忽略目录、大小写不敏感同名冲突、只读 / 非文件目标。
- **工作区**：打开 / 刷新 / 树结构 / 统计、创建稿件与文件夹、重命名、删除（回收站不可用时的回退）、全文搜索（200 条上限）、2 MB 上限、通过真实 `realpath` 的根路径与名称。
- **资源移动（v0.3）**：`moveEntry` 文件 / 文件夹跨目录移动、同目录 no-op、移入自身或子目录被拒、目标同名冲突、源不存在、路径穿越与隐藏目录拒绝。
- **写入冲突**：`expectedMtime` 匹配 / 过期；新文件被占用；**文件被删除后携带数字 `expectedMtime` 必须返回冲突**，只有显式 `null` 才允许重新创建；写入后回读内容与 mtime。
- **资源管理器定位**：`revealPath` 仅接受工作区内已存在路径（绝对路径与 `..` 逃逸返回 `NOT_FOUND`）。
- **SSE 与流**：分片事件、跨 chunk 的 `data:`、空 `data:` 保活、`[DONE]`、多行 JSON、中止后立即停止解析同一 chunk 的剩余事件。
- **Agent 工具循环（v0.3）**：7 个工具（`list_files`、`read_file`、`search_project`、`find_files`、`get_editor_context`、`propose_file`、`propose_edit`）；工具轮次与提案数量无硬上限；连续相同工具 + 相同参数 4 次跳过并提醒、8 次以 `loop` 错误中止；不同参数或穿插其他工具重置计数；完整对话历史不裁剪；`find_files` 通配符；编辑器快照注入与 `get_editor_context`；`propose_edit` 局部替换、歧义要求 `replace_all`、缺失 `old_text` / 目标文件不存在报错；`usage` 在结束时汇总各轮后只发一次；请求中止。
- **模型发现（v0.3）**：`listModels` 对 `GET {base}/models` 使用 `Bearer`，排序去重，支持 patch 且不落盘；无 key、401、429、404、非法 JSON、空列表、非法地址分别给出可读错误。
- **连接测试**：`/models` 成功 / 401 / 403 / 429 / 500 / 网络 / 超时，404 时回退最小 chat 探测；错误文案不泄漏 API Key。
- **存储与安全**：`safeStorage` 加密、不可解密时回退警告而非崩溃；设置 patch 语义（保留 / 清除 / 替换 Key）；`normalizeBaseUrl`（去尾部 `/chat/completions`、补 `/v1`、不保留 query/hash）；`onboarding` 字段默认值与持久化；会话 CRUD 与最近项目。
- **示例世界**：生成 7 篇 `雾海纪年` 稿件，首行为标题，二次调用不覆盖用户修改。

历史记录：v0.2 首次实现后曾出现 13 项单测失败，均已定位根因（实现缺陷：根路径 realpath、`UNSUPPORTED_TYPE` 优先于 `NOT_A_FILE`、空 `data:` 保活、中止后同 chunk 事件、Base URL 不再强加 `/v1`、Windows 无回收站时递归删除；其余为测试期望 / fixture 修正）。v0.3 新增 15 项测试全部通过。

## 3. Electron 端到端（24 项）

入口：`npx playwright test`（`npm run test:e2e` 会先构建再运行）。结果为 **24 passed (2.6m)**，无跳过、无重试。

| 文件 | 数量 | 验证内容 |
| --- | --- | --- |
| `agent.spec.ts` | 3 | 工具循环 → 提案 → 采纳写盘与工作区更新；过期提案冲突不静默覆盖、重试覆盖、放弃不改文件；冲突重试不覆盖未保存编辑 |
| `app.spec.ts` | 3 | 欢迎页品牌资源与最近列表、自绘窗口控制；示例世界打开三栏工作区；最大化 / 还原 / 关闭真实窗口 |
| `brand.spec.ts` | 3 | MotionHarness 片头从欢迎页播放、跳过聚焦、自动关闭；命令面板重播、全局快捷键隔离、Esc 关闭；减少动态效果时静态海报并可用 Esc 关闭 |
| `editor.spec.ts` | 2 | 输入 1100 ms 自动保存与 `Ctrl+S`、Markdown 预览；侧栏新建 / 重命名 / 删除稿件 |
| `navigation.spec.ts` | 4 | 命令面板跳转文件 / 切主题 / 切面板 / Esc；全文搜索点击跳转 / 无结果 / 清空；设置校验保存与重启持久化；多标签、编辑 / 分栏 / 预览与侧栏拖宽 |
| `project-switch.spec.ts` | 1 | 项目切换未保存守卫：取消、保存并继续、放弃并继续、冲突阻止切换 |
| `v03-agent-context.spec.ts` | 1 | 上下文稿件不再限制 6 篇；选择的稿件与实时编辑器快照（未保存正文、选区、光标）全部送达模型；编辑区选择集与 `EDITOR` 状态实时刷新 |
| `v03-onboarding.spec.ts` | 2 | 首次完整旅程：片头 → 欢迎页 → 示例世界 → 五步引导自动点亮 → 编辑器选区进入协作者上下文 → Mock 模型 2 工具调用 → 采纳 → 引导完成并持久化；收起 / 隐藏 / 不重算进度 / 从命令面板重新打开 |
| `v03-settings-models.spec.ts` | 1 | 7 个预设的地址 / 默认模型 / 建议模型；模型建议点击；Ollama 无 Key 与安装链接；自定义保留输入；Mock `/models` 获取并合并、01 计数、选中高亮与保存 |
| `v03-sidebar.spec.ts` | 2 | 排序（名称 / 最近修改、持久化）、展开 / 折叠全部、搜索 60 条分页与展开 70 条；移动弹窗移动文件夹 / 打开中的文件（重映射标签并保存到新路径）、拖拽文件到文件夹并落盘 |
| `window-close.spec.ts` | 2 | 关窗守卫：冲突暂停关闭、取消保留、保存并关闭拒绝覆盖冲突内容、放弃关闭退出；原生关闭事件选择「保存并关闭」保存临时稿后退出 |

用例横跨 1440×900 的完整窗口，覆盖真实 IPC、文件系统、`BrowserWindow` 事件与自绘窗口控制；`tests/e2e/helpers.ts` 在测试结束或超时后清理临时 Electron 进程。

GitHub Actions 的 Windows runner 默认桌面只有 1024×768，低于应用 1120×720 的最小窗口。CI 工作流为端到端步骤设置
`WORLDLOOM_E2E_SCALE=0.8`（见 `.github/workflows/ci.yml`），让 Electron 以约 1280×900 逻辑像素布局，验证正式的
三栏 / 品牌主视觉 / 分栏预览路径，而不是低于最小尺寸的窄屏降级布局。本地可用
`WORLDLOOM_E2E_VIEWPORT=1280x900 npx playwright test` 复现同一几何；已在本机以该视口分段通过全部 24 项端到端用例
（受影响 12 项、v0.3 的 6 项与其余 6 项）。

## 4. v0.3 关键旅程与修复验证

- **第一次启动**：片头阶段与真实启动状态绑定（`BootSplash`：读取设置 → 整理工作台 → 收束稿件索引），最短展示后按真实 `ready` 收束；应用在 `ready + 最短时长` 后显示主界面，欢迎页入场动效重新播放一次。E2E 断言片头从可见到消失、欢迎页可见。
- **五步引导**：`workspace → write → model → chat → review` 由真实行为自动点亮（打开项目、编辑产生未保存修改、保存可用模型、发送对话、采纳 / 放弃提案），不强制顺序；底部停靠时用 `ResizeObserver` 测量高度并只增加编辑区底部留白（`--wl-guide-reserve`），不遮挡稿件正文。窄窗口（内容容器 ≤ 780 px）隐藏「下一步」角标，避免标题截断。可收起为胶囊、隐藏，命令面板「打开新手引导」可重新打开。
- **模型连接**：预设校验时区分为远程 / 本地（Ollama / 本地地址不强制 Key）；`GET {base}/models` 超时 10 s，仅本地地址和回退探测可使用无 Key；失败不影响保存；成功提示不再重复「连接成功：连接成功」。
- **协作者**：工具轮次 / 提案 / 历史 / 上下文篇数不设应用层硬上限；保留「重复同工具同参数」的 4 / 8 次循环保护。上下文选择器可搜索、全选、清空；面板在输入框上方常驻 `EDITOR <文件> · 未保存 · 已选 N 字`。上下文选择器的「点选后弹层被 pointerdown 关闭」旧问题已修复（仅当点击落在弹层与触发按钮之外时关闭），并由 `v03-agent-context.spec.ts` 与 `v03-onboarding.spec.ts` 双向覆盖。
- **侧栏资源管理**：新增移动弹窗与 HTML5 拖拽移动；移动后同时重映射已打开标签、当前稿、附稿与最近文件，加载中的标签按新路径重新打开，不丢未保存内容；同名冲突 / 进入自身或子目录会被主进程拒绝并提示。
- **视觉与动效**：`motion` 转场与 MotionHarness 5 秒片头保留；片头高亮样式类与全局 `mark` 样式冲突已改为 `.wl-boot-hl`；无控制台报错。

## 5. 文档截图（15 张）

`scripts/capture-screenshots.mjs` 使用真实 Electron 窗口（1440×900）与本地 Mock 模型，依次生成：

`00-boot-splash.png`、`00-welcome.png`、`10-brand-ident.png`、`11-guided-checklist.png`、`01-workspace.png`、
`02-command-palette.png`、`03-search.png`、`14-move-dialog.png`、`04-settings.png`、`13-settings-models.png`、
`12-context-picker.png`、`05-agent-proposal.png`、`06-workspace-dark.png`、`08-split-preview.png`、`09-close-guard.png`。

最后一次运行在 2026-12-26 02:42 完成（`console/page errors: []`）。演示数据由随仓库内置的《雾海纪年》示例、本地 Mock 模型与测试用 `WORLDLOOM_USER_DATA` 构成，**不包含真实 API Key 或用户投稿**。

## 6. 打包与安装包

`npm run package:win`（02:43–02:44）输出：

| 产物 | 大小 | 说明 |
| --- | --- | --- |
| `dist/Worldloom-0.3.0-Setup.exe` | 111,641,110 B（约 106.47 MiB） | NSIS x64 安装器，中文界面，可选安装目录，创建桌面 / 开始菜单快捷方式；未做代码签名；SHA-256 `a82aeae33695c9f76d95b6512ccf2635a5ce66f7fc290a0f49d84578a92ded01` |
| `dist/Worldloom-0.3.0-Setup.exe.blockmap` | 117,001 B | electron-builder 生成的差分映射（当前未启用自动更新） |
| `dist/win-unpacked/Worldloom.exe` | 210,897,408 B（约 201 MiB） | 免安装可执行文件 |
| `dist/win-unpacked/resources/app.asar` | 52,714,587 B | 5054 项；含 `out/**`、`package.json`、`resources/icon.png`、生产 `node_modules` 与 `motion/worldloom-ident.gif` + poster；不含源码、测试、文档、`.motion` 与本地原型 |
| `dist/SHA256SUMS.txt` | 92 B | 单行：`a82aeae33695c9f76d95b6512ccf2635a5ce66f7fc290a0f49d84578a92ded01  Worldloom-0.3.0-Setup.exe` |
| `resources/licenses/` | 4 个文件，约 86 KB | `LICENSE.txt`、`THIRD_PARTY_NOTICES.md`、`THIRD_PARTY_LICENSES.txt`（36 个生产依赖许可全文）、`Saira-OFL.txt`；安装根目录另有 Electron / Chromium 自带许可 |

## 7. 安装版冒烟与干净源码复核

- **静默安装**：`Worldloom-0.3.0-Setup.exe /S /D=<临时目录>` 退出码 0，安装目录包含 `Worldloom.exe`、`Uninstall Worldloom.exe`、`resources/app.asar` 与 `resources/licenses/` 四个文件。
- **安装版冒烟**（Playwright 启动已安装的 `Worldloom.exe`，独立 `WORLDLOOM_USER_DATA`）：片头可见并在随后收束；欢迎页主视觉加载；品牌片头可播放；打开示例世界；`新手引导` 5 步且第 1 步已完成；设置显示 7 个预设，自定义指向本地 Mock 后测试连接成功、`获取模型` 成功并保存为 `mock-weaver`；侧栏排序切换与搜索正常；向协作者发送消息并收到 2 次工具调用的提案，点击「采纳修改」后新文件出现在侧栏与编辑器；关窗时保存并退出，标记持久化在磁盘；许可文件 4 个；错误列表为空。卸载脚本 `/S` 退出码 0，安装目录随后已移除。
- **干净上传源码复核**：复制上传目录源码（无 `node_modules/`、`out/`、`dist/`、`.git` 产物差异）到新目录，使用 `package-lock.json` 执行 `npm ci --ignore-scripts --no-audit --no-fund`：454 packages / 17 s / `node_modules` 顶层 295 项；`npm run typecheck` 退出码 0；`npm test` 76 / 76（1.10 s）；`npm run build` 成功且产物哈希与验证版本一致。随后清理了该目录的 `node_modules/` 与 `out/`，未提交任何构建产物。

## 8. 审阅与回归修复记录

| 问题 | 影响 | 修复与验证 |
| --- | --- | --- |
| 提案冲突「重试」路径未走未保存脏守卫 | 可能覆盖编辑器中的新输入 | 重试同样比较编辑器当前内容与提案基准，不一致提示冲突；`agent.spec.ts` 冲突重试用例覆盖 |
| 外部删除文件后带数值 `expectedMtime` 的写入会静默重建 | 违反冲突契约 | 数值 mtime 遇缺失文件返回 `conflict`，只有 `null` 才重建；单测覆盖 |
| 资源管理器定位接受任意绝对路径 | 可打开工作区外路径 | `resolveRevealTarget` 仅允许工作区内已存在相对路径；单测与主进程调用覆盖 |
| IPC 发送者校验未覆盖全部通道 | 安全边界不一致 | `handleIpc()` 统一包装全部 `ipcMain.handle`，校验当前窗口；CSP 补全 `object-src` / `base-uri` / `frame-ancestors` |
| 设置连接提示重复前缀 | 文案噪音 | `stripConnectionVerdict` 去重；E2E 断言连接成功仅出现一次 |
| 侧栏上下文选择器点选即被关闭 | 无法在多篇之间累计附稿 | `AgentPanel` 改用 `closest('.agent-context-popover, .agent-context-btn')` 判断点击区域；`v03-agent-context` 用例覆盖 |
| 项目切换缺少未保存保护 | 切换时丢失草稿 | 新增切换守卫弹窗（取消 / 保存并继续 / 放弃并继续），提示期间暂停自动保存与失焦刷新；`project-switch.spec.ts` 覆盖 |
| 引导条遮挡编辑正文 / 标题被截断 | 可读性下降 | 停靠模式动态测量高度并只增加编辑区底部留白；容器 ≤ 780 px 隐藏角标；重拍截图确认 |
| 片头高亮样式与全局 `mark` 冲突 | 高亮文字变黄块 | 类名改为 `.wl-boot-hl`，片头节奏与高亮位置重测 |
| 重命名弹窗延迟聚焦吞掉前几个字符 / 关窗 E2E 点击竞态 | 输入与测试不稳定 | 延迟聚焦前检查用户输入与已聚焦面板；关窗点击等待真实 `close` 事件；`editor.spec.ts` 与 `window-close.spec.ts` 重复通过 |
| 文档与实现漂移 | 使用说明失准 | README、架构、验证、发布、品牌手册统一为 v0.3.0；移除本机路径与个人邮箱；参考目录 `docs/endfield-ui-skill/` 不随仓库分发 |
| Windows CI 8.3 短路径导致 4 项单测失败 | GitHub Actions 单测红灯（本机不可复现） | 5 处断言改用 `fs.realpathSync.native`（与主进程 `fs.realpath` 一致）；本地 76/76，CI 重跑通过 |
| GitHub runner 默认桌面 1024×768 小于应用最小窗口，品牌页 / 引导 / 分栏 E2E 假失败 | CI E2E 红灯（本机 1440×900 不可复现） | 工作流设置 `WORLDLOOM_E2E_SCALE=0.8` 使逻辑视口约 1280×900；`helpers.ts` 增加 `WORLDLOOM_E2E_VIEWPORT` 本地几何复现；本机 1280×900 下 24/24 分段通过 |

## 9. 已知限制

- 自动化模型调用全部走本地 Mock；真实服务（DeepSeek / 智谱 / Kimi / MiniMax / OpenAI / Ollama / 自定义兼容端点）依赖其工具调用兼容性与账户额度，预设模型清单会随服务商更新；界面可手动编辑或「获取模型」。
- 单次工具输出仍有截断：`read_file` 12,000 字符、`list_files` 300 项、`search_project` 40 条、`find_files` 60 条；随消息附带的候选上下文单篇 8,000 字符，选区最多 4,000 字符。完整历史全部发送，但最终仍受模型上下文窗口限制。
- 只有本地 Ollama / 本地端点可无 Key；没有 Key 调用远程端点会给出可操作的中文错误。
- 安装包未签名（SmartScreen 可能提示未知发布者）；只提供 Windows x64 构建；不含自动更新、云同步、团队协作、向量检索 / RAG；强制结束进程或断电不触发保存守卫；即使用户数据目录加密保存 API Key，也无法防御已控制本机用户账户的攻击者。
- 多显示器、高 DPI、小于 1120×720 的桌面与屏幕阅读器未做系统性回归；本次验证覆盖 1440×900 真实窗口截图、CI 约 1280×900 逻辑视口与主要键盘流程。

## 10. 复现

```bash
npm ci
npm run typecheck
npm test                  # 76 项
npm run build
npm run test:e2e          # 24 项，约 2.6 min；先 build
npm run package:win       # out/ + dist/win-unpacked/ + dist/Worldloom-0.3.0-Setup.exe
node scripts/capture-screenshots.mjs   # 需先 npm run build；15 张图
```

安装包校验（Windows PowerShell / Git Bash）：

```powershell
Get-FileHash dist\Worldloom-0.3.0-Setup.exe -Algorithm SHA256
# a82aeae33695c9f76d95b6512ccf2635a5ce66f7fc290a0f49d84578a92ded01
```

GitHub 仓库与 Release 的发布步骤、干净上传目录的同步方式和最终检查清单见 [releasing.md](releasing.md)。
