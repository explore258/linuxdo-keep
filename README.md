<p align="center"><img src="./docs/cover.svg" width="100%" alt="DoKeep · Linux.do 收藏与精读"></p>

<p align="center">
  <a href="https://github.com/explore258/linuxdo-keep/releases/latest"><img src="https://img.shields.io/github/v/release/explore258/linuxdo-keep?label=Release&color=0d9488&style=flat-square" alt="最新版本"></a>
  <a href="https://github.com/explore258/linuxdo-keep/actions/workflows/ci.yml"><img src="https://github.com/explore258/linuxdo-keep/actions/workflows/ci.yml/badge.svg" alt="持续集成"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569?style=flat-square" alt="MIT 许可"></a>
</p>
<p align="center">
  <strong><a href="https://github.com/explore258/linuxdo-keep/releases/latest">下载扩展</a></strong>
  &nbsp; · &nbsp; <a href="#安装与升级">安装与升级</a>
  &nbsp; · &nbsp; <a href="./USER_GUIDE.md">使用手册</a>
  &nbsp; · &nbsp; <a href="./CHANGELOG.md">更新日志</a>
  &nbsp; · &nbsp; <a href="https://github.com/explore258/linuxdo-keep/issues">反馈问题</a>
</p>

**DoKeep 是为 Linux.do 设计的本地收藏与阅读扩展。** 教程在主楼，修正命令在第 14 楼，实测结果在第 32 楼？分别收藏这三楼，就能在同一篇里连读。正文快照保存在浏览器里，断网也能查到当时的答案。

![DoKeep 独立阅读库，左侧按分类筛选，中间检索收藏，右侧阅读正文并通过大纲跳转](./docs/screenshots/reader-v15.png)

<p align="center"><sub>独立阅读库 · 示例数据 · 宽屏可固定文章大纲，按 F 进入专注阅读</sub></p>

## 一条回复，也能单独收藏

| 保存与查找 | 阅读与整理 |
| :--- | :--- |
| **按楼保存** · 在主楼或回复下点「☆ 收藏」，把这一楼存为 Markdown 快照。 | **同帖连读** · 切换楼层、逐楼星标和批注，按需复制 Markdown。 |
| **全文查找** · 记得作者、标签或批注就能搜。只记得一句命令时，开启「全文」检索快照。 | **自定义排版** · 调整字体、字号、行距和正文宽度，在夜间、暖纸与浅色主题间切换。 |
| **带回原站书签** · 先核对导入数量，再分批补抓正文。手机上新加的书签也能单向同步到电脑。 | **可选 AI 整理** · 生成摘要、分类和标签。按置信度筛选，逐篇修改或批量采纳。 |

**无需配置模型即可收藏、搜索和离线阅读。** 想先迁移原站书签？直接看[首次迁移](./USER_GUIDE.md#首次迁移)。换设备前请看[数据与隐私](#数据与隐私)。

## 安装与升级

从 [GitHub Releases](https://github.com/explore258/linuxdo-keep/releases/latest) 的 **Assets** 下载浏览器对应的压缩包，跳过自动生成的 Source code。

| 浏览器 | 下载文件 | 加载方法 |
| --- | --- | --- |
| Chrome / Edge | `linuxdo-keep-*-chrome.zip` | 解压到固定目录。在 `chrome://extensions/` 或 `edge://extensions/` 开启开发者模式，选择「加载已解压的扩展程序」，选中含 `manifest.json` 的目录。 |
| Firefox | `linuxdo-keep-*-firefox.zip` | 解压后打开 `about:debugging#/runtime/this-firefox`，点击「临时载入附加组件」，选择 `manifest.json`。此方式仅供临时体验。 |

**升级前建议备份。** 在「数据与备份」（旧版为「同步与空间」）中选择「导出 JSON（含压缩快照）」。Chrome / Edge 用户可将新版覆盖到原目录，再到扩展管理页点击刷新。请保留原扩展，避免卸载时丢失本地数据。

## 从收藏到精读

<table>
<tr>
<td width="63%" valign="top">
<h3>01　收藏有用的那一楼</h3>
<p>在帖子操作栏点「☆ 收藏」。主楼和回复各自保存，之后可以只保留需要的几楼。</p>
<img src="./docs/screenshots/inpage.png" width="100%" alt="Linux.do 帖子操作栏中的收藏入口">
<h3>02　在侧边栏快速找回</h3>
<p>按 <kbd>Alt</kbd> + <kbd>K</kbd>，输入标题、作者或标签。点「快照」就能查看已保存的正文，无需离开当前网页。</p>
<h3>03　打开独立阅读库</h3>
<p>按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>V</kbd>，按帖合并收藏。在大纲中跳到某一节，或点楼层号直达一条回复。</p>
</td>
<td width="37%" valign="top"><img src="./docs/screenshots/quick-find.png" width="100%" alt="侧边栏搜索和按帖合并"></td>
</tr>
</table>

## AI 建议，逐篇看清再采纳

打开收藏库的 **AI 待审核**，左边看队列，右边对照当前分类、标签、摘要和正文。可以直接改建议，点 **采纳并下一条** 继续审核。预览不会将帖子标为已读。

![AI 待审核界面，置信度筛选位于列表上方，采纳并下一条紧邻列表](./docs/screenshots/review-v15.png)

- **先看拿不准的**　点「<80%」集中检查低分建议。没有置信度的旧建议可在「全部」中找到。
- **批量整理高分项**　点「≥90%」后核对命中数量，或多选其中几条。只想沿用原目录时，选择「仅采纳已有分类」。
- **接着读**　从阅读中进入审核后，点「返回上次阅读」回到原来的段落。

<details>
<summary><strong>阅读快捷键与排版预览</strong></summary>

| 按键 | 操作 |
| --- | --- |
| <kbd>J</kbd> / <kbd>K</kbd> | 下一篇 / 上一篇 |
| <kbd>F</kbd> / <kbd>Esc</kbd> | 进入 / 退出专注阅读 |
| <kbd>S</kbd> / <kbd>R</kbd> | 星标 / 已读状态 |
| <kbd>O</kbd> | 打开原帖 |

![阅读与收藏设置，可实时预览暖纸主题与排版](./docs/screenshots/typography-v15.png)

</details>

## 数据与隐私

在「设置中心 → 数据与备份」导出含压缩快照的 JSON，可把正文一起带到新设备。也可导出 Obsidian Markdown 或 CSV。

**收藏默认保存在当前浏览器的 IndexedDB 中。** DoKeep 没有自建云服务。你可以分别决定是否启用模型、论坛书签同步和第三方存储。

| 功能 | 数据去向与范围 |
| --- | --- |
| 离线快照 | 已成功保存的 Markdown 正文可离线阅读。图片仍需联网，原图失效后可能无法显示。 |
| 论坛书签 | 从 Linux.do 单向读取。原站摘录用于预览和搜索。收藏库左栏「同步与任务」可手动同步、补抓正文和分批提交 AI 整理。 |
| AI 整理 | 配置后，请求发送到所选模型。普通模式可能包含正文、分类说明和标签。隐私板块、已识别的私信和未知板块默认仅发送标题与论坛原标签，也可选择完全跳过或改走本地模型。 |
| WebDAV / GitHub Gist | 同步收藏元数据，包括分类、摘要和个人批注。**云同步不上传正文快照**，迁移正文请用含快照的 JSON。 |
| JSON 备份 | 清空模型 API Key、WebDAV 密码和 Gist Token。文件仍可能包含个人批注、私信标题及所选正文，请妥善保管。 |

<details>
<summary><strong>扩展为什么需要这些权限？</strong></summary>

| 权限 | 用途 |
| --- | --- |
| `storage` / `unlimitedStorage` | 保存设置，为本地收藏与压缩快照提供存储空间。 |
| `sidePanel` | 打开 Chrome / Edge 侧边栏。 |
| `https://linux.do/*` | 显示收藏入口，读取楼层正文，复用登录状态导入书签并加载站内图片。 |
| `http://localhost/*` / `http://127.0.0.1/*` | 访问本地模型及开发测试页面。 |
| 可选 HTTP / HTTPS 站点权限 | 根据配置申请第三方模型或同步服务所需的访问权限。 |

</details>

## 从源码构建

使用 Node.js 24 和项目指定的 pnpm 版本。以下命令适用于 PowerShell。

```powershell
git clone https://github.com/explore258/linuxdo-keep.git
Set-Location linuxdo-keep
pnpm install --frozen-lockfile
pnpm build
```

Chrome / Edge 加载 `.output/chrome-mv3`。Firefox 执行 `pnpm build:firefox` 后，临时加载 `.output/firefox-mv2/manifest.json`。

<details>
<summary><strong>开发、测试与打包</strong></summary>

```powershell
pnpm dev                  # 启动开发模式
pnpm typecheck            # TypeScript 类型检查
pnpm lint                 # Biome 检查
pnpm test                 # 单元、集成和组件测试
pnpm test:coverage        # 覆盖率报告
pnpm exec playwright install chromium
pnpm test:e2e             # 构建并运行 Chromium 扩展测试
pnpm check                # 串联类型、规范和测试检查
pnpm zip                  # Chrome / Edge 压缩包
pnpm zip:firefox          # Firefox 压缩包
```

更多复测方法见 [多楼层、AI 队列与收藏库性能验收](./docs/acceptance.md)。

接手开发可先读[项目交接](./docs/handoff.md)，再按任务选择[修复、功能、界面或发布工作流](./docs/workflows/README.md)。

</details>

---

DoKeep 由社区独立开发，与 LINUX DO 官方无隶属或授权关系。请遵守社区规则，合理使用导入与巡检功能。项目采用 [MIT 许可](./LICENSE)，欢迎提交 [Issue](https://github.com/explore258/linuxdo-keep/issues) 或 Pull Request。
