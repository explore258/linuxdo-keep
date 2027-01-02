# 可视化备份合并冲突恢复设计文档

> 目标：将 DoKeep 既有 Dexie v6 `mergeConflicts` 结构化冲突数据与 `resolveMergeConflict` 事务能力，转化为面向普通用户的可视化对比与安全恢复工作台，彻底告别“手动导出 JSON 搜索 `conflicts`”的工程化门槛。

---

## 1. 用户场景

1. **多端并发编辑**：用户在公司与家里分别修改了同一篇收藏的个人批注、个人标签、所属分类、阅读状态或星标，执行 JSON 备份合并或 WebDAV / Gist 云同步后，系统保留胜出主值，并将被覆盖的候选版本安全暂存至 `mergeConflicts`。
2. **跨端永久删除 vs 本机活跃编辑**：设备 A 永久删除了某篇收藏并生成墓碑，设备 B 上该收藏仍有活跃内容或批注。合并时系统不会直接抹除设备 B 的数据，而是将其可逆隔离至回收站（豁免自动清理），并生成 `remote-tombstone-vs-local-live` 生命周期冲突供用户决定「恢复为活跃收藏（解除隔离）」或「保留删除隔离」。
3. **删后重建替换旧代（`displaced-old-incarnation`）**：远端明确删除并重建了同一帖子，替换了本机旧代记录；本机旧代的批注、标签、原离线快照与未决候选被打包为只读可恢复档案，用户可核对旧代摘要并一键「导出含快照恢复包」，确认后再标记已处理。
4. **普通本地编辑后的过期冲突保护**：冲突产生后，用户直接在收藏库里继续编辑了该篇收藏的批注或标签。此时旧冲突快照中的 `keptValue` / `keptUpdatedAt` 已落后于当前主值；界面须明确标示「本机主值已更新」，展示「最新本机值」与「历史冲突候选值」，防止误覆盖，同时提供安全结束冲突的显式出口，避免冲突永久卡死。

---

## 2. 冲突类型与语义映射表

### 2.1 冲突原因（`MergeConflictReason`）

| 内部标识 | 中文标签 | 语义色板 | 说明 |
| --- | --- | --- | --- |
| `concurrent-edit` | 并发编辑 | `amber` | 多端各自修改了同一字段，已保留较新版本，旧版待核对 |
| `equal-timestamp` | 同时刻分叉 | `indigo` | 两侧修改时间戳相同但内容不同，已按确定性规则保留一侧 |
| `ambiguous-legacy` | 旧版兼容待核对 | `neutral` | 来自缺少字段时钟的旧版备份，保守保留并暂存另一侧候选 |
| `remote-tombstone-vs-local-live` | 远端删除隔离 | `rose` | 远端已永久删除该收藏，本机活项已安全隔离至回收站 |
| `displaced-old-incarnation` | 旧代档案保留 | `indigo` | 远端删后重建已替换本机旧代，旧代批注与快照已归档 |
| `tombstone-ambiguous-recreate` | 删除后重建存疑 | `amber` | 远端试图重新激活已永久删除项，但缺少明确重建边界 |
| `native-ignored-ambiguous` | 原站忽略项存疑 | `neutral` | 收藏位于原站忽略名单中，已阻止静默复活 |
| `remote-folder-tombstone` | 远端删除分类 | `rose` | 远端已删除该分类，本机关联收藏已安全迁移至目标分类 |

### 2.2 字段语义与支持动作

| 实体 | 字段 (`field`) | 中文名 | 可读化呈现 | 支持动作 |
| --- | --- | --- | --- | --- |
| `bookmark` | `note` | 个人批注 | 保留完整多行文本对照，空值显示「（无批注）」 | 保留当前 / 恢复候选 / 合并追加 |
| `bookmark` | `tags` | 个人标签 | 结构化标签胶囊 + 候选侧标注新增（`+`）/ 移除（`-`）差异 | 保留当前 / 合并追加（数组候选额外支持「恢复候选」） |
| `bookmark` | `folderId` | 所属分类 | 映射真实分类名称，缺失时标「未知分类」 | 保留当前 / 恢复候选 |
| `bookmark` | `readStatus` | 阅读状态 | `unread`→未读、`read`→已读、`archived`→已归档 | 保留当前 / 恢复候选 |
| `bookmark` | `starred` | 星标状态 | `true`→已加星标、`false`→未加星标 | 保留当前 / 恢复候选 |
| `bookmark` | `deletedAt` | 回收站状态 | 无值→活跃收藏；时间戳→回收站（具体时间） | 保留当前 / 恢复候选 |
| `bookmark` | `remindAt` | 提醒时间 | 格式化日期时间或「无提醒」 | 保留当前 |
| `bookmark` | `ai` | AI 整理信息 | 提炼摘要、类型、状态与置信度要点 | 保留当前 |
| `bookmark` | `aliveStatus` | 存活状态 | 正常 / 404 已删 / 无权限 / 未检测 + 巡检时间 | 保留当前 |
| `bookmark` | `meta` | 帖子元信息 | 提炼标题、作者、原板块等变更要点 | 保留当前 |
| `bookmark` | `lifecycle` | 生命周期 | 按 `reason` 展示双侧状态与旧代摘要（标题/批注/标签/快照字数） | 隔离态支持「恢复为活跃收藏」「保留删除隔离」；旧代档案提供「导出含快照恢复包」与「确认已核对」 |
| `folder` | `name` | 分类名称 | 直接展示名称（系统分类 `待整理` 不可覆盖） | 保留当前 / 恢复候选（非系统分类） |
| `folder` | `description` | 分类说明 | 多行文本对照 | 保留当前 / 恢复候选 / 合并追加 |
| `folder` | `icon` | 分类图标 | 展示图标语义名 | 保留当前 / 恢复候选 |
| `folder` | `color` | 分类颜色 | 色块预览 + 色值 | 保留当前 / 恢复候选 |
| `folder` | `order` | 分类排序 | 「第 N 位」可读序号（系统分类不可改） | 保留当前 / 恢复候选（非系统分类） |
| `folder` | `lifecycle` | 分类生命周期 | 展示删除时间、迁移目标分类与原分类摘要 | 确认已核对 |

---

## 3. 版本偏移与过期冲突保护机制

1. **严守底层默认契约**：`resolveMergeConflict(id, resolution)` 不传 `options` 时保持原有严格版本校验，普通本地编辑绝不会静默丢弃未决冲突，保障 `tests/integration/sync-export.test.ts` 全部不变量。
2. **实时过期检测（`detectConflictStale`）**：
   - 将冲突记录中的 `keptUpdatedAt` / `keptValue` 与当前数据库中实体的实时 `fieldTimestamps[field]`（或 `updatedAt`）及实时字段值做规范比对（与 `repository.ts` 校验口径完全一致）。
   - 若检测到实体字段已被普通本地编辑推进，标记 `isStale = true`：
     - 卡片头部与左栏顶部出现柔和琥珀提示：「本机主值已更新（自检测后有新编辑）」；
     - 左栏明确展示「最新本机值」，并可展开核对冲突发生时的历史保留快照；
     - 提供安全主动作 **「保留最新主值并结束冲突」**（显式传入 `expectedFieldUpdatedAt: currentFieldTs` 给 `resolveMergeConflict(id, 'keep', db, { expectedFieldUpdatedAt })`）；
     - 若用户确实需要以历史候选覆盖或追加，须先勾选「确认以历史候选覆盖/追加当前已更新的本机值」二次确认后才激活相应按钮（同样显式传入当前 `expectedFieldUpdatedAt`）。
3. **批量保留安全边界**：
   - 「全部保留当前值」采用内联二次确认条，绝不静默一键清空；
   - 批量执行时自动跳过全部已过期冲突（`isStale === true`），并严格调用不带 `options` 的 `resolveMergeConflict(id, 'keep')`，执行后如实汇报「已保留 X 条，已跳过 Y 条已过期冲突」。

---

## 4. UI 信息架构与视觉规范

遵循 `docs/v1.7.0/UI-REDESIGN-SPEC.md`（方案 A · 静谧精修）：

- **导航入口**：`SettingsCenter` 订阅 `vaultDb.mergeConflicts` 计算未决数 `openConflictCount`，在侧栏「数据与备份（`sync`）」页签展示柔和数字徽标；手动导入 JSON 合并产生冲突时，提示条提供「查看并处理冲突」一键滚动定位。
- **挂载位置**：`SettingsCenter`「数据与备份」页签中「开放数据导入与导出」卡片下方，新增「合并冲突与可视化恢复」卡片，内部挂载独立组件 `MergeConflictPanel`。
- **面板结构**：
  1. **概览与工具栏**：待处理总数 / 涉及实体数统计 + 状态切换胶囊（`待处理` / `已处理`）+ 实体筛选（`全部` / `收藏` / `分类`）+ 关键词搜索 + 「全部保留当前值」触发入口（配内联二次确认条）。
  2. **按实体分组卡片**：同一篇收藏或同一个分类的多条字段冲突归拢在同一张去框极简分组卡（`--bg-canvas` / `--bg-surface` + `1px` `--border-subtle`），展示实体标题、类型图标、未决条数。
  3. **对称双栏对比**：宽屏（`md:grid-cols-2`）左栏「当前保留值（本机生效）」与右栏「冲突候选值（待决定）」对称排布，窄屏自动上下堆叠；每栏带修改时间与语义说明，底部提供精准操作按钮（单焦点色纪律：实心 `--accent` 仅用于主确认动作）。
  4. **空状态**：0 条待处理冲突时，以清爽克制的空状态说明备份合并冲突的暂存与保护机制。
  5. **全主题适配**：全程仅使用语义 CSS 变量（`--bg-*`、`--text-*`、`--border-*`、`--accent-*`、`--warning-*`、`--danger-*`、`--indigo-*`、`--emerald-*`），完整适配 `charcoal` / `classic-dark` / `warm-night` / `paper` / `light` 5 套主题。

---

## 5. 测试用例清单

| 层级 | 测试文件 | 覆盖要点 |
| --- | --- | --- |
| 单元测试 | `tests/unit/conflict-format.test.ts` | 全部字段/原因中文映射、`folderId` 分类名解析与未知回退、`readStatus`/`starred`/`deletedAt`/`ai`/`meta`/`aliveStatus`/`remindAt`/`folder` 字段格式化、标签 diff（新增/移除/保留）、`lifecycle`（隔离态与旧代档案）、按实体分组、过滤搜索、过期检测（`isStale`） |
| 组件测试 | `tests/components/MergeConflictPanel.test.tsx` | 空态展示、双栏对比渲染、批注「保留当前 / 恢复候选 / 合并追加」、标签恢复/追加、过期冲突保护（默认禁用覆盖直至勾选确认 + 传 `expectedFieldUpdatedAt`）、批量「全部保留当前值」内联确认与跳过过期冲突、旧代档案导出含快照回调与标记已处理、状态/实体筛选与搜索 |
| 端到端测试 | `tests/e2e/conflict-recovery.spec.ts` | 真实 Chromium 扩展中导入 JSON 备份制造并发冲突 -> 侧栏角标与导入提示条 -> 双栏对比渲染 -> 执行批注追加、标签恢复、保留当前 -> 普通本地编辑触发过期冲突保护并安全结束 -> 炭灰暗色与浅色主题布局无水平溢出 -> 验证既有 JSON 导出/导入路径完好 |
