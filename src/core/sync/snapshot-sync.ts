import { type VaultDatabase, vaultDb } from '@/core/db';
import { makeTombstoneId, stableHash } from '@/core/db/merge-meta';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  SNAPSHOT_LIMITS,
} from '@/core/db/snapshot-codec';
import type { BookmarkRecord, SnapshotRecord } from '@/types';
import { base64ToBytes, bytesToBase64 } from './exporter';

export interface SnapshotSyncBundleItem {
  bookmarkId: string;
  gzipBase64: string;
  rawCharCount: number;
  capturedAt: number;
  parserVersion?: number;
  structureGzipBase64?: string;
  structureRawChars?: number;
  structureVersion?: number;
  hasComplexStructure?: boolean;
  editedAt?: number;
  revision?: number;
}

export interface SnapshotSyncBundle {
  version: 1;
  exportedAt: number;
  digest: string;
  snapshots: SnapshotSyncBundleItem[];
}

export interface LocalSnapshotDigestResult {
  digest: string;
  count: number;
  totalBytes: number;
}

export interface MergeSnapshotBundleResult {
  imported: number;
  updated: number;
  skipped: number;
}

interface SnapshotDigestEntry {
  bookmarkId: string;
  capturedAt: number;
  revision?: number;
  rawCharCount: number;
  byteLength: number;
}

function isGzipBytes(bytes: unknown): bytes is Uint8Array {
  return (
    bytes instanceof Uint8Array &&
    bytes.byteLength >= 2 &&
    bytes.byteLength <= SNAPSHOT_LIMITS.maxCompressedMarkdownBytes &&
    bytes[0] === 0x1f &&
    bytes[1] === 0x8b
  );
}

function isValidLocalSnapshotRecord(snap: SnapshotRecord): boolean {
  if (!snap || typeof snap.bookmarkId !== 'string' || !snap.bookmarkId) return false;
  if (!isGzipBytes(snap.compressed)) return false;
  if (
    typeof snap.capturedAt !== 'number' ||
    !Number.isFinite(snap.capturedAt) ||
    snap.capturedAt <= 0
  ) {
    return false;
  }
  if (
    typeof snap.rawCharCount !== 'number' ||
    !Number.isFinite(snap.rawCharCount) ||
    snap.rawCharCount < 0
  ) {
    return false;
  }
  return true;
}

function computeDigestFromEntries(entries: readonly SnapshotDigestEntry[]): string {
  const sorted = [...entries].sort((a, b) =>
    a.bookmarkId < b.bookmarkId ? -1 : a.bookmarkId > b.bookmarkId ? 1 : 0,
  );
  if (sorted.length === 0) {
    return `v1:0:${stableHash('')}`;
  }
  const canonical = sorted
    .map(
      (item) =>
        `${item.bookmarkId}|${item.capturedAt}|${item.revision ?? 0}|${item.rawCharCount}|${item.byteLength}`,
    )
    .join('\n');
  return `v1:${sorted.length}:${stableHash(canonical)}`;
}

async function listEligibleLiveSnapshots(db: VaultDatabase): Promise<SnapshotRecord[]> {
  const [allBookmarks, allSnapshots] = await Promise.all([
    db.bookmarks.toArray(),
    db.snapshots.toArray(),
  ]);
  const liveIds = new Set<string>();
  for (const bookmark of allBookmarks) {
    if (!bookmark.deletedAt && !bookmark.quarantinedByTombstoneAt) {
      liveIds.add(bookmark.id);
    }
  }
  return allSnapshots
    .filter((snap) => liveIds.has(snap.bookmarkId) && isValidLocalSnapshotRecord(snap))
    .sort((a, b) => (a.bookmarkId < b.bookmarkId ? -1 : a.bookmarkId > b.bookmarkId ? 1 : 0));
}

function provesSupersedesDeletion(
  record: { recreatedAt?: number; purgedBefore?: number },
  deletedAt: number,
): boolean {
  return (
    typeof record.recreatedAt === 'number' &&
    record.recreatedAt > deletedAt &&
    typeof record.purgedBefore === 'number' &&
    record.purgedBefore >= deletedAt
  );
}

/** 判断传入快照是否明确新于本地已有快照：优先比较 revision，其次比较 capturedAt，绝不以旧盖新 */
function isIncomingSnapshotNewer(incoming: SnapshotRecord, existing: SnapshotRecord): boolean {
  const inRev =
    typeof incoming.revision === 'number' && Number.isInteger(incoming.revision)
      ? incoming.revision
      : undefined;
  const exRev =
    typeof existing.revision === 'number' && Number.isInteger(existing.revision)
      ? existing.revision
      : undefined;

  if (inRev !== undefined && exRev !== undefined) {
    if (inRev > exRev) return true;
    if (inRev < exRev) return false;
    return incoming.capturedAt > existing.capturedAt;
  }

  if (inRev !== undefined && exRev === undefined) {
    if (inRev > 1 && incoming.capturedAt >= existing.capturedAt) return true;
    return incoming.capturedAt > existing.capturedAt;
  }

  return incoming.capturedAt > existing.capturedAt;
}

/**
 * 基于本地活项快照的 (bookmarkId, capturedAt, revision, rawCharCount, compressed.byteLength)
 * 计算确定性摘要指纹，供自动云同步判断快照是否有变化（无变化时直接跳过上传）。
 */
export async function computeLocalSnapshotDigest(
  db: VaultDatabase = vaultDb,
): Promise<LocalSnapshotDigestResult> {
  const snapshots = await listEligibleLiveSnapshots(db);
  let totalBytes = 0;
  const entries: SnapshotDigestEntry[] = snapshots.map((snap) => {
    totalBytes += snap.compressed.byteLength + (snap.structureCompressed?.byteLength ?? 0);
    return {
      bookmarkId: snap.bookmarkId,
      capturedAt: snap.capturedAt,
      revision: snap.revision,
      rawCharCount: snap.rawCharCount,
      byteLength: snap.compressed.byteLength,
    };
  });
  return {
    digest: computeDigestFromEntries(entries),
    count: snapshots.length,
    totalBytes,
  };
}

/** 打包本地未删除且未隔离收藏的有效离线文字快照（自动跳过孤儿快照与损坏数据） */
export async function buildSnapshotSyncBundle(
  db: VaultDatabase = vaultDb,
): Promise<SnapshotSyncBundle> {
  const candidates = await listEligibleLiveSnapshots(db);
  const items: SnapshotSyncBundleItem[] = [];
  const digestEntries: SnapshotDigestEntry[] = [];

  for (const snap of candidates) {
    // 校验 gzip 流完整性，自动跳过损坏的本地快照数据
    try {
      await decompressTextWithLimit(snap.compressed, SNAPSHOT_LIMITS.maxLegacyMarkdownReadBytes);
    } catch {
      continue;
    }

    const item: SnapshotSyncBundleItem = {
      bookmarkId: snap.bookmarkId,
      gzipBase64: bytesToBase64(snap.compressed),
      rawCharCount: snap.rawCharCount,
      capturedAt: snap.capturedAt,
      ...(typeof snap.parserVersion === 'number' && Number.isInteger(snap.parserVersion)
        ? { parserVersion: snap.parserVersion }
        : {}),
      ...(typeof snap.editedAt === 'number' && Number.isFinite(snap.editedAt)
        ? { editedAt: snap.editedAt }
        : {}),
      ...(typeof snap.revision === 'number' && Number.isInteger(snap.revision)
        ? { revision: snap.revision }
        : {}),
    };

    if (snap.structureCompressed && snap.structureCompressed.byteLength > 0) {
      const validated = await decodeSnapshotStructure(snap.structureCompressed);
      if (validated.ok) {
        item.structureGzipBase64 = bytesToBase64(snap.structureCompressed);
        if (typeof snap.structureRawChars === 'number' && snap.structureRawChars > 0) {
          item.structureRawChars = snap.structureRawChars;
        }
        if (typeof snap.structureVersion === 'number' && Number.isInteger(snap.structureVersion)) {
          item.structureVersion = snap.structureVersion;
        }
        item.hasComplexStructure = true;
      }
    }

    items.push(item);
    digestEntries.push({
      bookmarkId: snap.bookmarkId,
      capturedAt: snap.capturedAt,
      revision: snap.revision,
      rawCharCount: snap.rawCharCount,
      byteLength: snap.compressed.byteLength,
    });
  }

  return {
    version: 1,
    exportedAt: Date.now(),
    digest: computeDigestFromEntries(digestEntries),
    snapshots: items,
  };
}

/**
 * 单事务安全合并伴生快照包：
 * - 仅对本地存在且未被墓碑/回收站隔离的书签导入快照
 * - 尊重 purgedBefore 删除边界，拒绝旧代快照回灌
 * - 本地已有快照时仅当远端 revision 更高或 capturedAt 严格更新才覆盖，绝不以旧盖新
 * - 同步修复热表 hasSnapshot / snapshotSizeBytes 一致性
 */
export async function mergeSnapshotSyncBundle(
  bundle: SnapshotSyncBundle,
  db: VaultDatabase = vaultDb,
): Promise<MergeSnapshotBundleResult> {
  if (!bundle || typeof bundle !== 'object' || !Array.isArray(bundle.snapshots)) {
    throw new Error('无效的快照同步数据包');
  }
  if (bundle.version !== 1) {
    throw new Error(`不支持的快照同步包版本: ${String(bundle.version)}`);
  }

  let imported = 0;
  let updated = 0;
  let skipped = 0;

  // 在进入 IndexedDB 读写事务前完成所有 Base64 解码、gzip 流式限额校验与结构白名单验证
  const prepared = new Map<string, SnapshotRecord>();
  for (const snap of bundle.snapshots) {
    if (
      !snap ||
      typeof snap.bookmarkId !== 'string' ||
      !snap.bookmarkId ||
      typeof snap.gzipBase64 !== 'string' ||
      snap.gzipBase64.length === 0 ||
      snap.gzipBase64.length > SNAPSHOT_LIMITS.maxBackupBase64Chars ||
      typeof snap.capturedAt !== 'number' ||
      !Number.isFinite(snap.capturedAt) ||
      snap.capturedAt <= 0
    ) {
      skipped++;
      continue;
    }

    let compressed: Uint8Array;
    try {
      compressed = base64ToBytes(snap.gzipBase64);
    } catch {
      skipped++;
      continue;
    }

    if (
      compressed.byteLength === 0 ||
      compressed.byteLength > SNAPSHOT_LIMITS.maxCompressedMarkdownBytes
    ) {
      skipped++;
      continue;
    }

    let decompressedMd: string;
    try {
      decompressedMd = await decompressTextWithLimit(compressed, SNAPSHOT_LIMITS.maxMarkdownBytes);
    } catch {
      skipped++;
      continue;
    }

    const record: SnapshotRecord = {
      bookmarkId: snap.bookmarkId,
      format: 'md-gzip',
      compressed,
      rawCharCount:
        typeof snap.rawCharCount === 'number' &&
        Number.isFinite(snap.rawCharCount) &&
        snap.rawCharCount > 0
          ? snap.rawCharCount
          : decompressedMd.length,
      capturedAt: snap.capturedAt,
      ...(typeof snap.parserVersion === 'number' && Number.isInteger(snap.parserVersion)
        ? { parserVersion: snap.parserVersion }
        : {}),
      ...(typeof snap.editedAt === 'number' && Number.isFinite(snap.editedAt)
        ? { editedAt: snap.editedAt }
        : {}),
      ...(typeof snap.revision === 'number' && Number.isInteger(snap.revision)
        ? { revision: snap.revision }
        : {}),
    };

    const declaresStructure =
      snap.hasComplexStructure === true ||
      (typeof snap.structureGzipBase64 === 'string' && snap.structureGzipBase64.length > 0);
    if (declaresStructure) {
      if (typeof snap.structureGzipBase64 !== 'string' || snap.structureGzipBase64.length === 0) {
        record.structureDegraded = true;
        record.structureDegradeReason = '同步包声明包含附加结构但数据缺失，已回退 Markdown 显示';
      } else if (snap.structureGzipBase64.length > SNAPSHOT_LIMITS.maxBackupBase64Chars) {
        record.structureDegraded = true;
        record.structureDegradeReason = '附加结构数据超出同步上限，已回退 Markdown 显示';
      } else {
        try {
          const structBytes = base64ToBytes(snap.structureGzipBase64);
          const validated = await decodeSnapshotStructure(structBytes);
          if (validated.ok) {
            record.structureCompressed = structBytes;
            record.structureRawChars =
              typeof snap.structureRawChars === 'number' && snap.structureRawChars > 0
                ? snap.structureRawChars
                : undefined;
            record.structureVersion =
              typeof snap.structureVersion === 'number' && Number.isInteger(snap.structureVersion)
                ? snap.structureVersion
                : 1;
            record.hasComplexStructure = true;
          } else {
            record.structureDegraded = true;
            record.structureDegradeReason = `附加结构不可读（${validated.detail}），已回退 Markdown 显示`;
          }
        } catch {
          record.structureDegraded = true;
          record.structureDegradeReason = '附加结构解码失败，已回退 Markdown 显示';
        }
      }
    }

    const prev = prepared.get(snap.bookmarkId);
    if (!prev) {
      prepared.set(snap.bookmarkId, record);
    } else if (isIncomingSnapshotNewer(record, prev)) {
      prepared.set(snap.bookmarkId, record);
      skipped++;
    } else {
      skipped++;
    }
  }

  if (prepared.size === 0) {
    return { imported, updated, skipped };
  }

  await db.transaction('rw', [db.bookmarks, db.snapshots, db.tombstones], async () => {
    const bookmarkUpdates: BookmarkRecord[] = [];

    for (const nextRecord of prepared.values()) {
      const localBookmark = await db.bookmarks.get(nextRecord.bookmarkId);
      if (!localBookmark) {
        skipped++;
        continue;
      }
      if (localBookmark.deletedAt || localBookmark.quarantinedByTombstoneAt) {
        skipped++;
        continue;
      }

      const tomb = await db.tombstones.get(makeTombstoneId('bookmark', nextRecord.bookmarkId));
      if (tomb && !provesSupersedesDeletion(localBookmark, tomb.deletedAt)) {
        skipped++;
        continue;
      }

      if (
        typeof localBookmark.purgedBefore === 'number' &&
        nextRecord.capturedAt <= localBookmark.purgedBefore
      ) {
        skipped++;
        continue;
      }

      const existingSnap = await db.snapshots.get(nextRecord.bookmarkId);
      if (!existingSnap) {
        await db.snapshots.put(nextRecord);
        imported++;
        if (
          !localBookmark.hasSnapshot ||
          localBookmark.snapshotSizeBytes !== nextRecord.compressed.byteLength
        ) {
          bookmarkUpdates.push({
            ...localBookmark,
            hasSnapshot: true,
            snapshotSizeBytes: nextRecord.compressed.byteLength,
          });
        }
      } else if (isIncomingSnapshotNewer(nextRecord, existingSnap)) {
        await db.snapshots.put(nextRecord);
        updated++;
        if (
          !localBookmark.hasSnapshot ||
          localBookmark.snapshotSizeBytes !== nextRecord.compressed.byteLength
        ) {
          bookmarkUpdates.push({
            ...localBookmark,
            hasSnapshot: true,
            snapshotSizeBytes: nextRecord.compressed.byteLength,
          });
        }
      } else {
        skipped++;
        if (
          existingSnap.compressed.byteLength > 0 &&
          (!localBookmark.hasSnapshot ||
            localBookmark.snapshotSizeBytes !== existingSnap.compressed.byteLength)
        ) {
          bookmarkUpdates.push({
            ...localBookmark,
            hasSnapshot: true,
            snapshotSizeBytes: existingSnap.compressed.byteLength,
          });
        }
      }
    }

    if (bookmarkUpdates.length > 0) {
      await db.bookmarks.bulkPut(bookmarkUpdates);
    }
  });

  return { imported, updated, skipped };
}
