# 参与贡献 / Contributing

感谢你愿意改进 Worldloom 织界。提交 Issue 或 Pull Request 前，请先读
[README](README.md)、[架构说明](docs/architecture.md) 与 [安全策略](SECURITY.md)。

## 开发环境

- Windows 10/11 x64（当前唯一验证与打包平台）
- Node.js 24 或更高版本、npm 11+
- 首次准备：`npm ci`

常用命令：

```bash
npm run dev            # Electron + Vite 开发模式
npm run typecheck      # 主进程与渲染进程 TypeScript 检查
npm test               # Vitest：单元 / 契约测试（61 项）
npm run build          # 类型检查 + 生产构建（输出 out/）
npm run test:e2e       # 先 build，再运行真实 Electron E2E（18 项，约 1–2 分钟）
npm run package:win    # 生成 dist/Worldloom-0.2.0-Setup.exe 与 dist/win-unpacked/
```

`npm run test:e2e` 会自己先执行构建，不需要手动 `build`。E2E 以单 worker 逐项启动 Electron，
使用独立临时用户目录；Agent 用例连接 `tests/e2e/mock-lm.ts` 的本地 Mock OpenAI 服务，不会产生
真实模型费用，也不需要 API Key。更多说明见 [docs/verification.md](docs/verification.md)。

## 修改哪里

| 区域 | 位置 | 注意 |
| --- | --- | --- |
| 主进程 / 安全边界 | `src/main/` | 路径解析、IPC 校验、写入冲突、存储与 Agent 都在这里；改动需配单元测试 |
| Preload 白名单 | `src/preload/`、`src/shared/types.ts` | 新增 IPC 必须同步类型、preload、主进程校验与测试 |
| 渲染层 | `src/renderer/src/` | React 19 + CodeMirror 6 + `motion`；视觉规范见 `docs/brand.md` |
| 测试 | `tests/unit/`、`tests/e2e/` | 修 bug 请附回归测试；行为变化同步更新文档 |
| 文档 / 品牌 | `docs/`、`.motion/`、`build/`、`resources/` | 原始素材、许可与生成脚本需保持一致 |

## 代码与提交约定

- 使用 TypeScript 严格模式，避免 `any` 和无说明的 `@ts-ignore`；新增依赖需说明必要性并核对许可。
- 保持"写入必须由用户确认"与"所有路径在主进程校验"两条不变量；不要让渲染进程直连文件系统。
- 遵循现有命名与视觉令牌，不引入未经授权的第三方美术素材、字体或商标。
- 提交信息建议使用 Conventional Commits（如 `fix(editor): ...`、`docs: ...`），一个 PR 聚焦一个主题。
- 不要提交 `node_modules/`、`out/`、`dist/`、`.tmp/`、真实用户数据或任何 API Key。
  `docs/endfield-ui-skill/` 与 `Worldloom-private/` 已在 `.gitignore` 中排除。

## Pull Request 检查清单

- [ ] `npm run typecheck` 通过
- [ ] `npm test` 通过（行为变化附新测试）
- [ ] `npm run test:e2e` 通过（涉及界面 / IPC / Agent 流程时）
- [ ] 文档与截图已同步（必要时附上前后的截图）
- [ ] 未提交密钥、个人路径或本地参考素材
- [ ] 同意以 MIT 许可贡献你的改动

## 报告问题

- 使用 GitHub Issue 模板提交 bug 或功能建议，附版本、系统版本、复现步骤、期望/实际结果与日志。
- 安全问题**不要**公开开 Issue，请按 [SECURITY.md](SECURITY.md) 私下报告。
- 请遵守 [行为准则](CODE_OF_CONDUCT.md)。
