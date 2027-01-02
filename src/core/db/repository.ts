import type { StructuredBlock } from '@/core/discourse/content-model';
import { computeMediaStorageStats, removeMediaForBookmarksInTx } from '@/core/media/repository';
import { atOrigin, needsSnapshot } from '@/core/sync/native-work';
import {
  cleanTagText,
  computeTagStats,
  normalizeTags,
  readTagNames,
  type TagStat,
} from '@/core/tags/normalize';
import type {
  AiReviewBatchItemSnapshot,
  AiReviewBatchRecord,
  AiStatus,
  AiSuggestion,
  AliveStatus,
  BookmarkFieldGroup,
  BookmarkRecord,
  FolderFieldGroup,
  FolderIconKey,
  FolderRecord,
  MergeConflictEntityType,
  MergeConflictReason,
  MergeConflictRecord,
  MergeConflictResolution,
  ReadStatus,
  SnapshotHistoryRecord,
  SnapshotRecord,
  StorageStats,
  UndoAiReviewBatchSummary,
} from '@/types';
import { compressText, decompressText } from './compression';
import { ensureDefaultFolders, type VaultDatabase, vaultDb } from './index';
import {
  diffTagMeta,
  getBookmarkFieldGroupValue,
  getFolderFieldGroupValue,
  initBookmarkFieldTimestamps,
  initFolderFieldTimestamps,
  initTagMeta,
  makeTombstoneId,
  maxFieldTimestamp,
  stableHash,
  stableStringify,
  stampBookmarkFieldsFromRecord,
  stampFolderFieldsFromRecord,
} from './merge-meta';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  encodeSnapshotStructure,
  SNAPSHOT_LIMITS,
} from './snapshot-codec';

export function makeBookmarkId(topicId: number, postNumber: number): string {
  return `${topicId}:${postNumber}`;
}

export interface SnapshotStructureInput {
  blocks?: StructuredBlock[];
  hasComplexStructure?: boolean;
  parserVersion?: number;
  editedAt?: number;
}

export interface SnapshotContentResult {
  markdown: string;
  structuredBlocks?: StructuredBlock[];
  parserVersion?: number;
  structureVersion?: number;
  hasComplexStructure?: boolean;
  structureDegraded?: boolean;
  degradeReason?: string;
  legacyReadCompat?: boolean;
  revision?: number;
  editedAt?: number;
  capturedAt: number;
}

const markdownByteEncoder = new TextEncoder();

type PreparedSnapshotWrite =
  { ok: true; record: SnapshotRecord } | { ok: false; reason: string; detail: string };

async function prepareSnapshotWrite(
  bookmarkId: string,
  markdown: string,
  capturedAt: number,
  structure?: SnapshotStructureInput,
): Promise<PreparedSnapshotWrite | null> {
  if (markdown.trim().length === 0) return null;
  const mdBytes = markdownByteEncoder.encode(markdown).byteLength;
  if (mdBytes > SNAPSHOT_LIMITS.maxMarkdownBytes) {
    return {
      ok: false,
      reason: 'markdown-size-limit',
      detail: `正文超出单篇上限（${mdBytes} > ${SNAPSHOT_LIMITS.maxMarkdownBytes} 字节），已保留原版本`,
    };
  }
  const compressed = await compressText(markdown);
  if (compressed.byteLength > SNAPSHOT_LIMITS.maxCompressedMarkdownBytes) {
    return {
      ok: false,
      reason: 'compressed-size-limit',
      detail: `正文压缩后超出单篇上限（${compressed.byteLength} > ${SNAPSHOT_LIMITS.maxCompressedMarkdownBytes} 字节），已保留原版本`,
    };
  }

  const record: SnapshotRecord = {
    bookmarkId,
    format: 'md-gzip',
    compressed,
    rawCharCount: markdown.length,
    capturedAt,
    ...(structure?.parserVersion !== undefined ? { parserVersion: structure.parserVersion } : {}),
    ...(structure?.editedAt !== undefined ? { editedAt: structure.editedAt } : {}),
  };

  // 普通 Markdown 可无损呈现时，不重复保存 structureCompressed；
  // 已知包含复杂语义结构时，若编码/白名单/大小校验失败则显式拒绝，绝不用降级版本静默覆盖旧版完整快照
  if (structure?.hasComplexStructure && structure.blocks && structure.blocks.length > 0) {
    const encoded = await encodeSnapshotStructure(structure.blocks, compressText);
    if (!encoded.ok) {
      return {
        ok: false,
        reason: `structure-${encoded.reason}`,
        detail: `复杂结构未通过校验或超出上限（${encoded.detail}），已保留原版本`,
      };
    }
    record.structureCompressed = encoded.compressed;
    record.structureRawChars = encoded.rawChars;
    record.structureVersion = encoded.structureVersion;
    record.parserVersion = encoded.parserVersion;
    record.hasComplexStructure = true;
  }
  return { ok: true, record };
}

export interface UpsertBookmarkInput {
  topicId: number;
  postNumber: number;
  url: string;
  title: string;
  author: string;
  discourseCategory: string;
  discourseTags: string[];
  snapshotMarkdown?: string;
  snapshotStructure?: SnapshotStructureInput;
  folderId?: string;
  tags?: string[];
  summary?: string;
  note?: string;
  readStatus?: ReadStatus;
  discoursePostId?: number;
  source?: 'inpage' | 'native-import' | 'native-sync';
  isPrivateMessage?: boolean;
  aiStatus?: AiStatus;
  starred?: boolean;
  postCreatedAt?: number;
  createdAt?: number;
}

export interface UpsertBookmarkResult {
  bookmark: BookmarkRecord;
  duplicated: boolean;
  snapshotBytes: number;
  /** 若本次主动写入因正文/复杂结构超限或校验失败而被保护性跳过，返回明确原因 */
  snapshotSkippedReason?: string;
  snapshotSkippedDetail?: string;
}

async function recordBookmarkTombstonesInTx(
  db: VaultDatabase,
  bookmarkIds: readonly string[],
  now: number,
): Promise<void> {
  if (bookmarkIds.length === 0) return;
  const uniqueIds = [...new Set(bookmarkIds)];
  const tombIds = uniqueIds.map((id) => makeTombstoneId('bookmark', id));
  const existingTombs = await db.tombstones.bulkGet(tombIds);
  const nextTombs = uniqueIds.map((id, idx) => ({
    id: tombIds[idx]!,
    kind: 'bookmark' as const,
    targetId: id,
    deletedAt: Math.max(now, existingTombs[idx]?.deletedAt ?? 0),
  }));
  await db.tombstones.bulkPut(nextTombs);
  const conflictIds: string[] = [];
  for (const id of uniqueIds) {
    const rows = await db.mergeConflicts
      .where('[entityType+entityId]')
      .equals(['bookmark', id])
      .toArray();
    for (const row of rows) conflictIds.push(row.id);
  }
  if (conflictIds.length > 0) {
    await db.mergeConflicts.bulkDelete(conflictIds);
  }
}

async function recordFolderTombstonesInTx(
  db: VaultDatabase,
  entries: ReadonlyArray<{ id: string; targetFolderId: string }>,
  now: number,
): Promise<void> {
  if (entries.length === 0) return;
  const tombIds = entries.map((e) => makeTombstoneId('folder', e.id));
  const existingTombs = await db.tombstones.bulkGet(tombIds);
  const nextTombs = entries.map((entry, idx) => ({
    id: tombIds[idx]!,
    kind: 'folder' as const,
    targetId: entry.id,
    deletedAt: Math.max(now, existingTombs[idx]?.deletedAt ?? 0),
    targetFolderId: entry.targetFolderId,
  }));
  await db.tombstones.bulkPut(nextTombs);
  const conflictIds: string[] = [];
  for (const entry of entries) {
    const rows = await db.mergeConflicts
      .where('[entityType+entityId]')
      .equals(['folder', entry.id])
      .toArray();
    for (const row of rows) conflictIds.push(row.id);
  }
  if (conflictIds.length > 0) {
    await db.mergeConflicts.bulkDelete(conflictIds);
  }
}

async function resolveFieldConflictsOnExplicitClearInTx(
  db: VaultDatabase,
  entityType: MergeConflictEntityType,
  entityId: string,
  field: string,
  now: number,
): Promise<void> {
  const rows = await db.mergeConflicts
    .where('[entityType+entityId]')
    .equals([entityType, entityId])
    .toArray();
  const toResolve: MergeConflictRecord[] = [];
  for (const row of rows) {
    if (row.field !== field || row.status === 'resolved') continue;
    toResolve.push({
      id: row.id,
      entityType: row.entityType,
      entityId: row.entityId,
      field: row.field,
      reason: row.reason,
      status: 'resolved',
      resolution: 'dismiss',
      keptUpdatedAt: row.keptUpdatedAt,
      discardedUpdatedAt: row.discardedUpdatedAt,
      detectedAt: row.detectedAt,
      resolvedAt: now,
      updatedAt: now,
    });
  }
  if (toResolve.length > 0) {
    await db.mergeConflicts.bulkPut(toResolve);
  }
}

async function resolveQuarantineConflictsInTx(
  db: VaultDatabase,
  bookmarkId: string,
  resolution: MergeConflictResolution,
  now: number,
  reasons: readonly MergeConflictReason[] = ['remote-tombstone-vs-local-live'],
): Promise<void> {
  const rows = await db.mergeConflicts
    .where('[entityType+entityId]')
    .equals(['bookmark', bookmarkId])
    .toArray();
  const toResolve: MergeConflictRecord[] = [];
  for (const row of rows) {
    // 仅解决本次目标隔离/重建事件，绝不触碰独立留存的历次 displaced-old-incarnation 旧代恢复档案
    if (row.field !== 'lifecycle' || row.status === 'resolved' || !reasons.includes(row.reason)) {
      continue;
    }
    toResolve.push({
      id: row.id,
      entityType: row.entityType,
      entityId: row.entityId,
      ...(typeof row.entityBornAt === 'number' ? { entityBornAt: row.entityBornAt } : {}),
      field: row.field,
      reason: row.reason,
      status: 'resolved',
      resolution,
      keptUpdatedAt: row.keptUpdatedAt,
      discardedUpdatedAt: row.discardedUpdatedAt,
      detectedAt: row.detectedAt,
      resolvedAt: now,
      updatedAt: now,
    });
  }
  if (toResolve.length > 0) {
    await db.mergeConflicts.bulkPut(toResolve);
  }
}

export async function upsertBookmarkWithSnapshot(
  input: UpsertBookmarkInput,
  db: VaultDatabase = vaultDb,
): Promise<UpsertBookmarkResult> {
  await ensureDefaultFolders(db);

  const id = makeBookmarkId(input.topicId, input.postNumber);
  const discourseTags = readTagNames(input.discourseTags);
  const now = Date.now();
  const preparedWrite =
    input.snapshotMarkdown && input.snapshotMarkdown.trim().length > 0
      ? await prepareSnapshotWrite(id, input.snapshotMarkdown, now, input.snapshotStructure)
      : null;
  const snapshotRecord = preparedWrite?.ok ? preparedWrite.record : null;
  const snapshotSkippedReason =
    preparedWrite && !preparedWrite.ok ? preparedWrite.reason : undefined;
  const snapshotSkippedDetail =
    preparedWrite && !preparedWrite.ok ? preparedWrite.detail : undefined;
  const compressedSnapshot = snapshotRecord?.compressed ?? null;

  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.folders, db.tombstones, db.mergeConflicts, db.nativeIgnored],
    async () => {
      const [existing, tomb, ignored] = await Promise.all([
        db.bookmarks.get(id),
        db.tombstones.get(makeTombstoneId('bookmark', id)),
        db.nativeIgnored.get(id),
      ]);
      const wasTrashed = Boolean(existing?.deletedAt);
      const duplicated = Boolean(existing && !wasTrashed);

      // 若新建记录（或从回收站恢复时仍处于待整理）未显式指定目录，自动继承同帖已有分类防止同帖拆散
      let inheritedFolderId: string | null = null;
      if (!input.folderId && (!existing || (wasTrashed && existing.folderId === 'inbox'))) {
        inheritedFolderId = await resolveTopicExistingFolderIdInTx(input.topicId, id, db);
      }

      const snapshotBytes = compressedSnapshot
        ? compressedSnapshot.byteLength
        : (existing?.snapshotSizeBytes ?? 0);

      let record: BookmarkRecord;
      if (existing) {
        const nextFolderId =
          input.folderId ??
          (wasTrashed && existing.folderId === 'inbox' && inheritedFolderId
            ? inheritedFolderId
            : existing.folderId);
        const changedFields: BookmarkFieldGroup[] = ['meta'];
        if (nextFolderId !== existing.folderId) changedFields.push('folderId');
        if (wasTrashed) changedFields.push('deletedAt');
        const clocks = stampBookmarkFieldsFromRecord(existing, changedFields, now);
        const tDel = Math.max(existing.quarantinedByTombstoneAt ?? 0, tomb?.deletedAt ?? 0);
        const recreatedAt =
          wasTrashed && tDel > 0
            ? Math.max(now, existing.recreatedAt ?? 0, tDel + 1)
            : existing.recreatedAt;
        const purgedBefore =
          wasTrashed && tDel > 0
            ? Math.max(existing.purgedBefore ?? 0, tDel)
            : existing.purgedBefore;
        if (wasTrashed && tDel > 0) {
          if (tomb) await db.tombstones.delete(tomb.id);
          await resolveQuarantineConflictsInTx(db, id, 'restore', now, [
            'remote-tombstone-vs-local-live',
            'tombstone-ambiguous-recreate',
            'native-ignored-ambiguous',
          ]);
        }

        record = {
          ...existing,
          url: input.url,
          title: input.title || existing.title,
          author: input.author || existing.author,
          discourseCategory: input.discourseCategory || existing.discourseCategory,
          isPrivateMessage: existing.isPrivateMessage || input.isPrivateMessage,
          discourseTags: discourseTags.length > 0 ? discourseTags : existing.discourseTags,
          folderId: nextFolderId,
          deletedAt: undefined,
          quarantinedByTombstoneAt: undefined,
          recreatedAt,
          purgedBefore,
          postCreatedAt: input.postCreatedAt ?? existing.postCreatedAt,
          hasSnapshot: Boolean(compressedSnapshot) || existing.hasSnapshot,
          snapshotSizeBytes: snapshotBytes,
          updatedAt: now,
          ...clocks,
        };
      } else {
        const initialTags = input.tags ?? [];
        const tDel = tomb?.deletedAt ?? 0;
        const hasPriorDeletion = Boolean(tomb || ignored);
        const recreatedAt = hasPriorDeletion ? Math.max(now, tDel + 1) : undefined;
        const purgedBefore = tDel > 0 ? tDel : undefined;
        if (tomb) {
          await db.tombstones.delete(tomb.id);
        }
        if (hasPriorDeletion) {
          await resolveQuarantineConflictsInTx(db, id, 'restore', now, [
            'remote-tombstone-vs-local-live',
            'tombstone-ambiguous-recreate',
            'native-ignored-ambiguous',
          ]);
        }

        record = {
          id,
          topicId: input.topicId,
          postNumber: input.postNumber,
          url: input.url,
          title: input.title,
          author: input.author,
          discourseCategory: input.discourseCategory,
          discourseTags,
          folderId: input.folderId ?? inheritedFolderId ?? 'inbox',
          tags: initialTags,
          summary: input.summary ?? '',
          note: input.note?.trim() || undefined,
          contentType: 'other',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: input.aiStatus ?? 'pending',
          readStatus: input.readStatus ?? 'unread',
          aliveStatus: 'alive',
          starred: input.starred ?? false,
          starredAt: input.starred ? now : undefined,
          discoursePostId: input.discoursePostId,
          source: input.source ?? 'inpage',
          isPrivateMessage: input.isPrivateMessage,
          postCreatedAt: input.postCreatedAt,
          hasSnapshot: Boolean(compressedSnapshot),
          snapshotSizeBytes: snapshotBytes,
          createdAt: input.createdAt ?? now,
          updatedAt: now,
          fieldTimestamps: initBookmarkFieldTimestamps(now),
          tagMeta: initTagMeta(initialTags, now),
          ...(recreatedAt !== undefined ? { recreatedAt } : {}),
          ...(purgedBefore !== undefined ? { purgedBefore } : {}),
        };
      }

      await db.bookmarks.put(record);

      if (snapshotRecord) {
        await db.snapshots.put(snapshotRecord);
      }

      return {
        bookmark: record,
        duplicated,
        snapshotBytes,
        ...(snapshotSkippedReason ? { snapshotSkippedReason } : {}),
        ...(snapshotSkippedDetail ? { snapshotSkippedDetail } : {}),
      };
    },
  );
}

/** 原生书签导入/增量同步专用幂等写入：绝不复活回收站内条目，绝不覆盖用户已整理的目录/标签/批注 */
export async function importNativeBookmarkRecord(
  input: {
    topicId: number;
    postNumber: number;
    postId?: number;
    url: string;
    title: string;
    author: string;
    discourseCategory: string;
    discourseTags: string[];
    excerpt?: string;
    note?: string;
    readStatus: ReadStatus;
    source: 'native-import' | 'native-sync';
    isPrivateMessage?: boolean;
    aiStatus: AiStatus;
    postCreatedAt?: number;
    createdAt: number;
    ignoredIds?: Set<string>;
  },
  db: VaultDatabase = vaultDb,
): Promise<{ status: 'imported' | 'existing' | 'ignored'; bookmark?: BookmarkRecord }> {
  await ensureDefaultFolders(db);
  const id = makeBookmarkId(input.topicId, input.postNumber);
  const discourseTags = readTagNames(input.discourseTags);

  if (input.ignoredIds?.has(id)) {
    return { status: 'ignored' };
  }

  const now = Date.now();
  return db.transaction('rw', [db.bookmarks, db.folders, db.nativeIgnored], async () => {
    if (await db.nativeIgnored.get(id)) return { status: 'ignored' as const };
    const existing = await db.bookmarks.get(id);
    if (existing) {
      // 仅对缺失的元数据做无损补齐（不复活回收站、不改用户分类/标签/已读/手写批注）
      const patch: Partial<BookmarkRecord> = {};
      if (input.isPrivateMessage && !existing.isPrivateMessage) patch.isPrivateMessage = true;
      if (!existing.discoursePostId && input.postId) patch.discoursePostId = input.postId;
      if (!existing.discourseCategory && input.discourseCategory) {
        patch.discourseCategory = input.discourseCategory;
      }
      if (existing.discourseTags.length === 0 && discourseTags.length > 0) {
        patch.discourseTags = discourseTags;
      }
      if (!existing.excerpt && input.excerpt?.trim()) {
        patch.excerpt = input.excerpt.trim();
        // update 只合并原始行，需同时保存读取旧版记录时分离出的文本。
        patch.summary = existing.summary;
        patch.legacySummary =
          existing.legacySummary === patch.excerpt ? undefined : existing.legacySummary;
      }
      if (!existing.note && input.note?.trim()) {
        patch.note = input.note.trim();
      }
      if (!existing.postCreatedAt && input.postCreatedAt) {
        patch.postCreatedAt = input.postCreatedAt;
      }
      if (Object.keys(patch).length > 0) {
        const stampedFields: BookmarkFieldGroup[] = [];
        if (patch.note !== undefined) stampedFields.push('note');
        if (
          patch.discoursePostId !== undefined ||
          patch.discourseCategory !== undefined ||
          patch.discourseTags !== undefined ||
          patch.excerpt !== undefined ||
          patch.postCreatedAt !== undefined ||
          patch.isPrivateMessage !== undefined
        ) {
          stampedFields.push('meta');
        }
        if (stampedFields.length > 0 && existing.fieldTimestamps) {
          const clocks = stampBookmarkFieldsFromRecord(existing, stampedFields, now);
          Object.assign(patch, clocks);
        }
        await db.bookmarks.update(id, patch);
        return { status: 'existing', bookmark: { ...existing, ...patch } };
      }
      return { status: 'existing', bookmark: existing };
    }

    const inheritedFolderId = await resolveTopicExistingFolderIdInTx(input.topicId, id, db);

    const record: BookmarkRecord = {
      id,
      topicId: input.topicId,
      postNumber: input.postNumber,
      discoursePostId: input.postId,
      url: input.url,
      title: input.title,
      author: input.author,
      discourseCategory: input.discourseCategory,
      discourseTags,
      folderId: inheritedFolderId ?? 'inbox',
      tags: [],
      excerpt: input.excerpt?.trim() || '',
      summary: '',
      note: input.note?.trim() || undefined,
      contentType: 'other',
      timeliness: 'evergreen',
      extractedLinks: [],
      aiStatus: input.aiStatus,
      readStatus: input.readStatus,
      aliveStatus: 'alive',
      starred: false,
      source: input.source,
      isPrivateMessage: input.isPrivateMessage,
      postCreatedAt: input.postCreatedAt,
      hasSnapshot: false,
      snapshotSizeBytes: 0,
      importedAt: now,
      createdAt: input.createdAt,
      updatedAt: now,
      fieldTimestamps: initBookmarkFieldTimestamps(now),
      tagMeta: initTagMeta([], now),
    };
    await db.bookmarks.put(record);
    return { status: 'imported', bookmark: record };
  });
}

/** 为已导入书签保存慢速补抓回来的完整离线 Markdown 快照（冷表压缩落盘） */
export async function saveBackfilledSnapshot(
  bookmarkId: string,
  snapshotMarkdown: string,
  extra?: {
    discourseCategory?: string;
    discourseTags?: string[];
    postId?: number;
    postCreatedAt?: number;
    isPrivateMessage?: boolean;
    snapshotStructure?: SnapshotStructureInput;
  },
  db: VaultDatabase = vaultDb,
): Promise<{ snapshotBytes: number } | null> {
  const cleaned = snapshotMarkdown.trim();
  if (!cleaned) return null;
  const now = Date.now();
  const preparedWrite = await prepareSnapshotWrite(
    bookmarkId,
    cleaned,
    now,
    extra?.snapshotStructure,
  );
  if (!preparedWrite) return null;
  if (!preparedWrite.ok) {
    throw new Error(preparedWrite.detail);
  }
  const snapshotRecord = preparedWrite.record;
  const compressed = snapshotRecord.compressed;

  return db.transaction('rw', [db.bookmarks, db.snapshots], async () => {
    const existing = await db.bookmarks.get(bookmarkId);
    if (!existing || existing.deletedAt || existing.hasSnapshot) return null;

    await db.snapshots.put(snapshotRecord);

    const clocks = stampBookmarkFieldsFromRecord(existing, ['aliveStatus', 'meta'], now);
    await db.bookmarks.update(bookmarkId, {
      hasSnapshot: true,
      snapshotSizeBytes: compressed.byteLength,
      snapshotBackfillFailed: false,
      isPrivateMessage: existing.isPrivateMessage || extra?.isPrivateMessage,
      aliveStatus: 'alive',
      lastCheckedAt: now,
      discoursePostId: existing.discoursePostId ?? extra?.postId,
      postCreatedAt: extra?.postCreatedAt ?? existing.postCreatedAt,
      discourseCategory: existing.discourseCategory || extra?.discourseCategory || '',
      discourseTags:
        existing.discourseTags.length > 0
          ? existing.discourseTags
          : readTagNames(extra?.discourseTags),
      updatedAt: now,
      ...clocks,
    });

    return { snapshotBytes: compressed.byteLength };
  });
}

/** 补抓正文时遇到 404/403：保留元数据与摘要，标记失效并跳过后续重复请求 */
export async function markSnapshotBackfillUnavailable(
  bookmarkId: string,
  aliveStatus: 'deleted' | 'forbidden',
  db: VaultDatabase = vaultDb,
): Promise<void> {
  const now = Date.now();
  await db.bookmarks
    .where('id')
    .equals(bookmarkId)
    .and((row) => !row.deletedAt && !row.hasSnapshot)
    .modify((row) => {
      const clocks = stampBookmarkFieldsFromRecord(row, ['aliveStatus'], now);
      row.aliveStatus = aliveStatus;
      row.snapshotBackfillFailed = true;
      row.lastCheckedAt = now;
      row.updatedAt = now;
      row.fieldTimestamps = clocks.fieldTimestamps;
      if (clocks.fieldPrevTimestamps) row.fieldPrevTimestamps = clocks.fieldPrevTimestamps;
      if (clocks.fieldPrevHashes) row.fieldPrevHashes = clocks.fieldPrevHashes;
    });
}

/** 查询所有待补抓完整离线快照的活跃收藏（按收藏时间倒序，自动跳过已标记 404/403 不可抓项） */
export async function getBookmarksNeedingSnapshotBackfill(
  limit?: number,
  db: VaultDatabase = vaultDb,
  origin?: string,
): Promise<BookmarkRecord[]> {
  const all = await db.bookmarks.orderBy('createdAt').reverse().toArray();
  const candidates = all.filter((b) => needsSnapshot(b) && (!origin || atOrigin(b, origin)));
  return typeof limit === 'number' && limit > 0 ? candidates.slice(0, limit) : candidates;
}

/** 永久彻底删除单条收藏（级联删除快照、AI 队列与冲突，并写入防复活墓碑） */
export async function deleteBookmark(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<{ wasNative: boolean }> {
  const now = Date.now();
  return db.transaction(
    'rw',
    [
      db.bookmarks,
      db.snapshots,
      db.snapshotHistory,
      db.aiQueue,
      db.nativeIgnored,
      db.tombstones,
      db.mergeConflicts,
      db.bookmarkMedia,
      db.mediaAssets,
    ],
    async () => {
      const existing = await db.bookmarks.get(bookmarkId);
      const wasNative = existing?.source === 'native-import' || existing?.source === 'native-sync';
      if (wasNative) await db.nativeIgnored.put({ id: bookmarkId });
      await recordBookmarkTombstonesInTx(db, [bookmarkId], now);
      await removeMediaForBookmarksInTx([bookmarkId], db, undefined, { hardDelete: true });
      await db.bookmarks.delete(bookmarkId);
      await db.snapshots.delete(bookmarkId);
      await db.snapshotHistory.delete(bookmarkId);
      await db.aiQueue.where('bookmarkId').equals(bookmarkId).delete();
      return { wasNative };
    },
  );
}

// 删除会同时取消队列任务，恢复收藏时不能继续显示为整理中。
function trashedBookmark(bookmark: BookmarkRecord, now: number): BookmarkRecord {
  const cancelled = bookmark.aiStatus === 'pending' || bookmark.aiStatus === 'processing';
  const fields: BookmarkFieldGroup[] = cancelled ? ['deletedAt', 'ai'] : ['deletedAt'];
  const clocks = stampBookmarkFieldsFromRecord(bookmark, fields, now);
  return {
    ...bookmark,
    deletedAt: now,
    updatedAt: now,
    aiStatus: cancelled ? 'skipped' : bookmark.aiStatus,
    ...clocks,
  };
}

/** 软删除：将收藏移入回收站（保留快照以便随时恢复，同时清理未执行的 AI 队列任务） */
export async function softDeleteBookmark(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<boolean> {
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks, db.aiQueue], async () => {
    const existing = await db.bookmarks.get(bookmarkId);
    if (!existing) return false;
    await db.bookmarks.put(trashedBookmark(existing, now));
    await db.aiQueue.where('bookmarkId').equals(bookmarkId).delete();
    return true;
  });
}

/** 批量软删除：将多条收藏单事务移入回收站（保留快照、自动清理 AI 队列） */
export async function softDeleteBookmarksBatch(
  bookmarkIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<string[]> {
  if (bookmarkIds.length === 0) return [];
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks, db.aiQueue], async () => {
    const records = (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
      Boolean(b && !b.deletedAt),
    );
    if (records.length === 0) return [];
    const movedIds = records.map((b) => b.id);
    await db.bookmarks.bulkPut(records.map((b) => trashedBookmark(b, now)));
    await db.aiQueue.where('bookmarkId').anyOf(movedIds).delete();
    return movedIds;
  });
}

/** 批量永久删除：单事务彻底删除选中的收藏及其离线快照、AI 队列与冲突，并写入防复活墓碑 */
export async function permanentlyDeleteBookmarksBatch(
  bookmarkIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<TrashPurgeResult> {
  if (bookmarkIds.length === 0) {
    return { deletedCount: 0, freedSnapshotBytes: 0 };
  }
  const now = Date.now();
  return db.transaction(
    'rw',
    [
      db.bookmarks,
      db.snapshots,
      db.snapshotHistory,
      db.aiQueue,
      db.nativeIgnored,
      db.tombstones,
      db.mergeConflicts,
      db.bookmarkMedia,
      db.mediaAssets,
    ],
    async () => {
      const records = (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
        Boolean(b),
      );
      if (records.length === 0) {
        return { deletedCount: 0, freedSnapshotBytes: 0 };
      }
      const ids = records.map((b) => b.id);
      const deletedNativeIds = records
        .filter((b) => b.source === 'native-import' || b.source === 'native-sync')
        .map((b) => b.id);
      const freedSnapshotBytes = records.reduce((sum, b) => sum + b.snapshotSizeBytes, 0);
      await db.nativeIgnored.bulkPut(deletedNativeIds.map((id) => ({ id })));
      await recordBookmarkTombstonesInTx(db, ids, now);
      await removeMediaForBookmarksInTx(ids, db, undefined, { hardDelete: true });
      await db.bookmarks.bulkDelete(ids);
      await db.snapshots.bulkDelete(ids);
      await db.snapshotHistory.bulkDelete(ids);
      await db.aiQueue.where('bookmarkId').anyOf(ids).delete();
      return { deletedCount: ids.length, freedSnapshotBytes, deletedNativeIds };
    },
  );
}

/** 批量移动多条收藏到目标分类（单事务增量更新，零冷表触碰） */
export async function moveBookmarksFolderBatch(
  bookmarkIds: string[],
  targetFolderId: string,
  db: VaultDatabase = vaultDb,
): Promise<number> {
  if (bookmarkIds.length === 0) return 0;
  await ensureDefaultFolders(db);
  const now = Date.now();
  return db.transaction('rw', [db.folders, db.bookmarks], async () => {
    const folder = await db.folders.get(targetFolderId);
    if (!folder) {
      throw new Error('目标分类不存在');
    }
    const records = (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
      Boolean(b && !b.deletedAt && b.folderId !== targetFolderId),
    );
    if (records.length === 0) return 0;
    await db.bookmarks.bulkPut(
      records.map((b) => ({
        ...b,
        folderId: targetFolderId,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(b, ['folderId'], now),
      })),
    );
    return records.length;
  });
}

/** 批量为多条收藏增删标签（自动与全库高频标签大小写对齐去重，单事务增量更新） */
export async function updateBookmarksTagsBatch(
  bookmarkIds: string[],
  options: { addTags?: string[]; removeTags?: string[] },
  db: VaultDatabase = vaultDb,
): Promise<number> {
  const addList = (options.addTags ?? []).map((t) => cleanTagText(t)).filter(Boolean);
  const removeLowerSet = new Set(
    (options.removeTags ?? []).map((t) => cleanTagText(t).toLowerCase()).filter(Boolean),
  );
  if (bookmarkIds.length === 0 || (addList.length === 0 && removeLowerSet.size === 0)) {
    return 0;
  }

  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const all = await db.bookmarks.toArray();
    const activeAll = all.filter((b) => !b.deletedAt);
    const canonicalTags = computeTagStats(activeAll).map((s) => s.tag);
    const idSet = new Set(bookmarkIds);

    const changed: BookmarkRecord[] = [];
    for (const item of activeAll) {
      if (!idSet.has(item.id)) continue;
      let nextTags = item.tags;
      if (removeLowerSet.size > 0) {
        nextTags = nextTags.filter((t) => !removeLowerSet.has(t.toLowerCase()));
      }
      if (addList.length > 0) {
        nextTags = normalizeTags([...nextTags, ...addList], canonicalTags, 8);
      }

      const isSame =
        nextTags.length === item.tags.length &&
        nextTags.every((tag, idx) => tag === item.tags[idx]);
      if (!isSame) {
        changed.push({
          ...item,
          tags: nextTags,
          tagMeta: diffTagMeta(item.tags, nextTags, item.tagMeta, now, item.updatedAt),
          updatedAt: now,
          ...stampBookmarkFieldsFromRecord(item, ['tags'], now),
        });
      }
    }

    if (changed.length > 0) {
      await db.bookmarks.bulkPut(changed);
    }
    return changed.length;
  });
}

/** 批量设置多条收藏的已读/未读状态（单事务增量更新） */
export async function updateBookmarksReadStatusBatch(
  bookmarkIds: string[],
  readStatus: ReadStatus,
  db: VaultDatabase = vaultDb,
): Promise<number> {
  if (bookmarkIds.length === 0) return 0;
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const records = (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
      Boolean(b && !b.deletedAt && b.readStatus !== readStatus),
    );
    if (records.length === 0) return 0;
    await db.bookmarks.bulkPut(
      records.map((b) => ({
        ...b,
        readStatus,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(b, ['readStatus'], now),
      })),
    );
    return records.length;
  });
}

/** 批量设置多条收藏的星标状态（单事务增量更新） */
export async function updateBookmarksStarBatch(
  bookmarkIds: string[],
  starred: boolean,
  db: VaultDatabase = vaultDb,
): Promise<number> {
  if (bookmarkIds.length === 0) return 0;
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const records = (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
      Boolean(b && !b.deletedAt && Boolean(b.starred) !== starred),
    );
    if (records.length === 0) return 0;
    await db.bookmarks.bulkPut(
      records.map((b) => ({
        ...b,
        starred,
        starredAt: starred ? now : undefined,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(b, ['starred'], now),
      })),
    );
    return records.length;
  });
}

/** 从回收站恢复单条收藏（若是远端墓碑隔离项，解除隔离并写入明确重建边界） */
export async function restoreBookmark(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<boolean> {
  const now = Date.now();
  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.tombstones, db.mergeConflicts],
    async () => {
      const existing = await db.bookmarks.get(bookmarkId);
      if (!existing?.deletedAt) return false;
      const tomb = await db.tombstones.get(makeTombstoneId('bookmark', bookmarkId));
      const tDel = Math.max(existing.quarantinedByTombstoneAt ?? 0, tomb?.deletedAt ?? 0);
      const clocks = stampBookmarkFieldsFromRecord(existing, ['deletedAt'], now);
      const recreatedAt = tDel > 0 ? Math.max(now, existing.recreatedAt ?? 0, tDel + 1) : undefined;
      const next: BookmarkRecord = {
        ...existing,
        deletedAt: undefined,
        quarantinedByTombstoneAt: undefined,
        updatedAt: now,
        ...clocks,
        ...(tDel > 0 && recreatedAt !== undefined
          ? {
              recreatedAt,
              purgedBefore: Math.max(existing.purgedBefore ?? 0, tDel),
            }
          : {}),
      };
      await db.bookmarks.put(next);
      if (tomb) await db.tombstones.delete(tomb.id);
      if (tDel > 0 && recreatedAt !== undefined) {
        const snap = await db.snapshots.get(bookmarkId);
        if (snap && snap.capturedAt <= tDel) {
          await db.snapshots.update(bookmarkId, { capturedAt: recreatedAt });
        }
        await resolveQuarantineConflictsInTx(db, bookmarkId, 'restore', now);
      }
      return true;
    },
  );
}

/** 批量恢复回收站中的收藏（单事务写入，自动解除远端墓碑隔离并写重建边界） */
export async function restoreBookmarksBatch(
  bookmarkIds?: string[],
  db: VaultDatabase = vaultDb,
): Promise<number> {
  const now = Date.now();
  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.tombstones, db.mergeConflicts],
    async () => {
      const candidates = bookmarkIds
        ? (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
            Boolean(b?.deletedAt),
          )
        : await db.bookmarks.filter((b) => Boolean(b.deletedAt)).toArray();

      if (candidates.length === 0) return 0;
      const tombIds = candidates.map((item) => makeTombstoneId('bookmark', item.id));
      const tombs = await db.tombstones.bulkGet(tombIds);
      const tombToDelete: string[] = [];
      const updated: BookmarkRecord[] = [];
      for (const [idx, item] of candidates.entries()) {
        const tomb = tombs[idx];
        const tDel = Math.max(item.quarantinedByTombstoneAt ?? 0, tomb?.deletedAt ?? 0);
        const clocks = stampBookmarkFieldsFromRecord(item, ['deletedAt'], now);
        const recreatedAt = tDel > 0 ? Math.max(now, item.recreatedAt ?? 0, tDel + 1) : undefined;
        updated.push({
          ...item,
          deletedAt: undefined,
          quarantinedByTombstoneAt: undefined,
          updatedAt: now,
          ...clocks,
          ...(tDel > 0 && recreatedAt !== undefined
            ? {
                recreatedAt,
                purgedBefore: Math.max(item.purgedBefore ?? 0, tDel),
              }
            : {}),
        });
        if (tomb) tombToDelete.push(tomb.id);
        if (tDel > 0 && recreatedAt !== undefined) {
          const snap = await db.snapshots.get(item.id);
          if (snap && snap.capturedAt <= tDel) {
            await db.snapshots.update(item.id, { capturedAt: recreatedAt });
          }
          await resolveQuarantineConflictsInTx(db, item.id, 'restore', now);
        }
      }
      await db.bookmarks.bulkPut(updated);
      if (tombToDelete.length > 0) await db.tombstones.bulkDelete(tombToDelete);
      return candidates.length;
    },
  );
}

export interface TrashPurgeResult {
  deletedCount: number;
  freedSnapshotBytes: number;
  deletedNativeIds?: string[];
}

/** 一键清空回收站（单事务彻底删除回收站内全部记录、离线快照与冲突，并写入防复活墓碑） */
export async function emptyTrash(db: VaultDatabase = vaultDb): Promise<TrashPurgeResult> {
  const now = Date.now();
  return db.transaction(
    'rw',
    [
      db.bookmarks,
      db.snapshots,
      db.snapshotHistory,
      db.aiQueue,
      db.nativeIgnored,
      db.tombstones,
      db.mergeConflicts,
      db.bookmarkMedia,
      db.mediaAssets,
    ],
    async () => {
      const trashed = await db.bookmarks.filter((b) => Boolean(b.deletedAt)).toArray();
      if (trashed.length === 0) {
        return { deletedCount: 0, freedSnapshotBytes: 0, deletedNativeIds: [] };
      }
      const ids = trashed.map((b) => b.id);
      const deletedNativeIds = trashed
        .filter((b) => b.source === 'native-import' || b.source === 'native-sync')
        .map((b) => b.id);
      const freedSnapshotBytes = trashed.reduce((sum, b) => sum + b.snapshotSizeBytes, 0);
      await db.nativeIgnored.bulkPut(deletedNativeIds.map((id) => ({ id })));
      await recordBookmarkTombstonesInTx(db, ids, now);
      await removeMediaForBookmarksInTx(ids, db, undefined, { hardDelete: true });
      await db.bookmarks.bulkDelete(ids);
      await db.snapshots.bulkDelete(ids);
      await db.snapshotHistory.bulkDelete(ids);
      await db.aiQueue.where('bookmarkId').anyOf(ids).delete();
      return { deletedCount: ids.length, freedSnapshotBytes, deletedNativeIds };
    },
  );
}

/** 按保留天数自动清理已过期的回收站条目（豁免远端墓碑未决隔离项，retentionDays <= 0 时跳过） */
export async function purgeExpiredTrash(
  retentionDays: number,
  db: VaultDatabase = vaultDb,
  now = Date.now(),
): Promise<TrashPurgeResult> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return { deletedCount: 0, freedSnapshotBytes: 0, deletedNativeIds: [] };
  }
  const cutoff = now - retentionDays * 86_400_000;
  return db.transaction(
    'rw',
    [
      db.bookmarks,
      db.snapshots,
      db.snapshotHistory,
      db.aiQueue,
      db.nativeIgnored,
      db.tombstones,
      db.mergeConflicts,
      db.bookmarkMedia,
      db.mediaAssets,
    ],
    async () => {
      const expired = await db.bookmarks
        .filter(
          (b) =>
            typeof b.deletedAt === 'number' && b.deletedAt <= cutoff && !b.quarantinedByTombstoneAt,
        )
        .toArray();
      if (expired.length === 0) {
        return { deletedCount: 0, freedSnapshotBytes: 0, deletedNativeIds: [] };
      }
      const ids = expired.map((b) => b.id);
      const deletedNativeIds = expired
        .filter((b) => b.source === 'native-import' || b.source === 'native-sync')
        .map((b) => b.id);
      const freedSnapshotBytes = expired.reduce((sum, b) => sum + b.snapshotSizeBytes, 0);
      await db.nativeIgnored.bulkPut(deletedNativeIds.map((id) => ({ id })));
      await recordBookmarkTombstonesInTx(db, ids, now);
      await removeMediaForBookmarksInTx(ids, db, undefined, { hardDelete: true });
      await db.bookmarks.bulkDelete(ids);
      await db.snapshots.bulkDelete(ids);
      await db.snapshotHistory.bulkDelete(ids);
      await db.aiQueue.where('bookmarkId').anyOf(ids).delete();
      return { deletedCount: ids.length, freedSnapshotBytes, deletedNativeIds };
    },
  );
}

export async function getSnapshotMarkdown(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<string | null> {
  const snapshot = await db.snapshots.get(bookmarkId);
  if (!snapshot) return null;
  return decompressText(snapshot.compressed);
}

/** 读取快照 Markdown 及可选结构化数据；旧库合法长文走兼容读上限，附加结构异常或超限时自动回退 Markdown 并标记降级 */
export async function getSnapshotContent(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<SnapshotContentResult | null> {
  const snapshot = await db.snapshots.get(bookmarkId);
  if (!snapshot) return null;
  // v1.5.0 及更早旧快照无 parserVersion / structureCompressed / revision，使用独立兼容读取上限，绝不因新写 1 MiB 上限隐藏旧内容
  const isLegacyUnversioned =
    snapshot.parserVersion === undefined &&
    !snapshot.structureCompressed &&
    snapshot.revision === undefined;
  const maxReadBytes = isLegacyUnversioned
    ? SNAPSHOT_LIMITS.maxLegacyMarkdownReadBytes
    : SNAPSHOT_LIMITS.maxMarkdownBytes;
  const markdown = await decompressTextWithLimit(snapshot.compressed, maxReadBytes);
  const result: SnapshotContentResult = {
    markdown,
    capturedAt: snapshot.capturedAt,
    ...(isLegacyUnversioned &&
    markdownByteEncoder.encode(markdown).byteLength > SNAPSHOT_LIMITS.maxMarkdownBytes
      ? { legacyReadCompat: true }
      : {}),
    ...(snapshot.parserVersion !== undefined ? { parserVersion: snapshot.parserVersion } : {}),
    ...(snapshot.structureVersion !== undefined
      ? { structureVersion: snapshot.structureVersion }
      : {}),
    ...(snapshot.hasComplexStructure ? { hasComplexStructure: true } : {}),
    ...(snapshot.revision !== undefined ? { revision: snapshot.revision } : {}),
    ...(snapshot.editedAt !== undefined ? { editedAt: snapshot.editedAt } : {}),
  };

  if (snapshot.structureCompressed && snapshot.structureCompressed.byteLength > 0) {
    const decoded = await decodeSnapshotStructure(snapshot.structureCompressed);
    if (decoded.ok) {
      result.structuredBlocks = decoded.blocks;
    } else {
      result.structureDegraded = true;
      result.degradeReason = decoded.detail;
    }
  } else if (snapshot.structureDegraded) {
    result.structureDegraded = true;
    result.degradeReason =
      snapshot.structureDegradeReason ?? '附加结构不可读，已回退 Markdown 显示';
  }
  return result;
}

/** 供阶段 4 复用的本机上一版历史读取接口（默认不进入备份与云端） */
export async function getSnapshotHistory(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<SnapshotHistoryRecord | undefined> {
  return db.snapshotHistory.get(bookmarkId);
}

/** 供阶段 4 复用的本机上一版历史清理接口 */
export async function clearSnapshotHistory(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<void> {
  await db.snapshotHistory.delete(bookmarkId);
}

export async function updateBookmarkReadStatus(
  bookmarkId: string,
  readStatus: ReadStatus,
  db: VaultDatabase = vaultDb,
): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', [db.bookmarks], async () => {
    const existing = await db.bookmarks.get(bookmarkId);
    if (!existing) return;
    const clocks = stampBookmarkFieldsFromRecord(existing, ['readStatus'], now);
    await db.bookmarks.update(bookmarkId, { readStatus, updatedAt: now, ...clocks });
  });
}

/**
 * 保存或清空单条收藏的个人批注（纯热表增量更新，不触碰冷表快照）：
 * - 普通非空编辑/自动保存仅更新主值与 note 字段时钟，绝不销毁未决合并冲突候选
 * - 显式清空批注时在同一事务内将 note 字段未决冲突标为已解决并剥离载荷，防止敏感文本再导出
 */
export async function updateBookmarkNote(
  bookmarkId: string,
  note: string,
  db: VaultDatabase = vaultDb,
): Promise<string | undefined> {
  const normalized = note.trim() ? note.trim() : undefined;
  const now = Date.now();
  await db.transaction('rw', [db.bookmarks, db.mergeConflicts], async () => {
    const existing = await db.bookmarks.get(bookmarkId);
    if (!existing) return;
    const clocks = stampBookmarkFieldsFromRecord(existing, ['note'], now);
    await db.bookmarks.update(bookmarkId, {
      note: normalized,
      updatedAt: now,
      ...clocks,
    });
    if (normalized === undefined) {
      await resolveFieldConflictsOnExplicitClearInTx(db, 'bookmark', bookmarkId, 'note', now);
    }
  });
  return normalized;
}

/** 批量将未读收藏标记为已读（单事务增量写入，零冷表触碰） */
export async function markAllBookmarksRead(
  bookmarkIds?: string[],
  db: VaultDatabase = vaultDb,
): Promise<number> {
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const candidates = bookmarkIds
      ? (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord => Boolean(b))
      : await db.bookmarks.where('readStatus').equals('unread').toArray();

    const changed: BookmarkRecord[] = [];
    for (const item of candidates) {
      if (!item.deletedAt && item.readStatus === 'unread') {
        changed.push({
          ...item,
          readStatus: 'read',
          updatedAt: now,
          ...stampBookmarkFieldsFromRecord(item, ['readStatus'], now),
        });
      }
    }
    if (changed.length > 0) {
      await db.bookmarks.bulkPut(changed);
    }
    return changed.length;
  });
}

/** 获取全库活跃收藏的个人标签高频规范列表（用于大小写归一化与 AI 约束提示词） */
export async function getAllTagStats(db: VaultDatabase = vaultDb): Promise<TagStat[]> {
  const all = await db.bookmarks.filter((b) => !b.deletedAt).toArray();
  return computeTagStats(all);
}

/** 为单篇收藏新增标签，自动与全库高频标签执行大小写归一化去重 */
export async function addTagToBookmark(
  bookmarkId: string,
  rawTag: string,
  db: VaultDatabase = vaultDb,
): Promise<{ tags: string[]; addedTag: string | null }> {
  const cleaned = cleanTagText(rawTag);
  if (!cleaned) {
    const existing = await db.bookmarks.get(bookmarkId);
    return { tags: existing?.tags ?? [], addedTag: null };
  }

  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const all = await db.bookmarks.toArray();
    const target = all.find((b) => b.id === bookmarkId);
    if (!target) return { tags: [], addedTag: null };

    const canonicalOrder = computeTagStats(all.filter((b) => !b.deletedAt)).map((s) => s.tag);
    const [canonicalIncoming] = normalizeTags([cleaned], canonicalOrder, 1);
    const nextTags = normalizeTags([...target.tags, canonicalIncoming ?? cleaned], canonicalOrder);

    const changed =
      nextTags.length !== target.tags.length ||
      nextTags.some((tag, idx) => tag !== target.tags[idx]);

    if (changed) {
      const clocks = stampBookmarkFieldsFromRecord(target, ['tags'], now);
      await db.bookmarks.update(bookmarkId, {
        tags: nextTags,
        tagMeta: diffTagMeta(target.tags, nextTags, target.tagMeta, now, target.updatedAt),
        updatedAt: now,
        ...clocks,
      });
    }
    return { tags: nextTags, addedTag: canonicalIncoming ?? cleaned };
  });
}

/** 全局重命名或合并个人标签（若目标标签已存在则自动无重复合并，单事务增量落库） */
export async function renameOrMergeTag(
  sourceTag: string,
  targetTag: string,
  db: VaultDatabase = vaultDb,
): Promise<{ updatedBookmarks: number; targetTag: string; merged: boolean }> {
  const src = cleanTagText(sourceTag);
  const dst = cleanTagText(targetTag);
  if (!src || !dst) {
    throw new Error('源标签和目标标签均不能为空');
  }
  if (src === dst) {
    return { updatedBookmarks: 0, targetTag: dst, merged: false };
  }

  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const all = await db.bookmarks.filter((b) => !b.deletedAt).toArray();
    const dstLower = dst.toLowerCase();
    const srcLower = src.toLowerCase();
    let targetAlreadyExists = false;
    for (const item of all) {
      if (item.tags.some((t) => t.toLowerCase() === dstLower && t !== src)) {
        targetAlreadyExists = true;
        break;
      }
    }

    const changed: BookmarkRecord[] = [];
    for (const item of all) {
      if (!item.tags.includes(src)) continue;
      const replaced = item.tags.map((t) => (t === src ? dst : t));
      const deduped = normalizeTags(replaced, [dst], 8);
      changed.push({
        ...item,
        tags: deduped,
        tagMeta: diffTagMeta(item.tags, deduped, item.tagMeta, now, item.updatedAt),
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(item, ['tags'], now),
      });
    }

    if (changed.length > 0) {
      await db.bookmarks.bulkPut(changed);
    }

    return {
      updatedBookmarks: changed.length,
      targetTag: dst,
      merged: targetAlreadyExists || (srcLower === dstLower && src !== dst),
    };
  });
}

/** 全局批量删除指定个人标签（适用于单删或一键清理低频标签，单事务增量写入） */
export async function deleteTagsFromAllBookmarks(
  tagsToDelete: string[],
  db: VaultDatabase = vaultDb,
): Promise<{ updatedBookmarks: number; removedTags: number }> {
  const deleteSet = new Set(tagsToDelete.map((t) => cleanTagText(t)).filter(Boolean));
  if (deleteSet.size === 0) {
    return { updatedBookmarks: 0, removedTags: 0 };
  }

  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const all = await db.bookmarks.filter((b) => !b.deletedAt).toArray();
    const changed: BookmarkRecord[] = [];

    for (const item of all) {
      const nextTags = item.tags.filter((t) => !deleteSet.has(t));
      if (nextTags.length !== item.tags.length) {
        changed.push({
          ...item,
          tags: nextTags,
          tagMeta: diffTagMeta(item.tags, nextTags, item.tagMeta, now, item.updatedAt),
          updatedAt: now,
          ...stampBookmarkFieldsFromRecord(item, ['tags'], now),
        });
      }
    }

    if (changed.length > 0) {
      await db.bookmarks.bulkPut(changed);
    }
    return { updatedBookmarks: changed.length, removedTags: deleteSet.size };
  });
}

export async function toggleBookmarkStar(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<boolean> {
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const existing = await db.bookmarks.get(bookmarkId);
    if (!existing) return false;
    const nextStarred = !existing.starred;
    const clocks = stampBookmarkFieldsFromRecord(existing, ['starred'], now);
    await db.bookmarks.update(bookmarkId, {
      starred: nextStarred,
      starredAt: nextStarred ? now : undefined,
      updatedAt: now,
      ...clocks,
    });
    return nextStarred;
  });
}

export async function updateBookmarkAliveStatus(
  bookmarkId: string,
  aliveStatus: AliveStatus,
  db: VaultDatabase = vaultDb,
): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', [db.bookmarks], async () => {
    const existing = await db.bookmarks.get(bookmarkId);
    if (!existing) return;
    const clocks = stampBookmarkFieldsFromRecord(existing, ['aliveStatus'], now);
    await db.bookmarks.update(bookmarkId, {
      aliveStatus,
      lastCheckedAt: now,
      updatedAt: now,
      ...clocks,
    });
  });
}

export async function createFolder(
  name: string,
  description = '',
  db: VaultDatabase = vaultDb,
  icon?: FolderIconKey,
): Promise<FolderRecord> {
  await ensureDefaultFolders(db);
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('分类名称不能为空');
  }
  const existing = await db.folders.where('name').equalsIgnoreCase(trimmed).first();
  if (existing) return existing;

  const all = await db.folders.toArray();
  const maxOrder = all.reduce((acc, f) => Math.max(acc, f.order), 0);
  const now = Date.now();
  const folder: FolderRecord = {
    id: `folder_${crypto.randomUUID().slice(0, 8)}`,
    name: trimmed,
    description: description.trim() || undefined,
    icon,
    order: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
    fieldTimestamps: initFolderFieldTimestamps(now),
  };
  await db.folders.put(folder);
  return folder;
}

/** 更新分类名称、说明（AI 归类参考）或图标（系统「待整理」仅允许调整图标与说明） */
export async function updateFolder(
  folderId: string,
  patch: {
    name?: string;
    description?: string;
    icon?: FolderIconKey;
  },
  db: VaultDatabase = vaultDb,
): Promise<FolderRecord> {
  await ensureDefaultFolders(db);
  const now = Date.now();
  return db.transaction('rw', [db.folders, db.mergeConflicts], async () => {
    const existing = await db.folders.get(folderId);
    if (!existing) {
      throw new Error('分类不存在');
    }

    const changedFields: FolderFieldGroup[] = [];
    let nextName = existing.name;
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) {
        throw new Error('分类名称不能为空');
      }
      if (existing.isSystem && trimmed !== existing.name) {
        throw new Error('系统默认“待整理”分类不可重命名');
      }
      if (trimmed.toLowerCase() !== existing.name.toLowerCase()) {
        const conflict = await db.folders.where('name').equalsIgnoreCase(trimmed).first();
        if (conflict && conflict.id !== folderId) {
          throw new Error(`已存在同名分类「${conflict.name}」`);
        }
      }
      nextName = trimmed;
      changedFields.push('name');
    }

    const nextDescription =
      patch.description !== undefined
        ? patch.description.trim() || undefined
        : existing.description;
    if (patch.description !== undefined) {
      changedFields.push('description');
    }
    if (patch.icon !== undefined) {
      changedFields.push('icon');
    }

    const clocks = stampFolderFieldsFromRecord(existing, changedFields, now);

    const updated: FolderRecord = {
      ...existing,
      name: nextName,
      description: nextDescription,
      icon: patch.icon !== undefined ? patch.icon : existing.icon,
      updatedAt: now,
      ...clocks,
    };
    await db.folders.put(updated);
    if (patch.description !== undefined && nextDescription === undefined) {
      await resolveFieldConflictsOnExplicitClearInTx(db, 'folder', folderId, 'description', now);
    }
    return updated;
  });
}

/** 按给定顺序重排分类目录（「待整理」始终置顶保持 order = 0，单事务写入） */
export async function reorderFolders(
  orderedFolderIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<FolderRecord[]> {
  await ensureDefaultFolders(db);
  const now = Date.now();
  return db.transaction('rw', [db.folders], async () => {
    const all = await db.folders.orderBy('order').toArray();
    const byId = new Map(all.map((f) => [f.id, f]));
    const systemInbox = byId.get('inbox');

    const arranged: FolderRecord[] = [];
    const seen = new Set<string>();

    if (systemInbox) {
      arranged.push(systemInbox);
      seen.add(systemInbox.id);
    }

    for (const id of orderedFolderIds) {
      if (seen.has(id)) continue;
      const item = byId.get(id);
      if (item) {
        arranged.push(item);
        seen.add(id);
      }
    }

    for (const item of all) {
      if (!seen.has(item.id)) {
        arranged.push(item);
        seen.add(item.id);
      }
    }

    const changed: FolderRecord[] = [];
    const result = arranged.map((folder, index) => {
      if (folder.order === index) return folder;
      const next: FolderRecord = {
        ...folder,
        order: index,
        updatedAt: now,
        ...stampFolderFieldsFromRecord(folder, ['order'], now),
      };
      changed.push(next);
      return next;
    });

    if (changed.length > 0) {
      await db.folders.bulkPut(changed);
    }
    return result;
  });
}

/** 合并分类或删除并迁移到指定分类（单事务迁移所有含回收站内的帖子，并写入防复活分类墓碑） */
export async function mergeOrDeleteFolder(
  sourceFolderId: string,
  targetFolderId = 'inbox',
  db: VaultDatabase = vaultDb,
): Promise<{ movedBookmarks: number; sourceName: string; targetName: string }> {
  if (sourceFolderId === 'inbox') {
    throw new Error('系统默认“待整理”分类不可删除');
  }
  if (sourceFolderId === targetFolderId) {
    throw new Error('迁移目标分类不能与当前分类相同');
  }
  await ensureDefaultFolders(db);
  const now = Date.now();
  return db.transaction(
    'rw',
    [db.folders, db.bookmarks, db.snapshots, db.tombstones, db.mergeConflicts],
    async () => {
      const [source, target] = await Promise.all([
        db.folders.get(sourceFolderId),
        db.folders.get(targetFolderId),
      ]);
      if (!source) {
        throw new Error('待操作的分类不存在');
      }
      if (!target) {
        throw new Error('目标分类不存在');
      }

      const affected = await db.bookmarks.where('folderId').equals(sourceFolderId).toArray();
      if (affected.length > 0) {
        await db.bookmarks.bulkPut(
          affected.map((b) => ({
            ...b,
            folderId: targetFolderId,
            updatedAt: now,
            ...stampBookmarkFieldsFromRecord(b, ['folderId'], now),
          })),
        );
      }
      await db.folders.delete(sourceFolderId);
      await recordFolderTombstonesInTx(db, [{ id: sourceFolderId, targetFolderId }], now);
      return {
        movedBookmarks: affected.length,
        sourceName: source.name,
        targetName: target.name,
      };
    },
  );
}

export async function deleteFolder(
  folderId: string,
  db: VaultDatabase = vaultDb,
  targetFolderId = 'inbox',
): Promise<void> {
  await mergeOrDeleteFolder(folderId, targetFolderId, db);
}

/** 清理空分类（仅删除非系统且全库含回收站均无帖子的分类，单事务执行并写入防复活墓碑） */
export async function deleteEmptyFolders(
  folderIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<{ deletedCount: number; deletedIds: string[] }> {
  if (folderIds.length === 0) return { deletedCount: 0, deletedIds: [] };
  await ensureDefaultFolders(db);
  const now = Date.now();
  return db.transaction(
    'rw',
    [db.folders, db.bookmarks, db.snapshots, db.tombstones, db.mergeConflicts],
    async () => {
      const idSet = new Set(folderIds.filter((id) => id !== 'inbox'));
      if (idSet.size === 0) return { deletedCount: 0, deletedIds: [] };

      const [folders, bookmarks] = await Promise.all([
        db.folders.toArray(),
        db.bookmarks.toArray(),
      ]);
      const nonEmptyFolderIds = new Set(bookmarks.map((b) => b.folderId));

      const toDelete = folders
        .filter((f) => !f.isSystem && idSet.has(f.id) && !nonEmptyFolderIds.has(f.id))
        .map((f) => f.id);

      if (toDelete.length > 0) {
        await db.folders.bulkDelete(toDelete);
        await recordFolderTombstonesInTx(
          db,
          toDelete.map((id) => ({ id, targetFolderId: 'inbox' })),
          now,
        );
      }
      return { deletedCount: toDelete.length, deletedIds: toDelete };
    },
  );
}

export function withAiSuggestion(
  bookmark: BookmarkRecord,
  suggestion: AiSuggestion,
  targetFolderId: string,
  finalTags: string[],
): BookmarkRecord {
  const now = Date.now();
  const fields: BookmarkFieldGroup[] = ['ai'];
  if (targetFolderId !== bookmark.folderId) fields.push('folderId');
  const tagsChanged =
    finalTags.length !== bookmark.tags.length ||
    finalTags.some((tag, idx) => tag !== bookmark.tags[idx]);
  if (tagsChanged) fields.push('tags');
  const clocks = stampBookmarkFieldsFromRecord(bookmark, fields, now);
  return {
    ...bookmark,
    folderId: targetFolderId,
    tags: finalTags,
    tagMeta: tagsChanged
      ? diffTagMeta(bookmark.tags, finalTags, bookmark.tagMeta, now, bookmark.updatedAt)
      : bookmark.tagMeta,
    summary: suggestion.summary || bookmark.summary,
    contentType: suggestion.contentType,
    timeliness: suggestion.timeliness,
    extractedLinks: suggestion.extractedLinks,
    aiStatus: 'done',
    aiSuggestion: undefined,
    aiError: undefined,
    updatedAt: now,
    ...clocks,
  };
}

export type ReviewSkipReason =
  | 'missing'
  | 'deleted'
  | 'not_review'
  | 'suggestion_changed'
  | 'existing_only'
  | 'empty_folder'
  | 'override_missing';

export interface BatchReviewSkipItem {
  id: string;
  reason: ReviewSkipReason;
  title?: string;
}

/** 计算待审核 AI 建议内容的确定性版本指纹，用于冻结提交前并发变动复核 */
export function getSuggestionVersion(suggestion?: AiSuggestion): string {
  if (!suggestion) return '';
  return stableHash(stableStringify(suggestion));
}

export interface ApplyAiSuggestionOptions {
  allowCreateFolder: boolean;
  overrideFolderId?: string;
  overrideTags?: string[];
  overrideSummary?: string;
  expectedSuggestionVersion?: string;
  requireReviewStatus?: boolean;
}

export async function applyAiSuggestionToBookmark(
  bookmarkId: string,
  suggestion: AiSuggestion,
  options: ApplyAiSuggestionOptions,
  db: VaultDatabase = vaultDb,
): Promise<BookmarkRecord | null> {
  await ensureDefaultFolders(db);
  const now = Date.now();
  return db.transaction('rw', [db.folders, db.bookmarks], async () => {
    const [bookmark, folders, allBookmarks] = await Promise.all([
      db.bookmarks.get(bookmarkId),
      db.folders.toArray(),
      db.bookmarks.toArray(),
    ]);
    if (!bookmark || bookmark.deletedAt) return null;
    if (options.requireReviewStatus && (bookmark.aiStatus !== 'review' || !bookmark.aiSuggestion)) {
      return null;
    }
    if (
      options.expectedSuggestionVersion !== undefined &&
      getSuggestionVersion(bookmark.aiSuggestion) !== options.expectedSuggestionVersion
    ) {
      return null;
    }

    let targetFolderId = options.overrideFolderId;
    if (targetFolderId !== undefined) {
      const targetExists = folders.some((f) => f.id === targetFolderId);
      if (!targetExists) return null;
    } else {
      const folderName = suggestion.folderName.trim();
      if (!folderName) return null;
      const matched = folders.find((f) => f.name.trim().toLowerCase() === folderName.toLowerCase());
      if (matched) {
        targetFolderId = matched.id;
      } else if (options.allowCreateFolder) {
        const maxOrder = folders.reduce((acc, f) => Math.max(acc, f.order), 0);
        const created: FolderRecord = {
          id: `folder_${crypto.randomUUID().slice(0, 8)}`,
          name: folderName,
          description: '由 AI 建议并经用户确认创建',
          order: maxOrder + 1,
          createdAt: now,
          updatedAt: now,
          fieldTimestamps: initFolderFieldTimestamps(now),
        };
        await db.folders.put(created);
        targetFolderId = created.id;
      } else {
        targetFolderId = bookmark.folderId || 'inbox';
      }
    }

    const existingTags = computeTagStats(allBookmarks.filter((b) => !b.deletedAt)).map(
      (s) => s.tag,
    );
    const finalTags = normalizeTags(options.overrideTags ?? suggestion.tags, existingTags, 8);
    const effectiveSuggestion: AiSuggestion =
      options.overrideSummary !== undefined
        ? { ...suggestion, summary: options.overrideSummary.trim() }
        : suggestion;

    const updated = withAiSuggestion(bookmark, effectiveSuggestion, targetFolderId, finalTags);
    await db.bookmarks.put(updated);
    return updated;
  });
}

export interface BatchApproveResult {
  appliedCount: number;
  appliedIds: string[];
  skippedCount: number;
  skippedItems: BatchReviewSkipItem[];
  createdFolders: string[];
  batchId?: string;
}

const MAX_AI_REVIEW_BATCH_HISTORY = 10;

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== 'object') {
    return value;
  }
  return structuredClone(value);
}

function buildAiReviewBatchItemSnapshot(
  before: BookmarkRecord,
  after: BookmarkRecord,
): AiReviewBatchItemSnapshot {
  return {
    bookmarkId: before.id,
    title: before.title,
    before: {
      folderId: before.folderId,
      tags: [...before.tags],
      ...(before.tagMeta ? { tagMeta: cloneValue(before.tagMeta) } : {}),
      summary: before.summary,
      contentType: before.contentType,
      timeliness: before.timeliness,
      extractedLinks: cloneValue(before.extractedLinks),
      aiStatus: before.aiStatus,
      ...(before.aiSuggestion ? { aiSuggestion: cloneValue(before.aiSuggestion) } : {}),
      ...(before.aiError !== undefined ? { aiError: before.aiError } : {}),
      ...(before.aiDismissed !== undefined ? { aiDismissed: before.aiDismissed } : {}),
    },
    after: {
      folderId: after.folderId,
      tags: [...after.tags],
      summary: after.summary,
      contentType: after.contentType,
      timeliness: after.timeliness,
      extractedLinks: cloneValue(after.extractedLinks),
      aiStatus: after.aiStatus,
      ...(after.aiDismissed !== undefined ? { aiDismissed: after.aiDismissed } : {}),
      fieldTimestamps: {
        ...(after.fieldTimestamps?.folderId !== undefined
          ? { folderId: after.fieldTimestamps.folderId }
          : {}),
        ...(after.fieldTimestamps?.tags !== undefined ? { tags: after.fieldTimestamps.tags } : {}),
        ...(after.fieldTimestamps?.ai !== undefined ? { ai: after.fieldTimestamps.ai } : {}),
      },
      updatedAt: after.updatedAt,
    },
  };
}

async function writeAiReviewBatchAndPruneInTx(
  db: VaultDatabase,
  record: AiReviewBatchRecord,
): Promise<void> {
  await db.aiReviewBatches.put(record);
  const allBatches = await db.aiReviewBatches.orderBy('createdAt').reverse().toArray();
  if (allBatches.length > MAX_AI_REVIEW_BATCH_HISTORY) {
    const staleIds = allBatches.slice(MAX_AI_REVIEW_BATCH_HISTORY).map((b) => b.id);
    if (staleIds.length > 0) {
      await db.aiReviewBatches.bulkDelete(staleIds);
    }
  }
}

/** 批量采纳待审核 AI 建议（单次事务落库，支持去重、冻结版本复核、新建分类去重、标签归一化与批次撤销记录） */
export async function applyAiSuggestionsBatch(
  bookmarkIds: string[],
  options: {
    allowCreateFolder: boolean;
    onlyExistingFolders?: boolean;
    folderOverrides?: Record<string, string>;
    tagOverrides?: Record<string, string[]>;
    summaryOverrides?: Record<string, string>;
    expectedSuggestions?: Record<string, string>;
    expectedFolderIds?: Record<string, string>;
  },
  db: VaultDatabase = vaultDb,
): Promise<BatchApproveResult> {
  await ensureDefaultFolders(db);
  const uniqueIds = Array.from(new Set(bookmarkIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return {
      appliedCount: 0,
      appliedIds: [],
      skippedCount: 0,
      skippedItems: [],
      createdFolders: [],
    };
  }

  const now = Date.now();
  return db.transaction('rw', [db.folders, db.bookmarks, db.aiReviewBatches], async () => {
    const [folders, allBookmarks] = await Promise.all([
      db.folders.toArray(),
      db.bookmarks.toArray(),
    ]);

    const folderById = new Map<string, FolderRecord>();
    const folderByLower = new Map<string, FolderRecord>();
    let maxOrder = 0;
    for (const f of folders) {
      folderById.set(f.id, f);
      folderByLower.set(f.name.trim().toLowerCase(), f);
      if (f.order > maxOrder) maxOrder = f.order;
    }

    const bookmarkMap = new Map(allBookmarks.map((b) => [b.id, b]));
    const canonicalTags = computeTagStats(allBookmarks.filter((b) => !b.deletedAt)).map(
      (s) => s.tag,
    );
    const createdFolders: FolderRecord[] = [];
    const changedBookmarks: BookmarkRecord[] = [];
    const batchSnapshots: AiReviewBatchItemSnapshot[] = [];
    const appliedIds: string[] = [];
    const skippedItems: BatchReviewSkipItem[] = [];

    for (const id of uniqueIds) {
      const bookmark = bookmarkMap.get(id);
      if (!bookmark) {
        skippedItems.push({ id, reason: 'missing' });
        continue;
      }
      if (bookmark.deletedAt) {
        skippedItems.push({ id, reason: 'deleted', title: bookmark.title });
        continue;
      }
      const suggestion = bookmark.aiSuggestion;
      if (bookmark.aiStatus !== 'review' || !suggestion) {
        skippedItems.push({ id, reason: 'not_review', title: bookmark.title });
        continue;
      }
      if (
        options.expectedSuggestions &&
        Object.hasOwn(options.expectedSuggestions, id) &&
        getSuggestionVersion(suggestion) !== options.expectedSuggestions[id]
      ) {
        skippedItems.push({ id, reason: 'suggestion_changed', title: bookmark.title });
        continue;
      }
      if (
        options.expectedFolderIds &&
        Object.hasOwn(options.expectedFolderIds, id) &&
        bookmark.folderId !== options.expectedFolderIds[id]
      ) {
        skippedItems.push({ id, reason: 'suggestion_changed', title: bookmark.title });
        continue;
      }

      const overrideFolderId = options.folderOverrides?.[id];
      let targetFolderId = overrideFolderId;

      if (overrideFolderId !== undefined && overrideFolderId !== '') {
        if (!folderById.has(overrideFolderId)) {
          skippedItems.push({ id, reason: 'override_missing', title: bookmark.title });
          continue;
        }
        targetFolderId = overrideFolderId;
      } else {
        targetFolderId = undefined;
        const folderName = suggestion.folderName.trim();
        if (!folderName) {
          skippedItems.push({ id, reason: 'empty_folder', title: bookmark.title });
          continue;
        }
        const key = folderName.toLowerCase();
        const matched = folderByLower.get(key);
        if (matched) {
          targetFolderId = matched.id;
        } else if (options.onlyExistingFolders) {
          skippedItems.push({ id, reason: 'existing_only', title: bookmark.title });
          continue;
        } else if (options.allowCreateFolder) {
          maxOrder += 1;
          const created: FolderRecord = {
            id: `folder_${crypto.randomUUID().slice(0, 8)}`,
            name: folderName,
            description: '由 AI 建议并经用户批量确认创建',
            order: maxOrder,
            createdAt: now,
            updatedAt: now,
            fieldTimestamps: initFolderFieldTimestamps(now),
          };
          folderById.set(created.id, created);
          folderByLower.set(key, created);
          createdFolders.push(created);
          targetFolderId = created.id;
        } else {
          skippedItems.push({ id, reason: 'existing_only', title: bookmark.title });
          continue;
        }
      }

      const rawTags =
        options.tagOverrides && Object.hasOwn(options.tagOverrides, id)
          ? (options.tagOverrides[id] ?? [])
          : suggestion.tags;
      const finalTags = normalizeTags(rawTags, canonicalTags, 8);
      for (const t of finalTags) {
        canonicalTags.push(t);
      }

      const nextSummary =
        options.summaryOverrides && Object.hasOwn(options.summaryOverrides, id)
          ? (options.summaryOverrides[id] ?? '').trim()
          : suggestion.summary || bookmark.summary;

      const batchFields: BookmarkFieldGroup[] = ['ai'];
      if (targetFolderId !== bookmark.folderId) batchFields.push('folderId');
      const tagsChanged =
        finalTags.length !== bookmark.tags.length ||
        finalTags.some((tag, idx) => tag !== bookmark.tags[idx]);
      if (tagsChanged) batchFields.push('tags');
      const itemTs = Math.max(
        now,
        bookmark.updatedAt + 1,
        maxFieldTimestamp(bookmark.fieldTimestamps) + 1,
      );
      const clocks = stampBookmarkFieldsFromRecord(bookmark, batchFields, itemTs);

      const updatedBookmark: BookmarkRecord = {
        ...bookmark,
        folderId: targetFolderId,
        tags: finalTags,
        tagMeta: tagsChanged
          ? diffTagMeta(bookmark.tags, finalTags, bookmark.tagMeta, itemTs, bookmark.updatedAt)
          : bookmark.tagMeta,
        summary: nextSummary,
        contentType: suggestion.contentType,
        timeliness: suggestion.timeliness,
        extractedLinks: suggestion.extractedLinks,
        aiStatus: 'done',
        aiSuggestion: undefined,
        aiError: undefined,
        updatedAt: itemTs,
        ...clocks,
      };
      changedBookmarks.push(updatedBookmark);
      batchSnapshots.push(buildAiReviewBatchItemSnapshot(bookmark, updatedBookmark));
      appliedIds.push(id);
    }

    if (createdFolders.length > 0) {
      await db.folders.bulkPut(createdFolders);
    }
    if (changedBookmarks.length > 0) {
      await db.bookmarks.bulkPut(changedBookmarks);
    }

    let batchId: string | undefined;
    if (changedBookmarks.length > 0) {
      batchId = `ai_batch_${now}_${crypto.randomUUID().slice(0, 8)}`;
      const batchRecord: AiReviewBatchRecord = {
        id: batchId,
        action: 'approve',
        createdAt: now,
        status: 'active',
        appliedCount: changedBookmarks.length,
        createdFolderIds: createdFolders.map((f) => f.id),
        createdFolderNames: createdFolders.map((f) => f.name),
        items: batchSnapshots,
      };
      await writeAiReviewBatchAndPruneInTx(db, batchRecord);
    }

    return {
      appliedCount: changedBookmarks.length,
      appliedIds,
      skippedCount: skippedItems.length,
      skippedItems,
      createdFolders: createdFolders.map((f) => f.name),
      ...(batchId ? { batchId } : {}),
    };
  });
}

export interface BatchDismissResult {
  dismissedCount: number;
  dismissedIds: string[];
  skippedCount: number;
  skippedItems: BatchReviewSkipItem[];
  batchId?: string;
}

/** 批量忽略待审核 AI 建议（单次事务落库，支持去重、冻结建议版本复核与批次撤销记录） */
export async function dismissAiSuggestionsBatchDetailed(
  bookmarkIds: string[],
  options?: { expectedSuggestions?: Record<string, string>; recordBatch?: boolean },
  db: VaultDatabase = vaultDb,
): Promise<BatchDismissResult> {
  const uniqueIds = Array.from(new Set(bookmarkIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { dismissedCount: 0, dismissedIds: [], skippedCount: 0, skippedItems: [] };
  }
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks, db.aiReviewBatches], async () => {
    const records = await db.bookmarks.bulkGet(uniqueIds);
    const toUpdate: BookmarkRecord[] = [];
    const batchSnapshots: AiReviewBatchItemSnapshot[] = [];
    const dismissedIds: string[] = [];
    const skippedItems: BatchReviewSkipItem[] = [];

    for (let idx = 0; idx < uniqueIds.length; idx++) {
      const id = uniqueIds[idx]!;
      const bookmark = records[idx];
      if (!bookmark) {
        skippedItems.push({ id, reason: 'missing' });
        continue;
      }
      if (bookmark.deletedAt) {
        skippedItems.push({ id, reason: 'deleted', title: bookmark.title });
        continue;
      }
      if (bookmark.aiStatus !== 'review') {
        skippedItems.push({ id, reason: 'not_review', title: bookmark.title });
        continue;
      }
      if (
        options?.expectedSuggestions &&
        Object.hasOwn(options.expectedSuggestions, id) &&
        getSuggestionVersion(bookmark.aiSuggestion) !== options.expectedSuggestions[id]
      ) {
        skippedItems.push({ id, reason: 'suggestion_changed', title: bookmark.title });
        continue;
      }
      const itemTs = Math.max(
        now,
        bookmark.updatedAt + 1,
        maxFieldTimestamp(bookmark.fieldTimestamps) + 1,
      );
      const updatedBookmark: BookmarkRecord = {
        ...bookmark,
        aiStatus: 'skipped' as const,
        aiDismissed: true,
        aiSuggestion: undefined,
        aiError: undefined,
        updatedAt: itemTs,
        ...stampBookmarkFieldsFromRecord(bookmark, ['ai'], itemTs),
      };
      toUpdate.push(updatedBookmark);
      batchSnapshots.push(buildAiReviewBatchItemSnapshot(bookmark, updatedBookmark));
      dismissedIds.push(id);
    }

    if (toUpdate.length > 0) {
      await db.bookmarks.bulkPut(toUpdate);
    }

    let batchId: string | undefined;
    if (toUpdate.length > 0 && options?.recordBatch !== false) {
      batchId = `ai_batch_${now}_${crypto.randomUUID().slice(0, 8)}`;
      const batchRecord: AiReviewBatchRecord = {
        id: batchId,
        action: 'dismiss',
        createdAt: now,
        status: 'active',
        appliedCount: toUpdate.length,
        createdFolderIds: [],
        createdFolderNames: [],
        items: batchSnapshots,
      };
      await writeAiReviewBatchAndPruneInTx(db, batchRecord);
    }

    return {
      dismissedCount: toUpdate.length,
      dismissedIds,
      skippedCount: skippedItems.length,
      skippedItems,
      ...(batchId ? { batchId } : {}),
    };
  });
}

/** 批量忽略待审核 AI 建议（兼容仅需返回实际忽略数量的调用方） */
export async function dismissAiSuggestionsBatch(
  bookmarkIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<number> {
  const res = await dismissAiSuggestionsBatchDetailed(bookmarkIds, undefined, db);
  return res.dismissedCount;
}

export interface UndoAiReviewBatchResult {
  found: boolean;
  alreadyUndone: boolean;
  batchId: string;
  action?: 'approve' | 'dismiss';
  summary: UndoAiReviewBatchSummary;
}

function emptyUndoSummary(): UndoAiReviewBatchSummary {
  return {
    totalItems: 0,
    revertedCount: 0,
    partialCount: 0,
    preservedCount: 0,
    skippedCount: 0,
    fallbackInboxCount: 0,
    deletedFolderNames: [],
    preservedFolderNames: [],
    preservedFields: {
      folderId: 0,
      tags: 0,
      ai: 0,
    },
  };
}

/** 查询最近可撤销的 AI 审核批次（按创建时间倒序） */
export async function listUndoableAiReviewBatches(
  limit = 5,
  db: VaultDatabase = vaultDb,
): Promise<AiReviewBatchRecord[]> {
  if (limit <= 0) return [];
  const rows = await db.aiReviewBatches.where('status').equals('active').toArray();
  rows.sort((a, b) => b.createdAt - a.createdAt);
  return rows.slice(0, limit);
}

/**
 * 精准条件撤销一次 AI 审核批次（单次原子事务，严格幂等）：
 * - 仅回退本批尚未被再次修改的字段组（folderId / tags / ai 独立判定）
 * - 完整保留后续手工编辑、跨端同步合并变更与所有非 AI 字段
 * - 已删除、进回收站、被远端墓碑隔离或已重建的记录直接跳过绝不复活
 * - 回退字段严格推进单调时钟，防止旧备份同步反冲
 * - 仅在新建分类仍为空且未被编辑时安全清理
 */
export async function undoAiReviewBatch(
  batchId: string,
  db: VaultDatabase = vaultDb,
): Promise<UndoAiReviewBatchResult> {
  await ensureDefaultFolders(db);
  return db.transaction('rw', [db.aiReviewBatches, db.bookmarks, db.folders], async () => {
    const batch = await db.aiReviewBatches.get(batchId);
    if (!batch) {
      return {
        found: false,
        alreadyUndone: false,
        batchId,
        summary: emptyUndoSummary(),
      };
    }
    if (batch.status === 'undone') {
      return {
        found: true,
        alreadyUndone: true,
        batchId: batch.id,
        action: batch.action,
        summary: batch.lastUndoSummary ? cloneValue(batch.lastUndoSummary) : emptyUndoSummary(),
      };
    }

    const [allBookmarks, allFolders] = await Promise.all([
      db.bookmarks.toArray(),
      db.folders.toArray(),
    ]);
    const bookmarkMap = new Map(allBookmarks.map((b) => [b.id, b]));
    const folderById = new Map(allFolders.map((f) => [f.id, f]));

    const summary: UndoAiReviewBatchSummary = {
      ...emptyUndoSummary(),
      totalItems: batch.items.length,
    };

    const bookmarksToPut: BookmarkRecord[] = [];
    const now = Date.now();

    for (const item of batch.items) {
      const current = bookmarkMap.get(item.bookmarkId);
      if (
        !current ||
        current.deletedAt !== undefined ||
        current.quarantinedByTombstoneAt !== undefined ||
        (current.recreatedAt !== undefined && current.recreatedAt > batch.createdAt)
      ) {
        summary.skippedCount += 1;
        continue;
      }

      const revertedFields: BookmarkFieldGroup[] = [];
      let itemPreservedAny = false;

      // 1. folderId 字段组
      let nextFolderId = current.folderId;
      const batchChangedFolder = item.before.folderId !== item.after.folderId;
      if (batchChangedFolder) {
        const currFolderTs = current.fieldTimestamps?.folderId ?? current.updatedAt;
        if (
          current.folderId === item.after.folderId &&
          item.after.fieldTimestamps.folderId !== undefined &&
          currFolderTs === item.after.fieldTimestamps.folderId
        ) {
          if (folderById.has(item.before.folderId)) {
            nextFolderId = item.before.folderId;
          } else {
            nextFolderId = 'inbox';
            summary.fallbackInboxCount += 1;
          }
          revertedFields.push('folderId');
        } else {
          summary.preservedFields.folderId += 1;
          itemPreservedAny = true;
        }
      }

      // 2. tags 字段组
      let nextTags = current.tags;
      const batchChangedTags =
        stableStringify(item.before.tags) !== stableStringify(item.after.tags);
      if (batchChangedTags) {
        const currTagsTs = current.fieldTimestamps?.tags ?? current.updatedAt;
        if (
          stableStringify(current.tags) === stableStringify(item.after.tags) &&
          item.after.fieldTimestamps.tags !== undefined &&
          currTagsTs === item.after.fieldTimestamps.tags
        ) {
          nextTags = [...item.before.tags];
          revertedFields.push('tags');
        } else {
          summary.preservedFields.tags += 1;
          itemPreservedAny = true;
        }
      }

      // 3. ai 字段组
      let nextSummary = current.summary;
      let nextContentType = current.contentType;
      let nextTimeliness = current.timeliness;
      let nextExtractedLinks = current.extractedLinks;
      let nextAiStatus = current.aiStatus;
      let nextAiSuggestion = current.aiSuggestion;
      let nextAiError = current.aiError;
      let nextAiDismissed = current.aiDismissed;

      const expectedAfterAi = {
        summary: item.after.summary,
        contentType: item.after.contentType,
        timeliness: item.after.timeliness,
        extractedLinks: item.after.extractedLinks,
        aiStatus: item.after.aiStatus,
        aiSuggestion: undefined,
        aiError: undefined,
        aiDismissed: item.after.aiDismissed,
      };
      const currAiTs = current.fieldTimestamps?.ai ?? current.updatedAt;
      if (
        stableStringify(getBookmarkFieldGroupValue(current, 'ai')) ===
          stableStringify(expectedAfterAi) &&
        item.after.fieldTimestamps.ai !== undefined &&
        currAiTs === item.after.fieldTimestamps.ai
      ) {
        nextSummary = item.before.summary;
        nextContentType = item.before.contentType;
        nextTimeliness = item.before.timeliness;
        nextExtractedLinks = cloneValue(item.before.extractedLinks);
        nextAiStatus = item.before.aiStatus;
        nextAiSuggestion = item.before.aiSuggestion
          ? cloneValue(item.before.aiSuggestion)
          : undefined;
        nextAiError = item.before.aiError;
        nextAiDismissed = item.before.aiDismissed;
        revertedFields.push('ai');
      } else {
        summary.preservedFields.ai += 1;
        itemPreservedAny = true;
      }

      if (revertedFields.length > 0) {
        const undoTs = Math.max(
          now,
          current.updatedAt + 1,
          maxFieldTimestamp(current.fieldTimestamps) + 1,
        );
        const clocks = stampBookmarkFieldsFromRecord(current, revertedFields, undoTs);
        const nextTagMeta = revertedFields.includes('tags')
          ? diffTagMeta(current.tags, nextTags, current.tagMeta, undoTs, current.updatedAt)
          : current.tagMeta;

        const updated: BookmarkRecord = {
          ...current,
          folderId: nextFolderId,
          tags: nextTags,
          tagMeta: nextTagMeta,
          summary: nextSummary,
          contentType: nextContentType,
          timeliness: nextTimeliness,
          extractedLinks: nextExtractedLinks,
          aiStatus: nextAiStatus,
          aiSuggestion: nextAiSuggestion,
          aiError: nextAiError,
          aiDismissed: nextAiDismissed,
          updatedAt: undoTs,
          ...clocks,
        };
        bookmarksToPut.push(updated);
        bookmarkMap.set(updated.id, updated);

        if (itemPreservedAny) {
          summary.partialCount += 1;
        } else {
          summary.revertedCount += 1;
        }
      } else if (itemPreservedAny) {
        summary.preservedCount += 1;
      }
    }

    if (bookmarksToPut.length > 0) {
      await db.bookmarks.bulkPut(bookmarksToPut);
    }

    // 4. 安全清理本批自动新建且仍为空、未被手工编辑的分类
    const referencedFolderIds = new Set<string>();
    for (const b of bookmarkMap.values()) {
      referencedFolderIds.add(b.folderId);
    }

    const folderIdsToDelete: string[] = [];
    for (let idx = 0; idx < batch.createdFolderIds.length; idx++) {
      const folderId = batch.createdFolderIds[idx]!;
      const folder = folderById.get(folderId);
      if (!folder) continue;
      const expectedName = batch.createdFolderNames[idx];
      const isSystem = Boolean(folder.isSystem || folder.id === 'inbox');
      const isUnreferenced = !referencedFolderIds.has(folder.id);
      const isUntouched =
        folder.createdAt === batch.createdAt &&
        (folder.updatedAt ?? folder.createdAt) === batch.createdAt &&
        maxFieldTimestamp(folder.fieldTimestamps) <= batch.createdAt &&
        (expectedName === undefined || folder.name === expectedName);

      if (!isSystem && isUnreferenced && isUntouched) {
        folderIdsToDelete.push(folder.id);
        summary.deletedFolderNames.push(folder.name);
      } else {
        summary.preservedFolderNames.push(folder.name);
      }
    }

    if (folderIdsToDelete.length > 0) {
      await db.folders.bulkDelete(folderIdsToDelete);
    }

    const undoneAt = Math.max(now, batch.createdAt + 1);
    const updatedBatch: AiReviewBatchRecord = {
      ...batch,
      status: 'undone',
      undoneAt,
      lastUndoSummary: summary,
    };
    await db.aiReviewBatches.put(updatedBatch);

    return {
      found: true,
      alreadyUndone: false,
      batchId: batch.id,
      action: batch.action,
      summary,
    };
  });
}

// 列表只需热表中的快照标记和字节数，原文字符数及精确占用仅在空间页读取。
export function summarizeBookmarks(bookmarks: BookmarkRecord[], detailed = false): StorageStats {
  let snapshotCount = 0;
  let snapshotCompressedBytes = 0;
  let estimatedHotBytes = 0;
  let pendingAiCount = 0;
  let reviewAiCount = 0;
  let starredCount = 0;
  let activeCount = 0;
  let trashCount = 0;
  let mediaMappingCount = 0;
  let mediaTotalBytes = 0;
  for (const b of bookmarks) {
    if (detailed) estimatedHotBytes += JSON.stringify(b).length;
    if (b.hasSnapshot) {
      snapshotCount++;
      snapshotCompressedBytes += b.snapshotSizeBytes;
    }
    if (b.archivedImageCount) mediaMappingCount += b.archivedImageCount;
    if (b.archivedImageBytes) mediaTotalBytes += b.archivedImageBytes;
    if (b.deletedAt) {
      trashCount++;
      continue;
    }
    activeCount++;
    if (b.aiStatus === 'pending' || b.aiStatus === 'processing') pendingAiCount++;
    if (b.aiStatus === 'review') reviewAiCount++;
    if (b.starred) starredCount++;
  }

  return {
    bookmarkCount: activeCount,
    snapshotCount,
    snapshotCompressedBytes,
    snapshotRawChars: 0,
    mediaAssetCount: 0,
    mediaMappingCount,
    mediaTotalBytes,
    mediaOriginalTotalBytes: 0,
    estimatedHotBytes,
    pendingAiCount,
    reviewAiCount,
    starredCount,
    trashCount,
  };
}

export async function getStorageStats(
  db: VaultDatabase = vaultDb,
  records?: BookmarkRecord[],
): Promise<StorageStats> {
  const [bookmarks, snapshots, mediaStats] = await Promise.all([
    records ?? db.bookmarks.toArray(),
    db.snapshots.toArray(),
    computeMediaStorageStats(db),
  ]);
  const stats = summarizeBookmarks(bookmarks, true);
  stats.snapshotCount = snapshots.length;
  stats.snapshotCompressedBytes = 0;
  for (const snap of snapshots) {
    stats.snapshotCompressedBytes += snap.compressed.byteLength;
    stats.snapshotRawChars += snap.rawCharCount;
  }
  stats.mediaAssetCount = mediaStats.mediaAssetCount;
  stats.mediaMappingCount = mediaStats.mediaMappingCount;
  stats.mediaTotalBytes = mediaStats.mediaTotalBytes;
  stats.mediaOriginalTotalBytes = mediaStats.mediaOriginalTotalBytes;
  return stats;
}

export async function clearAllSnapshots(db: VaultDatabase = vaultDb): Promise<number> {
  return db.transaction('rw', [db.snapshots, db.snapshotHistory, db.bookmarks], async () => {
    const count = await db.snapshots.count();
    await db.snapshots.clear();
    await db.snapshotHistory.clear();
    await db.bookmarks.toCollection().modify((row) => {
      row.hasSnapshot = false;
      row.snapshotSizeBytes = 0;
      row.snapshotEpoch = (row.snapshotEpoch ?? 0) + 1;
    });
    return count;
  });
}

export async function getTopicBookmarkStatuses(
  topicId: number,
  postNumbers: number[],
  db: VaultDatabase = vaultDb,
): Promise<Record<number, boolean>> {
  const existing = await db.bookmarks.where('topicId').equals(topicId).toArray();
  const savedSet = new Set(existing.filter((b) => !b.deletedAt).map((b) => b.postNumber));
  const result: Record<number, boolean> = {};
  for (const pn of postNumbers) {
    result[pn] = savedSet.has(pn);
  }
  return result;
}

async function resolveTopicExistingFolderIdInTx(
  topicId: number,
  excludeBookmarkId: string | undefined,
  db: VaultDatabase,
): Promise<string | null> {
  const siblings = await db.bookmarks.where('topicId').equals(topicId).toArray();
  const classified = siblings.filter(
    (b) => !b.deletedAt && b.id !== excludeBookmarkId && b.folderId && b.folderId !== 'inbox',
  );
  if (classified.length === 0) return null;

  // 优先采用主楼（postNumber === 1）的分类，其次采用最近更新的已归类楼层
  classified.sort((a, b) => {
    const aIsOp = a.postNumber === 1 ? 1 : 0;
    const bIsOp = b.postNumber === 1 ? 1 : 0;
    if (aIsOp !== bIsOp) return bIsOp - aIsOp;
    return b.updatedAt - a.updatedAt;
  });

  for (const candidate of classified) {
    const folder = await db.folders.get(candidate.folderId);
    if (folder) return folder.id;
  }
  return null;
}

/** 查询同一帖（topicId）下是否已有已归类（非待整理）的收藏目录，优先主楼分类 */
export async function resolveTopicExistingFolderId(
  topicId: number,
  excludeBookmarkId?: string,
  db: VaultDatabase = vaultDb,
): Promise<string | null> {
  return resolveTopicExistingFolderIdInTx(topicId, excludeBookmarkId, db);
}

/** 获取同一帖下全部活跃收藏楼层（按楼层号升序） */
export async function getActiveBookmarksByTopic(
  topicId: number,
  db: VaultDatabase = vaultDb,
): Promise<BookmarkRecord[]> {
  const all = await db.bookmarks.where('topicId').equals(topicId).toArray();
  return all.filter((b) => !b.deletedAt).sort((a, b) => a.postNumber - b.postNumber);
}

/** 将同一帖下所有活跃楼层统一归入指定分类（单事务更新，解决历史同帖跨分类） */
export async function unifyTopicBookmarksFolder(
  topicId: number,
  targetFolderId: string,
  db: VaultDatabase = vaultDb,
): Promise<number> {
  await ensureDefaultFolders(db);
  const now = Date.now();
  return db.transaction('rw', [db.folders, db.bookmarks], async () => {
    const folder = await db.folders.get(targetFolderId);
    if (!folder) {
      throw new Error('目标分类不存在');
    }
    const siblings = await db.bookmarks.where('topicId').equals(topicId).toArray();
    const targets = siblings.filter((b) => !b.deletedAt && b.folderId !== targetFolderId);
    if (targets.length === 0) return 0;
    await db.bookmarks.bulkPut(
      targets.map((b) => ({
        ...b,
        folderId: targetFolderId,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(b, ['folderId'], now),
      })),
    );
    return targets.length;
  });
}

/** 查询结构化同步合并冲突记录（默认返回全部，可按状态或实体过滤） */
export async function listMergeConflicts(
  options?: {
    status?: 'open' | 'resolved';
    entityType?: MergeConflictEntityType;
    entityId?: string;
  },
  db: VaultDatabase = vaultDb,
): Promise<MergeConflictRecord[]> {
  let rows: MergeConflictRecord[];
  if (options?.entityType && options?.entityId) {
    rows = await db.mergeConflicts
      .where('[entityType+entityId]')
      .equals([options.entityType, options.entityId])
      .toArray();
  } else {
    rows = await db.mergeConflicts.toArray();
  }
  return rows
    .filter((row) => {
      if (options?.status && row.status !== options.status) return false;
      if (options?.entityType && row.entityType !== options.entityType) return false;
      if (options?.entityId && row.entityId !== options.entityId) return false;
      return true;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

function extractConflictTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => cleanTagText(item))
      .filter(Boolean);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const raw = record.added ?? record.candidates ?? record.tags;
    if (Array.isArray(raw)) {
      return raw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => cleanTagText(item))
        .filter(Boolean);
    }
  }
  return [];
}

/**
 * 显式解决单条合并冲突（仅作用于目标 conflictId，不影响其余未决冲突）：
 * - 校验本机当前目标版本，防止旧冲突操作覆盖自动保存后的新主值或误剥离未决候选（过期时返回 null，保留原主值与候选）
 * - keep / dismiss：保留当前主值，标记 resolved 并剥离载荷
 * - restore：用 discardedValue 覆盖目标字段并严格推进字段时钟
 * - append：对文本/标签执行非破坏性追加并严格推进字段时钟
 */
export async function resolveMergeConflict(
  conflictId: string,
  resolution: MergeConflictResolution,
  db: VaultDatabase = vaultDb,
  options?: { expectedFieldUpdatedAt?: number },
): Promise<MergeConflictRecord | null> {
  const now = Date.now();
  return db.transaction(
    'rw',
    [db.folders, db.bookmarks, db.snapshots, db.tombstones, db.mergeConflicts],
    async () => {
      const conflict = await db.mergeConflicts.get(conflictId);
      if (!conflict) return null;
      if (conflict.status === 'resolved') return conflict;

      // 版本校验：确保本机确认时的目标实体字段版本未发生过期偏移
      if (conflict.entityType === 'bookmark') {
        const existing = await db.bookmarks.get(conflict.entityId);
        if (!existing) {
          if (conflict.field !== 'lifecycle') return null;
        } else {
          const scalarFields: readonly BookmarkFieldGroup[] = [
            'note',
            'readStatus',
            'folderId',
            'starred',
            'deletedAt',
            'remindAt',
            'ai',
            'aliveStatus',
            'meta',
          ];
          if (scalarFields.includes(conflict.field as BookmarkFieldGroup)) {
            const field = conflict.field as BookmarkFieldGroup;
            const explicitFieldTs = existing.fieldTimestamps?.[field];
            const currentFieldTs = explicitFieldTs ?? existing.updatedAt;
            if (options?.expectedFieldUpdatedAt !== undefined) {
              if (currentFieldTs !== options.expectedFieldUpdatedAt) return null;
            } else {
              const currentVal = getBookmarkFieldGroupValue(existing, field);
              const tsChanged =
                explicitFieldTs !== undefined
                  ? conflict.keptUpdatedAt !== undefined &&
                    explicitFieldTs !== conflict.keptUpdatedAt
                  : existing.updatedAt > Math.max(conflict.keptUpdatedAt ?? 0, conflict.detectedAt);
              if (
                tsChanged ||
                stableStringify(currentVal) !== stableStringify(conflict.keptValue)
              ) {
                return null;
              }
            }
          } else if (conflict.field === 'tags') {
            const explicitFieldTs = existing.fieldTimestamps?.tags;
            const currentFieldTs = explicitFieldTs ?? existing.updatedAt;
            if (options?.expectedFieldUpdatedAt !== undefined) {
              if (currentFieldTs !== options.expectedFieldUpdatedAt) return null;
            } else {
              const tsChanged =
                explicitFieldTs !== undefined
                  ? conflict.keptUpdatedAt !== undefined && explicitFieldTs > conflict.keptUpdatedAt
                  : existing.updatedAt > Math.max(conflict.keptUpdatedAt ?? 0, conflict.detectedAt);
              if (tsChanged) {
                return null;
              }
            }
          } else if (
            conflict.field === 'lifecycle' &&
            (resolution === 'restore' || resolution === 'append')
          ) {
            // displaced-old-incarnation 等复合旧代档案含批注/快照/旧候选，不支持部分写回（须走含快照本机 JSON 手动恢复）
            if (
              conflict.reason !== 'remote-tombstone-vs-local-live' ||
              !existing.quarantinedByTombstoneAt
            ) {
              return null;
            }
          }
        }
      } else if (conflict.entityType === 'folder') {
        const existing = await db.folders.get(conflict.entityId);
        if (!existing) {
          if (conflict.field !== 'lifecycle') return null;
        } else {
          const folderFields: readonly FolderFieldGroup[] = [
            'name',
            'description',
            'icon',
            'color',
            'order',
          ];
          if (folderFields.includes(conflict.field as FolderFieldGroup)) {
            const field = conflict.field as FolderFieldGroup;
            const explicitFieldTs = existing.fieldTimestamps?.[field];
            const fallbackTs = existing.updatedAt ?? existing.createdAt ?? 0;
            const currentFieldTs = explicitFieldTs ?? fallbackTs;
            if (options?.expectedFieldUpdatedAt !== undefined) {
              if (currentFieldTs !== options.expectedFieldUpdatedAt) return null;
            } else {
              const currentVal = getFolderFieldGroupValue(existing, field);
              const tsChanged =
                explicitFieldTs !== undefined
                  ? conflict.keptUpdatedAt !== undefined &&
                    explicitFieldTs !== conflict.keptUpdatedAt
                  : fallbackTs > Math.max(conflict.keptUpdatedAt ?? 0, conflict.detectedAt);
              if (
                tsChanged ||
                stableStringify(currentVal) !== stableStringify(conflict.keptValue)
              ) {
                return null;
              }
            }
          }
        }
      }

      const baseActionTs = Math.max(
        now,
        (conflict.keptUpdatedAt ?? 0) + 1,
        (conflict.discardedUpdatedAt ?? 0) + 1,
      );

      if (resolution === 'restore' || resolution === 'append') {
        if (conflict.entityType === 'bookmark') {
          const existing = await db.bookmarks.get(conflict.entityId);
          if (existing) {
            const field = conflict.field;
            if (field === 'note') {
              const actionTs = Math.max(baseActionTs, (existing.fieldTimestamps?.note ?? 0) + 1);
              const discardedText =
                typeof conflict.discardedValue === 'string' ? conflict.discardedValue.trim() : '';
              let nextNote: string | undefined;
              if (resolution === 'restore') {
                nextNote = discardedText || undefined;
              } else {
                const currentText = existing.note?.trim() ?? '';
                if (!discardedText) nextNote = currentText || undefined;
                else if (!currentText) nextNote = discardedText;
                else if (currentText.includes(discardedText)) nextNote = currentText;
                else nextNote = `${currentText}\n\n${discardedText}`;
              }
              const clocks = stampBookmarkFieldsFromRecord(existing, ['note'], actionTs);
              await db.bookmarks.put({
                ...existing,
                note: nextNote,
                updatedAt: Math.max(existing.updatedAt, actionTs),
                ...clocks,
              });
            } else if (field === 'tags') {
              const actionTs = Math.max(baseActionTs, (existing.fieldTimestamps?.tags ?? 0) + 1);
              const candidateTags = extractConflictTags(conflict.discardedValue);
              const nextTags =
                resolution === 'restore' && Array.isArray(conflict.discardedValue)
                  ? normalizeTags(candidateTags, existing.tags, 8)
                  : normalizeTags([...existing.tags, ...candidateTags], existing.tags, 8);
              const clocks = stampBookmarkFieldsFromRecord(existing, ['tags'], actionTs);
              await db.bookmarks.put({
                ...existing,
                tags: nextTags,
                tagMeta: diffTagMeta(
                  existing.tags,
                  nextTags,
                  existing.tagMeta,
                  actionTs,
                  existing.updatedAt,
                ),
                updatedAt: Math.max(existing.updatedAt, actionTs),
                ...clocks,
              });
            } else if (field === 'readStatus' && typeof conflict.discardedValue === 'string') {
              const actionTs = Math.max(
                baseActionTs,
                (existing.fieldTimestamps?.readStatus ?? 0) + 1,
              );
              const clocks = stampBookmarkFieldsFromRecord(existing, ['readStatus'], actionTs);
              await db.bookmarks.put({
                ...existing,
                readStatus: conflict.discardedValue as ReadStatus,
                updatedAt: Math.max(existing.updatedAt, actionTs),
                ...clocks,
              });
            } else if (field === 'folderId' && typeof conflict.discardedValue === 'string') {
              const targetFolder = await db.folders.get(conflict.discardedValue);
              const resolvedFolderId = targetFolder ? targetFolder.id : 'inbox';
              const actionTs = Math.max(
                baseActionTs,
                (existing.fieldTimestamps?.folderId ?? 0) + 1,
              );
              const clocks = stampBookmarkFieldsFromRecord(existing, ['folderId'], actionTs);
              await db.bookmarks.put({
                ...existing,
                folderId: resolvedFolderId,
                updatedAt: Math.max(existing.updatedAt, actionTs),
                ...clocks,
              });
            } else if (field === 'starred' && typeof conflict.discardedValue === 'boolean') {
              const actionTs = Math.max(baseActionTs, (existing.fieldTimestamps?.starred ?? 0) + 1);
              const clocks = stampBookmarkFieldsFromRecord(existing, ['starred'], actionTs);
              await db.bookmarks.put({
                ...existing,
                starred: conflict.discardedValue,
                starredAt: conflict.discardedValue ? actionTs : undefined,
                updatedAt: Math.max(existing.updatedAt, actionTs),
                ...clocks,
              });
            } else if (field === 'deletedAt') {
              const actionTs = Math.max(
                baseActionTs,
                (existing.fieldTimestamps?.deletedAt ?? 0) + 1,
              );
              const nextDeletedAt =
                typeof conflict.discardedValue === 'number' ? conflict.discardedValue : undefined;
              const clocks = stampBookmarkFieldsFromRecord(existing, ['deletedAt'], actionTs);
              await db.bookmarks.put({
                ...existing,
                deletedAt: nextDeletedAt,
                quarantinedByTombstoneAt: nextDeletedAt
                  ? existing.quarantinedByTombstoneAt
                  : undefined,
                updatedAt: Math.max(existing.updatedAt, actionTs),
                ...clocks,
              });
            } else if (
              field === 'lifecycle' &&
              conflict.reason === 'remote-tombstone-vs-local-live' &&
              existing.quarantinedByTombstoneAt
            ) {
              const tomb = await db.tombstones.get(makeTombstoneId('bookmark', existing.id));
              const tDel = Math.max(existing.quarantinedByTombstoneAt, tomb?.deletedAt ?? 0);
              const actionTs = Math.max(baseActionTs, tDel + 1);
              const clocks = stampBookmarkFieldsFromRecord(existing, ['deletedAt'], actionTs);
              await db.bookmarks.put({
                ...existing,
                deletedAt: undefined,
                quarantinedByTombstoneAt: undefined,
                recreatedAt: Math.max(actionTs, existing.recreatedAt ?? 0),
                purgedBefore: Math.max(existing.purgedBefore ?? 0, tDel),
                updatedAt: Math.max(existing.updatedAt, actionTs),
                ...clocks,
              });
              const snap = await db.snapshots.get(existing.id);
              if (snap && snap.capturedAt <= tDel) {
                await db.snapshots.update(existing.id, {
                  capturedAt: Math.max(actionTs, existing.recreatedAt ?? 0),
                });
              }
              if (tomb) await db.tombstones.delete(tomb.id);
            }
          }
        } else if (conflict.entityType === 'folder') {
          const existing = await db.folders.get(conflict.entityId);
          if (existing) {
            const field = conflict.field as FolderFieldGroup;
            if (
              field === 'name' ||
              field === 'description' ||
              field === 'icon' ||
              field === 'color' ||
              field === 'order'
            ) {
              const actionTs = Math.max(baseActionTs, (existing.fieldTimestamps?.[field] ?? 0) + 1);
              const clocks = stampFolderFieldsFromRecord(existing, [field], actionTs);
              const next: FolderRecord = {
                ...existing,
                updatedAt: Math.max(existing.updatedAt ?? existing.createdAt, actionTs),
                ...clocks,
              };
              if (field === 'description') {
                const discardedText =
                  typeof conflict.discardedValue === 'string' ? conflict.discardedValue.trim() : '';
                if (resolution === 'append' && existing.description && discardedText) {
                  next.description = existing.description.includes(discardedText)
                    ? existing.description
                    : `${existing.description}\n${discardedText}`;
                } else {
                  next.description = discardedText || undefined;
                }
              } else if (
                field === 'name' &&
                !existing.isSystem &&
                typeof conflict.discardedValue === 'string'
              ) {
                const trimmed = conflict.discardedValue.trim();
                if (trimmed) next.name = trimmed;
              } else if (field === 'icon') {
                next.icon = conflict.discardedValue as FolderIconKey | undefined;
              } else if (field === 'color') {
                next.color =
                  typeof conflict.discardedValue === 'string' ? conflict.discardedValue : undefined;
              } else if (
                field === 'order' &&
                !existing.isSystem &&
                typeof conflict.discardedValue === 'number'
              ) {
                next.order = conflict.discardedValue;
              }
              await db.folders.put(next);
            }
          }
        }
      }

      const resolved: MergeConflictRecord = {
        id: conflict.id,
        entityType: conflict.entityType,
        entityId: conflict.entityId,
        field: conflict.field,
        reason: conflict.reason,
        status: 'resolved',
        resolution,
        keptUpdatedAt: conflict.keptUpdatedAt,
        discardedUpdatedAt: conflict.discardedUpdatedAt,
        detectedAt: conflict.detectedAt,
        resolvedAt: now,
        updatedAt: now,
      };
      await db.mergeConflicts.put(resolved);
      return resolved;
    },
  );
}
