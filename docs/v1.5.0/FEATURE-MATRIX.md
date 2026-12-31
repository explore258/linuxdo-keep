# v1.4.0 → v1.5.0 功能迁移对照表

以 v1.4.0 为基线，末列关联[验收用例](ACCEPTANCE.md)。表中保留原设计目标，实际交付范围见[更新日志](../../CHANGELOG.md)。

| ID | 基线功能与数据语义 | 目标入口与变化 | 源码 | 用例 |
|---|---|---|---|---|
| F01 | 原站收藏按钮、主楼或单楼、成功后直达精读、论坛快捷入口 | 保持原路径与具体楼层 | C V | T01 |
| F02 | 工具栏、快捷键、侧栏分类及搜索、快照抽屉、主题、原帖、复制与大屏读 | 保留窄侧栏，复用主题及详情能力 | C S | T01 |
| F03 | 全部、星标、未读、审核、失效、回收站、分类、热门标签及计数 | 左栏保留收起和快捷设置 | V | T02 |
| F04 | 标题、作者、标签、摘录、摘要、批注等检索，按需全文、命令搜索 | 保持各入口原有搜索范围，全文独立开关 | V S U | T02 |
| F05 | 收藏、导入、发帖、最近修改时间及双向排序 | 默认收藏倒序。旧记录无导入时间两方向均排后 | V | T02 |
| F06 | 按帖聚合与平铺、楼层导航、同帖跨分类归拢 | 保留同帖多条记录，操作显示目标楼层和范围 | V R | T03 |
| F07 | 虚拟列表，摘要、个人标签和原帖标签回退，来源、星标、软删 | 中栏连续列表，保留原信息与按钮 | V U | T02、T13 |
| F08 | 多选、范围选、筛选内全选、移动、增删标签、已读、星标、AI、Markdown 导出、删除 | 保留吸底批量栏，回收站另有恢复和永久删除 | V U | T02 |
| F09 | 打开原帖或停留 3 秒自动已读、手动标记、全部已读、未读防跳动 | 阅读与收藏设偏好，未读视图保留稳定焦点 | V | T02 |
| F10 | 3 秒删除倒计时和撤销、单条与批量恢复、清空、保留周期 | 卡片及回收站，永久操作独立确认 | V U D | T10 |
| F11 | 来源、原版块、作者、收藏和首次导入时间、原帖时间、快照信息 | 阅读头部和详情。区分插件收藏、历史导入、增量同步 | V R | T03 |
| F12 | AI 摘要、原帖标签转个人标签、编辑标签、外链、批注防抖与搜索导出 | 保持楼层归属，摘要可折叠 | V R | T03 |
| F13 | Markdown、链接、代码复制、引用、列表、图片、灯箱、无图阅读 | 保留离线语义并修复渲染缺陷 | R | T04 |
| F14 | 专注、进度、目录、快捷键、星标、已读、打开原帖、更多菜单 | 增加 Aa、分级侧边大纲、会话内返回定位 | V R | T03 |
| F15 | 无正文、快照恢复、原帖失效和无权限标识 | 保留离线阅读与手动恢复入口 | R N | T04 |
| F16 | AI 单项审核、选择已有目录、允许创建、忽略、原审核表 | 收藏库独立视图，保留原入口可达，新增字段对照和改后采纳 | V A D | T05 |
| F17 | 一键全部采纳、仅采纳已有、将新建目录列表、全部忽略 | 中栏常驻，显示实际范围和提交结果 | V A D | T06 |
| F18 | 待整理一键整理、单条重跑、批量排队、状态及错误 | 前移至对应视图，重跑与采纳分开 | V A | T07 |
| F19 | 分类图标库、说明、新建、改名、排序、合并、删除并迁移、待整理保护 | 左栏快捷操作和完整分类管理并存 | U D | T08 |
| F20 | 标签引用统计、搜索、归一化、改名、同名合并、目标选择 | 热门标签旁直接进入管理 | U D | T08 |
| F21 | 管理弹窗、独立设置、主题与帮助入口 | 七页共用同一配置源，保留旧入口映射 | P | T09 |
| F22 | API、模型、连通测试、标签策略、分类、隐私、前置规则 | AI 助手和自动整理规则 | P A | T07 |
| F23 | 原站识别、扫描预览、确认、续扫、报告、历史已读 | 原站同步的历史迁移分组，首次引导 | N P | T11 |
| F24 | 正文补抓、暂停恢复、失败清单、分批 AI、仅完整或全部 | 任务详情与迁移步骤，显示费用风险 | N A | T11 |
| F25 | 增量、重复去重、忽略、冷却、核对、低频巡检 | 左栏执行，原站同步设策略，失效视图可进入 | N P | T11 |
| F26 | 热表与压缩快照量、原始字数、平均压缩量、清理快照 | 数据与备份，清理前告知离线阅读影响 | P D | T10 |
| F27 | 仅本地、WebDAV、私有 Gist、保存与双向合并 | 云端配置独立于论坛单向同步 | P D | T12 |
| F28 | 轻量及含快照 JSON、JSON 导入、CSV、Obsidian Markdown、冲突保留 | 数据与备份，继续移除密钥 | P D | T12 |
| F29 | 账号变化、拒绝访问与限流、任务进度保留 | 就近显示恢复路径，不重建任务 | C N | T11 |
| F30 | 既有主题、历史配置、旧备份、数据库与浏览器权限 | 升级兼容，新增偏好缺省回退 | P D C | T09、T13 |

## 七页设置字段清单

以 [AppSettings 与 DEFAULT_SETTINGS](../../src/types/index.ts)、[配置合并](../../src/core/settings/store.ts) 和 [现有表单](../../src/ui/components/SettingsCenter.tsx) 核验。保留配置字段不代表创建对应的编辑控件。新偏好合并应覆盖缺失字段测试。

| 目标 | 迁入字段或操作 | 核对点 |
|---|---|---|
| 通用设置 | theme、showSidebarNavEntry、groupByTopic、快捷键说明 | system / light / dark。allowedDomains 保持原值和权限边界 |
| 阅读与收藏 | autoCaptureSnapshot、showSnapshotImages、autoMarkReadOnOpen，新增排版偏好 | 显图与无图语义相反，切勿重复取反。阅读主题和应用主题分开 |
| AI 助手 | llm 下 providerName、baseUrl、apiKey、model、timeoutMs、maxInputChars、temperature、confidenceThreshold、aiTagMode、disableThinking、concurrency，及 autoClassifyOnSave | 毫秒与秒正确换算。默认 1400 字、45 秒、并发 3。标签策略保留 open / strict。用户旧值优先 |
| AI 助手 · 隐私 | privacy 下 privateCategories、strategy、localBaseUrl、localModel | title-only 仅标题和原标签、skip 跳过、local-only 仅本地。不能回退发送云端正文 |
| 自动整理规则 | rules，命中条件、目标分类、跳过 AI、顺序和删除 | 保留原匹配语义，测试规则与隐私同时命中 |
| 原站同步 | nativeSync 下 baseOrigin、username、autoSyncEnabled、cooldownHours、fetchFullSnapshots、maxSnapshotsPerRun、importAsRead、triggerAiOnSync、ignoredBookmarkIds | 6 / 12 / 24 小时，默认 24。自动同步和新增自动送审默认关闭。保留忽略 ID 与每轮上限 |
| 数据与备份 | trashRetentionDays，sync 下 provider、webdavUrl、webdavUsername、webdavPassword、webdavPath、gistToken、gistId | 0 表示永不。仅本地默认。切换服务不清除另一服务配置 |
| 帮助与关于 | 使用指南、快捷键、版本、更新内容 | 来源为实际版本和功能，更新原管理中心导航说明 |

## 源码索引

- C　[wxt.config.ts](../../wxt.config.ts) · [原站注入](../../src/entrypoints/content/) · [账号识别](../../src/entrypoints/background/forum-account.ts)
- V　[收藏库](../../src/entrypoints/vault/App.tsx)，重点看 reviewBatchMeta、handleBatchApproveReview、handleBatchDismissReview 及实际过滤和聚合顺序
- S　[侧栏](../../src/entrypoints/sidepanel/App.tsx)
- U　[共享组件](../../src/ui/components/) 下 BulkActionBar、FolderManagerPanel、TagManagerPanel、CommandSearch、PendingDeleteCard
- R　[渲染器](../../src/ui/components/MarkdownRenderer.tsx) · [楼层阅读](../../src/ui/components/MultiFloorReader.tsx) · [恢复](../../src/ui/components/SnapshotRecovery.tsx)
- A　[审核表](../../src/ui/components/AiReviewTable.tsx) · [后台 AI](../../src/entrypoints/background/ai-worker.ts)
- D　[仓储](../../src/core/db/repository.ts) · [备份](../../src/core/sync/exporter.ts)
- N　[原站同步](../../src/entrypoints/background/native-sync.ts) · [任务面板](../../src/ui/components/NativeTaskPanel.tsx)
- P　[设置中心](../../src/ui/components/SettingsCenter.tsx) · [设置弹窗](../../src/ui/components/SettingsModal.tsx) · [偏好与数据](../../src/ui/hooks/useVaultData.ts)

## 容易误搬的细节

现有审核计数遍历 filteredBookmarks。仓储 applyAiSuggestionsBatch 按书签 ID 写入，支持 folderOverrides、onlyExistingFolders 和 allowCreateFolder。目录名 trim 后忽略大小写，标签按库内规范归一化。事务还更新内容类型、时效、外链、AI 状态、标签元数据和字段时钟。不要只保存画面上的三列。空目录名在显示统计和仓储校验可能不同，按 T06 验证。dismissAiSuggestionsBatch 单独测。

总验收反馈已将置信度筛选纳入本轮。待审核队列支持全部、低于 80%、至少 90%，按真实建议分数过滤并联动计数、预告、采纳和忽略范围。缺失分数仅在全部中出现。单篇操作靠近列表且位置固定。旧审核台、分类与标签管理沿用收藏库中性背景和统一的采纳措辞。

V5 的内存撤销、网格缩放、默认选中值、账号、数量、静态耗时、清理周期和模拟按钮只用于评审。V5 省略的快照全文、分类图标、原隐私策略、清空确认、批量导出等仍按基线保留。
