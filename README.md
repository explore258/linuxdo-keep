# DoKeep

**面向 [LINUX DO](https://linux.do/) 的本地优先收藏与离线阅读扩展。**

DoKeep 可单独收藏主楼或回复，将正文保存为本地 Markdown 快照。同一主题下的收藏可合并阅读，也可逐楼批注和更新。即使原帖后来无法访问，已保存的正文仍可离线查阅。

**手机上用论坛书签收藏，电脑上用 DoKeep 接着读。** 首次批量导入历史书签后，可通过[原站书签增量同步](#原站书签增量同步)手动或自动获取新增内容，无需在电脑上逐条重新收藏。

[下载最新正式版](https://github.com/explore258/linuxdo-keep/releases/latest) · [安装与升级](#安装与升级) · [使用手册](./USER_GUIDE.md) · [更新日志](./CHANGELOG.md) · [反馈问题](https://github.com/explore258/linuxdo-keep/issues)

<p align="center">
  <a href="https://github.com/explore258/linuxdo-keep/releases/latest"><img src="https://img.shields.io/github/v/release/explore258/linuxdo-keep?label=Release&color=0d9488&style=flat-square" alt="最新版本"></a>
  <a href="https://github.com/explore258/linuxdo-keep/actions/workflows/ci.yml"><img src="https://github.com/explore258/linuxdo-keep/actions/workflows/ci.yml/badge.svg" alt="持续集成"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569?style=flat-square" alt="MIT 许可"></a>
</p>

![DoKeep 收藏库，左侧为分类与标签，中间为按主题合并的收藏列表，右侧为正文和楼层目录](./docs/screenshots/reader-v17.png)

*DoKeep 1.7 收藏库，使用示例数据。主楼、第 14 楼和第 32 楼分别保存，通过楼层目录直接跳转。*

## 核心功能

### 原站书签增量同步

原站同步默认仅读取 LINUX DO 书签。手机端只需使用论坛自带的书签功能，无需安装 DoKeep。

1. **首次导入**　在电脑上登录同一论坛账号，点击收藏库左下角的「首次导入」。扫描后先核对数量，再确认写入。历史书签默认标为已读。
2. **日常同步**　点击「同步」即可检查新增书签。也可在「管理与设置 → 原站同步」开启自动同步，间隔到期后，下次访问论坛时触发。新增书签标为未读，方便集中查阅。
3. **补抓与整理**　可分别设置是否为新增书签补抓正文、是否提交 AI 审核，并限制每轮处理数量。导入后可按来源区分插件收藏、历史导入与增量同步，也可按导入时间排序。
4. **可选清理**　支持此开关的版本可在增量同步新建本地收藏且完整保存正文后取消对应原站书签。取消影响同账号的所有设备，开启前请备份。较早版本的原站同步仅读取书签。

<details>
<summary>同步频率、断点与重复收藏的处理方式</summary>

- 自动同步默认关闭。开启后默认间隔为 24 小时，也可选 6 或 12 小时。手动同步每轮最多检查 10 页，自动同步最多 3 页。
- 未完成的检查会保留进度。距上次历史核对满 7 天后，下一次同步会分批复查历史书签，补齐遗漏。
- 同一主题的同一楼层只保留一条记录。重复同步保留本地分类、标签、星标和已读状态，论坛备注只填入空白批注。
- 在论坛取消书签不会删除本地副本。已在本地永久删除的原站导入记录默认跳过，可重置忽略名单后重新扫描。

详见[首次迁移](./USER_GUIDE.md#首次迁移)与[日常同步与核对](./USER_GUIDE.md#日常同步与核对)。

</details>

### 按楼收藏与离线阅读

一篇教程的安装步骤可能在主楼，修正命令在第 14 楼，兼容性说明在第 32 楼。分别点击这三处的「收藏」，就能在收藏库中按楼层顺序连续阅读。也可以只收藏其中一条回复。

- **侧边栏**　浏览网页时即可搜索收藏、展开快照、查看批注与一键留存图片，无需切换页面；阅读时支持鼠标后退侧键直接返回列表。
- **独立阅读器**　通过文章大纲定位章节，通过楼层目录定位回复，顶栏下方提供轻量阅读进度条。支持专注阅读、代码复制和 Markdown 复制。同一次使用中切换文章后，可回到上次阅读的位置。
- **离线图片按需分级留档**　默认保持纯文轻量（KB 级），重要帖子可一键「留存图片」或单图留档，亦可在设置中开启「加星标自动留图」或「指定分类自动留图」。本地自动等比缩放转码为 WebP（动图原样保护）并按 SHA-256 跨帖去重；原图 404 或断网时仍可本地秒开，无图模式下严格零外联且支持已留档图原地安全展开。
- **阅读偏好**　内置 11 套护眼主题（白天 4 套 + 夜间 7 套），紧凑色卡随点随切，白天与夜间各自记忆预设，并支持阅读区独立主题。字体、字号、行距、正文宽度和智能首行缩进（含单换行长段与折叠块）可调，侧边栏与独立阅读器共用偏好；原帖收藏按钮自动适配论坛原生及第三方自定义皮肤配色。

### 检索、多端同步与整理

- **升级版局部/全文搜索**　支持 `#标签`、`@作者`、`in:title/note/body/summary`、`is:unread/starred/404`、`has:note/snapshot/links`、`-排除词`、`"精确短语"` 及外链 URL 检索，带安全高亮、正文摘录与搜索历史；`Alt+K` 命令面板亦可一键开启全文检索。
- **多端无冲突自动云同步**　支持 WebDAV（内置坚果云 / Alist / Nextcloud / 自定义预设、自动建目录，可选伴生压缩正文快照及不可变内容寻址图片增量同步，支持一键清理云端未引用图片与本地+云端同时清空）与 GitHub 私有 Gist（自动发现已有同步库，保持纯元数据轻量模式），具备 20 秒变更防抖自动推送、打开自动拉取、定时兜底与 `ETag`/版本乐观锁防并发覆盖，并在左下角提供可隐藏的极简同步状态胶囊与冲突一键定位。
- **分类与标签**　可为分类设置图标、调整顺序或合并分类。支持将论坛标签转为个人标签、合并重复标签和清理低频标签。
- **批量操作**　多选收藏后可移动分类、增删标签、调整星标和已读状态、导出或打开原帖。误删后可撤销，也可从回收站恢复。回收站支持按周期自动清理。

### 本地规则与 AI 辅助整理

- **本地规则**　按论坛板块或标题正则表达式匹配，自动归类并添加标签。规则命中后可跳过模型调用。
- **AI 建议与批次撤销**　默认预设 DeepSeek（兼容任意 OpenAI 接口及本地 Ollama），可生成摘要、提取外链并推荐分类和标签。在「待审核」中对照正文修改建议，按置信度筛选，逐条或批量采纳，并支持精准撤销批次且保留后续手工与跨端编辑。

### 快照更新与维护

原帖修改后，可对指定楼层执行「更新快照」，先查看新旧正文差异，再决定是否采用。采用后可在本机恢复上一版。原帖已删除、访问权限不足或请求失败时，保留已有快照。

对于大量历史收藏，可分批补抓缺失正文，也可通过失效巡检检查原帖的访问状态。批量快照维护支持暂停和断点续作。可在「数据与备份」查看 4 格冷热存储占用（元数据、文字快照、离线图片与平均单篇体积）及 Top 10 图片占用排行，支持按帖释放图片、扫描清理本地残留，以及按需清空离线快照或离线图片并保留全部收藏记录。

## 安装与升级

从 [GitHub Releases](https://github.com/explore258/linuxdo-keep/releases/latest) 的 **Assets** 下载对应的扩展包。页面中的 Source code 为项目源码。

| 浏览器 | 扩展包 | 安装方式 |
| --- | --- | --- |
| Chrome / Edge | `linuxdo-keep-*-chrome.zip` | 解压到固定目录。打开 `chrome://extensions/` 或 `edge://extensions/`，开启开发者模式，选择「加载已解压的扩展程序」，选中含 `manifest.json` 的目录。 |
| Firefox | `linuxdo-keep-*-firefox.zip` | 解压后打开 `about:debugging#/runtime/this-firefox`，选择「临时载入附加组件」并打开 `manifest.json`。此方式仅供临时体验。 |

**升级前请先备份。** 在「管理与设置 → 帮助与关于」顶部可手动点击「检查更新」获取最新正式包链接；在「管理与设置 → 数据与备份」中可导出「JSON（含压缩快照）」并在合并冲突面板中可视化对比恢复。Chrome / Edge 用户将新版解压到原目录并覆盖旧文件，然后在扩展管理页刷新。请保留原扩展，卸载可能导致本地数据丢失。

### 首次使用

1. 打开 LINUX DO 主题，在主楼或回复下方点击带书签图标的「收藏」。
2. 按 **Alt + K** 打开侧边栏，找到刚保存的楼层，打开快照确认正文已保存。
3. 按 **Alt + Shift + V** 打开独立收藏库，选择「按帖」合并阅读。已有论坛书签的用户可点击左下角的「首次导入」，核对数量后再导入。

<details>
<summary>阅读快捷键</summary>

| 按键 | 操作 |
| --- | --- |
| `J` / `K` | 下一篇 / 上一篇 |
| `F` / `Esc` | 进入 / 退出专注阅读 |
| `S` / `R` | 切换星标 / 已读状态 |
| `O` | 打开原帖 |

</details>

## 同步与备份

**换设备时，如需保留离线正文，请导出含压缩快照的 JSON。**

| 用途 | 方式 | 数据范围 |
| --- | --- | --- |
| 同步论坛书签 | [原站增量同步](#原站书签增量同步) | 从论坛单向导入书签，可按需补抓正文。 |
| 多端整理收藏 | WebDAV / GitHub Gist | 支持智能自动同步与双向合并、仅推送或仅拉取。按字段合并分类、标签、批注和阅读状态并保留可视化冲突记录；WebDAV 可分别开启伴生压缩文字快照与内容寻址去重图片同步，Gist 保持纯元数据轻量模式。 |
| 备份与恢复 | JSON | 轻量版保存元数据，含压缩快照版同时保存已有正文。可在另一台设备上导入并合并。 |
| 在其他工具中使用 | Markdown / CSV | 导出适用于 Obsidian 的 Markdown，或用电子表格处理 CSV 收藏清单。 |

## 数据与隐私

收藏和快照默认存储在当前浏览器配置文件的 IndexedDB 中。DoKeep 没有自建云服务。**收藏、检索和离线阅读无需配置 AI 模型或第三方存储。**

- **离线范围**　导入论坛书签后，需成功补抓正文才能离线阅读全文。默认不主动缓存全部外链图片以控制空间，重要帖子可按需手动留档或通过「加星标 / 指定分类」自动将图片压缩去重存入本地，避免原图失效后无法查看。
- **模型请求**　启用 AI 整理后，所选模型可能收到正文、分类说明和标签。对命中隐私保护规则的内容，默认仅发送标题与论坛原标签，也可选择跳过或仅使用本机 Ollama。
- **备份文件**　导出 JSON 时会清空模型 API Key、WebDAV 密码和 Gist Token。文件仍可能包含私信标题、个人批注和正文，请妥善保管。

<details>
<summary><strong>扩展为什么需要这些权限？</strong></summary>

| 权限 | 用途 |
| --- | --- |
| `storage` / `unlimitedStorage` | 保存设置，为本地收藏、压缩快照与离线图片提供存储空间。 |
| `alarms` | 仅用于后台多端云同步定时兜底与防休眠调度，无额外站点权限。 |
| `sidePanel` | 打开 Chrome / Edge 侧边栏。 |
| `https://linux.do/*` | 显示收藏入口，读取楼层正文，复用登录状态导入书签并加载站内图片。 |
| `http://localhost/*` / `http://127.0.0.1/*` | 访问本地模型及开发测试页面。 |
| 可选 HTTP / HTTPS 站点权限 | 根据配置申请第三方模型或同步服务所需的访问权限。 |

</details>

## 从源码构建

使用 Node.js 24 和 `package.json` 指定的 pnpm 版本。以下命令适用于 PowerShell。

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

更多测试说明见[专项验收](./docs/acceptance.md)。

</details>

## 许可与反馈

DoKeep 是独立开发的社区项目，与 LINUX DO 官方无隶属关系。请遵守社区规则，仅保存有权访问的内容。

项目采用 [MIT 许可](./LICENSE)。欢迎通过 [Issues](https://github.com/explore258/linuxdo-keep/issues) 报告问题或提出建议。提交截图或日志前，请移除个人信息和访问凭据。
