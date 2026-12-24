# 发布说明 / Releasing

面向维护者：如何把 Worldloom 织界 v0.2.0 上传到 GitHub，并发布 Windows 安装包。

> 命令与链接中的 `owner/repo` 请替换为实际 GitHub 仓库；上传目录已初始化 `main` 分支并完成首个提交，但尚未设置远程地址。

## 1. 上传前检查

建议在按 README「目录结构」排除本机材料后的干净源码目录中执行。上传仓库不应包含 `node_modules/`、`out/`、`dist/`、
`.tmp/`、`test-results/`、真实用户数据或任何本机密钥。

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run test:e2e        # 会再次 build 后再跑 18 项真实 Electron E2E
```

确认以下内容不会进入 Git：

- `node_modules/`、`out/`、`dist/`、`release/`、`test-results/`、`playwright-report/`、`*.tsbuildinfo`
- `.tmp/`、`Worldloom-private/`、`docs/endfield-ui-skill/`、`.motion/**/.tmp/`、`.motion/**/.mh/`
- `.env*`（除示例文件）、`.vscode/`、`.idea/`、真实用户数据与任何 API Key

`dist/Worldloom-0.2.0-Setup.exe` 约 107 MiB，超过 Git 建议的 100 MiB 单文件限制，因此**不提交到 Git**，
改由 GitHub Releases 的附件分发（Releases 单个附件上限 2 GiB，足够使用）。

## 2. 推送到 GitHub

```bash
# 上传目录已经完成 git init -b main、git add . 与首次提交（作者为占位身份 Worldloom，
# 可用 git commit --amend --reset-author 改成自己的身份）。若从空白目录重新开始，才需要：
# git init -b main && git add . && git commit -m "chore: release Worldloom v0.2.0"
git remote add origin https://github.com/<owner>/<repo>.git
git push -u origin main
```

推送后：

1. 在仓库 **Settings → Actions** 确认工作流可用，`CI` 应显示 `Verify (Windows x64)` 通过。
2. 在 **Settings → Security** 开启 Private vulnerability reporting（与 `SECURITY.md` 对应）。
3. 打开 **Discussions**（可选），便于使用问答。
4. 按需创建 `bug` / `enhancement` 等标签（Issue 模板不依赖预置标签）。
5. 如需 CI 徽章，可在 README 标题下加入 `https://github.com/<owner>/<repo>/actions/workflows/ci.yml/badge.svg`。

## 3. 生成安装包与校验和（Windows x64）

在干净的 Windows 构建机上：

```powershell
npm ci
npm run package:win
cd dist
Get-FileHash .\Worldloom-0.2.0-Setup.exe -Algorithm SHA256 | Format-List
```

将输出的哈希写入 `dist/SHA256SUMS.txt`（一行即可）：

```text
<64 位十六进制哈希>  Worldloom-0.2.0-Setup.exe
```

产物位于 `dist/`：

- `Worldloom-0.2.0-Setup.exe` — NSIS x64 安装器，可选安装目录、创建桌面与开始菜单快捷方式；
- `Worldloom-0.2.0-Setup.exe.blockmap` — 增量更新映射（当前未启用自动更新，可一起上传）；
- `win-unpacked/Worldloom.exe` — 免安装的完整目录。

打包后请确认安装目录 `resources/licenses/` 中存在：

- `LICENSE.txt`
- `THIRD_PARTY_NOTICES.md`
- `THIRD_PARTY_LICENSES.txt`
- `Saira-OFL.txt`

安装器目前未做代码签名，Windows SmartScreen 可能显示「未知发布者」；请在 Release Notes 如实说明。

## 4. 安装包冒烟

1. 在干净用户目录静默安装：

   ```powershell
   Start-Process .\Worldloom-0.2.0-Setup.exe -ArgumentList @('/S', "/D=$env:TEMP\wl-release-test") -Wait
   ```

2. 启动 `%TEMP%\wl-release-test\Worldloom.exe`，验证：载入示例世界、输入并保存、关窗守卫、
   品牌片头、设置页测试连接（可用本地 Mock 或真实接口）、`resources/licenses/` 文件存在。
3. 卸载：`& "$env:TEMP\wl-release-test\Uninstall Worldloom.exe" /S`，确认安装目录已移除。
   脚本测试建议通过 `WORLDLOOM_USER_DATA` 指向独立临时目录，避免污染真实配置。

当前验证结果与数量见 [verification.md](verification.md)。

## 5. 打标签并发布 GitHub Release

```bash
git tag -a v0.2.0 -m "Worldloom 织界 v0.2.0"
git push origin v0.2.0
gh release create v0.2.0 \
  dist/Worldloom-0.2.0-Setup.exe \
  dist/Worldloom-0.2.0-Setup.exe.blockmap \
  dist/SHA256SUMS.txt \
  --title "Worldloom 织界 v0.2.0" \
  --notes-file CHANGELOG.md
```

也可以在 GitHub 网页 **Releases → Draft a new release** 中选择 `v0.2.0` 标签并手动上传上述三个附件，
正文可直接取 `CHANGELOG.md` 的 `[0.2.0]` 小节。发布后把 Release 页面链接填入 README 的下载说明即可。

## 6. 版本升级清单

- 更新 `package.json`、`package-lock.json`、README 标题与文档中的版本（`0.2.0` 出现处）。
- 更新 `CHANGELOG.md` 新增版本小节并保留旧版本。
- 重新运行构建、61 项单元测试、18 项 E2E 与打包冒烟；更新 `docs/verification.md` 的日期、耗时、
  安装包大小 / 哈希与截图（如界面变化）。
- 若变更了依赖，重新生成 `THIRD_PARTY_LICENSES.txt` 并核对 `THIRD_PARTY_NOTICES.md`、`electron-builder.yml`。
- 确认 `.gitignore` 仍在排除本机材料与构建产物。
