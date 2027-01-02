# DoKeep 开发交接

> [接续约定](../AGENTS.md) · [代码地图](#代码地图) · [可选工作流](./workflows/README.md) · [专项验收](./acceptance.md)

## 当前交接

- **v1.10.1 补丁版已完成隔离验收并准备发布**：基于 Linux.do 实机书签接口核对，修复 `readNativeCleanupTarget` 因未置顶书签返回 `"pinned": null` 导致原站书签无法自动取消的问题，并新增 `fallbackAnchors` 备用早停锚点避免取消顶条新书签后下次增量同步被迫全量重扫。

- **v1.10.0（`b41aecb`，已发布）** 落地阶段三「离线图片按需分级留档系统」、WebDAV 不可变增量媒体同步与云端治理，以及原帖收藏按钮自定义主题色自适应（详见[阶段三设计文档](stage3-offline-images.md)、[更新日志](../CHANGELOG.md)与[使用手册](../USER_GUIDE.md)）：
  - **离线图片按需分级留档（Dexie v8）**：新增内容寻址去重冷表 `mediaAssets`（`Uint8Array` + SHA-256 去重）与 `bookmarkMedia` 映射表（支持 `saved`/`failed`/`removed` 墓碑），零迁移旧表、零新增外部依赖；实现 `OffscreenCanvas` 三档 WebP 压缩（动图保护 + 防负优化）、受控并发 ≤2 与 HTTP 429/CF 熔断、阅读器 `ObjectURL` 成对回收与本地优先渲染（原图 404/断网秒开、无图模式零外联安全展开）、L0/L1/L2 分级策略（星标/指定分类自动留图 + 软配额）、以及 4 格统计与 Top 10 占用治理。
  - **WebDAV 不可变增量媒体同步与云端清理**：新增 `/dokeep/backup.media.json` + `/dokeep/media/<sha256>.<ext>` 差集同步与拉取 SHA-256 完整性校验、单帖/单图释放 `removed` 墓碑防复活、可选本地+云端同时清空以及 `PROPFIND` 清理云端未引用图片（Gist 保持纯元数据轻量模式）。
  - **原帖收藏按钮自适应自定义皮肤**：实时采样同操作栏「回复」按钮（含 `.d-button-label`）渲染色并识别真实背景明暗（带 WCAG 3:1 对比度兜底），`content.js` 严格维持 `30,660 B`（`< 30,720 B` 门禁，阶段三零膨胀）。
- 隔离验收通过 `tsc`、`biome`（0 errors / 0 warnings）、LF 校验、Vitest **72 文件**、全量 **72/72** Playwright Chromium 端到端回归及 Chrome MV3 / Firefox MV2 双端构建。真实论坛写入、真实云端同步与 Firefox 实机待真机按需核验。

- **v1.9.0（`1d98190`，已发布）** 整合阶段一（搜索升级、侧键返回、紧凑色卡、30 秒开箱引导）、阶段二（WebDAV/Gist 多端无冲突自动云同步、乐观锁、伴生快照漫游）、原生融合收藏按钮与原站同步卡死根治。

- **v1.8.0（`d92a936`，已发布）** 整合取消原站书签、可视化恢复备份冲突、AI 审核批次撤销、首行缩进优化、11 套护眼主题、DeepSeek 默认预设与手动检查更新。

- v1.7.0 整合[界面重塑](v1.7.0/UI-REDESIGN-SPEC.md)、首行缩进与原帖书签按钮。原站增量同步、快照维护和迁移流程见[使用手册](../USER_GUIDE.md)。隔离验收通过 243 项 Vitest、63 项 Chromium 端到端测试和双端打包。合成库从 v1.6.0 升级后保留 40 条收藏与 35 份快照。Firefox 未做实机验证。

- v1.6.0 整合 P0、任务暂停与断点恢复、批量快照维护、单篇更新直检、默认通用设置和炭灰楼层条。白天与夜间可分别选主题，快捷按钮只切换两档，夜间默认新版炭灰，阅读区默认跟随。楼层目录在文章标题区，各楼层可直达更新，批注默认折叠。见[更新日志](../CHANGELOG.md)和[验收用例](v1.6.0/ACCEPTANCE.md)。
- [v1.6.0 开发任务书](v1.6.0/README.md) 的 P0 五阶段已完成隔离联调。v1.5.0 合成旧库升级保留正文与个人字段，复杂表格可随完整备份恢复，更新仅写目标楼层。Chromium 回归首次 59/60，另一项在拦截外部样例图片后重跑通过。Edge 已做隔离冒烟，Firefox MV2 已构建，未做 Firefox 实机验证。
- v1.5.0 包含阅读库、大纲与排版、AI 待审核及设置中心改版。见[更新日志](../CHANGELOG.md)、[验收记录](v1.5.0/ACCEPTANCE.md)和[正式版本列表](https://github.com/explore258/linuxdo-keep/releases)。
- 已完成隔离验证，使用合成数据。Firefox MV2 已打包，真机授权、真实个人库升级与真实云端同步尚未验证。后续候选见下方待办。

DoKeep 是 Linux.do 的本地优先收藏夹。第一目标是可靠保存指定楼层，原帖不可访问时仍能离线阅读。AI 负责辅助分类、规范标签、摘要与外链提取，阅读界面保持轻量。开发时优先保护已有快照、目录、标签和批注。

## 核对基线

在仓库根目录核对当前分支、最近标签和标签后的变更。怀疑进度分散在其他窗口时，先确认各工作树的位置。

```powershell
git status -sb
git worktree list
git log -6 --oneline
git describe --tags --abbrev=0
git log --oneline "$(git describe --tags --abbrev=0)..HEAD"
```

| 状态 | 当时已具备的能力 |
| --- | --- |
| v1.3.0 · `d7988fc` | 可恢复的三阶段迁移。先扫描并确认导入，再补抓正文，最后按需分批 AI 整理 |
| 主分支 · `c1eeb76`、`9ed7d84` | 从已开页面识别账号，区分访问错误，兼容混合格式标签，渲染失败时保留进度入口 |
| 主分支 · `dcd028c`、`8288ec6` | 分离原站摘录和 AI 摘要，收藏库侧栏提供日常同步和任务管理 |
| 主分支 · `febc5c8` | 补抓降频、遇验证暂停、支持同账号论坛页面恢复与单篇重试 |
| v1.4.0 · `fb8a3f3`、`cedeb76`、`38c0712` | 字段级备份合并、删除与冲突保护、首次导入时间及来源、版本准备 |

v1.5.0 延续上表的数据兼容逻辑。排查前确认用户实际安装来源。源码快进不会更新已加载的扩展。

## 代码地图

项目使用 WXT、React、TypeScript 与 Dexie，构建 Chrome MV3 和 Firefox MV2。入口按问题选读。

| 问题 | 先看哪里 | 验证重点 |
| --- | --- | --- |
| 原站按钮、账号和访问失败 | [页面注入](../src/entrypoints/content/)、[账号识别](../src/entrypoints/background/forum-account.ts)、[论坛 API](../src/core/discourse/api.ts) | 多账号不猜身份，识别拒绝、限流和验证页，避免扩大注入体积 |
| 扫描、确认、增量和补抓 | [后台调度](../src/entrypoints/background/native-sync.ts)、[迁移](../src/core/sync/native-migration.ts)、[任务](../src/core/sync/native-work.ts) | 扫描不写入正式收藏，确认可恢复，重复同步不覆盖手工信息 |
| 数据、备份和离线阅读 | [表结构](../src/core/db/index.ts)、[读写](../src/core/db/repository.ts)、[导入导出](../src/core/sync/exporter.ts) | 保留旧数据兼容性，分开核对书签元数据和压缩快照 |
| 任务与设置 | [设置](../src/ui/components/SettingsCenter.tsx)、[日常任务](../src/ui/components/NativeTaskPanel.tsx)、[恢复入口](../src/ui/components/SnapshotRecovery.tsx) | 首次迁移有引导，日常操作可查看进度、暂停和恢复 |
| 多楼层、侧栏与 AI | [收藏库](../src/entrypoints/vault/App.tsx)、[侧栏](../src/entrypoints/sidepanel/App.tsx)、[AI 队列](../src/entrypoints/background/ai-worker.ts) | 锚点和批注跟随正确楼层，保护用户修改，避免重复计费 |

### 同步与时间语义

- Linux.do 原生书签单向拉入本地。手机上用同一账号新增的原站书签可通过日常增量同步拉取。来源数据无法可靠区分手机和桌面。备份导入合并属于另一条路径。
- 同一主题的不同楼层各自保存。原站重复导入只补缺失信息，保留已有批注、分类、已读状态、忽略记录和回收站状态。复现时用模拟数据，禁止用清库、卸载、重导解决显示问题。
- 原站 `excerpt` 可能截自正文开头。有正文时避免重复展示，缺正文时保留阅读线索。AI 生成内容单独放在 `summary`，旧记录要覆盖兼容读取、搜索和导出。
- 补抓用于缺失的快照。遇站点验证时保留进度，核对同站同账号页面，按提示恢复或手动保存已加载的目标楼层。不要绕过验证或持续重试。详见[使用指南](../USER_GUIDE.md)。

| 字段 | 含义 | 易误解之处 |
| --- | --- | --- |
| `createdAt` | 默认倒序使用的收藏时间 | 原生导入取原站收藏时间，解析失败回退到当前时间，历史帖未必排在前面 |
| `importedAt` | 原生历史导入或增量同步首次写入时间 | 重复同步不重置，旧数据不补造，缺失时两种导入排序均排后 |
| `postCreatedAt` | 原帖或楼层发布时间 | 与收藏操作无关，可能缺失 |
| `updatedAt` | 本地记录修改时间 | 已读、标签、批注或补抓都可能改变它，不能据此判断正文是否更新 |
| `capturedAt` | 快照保存时间 | 当前没有按这个时间定期刷新已有正文 |

## 待办与验收样例

下表供下一轮选题，不代表已开始开发或已确定版本。优先按用户当次指定的范围执行。

| 顺序 | 任务与状态 | 可验证的完成条件 |
| --- | --- | --- |
| 已完成（未发布） | 可视化恢复备份冲突 | [设计文档](conflict-recovery.md)覆盖双栏对比、过期冲突保护与 JSON 恢复路径兼容 |
| v1.6.0 P0（已发布） | 单楼层更新快照与差异预览 | [验收用例](v1.6.0/ACCEPTANCE.md)覆盖确认前预览、局部写入、失败保护和恢复上一版 |
| 已完成（未发布） | AI 审核批次撤销 | [设计文档](ai-review-batch-undo.md)覆盖字段级精准回退、后续手工/跨端变更保留与空目录回收 |

## 验收与交付

使用 Node.js 24 和仓库锁定的 pnpm 版本，交接时为 12.4.1。新环境在独立工作目录执行 `pnpm install --frozen-lockfile`。浏览器测试需要 `pnpm exec playwright install chromium`。

- 文档与流程修改检查路径、链接、YAML、流程可达性和 `git diff --check`。代码改动先复现或新增测试，再运行相关用例、`pnpm typecheck`、`pnpm lint` 和 `pnpm test`。
- 浏览器变更在独立测试配置中执行 `pnpm test:e2e`。完整检查用 `pnpm check`，其中已包含前述类型、静态、单元和浏览器检查。另用 `pnpm build:firefox` 验证 Firefox 构建。迁移、多楼层和 AI 队列按[专项验收](./acceptance.md)扩展。
- **构建会写入 .output**。`test:e2e` 先执行构建。有人正在用开发目录加载扩展时，在独立工作树中验证相同改动，使用合成书签和模拟模型。避免覆盖正在使用的构建、重载真实扩展或访问个人数据。
- [主分支 CI](../.github/workflows/ci.yml) 检查类型、规范、单元测试和双端构建，需另核对浏览器测试证据。只有明确发版才推送版本标签。推送 `v*` 会触发[自动发布](../.github/workflows/release.yml)，从[日志提取脚本](../scripts/extract-release-notes.mjs)生成说明并上传两个 ZIP。
- 每轮交接记录基线、实际修改、命令和结果、未验证项、风险与下一步。提交与推送遵循当前项目有效授权，仅暂存本次文件。保持本地交接记录、浏览器资料和密钥私有。

## 新会话启动提示

在 Codex 或 Antigravity 中都打开本仓库根目录。日常接续只需一句话。

> 按 AGENTS.md 接着做。
