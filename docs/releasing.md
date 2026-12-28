# 发布说明 / Releasing

面向维护者：如何把 Worldloom 织界 v0.4.0 上传到 GitHub，并发布 Windows 安装包。

> 目标仓库：`Liyang-227/worldloom-desktop`（SSH：`git@github.com:Liyang-227/worldloom-desktop.git`）。
> 上传目录应是一个**只包含源码、测试、文档、品牌源文件与发布材料**的干净副本，保留完整 Git 提交历史；不要把开发目录
> （含 `node_modules/`、`out/`、`dist/`、`.tmp/` 等）直接推送。
> 如果仓库名或所有者不同，请替换下文的 `Liyang-227/worldloom-desktop`。

## 1. 上传前检查

上传目录必须从源码目录同步得到，**不应包含**：`node_modules/`、`out/`、`dist/`、`release/`、`.tmp/`、`test-results/`、
`playwright-report/`、`*.tsbuildinfo`、`*.log`、`Worldloom-private/`、`docs/endfield-ui-skill/`（非商业许可参考，不随 MIT 仓库分发）、
`.motion/**/.tmp/`、`.motion/**/.mh/`、`.env*`、真实用户数据与任何 API Key。

在干净目录中执行：

```bash
npm ci --ignore-scripts --no-audit --no-fund   # 校验 lockfile 可复现；CI 使用完整 npm ci
npm run typecheck
npm test                                       # 97 项单元 / 契约测试（76 backend + 21 v04）
npm run build
npm run test:e2e                               # 会再次 build，随后跑 32 项真实 Electron E2E（约 3.4 分钟）
```

`dist/Worldloom-0.4.0-Setup.exe` 约 112 MiB，超过 Git 建议的单文件 100 MiB 限制，因此**不提交到 Git**，
改由 GitHub Releases 的附件分发（Releases 单个附件上限 2 GiB，足够使用）。

同步命令示例（Windows；`robocopy` 的 `/MIR` 会镜像删除，务必先把两个目录换成你自己的路径，并通过 `/XD` 排除 `.git` 等不必要目录）：

```powershell
$src = "<源码目录>"
$dst = "<干净上传目录>"
robocopy $src $dst /MIR `
  /XD node_modules out dist release .tmp test-results playwright-report Worldloom-private `
      "docs\endfield-ui-skill" ".motion\worldloom-ident\.tmp" ".motion\worldloom-ident\.mh" `
      ".git" `
  /XF *.tsbuildinfo *.log .DS_Store
```

同步后在 `worldloom-desktop` 检查 `git status --short`，确认没有构建产物、缓存或本机材料被纳入。`docs/endfield-ui-skill/` 仅作为
设计与动效规范参考，其 PolyForm Noncommercial 许可与 MIT 不兼容，**不随仓库分发**；如需阅读请在本地另行获取。

## 2. 推送到 GitHub

仓库已存在于 GitHub（Public，默认分支 `main`，不要自动生成 README / .gitignore / License）。本机 SSH 已验证可用：

```bash
ssh -T git@github.com                  # Hi Liyang-227! You've successfully authenticated...
```

若需要在新机器上重新关联：

```bash
git remote add origin git@github.com:Liyang-227/worldloom-desktop.git   # 已存在则跳过
```

在上传目录提交并推送：

```bash
git add -A
git status --short
git commit -m "chore: release Worldloom v0.4.0"
git tag -a v0.4.0 -m "Worldloom 织界 v0.4.0"
git push origin main
git push origin v0.4.0
```

推送后：

1. 在仓库 **Actions** 等待 `CI` 的 `Verify (Windows x64)` 通过（typecheck、97 单测、build、32 E2E），失败先用
   `gh run view <id> --log-failed` 定位；不要把失败状态当作已发布。
2. 在 **Settings → Security** 保持 Private vulnerability reporting 开启（与 `SECURITY.md` 对应）。
3. **Discussions**、Issue 标签（`bug` / `enhancement`）按需开启，模板不依赖预置标签。
4. README 已包含 CI 与 Latest release 徽章。

> 说明：git 提交作者取自你本机的 `git config user.name / user.email`。如果不希望公开真实邮箱，请在首次提交前或 amend 时改用
> GitHub 提供的 noreply 地址。

## 3. 生成安装包与校验和（Windows x64）

在干净的 Windows 构建机上：

```powershell
npm ci
npm run package:win
cd dist
Get-FileHash .\Worldloom-0.4.0-Setup.exe -Algorithm SHA256 | Format-List
```

将输出的哈希写入 `dist/SHA256SUMS.txt`（一行即可）：

```text
<64 位十六进制哈希>  Worldloom-0.4.0-Setup.exe
```

产物位于 `dist/`：

- `Worldloom-0.4.0-Setup.exe` — NSIS x64 安装器，可选安装目录、创建桌面与开始菜单快捷方式；
- `Worldloom-0.4.0-Setup.exe.blockmap` — 增量更新映射（当前未启用自动更新，可一起上传）；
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
   Start-Process .\Worldloom-0.4.0-Setup.exe -ArgumentList @('/S', "/D=$env:TEMP\wl-release-test") -Wait
   ```

2. 启动 `%TEMP%\wl-release-test\Worldloom.exe`，验证：启动片头 → 欢迎页 → 新手引导五步 → 载入示例世界 → 模型设置（7 预设、
   「获取模型」、保存）→「代理能力」保存 → 协作者提案 → 采纳 → 编辑后关闭并「保存并关闭」→ `resources/licenses/` 文件存在。
   脚本测试请通过 `WORLDLOOM_USER_DATA` 指向独立临时目录，避免污染真实配置。
3. 卸载：`Start-Process "$env:TEMP\wl-release-test\Uninstall Worldloom.exe" -ArgumentList '/S' -Wait`，确认安装目录已移除。

当前验证结果与数量见 [verification.md](verification.md)。

## 5. 打标签并发布 GitHub Release

使用 GitHub CLI（本机可下载独立 `gh.exe` 到 `.tmp/gh/`，完成 `gh auth login --hostname github.com --web`）：

```bash
git tag -a v0.4.0 -m "Worldloom 织界 v0.4.0"
git push origin v0.4.0
gh release create v0.4.0 \
  dist/Worldloom-0.4.0-Setup.exe \
  dist/Worldloom-0.4.0-Setup.exe.blockmap \
  dist/SHA256SUMS.txt \
  --title "Worldloom 织界 v0.4.0" \
  --notes-file release-notes.md
```

`release-notes.md` 取 `CHANGELOG.md` 的 `[0.4.0]` 小节并加上下载说明、SHA-256 与验证摘要（安装包由 CI 之外的本地打包产生，
请在发布前核对哈希）。

网页发布步骤：打开 `https://github.com/Liyang-227/worldloom-desktop/releases/new`，选择标签 `v0.4.0`，标题填
`Worldloom 织界 v0.4.0`，正文取 `CHANGELOG.md` 的 `[0.4.0]` 小节，并上传：
`Worldloom-0.4.0-Setup.exe`、`Worldloom-0.4.0-Setup.exe.blockmap`、`SHA256SUMS.txt`。
发布后确认 Release 页面可公开访问，且附件下载链接返回 `200` / 正确的 `Content-Length`。

## 6. 版本升级清单

- 更新 `package.json`、`package-lock.json`、README 标题与文档中的版本号。
- 更新 `CHANGELOG.md` 新增版本小节并保留旧版本。
- 重新运行构建、97 项单元测试、32 项 E2E 与打包冒烟；更新 `docs/verification.md` 的日期、耗时、
  安装包大小 / 哈希与截图（如界面变化）。
- 若变更了依赖，重新生成 `THIRD_PARTY_LICENSES.txt` 并核对 `THIRD_PARTY_NOTICES.md`、`electron-builder.yml`。
- 确认 `.gitignore` 仍在排除本机材料与构建产物。
- 更新 `docs/releasing.md` 的版本号与安装包文件名。
