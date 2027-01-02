# AI 审核批次撤销设计文档（`ai-review-batch-undo`）

## 1. 背景与目标

在收藏库三栏待审核视图或设置中心 AI 审核台执行「批量采纳」或「批量忽略」后，用户可能因误点或想重新调整分类/标签而希望撤销刚才的批次操作。

核心不变量：**仅回退本批尚未被再次修改的字段组，100% 保留后续手工编辑、非 AI 字段与跨端同步合并变更，并安全回收本批自动新建且仍为空且未被编辑的分类。**

---

## 2. 数据结构与 Dexie v7 Schema

### 2.1 本机私有冷表（Dexie v7）

在 `VaultDatabase` 中新增 `version(7)`，仅注册一张本机历史表，不触碰或迁移既有 `bookmarks` / `folders` / `snapshots` 表，升级完全离线：

```ts
this.version(7).stores({
  aiReviewBatches: 'id, createdAt, status',
});
```

- **本机私有原则**：与 `snapshotHistory`、`nativeCleanupGrant` 一致，`aiReviewBatches` **绝不**进入 `buildSanitizedBackupPayload` 导出备份或 WebDAV/Gist 云端同步。
- **容量上限**：每次写入新批次时在同一 `rw` 事务内自动裁剪，仅保留最近 **10 条**记录（按 `createdAt` 倒序），防止本机 IndexedDB 膨胀。

### 2.2 核心类型（`src/types/index.ts`）

- `AiReviewBatchAction = 'approve' | 'dismiss'`
- `AiReviewBatchItemSnapshot`：
  - `bookmarkId`: 收藏主键（`${topicId}:${postNumber}`）
  - `title`: 收藏标题（用于摘要展示）
  - `before`: 批次执行前快照（`folderId`, `tags`, `tagMeta`, `summary`, `contentType`, `timeliness`, `extractedLinks`, `aiStatus`, `aiSuggestion`, `aiError`, `aiDismissed`）
  - `after`: 批次执行后精确状态与时钟快照（`folderId`, `tags`, `summary`, `contentType`, `timeliness`, `extractedLinks`, `aiStatus`, `aiDismissed`, `fieldTimestamps: { folderId?, tags?, ai? }`, `updatedAt`）
- `AiReviewBatchRecord`：
  - `id`, `action`, `createdAt`, `status: 'active' | 'undone'`, `undoneAt?`, `appliedCount`, `createdFolderIds`, `createdFolderNames`, `items`, `lastUndoSummary?`
- `UndoAiReviewBatchSummary` / `UndoAiReviewBatchResult`：
  - 汇总 `revertedCount`（完整回退）、`partialCount`（部分回退、部分保留）、`preservedCount`（因后续改动全部保留）、`skippedCount`（缺失/回收站/隔离/重建跳过）、`fallbackInboxCount`（原分类已删退回待整理）、`deletedFolderNames`、`preservedFolderNames`、`preservedFields`（被保留的字段组统计）。

---

## 3. 字段级精准回退算法（`undoAiReviewBatch`）

在单次 `rw` 事务 `[db.aiReviewBatches, db.bookmarks, db.folders]` 中执行：

1. **严格幂等**：若批次不存在返回 `{ found: false, alreadyUndone: false, ... }`；若 `batch.status === 'undone'`，直接返回 `{ found: true, alreadyUndone: true, summary: batch.lastUndoSummary }`，不重复改写任何记录。
2. **生命周期守卫（绝不复活已删记录）**：
   - 收藏不存在、已进回收站（`deletedAt` 非空）、已被远端墓碑隔离（`quarantinedByTombstoneAt` 非空）或在批次后被永久删除并重建（`recreatedAt && recreatedAt > batch.createdAt`）：**直接跳过**，计入 `skippedCount`。
3. **三组受控字段独立比对与回退**：
   - **`folderId` 字段组**：仅当本批确实改动了分类（`before.folderId !== after.folderId`）时参与回退。仅当 `current.folderId === after.folderId` 且当前 `folderId` 时钟等于 `after.fieldTimestamps.folderId` 时，回退至 `before.folderId`（若旧分类已不存在则安全回退至 `'inbox'` 并计数）。否则说明已被后续手工移动或跨端同步更新，**保留现状**并记入 `preservedFields.folderId`。
   - **`tags` 字段组**：仅当本批确实改动了标签（`stableStringify(before.tags) !== stableStringify(after.tags)`）时参与回退。仅当 `stableStringify(current.tags) === stableStringify(after.tags)` 且当前 `tags` 时钟等于 `after.fieldTimestamps.tags` 时，回退至 `before.tags`，并使用 `diffTagMeta(current.tags, before.tags, current.tagMeta, undoTs, current.updatedAt)` 推进 `tagMeta` 删除/恢复时钟，防止后续跨端合并将已撤销的标签复活。否则**保留现状**并记入 `preservedFields.tags`。
   - **`ai` 字段组**（`summary`, `contentType`, `timeliness`, `extractedLinks`, `aiStatus`, `aiSuggestion`, `aiError`, `aiDismissed`）：仅当当前 `ai` 字段组规范投影值与 `after` 一致且当前 `ai` 时钟等于 `after.fieldTimestamps.ai` 时，完整恢复 `before` 中的 `ai` 字段（恢复 `aiStatus: 'review'` 与原 `aiSuggestion`）。否则（例如重跑了 AI 或跨端合并更新了 AI 字段）**保留现状**并记入 `preservedFields.ai`。
   - **非 AI 字段（`note`、`starred`、`readStatus`、`remindAt`、`aliveStatus`、离线快照等）**：始终不触碰，100% 保留。
4. **单调时钟推进（防旧同步包反冲）**：
   - 对每一条至少回退了 1 个字段组的收藏，计算：
     `undoTs = Math.max(Date.now(), current.updatedAt + 1, maxFieldTimestamp(current.fieldTimestamps) + 1)`
   - 调用 `stampBookmarkFieldsFromRecord(current, revertedFieldGroups, undoTs)` 推进对应字段组的 `fieldTimestamps` / `fieldPrevTimestamps` / `fieldPrevHashes` 与 `updatedAt = undoTs`。
   - 如此在后续执行 JSON 备份导入或 WebDAV/Gist 云同步合并时，撤销后的值在字段时钟上严格胜过撤销前的旧备份快照，不会“撤销完一同步又被冲回去”。

---

## 4. 新建分类安全回收条件

对于 `batch.createdFolderIds` 中的每一个分类 ID，仅当以下 3 个条件**同时成立**时，才从 `db.folders` 中删除：

1. 分类仍存在，且不是系统目录（`!folder.isSystem && folder.id !== 'inbox'`）；
2. 全库（含回收站）已无任何收藏引用该分类（所有 `db.bookmarks` 中均无 `folderId === folder.id`）；
3. 该分类未被手工重命名、编辑或改序：`folder.createdAt === batch.createdAt`、`folder.updatedAt === batch.createdAt`、且 `maxFieldTimestamp(folder.fieldTimestamps) <= batch.createdAt`。

任一条件不满足时保留该分类，并在撤销结果中明确告知用户。

---

## 5. UI 集成与交互

- 独立组件 `src/ui/components/AiReviewUndoBar.tsx`：
  - 默认突出展示最近 1 批可撤销记录（含操作类型「批量采纳 / 批量忽略」、条数、新建目录、时间）；多于 1 批时可展开查看最近最多 5 批。
  - 点击「撤销本批」时，若涉及多条（`appliedCount > 1`）或包含新建目录，先展开轻盈的内联二次确认条，明确提示「仅回退本批未再修改的字段，保留后续手工编辑与跨端同步变更」。
  - 撤销完成后给出清晰的中文结果摘要。
- 挂载位置：
  1. 收藏库三栏待审核视图（`vault/App.tsx` 中 `review-batch-bar` 紧下方，以及 `ReviewWorkspace.tsx` 审核完成页 `review-workspace-complete`），即使队列全部采纳清空，仍可一键撤销。
  2. 设置中心 `review` 页签（`SettingsCenter.tsx`），批量采纳后立刻可见并支持撤销。

---

## 6. 验收用例

1. **批量采纳撤销**：未再编辑的条目全部回到 `aiStatus: 'review'` 并恢复原分类、原标签与原 `aiSuggestion`，本批新建且已空的目录被清理。
2. **批量忽略撤销**：忽略的条目恢复为 `aiStatus: 'review'` 与原 `aiSuggestion`，保留其他字段。
3. **后续手工编辑保留**：采纳后手工修改某条的分类/标签/批注/星标/已读状态，撤销时未修改的字段组照常回退，已手工修改的分类/标签及全部非 AI 字段完整保留。
4. **跨端合并变更保留**：采纳后通过 `mergeBackupPayload` 合入来自另一端更新的分类或标签，撤销时保留跨端更新字段。
5. **撤销后时钟单调推进**：撤销后导入撤销前生成的旧备份包，旧包不会把已撤销的条目重新覆盖回采纳状态。
6. **回收站与已删不复活**：采纳后移入回收站或永久删除的条目，撤销时跳过且绝不复活。
7. **新建分类安全回收**：新建分类若被手工重命名、编辑、改序或仍有收藏引用，撤销时保留；否则清理。
8. **幂等性**：对同一 `batchId` 重复调用 `undoAiReviewBatch`，第二次返回 `alreadyUndone: true` 且不做二次写库。
9. **本机私有隔离**：`buildSanitizedBackupPayload` 导出包不包含 `aiReviewBatches`，导入也不同步批次历史。
