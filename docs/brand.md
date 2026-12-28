# Worldloom（织界）品牌视觉与动效手册

> 适用范围：`src/renderer/public/brand/**`、`src/renderer/public/motion/**`、`resources/**`、`build/**`、`.motion/**`。
> 本文件是视觉规范与资产台账，不进入任何产品界面文案。
> 版本说明：本手册记录 v0.2.0 定稿的品牌资产；已导出的品牌片头 GIF / 海报页脚仍为 `V0.2.0`，v0.3.0 与 v0.4.0 沿用同一套视觉与片头素材，
> 应用内版本号（欢迎页、状态栏、`package.json`）以 `0.4.0` 为准。启动片头、新手引导、设置页与 v0.4 的对话透明化 / 会话管理 / 只读格式预览
> 等新增界面沿用第 1–3 节的色板、切角与网格。

---

## 0. 变体卡（Variant Card）

| 项目 | 取值 |
| --- | --- |
| **vrm·强调色** | 酸黄 `#ecff3a`（`--signal`，深一档 `#d9ec26` `--signal-deep`）。**只做填充块**，其上只放墨字 `#161616`；不做文字色、不做细线色、不做小面积点缀文字 |
| **vrm·纸色** | 暖纸 `#f1efe7`（`--paper`）；面板 `#fbfaf5`（`--panel`）；纸深 `#e9e6db`（`--paper-deep`）；线 `#d6d2c4` / `#b9b5a5`；次墨 `#5e5c54` |
| **vrm·切角** | 标准 **8px**（`--cut: 8px`）；小切角 5px；面板 22px；品牌大块按比例放大：标记块 32/256（12.5%）、图标块 128/1024、酸黄条 20–26px、黄板 16px。切角**只切右下角**，角度 45° |
| **vrm·底纹** | 经纬织线：40px 方格网格（经线 39 条 + 纬线 21 条，`welcome-texture.svg` 可平铺 320×200），墨线 4–7.5%，常驻页面上建议 3–5%；等高线只出现在角部 |
| **vrm·密度** | 标准（页边距 72px、栏距 16/24/32、栅格 40px） |
| **vrm·动效** | 完整档：press 100ms / row 200ms / wipe 280ms / enter 360ms / exit 220ms / sweep 600ms；缓动 `--snap cubic-bezier(.16,1,.3,1)`、`--mech cubic-bezier(.7,0,.2,1)`、`--ease cubic-bezier(.2,.7,.1,1)`。品牌动效节奏见 §7 |
| **主视觉** | `src/renderer/public/brand/welcome-weave.svg`（1600×1000，透明底；左半：织机 + 世界球体 + 梭子 + 织物；右半安静留白给 HTML 巨大字标）+ `welcome-texture.svg` 底纹 |
| **页面类型** | 启动/欢迎页（Launch）、编辑器工作台（Editor shell）、空态与引导（Empty / Onboarding）、发布物料（品牌片头 GIF、海报、安装器图标） |
| **气质** | 工业编辑台 / 开发手册：纸、墨、一把酸黄信号色；锐利几何、切角、细线、无渐变无发光；拒绝霓虹赛博 |

配色语义与 `src/renderer/src/styles/tokens.css` 一一对应（`--paper / --panel / --ink / --ink-2 / --rule / --chip / --signal / --cut`）。

---

## 1. 资产清单

### 1.1 品牌静态资产 `src/renderer/public/brand/`

| 文件 | 尺寸 / viewBox | 用途 | 备注 |
| --- | --- | --- | --- |
| `worldloom-mark.svg` | 256×256（方） | 标准标志：墨底方块 + 右下切角（32px）+ 酸黄 W/经线/环 | 深色底、浅色底都可用（自带墨底）；≤ 32px 仍清晰。用于应用内品牌位、关于页、空态、页脚 |
| `worldloom-mark-light.svg` | 256×256 | 浅底墨色版：纸底 `#fbfaf5` + 3px 墨框 + 切角，符号全墨 | 用于暖纸底、印刷/导出、浅色文档；与标准版同几何 |
| `worldloom-wordmark.svg` | 980×168 | 横向字标：标准标记 + `WORLDLOOM`（Saira 800、宽 125%）+ `织界` + 墨线 + 酸黄尾标 | 静态占位/导出用。**欢迎页请用 HTML 字体渲染字标**（见 §6.3），不依赖 SVG 内文字 |
| `icon.svg` | 256×256 | 应用图标母版：满出血方块（圆角 0）、墨底、酸黄符号（环 18 / 竖 18 / W 23 加粗，适应小尺寸） | 生成 `resources/icon.png`、`build/icon.ico` 的源；满出血，不预置圆角，由系统或安装器裁切 |
| `welcome-weave.svg` | 1600×1000，透明底 | 欢迎页主视觉「世界织机」：左侧织机（上横梁 + 下横梁 + 经线/纬线 + 织物带 + 梭子）怀抱世界球体（经线/纬线 + 3 块陆地切面 + 酸黄「此处」标块）；右侧留白 + 酸黄切角板、细线、排线、等高线 | 画面内**无任何文字**；不含大片黄底；左侧密度高、右侧安静可叠字；y=520 细线是右侧字标区的视觉基准 |
| `welcome-texture.svg` | 1600×1000（可平铺周期 320×200） | 经纬织线底纹：经线竖线 + 纬线每行按列序 50×20 交错（上/下压线），墨线 4–7.5% | CSS：`background: url(...) repeat; background-size: 320px 200px;` 或作为 `mask` / 低透明度叠层 |

### 1.2 应用图标与安装器资源

| 文件 | 规格 | 用途 |
| --- | --- | --- |
| `resources/icon.png` | 1024×1024 RGBA（59,853 B） | Electron 运行时窗口图标 / electron-builder 图标源 |
| `resources/tray.png` | 64×64 RGBA（1,950 B） | 托盘图标（运行时缩到 16/20/24/32 由系统缩放） |
| `build/icon.ico` | 21,036 B，内含 16/24/32/48/64/128/256 七档（PIL 校验） | Windows 任务栏 / 安装器 / 快捷方式 |

### 1.3 动效资产 `src/renderer/public/motion/`

| 文件 | 规格 | 用途 |
| --- | --- | --- |
| `worldloom-ident.gif` | 960×540，100 帧，**20fps**，5.0s，无限循环（`loop=0`），**4,591,115 B ≈ 4.59 MB** | 应用内品牌片头（`BrandIdent`，欢迎页右上角或命令面板显式播放一次）/ 发布物料；首尾同帧，循环无缝 |
| `worldloom-ident-poster.png` | 1600×900 PNG（111,607 B），取自动画 t=3.5s 定格 | 海报、README 头图、GIF 加载失败时的静态回退（`poster` 属性） |

### 1.4 工程与预览（不进 `src`）

| 位置 | 内容 |
| --- | --- |
| `.motion/worldloom-ident/` | MotionHarness 工程：`mh.json`、`src/scene.js`、`assets/`（`Saira.ttf`、`Saira-OFL.txt`、`contours.svg`、`brand/*.svg`）、`document.json`、`.mh/`（运行状态/导出记录/锁文件 `writer.lock`）、`.tmp/`（预览帧与归档 MP4，不入库） |
| `.motion/previews/` | 静态资产栅格化检查图：`mark-512.png`、`mark-light-512.png`、`wordmark-1960.png`、`weave-1600.png`、`texture-1600.png`、`ico/sheet.png`、`cand/`（标志迭代稿） |
| `.motion/previews/ident/` | 动效关键帧：`ident-contact-sheet.png`、`ident-0.38-weave.png`、`ident-0.72-shutter.png`、`ident-1.28-opening.png`、`ident-1.62-pushin.png`、`ident-3.50-poster.png`、`gif-first-mid-last.png`、`gif-frame-000/049/099.png` |
| `.motion/tools/` | `gen_brand.py`（6 个品牌 SVG 的生成器，唯一真源）、`render-svg.mjs`（sharp 栅格化检查）、`sheet.mjs`（接触印样） |

---

## 2. 标志构成（Mark Construction）

所有图形均为本仓库内原创矢量（`gen_brand.py` 生成），未使用任何游戏官方素材、字体或标志。

**标准标记（viewBox 0 0 256 256）**

```
底板   M0 0 H256 V208 L208 256 H0 Z          fill #161616   右下 48px 切角（图标/大块按 12.5% 缩放：256 方块切 32）
环     circle(128,126) r=84  stroke 17        #ecff3a (mark) / #161616 (light)
经线   M128 112 V42          stroke 17
W      M68 64 L99 178 L128 112 L157 178 L188 64   stroke 22，miter 拐角
```

- 读法：**环 = 世界**（经纬环抱），**中竖 = 织机经线**，**W = 双 V 折线 = 织口中的经线张力** —— 一个符号同时是 W、织机、世界。
- 光学修正：环圆下移 2px（cy=126 而底板中心 128），W 尖与环底保持 ~10px 净空；stroke 全为 butt/miter，仅 45° 切角为斜接，不出现圆头。
- 小尺寸：标记块 ≤ 64px 时 `icon.svg` / `icon.png` 使用加粗描边（环 18、竖 18、W 23）；已在 16/24/32/48/64 档校验（`.motion/previews/ico/sheet.png`）。
- 浅底版（`worldloom-mark-light.svg`）：纸底 `#fbfaf5` + 3px 墨描边（`stroke-linejoin="miter"`）+ 右下切角，符号全部 `#161616`；用于暖纸底产品页与文档导出。
- 留白：标记四周 ≥ 标记块边长的 25%（116px 块 → 29px）；与正文基线对齐时以标记块底边对齐栏底。
- 禁用：拉伸、旋转、拆散环/竖/W、给酸黄换色、在酸黄上加白字、加阴影/描边/发光、把标记放在酸黄大底上（除 `织界` 酸黄条这种标准组合）。

**字标（Wordmark）**

- `WORLDLOOM`：Saira 800，`font-stretch: 125%`（wdth 125），大写，字距 `+0.02em`（SVG 中 `letter-spacing 2.4 / 106px`，`textLength 770` 锁定宽度便于替换字体）；
- `织界`：中文黑体 700（Windows：Microsoft YaHei；回退 PingFang SC / Noto Sans SC），字距 `+0.24em`；标准组合 = 酸黄切角条上的墨字 `织界`（条内距 17/30/17/24，切角 20px）或墨字 `织界` + 右侧墨线 + 酸黄尾标；
- 中英文组合禁止把 `织界` 放进 Saira 渲染（无 CJK 字形）。

---

## 3. 配色表

| 语义 | 变量 | 值 | 用法 | 对比度（纸/浅） |
| --- | --- | --- | --- | --- |
| 纸 | `--paper` | `#f1efe7` | 页面底、欢迎页底 | — |
| 面板 | `--panel` | `#fbfaf5` | 卡片、弹层、标记浅底版 | — |
| 纸深 | `--paper-deep` | `#e9e6db` | 编织带、次级区块 | — |
| 墨 | `--ink` | `#161616` | 标题、正文、所有有意义的线、字标、标记底 | 16.4:1 on paper |
| 次墨 | `--ink-2` | `#5e5c54` | 说明文字、页脚、图注 | 6.2:1 on paper |
| 三级墨 | `--ink-3` | `#8b887c` | 占位、计数、禁用态（不做正文） | 3.2:1 — 仅辅助 |
| 细线 | `--rule` / `--rule-strong` | `#d6d2c4` / `#b9b5a5` | 1px 分隔线、网格 | — |
| 静填充 | `--chip` | `#e5e1d3` | 空闲按钮、轨道、陆地切面 | — |
| 酸黄 | `--signal` | `#ecff3a` | 唯一强调色：填充块、织线高亮、字标条、尾标 | 墨字 on 酸黄 = 15.8:1 |
| 酸黄深 | `--signal-deep` | `#d9ec26` | 酸黄的按压/边框态（仍只作填充） | — |
| 危险 | `--danger` | `#b3261e` | 仅删除/破坏性操作 | 5.6:1 |

深色主题沿用 `tokens.css` 的 `:root[data-theme='dark']`（纸 `#171715`、墨 `#f0eee5`），品牌标记 `worldloom-mark.svg` 自带墨底可直接使用；品牌图深色用法见 §6.2。

---

## 4. 字体与许可

| 字体 | 文件 | 许可 | 用途 |
| --- | --- | --- | --- |
| **Saira**（可变字体，wght 100–900，wdth 50–125） | `src/renderer/src/assets/fonts/Saira.ttf`；许可 `Saira-OFL.txt` 同目录；动效副本 `.motion/worldloom-ident/assets/fonts/` | **SIL Open Font License 1.1**（© 2020 The Saira Project Authors，Omnibus-Type），随附 OFL 原文，可商用/可随应用分发；不得单独售卖字体 | 字标（800 / 125%）、标题（700）、界面（400–600）、数字（`2026`：800 / wdth 112） |
| 中文黑体 | 系统字体：Microsoft YaHei UI / Microsoft YaHei（Windows）、PingFang SC / Noto Sans SC（回退） | 随系统许可 | 中文界面与 `织界` |
| 等宽 | Cascadia Code / Consolas（系统回退） | 系统许可 | 代码块、版本号 |

字形度量（用于排版对齐）：Saira `upm 1000 / hhea ascender 1135 / descender −439 / capHeight 688` → `line-height:1` 时文字盒顶到字帽顶 = `0.16 × font-size`。

**原创声明**：`worldloom-mark*.svg`、`icon.svg`、`worldloom-wordmark.svg`、`welcome-weave.svg`、`welcome-texture.svg` 与动效 `scene.js` 均为本项目内原创绘制/编码；仅使用开源许可的 Saira 字体与系统字体；不包含、不模仿任何游戏官方素材、字体、标志或 UI 截图。

---

## 5. 图标生成方法（可复现）

源：`.motion/tools/gen_brand.py`（生成 `icon.svg`）→ sharp 栅格化 → PIL 合并 ICO。脚本与命令均在仓库内，需要本机已有 Python、sharp（开发依赖）与 Pillow：

```bash
cd /path/to/worldloom-desktop

# 1) 生成品牌 SVG（含 icon.svg）
py .motion/tools/gen_brand.py

# 2) sharp：1024 图标 + 64 托盘 + ICO 各档 PNG
node -e "
const sharp=require('sharp'),fs=require('fs');
const svg=fs.readFileSync('src/renderer/public/brand/icon.svg');
const loop=async()=>{
  await sharp(svg,{density:288}).resize(1024,1024).png().toFile('resources/icon.png');
  await sharp(svg,{density:288}).resize(64,64).png().toFile('resources/tray.png');
  for(const s of [16,24,32,48,64,128,256]){
    await sharp(svg,{density:Math.max(72,Math.round(72*s/256*4))}).resize(s,s).png().toFile('.motion/previews/ico/icon_'+s+'.png');
  }
}; loop();
"

# 3) PIL 合并多尺寸 ICO（16/24/32/48/64/128/256）
py -c "
from PIL import Image
sizes=[16,24,32,48,64,128,256]
imgs=[Image.open('.motion/previews/ico/icon_%d.png'%s).convert('RGBA') for s in sizes]
base=imgs[-1]
base.save('build/icon.ico', format='ICO', sizes=[(s,s) for s in sizes], append_images=imgs[:-1])
ico=Image.open('build/icon.ico'); print(sorted(ico.ico.sizes()))
"
```

**图标规则**：满出血方形、圆角 0（由 OS/安装器裁切）；墨底 `#161616` + 酸黄符号；右下 128px 切角保持品牌识别；不使用透明边、不加投影、不加文字。校验结果（PIL）：`[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)]`；各档见 `.motion/previews/ico/sheet.png`。

---

## 6. 欢迎页主视觉用法

### 6.1 布局

- `welcome-weave.svg` 设计为 1600×1000、透明底：**左侧 x≈40–780 为织机与球体主体**，**右侧 x>800 为安静留白**（仅细线、尾标、切角板、角部等高线）。欢迎页右半区叠放巨大 `WORLDLOOM` + 酸黄条 `织界` 时，视觉基准是画面里 y≈520 的细线与右上角黄板。
- 推荐：主视觉铺满右侧 60–70% 区域（`background-size: cover; background-position: left center`），或作为 `right` 半区 `<img>` 绝对定位；欢迎页标题/CTA 放在右侧留白区或覆盖织机之上并让织机整体降低不透明度到 0.9。
- 小屏/侧栏：`object-position: left center` 裁切保留左侧织机；或仅保留 `welcome-texture.svg` 底纹 + `worldloom-mark.svg`。
- 底纹：`welcome-texture.svg` 作整页/主区背景，`background-size: 320px 200px; opacity: .55`；也可在内容区外加 `mask-image: linear-gradient(90deg, #000, transparent 70%)` 让织线向右侧淡出。

### 6.2 深色主题

- **不要**对 `welcome-weave.svg` 直接 `filter: invert(1)`（会把酸黄变蓝紫）。
- 推荐一：底纹用 `welcome-texture.svg` + `filter: invert(1)` + `opacity: .06`（纯墨线反相为浅线，适合深色底）。
- 推荐二（主视觉）：把 `welcome-weave.svg` 放进一个暖纸面板（`background: var(--paper); clip-path: polygon(0 0, 100% 0, 100% calc(100% - 22px), calc(100% - 22px) 100%, 0 100%)`）——纸色面板在深色主题里反而是品牌锚点。
- 标记与字标在深色底使用 `worldloom-mark.svg`（自带墨块）与 `--ink` 反白字；`worldloom-mark-light.svg` 只用于浅底。

### 6.3 用 HTML 字体渲染字标（推荐；不依赖 SVG 字形）

```html
<h1 class="wl-wordmark"><span class="wl-en">WORLDLOOM</span><span class="wl-zh">织界</span></h1>
```

```css
@font-face { /* 与 tokens.css 中的 Saira 声明一致 */
  font-family: 'Saira';
  src: url('../assets/fonts/Saira.ttf') format('truetype');
  font-weight: 100 900; font-stretch: 50% 125%; font-display: swap;
}
.wl-wordmark { display: flex; flex-direction: column; gap: 18px; color: var(--ink); }
.wl-en {
  font-family: 'Saira', 'Microsoft YaHei', sans-serif;
  font-weight: 800; font-stretch: 125%; font-size: clamp(56px, 9.2vw, 132px);
  line-height: 1; letter-spacing: -0.005em; text-transform: uppercase;
}
.wl-zh {
  align-self: flex-start; font-family: 'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', sans-serif;
  font-weight: 700; font-size: clamp(26px, 3.4vw, 48px); line-height: 1.1; letter-spacing: 0.26em;
  padding: 8px 16px; color: var(--signal-ink); background: var(--signal);
  clip-path: polygon(0 0, 100% 0, 100% calc(100% - 16px), calc(100% - 16px) 100%, 0 100%);
}
```

经典组合（与 `worldloom-ident-poster.png` 同构）：眉标 `WORLDLOOM` 14px/600 字距 .26em；标记块 116px；年份 `2026` 82px/800 wdth 112 + 墨线下划 + 酸黄尾标；`WORLDLOOM` 巨型字标；`织界` 酸黄切角条 + 右接酸黄短条与墨细线；页脚左 `WORLDLOOM / 织界`、右 `V0.2.0`。

---

## 7. MotionHarness 品牌片头（真实执行记录）

### 7.1 工程

```
.motion/worldloom-ident/
├─ mh.json                    # 1600×900 · 5s · 30fps · entry src/scene.js（Standard 浏览器场景）
├─ document.json              # document v2：projectType standard, revision 0
├─ package.json
├─ src/scene.js               # 全部动画逻辑（纯 JS + DOM + CSS 变量；export default ({root}) => ({prepareFrame, dispose})）
├─ assets/
│  ├─ brand/worldloom-mark.svg  worldloom-mark-light.svg  worldloom-wordmark.svg  welcome-weave.svg
│  ├─ contours.svg            # 角部等高线（由 gen_brand.py 生成）
│  └─ fonts/Saira.ttf  Saira-OFL.txt
├─ .mh/                       # 工具状态：export-state.json / preview.json / recovery.json / writer.lock / objects / checkpoints
└─ .tmp/                      # 预览帧与归档输出（.gitignore 忽略）
```

**MotionHarness 原生可执行文件**（`mh` 包装脚本在本环境静默，直接调用 exe）：

```bash
MH="$(npm root -g)/@motionharness/cli/node_modules/@motionharness/cli-win32-x64/bin/MotionHarness.exe"
# 若全局 CLI 缺少 Core 二进制，请按 MotionHarness 文档安装，并把 MH 指向实际 exe
export MH_NO_BROWSER=1   # 不弹出 Studio
"$MH" --help ; "$MH" skill ; "$MH" doctor   # 建工程前已核对：CLI 0.4.1、可用
```

工程创建（`new` 只接受一个位置参数 `<directory>`，默认创建 Standard 浏览器场景；`--project` 缺省为当前目录）：

```bash
mkdir -p .motion/worldloom-ident
cd .motion/worldloom-ident
MH_NO_BROWSER=1 "$MH" new . --output-format json
```

随后把 `mh.json` 的 `width/height/duration/fps` 设为 `1600/900/5/30`、`entry` 设为 `src/scene.js`（见上 `mh.json` 内容），并在 `assets/` 下放入 Saira 字体、品牌 SVG 与 `contours.svg`。

### 7.2 时间线（5.0s，无缝循环）

| 时间 | 阶段 | 动作 |
| --- | --- | --- |
| 0.00–0.55 | **织线扫入** | 39 条经线自顶部落下（`0.02 + 0.006k`），其中 k=9 / k=29 两条为酸黄高亮（扫掠后转墨）；21 条纬线自左向右铺开（`0.06 + 0.008r`）；整体线不透明度 0.15 → 0.62s 后收至常驻 0.052。角部等高线从 t=0 即在（缓慢漂移 5s 周期） |
| 0.30–0.86 | **梭子飞越** | 酸黄梭子（132×26 的切角菱形，内嵌墨带）自 x=−170 飞至 1650，飞行线 y=813，身后拖出页脚横线（72→1528，y=812）；0.86s 后横线常驻 0.38 墨 |
| 0.58–0.88 | **切角快门闭合** | 四片墨色切角叶片依次合拢（下 0.58 / 上 0.60 / 左 0.62 / 右 0.64，各 0.24s，缓动 `mech`）；叶片内缘带 8px 酸黄边条；合拢时中央留一条 y≈450 的酸黄缝。完全遮黑 0.88–0.93 |
| 0.93–1.42 | **快门开启** | 下 0.93 / 上 0.96 / 左 0.98 / 右 1.00（各 0.42s，`mech`）向四周退开，露出已铺好的纸底、织线与等高线 |
| 1.14–2.50 | **舞台搭建** | 标记块（72,132，116px）1.14–1.34 弹入（scale .86→1 + 淡入）；环 1.26–1.72 描线、中竖 1.62–1.82、W 1.66–2.10（stroke-dashoffset）；右上酸黄切角板（1348,112，180×76，内嵌墨方块）1.22–1.50、右上角 14px 墨块 1.5–1.66；年份 `2026`（Saira 82px wdth 112）1.44–1.72 + 下划线 1.60–1.95 + 酸黄尾标 1.78–1.92；眉标 `WORLDLOOM`（14px/600/.26em，带 18px 酸黄方块）2.16–2.50；左下墨块+酸黄块（72/124, 742, 44×44）2.34–2.56 + 右接细线；页脚 `WORLDLOOM / 织界`（15px/600/.22em）与 `V0.2.0`（真实版本，取自 package.json）2.20–2.50 |
| 1.34–2.10 | **字标推入** | `WORLDLOOM`（Saira 800 / wdth 125）自动适配到 1456px 宽（x 72→1528，三遍迭代求字号）；整行 1.34–2.06 opacity 0→1、translateX 54→0、scale 1.03→1；逐字母 stagger 0.045（仅位移），不逐字抖动 |
| 2.10–2.82 | **中文锁定** | `织界` 酸黄切角条（Saira 不渲染中文，用 YaHei 700 / 54px；内距 17/30/17/24；切角 20）2.10–2.40 横向展开（scaleX 2.04→1，原点左侧）+ 文字 2.14–2.50；其后酸黄短条（250,554，180×8）2.24–2.62、墨细线（446,557，1082×2，0.38 墨）2.40–2.82 |
| 2.60–4.14 | **定格** | 完整锁定版式；t=3.5s 为海报取帧 |
| 4.16–4.46 | **退场** | 整组上移 22px 并淡出（expo）；4.40–4.72 经线逐条收回（`4.40 + 0.006k`）、4.44–4.76 纬线（`4.44 + 0.008r`）、4.42–4.70 横线回退；t=5s 画面 = t=0s 画面 → 循环首尾同帧 |

核心技术点：`scene.js` 单文件、无第三方库；以 `prepareFrame(t)` 同步驱动全部元素（可任意时间点取帧，确定性渲染）；`@font-face` 用 `new URL('../assets/fonts/Saira.ttf', import.meta.url).href` 加载；字标字号用「设定字号 → 量宽 → 按比例修正」迭代三遍保证 Saira 宽体实际墨迹宽度落在目标 1456px；字帽对齐用 Saira 度量（`cap 0.688`，行高 1 时字帽顶 = top + 0.16×fs）反推 `top`。

### 7.3 实际执行的命令与回执

均以 `MH_NO_BROWSER=1 "$MH" ...` 在 `.motion/worldloom-ident` 下执行（`$MH` 见 §7.1）：

| # | 命令 | 回执结果 |
| --- | --- | --- |
| 1 | `preview --times '[0,0.5,1,1.5,2,2.5,3,3.5,4,4.5,4.9]' --output-dir .tmp/previews/p1 --columns 4` | 11 帧预览；回执含 `studio.url = http://127.0.0.1:53819/projects/worldloom-ident/wkfkbFB6RGieHE_7a2iiTA`（`MH_NO_BROWSER=1` 未打开 Studio）；发现快门黑屏缺陷 → 修复 |
| 2 | `preview --times '[0,0.35,0.72,0.9,1.15,1.55,1.95,2.35,2.75,3.5,4.3,4.72]' --output-dir .tmp/previews/p2 --contact-sheet --columns 4` | 12 帧；发现字标左溢出与贴合宽度偏差 → 修复 |
| 3 | `preview --times '[0,0.38,0.72,0.95,1.28,1.62,2.3,3.5,4.3,4.75]' --output-dir .tmp/previews/p3 --contact-sheet --columns 5` | 10 帧；逐帧全尺寸查看（见 §8） |
| 4 | `preview --times '[0.5,0.95,1.08,1.28]' --output-dir .tmp/previews/p4 --contact-sheet --columns 2` | 快门闭合/开启 4 帧检查 |
| 5 | `render .tmp/out/ident-960.gif --json '{"width":960,"height":540,"fps":24,"quality":"high"}'` | 5,494,078 B（超 5MB 目标）→ 改用 20fps |
| 6 | `render ../../src/renderer/public/motion/worldloom-ident.gif --json '{"width":960,"height":540,"fps":20,"quality":"high"}'` | **saved**：`...\src\renderer\public\motion\worldloom-ident.gif`，960×540，100/100 帧，5.0s，encoder gif，renderEngine cef，id `1ea0fd6e-476a-4b46-94e5-9b45c7ac37f3`，3240 ms |
| 7 | `render ../../src/renderer/public/motion/worldloom-ident-poster.png --json '{"start":3.5,"width":1600,"height":900}'` | **saved**：1600×900 PNG，111,607 B，id `bbf323f8-f56b-4b7c-ab4f-6b5fd1492ace`，873 ms |
| 8 | `render .tmp/out/worldloom-ident-1600.mp4 --json '{"width":1600,"height":900,"fps":30,"quality":"high"}'` | **saved**（仅归档，不进 `src`）：1600×900，150 帧，h264_mf，4,466,285 B，4448 ms |
| 9 | `preview --times '[0,0.38,0.72,0.95,1.28,1.62,2.3,3.5,4.3,4.75]' --output-dir .tmp/previews/final --contact-sheet --columns 5` | 最终 10 帧 + 接触印样（已复制到 `.motion/previews/ident/`） |

### 7.4 导出规格

| 输出 | 规格 |
| --- | --- |
| 工程（源） | 1600×900 · 30fps · 5.0s · Standard 浏览器场景 · `src/scene.js` |
| `worldloom-ident.gif` | 960×540 · 20fps（100 帧 × 50ms）· 5.0s · GIF（cef 渲染 → gif 编码，`quality: high`）· 4,591,115 B（≈4.59 MB，目标 ≤5 MB）· `loop=0` 无限循环 · 首尾同帧 |
| `worldloom-ident-poster.png` | 1600×900 · 取 t=3.5s · PNG · 111,607 B |
| 归档 MP4（`.tmp`，不发布） | 1600×900 · 30fps · 150 帧 · h264_mf · 4.47 MB |

`render` 的输出路径是**位置参数**（相对终端当前目录），参数走 `--json '{...}'`（`width/height/fps/quality/start/duration`；GIF 与无损 WebP 为无声循环；已存在的输出路径不会被覆盖）；`preview` 的帧时间走 `--times '[...]'` 或 `--time`，`--contact-sheet` 生成带时间标注的印样（`--columns 1–8`）。

---

## 8. 动效质量检查记录

**查看过的图（全部用 read_image 实际打开）**

| 图 | 看到什么 / 结论 |
| --- | --- |
| `.motion/previews/ident/ident-contact-sheet.png` | 10 关键帧总览：0 空白纸+等高线 → 0.38 织线扫入 → 0.72 快门半合 → 0.95 全黑留黄缝 → 1.28 四向开启露出纸/线 → 1.62 标记环 + 右上黄板 + `WORLDL` 推入 → 2.3 接近完成（`2026`、`织界` 条、页脚规则线）→ 3.5 定格完整锁定 → 4.3 退场淡出 → 4.75 回到空白纸 |
| `ident-0.38-weave.png`（全尺寸） | 经线竖直落下、纬线自左向右阶梯推进、两条酸黄经线高亮、梭子在左下拖出横线；网格密度与不透明度在 0.15 时仍偏「坐标纸」→ 后续定为扫掠 0.15 / 常驻 0.052 |
| `ident-0.72-shutter.png`（全尺寸） | 四片墨色切角叶片合拢中，酸黄边条勾出刀口，切角朝向中心一致；无破图 |
| `ident-1.28-opening.png`（全尺寸） | 快门四向退开、角部仍保留切角刀口；标记块已弹入、环描线开场；右侧等高线与黄板就位 |
| `ident-1.62-pushin.png`（全尺寸） | 环已闭合成圈、W 正在描线；`WORLDL` 自右推入、左下基线对齐正确；右上黄板 + 墨方块在 |
| `ident-3.50-poster.png`（全尺寸） | 定格：字标 72→1528 贴合无溢出、`2026` 与墨线/酸黄尾标对齐、`织界` 黄条切角干净、页脚 `WORLDLOOM / 织界` 与 `V0.2.0` 清晰、酸黄无大面积铺底 |
| `.motion/previews/ident/gif-first-mid-last.png` + `gif-frame-000/049/099.png` | 成品 GIF 抽帧：首帧 = 空白纸+等高线，中帧(2.45s) = 完整锁定版式且字标清晰，尾帧 = 与首帧相同的空白纸；无错位、无色带撕裂 |
| `.motion/previews/{mark-512,mark-light-512,wordmark-1960,weave-1600,texture-1600}.png`、`ico/sheet.png` | 静态资产检查（见 §1、§2、§5） |

**发现并修复的问题**

1. **快门阶段黑屏**：首批预览里 0.9s 画面全黑——四片叶片位移方向写反（`translateY(-470*(1-o))` 应为 `-470*o`，o=1 为开启）。修正后闭合期只露中央黄缝、开启期四向退开。
2. **字标左溢出 / 被裁**：`#title` 缺少 `left:72px`，叠加逐字母 `translateX(54px)` 推入起点后左端被裁；同时首版单次 auto-fit 量到 1507px（超出 1456px 目标 3.5%，因测量时字形尚带过渡变换/字体度量未稳）。改为先固定 `left:72px`、测量前清空行与字母变换、三遍迭代缩放字号；终版字标实际占位 72→1528，左右页边距各 72px。
3. **Saira 字帽对齐**：`line-height:1` 时字帽顶不在 top 处，按 hhea/cap 度量反推 `CAP_TOP = 330 − 0.16·fs`，字标上缘与年份下划线间隔稳定在 60–70px，与 `织界` 黄条间距 42px。
4. **织线过重**：扫掠期织线 0.20 不透明度在 1600×900 上像坐标纸；降至 0.15，并在 0.62s 后收至 0.052 常驻，定格画面更干净。
5. **GIF 体积**：24fps/high 为 5,494,078 B，超出 5 MB 目标；改为 20fps（50ms/帧整数延时）后 4,591,115 B，仍满足 20–25fps 规格与清晰度。
6. **循环接缝**：成品 GIF 首帧与尾帧逐像素比较：平均差 0.024 / 最大差 9（65535 色深 8-bit 下为抖动噪声级），视觉同帧；中段退场在 4.4s 完成、4.4–4.9s 仅剩织线收回 → 循环观感自然。
7. **字标静态 SVG 中 `织界` 与横线粘连**：`worldloom-wordmark.svg` 的墨线原从 x=180、y=120 起，压到 42px 中文的上缘；改为 x=308、y=140（`织界` 右侧 34px 起），酸黄尾标移至 868。重新栅格化检查（`wordmark-1960.png`）。

**真实数据**：年份 `2026`；页脚右 `V0.2.0`（与 `package.json` 版本一致）；无虚构编号、无假技术文案、无乱码占位字。

---

## 9. 已知不足与后续

- `worldloom-wordmark.svg` 内文字为 `<text>`（依赖 Saira / YaHei 渲染环境；已用 `textLength` 锁定宽度并在回退字体下仍不溢出），**未转曲**——如需脱离字体环境（印刷、第三方工具），可用 fonttools 将 Saira 实例 `wght800/wdth125` 转为路径；欢迎页按 §6.3 用 HTML 渲染即可。
- GIF 为 960×540、20fps：画质足够品牌片头，但页脚 15px 小字在 GIF 中约 9px，仅作版式元素不宜细读；正式物料请用 `worldloom-ident-poster.png`（1600×900）或本地重新导出的归档 MP4（1600×900/30fps，不随仓库发布）。
- **应用内已接入**：`src/renderer/src/components/BrandIdent.tsx` + `brand-ident.css` 是显式触发的全屏播放层（欢迎页主视觉右上角「品牌片头」或命令面板「播放品牌片头」，`Ctrl+K` 搜索即可）。16:9 舞台同时承载海报与 GIF；打开后约 5.28s 自动收束，`Esc`、点击遮罩或「跳过片头」可提前关闭，播放期间拦截 `Ctrl+K` / `Ctrl+,` 等全局快捷键，关闭后焦点回到原触发按钮。`usePrefersReducedMotion()` 订阅 `matchMedia` 的 `change` 事件，`prefers-reduced-motion: reduce` 时只渲染 `worldloom-ident-poster.png`、不显示 GIF。截图见 `docs/screenshots/10-brand-ident.png`。
- 深色主题下主视觉需纸色面板（§6.2）；如需真正的深色版 `welcome-weave-dark.svg`，可在 `gen_brand.py` 中以参数再生成一份（当前未做，避免未验证资产）。
- `welcome-texture.svg` 平铺周期为 320×200；若以非整数倍缩放可能见到摩尔纹，请按 `background-size: 320px 200px`（或 2×：640px 400px）使用。
- 标志 ≤ 16px 时以 `icon.svg` 加粗版为准；`worldloom-mark.svg` 的 W 描边 22/256 在 16px 下会偏细（预览见 `ico/sheet.png` 最左档），不要在 16px 用标准版。
