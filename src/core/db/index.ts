import Dexie, { type EntityTable } from 'dexie';
import type { NativeDiscourseBookmark } from '@/core/discourse/api';
import { notifyLocalSyncMutation } from '@/core/sync/mutation-signal';
import type { NativeCleanupCandidate, NativeCleanupGrant } from '@/core/sync/native-cleanup-state';
import { withTagNames } from '@/core/tags/normalize';
import {
  type AiQueueRecord,
  type AiReviewBatchRecord,
  type BookmarkMediaRecord,
  type BookmarkRecord,
  DEFAULT_FOLDERS,
  type FolderRecord,
  type MediaAssetRecord,
  type MergeConflictRecord,
  type SnapshotHistoryRecord,
  type SnapshotRecord,
  type TombstoneRecord,
} from '@/types';

export interface NativeTask {
  key: string;
  phase: 'scan' | 'preview' | 'write' | 'done' | 'delta';
  paths: string[];
  next?: string;
  head?: number;
  /** 保留未被本轮取消队列选中的前若干条非置顶书签 ID，防止取消顶条后丢失早停锚点触发全量重扫 */
  fallbackAnchors?: number[];
  anchor?: number;
  lastAudit?: number;
  scanned: number;
  nonPost: number;
  imported: number;
  existing: number;
  ignored: number;
  written: number;
  read?: boolean;
  estimated?: number;
  error?: string;
  finishedAt?: number;
  cleanupBatch?: { grantId: string; id: string };
  migrationTail?: boolean;
  historyAudit?: boolean;
}

// 老版原生书签把摘录写进 summary。本地规则同样可标为 done，不能仅凭状态认定是 AI。
function separateNativeText(b: BookmarkRecord): BookmarkRecord {
  if (b.excerpt !== undefined || (b.source !== 'native-import' && b.source !== 'native-sync'))
    return b;
  const text = b.summary || '';
  if (!text) return { ...b, excerpt: '' };
  if (text.length <= 160) {
    if (
      b.contentType !== 'other' ||
      b.timeliness === 'time-sensitive' ||
      b.extractedLinks?.length
    ) {
      return { ...b, excerpt: '' };
    }
    if (b.aiStatus === 'done') return { ...b, excerpt: '', summary: '', legacySummary: text };
  }
  return { ...b, excerpt: text, summary: '' };
}

export class VaultDatabase extends Dexie {
  bookmarks!: EntityTable<BookmarkRecord, 'id'>;
  snapshots!: EntityTable<SnapshotRecord, 'bookmarkId'>;
  folders!: EntityTable<FolderRecord, 'id'>;
  aiQueue!: EntityTable<AiQueueRecord, 'id'>;

  nativeTasks!: EntityTable<NativeTask, 'key'>;
  nativePages!: EntityTable<{ id: string; task: string; items: NativeDiscourseBookmark[] }, 'id'>;
  nativeIgnored!: EntityTable<{ id: string }, 'id'>;
  nativeCleanupGrant!: EntityTable<NativeCleanupGrant, 'key'>;
  nativeCleanupQueue!: EntityTable<NativeCleanupCandidate, 'key'>;
  tombstones!: EntityTable<TombstoneRecord, 'id'>;
  mergeConflicts!: EntityTable<MergeConflictRecord, 'id'>;
  snapshotHistory!: EntityTable<SnapshotHistoryRecord, 'bookmarkId'>;
  aiReviewBatches!: EntityTable<AiReviewBatchRecord, 'id'>;
  mediaAssets!: EntityTable<MediaAssetRecord, 'hash'>;
  bookmarkMedia!: EntityTable<BookmarkMediaRecord, 'id'>;

  constructor(dbName = 'dokeep_db') {
    super(dbName);
    this.version(1).stores({
      bookmarks:
        'id, topicId, folderId, *tags, aiStatus, readStatus, aliveStatus, createdAt, updatedAt',
      snapshots: 'bookmarkId, capturedAt',
      folders: 'id, &name, order',
      aiQueue: '++id, &bookmarkId, status, updatedAt',
    });
    this.version(2)
      .stores({
        bookmarks:
          'id, topicId, folderId, *tags, aiStatus, readStatus, aliveStatus, createdAt, updatedAt',
        snapshots: 'bookmarkId, capturedAt',
        folders: 'id, &name, order',
        aiQueue: '++id, &bookmarkId, status, updatedAt',
      })
      .upgrade((tx) =>
        tx
          .table('bookmarks')
          .toCollection()
          .modify((bookmark) => {
            if (bookmark.starred === undefined) {
              bookmark.starred = false;
            }
          }),
      );
    this.version(3).stores({
      nativeTasks: 'key',
      nativePages: 'id, task',
      nativeIgnored: 'id',
    });
    this.version(4).stores({
      tombstones: 'id, kind, targetId, deletedAt',
      mergeConflicts: 'id, entityType, entityId, [entityType+entityId], field, status, updatedAt',
    });
    // v5：仅新增本机上一版历史冷表（不升级/不重写既有收藏、分类或旧快照，升级不联网）
    this.version(5).stores({
      snapshotHistory: 'bookmarkId, archivedAt',
    });
    this.version(6).stores({
      nativeCleanupGrant: 'key',
      nativeCleanupQueue: 'key, batchId, state',
    });
    // v7：仅新增本机私有 AI 审核批次历史表（不迁移既有表，升级不联网，不入导出与云同步）
    this.version(7).stores({
      aiReviewBatches: 'id, createdAt, status',
    });
    // v8：仅新增离线图片内容寻址冷表与书签图片映射表（不迁移既有表，升级不联网）
    this.version(8).stores({
      mediaAssets: 'hash, createdAt, lastAccessedAt, sizeBytes',
      bookmarkMedia: 'id, bookmarkId, assetHash, [bookmarkId+normalizedUrl], createdAt',
    });
    // 读取历史记录时兼容对象标签，不升级库版本、不批量改写用户收藏。
    this.bookmarks.hook('reading', (record) =>
      record ? separateNativeText(withTagNames(record)) : record,
    );

    // 仅在主生产库挂载本地变更信号钩子，用于驱动 20 秒防抖自动云同步（拉取合并期间由 suppression 自动静默防回环）
    if (dbName === 'dokeep_db') {
      type HookableTable = {
        hook(eventName: 'creating' | 'updating' | 'deleting', subscriber: () => void): void;
      };
      const bindMutationHooks = (table: HookableTable, label: string) => {
        table.hook('creating', () => {
          notifyLocalSyncMutation(`${label}:create`);
        });
        table.hook('updating', () => {
          notifyLocalSyncMutation(`${label}:update`);
        });
        table.hook('deleting', () => {
          notifyLocalSyncMutation(`${label}:delete`);
        });
      };
      bindMutationHooks(this.bookmarks as unknown as HookableTable, 'bookmarks');
      bindMutationHooks(this.folders as unknown as HookableTable, 'folders');
      bindMutationHooks(this.tombstones as unknown as HookableTable, 'tombstones');
      bindMutationHooks(this.snapshots as unknown as HookableTable, 'snapshots');
      // mediaAssets 不挂载变更钩子，避免更新 lastAccessedAt 或 GC 触发无效云同步；
      // 仅 bookmarkMedia 的增删通知云同步信号。
      this.bookmarkMedia.hook('creating', () => {
        notifyLocalSyncMutation('media:change');
      });
      this.bookmarkMedia.hook('deleting', () => {
        notifyLocalSyncMutation('media:change');
      });
    }
  }
}

export function createVaultDb(dbName?: string): VaultDatabase {
  return new VaultDatabase(dbName);
}

export const vaultDb = createVaultDb();

export async function ensureDefaultFolders(db: VaultDatabase = vaultDb): Promise<void> {
  const count = await db.folders.count();
  if (count > 0) return;
  const now = Date.now();
  await db.folders.bulkPut(
    DEFAULT_FOLDERS.map((folder) => ({
      ...folder,
      createdAt: now,
    })),
  );
}
