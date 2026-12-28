# Worldloom 织界

[![License: MIT](https://img.shields.io/badge/License-MIT-111110.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-111110.svg)](#下载与安装)
[![Electron 39](https://img.shields.io/badge/Electron-39-111110.svg)](package.json)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-111110.svg)](package.json)
[![Tests: 97 unit · 32 E2E](https://img.shields.io/badge/tests-97%20unit%20%C2%B7%2032%20E2E-111110.svg)](docs/verification.md)
[![CI](https://github.com/Liyang-227/worldloom-desktop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Liyang-227/worldloom-desktop/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Liyang-227/worldloom-desktop?color=111110)](https://github.com/Liyang-227/worldloom-desktop/releases/latest)

**面向长线世界设定与 IP 创作者的本地优先桌面智能体写作工作台。**
Worldloom is a local-first desktop writing studio for long-form worldbuilding: your manuscripts are
plain Markdown/TXT files, and an AI collaborator can read your setting, see what you are writing,
and propose edits — but never writes without your explicit approval.

> v0.4.0 · Windows 10/11 x64 · Electron 39 + React 19 + TypeScript · Local-first · MIT

![Worldloom 欢迎页](docs/screenshots/00-welcome.png)

Worldloom 把「写作空间」还原成你电脑上的一个普通文件夹：Markdown / TXT 是唯一真源，没有私有格式，没有云端锁定。
它内置一款轻量的 CodeMirror 6 编辑器与一位中文叙事协作者——协作者能读到当前稿件、选区和未保存内容，先查设定再回答，
也能按需读取 DOCX、PDF、图片与代码文件，在授权后联网检索；任何写入都先生成可审阅的差异提案，**只有你点下「采纳」才会落盘**。

## 目录

- [v0.4 更新亮点](#v04-更新亮点)
- [为什么是织界](#为什么是织界)
- [界面预览](#界面预览)
- [核心能力](#核心能力)
- [下载与安装](#下载与安装)
- [五分钟上手](#五分钟上手)
- [快捷键](#快捷键)
- [数据与隐私](#数据与隐私)
- [架构与质量](#架构与质量)
- [从源码开发](#从源码开发)
- [已知边界](#已知边界)
- [目录结构](#目录结构)
- [参与贡献](#参与贡献)
- [安全](#安全)
- [许可与致谢](#许可与致谢)

## v0.4 更新亮点

- **保存失败不再无限重试**：磁盘写满、权限不足或文件被占用时，自动保存会失败一次后暂停并展示明确错误条（仅一条 toast），
  顶栏与状态栏统一显示「保存失败 · 内容尚未写入磁盘」；内容留在内存中，可点「重试保存」或继续编辑（再次自动保存）。
  不再出现每 1.1 秒重复弹错、状态栏仍显示「已保存」的矛盾。磁盘空间属于系统问题，应用负责保住你的修改并如实告知，清理磁盘后重试即可。
- **会话管理**：对话历史面板支持按标题 / 消息内容搜索、置顶、行内重命名与删除前确认；置顶会话始终排在最前。
- **多格式读取（只读预览）**：除 Markdown / TXT 外，可直接打开并预览代码与配置文本、DOCX、PDF（文本层）以及 PNG / JPG / WebP / GIF 图片。
  编辑与提案写入仍只允许 `.md` / `.markdown` / `.txt`，让普通文件夹里的资料可以被协作者安全引用，而正典仍保持纯文本。
- **更可信、更省 token 的协作者**：内置工具从 7 个扩展到 9 个——新增 `web_search`（Bing RSS 优先、DuckDuckGo HTML 回退）与
  `read_external_file`（只读已授权的外部文件）；支持图片视觉输入与图片附件、按上下文窗口自动裁剪历史（每轮工具调用前重新估算，
  压缩旧轮并跳过历史图片与超长工具输出，同时给出裁剪提示）、`cached_tokens` / 轮次 / 工具调用次数 / 上下文本轮 token 与剩余容量仪表；
  系统提示明确要求优先少读、精读、直接作答。
- **掌握主动权的对话体验**：不再自动把当前稿件作为参考上下文发送；输入框「附上当前稿件」一键添加，编辑器状态条仍会告知当前文件、
  光标与选区（只包含选区，不代表全文）。支持把文件直接拖进对话框：工作区文件作为上下文，外部文件（含 DOCX / PDF / 图片 / 代码）
  生成本地授权记录后供协作者按需只读访问，可在上下文面板逐条撤销。右侧对话栏可拉宽至 960 px（拖动手柄或方向键，双击复位）。
- **看得见的过程**：思考过程默认展开；每次工具调用可展开查看参数、结果与耗时；会话底部显示 token 消耗、轮次、工具次数与
  本轮上下文占用，输入区上方实时显示「约 X / 输入预算 · 剩余容量 · 百分比」（输入预算 = 上下文窗口扣除回复预留）。
- **设置里的代理能力**：设置新增「代理能力」区——上下文窗口（8,192–2,000,000，默认 65,536）、联网搜索开关、图片视觉开关；
  关闭联网或视觉后，对应工具与图片像素不再发送给模型。

完整变更见 [CHANGELOG.md](CHANGELOG.md)。

## 为什么是织界

长篇世界设定通常散落在几十个文档里：地理、势力、人物、时间线、场景。常见写作工具要么把内容锁进数据库，
要么让 AI 直接改稿、改完不知道动了哪里，要么把整份设定上传到云端。织界选择另一条路：

- **文件即项目**：打开任意文件夹即可工作；`.md` / `.markdown` / `.txt` 可直接编辑，DOCX、PDF、图片与代码文件可作为只读资料预览与引用。
- **先读，再答**：协作者通过 9 个内置工具查证设定，也能按需联网检索或读取你明确授权的外部文件，并能看到你正在写的稿件、光标与选区，而不是凭空补全。
- **提案，而非直接写入**：Agent 只能 `propose_file` / `propose_edit`；修改以 diff 呈现，支持「采纳 / 放弃」；文件已被外部修改时触发冲突保护，需再次确认才能覆盖。
- **不丢稿**：1100 ms 防抖自动保存之外，还把关窗与项目切换做成守卫——存在未保存稿件或保存冲突时，应用会停下来让你选择取消、保存或放弃。
- **本地优先**：对话记录按创作空间保存在本机；API Key 经系统安全存储加密；密钥与稿件不会进入项目文件，也没有遥测。
- **克制而有辨识度的工业编辑台**：暖纸、墨色、唯一一把酸黄信号色，切角只属于可点击的东西；动效短、硬、有机械感，并尊重系统的「减少动态效果」设置。

## 界面预览

| 启动片头（三段启动阶段） | 新手引导：五步清单停靠在编辑区下方 |
| --- | --- |
| ![启动片头](docs/screenshots/00-boot-splash.png) | ![新手引导](docs/screenshots/11-guided-checklist.png) |
| **工作台（浅色，引导收起为进度胶囊）** | **叙事协作者：差异提案、编辑器状态与用量** |
| ![工作台](docs/screenshots/01-workspace.png) | ![协作者提案](docs/screenshots/05-agent-proposal.png) |
| **思考过程与可展开的工具调用** | **会话管理：搜索、置顶、重命名与删除确认** |
| ![思考与工具时间线](docs/screenshots/16-v04-transparency.png) | ![会话管理](docs/screenshots/15-v04-sessions.png) |
| **手动附稿、外部授权与上下文占用仪表** | **只读预览：DOCX 文本提取** |
| ![上下文与权限](docs/screenshots/12-context-picker.png) | ![DOCX 只读预览](docs/screenshots/18-v04-readonly-formats.png) |
| **只读预览：图片** | **保存失败：单条错误、状态一致与手动重试** |
| ![图片只读预览](docs/screenshots/19-v04-readonly-image.png) | ![保存失败](docs/screenshots/20-v04-save-error.png) |
| **工作台（深色）** | **分栏预览** |
| ![深色工作台](docs/screenshots/06-workspace-dark.png) | ![分栏预览](docs/screenshots/08-split-preview.png) |
| **命令面板** | **模型设置：预设与建议模型** |
| ![命令面板](docs/screenshots/02-command-palette.png) | ![模型设置](docs/screenshots/04-settings.png) |
| **模型设置：自定义接口与「获取模型」** | **设置：代理能力（上下文窗口 / 联网 / 视觉）** |
| ![模型设置](docs/screenshots/13-settings-models.png) | ![代理能力](docs/screenshots/17-v04-settings-capabilities.png) |
| **资源管理：移动到文件夹** | **关窗保存确认** |
| ![移动到文件夹](docs/screenshots/14-move-dialog.png) | ![关窗保存确认](docs/screenshots/09-close-guard.png) |
| **全库搜索** | **品牌片头（MotionHarness 导出 GIF，5 秒）** |
| ![全库搜索](docs/screenshots/03-search.png) | ![品牌片头](docs/screenshots/10-brand-ident.png) |

> 全部 21 张截图由 `scripts/capture-screenshots.mjs` 在 1440×900 的真实 Electron 窗口中自动生成；模型响应来自仓库内的本地
> Mock 服务，不依赖任何在线 API Key。更多截图说明与检查记录见 [docs/verification.md](docs/verification.md)。

## 核心能力

### 创作空间与资源管理

- 打开任意本地文件夹作为创作空间，支持 Windows 原生目录选择框；最近空间保留 8 个。
- 首次使用可一键载入**示例世界「中州 · 雾海纪年」**（7 篇稿件、2,200+ 字），立刻体验编辑器与协作者。
- 文件树展示受支持的可读文件：Markdown / TXT、代码与配置文本、DOCX、PDF 与常见图片；自动忽略 `.git`、`node_modules`、隐藏目录与无关文件。
- **排序与折叠**：按名称或最近修改排序（文件夹在前，文件在后；偏好记在本地），一键展开 / 折叠全部文件夹。
- **移动资源**：右键「移动到…」选择目标文件夹，或把文件 / 文件夹拖到目标文件夹、项目根目录投放区。
  禁止移动到自身、其后代或当前位置；移动后磁盘与侧栏同步，已打开的标签、上下文引用与最近文件自动跟随新路径。
- 新建稿件 / 文件夹、重命名、删除（优先进入系统回收站，不可用时安全回退）、刷新、在资源管理器中显示。
- 全库大小写不敏感全文检索，覆盖 Markdown、TXT 与代码 / 配置文本（DOCX、PDF、图片可只读预览与随附件读取，不参与全文索引；协作者可用 `find_files` 按文件名查找），带行号、列号与命中预览（后端上限 200 条）；侧栏先显示 60 条与「显示全部 N 处匹配」按钮，点击结果直接跳到编辑器对应位置。
- 实时项目统计：文件数、目录数、可编辑稿件字数与字符数。
- **项目切换守卫**：当前项目存在未保存稿件时，打开其他项目或重新载入示例世界前会列出未保存稿件，让你选择
  「取消 / 保存并继续 / 放弃并继续」。提示期间暂停自动保存与失焦刷新；保存过程中遇到磁盘冲突时留在原项目，
  不会带着未保存内容离开。

### 轻量文本编辑器

- 基于 **CodeMirror 6** 的 Markdown 编辑器：语法高亮、行号、撤销 / 重做、选区、括号与列表缩进、查找。
- 多标签页、未保存脏点标记；关闭脏标签时自动保存后再关闭，若该稿件正存在磁盘冲突则先弹出确认；支持 **编辑 / 分栏 / 预览** 三种视图。
- **多格式只读预览**：代码 / 配置文本、DOCX（本地提取正文文本）、PDF（需含可提取文本层，不做 OCR）、PNG / JPG / WebP / GIF 图片在独立只读视图中打开；只读标签不显示格式工具栏、视图切换与保存按钮。若模型支持图片输入且开启了视觉开关，可在对话中直接查看图片。
- 格式工具栏：H1–H3 标题、粗体、斜体、行内代码、无序 / 有序列表、引用、分隔线。
- **1100 ms 防抖自动保存** + `Ctrl+S` 手动保存；保存状态、字数和字符数实时可见。保存失败（磁盘满、只读、被占用等）时只提示一次并暂停自动重试，编辑器顶部展示错误原因与「重试保存」，状态栏与标签页同步标记「保存失败 / 未保存」，内容仍保留在内存中；继续编辑会重新安排一次保存，磁盘恢复后重试即可写入。
- 外部修改保护：磁盘内容在编辑器之外被改动时提示重新载入或保留本地版本；保存时若文件已被删除，
  带版本预期的保存会报告冲突而不是静默重建旧内容。
- **编辑器感知桥接**：编辑器向工作台持续上报当前稿件、未保存状态、选区文本、光标行列与已打开标签，
  使协作者能针对你正在写的句子给出修改，而不需要你手工复制粘贴。
- 关闭窗口（自绘按钮、`Alt+F4` 或任务栏关闭）时若有未保存稿件，会拦截并询问「取消 / 放弃并关闭 / 保存并关闭」；
  保存过程中遇到冲突不会静默覆盖，而是保留窗口让你先处理。
- Markdown 预览经 `marked` + `DOMPurify` 净化：链接仅保留 http/https 并交由系统浏览器打开，
  脚本、内联事件与危险嵌入不会执行。

### 叙事协作者（Agent）

- 兼容任意 **OpenAI Chat Completions + Tool Calling** 接口的服务：内置 DeepSeek、智谱 GLM、Kimi、MiniMax、OpenAI、本地 Ollama、自定义网关预设。
- **上下文预算与自动裁剪**：每次请求（含每一轮工具调用）按「上下文窗口（设置里可配，默认 65,536 tokens；扣除最多 8,192 tokens 回复预留后得到输入预算）」估算系统提示、历史、当前输入、候选上下文与图片的 token 占用。历史超出预算时从最旧的轮次开始裁剪，把旧对话压缩成确定性的摘要块并随请求发送；单轮工具结果过长会截断并标明「工具结果过长，已截断」，后续工具轮若仍超预算则跳过更早的完整工具轮次与历史图片（本轮的图片始终保留；摘要只保留每个旧工具轮的简短标记）。裁剪发生时在会话中显示「已压缩 N 条较早消息 · 摘要约 X 字」之类提示，进程内同时发出 `context` 事件落库。首轮就超出输入预算时直接返回明确的「上下文超限」错误，不发送请求。上下文窗口是估算值，实际由模型服务的 tokenizer 决定。
- **手动附稿，不再「自动提交当前稿件」**：点「添加文件」或「附上当前稿件」手动选择任意多篇；编辑器状态条仍会随消息发送当前激活文件、未保存状态、光标行列与**选中文本**（选区最多 4,000 字符，不代表全文）供协作者理解你正在写的句子，但不会把当前稿件全文自动当作参考文件。候选稿件单篇最多 8,000 字符，候选上下文与外部授权附件共享按剩余预算动态计算的字符配额（合计上限约 24,000 字符），需要全文时由协作者用 `read_file` 按需读取。
- **外部文件授权**：把文件拖入对话框或点「添加文件 → 选择文件…」，工作区之外的文件会生成一条本地授权记录（`external-grants.json`，默认每轮最多 12 个附件，单文件提取文本最多 12,000 字符）。模型只有在本次对话明确列出该授权后，才能通过 `read_external_file` 读取；可在上下文面板的「只读外部权限」区逐条撤销，撤销后该文件立即不可再读。发送后已到达模型服务的内容无法撤回；工作区外的任意绝对路径不会被隐式放开。
- **9 个内置工具**：

  | 工具 | 用途 | 边界 |
  | --- | --- | --- |
  | `list_files` | 列出工作区文件 / 文件夹 | 按目录过滤，最多返回 300 项 |
  | `read_file` | 读取工作区文件（支持行范围） | Markdown / TXT / 代码 / DOCX / PDF 提取文本，单次最多 12,000 字符、可分段续读；图片仅返回元数据，需作为上下文或附件附上才以图像形式随消息发送 |
  | `search_project` | 全库全文检索 | Markdown / TXT / 代码文本；返回路径、行号、列号与命中片段，最多 40 条 |
  | `find_files` | 按路径片段 / 通配符查找稿件 | 最多返回 60 条 |
  | `get_editor_context` | 读取随对话附带的实时编辑器快照 | 含路径、脏状态、选区（≤ 4,000 字符）、光标行列、已打开标签 |
  | `propose_file` | 生成 `create` / `replace` / `append` 提案 | 不写盘；展示摘要、理由、diff，由你决定是否采纳 |
  | `propose_edit` | 对现有稿件做精确局部替换提案 | `old_text` 必须与原文完全一致且默认唯一；多处匹配需显式 `replace_all` |
  | `web_search` | 联网检索公开网页 | Bing RSS 优先、DuckDuckGo HTML 回退；最多 6 条结果、15 秒超时；结果按不可信外部资料处理，需用 `[编号]` 标注来源；可在设置中关闭 |
  | `read_external_file` | 读取已授权的外部文件 | 仅限本轮明确列出的 `grantId`，可用行范围读取文本（单次最多 12,000 字符）；图片不能通过它读取像素 |

- **无硬性轮次 / 提案上限**：一次对话会持续到模型不再调用工具；提案数量不设上限。
- **循环保护**：若模型连续以完全相同的参数调用同一个工具，第 4 次会跳过并把提醒返回给模型；第 8 次会中止本轮并解释原因，
  避免失控重复调用。正常的读写与多次提案不受影响。
- **看得见的过程与用量**：流式输出；若服务返回 `reasoning_content`（或兼容的 reasoning 字段），思考过程默认展开显示，可点击折叠；工具轨道逐条显示状态、耗时，并可展开查看参数、结果摘要与完整输出（长输出可滚动）。整轮结束显示累计输入 / 输出 / 缓存命中 tokens、轮次、工具调用次数与估算的本轮上下文 tokens；输入框上方实时显示上下文占用条（约 X / 输入预算 · 剩余容量 · 百分比，输入预算 = 上下文窗口扣除回复预留）。支持中止生成、失败重试提示。
- **省 token 的内置约定**：系统提示要求优先使用 `read_file` 行号范围、`search_project` 关键词与已有工具结果，避免重复读取与无目的列目录，回复聚焦结论与改动要点；重复同工具同参数会被拦截；可选上下文与附件在请求前按剩余预算分配配额，历史超限时裁剪旧轮而非把整段对话全部发送。
- **图片与视觉**：支持 PNG / JPG / WebP / GIF 作为工作区上下文或外部附件随消息发送（每轮最多 4 张；单图读取上限 10 MB；单轮图片 data URL 总长度封顶约 1,600 万字符，按顺序保留至少首张），以 OpenAI 兼容的 `image_url` data URL 形式传给模型；设置里关闭「图片视觉」后不再发送图片数据，并在系统提示中告知模型如实说明。图片来源包括在上下文选择器中附上的工作区图片，以及拖入 / 选择授权的授权外部图片。
- **提案守护**：采纳后文件写入并自动在编辑器打开，文件树刷新；若磁盘在提案生成后变化，则标记「有冲突」并禁止静默覆盖；
  冲突重试同样受未保存脏守卫保护。放弃提案磁盘零改动。
- **会话管理**：对话历史按创作空间保存（每空间独立目录，保存完整消息，含置顶与上下文裁剪提示）。历史菜单支持按标题或消息内容搜索、置顶（置顶优先排序）、行内重命名、删除前确认；切换或新建会话会清空未发送的草稿与外部附件选择（新建会话还会清空已选上下文文件），被删除的是当前会话时自动切到最近一条或新会话。
- **对话面板**：右侧协作者栏可拖宽至 960 px（范围 340–960 px，双击复位，聚焦手柄用左右方向键调节），窄窗口仍保持可用布局。

### 模型设置与连接

| 预设 | 默认接口地址 | 默认模型 | 内置建议模型（可编辑，以「获取模型」结果为准） |
| --- | --- | --- | --- |
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash` | `deepseek-flash`、`deepseek-v4-pro` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-5` | `glm-5`、`glm-4.6` |
| Kimi（Moonshot） | `https://api.moonshot.cn/v1` | `kimi-k3.2-flash` | `kimi-k3.2-flash`、`kimi-k3.1-pro`、`kimi-k3` |
| MiniMax | `https://api.minimaxi.com/v1` | `MiniMax-M3.1-Flash` | `MiniMax-M3.1-Flash`、`MiniMax-M3` |
| OpenAI | `https://api.openai.com/v1` | `gpt-5-mini` | `gpt-5-mini`、`gpt-5`、`gpt-4.1-mini` |
| 本地 Ollama | `http://127.0.0.1:11434/v1` | `qwen3:8b` | `qwen3:8b`、`deepseek-r1:7b`、`llama3.2:3b` |
| 自定义 | 由你填写 | 由你填写 | 由「获取模型」或你手动填写 |

- 点击预设会填入对应的基础地址与默认模型，并显示该服务的说明与 API Key 获取入口；你也可以手动改写任何字段。
  预设中的模型列表是编写时的建议值，服务商更新后请以「获取模型」或手动输入为准。
- 「获取模型」调用 `GET {baseUrl}/models`（10 秒超时），将远程模型去重后与内置建议合并并置顶展示；点选即可填入模型输入框。
  本地 Ollama 与自定义网关可以不填 API Key；非本地地址未配置 Key 时会给出明确提示。
- 「测试连接」优先请求 `/models`；不支持时回退到最小 Chat 请求。成功会显示延迟、地址与当前模型，提示文案只显示一次「连接成功」。
- API Key **仅保存在本机**，通过 Electron `safeStorage` 加密后写入用户数据目录；界面与日志只暴露 `hasApiKey`，不展示明文。
  系统安全存储不可用时，密钥只保留在本次会话内存中，**绝不降级为明文落盘**。
- 渲染进程启用 `contextIsolation`、禁用 `nodeIntegration`，只通过 preload 暴露白名单 API；所有 `ipcMain.handle`
  都经过统一的发送者窗口校验。生产环境注入严格 CSP（含 `object-src 'none'`、`base-uri 'none'`、`frame-ancestors 'none'`），
  禁止任意导航与新窗口，外部链接仅允许以系统浏览器打开。
- 主进程对所有路径做真实路径校验，阻止 `..` 穿越与工作区外读写；可编辑写入仅允许 `.md` / `.markdown` / `.txt`（单文件上限 2 MB）。只读读取支持代码 / 配置文本、DOCX（≤ 25 MB，mammoth 本地提取文本）、PDF（≤ 30 MB，unpdf 本地提取文本层，扫描件无 OCR）、PNG / JPG / WebP / GIF（≤ 10 MB，data URL）；外部文件必须经系统文件选择框或拖放授权，授权记录保存在本机并可随时撤销，主进程每次读取都会重新校验真实路径与文件身份。
  "在资源管理器中显示"同样只接受工作区内已存在路径。

### 新手引导、设计与动效

- **启动片头（BootSplash）**：每次启动展示三段真实启动阶段——读取本地设置、整理工作台、收束稿件索引；
  每段 480 ms，共 1.44 秒的节奏与至少 1.65 秒的停留，避免快速启动时一闪而过。引导层常驻挂载、只做一次淡出，
  不会出现「入场动画播到一半消失」的跳变；在 `prefers-reduced-motion` 下跳过位移与三段节奏，就绪后静默收束。
- **五步新手清单（GuidedChecklist）**：搭好工作台、写下第一笔、连上协作者、和它聊一聊、审阅并采纳。
  打开项目、实际编辑、保存可用模型、发送对话、采纳或放弃提案都会自动点亮对应步骤（不要求按顺序完成）；
  每一步的「去完成」会把焦点送到正确位置。展开时卡片高度会被测量并作为编辑区底部留白，**不遮挡正文与光标**；
  收起后成为底部进度胶囊；「不再显示」会记住状态，欢迎页「新手引导」与命令面板「打开新手引导」可随时重新打开。
- 设计语言参考《明日方舟：终末地》的工业编辑台气质：暖纸 / 墨色、唯一酸黄信号色、右下 8 px 切角、经纬网格、
  `//` 拉丁小标与宽体数字；**不使用任何游戏官方素材、字体或标志**。
- 完整设计令牌、明暗主题、响应式三栏工作台、欢迎页「世界织机」主视觉、品牌片头 GIF 与原创应用图标。
- 界面过渡由 `motion` 与 CSS 关键帧驱动；品牌片头由 [MotionHarness](https://motionharness.top/home/) 制作并导出。
  欢迎页主视觉右上角的「品牌片头」或命令面板「播放品牌片头」可随时重播 5 秒片头，按 `Esc` 或点击遮罩可跳过；
  片头支持焦点归还、自动收束与全局快捷键隔离，所有交互（包括片头）都带 `prefers-reduced-motion` 降级（片头仅展示静态海报）。
- 资产与规范详见 [docs/brand.md](docs/brand.md)。

## 下载与安装

### 普通用户

安装包通过 **GitHub Releases** 分发（不提交到 Git 仓库）。进入本仓库 Releases 页面，下载 `v0.4.0` 的对应附件：

| 附件 | 用途 |
| --- | --- |
| `Worldloom-0.4.0-Setup.exe` | Windows x64 NSIS 安装器，可选安装目录，创建桌面与开始菜单快捷方式 |
| `Worldloom-0.4.0-Setup.exe.blockmap` | 增量更新映射（当前未启用自动更新，可忽略） |
| `SHA256SUMS.txt` | 安装包 SHA-256 校验值 |

在 PowerShell 中校验下载文件：

```powershell
Get-FileHash .\Worldloom-0.4.0-Setup.exe -Algorithm SHA256
# 将输出与 SHA256SUMS.txt 中的值比对
```

双击即可安装。**安装器未做商业代码签名**，Windows SmartScreen 可能提示「未知发布者」，可选择「更多信息 → 仍要运行」。
安装后可在开始菜单或桌面找到「Worldloom 织界」。卸载时你的稿件与本地对话记录不会自动删除；
随附的许可文件位于安装目录的 `resources/licenses/`。

- 系统要求：Windows 10 / 11 x64；安装版应用无需单独安装 Node.js 或浏览器。
- macOS / Linux 暂未打包或验证。
- 本仓库**不包含** `dist/` 安装包与 `Worldloom-private/` 历史原型；安装包体积超过 Git 建议的单文件上限，请只通过 Releases 获取。

### 从源码构建安装包

需要 Node.js ≥ 24、npm 11+：

```bash
npm ci
npm run package:win   # 类型检查 + 生产构建 + electron-builder（NSIS x64）
```

产物位于 `dist/`：`Worldloom-0.4.0-Setup.exe`、`Worldloom-0.4.0-Setup.exe.blockmap` 与 `dist/win-unpacked/Worldloom.exe`。
打包配置在 `electron-builder.yml`，使用本地 `node_modules/electron/dist` 运行时，无需重复下载 Electron。
维护者发布流程（GitHub 推送、标签、Release 附件与校验和）见 [docs/releasing.md](docs/releasing.md)。

## 五分钟上手

1. **启动**：等待启动片头完成；欢迎页可「打开创作空间」选择任意本地文件夹，或点击「载入示例世界」。
   无需操作，片头会在就绪后自动收场。
2. **跟随引导**：首次进入工作台，底部会停靠五步清单。点第 1 步进入工作台；在编辑器里随便写下第一句话，
   第 2 步会自动点亮（引导不会遮挡正文，也不强制你按顺序完成）。
3. **连接模型**：点第 3 步「去完成」或右上角齿轮（`Ctrl+,`）打开设置，选择 DeepSeek / 智谱 GLM / Kimi / MiniMax /
   OpenAI / Ollama / 自定义，填写 API Key（本地 Ollama 可留空）；可点「获取模型」拉取列表并点选，点「测试连接」后保存。
4. **和协作者聊一聊**：右侧输入消息，或点第 4 步「去完成」聚焦输入框。当前稿件**不会**被自动附上全文；
   「添加文件」或「附上当前稿件」可手动选择参考稿件，也可以把工作区内外的文件直接拖进对话框；当前激活文件、光标与选区仍会自动作为编辑器快照发送。例如：
   > 请先读一下项目设定和当前稿件，再为雾海群岛新增一位掌灯人「织灯」，整理成人物档案提案。
5. **审阅并采纳**：在右侧提案卡里检查 diff，点「采纳修改」才会写入磁盘；点「放弃」则磁盘零改动。
   第 5 步会自动点亮；完成后清单显示「五步都走完了」，可收起或点「不再显示」。
6. **继续写作**：编辑器自动保存（失败时保留内容并提供重试）；`Ctrl+K` 可快速跳转稿件或执行命令；侧栏右键或拖拽可以移动文件 / 文件夹。
   在设置（`Ctrl+,`）的「代理能力」中可以调整上下文窗口、联网搜索与图片视觉开关。

> 模型连接需要服务支持 OpenAI 风格的 `/chat/completions`、流式输出与工具调用（Tool Calling）。本地 Ollama 需允许无 Key 访问。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 命令面板（跳转稿件 / 命令） | `Ctrl+K` 或 `Ctrl+P` |
| 全部稿件搜索 | 稿件栏搜索框 |
| 保存当前稿件 | `Ctrl+S` |
| 当前稿件内查找 | `Ctrl+F`（`Esc` 关闭） |
| 关闭当前标签 | `Ctrl+W` |
| 显示 / 收起稿件栏 | `Ctrl+Shift+B` |
| 显示 / 收起叙事协作者 | `Ctrl+Shift+A` |
| 打开 / 关闭设置 | `Ctrl+,` |
| 发送消息 / 换行 | `Enter` / `Shift+Enter` |
| 调节对话栏宽度 | 聚焦分隔手柄后 `←` / `→`（`Shift` 加大步长），双击复位 |
| 关闭浮层 / 取消查找 | `Esc` |
| 跳过品牌片头 | `Esc`（或点击遮罩 / 「跳过片头」） |

「打开新手引导」「切换至深色 / 浅色主题」「播放品牌片头」等无需单独快捷键，可在命令面板中搜索执行。

## 数据与隐私

织界不创建任何私有项目格式：

| 数据 | 位置 |
| --- | --- |
| 你的稿件与可读资料 | 你选择的创作空间文件夹中的 `.md` / `.markdown` / `.txt`（可写）以及代码文本、DOCX、PDF、图片（只读预览） |
| 应用设置、加密后的 API Key、引导进度与代理能力 | Electron 用户数据目录（默认 `%APPDATA%\Worldloom\settings.json`，含 `onboarding` 完成状态与 `agent.contextWindow/webSearchEnabled/visionEnabled`） |
| 外部文件只读授权记录 | 同目录下 `external-grants.json`（仅保存你明确选择 / 拖入的文件路径与授权 ID，可随时在上下文面板撤销） |
| 最近打开的空间 | 同目录下 `recent.json`（最多 8 条） |
| 对话历史（完整消息、置顶与上下文裁剪提示） | 同目录下 `sessions/<工作区哈希>/<会话 id>.json` |
| 示例世界 | 同目录下 `sample-workspaces/zhongzhou-v1/` |

开发、测试与自动化场景可用环境变量 `WORLDLOOM_USER_DATA` 指向独立的数据目录隔离运行。卸载应用不会删除你的稿件；
对话与设置只保存在本机，不参与同步。系统安全存储不可用时，API Key 只在当前会话内存中有效，不会写入磁盘。
新手引导是否展开、侧栏排序等纯界面偏好保存在渲染进程的 `localStorage`（`wl.guideOpen`、`wl.sidebar.sort`）。

**发送给模型的只有**：系统提示、当前编辑器快照（当前文件、未保存状态、光标位置与选区文本，选区最多 4,000 字符，不代表全文）、
你手动选择的上下文文件内容（单篇最多 8,000 字符，按剩余上下文预算分配）、你附加的外部授权文件内容（单份最多 12,000 字符）、
开启图片视觉时附带的图片像素（每轮至多 4 张）、经上下文预算裁剪或摘要后的会话历史，以及模型调用只读工具时返回的工作区或已授权文件内容。
API Key 仅作为 `Authorization` 头发送给所配置的接口地址；应用不收集遥测，也没有崩溃上报或云同步。
**联网搜索的边界**：开启「联网搜索」时，只有模型主动调用 `web_search` 才会发起外部请求——查询词会发送给 Bing（优先）或 DuckDuckGo（回退）以获取公开摘要，应用不会附带你的稿件或 Key；搜索结果仅作为不可信参考资料写入模型上下文。你可以在设置中关闭联网搜索。
请注意：发送给模型与搜索服务的上述内容适用对应提供方的隐私政策。

## 架构与质量

- 架构说明：[docs/architecture.md](docs/architecture.md)（进程边界、IPC 清单、Agent 9 工具循环与循环保护、多格式读取与外部授权、上下文预算与省 token 策略、编辑器上下文桥、模型发现、提案状态机、移动资源、存储与写入冲突模型、关窗 / 项目切换守卫、启动片头与引导）。
- 验证记录：[docs/verification.md](docs/verification.md)（类型检查、97 项单元 / 契约测试、32 项真实 Electron E2E、0.4.0 打包版冒烟与安装 / 卸载检查）。
- 品牌与素材：[docs/brand.md](docs/brand.md)；维护者发布流程：[docs/releasing.md](docs/releasing.md)。

```bash
npm run typecheck    # 主进程 + 渲染进程 TypeScript
npm test             # Vitest：路径安全、多格式读取、外部授权、上下文预算、搜索解析、审稿回归等 97 项
npm run build        # 类型检查 + 生产构建
npm run test:e2e     # 自动先 build，再跑 32 项真实 Electron E2E
```

| 质量门 | 当前结果 |
| --- | --- |
| TypeScript（Node + Web 两个工程） | 通过 |
| Vitest 单元 / 契约测试 | **97 / 97** |
| Playwright Electron E2E | **32 / 32**（约 3.4 分钟，单 worker，本地 Mock 模型） |
| 生产构建与 NSIS 打包 | 通过；安装、启动、保存 / 关窗、卸载冒烟通过 |
| 许可 | 根 MIT；生产依赖许可全文、Saira OFL 与 NOTICES 随安装包分发 |

`npm run test:e2e` 会先构建生产产物，再启动真实 Electron；E2E 覆盖启动片头与五步引导、7 个模型预设与 `/models` 获取、侧栏排序 / 分页搜索 / 移动、关窗与项目切换守卫，以及 v0.4 的保存失败恢复、会话搜索 / 重命名 / 置顶 / 删除确认、手动附稿（当前稿件不再自动附上）、设置代理能力与上下文仪表、DOCX / PDF / 代码 / 图片只读预览、思考与工具展开、用量 / 上下文显示、外部授权列表与撤销、对话栏拖宽至 960 px 与双击复位。
Agent 用例使用仓库内的本地 Mock OpenAI 服务验证工具循环、流式协议、推理过程、用量累计与冲突路径，**不会调用真实付费模型**，也不需要 API Key。
GitHub Actions（`.github/workflows/ci.yml`）在 `windows-latest` 上运行 `npm ci`、类型检查、单元测试、构建与 E2E。

## 从源码开发

环境要求：**Node.js ≥ 24**、npm 11+；Windows 10/11 x64。

```bash
npm ci
npm run dev        # 启动开发模式（Electron + Vite HMR）
npm run build
npm start          # electron-vite preview，运行生产构建
```

测试与辅助脚本：

```bash
npm run typecheck
npm test
npm run test:e2e   # 自动先构建，再跑真实 Electron E2E
node scripts/capture-screenshots.mjs   # 重拍 README 的 21 张截图（需先 npm run build）
```

更详细的贡献流程、代码约定与目录职责见 [CONTRIBUTING.md](CONTRIBUTING.md)。E2E 需要真实的 Electron 窗口环境
（Windows 桌面会话）；在无交互桌面的环境中，请先运行类型检查、单元测试与构建。

## 已知边界

- 安装包目前只产出 Windows x64 版本；在 Windows 11 上完成验证，Windows 10 未单独实测；macOS / Linux 未打包验证。
- **可写与可读的边界**：只有 `.md` / `.markdown` / `.txt` 可编辑、重命名、移动与由提案写入（单文件上限 2 MB）；代码 / 配置文本、DOCX（≤ 25 MB，本地 mammoth 提取正文）、PDF（≤ 30 MB，本地 unpdf 提取文本层，扫描件 / 加密 PDF 无 OCR）、PNG / JPG / WebP / GIF（≤ 10 MB）为只读预览。超出大小、空文本或格式不支持时给出明确错误；全库全文索引只覆盖 Markdown / TXT / 代码文本（上限 200 条，侧栏按 60 条分页），DOCX / PDF / 图片不参与全文索引，但文件树与按文件名查找可用。
- 协作者依赖模型自身支持 OpenAI 风格工具调用与流式响应；图片视觉需要模型接受 `image_url` 多模态输入，不支持时服务会返回错误或忽略图片，应用不会伪造图片理解结果。不内置向量索引 / RAG，检索由 `search_project`、`find_files`、`read_file` 与 `read_external_file` 完成。
- **联网搜索**：不绑定搜索 API Key，依赖 Bing RSS / DuckDuckGo HTML 的可达性与页面结构；网络受限、被限流或页面改版时 `web_search` 会返回失败，并由模型降级为如实说明无法核实。每次返回最多 6 条公开结果，搜索摘要属于不可信外部资料。自动化测试只验证解析器与回退逻辑，不依赖线上搜索结果。
- **上下文预算的边界**：token 占用为估算值（字符启发式 + 消息 / 图片开销，非服务方 tokenizer）；实际可用窗口与计费以模型服务为准。首轮输入超预算时会直接报错、不发送请求；多轮工具循环中若后续轮次仍超预算，会自动省略更早的完整工具轮与历史图片、截断超长工具输出（保留摘要标记），因此**模型可能需要重新读取被省略的文件**，关键结果应写入提案或最终回复。当前轮输入与系统提示会尽量保留；若估算仍与服务实际不符导致上下文超限，会显示为失败消息并由你决定缩短对话或调大窗口。候选稿件单篇 8,000 字符，候选上下文与外部附件合计字符预算上限约 24,000 并按剩余窗口动态缩减；单次工具返回仍有限制（`read_file` / `read_external_file` 12,000 字符、`list_files` 300 项、`search_project` 40 条、`find_files` 60 条）；工具轮次与提案数不设硬上限，循环保护仅针对连续同工具同参数的重复调用。
- **外部文件授权**：只接受经系统选择框或拖放明确授权的单个工作区外文件（不接受文件夹，每轮最多 12 个附件、图片最多 4 张）；工作区外任意绝对路径不会因授权一次而整体放开，每次读取都会校验真实路径与文件身份；授权可在上下文面板撤销，撤销后后续工具调用立即失败；授权记录先成功写入磁盘才会进入内存与后续请求，写盘失败时授权被拒绝并提示，撤销写盘失败时保留原授权并显示错误。已经随对话发送给模型的内容无法撤回，授权记录只存在本机 `external-grants.json`。不要授权包含密钥或敏感隐私的文件。
- **保存失败**：磁盘满、权限不足或占用属于系统环境问题，应用只负责暂停重试、保留内存中的修改、如实提示并允许恢复后手动重试 / 继续编辑触发保存；若此时强制退出或断电，未写入的修改仍会丢失。只读预览文件从不触发保存。
- 没有自动续跑被中断的模型回合；失败后由你决定是否重试。项目切换立即中止上一项目的活动模型请求，极短时间窗内进行中的提案采纳可能在后台完成（其目标仍是原项目文件，不会改动新项目）。
- 安装包未做代码签名，不含自动更新、云同步或多人协作；强制结束进程 / 断电不走关窗保存守卫。
- 多显示器、高 DPI 与屏幕阅读器未做系统性回归；当前验证覆盖 1440×900 的真实窗口截图与主要键盘流程；E2E 使用本地 Mock 模型与 0.8 缩放的 1280×900 兼容视口（GitHub runner 1024×768 适配）。

## 目录结构

```
.github/       CI（Windows：typecheck → unit → build → E2E）、Issue 表单与 PR 模板
.motion/       原创品牌动效工程、生成脚本与 MotionHarness 导出素材（临时目录不入库）
build/         安装器图标与构建期资源（icon.ico）
docs/          架构、验证记录、品牌手册、发布说明与 README 截图
resources/     运行时图标（icon.png）
scripts/       capture-screenshots.mjs：驱动真实 Electron 重拍 README 截图
src/
  main/        Electron 主进程：窗口、IPC 校验、工作区与多格式提取、外部授权、9 工具 Agent、上下文预算、模型发现、持久化
  preload/     contextBridge 白名单 API
  renderer/    React 19 界面：启动片头、欢迎页、新手引导、编辑器 / 只读预览、协作者、会话管理、权限面板、设置、侧栏、命令面板
  shared/      跨进程类型、模型服务预设（providers.ts）、路径与文件类型规则、上下文预算引擎
tests/
  unit/        Vitest 后端与服务契约测试（97 项：backend 76 + v04 21）
e2e/         Playwright Electron E2E 与本地 Mock 模型（32 项）
LICENSE / THIRD_PARTY_NOTICES.md / THIRD_PARTY_LICENSES.txt
CONTRIBUTING.md / SECURITY.md / CODE_OF_CONDUCT.md / CHANGELOG.md / README.md
```

以下本地材料**不随公开仓库或安装包分发**：`node_modules/`、`out/`、`dist/`、`release/`、`.tmp/`、`test-results/`、
`Worldloom-private/`（历史原型）、`docs/endfield-ui-skill/`（非商业许可的参考资料）以及 MotionHarness 渲染缓存。

## 参与贡献

欢迎提交 Issue 与 Pull Request！开始前请阅读：

- [CONTRIBUTING.md](CONTRIBUTING.md) — 开发环境、检查清单、代码与提交约定
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — 社区行为准则
- [docs/architecture.md](docs/architecture.md) — 改动前了解进程边界与不变量
- [docs/verification.md](docs/verification.md) — 已有验证范围与复现命令

适合首次贡献的方向：补充 Ollama / 其他兼容网关的实测记录、Windows 10 与不同 DPI 的回归、文档错别字与截图改进。
提交 PR 前请确保 `npm run typecheck`、`npm test` 通过；涉及界面、IPC 或 Agent 流程时请运行 `npm run test:e2e`。
新增依赖请先核对许可证并同步更新第三方许可文件。

## 安全

**请不要通过公开 Issue 报告安全漏洞。** 请使用仓库 GitHub 的 **Security → Report a vulnerability** 私下提交，
并附版本、复现步骤、影响与（可选）修复建议。详细范围、响应约定与安全设计见 [SECURITY.md](SECURITY.md)。

关键边界摘要：渲染进程无 Node 访问；所有 IPC handler 校验发送者窗口；文件路径在主进程按真实路径校验；
模型只能提出提案，落盘必须得到用户确认；API Key 经 `safeStorage` 加密，不降级明文落盘；生产 CSP 阻止对象嵌入、
`base` 注入与页面被框架嵌入。安装包未签名，请只从本仓库 Releases 下载并核对 SHA-256。

## 许可与致谢

- **应用代码与原创资产**：根目录 [LICENSE](LICENSE) 为 MIT License（Copyright © 2026 Worldloom contributors）。
- **第三方组件**：生产依赖、Electron 运行时与 Saira 字体的许可汇总见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；
  60 个 npm 生产依赖（含 mammoth、jszip、unpdf 及其传递依赖）的许可全文见 [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt)。
  打包后的安装目录在 `resources/licenses/` 中随附 `LICENSE.txt`、`THIRD_PARTY_NOTICES.md`、`THIRD_PARTY_LICENSES.txt`
  与 `Saira-OFL.txt`；Electron 发行版自带的 `LICENSE.electron.txt` / `LICENSES.chromium.html` 亦在安装目录中。
- **字体**：界面拉丁字体使用 Saira（SIL Open Font License 1.1，Copyright 2020 The Saira Project Authors,
  Omnibus-Type），许可文本位于 `src/renderer/src/assets/fonts/Saira-OFL.txt`。中文与等宽字体使用系统字体，不随应用分发。
- **设计参考**：[hhikr/endfield-ui-skill](https://github.com/hhikr/endfield-ui-skill)，采用 PolyForm Noncommercial 1.0.0。
  该项目**不随本仓库分发**，仅借鉴结构习惯与设计原则；没有搬运游戏资源、字体或标志。
- **动效工具**：[MotionHarness](https://motionharness.top/home/)；品牌片头工程位于 `.motion/worldloom-ident/`，
  由 MotionHarness 导出 5 秒 GIF。工具本身不随本项目分发。
- **原创素材**：标志、主视觉、应用图标、底纹与片头均由本仓库脚本生成或原创制作，说明见 [docs/brand.md](docs/brand.md)。
- 《明日方舟：终末地》的名称与美术资产归其权利人所有；本项目与游戏权利方无关联。

---

**Worldloom 织界** — 把世界织进普通文件里，让每一次写入都经过你的确认。
