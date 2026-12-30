import { atOrigin, needsSnapshot } from '@/core/sync/native-work';
import {
  cleanTagText,
  computeTagStats,
  normalizeTags,
  readTagNames,
  type TagStat,
} from '@/core/tags/normalize';
import type {
  AiStatus,
  AiSuggestion,
  AliveStatus,
  BookmarkRecord,
  FolderIconKey,
  FolderRecord,
  ReadStatus,
  StorageStats,
} from '@/types';
import { compressText, decompressText } from './compression';
import { ensureDefaultFolders, type VaultDatabase, vaultDb } from './index';

export function makeBookmarkId(topicId: number, postNumber: number): string {
  return `${topicId}:${postNumber}`;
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
}

export async function upsertBookmarkWithSnapshot(
  input: UpsertBookmarkInput,
  db: VaultDatabase = vaultDb,
): Promise<UpsertBookmarkResult> {
  await ensureDefaultFolders(db);

  const id = makeBookmarkId(input.topicId, input.postNumber);
  const discourseTags = readTagNames(input.discourseTags);
  const now = Date.now();
  let compressedSnapshot: Uint8Array | null = null;
  let rawCharCount = 0;

  if (input.snapshotMarkdown && input.snapshotMarkdown.trim().length > 0) {
    rawCharCount = input.snapshotMarkdown.length;
    compressedSnapshot = await compressText(input.snapshotMarkdown);
  }

  return db.transaction('rw', [db.bookmarks, db.snapshots, db.folders], async () => {
    const existing = await db.bookmarks.get(id);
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

    const record: BookmarkRecord = existing
      ? {
          ...existing,
          url: input.url,
          title: input.title || existing.title,
          author: input.author || existing.author,
          discourseCategory: input.discourseCategory || existing.discourseCategory,
          isPrivateMessage: existing.isPrivateMessage || input.isPrivateMessage,
          discourseTags: discourseTags.length > 0 ? discourseTags : existing.discourseTags,
          folderId:
            input.folderId ??
            (wasTrashed && existing.folderId === 'inbox' && inheritedFolderId
              ? inheritedFolderId
              : existing.folderId),
          deletedAt: undefined,
          postCreatedAt: input.postCreatedAt ?? existing.postCreatedAt,
          hasSnapshot: Boolean(compressedSnapshot) || existing.hasSnapshot,
          snapshotSizeBytes: snapshotBytes,
          updatedAt: now,
        }
      : {
          id,
          topicId: input.topicId,
          postNumber: input.postNumber,
          url: input.url,
          title: input.title,
          author: input.author,
          discourseCategory: input.discourseCategory,
          discourseTags,
          folderId: input.folderId ?? inheritedFolderId ?? 'inbox',
          tags: input.tags ?? [],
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
        };

    await db.bookmarks.put(record);

    if (compressedSnapshot) {
      await db.snapshots.put({
        bookmarkId: id,
        format: 'md-gzip',
        compressed: compressedSnapshot,
        rawCharCount,
        capturedAt: now,
      });
    }

    return { bookmark: record, duplicated, snapshotBytes };
  });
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
      createdAt: input.createdAt,
      updatedAt: now,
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
  },
  db: VaultDatabase = vaultDb,
): Promise<{ snapshotBytes: number } | null> {
  const cleaned = snapshotMarkdown.trim();
  if (!cleaned) return null;
  const compressed = await compressText(cleaned);
  const now = Date.now();

  return db.transaction('rw', [db.bookmarks, db.snapshots], async () => {
    const existing = await db.bookmarks.get(bookmarkId);
    if (!existing || existing.deletedAt || existing.hasSnapshot) return null;

    await db.snapshots.put({
      bookmarkId,
      format: 'md-gzip',
      compressed,
      rawCharCount: cleaned.length,
      capturedAt: now,
    });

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
    .modify({
      aliveStatus,
      snapshotBackfillFailed: true,
      lastCheckedAt: now,
      updatedAt: now,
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

/** 永久彻底删除单条收藏（级联删除快照与 AI 队列任务，返回是否源自原生书签供防复活记录） */
export async function deleteBookmark(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<{ wasNative: boolean }> {
  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.aiQueue, db.nativeIgnored],
    async () => {
      const existing = await db.bookmarks.get(bookmarkId);
      const wasNative = existing?.source === 'native-import' || existing?.source === 'native-sync';
      if (wasNative) await db.nativeIgnored.put({ id: bookmarkId });
      await db.bookmarks.delete(bookmarkId);
      await db.snapshots.delete(bookmarkId);
      await db.aiQueue.where('bookmarkId').equals(bookmarkId).delete();
      return { wasNative };
    },
  );
}

// 删除会同时取消队列任务，恢复收藏时不能继续显示为整理中。
function trashedBookmark(bookmark: BookmarkRecord, now: number): BookmarkRecord {
  const cancelled = bookmark.aiStatus === 'pending' || bookmark.aiStatus === 'processing';
  return {
    ...bookmark,
    deletedAt: now,
    updatedAt: now,
    aiStatus: cancelled ? 'skipped' : bookmark.aiStatus,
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

/** 批量永久删除：单事务彻底删除选中的收藏及其离线快照与 AI 队列 */
export async function permanentlyDeleteBookmarksBatch(
  bookmarkIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<TrashPurgeResult> {
  if (bookmarkIds.length === 0) {
    return { deletedCount: 0, freedSnapshotBytes: 0 };
  }
  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.aiQueue, db.nativeIgnored],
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
      await db.bookmarks.bulkDelete(ids);
      await db.snapshots.bulkDelete(ids);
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
      records.map((b) => ({ ...b, folderId: targetFolderId, updatedAt: now })),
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
        changed.push({ ...item, tags: nextTags, updatedAt: now });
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
    await db.bookmarks.bulkPut(records.map((b) => ({ ...b, readStatus, updatedAt: now })));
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
      })),
    );
    return records.length;
  });
}

/** 从回收站恢复单条收藏 */
export async function restoreBookmark(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<boolean> {
  const existing = await db.bookmarks.get(bookmarkId);
  if (!existing?.deletedAt) return false;
  await db.bookmarks.update(bookmarkId, { deletedAt: undefined, updatedAt: Date.now() });
  return true;
}

/** 批量恢复回收站中的收藏（单事务写入） */
export async function restoreBookmarksBatch(
  bookmarkIds?: string[],
  db: VaultDatabase = vaultDb,
): Promise<number> {
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const candidates = bookmarkIds
      ? (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
          Boolean(b?.deletedAt),
        )
      : await db.bookmarks.filter((b) => Boolean(b.deletedAt)).toArray();

    if (candidates.length === 0) return 0;
    await db.bookmarks.bulkPut(
      candidates.map((item) => ({ ...item, deletedAt: undefined, updatedAt: now })),
    );
    return candidates.length;
  });
}

export interface TrashPurgeResult {
  deletedCount: number;
  freedSnapshotBytes: number;
  deletedNativeIds?: string[];
}

/** 一键清空回收站（单事务彻底删除回收站内全部记录及离线快照） */
export async function emptyTrash(db: VaultDatabase = vaultDb): Promise<TrashPurgeResult> {
  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.aiQueue, db.nativeIgnored],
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
      await db.bookmarks.bulkDelete(ids);
      await db.snapshots.bulkDelete(ids);
      await db.aiQueue.where('bookmarkId').anyOf(ids).delete();
      return { deletedCount: ids.length, freedSnapshotBytes, deletedNativeIds };
    },
  );
}

/** 按保留天数自动清理已过期的回收站条目（retentionDays <= 0 时跳过） */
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
    [db.bookmarks, db.snapshots, db.aiQueue, db.nativeIgnored],
    async () => {
      const expired = await db.bookmarks
        .filter((b) => typeof b.deletedAt === 'number' && b.deletedAt <= cutoff)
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
      await db.bookmarks.bulkDelete(ids);
      await db.snapshots.bulkDelete(ids);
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

export async function updateBookmarkReadStatus(
  bookmarkId: string,
  readStatus: ReadStatus,
  db: VaultDatabase = vaultDb,
): Promise<void> {
  await db.bookmarks.update(bookmarkId, { readStatus, updatedAt: Date.now() });
}

/** 保存或清空单条收藏的个人批注（纯热表增量更新，不触碰冷表快照） */
export async function updateBookmarkNote(
  bookmarkId: string,
  note: string,
  db: VaultDatabase = vaultDb,
): Promise<string | undefined> {
  const normalized = note.trim() ? note.trim() : undefined;
  await db.bookmarks.update(bookmarkId, {
    note: normalized,
    updatedAt: Date.now(),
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
        changed.push({ ...item, readStatus: 'read', updatedAt: now });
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
      await db.bookmarks.update(bookmarkId, { tags: nextTags, updatedAt: Date.now() });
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
      changed.push({ ...item, tags: deduped, updatedAt: now });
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
        changed.push({ ...item, tags: nextTags, updatedAt: now });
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
  const existing = await db.bookmarks.get(bookmarkId);
  if (!existing) return false;
  const nextStarred = !existing.starred;
  const now = Date.now();
  await db.bookmarks.update(bookmarkId, {
    starred: nextStarred,
    starredAt: nextStarred ? now : undefined,
    updatedAt: now,
  });
  return nextStarred;
}

export async function updateBookmarkAliveStatus(
  bookmarkId: string,
  aliveStatus: AliveStatus,
  db: VaultDatabase = vaultDb,
): Promise<void> {
  const now = Date.now();
  await db.bookmarks.update(bookmarkId, {
    aliveStatus,
    lastCheckedAt: now,
    updatedAt: now,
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
  return db.transaction('rw', [db.folders], async () => {
    const existing = await db.folders.get(folderId);
    if (!existing) {
      throw new Error('分类不存在');
    }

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
    }

    const nextDescription =
      patch.description !== undefined
        ? patch.description.trim() || undefined
        : existing.description;

    const updated: FolderRecord = {
      ...existing,
      name: nextName,
      description: nextDescription,
      icon: patch.icon !== undefined ? patch.icon : existing.icon,
      updatedAt: now,
    };
    await db.folders.put(updated);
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
      const next: FolderRecord = { ...folder, order: index, updatedAt: now };
      changed.push(next);
      return next;
    });

    if (changed.length > 0) {
      await db.folders.bulkPut(changed);
    }
    return result;
  });
}

/** 合并分类或删除并迁移到指定分类（单事务迁移所有含回收站内的帖子，并删除源分类） */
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
  return db.transaction('rw', [db.folders, db.bookmarks], async () => {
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
        })),
      );
    }
    await db.folders.delete(sourceFolderId);
    return {
      movedBookmarks: affected.length,
      sourceName: source.name,
      targetName: target.name,
    };
  });
}

export async function deleteFolder(
  folderId: string,
  db: VaultDatabase = vaultDb,
  targetFolderId = 'inbox',
): Promise<void> {
  await mergeOrDeleteFolder(folderId, targetFolderId, db);
}

/** 清理空分类（仅删除非系统且全库含回收站均无帖子的分类，单事务执行） */
export async function deleteEmptyFolders(
  folderIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<{ deletedCount: number; deletedIds: string[] }> {
  if (folderIds.length === 0) return { deletedCount: 0, deletedIds: [] };
  await ensureDefaultFolders(db);
  return db.transaction('rw', [db.folders, db.bookmarks], async () => {
    const idSet = new Set(folderIds.filter((id) => id !== 'inbox'));
    if (idSet.size === 0) return { deletedCount: 0, deletedIds: [] };

    const [folders, bookmarks] = await Promise.all([db.folders.toArray(), db.bookmarks.toArray()]);
    const nonEmptyFolderIds = new Set(bookmarks.map((b) => b.folderId));

    const toDelete = folders
      .filter((f) => !f.isSystem && idSet.has(f.id) && !nonEmptyFolderIds.has(f.id))
      .map((f) => f.id);

    if (toDelete.length > 0) {
      await db.folders.bulkDelete(toDelete);
    }
    return { deletedCount: toDelete.length, deletedIds: toDelete };
  });
}

export function withAiSuggestion(
  bookmark: BookmarkRecord,
  suggestion: AiSuggestion,
  targetFolderId: string,
  finalTags: string[],
): BookmarkRecord {
  return {
    ...bookmark,
    folderId: targetFolderId,
    tags: finalTags,
    summary: suggestion.summary || bookmark.summary,
    contentType: suggestion.contentType,
    timeliness: suggestion.timeliness,
    extractedLinks: suggestion.extractedLinks,
    aiStatus: 'done',
    aiSuggestion: undefined,
    aiError: undefined,
    updatedAt: Date.now(),
  };
}

export async function applyAiSuggestionToBookmark(
  bookmarkId: string,
  suggestion: AiSuggestion,
  options: { allowCreateFolder: boolean; overrideFolderId?: string; overrideTags?: string[] },
  db: VaultDatabase = vaultDb,
): Promise<BookmarkRecord | null> {
  await ensureDefaultFolders(db);
  const [bookmark, allBookmarks] = await Promise.all([
    db.bookmarks.get(bookmarkId),
    db.bookmarks.toArray(),
  ]);
  if (!bookmark) return null;

  let targetFolderId = options.overrideFolderId;
  if (!targetFolderId) {
    const folders = await db.folders.toArray();
    const matched = folders.find(
      (f) => f.name.trim().toLowerCase() === suggestion.folderName.trim().toLowerCase(),
    );
    if (matched) {
      targetFolderId = matched.id;
    } else if (options.allowCreateFolder) {
      const created = await createFolder(suggestion.folderName, '由 AI 建议并经用户确认创建', db);
      targetFolderId = created.id;
    } else {
      targetFolderId = bookmark.folderId || 'inbox';
    }
  }

  const existingTags = computeTagStats(allBookmarks.filter((b) => !b.deletedAt)).map((s) => s.tag);
  const finalTags = normalizeTags(options.overrideTags ?? suggestion.tags, existingTags, 8);

  const updated = withAiSuggestion(bookmark, suggestion, targetFolderId, finalTags);
  await db.bookmarks.put(updated);
  return updated;
}

export interface BatchApproveResult {
  appliedCount: number;
  skippedCount: number;
  createdFolders: string[];
}

/** 批量采纳待审核 AI 建议（单次事务落库，自动去重新建分类并执行标签归一化） */
export async function applyAiSuggestionsBatch(
  bookmarkIds: string[],
  options: {
    allowCreateFolder: boolean;
    onlyExistingFolders?: boolean;
    folderOverrides?: Record<string, string>;
  },
  db: VaultDatabase = vaultDb,
): Promise<BatchApproveResult> {
  await ensureDefaultFolders(db);
  if (bookmarkIds.length === 0) {
    return { appliedCount: 0, skippedCount: 0, createdFolders: [] };
  }

  const now = Date.now();
  return db.transaction('rw', [db.folders, db.bookmarks], async () => {
    const [folders, allBookmarks] = await Promise.all([
      db.folders.toArray(),
      db.bookmarks.toArray(),
    ]);

    const folderByLower = new Map<string, FolderRecord>();
    let maxOrder = 0;
    for (const f of folders) {
      folderByLower.set(f.name.trim().toLowerCase(), f);
      if (f.order > maxOrder) maxOrder = f.order;
    }

    const bookmarkMap = new Map(allBookmarks.map((b) => [b.id, b]));
    const canonicalTags = computeTagStats(allBookmarks.filter((b) => !b.deletedAt)).map(
      (s) => s.tag,
    );
    const createdFolders: FolderRecord[] = [];
    const changedBookmarks: BookmarkRecord[] = [];
    let skippedCount = 0;

    for (const id of bookmarkIds) {
      const bookmark = bookmarkMap.get(id);
      const suggestion = bookmark?.aiSuggestion;
      if (bookmark?.deletedAt || bookmark?.aiStatus !== 'review' || !suggestion) {
        skippedCount++;
        continue;
      }

      const overrideFolderId = options.folderOverrides?.[id];
      let targetFolderId = overrideFolderId;

      if (!targetFolderId) {
        const key = suggestion.folderName.trim().toLowerCase();
        const matched = folderByLower.get(key);
        if (matched) {
          targetFolderId = matched.id;
        } else if (options.onlyExistingFolders) {
          skippedCount++;
          continue;
        } else if (options.allowCreateFolder && suggestion.folderName.trim()) {
          maxOrder += 1;
          const created: FolderRecord = {
            id: `folder_${crypto.randomUUID().slice(0, 8)}`,
            name: suggestion.folderName.trim(),
            description: '由 AI 建议并经用户批量确认创建',
            order: maxOrder,
            createdAt: now,
          };
          folderByLower.set(key, created);
          createdFolders.push(created);
          targetFolderId = created.id;
        } else {
          targetFolderId = bookmark.folderId || 'inbox';
        }
      }

      const finalTags = normalizeTags(suggestion.tags, canonicalTags, 8);
      for (const t of finalTags) {
        canonicalTags.push(t);
      }

      changedBookmarks.push({
        ...bookmark,
        folderId: targetFolderId,
        tags: finalTags,
        summary: suggestion.summary || bookmark.summary,
        contentType: suggestion.contentType,
        timeliness: suggestion.timeliness,
        extractedLinks: suggestion.extractedLinks,
        aiStatus: 'done',
        aiSuggestion: undefined,
        aiError: undefined,
        updatedAt: now,
      });
    }

    if (createdFolders.length > 0) {
      await db.folders.bulkPut(createdFolders);
    }
    if (changedBookmarks.length > 0) {
      await db.bookmarks.bulkPut(changedBookmarks);
    }

    return {
      appliedCount: changedBookmarks.length,
      skippedCount,
      createdFolders: createdFolders.map((f) => f.name),
    };
  });
}

/** 批量忽略待审核 AI 建议（单次事务落库） */
export async function dismissAiSuggestionsBatch(
  bookmarkIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<number> {
  if (bookmarkIds.length === 0) return 0;
  const now = Date.now();
  return db.transaction('rw', [db.bookmarks], async () => {
    const records = (await db.bookmarks.bulkGet(bookmarkIds)).filter((b): b is BookmarkRecord =>
      Boolean(b && b.aiStatus === 'review'),
    );
    if (records.length === 0) return 0;
    await db.bookmarks.bulkPut(
      records.map((b) => ({
        ...b,
        aiStatus: 'skipped' as const,
        aiDismissed: true,
        aiSuggestion: undefined,
        updatedAt: now,
      })),
    );
    return records.length;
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
  for (const b of bookmarks) {
    if (detailed) estimatedHotBytes += JSON.stringify(b).length;
    if (b.hasSnapshot) {
      snapshotCount++;
      snapshotCompressedBytes += b.snapshotSizeBytes;
    }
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
  const [bookmarks, snapshots] = await Promise.all([
    records ?? db.bookmarks.toArray(),
    db.snapshots.toArray(),
  ]);
  const stats = summarizeBookmarks(bookmarks, true);
  stats.snapshotCount = snapshots.length;
  stats.snapshotCompressedBytes = 0;
  for (const snap of snapshots) {
    stats.snapshotCompressedBytes += snap.compressed.byteLength;
    stats.snapshotRawChars += snap.rawCharCount;
  }
  return stats;
}

export async function clearAllSnapshots(db: VaultDatabase = vaultDb): Promise<number> {
  return db.transaction('rw', [db.snapshots, db.bookmarks], async () => {
    const count = await db.snapshots.count();
    await db.snapshots.clear();
    await db.bookmarks.toCollection().modify({
      hasSnapshot: false,
      snapshotSizeBytes: 0,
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
      })),
    );
    return targets.length;
  });
}
