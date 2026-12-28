# 第三方组件与素材声明 / Third-Party Notices

Worldloom 织界 0.4.0 在运行时使用下列开源组件、字体与 Electron 运行时。
除本文件列出的第三方组件外，本仓库的应用源码、界面设计与原创视觉资产以根目录
[LICENSE](LICENSE)（MIT）发布。各第三方组件仍适用其自身许可。

## 随安装包分发的组件

### npm 生产依赖（60 个，含传递依赖）

完整许可全文见 [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt)，Windows 安装后在
`resources/licenses/THIRD_PARTY_LICENSES.txt` 可查看；下表为直接依赖与分组摘要。

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| `react` / `react-dom` / `scheduler` | 19.3.1 / 19.3.1 / 0.28.0 | MIT |
| `@codemirror/commands` | 6.11.2 | MIT |
| `@codemirror/lang-markdown` | 6.5.3 | MIT |
| `@codemirror/language` | 6.13.1 | MIT |
| `@codemirror/search` | 6.7.3 | MIT |
| `@codemirror/state` | 6.7.6 | MIT |
| `@codemirror/view` | 6.44.5 | MIT |
| `@lezer/highlight` | 1.2.5 | MIT |
| `marked` | 16.4.2 | MIT |
| `dompurify` | 3.5.2 | MPL-2.0 OR Apache-2.0 |
| `motion`（含 `framer-motion`、`motion-dom`、`motion-utils`） | 12.43.0 / 12.39.0 | MIT |
| `lucide-react` | 0.468.0 | ISC |
| `diff` | 8.0.4 | BSD-3-Clause |
| `mammoth`（DOCX 文本提取） | 1.13.1 | BSD-2-Clause |
| `jszip`（mammoth 依赖） | 3.10.2 | MIT OR GPL-3.0-or-later（本项目按 MIT 使用） |
| `unpdf`（PDF 文本提取，内置 pdf.js 构建） | 3.1.0 | MIT；随包附带的 PDF.js / Brotli / JBIG2 / OpenJPEG / QCMS 许可见许可全文 |
| `@xmldom/xmldom`（mammoth 依赖） | 0.8.15 | MIT |
| `argparse`（mammoth 依赖） | 3.0.5 | PSF-2.0 |
| `pako` / `underscore` / `readable-stream` / `lie` / `immediate` 等 mammoth / jszip 传递依赖 | 见许可全文 | MIT（`pako` 为 MIT AND Zlib） |
| `duck` / `lop` / `option` / `dingbat-to-unicode` | 见许可全文 | BSD / BSD-2-Clause |
| `isarray` | 1.0.0 | MIT（npm 分发包未附独立许可文件，按 package.json 声明） |
| 其余 MIT / ISC 传递依赖（`@codemirror/*` 的 `@lezer/*` 依赖及 `crelt`、`style-mod`、`w3c-keyname`、`@marijn/find-cluster-break`、`@types/trusted-types`、`inherits`、`safe-buffer`、`base64-js`、`core-util-is`、`string_decoder`、`util-deprecate`、`process-nextick-args`、`setImmediate`、`xmlbuilder` 等） | 见许可全文 | MIT / ISC |
| `tslib` | 2.9.1 | 0BSD |

### 运行时与字体

- **Electron 39（含 Chromium 与 Node.js 运行时）**：Electron 以 MIT 许可发布；
  Chromium、Node.js 等组件适用各自许可。安装目录随 Electron 发行版附带
  `LICENSE.electron.txt`、`LICENSES.chromium.html` 等文件。
- **Saira 字体**：SIL Open Font License 1.1，Copyright 2020 The Saira Project Authors
  (Omnibus-Type)。许可文本随仓库位于
  `src/renderer/src/assets/fonts/Saira-OFL.txt`，安装后在
  `resources/licenses/Saira-OFL.txt` 可查看。中文与等宽字体使用操作系统字体，不随应用分发。
- **标记渲染与净化**：`marked`（MIT）与 `DOMPurify`（MPL-2.0 OR Apache-2.0）均在打包后的
  渲染层代码中运行，许可全文包含在上述许可文件中。

### 开发与测试工具（不随最终用户安装包分发）

`electron-builder`（MIT）、`electron-vite`（MIT）、`Vite`（MIT）、`TypeScript`（Apache-2.0）、
`Vitest`（MIT）、`Playwright`（Apache-2.0）、`sharp`（Apache-2.0）及其传递依赖仅用于开发、
测试和打包；它们不包含在 `resources/app.asar` 的运行时依赖中。

## 设计与素材致谢

- 界面结构习惯与设计原则参考了 [hhikr/endfield-ui-skill](https://github.com/hhikr/endfield-ui-skill)
  （PolyForm Noncommercial 1.0.0）。该仓库**不随本仓库或安装包分发**，仅作为设计参考；
  本项目的界面代码、图标、主视觉与品牌片头均为独立实现或原创资产。
- 品牌动效使用 [MotionHarness](https://motionharness.top/home/) 制作并导出；使用工具不代表
  获得该工具或其素材的任何授权，MotionHarness 本身不随本项目分发。
- 《明日方舟：终末地》的名称与美术资产归其权利人所有；本项目未使用任何游戏官方素材、字体或标志。

## 关于许可全文

[THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) 由 `package-lock.json` 中全部生产依赖的
`LICENSE*` 文件原文拼接生成；若某个包未附带独立许可文件，会在该条目注明。该文件是许可文本的
汇编，不改变任何组件的许可条款。若你在再分发时修改了依赖集合，请重新核对并更新本文件。
