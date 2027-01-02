import { type VaultDatabase, vaultDb } from '@/core/db';

export interface NativeCleanupGrant {
  key: 'current';
  id: string;
  origin: string;
  username: string;
  after: number;
}

export interface NativeCleanupTarget {
  nativeId: number;
  topicId: number;
  postNumber: number;
  type: 'Post' | 'Topic';
  targetId: number;
  createdAt: number;
  updatedAt: number;
}

export interface NativeCleanupCandidate extends NativeCleanupTarget {
  key: string;
  batchId: string;
  grantId: string;
  importedAt: number;
  state: 'staged' | 'ready';
  attempts: number;
}

export function matchesCleanupAccount(
  grant: NativeCleanupGrant | undefined,
  origin: string,
  username: string,
): grant is NativeCleanupGrant {
  return grant?.origin === origin && grant.username === username.trim().toLowerCase();
}

export async function resetNativeCleanup(
  db: VaultDatabase = vaultDb,
  grantId?: string,
): Promise<void> {
  await db.transaction('rw', [db.nativeCleanupGrant, db.nativeCleanupQueue], async () => {
    if (grantId && (await db.nativeCleanupGrant.get('current'))?.id !== grantId) return;
    await db.nativeCleanupGrant.clear();
    await db.nativeCleanupQueue.clear();
  });
}

export async function clearReadyNativeCleanupQueue(
  grantId: string,
  db: VaultDatabase = vaultDb,
): Promise<number> {
  return db.nativeCleanupQueue
    .where('state')
    .equals('ready')
    .filter((item) => item.grantId === grantId)
    .delete();
}
