# 验证记录

验证日期：2026-12-24（Asia/Shanghai）  
环境：Windows 11 x64（10.0.22631）、Node.js v24.11.1、npm 11.6.2、Electron 39.8.10（开发与打包运行时）、Playwright 1.66.1、Vitest 4.1.12。  
验证对象：`v0.2.0` 最终源码（含审阅修复）与 `dist/Worldloom-0.2.0-Setup.exe`（2026-12-24 23:46 重新打包，包含品牌片头、关窗守卫、项目切换守卫、许可随包分发与最终回归修复）。

## 1. 结论摘要

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript（主进程 + 渲染进程） | `npm run typecheck` | **通过**（exit 0，无错误） |
| 单元 / 契约测试 | `npm test`（`vitest run`） | **61 / 61 通过**，945 ms（测试本体 476 ms） |
| Electron 端到端 | `npx playwright test`（`npm run test:e2e` 会先 build） | **18 / 18 通过**，1.2 min，无跳过 / 重试 |
| 关键波动用例重复 | `npx playwright test tests/e2e/editor.spec.ts --repeat-each=3`；`brand.spec.ts --repeat-each=3` | editor **6 / 6**（36.2 s）；brand **3 / 3**（同一轮 `--repeat-each=3` 通过） |
| 生产构建 | `npm run build` | **通过**（2062 modules，3.09 s，`index-BxC-FAkY.css` 145.43 kB / `index-DfftXkAb.js` 2,372.75 kB / `out/preload/index.mjs` 5.16 kB） |
| Windows 打包 | `npm run package:win` | **通过**，23:46 产出 NSIS 安装包、blockmap 与 `win-unpacked/` |
| 安装包静默安装 / 卸载 | `Setup.exe /S /D=<temp>`、`Uninstall Worldloom.exe /S` | **通过**（安装退出码 0、卸载退出码 0、安装目录已移除） |
| 安装后应用冒烟 | Playwright 启动已安装的 `Worldloom.exe` | **通过**：欢迎页、品牌主视觉与片头入口、示例世界、编辑、关窗守卫「保存并关闭」、落盘与许可文件均正常；控制台 / 页面错误为空 |
| 文档截图 | `node scripts/capture-screenshots.mjs`（基于最终 `out/`） | **通过**，10 张截图重拍，`console/page errors: []` |
| 干净上传源码复核 | 仅用上传目录源码与 `package-lock.json` 在临时目录 `npm ci --ignore-scripts --no-audit --no-fund`，再执行 `npm run typecheck` / `npm test` / `npm run build` | **通过**：454 packages（17 s，`node_modules` 295 项）；typecheck exit 0；61 / 61（1.06 s）；构建哈希与正式产物一致（`index-DfftXkAb.js` / `index-BxC-FAkY.css`） |

## 2. 单元与契约测试（61 项）

文件：`tests/unit/backend.test.ts`。覆盖范围：

- **路径安全**：`..` 穿越、绝对路径、符号链接逃逸、非法文件名、隐藏 / 忽略目录、大小写不敏感同名冲突、只读 / 非文件目标。
- **工作区**：打开 / 刷新 / 树结构 / 统计、创建稿件与文件夹、重命名、删除（回收站不可用时的回退）、全文搜索、2 MB 上限、通过真实 `realpath` 的根路径与名称。
- **写入冲突**：`expectedMtime` 匹配 / 过期；新文件被占用；**文件被删除后携带数字 `expectedMtime` 必须返回冲突**，只有显式 `null` 才允许重新创建；写入后回读内容与 mtime。
- **资源管理器定位**：`revealPath` 仅接受工作区内已存在路径（绝对路径与 `..` 逃逸返回 `NOT_FOUND`）。
- **SSE 与流**：分片事件、跨 chunk 的 `data:`、空 `data:` 保活、`[DONE]`、多行 JSON、中止后立即停止解析同一 chunk 的剩余事件。
- **Agent**：工具循环（`list_files` / `read_file` / `search_project` / `propose_file`）、每轮 2 条提案上限、8 轮工具调用上限、历史与上下文截断、参数 JSON 错误回传、usage 按轮累加、连接测试（`/models` 与回退 Chat 请求）、Base URL 原样保留与本地地址免 Key。
- **存储**：设置默认值与原子写入、`safeStorage` 加密 / 解密 / 不可用回退（不落明文）、损坏密文告警、最近项目去重与 8 条上限、会话按工作区隔离 / 校验 / 损坏文件跳过。
- **示例世界**：7 篇稿件生成、二次调用不覆盖用户修改、被删文件不会被重新生成。

首次实现后单元测试曾出现 13 项失败，均已定位根因并修复（实现缺陷：根路径 realpath、`UNSUPPORTED_TYPE` 优先于 `NOT_A_FILE`、空 `data:` 保活、中止后同 chunk 事件、Base URL 不再强加 `/v1`、Windows 无回收站时递归删除；其余为测试期望 / fixture 修正）。审阅阶段新增写入冲突与路径 containment 契约用例后，最终全量 61 项通过。

## 3. 端到端测试（18 项）

运行方式：`npx playwright test`（单 worker，逐项启动真实 Electron 构建，临时 userData 隔离；Agent 用例启动 `tests/e2e/mock-lm.ts` 的本地 Mock OpenAI 服务）。完整回归命令 `npm run test:e2e` 会先执行 `npm run build`。

| 文件 | 数量 | 场景与验证点 | 结果 |
| --- | --- | --- | --- |
| `tests/e2e/app.spec.ts` | 3 | 欢迎页品牌资源加载、无最近项目、自绘窗口按钮；示例世界打开三栏工作台并载入 7 篇种子稿件；真实 `BrowserWindow` 最大化 / 还原与关闭 | 全部通过 |
| `tests/e2e/brand.spec.ts` | 3 | 欢迎页「品牌片头」→ 片头 GIF（960×540）播放、焦点落在跳过、约 5.28 s 自动收束并回到欢迎页；命令面板可重播、播放期间拦截 `Ctrl+K` / `Ctrl+,`、`Esc` 关闭且不改动稿件；`prefers-reduced-motion` 仅显示 1600×900 海报、不渲染 GIF、`Esc` 可关 | 全部通过 |
| `tests/e2e/editor.spec.ts` | 2 | 输入触发 1100 ms 防抖自动保存、`Ctrl+S` 手动保存、Markdown 预览渲染新标题；侧栏新建 → 重命名 → 删除稿件 | 全部通过（重命名输入改为显式全选替换后重复 3 次 6/6） |
| `tests/e2e/agent.spec.ts` | 3 | 工具循环 `read_file → propose_file(create)` → 流式回复 → 提案卡终态 `pending` → 采纳落盘并出现在树 / 编辑器；提案过期变 `conflict` 不静默覆盖，重试覆盖与丢弃；**冲突重试遇到未保存编辑器文本时拒绝覆盖** | 全部通过 |
| `tests/e2e/navigation.spec.ts` | 4 | 命令面板跳稿件 / 切深色主题 / 开关面板 / `Esc` 关闭；全库检索命中并跳转 / 无结果 / 清空；设置校验、保存连接与主题、重载后持久化、连接成功提示不重复前缀；多标签、分栏预览、侧栏拖拽宽度 | 全部通过 |
| `tests/e2e/project-switch.spec.ts` | 1 | 切换项目时未保存稿件列出并暂停自动保存；取消 / 放弃 / 保存并继续三种路径；磁盘冲突时留在原项目，不丢失修改 | 全部通过 |
| `tests/e2e/window-close.spec.ts` | 2 | 关窗冲突：取消保持窗口、设置弹层打开时自绘关闭按钮仍能拉起确认、保存并关闭拒绝覆盖冲突、放弃并关闭退出且磁盘保留外部版本；原生 `BrowserWindow.close()` 下保存并关闭写盘退出 | 全部通过 |

总计 **18 passed (1.2 min)**，无跳过、无重试。  
说明：`tests/e2e/helpers.ts` 的 `close()` 在清理阶段等待 `app.close()`，2.5 秒兜底 `app.exit(0)`，避免用例结束时渲染层尚未同步 saved 状态或被真实关窗守卫拦住。品牌片头不自动启动，因此不干扰其余用例。关窗退出用例中，点击「放弃并关闭」后应用会立即退出，Playwright 的 click Promise 可能以「Target page closed」拒绝；用例先等待进程 `close` 事件并吸收该预期 teardown 错误，磁盘结果另行断言。

## 4. 最终安装包与打包代码验证

| 产物 | 大小 | 时间（2026-12-24） | 说明 |
| --- | --- | --- | --- |
| `dist/Worldloom-0.2.0-Setup.exe` | 111,618,888 B（约 106.45 MiB） | 23:46 | NSIS x64，中文安装界面，可选安装目录，创建桌面 / 开始菜单快捷方式；未做代码签名；SHA-256 `bc09c189c631c7b4d4fc67b8ecc7fb5fc685d369333a6692be1308734d9d0411` |
| `dist/Worldloom-0.2.0-Setup.exe.blockmap` | 117,051 B（约 114 KB） | 23:46 | electron-builder 生成的差分映射 |
| `dist/win-unpacked/Worldloom.exe` | 210,897,408 B（约 201 MiB） | 23:46 | 免安装可执行文件 |
| `dist/win-unpacked/resources/app.asar` | 52,549,891 B | 23:46 | 5054 项：`out/**`、`package.json`、`resources/icon.png` 及生产 `node_modules`；含 `out/renderer/motion/worldloom-ident.gif` 与 poster；不含源码、测试、文档、`.motion` 与 `Worldloom-private/` |
| `dist/SHA256SUMS.txt` | 107 B | 23:46 | 指向安装包，随 GitHub Release 上传 |
| `resources/licenses/` | 4 个文件，共约 86 KB | 23:46 | `LICENSE.txt`（1,079 B）、`THIRD_PARTY_NOTICES.md`（3,704 B）、`THIRD_PARTY_LICENSES.txt`（76,441 B，36 个生产依赖许可全文）、`Saira-OFL.txt`（4,386 B）；安装根目录另有 Electron 的 `LICENSE.electron.txt` 与 `LICENSES.chromium.html` |

**静默安装**：`Start-Process dist\Worldloom-0.2.0-Setup.exe -ArgumentList @('/S', "/D=<temp>\\install-final") -Wait` 退出码 0（23:47:14）；安装目录包含 `Worldloom.exe`、`Uninstall Worldloom.exe`、`resources/app.asar`、`resources/licenses/` 四个许可文件。

**安装后冒烟**（Playwright 直接启动安装目录中的 `Worldloom.exe`，`WORLDLOOM_USER_DATA` 指向独立临时目录）：

1. 欢迎页正常渲染，主视觉图片 `complete && naturalWidth > 0`，「播放品牌片头」入口存在，无控制台 / 页面错误。
2. 点击「载入示例世界」，三栏工作台与 CodeMirror 编辑区加载完成。
3. 在 `README.md` 末尾输入「（最终安装包验证）」，状态变为 `dirty`；立即点击自绘关闭按钮。
4. 关窗守卫弹出「还有未保存的稿件」，列表含 `README.md`；点击「保存并关闭」。
5. 应用退出（`close` 事件触发）；读取已安装应用生成的 `sample-workspaces/zhongzhou-v1/README.md`，包含「（最终安装包验证）」。
6. 安装目录 `resources/licenses/` 恰含 4 个许可文件；页面 / 控制台错误列表为空。

**静默卸载**：`Uninstall Worldloom.exe /S` 退出码 0；等待后安装目录已移除。

安装器由 `npm run package:win` 生成；`electron-builder.yml` 使用 `electronDist: node_modules/electron/dist` 复用本地 Electron 运行时，避免打包阶段再次联网下载。`package-lock.json` 的 `resolved` 已统一为 `https://registry.npmjs.org`，不包含本机镜像。

## 5. 视觉与交互检查

`node scripts/capture-screenshots.mjs` 基于最终 `out/` 构建（含审阅修复）重拍全部 README 截图，输出 `console/page errors: []`。

| 文件 | 内容 | 检查点 |
| --- | --- | --- |
| `docs/screenshots/00-welcome.png` | 欢迎页 | 三色顶线、原创标志与字标、主视觉、右上角「品牌片头 00:05」入口、最近项目空态、底部三栏价值说明；无资源 404 |
| `docs/screenshots/01-workspace.png` | 浅色三栏工作台 | 黑底顶栏、自绘窗口按钮、暖纸编辑区、稿件树、欢迎式 Agent 引导与输入区、状态栏 |
| `docs/screenshots/02-command-palette.png` | 命令面板 | 搜索「主题」实时过滤、酸黄选中行、键盘提示、模态遮罩 |
| `docs/screenshots/03-search.png` | 全库搜索 | 命中计数、路径 / 行列 / 高亮片段、清空按钮 |
| `docs/screenshots/04-settings.png` | 设置弹窗 | 预设 chip、自定义连接、密钥遮罩、温度滑块、明暗主题卡片、测试连接成功 notice；窗口控制仍可点击 |
| `docs/screenshots/05-agent-proposal.png` | 代理提案 | 用户消息、工具轨迹（读取文件 / 生成修改提案）、助手回复、统一 diff、增删行数、「采纳修改 / 放弃」 |
| `docs/screenshots/06-workspace-dark.png` | 深色工作台 | 暗色令牌一致性、提案卡可读性；切换 toast 已离场（不遮挡输入区） |
| `docs/screenshots/08-split-preview.png` | 分栏预览 | 编辑器与 `marked` 预览同步、标题 / 列表 / 文件名 chip 样式、侧栏与编辑区比例 |
| `docs/screenshots/09-close-guard.png` | 关窗保存确认 | 未保存列表、保存冲突标识说明、取消 / 放弃并关闭 / 保存并关闭三按钮；文件 tab 与状态栏同步显示未保存 |
| `docs/screenshots/10-brand-ident.png` | 品牌片头（BrandIdent） | 暗色影院外框、纸色 16:9 舞台、`MOTIONHARNESS · 20 FPS · 00:05` 元信息、四角酸黄 tick、5 s 进度条、左下 caption 与「跳过片头 Esc」 |

人工逐张查看并在应用内确认了布局与对比度。`theme` 切换提示与关窗弹窗均无控制台错误。截图仅用于文档，不随安装包分发。

## 6. 验证期间发现并修复的问题

| 问题 | 根因 | 修复 / 验证 |
| --- | --- | --- |
| 欢迎页品牌图在 `file://` 下 404、控制台报错 | 早期资源引用没有落到生产产物可访问的位置，打包后报 `ERR_FILE_NOT_FOUND` | 品牌素材统一放入 `src/renderer/public/brand/`，界面以 `./brand/*.svg` 引用；最新截图与 E2E 均为 0 错误 |
| README 声称的关窗未保存确认不存在 | 早期只实现了冲突标签的 `ConfirmDialog`，主进程 `window:close` 直接关闭 | 新增跨进程关窗守卫、三选一确认弹窗与 2 项 E2E；安装包冒烟也验证了保存并关闭 |
| 设置弹窗打开时自绘窗口按钮不可用 / 被遮挡 | 窗口按钮位于带 `isolation` 的 shell 层叠上下文内（z-index 90），设置弹层 z-index 2000 | 窗口按钮 portal 到 `body` 并设 z-index 2100；关窗 Modal scrim 提到 2200；E2E 验证弹窗层级 |
| 切换主题的 toast 遮住 Agent 发送按钮 | toast 固定在右下角，与协作者输入区重叠 | 改为底部居中显示，4 秒内自动消退；截图前等待消退 |
| 切换项目时未保存稿件可能直接丢失 | 早期 `openWorkspace` 直接替换工作区并中止旧请求，未检查脏标签 | 抽出 `performOpen` / `runOpen`，打开目录与载入示例前弹出未保存列表；支持保存 / 放弃 / 取消，冲突留在原项目；新增 `project-switch.spec.ts` 与 1 项 E2E |
| 连接测试成功提示重复「连接成功：连接成功（…）」 | 主进程与渲染层各拼了一次前缀 | 新增并导出的 `stripConnectionVerdict()` 去重；设置与 E2E 断言只出现一次，提示以「连接成功（`ms` ms）：服务正常」开头 |
| 冲突提案重试可绕过未保存编辑器文本 | 重试分支直接调用 `writeFile`，未校验目标标签是否仍有本地未保存修改 | 重试与首次采纳统一走脏标签守卫；仅当编辑器内容仍等于提案内容或基稿时才允许覆盖；新增 1 项 Agent E2E |
| 工作区文件被外部删除后，带数字 `expectedMtime` 的保存会静默重建 | `writeFile` 新文件分支只检查调用方目标名，未识别调用方要求「已存在版本」 | 数字 `expectedMtime` 且文件缺失返回 `{ ok:false, conflict:true }`；显式 `null` 才允许重建；新增单测 |
| IPC 发送者校验与 `reveal-path` 路径约束只写在文档 | 仅窗口通道（`window:*`）逐一校验发送者；`app:reveal-path` 直接接受绝对路径 | 新增 `handleIpc` 包装器统一 `requireSenderWindow` 并替换全部 `ipcMain.handle`；`resolveRevealTarget(root, rel)` 做工作区真实路径 containment；单测覆盖路径逃逸 |
| 生产 CSP 防护不完整 | 缺少对象嵌入 / `base` 注入 / 框架嵌入限制 | 增加 `object-src 'none'`、`base-uri 'none'`、`frame-ancestors 'none'`；E2E 全部通过 |
| 片头打开瞬间按 `Ctrl+K` 会重开命令面板 | 仅依赖片头弹层内 `stopPropagation`，焦点尚未移到跳过按钮时按键未经过弹层 | App 全局快捷键在片头 / 关窗 / 切换 / 任意 `.modal-scrim` 打开时直接返回；brand 用例重复 3 次通过 |
| E2E 结束 afterEach 超时 | 关窗守卫上线后，测试结束时会话仍处于保存窗口期，真实守卫按设计阻止关闭 | 测试助手增加 2.5 s 超时兜底退出；编辑器测试显式等待状态；全量 18 项通过 |
| 重命名 E2E 偶发 `织机札记.md织机新名.md` / `织机新名.md.md` | `Modal` 30 ms 自动聚焦与 `PromptDialog` 40 ms 延迟聚焦 / 选中、effect 异步重置预填名互相竞争；后续又发现 Playwright `fill()` 只替换主文件名选区、保留扩展名 | `Modal` 在焦点已位于弹层内时不再抢焦；`PromptDialog` 改为渲染期同步重置，输入框 `onFocus` 每次打开只选一次主文件名；E2E 改为显式 `Control+A` 全选后输入；重复 3 次 6/6 通过 |
| 关窗 E2E 偶发 `Target page, context or browser has been closed` | 点击「放弃并关闭」后应用立即退出，Playwright click Promise 随页面关闭而拒绝 | 用例吸收预期 teardown 拒绝，改用进程 `close` 事件和磁盘断言判定结果；全部通过 |
| MotionHarness 品牌片头导出后未接入 UI | GIF 与海报已生成在 `public/motion/` 并被 Vite 打包，但界面没有任何引用 | 新增 `BrandIdent` 全屏播放层：欢迎页主视觉右上角「品牌片头」与命令面板「播放品牌片头」显式触发；5.28 s 自动收束、跳过 / Esc / 遮罩关闭、焦点归还、全局快捷键隔离；3 项 E2E 与 `10-brand-ident.png` 截图 |
| `prefers-reduced-motion` 在片头加载后切换不生效 | `motion/react` 的 `useReducedMotion()` 使用模块初始化时的媒体查询快照 | `BrandIdent` 内订阅 `matchMedia('(prefers-reduced-motion: reduce)')` 的 `change` 事件；reduced-motion 用例通过 |
| 片头元信息 FPS 与实际 GIF 不符 | 组件初版文案写「30 FPS」，成品 GIF 实测 100 帧 × 50 ms = 20 fps | 核对 `docs/brand.md` 与帧延时后改为「20 FPS」，重建、重拍、重打包 |
| 文档与实现漂移 | README 曾写 autosave 800 ms、旧 E2E 数量；架构草稿写搜索上限 500 条；OFL 路径少一层 `fonts/`；品牌手册含本机绝对路径 | 以源码为准统一修订：1100 ms、18 项 E2E、搜索上限 200（`MAX_SEARCH_HITS`）、字体许可路径、品牌手册改为相对仓库路径；新增 `THIRD_PARTY_NOTICES.md` 与许可正文 |
| 缺少开源发布材料 | 声明 MIT 但没有根 `LICENSE`、贡献 / 安全 / 发布说明与 CI；安装包超过 GitHub 100 MiB 限制；`docs/endfield-ui-skill/` 为非商业许可参考、不应再分发；Saira OFL 未随安装包分发 | 新增 MIT `LICENSE`、贡献 / 安全 / 行为准则 / 变更日志 / 发布说明、`.github` 工作流与模板、`.gitattributes` / `.editorconfig`；许可映射进 `resources/licenses/`；README 改为 GitHub Releases 下载；上传目录排除 `dist/`、非商业参考、原型、缓存与本机数据 |
| 单元测试 13 项失败 | 6 类实现 bug + 测试用例 / fixture 期望错误（详见 §2） | 逐项修复并回归 61/61 |
| 初次打包超时 | electron-builder 重新下载 Electron 运行时 | 增加 `electronDist: node_modules/electron/dist`，离线复用本地运行时后成功出包 |

## 7. 已知未覆盖项与限制

- **真实付费模型**：自动化使用本地 Mock OpenAI 兼容服务验证协议、工具循环与流式 SSE；未在测试中调用真实 DeepSeek / OpenAI / Ollama 接口。真实服务行为受其工具调用与模型兼容性影响。
- **平台**：只构建并验证 Windows x64；未在 macOS / Linux 上运行或打包。Windows 11 上验证，Windows 10 未单独实测。
- **代码签名**：未配置证书，SmartScreen 可能提示未知发布者；安装界面与文件名可验证，但无法验证受信任发行者链路。
- **强制终止**：任务管理器结束进程或系统断电不会触发关窗守卫，这是桌面应用的普遍边界；正常关机 / 退出路径由 Electron `close` 事件覆盖。
- **多显示器 / 高 DPI / 辅助技术**：已通过 1440×900 真实截图检查主要界面；未做完整的窄屏响应式回归、屏幕阅读器与高对比度审计。
- **品牌片头播放**：为显式触发的一次性播放（约 5.28 s 自动关闭，GIF 本身 `loop=0`），不自动循环；片头在欢迎页 `busy`（打开目录对话框）期间仍可点开，属低风险边缘交互，未单独处理。
- **项目切换与在途提案**：切换会中止上一项目的活动模型请求并先处理未保存稿件；极短时间窗内已进入写入流程的提案采纳可能继续完成，目标仍是原项目文件，不会改动新项目。
- **大规模工作区**：搜索上限 200 条、单文件 2 MB；未对数千文件仓库做性能基准。
- **云同步 / 自动更新 / 多窗口**：均不在本期范围。

## 8. 复现步骤

```bash
npm ci
npm run typecheck
npm test
npm run test:e2e          # 18 项：会先 build 再运行真实 Electron E2E
npm run package:win       # 生成 out/、dist/win-unpacked/ 与 dist/Worldloom-0.2.0-Setup.exe
```

重拍 README 截图（需先 `npm run build`）：

```bash
node scripts/capture-screenshots.mjs
```

校验安装包：

```powershell
Get-FileHash dist\Worldloom-0.2.0-Setup.exe -Algorithm SHA256
# bc09c189c631c7b4d4fc67b8ecc7fb5fc685d369333a6692be1308734d9d0411
```

安装包验证可参考 §4：使用 `WORLDLOOM_USER_DATA` 指向临时目录，避免污染真实用户配置；测试结束后删除临时安装目录。
