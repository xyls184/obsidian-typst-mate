# Typst Mate (fork)

> For the English version of this README, please see [English](#english) below.

> **公告**
>
> 很抱歉之前没有开启issue，我把此项目当作我本人的自用未公开项目来对待，所以之前并没有时间以及精力来测试过我做的改动，所有的改动都是反复的删改2.4.1这个release改的。看到此说明后请重新下载新的release，我会在之后按照版本号更新。但由于本人的工作时间原因，此插件并不会进行严谨的测试，所以还是这样边修边用的状态，我也在等待原项目作者考试完正常更新。

> **注意**
>
> 本项目包含使用 AI 辅助编码（vibe coding）的改动。AI 生成内容可能不准确，请自行审查后再使用。
>
> **新克隆构建提示**：请使用 `git clone --recurse-submodules`。仓库不提交 `pkg/` 与 `typst.wasm`，首次构建须先重建 WASM，再执行 `bun install && bun run build`；仅修改 TypeScript 时可直接 `bun run build`。完整工具链与构建步骤见 [docs/fork-changes.md](docs/fork-changes.md)。

这是 [azyarashi/obsidian-typst-mate](https://github.com/azyarashi/obsidian-typst-mate) 的个人维护 fork（基于上游行为与发布节奏差异独立维护，暂不向上游提交 PR），主要改动如下：

## 主要改动

1. **内置 Typst 升级至 0.15.1**
   - 升级 `wasm/Cargo.toml` 与 `typst` 子模块并迁移至 0.15 API，Windows 下路径自动规范化为正斜杠。
   - 通过 `scripts/patch-wasm-glue.ts` 分离 `main.js` 与独立的 `typst-<version>.wasm`，避免 worker 内联膨胀。

2. **公式内中文 CJK Fallback**
   - 优先使用插件 `fonts/` 目录中的 CJK 字体，桌面端自动回退系统常见 CJK 字体，并通过 `#show math.text` 注入回退字体族（不影响 `cases` 等数学定界符伸缩）；移动端需自行将字体放入插件 `fonts/` 目录。

3. **行内公式增强**
   - 支持闭合 `$` 前带空格的单行 `$ ... $` 宽松解析（同时覆盖 Live Preview 与 Reading View）。
   - 修复 Typst 0.15 行内基线对齐，并新增 **Full-height inline math** 设置（以 `#box($ {CODE} $)` 保持行内公式的 display 尺寸）。

4. **渲染缓存与刷新控制**
   - `TypstManager` 内置 512 条内存 LRU SVG 缓存与并发编译去重，world 状态变化时自动失效。
   - 支持 **Live Reload**（仅刷新阅读视图）、**Refresh all formulas**（手动全量重编译）以及可选的启动后台预渲染。

5. **简体中文界面（i18n）**
   - 提供完整的 `resources/locales/zh.json` 简体中文语言包，自动匹配 Obsidian / 系统语言。

6. **LaTeX 公式转 Typst**
   - **自动粘贴转换 & 一键转换**：支持粘贴时自动转换（可开关），以及侧栏按钮/命令针对选区、当前公式或全笔记进行原地局部替换（保持光标与滚动条位置，支持 `\[...\]`、`\(...\)`、环境块与表格）。
   - **输出规范化与幂等保护**：内置 `tylax` 升级至 0.3.7，自动将直立文本转为引号字符串、`\boxed` 转为 `boxed(...)`、合并拆散的多位数/小数、剥离环境外层 `$` / `#math.equation(...)[$ ... $]` 包装；识别时准确跳过 Typst 字符串、注释、`\ ` 换行与转义标点，避免已转换或手动编辑的 Typst 公式被重复拆分。

7. **移动端（手机版）支持（iOS / Android）**
   - **公式渲染**：支持在手机端将行内公式、宽松 `$ ... $`、块级公式及 `typst` 代码块渲染为 Typst，宽公式/代码块支持横向滚动。
   - **LaTeX ↔ Typst 转换**：支持侧栏转换器面板（精简为仅保留双向转换与实时预览）、侧栏转换按钮、`tex2typ` / `tools-open` 命令以及可选的粘贴自动转换。
   - **兼容性与性能优化**：主线程通过本地资源 URL 流式加载 WASM 并改为按 5 MB 顺序分块下载；通过 `requestUrl()` 异步下载并缓存 `@preview` 包（含传递依赖）；移除正则 lookbehind 与 `Promise.withResolvers` 以兼容旧版 iOS / WebView；跳过桌面端重型编辑辅助扩展与视图。
   - **中文字体提示**：手机端无法读取系统字体，如需在公式内显示中文，请将 `.ttf` / `.otf` 中文字体文件手动放入 `<vault>/.obsidian/plugins/typst-mate/fonts/` 目录。

## 构建与部署

```sh
bun install
bun run build   # 产出 dist/main.js、dist/styles.css、dist/manifest.json、dist/typst-<version>.wasm
bun test
```

- 首次克隆或改动 `wasm/` 后，需先按 [docs/fork-changes.md](docs/fork-changes.md) 重建 `pkg/` 并复制 `typst.wasm`。
- 将 `dist/` 下的四个产物复制到 `<vault>/.obsidian/plugins/typst-mate/` 并在 Obsidian 中重载插件即可使用。
- **发布标准**：以后每次发布均遵循 [Obsidian 官方插件开发准则](https://docs.obsidian.md/plugins/releasing/guidelines) 与发布标准——发布前须先对照 [docs/fork-changes.md](docs/fork-changes.md#release-standard) 完成发布前检查（Manifest 规范、生产压缩构建、禁用不安全 `innerHTML`/全局 `app`/硬编码 `.obsidian`、`registerEvent` 与 `requestUrl` 规范、UI/CSS 隔离与轻量 `onload` 等），检查通过后再将 `dist/` 中的 `main.js`、`manifest.json`、`styles.css` 与对应版本号的 `typst-<version>.wasm` 上传到同 tag 的 GitHub Release（未启用 GitHub Actions 时直接手动或通过 API 上传）。

---

## English

> **Announcement**
>
> Sorry for not having Issues enabled previously. I had been treating this repository as a private project for personal use, so I didn't have the time or energy to properly test my changes—all previous updates were made by repeatedly deleting and re-uploading the `2.4.1` release. After reading this notice, please re-download the latest release; going forward, I will release updates with proper version numbers. However, due to my work schedule, this plugin will still not undergo rigorous testing and remains in a "fix-as-I-use" state. I am also waiting for the upstream author to finish their exams and resume regular updates.

> **Note**
>
> This project includes changes made with AI-assisted coding (vibe coding). AI-generated content may be inaccurate—please review before use.
>
> **Fresh clone build note**: Please use `git clone --recurse-submodules`. Neither `pkg/` nor `typst.wasm` is committed to the repository. On your first build, rebuild the WASM first, then run `bun install && bun run build`; if you only modify TypeScript, running `bun run build` directly is sufficient. See [docs/fork-changes.md](docs/fork-changes.md) for the full toolchain and build instructions.

This is a personally maintained fork of [azyarashi/obsidian-typst-mate](https://github.com/azyarashi/obsidian-typst-mate) (maintained independently due to differences in behavior and release cadence; no PRs are being submitted upstream for now). Key changes include:

### Key Changes

1. **Built-in Typst upgraded to 0.15.1**
   - Upgraded `wasm/Cargo.toml` and the `typst` submodule and migrated to the 0.15 API, with automatic forward-slash path normalization on Windows.
   - Separated `main.js` and the standalone `typst-<version>.wasm` via `scripts/patch-wasm-glue.ts` to avoid worker inline bloat.

2. **CJK Fallback in Math Formulas**
   - Prefers CJK fonts placed in the plugin's `fonts/` directory, falls back automatically to common system CJK fonts on desktop, and injects fallback font families via `#show math.text` (without affecting stretchy math delimiters like `cases`). On mobile, place font files manually in the plugin's `fonts/` directory.

3. **Inline Math Enhancements**
   - Supports relaxed single-line `$ ... $` parsing with spaces before the closing `$` (covering both Live Preview and Reading View).
   - Fixed Typst 0.15 inline baseline alignment and added the **Full-height inline math** setting (wrapping formulas in `#box($ {CODE} $)` to preserve display-style sizing inline).

4. **Render Caching & Refresh Controls**
   - `TypstManager` includes a 512-entry in-memory LRU SVG cache and concurrent compilation deduplication, with automatic invalidation when the world state changes.
   - Supports **Live Reload** (refreshes Reading View only), **Refresh all formulas** (manual full recompilation), and optional background pre-rendering on startup.

5. **Simplified Chinese UI (i18n)**
   - Provides a complete `resources/locales/zh.json` Simplified Chinese locale that automatically matches the Obsidian / system language.

6. **LaTeX-to-Typst Formula Conversion**
   - **Auto-convert on paste & one-click conversion**: Supports toggleable auto-conversion on paste, plus sidebar button/commands to convert the selection, current formula, or entire note via in-place partial replacement (preserving cursor and scroll positions; supports `\[...\]`, `\(...\)`, environments, and tables).
   - **Output normalization & idempotency protection**: Upgraded built-in `tylax` to 0.3.7; automatically converts upright text to quoted strings, `\boxed` to `boxed(...)`, merges split multi-digit numbers/decimals, and strips outer `$` / `#math.equation(...)[$ ... $]` wrappers around environments. Accurately skips Typst strings, comments, `\ ` line breaks, and escaped punctuation during detection so already-converted or manually edited Typst formulas are not split again.

7. **Obsidian Mobile Support (iOS / Android)**
   - **Typst formula rendering**: Renders inline math, relaxed `$ ... $`, display math, and `typst` codeblocks on mobile, with horizontal scrolling for wide equations and codeblocks.
   - **LaTeX ↔ Typst conversion on mobile**: Includes the streamlined sidebar converter panel, ribbon convert button, `tex2typ` / `tools-open` commands, and toggleable auto-convert on paste.
   - **Compatibility & performance optimizations**: Streams WASM via local resource URL on the main thread with sequential 5 MB chunked downloads; asynchronously downloads and caches `@preview` packages (including transitive dependencies) via `requestUrl()`; removes regex lookbehinds and `Promise.withResolvers` for older iOS/WebView compatibility; and skips heavy desktop-only editor extensions and views.
   - **CJK font note**: Mobile apps cannot read system font directories. If you need Chinese text inside formulas on mobile, place a `.ttf` / `.otf` CJK font file into `<vault>/.obsidian/plugins/typst-mate/fonts/`.

### Build & Deploy

```sh
bun install
bun run build   # Outputs dist/main.js, dist/styles.css, dist/manifest.json, dist/typst-<version>.wasm
bun test
```

- After a fresh clone or changes to `wasm/`, rebuild `pkg/` and copy `typst.wasm` following [docs/fork-changes.md](docs/fork-changes.md).
- Copy the four output files under `dist/` to `<vault>/.obsidian/plugins/typst-mate/` and reload the plugin in Obsidian.
- **Release standard**: Future releases follow the official [Obsidian Plugin Guidelines](https://docs.obsidian.md/plugins/releasing/guidelines) and release standard—complete the pre-release checklist in [docs/fork-changes.md](docs/fork-changes.md#release-standard) (manifest fields, minified production build, avoiding unsafe `innerHTML`/global `app`/hardcoded `.obsidian`, proper `registerEvent`/`requestUrl` usage, UI/CSS scoping, and lightweight `onload()`) before uploading `main.js`, `manifest.json`, `styles.css`, and matching `typst-<version>.wasm` from `dist/` to the tag's GitHub Release (upload manually or via API when GitHub Actions is disabled).
