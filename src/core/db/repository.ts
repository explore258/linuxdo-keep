import type {
  AiStatus,
  AiSuggestion,
  AliveStatus,
  BookmarkRecord,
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
  aiStatus?: AiStatus;
  starred?: boolean;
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
  const now = Date.now();
  let compressedSnapshot: Uint8Array | null = null;
  let rawCharCount = 0;

  if (input.snapshotMarkdown && input.snapshotMarkdown.trim().length > 0) {
    rawCharCount = input.snapshotMarkdown.length;
    compressedSnapshot = await compressText(input.snapshotMarkdown);
  }

  return db.transaction('rw', [db.bookmarks, db.snapshots], async () => {
    const existing = await db.bookmarks.get(id);
    const duplicated = Boolean(existing);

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
          discourseTags:
            input.discourseTags.length > 0 ? input.discourseTags : existing.discourseTags,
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
          discourseTags: input.discourseTags,
          folderId: input.folderId ?? 'inbox',
          tags: input.tags ?? [],
          summary: input.summary ?? '',
          contentType: 'other',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: input.aiStatus ?? 'pending',
          readStatus: 'unread',
          aliveStatus: 'alive',
          starred: input.starred ?? false,
          starredAt: input.starred ? now : undefined,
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

export async function deleteBookmark(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<void> {
  await db.transaction('rw', [db.bookmarks, db.snapshots, db.aiQueue], async () => {
    await db.bookmarks.delete(bookmarkId);
    await db.snapshots.delete(bookmarkId);
    await db.aiQueue.where('bookmarkId').equals(bookmarkId).delete();
  });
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
  const folder: FolderRecord = {
    id: `folder_${crypto.randomUUID().slice(0, 8)}`,
    name: trimmed,
    description: description.trim() || undefined,
    order: maxOrder + 1,
    createdAt: Date.now(),
  };
  await db.folders.put(folder);
  return folder;
}

export async function deleteFolder(folderId: string, db: VaultDatabase = vaultDb): Promise<void> {
  if (folderId === 'inbox') {
    throw new Error('系统默认“待整理”分类不可删除');
  }
  await db.transaction('rw', [db.folders, db.bookmarks], async () => {
    await db.bookmarks
      .where('folderId')
      .equals(folderId)
      .modify({ folderId: 'inbox', updatedAt: Date.now() });
    await db.folders.delete(folderId);
  });
}

export async function applyAiSuggestionToBookmark(
  bookmarkId: string,
  suggestion: AiSuggestion,
  options: { allowCreateFolder: boolean; overrideFolderId?: string; overrideTags?: string[] },
  db: VaultDatabase = vaultDb,
): Promise<BookmarkRecord | null> {
  await ensureDefaultFolders(db);
  const bookmark = await db.bookmarks.get(bookmarkId);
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

  const finalTags = Array.from(
    new Set((options.overrideTags ?? suggestion.tags).map((t) => t.trim()).filter(Boolean)),
  ).slice(0, 8);

  const updated: BookmarkRecord = {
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

  await db.bookmarks.put(updated);
  return updated;
}

export async function getStorageStats(db: VaultDatabase = vaultDb): Promise<StorageStats> {
  const [bookmarks, snapshots] = await Promise.all([
    db.bookmarks.toArray(),
    db.snapshots.toArray(),
  ]);

  let snapshotCompressedBytes = 0;
  let snapshotRawChars = 0;
  for (const snap of snapshots) {
    snapshotCompressedBytes += snap.compressed.byteLength;
    snapshotRawChars += snap.rawCharCount;
  }

  let estimatedHotBytes = 0;
  let pendingAiCount = 0;
  let reviewAiCount = 0;
  let starredCount = 0;
  for (const b of bookmarks) {
    estimatedHotBytes += JSON.stringify(b).length;
    if (b.aiStatus === 'pending' || b.aiStatus === 'processing') pendingAiCount++;
    if (b.aiStatus === 'review') reviewAiCount++;
    if (b.starred) starredCount++;
  }

  return {
    bookmarkCount: bookmarks.length,
    snapshotCount: snapshots.length,
    snapshotCompressedBytes,
    snapshotRawChars,
    estimatedHotBytes,
    pendingAiCount,
    reviewAiCount,
    starredCount,
  };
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
  const savedSet = new Set(existing.map((b) => b.postNumber));
  const result: Record<number, boolean> = {};
  for (const pn of postNumbers) {
    result[pn] = savedSet.has(pn);
  }
  return result;
}
