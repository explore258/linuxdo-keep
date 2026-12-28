import Dexie, { type EntityTable } from 'dexie';
import {
  type AiQueueRecord,
  type BookmarkRecord,
  DEFAULT_FOLDERS,
  type FolderRecord,
  type SnapshotRecord,
} from '@/types';

export class VaultDatabase extends Dexie {
  bookmarks!: EntityTable<BookmarkRecord, 'id'>;
  snapshots!: EntityTable<SnapshotRecord, 'bookmarkId'>;
  folders!: EntityTable<FolderRecord, 'id'>;
  aiQueue!: EntityTable<AiQueueRecord, 'id'>;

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
