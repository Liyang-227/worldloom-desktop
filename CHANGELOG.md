# Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 Semantic Versioning。

## [Unreleased]

详见 GitHub 上的后续提交与 Issue。

## [0.2.0] - 2026-12-24

首个面向公开仓库的版本：把"写作空间"还原为本地普通文件夹，以轻量编辑器和可审阅的 Agent 提案
完成长线世界设定创作。

### Added

- **创作空间**：打开任意本地文件夹、载入示例世界「中州 · 雾海纪年」、最近 8 个项目、文件树/
  搜索/新建/重命名/删除/回收站、项目统计与资源管理器定位。
- **轻量编辑器**：CodeMirror 6 Markdown 编辑、多标签、编辑/分栏/预览、格式工具栏与查找；
  1100 ms 防抖自动保存、`Ctrl+S`、外部修改冲突保护；Markdown 预览经 `marked` + `DOMPurify` 净化。
- **叙事协作者**：兼容 OpenAI Chat Completions + Tool Calling 的流式 Agent，四个只读/提案工具
  （`list_files`、`read_file`、`search_project`、`propose_file`），提案统一 diff、逐条采纳/放弃，
  冲突不静默覆盖，按工作区保存会话历史。
- **安全与设置**：DeepSeek / OpenAI / Ollama / 自定义接口预设、测试连接、模型/温度/主题设置；
  API Key 经 `safeStorage` 加密且绝不降级明文落盘；严格 CSP、导航拦截、统一 IPC sender 校验。
- **保存与关窗守卫**：脏标签关闭前尝试保存（冲突需确认）；自定义关闭按钮、`Alt+F4` 与原生关闭
  统一拦截，支持取消 / 放弃并关闭 / 保存并关闭；保存冲突时保持窗口并解释原因。
- **项目切换守卫**：存在未保存稿件时切换或重新载入项目需先选择取消、保存并继续或放弃并继续；
  提示期间暂停自动保存与失焦刷新，保存遇到冲突不会继续切换。
- **设计与动效**：暖纸 / 墨色 / 酸黄信号色、切角与网格的工业编辑台视觉；原创图标、主视觉、
  字标与 Saira 字体；`motion` 界面过渡与 MotionHarness 导出的 5 秒品牌片头（显式触发、可跳过、
  自动收束、全局快捷键隔离、`prefers-reduced-motion` 降级）。
- **工程化**：Electron 39 + React 19 + TypeScript 5.9 + electron-vite；Vitest 61 项单元/契约测试、
  Playwright 18 项真实 Electron E2E（含本地 Mock OpenAI 服务）；NSIS x64 安装包与许可随包分发；
  MIT 许可、贡献指南、安全策略、Issue/PR 模板、GitHub Actions CI 与发布说明。

### Fixed

- 审阅修复：提案冲突重试也经过未保存脏守卫，不再可能覆盖编辑器中的新输入。
- 审阅修复：已存在的文件被外部删除后，带数值 `expectedMtime` 的保存返回冲突而不是静默重建；
  仅显式新建语义才会重建。
- 审阅修复：资源管理器定位只接受工作区内已存在的相对路径，不再接受任意本机绝对路径。
- 审阅修复：补全生产 CSP 的 `object-src` / `base-uri` / `frame-ancestors` 限制。
- 审阅修复：设置页连接提示不再重复出现「连接成功：连接成功」。
- 测试修复：重命名弹窗的延迟聚焦不再吞掉刚输入的首批字符；关窗 E2E 等待真实关闭事件的竞态。
- 文档与打包修复：移除与 MIT 不兼容的非商业参考目录；本机路径脱敏；Saira OFL 与第三方许可全文
  随安装包分发；架构与验证文档中的版本、命令、计数和路径与实现对齐。

### Verification

- `npm run typecheck` 通过；Vitest **61 / 61**；Playwright **18 / 18**（1.2 min）；
  `npm run package:win` 与安装、启动、保存并关闭、卸载冒烟通过。详见
  [docs/verification.md](docs/verification.md)。
