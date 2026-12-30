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

**DoKeep 是一款为 Linux.do 设计的本地收藏夹。** 在帖子里点一次「☆ 收藏」，就能把这一楼的正文保存到浏览器。以后想找某句回复，搜标题、作者、批注或快照正文就行。无需配置 AI，也能使用收藏、检索和离线阅读。

![三栏精读页，左侧选择分类，中间查找收藏，右侧连读主楼和两条回复](./docs/screenshots/reading.png)

<p align="center"><sub>示例数据 · 主楼、#14 和 #32 各自保存，在同一篇里连读</sub></p>

> [!NOTE]
> [v1.3.0](https://github.com/explore258/linuxdo-keep/releases/tag/v1.3.0) 新增三阶段书签迁移。先核对数量，再补抓正文，最后按需整理。[首次迁移指南](./USER_GUIDE.md#首次迁移) · [查看更新日志](./CHANGELOG.md) · [从源码构建](#从源码构建)

## 安装与升级

从 [GitHub Releases](https://github.com/explore258/linuxdo-keep/releases/latest) 的 **Assets** 下载浏览器对应的压缩包，跳过自动生成的 Source code。

| 浏览器 | 下载文件 | 加载方法 |
| --- | --- | --- |
| Chrome / Edge | `linuxdo-keep-*-chrome.zip` | 解压到固定目录。在 `chrome://extensions/` 或 `edge://extensions/` 开启开发者模式，选择「加载已解压的扩展程序」，选中含 `manifest.json` 的目录。 |
| Firefox | `linuxdo-keep-*-firefox.zip` | 解压后打开 `about:debugging#/runtime/this-firefox`，点击「临时载入附加组件」，选择 `manifest.json`。此方式仅供临时体验。 |

**升级前建议备份。** 在「同步与空间」中选择「导出 JSON（含压缩快照）」。Chrome / Edge 用户可将新版覆盖到原目录，再到扩展管理页点击刷新。请保留原扩展，避免卸载时丢失本地数据。

## 从一篇帖子开始

<table>
  <tr>
    <td width="64%" valign="top">
      <h3>① 在论坛里收藏</h3>
      <p>在主楼或任意回复下点击 <b>☆ 收藏</b>。只想留下某条解决方案，也可以单独收藏回复。</p>
      <img src="./docs/screenshots/inpage.png" alt="帖子操作栏中的收藏按钮与收藏成功提示" width="100%">
      <h3>② 在侧边栏找回</h3>
      <p>按 <kbd>Alt</kbd> + <kbd>K</kbd> 打开侧边栏。用作者、标签或个人批注查找，只有在需要搜索正文时才打开「全文」。</p>
      <h3>③ 在大屏里连读</h3>
      <p>按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>V</kbd> 打开独立阅读库。点楼层号直达回复，逐楼加星或写批注，再把精选内容复制成 Markdown。</p>
    </td>
    <td width="36%" valign="top"><img src="./docs/screenshots/quick-find.png" alt="侧边栏中的按帖合并、搜索框和分类筛选" width="100%"></td>
  </tr>
</table>

| 想做什么 | 在哪里操作 |
| --- | --- |
| 把手机上的 Linux.do 书签带回电脑 | 「导入与巡检」中识别账号，点击「扫描并预览」并确认导入，随后可开启低频单向同步。默认冷却 24 小时，访问论坛时才检查。 |
| 给大量收藏分类 | 在「待整理」批量提交，去「AI 待审核」选择采纳、调整或忽略。支持本地规则、OpenAI 兼容接口及本地 Ollama。 |
| 找回误删的回复 | 先点撤销，或去「回收站」按楼层恢复。默认保留 30 天，可调整或关闭自动清理。 |
| 把笔记带到其他应用 | 在「同步与空间」导出 Obsidian Markdown 或 Excel 可读的 CSV。 |

<details>
<summary><strong>阅读快捷键与更多界面</strong></summary>

| 按键 | 操作 |
| --- | --- |
| <kbd>J</kbd> / <kbd>K</kbd> | 下一篇 / 上一篇 |
| <kbd>F</kbd> / <kbd>Esc</kbd> | 进入 / 退出专注阅读 |
| <kbd>S</kbd> / <kbd>R</kbd> | 星标 / 已读状态 |
| <kbd>O</kbd> | 打开原帖 |

![分类管理与图标选择](./docs/screenshots/settings.png)

</details>

## 数据与隐私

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
