import { type VaultDatabase, vaultDb } from '@/core/db';
import type { BookmarkMediaRecord, MediaAssetRecord, MediaMimeType } from '@/types';
import { makeBookmarkMediaId } from './hash';

export interface SaveArchivedMediaParams {
  bookmarkId: string;
  originalUrl: string;
  normalizedUrl: string;
  fallbackNormalizedUrl?: string;
  order: number;
  assetHash: string;
  mimeType: MediaMimeType;
  bytes: Uint8Array;
  originalSizeBytes: number;
  width: number;
  height: number;
  animated?: boolean;
}

export interface BookmarkMediaEntry {
  mapping: BookmarkMediaRecord;
  asset: MediaAssetRecord;
}

export interface MediaConsumerItem {
  bookmarkId: string;
  topicId: number;
  postNumber: number;
  title: string;
  imageCount: number;
  totalBytes: number;
}

export interface MediaStorageStats {
  mediaAssetCount: number;
  mediaMappingCount: number;
  mediaTotalBytes: number;
  mediaOriginalTotalBytes: number;
}

/** 在当前事务内重新计算并刷新热表 bookmarks 的 archivedImageCount 与 archivedImageBytes */
export async function recomputeBookmarkMediaStatsInTx(
  bookmarkId: string,
  db: VaultDatabase,
): Promise<{ count: number; totalBytes: number }> {
  const rows = await db.bookmarkMedia.where('bookmarkId').equals(bookmarkId).toArray();
  const savedHashes = new Set<string>();
  for (const row of rows) {
    if (row.status === 'saved' && row.assetHash) {
      savedHashes.add(row.assetHash);
    }
  }

  let totalBytes = 0;
  if (savedHashes.size > 0) {
    const assets = await db.mediaAssets.bulkGet([...savedHashes]);
    for (const asset of assets) {
      if (asset) totalBytes += asset.sizeBytes;
    }
  }

  const count = savedHashes.size;
  const bookmark = await db.bookmarks.get(bookmarkId);
  if (bookmark) {
    await db.bookmarks.update(bookmarkId, {
      archivedImageCount: count,
      archivedImageBytes: totalBytes,
    });
  }
  return { count, totalBytes };
}

/**
 * 单事务写入 mediaAssets（若 hash 已存在则复用并刷新 lastAccessedAt）+ bookmarkMedia，
 * 若提供 fallbackNormalizedUrl（缩略图别名），同时建立指向同一资产哈希的轻索引。
 */
export async function saveArchivedMediaForBookmark(
  params: SaveArchivedMediaParams,
  db: VaultDatabase = vaultDb,
): Promise<{ reusedAsset: boolean; asset: MediaAssetRecord; mapping: BookmarkMediaRecord }> {
  const now = Date.now();
  return db.transaction('rw', [db.mediaAssets, db.bookmarkMedia, db.bookmarks], async () => {
    const existingAsset = await db.mediaAssets.get(params.assetHash);
    let asset: MediaAssetRecord;
    let reusedAsset = false;

    if (existingAsset) {
      reusedAsset = true;
      asset = { ...existingAsset, lastAccessedAt: now };
      await db.mediaAssets.update(params.assetHash, { lastAccessedAt: now });
    } else {
      asset = {
        hash: params.assetHash,
        mimeType: params.mimeType,
        bytes: params.bytes,
        sizeBytes: params.bytes.byteLength,
        originalSizeBytes: params.originalSizeBytes,
        width: params.width,
        height: params.height,
        ...(params.animated ? { animated: true } : {}),
        createdAt: now,
        lastAccessedAt: now,
      };
      await db.mediaAssets.put(asset);
    }

    const primaryId = makeBookmarkMediaId(params.bookmarkId, params.normalizedUrl);
    const prevPrimary = await db.bookmarkMedia.get(primaryId);
    const mapping: BookmarkMediaRecord = {
      id: primaryId,
      bookmarkId: params.bookmarkId,
      originalUrl: params.originalUrl,
      normalizedUrl: params.normalizedUrl,
      assetHash: params.assetHash,
      order: params.order,
      status: 'saved',
      createdAt: prevPrimary?.createdAt ?? now,
      updatedAt: now,
    };
    await db.bookmarkMedia.put(mapping);

    if (params.fallbackNormalizedUrl && params.fallbackNormalizedUrl !== params.normalizedUrl) {
      const aliasId = makeBookmarkMediaId(params.bookmarkId, params.fallbackNormalizedUrl);
      const prevAlias = await db.bookmarkMedia.get(aliasId);
      const aliasMapping: BookmarkMediaRecord = {
        id: aliasId,
        bookmarkId: params.bookmarkId,
        originalUrl: params.originalUrl,
        normalizedUrl: params.fallbackNormalizedUrl,
        assetHash: params.assetHash,
        order: params.order,
        status: 'saved',
        createdAt: prevAlias?.createdAt ?? now,
        updatedAt: now,
      };
      await db.bookmarkMedia.put(aliasMapping);
    }

    await recomputeBookmarkMediaStatsInTx(params.bookmarkId, db);
    return { reusedAsset, asset, mapping };
  });
}

/** 记录单图抓取失败状态（供 UI 展示与后续手动重试） */
export async function recordFailedMediaForBookmark(
  params: {
    bookmarkId: string;
    originalUrl: string;
    normalizedUrl: string;
    order: number;
    error: string;
  },
  db: VaultDatabase = vaultDb,
): Promise<void> {
  const now = Date.now();
  const id = makeBookmarkMediaId(params.bookmarkId, params.normalizedUrl);
  const existing = await db.bookmarkMedia.get(id);
  // 若已成功保存则绝不被失败状态覆盖
  if (existing?.status === 'saved') return;
  await db.bookmarkMedia.put({
    id,
    bookmarkId: params.bookmarkId,
    originalUrl: params.originalUrl,
    normalizedUrl: params.normalizedUrl,
    assetHash: '',
    order: params.order,
    status: 'failed',
    error: params.error,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

/** 拉取单条收藏全部已留档映射及对应资产（key 为 normalizedUrl） */
export async function getBookmarkMediaMap(
  bookmarkId: string,
  db: VaultDatabase = vaultDb,
): Promise<Map<string, BookmarkMediaEntry>> {
  return getBookmarksMediaMap([bookmarkId], db);
}

/** 一次性拉取多条收藏（如连读模式）全部已留档映射及对应资产，并刷新 lastAccessedAt */
export async function getBookmarksMediaMap(
  bookmarkIds: string[],
  db: VaultDatabase = vaultDb,
): Promise<Map<string, BookmarkMediaEntry>> {
  const result = new Map<string, BookmarkMediaEntry>();
  const uniqueIds = Array.from(new Set(bookmarkIds.filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  const mappings = await db.bookmarkMedia.where('bookmarkId').anyOf(uniqueIds).toArray();
  const savedMappings = mappings.filter((m) => m.status === 'saved' && m.assetHash);
  if (savedMappings.length === 0) return result;

  const hashes = Array.from(new Set(savedMappings.map((m) => m.assetHash)));
  const assets = await db.mediaAssets.bulkGet(hashes);
  const assetByHash = new Map<string, MediaAssetRecord>();
  const now = Date.now();
  for (const asset of assets) {
    if (!asset) continue;
    assetByHash.set(asset.hash, asset);
  }

  for (const mapping of savedMappings) {
    const asset = assetByHash.get(mapping.assetHash);
    if (!asset) continue;
    result.set(mapping.normalizedUrl, { mapping, asset });
  }

  // 轻量刷新 lastAccessedAt（mediaAssets 未挂变更钩子，不会触发云同步）
  if (assetByHash.size > 0) {
    await db.mediaAssets
      .where('hash')
      .anyOf([...assetByHash.keys()])
      .modify({ lastAccessedAt: now })
      .catch(() => undefined);
  }

  return result;
}

/** 在当前事务内清理指定书签的媒体映射及引用归零的孤儿资产 */
export async function removeMediaForBookmarksInTx(
  bookmarkIds: readonly string[],
  db: VaultDatabase,
  normalizedUrl?: string,
  options?: { hardDelete?: boolean },
): Promise<{ removedMappings: number; freedAssets: number; freedBytes: number }> {
  const uniqueIds = Array.from(new Set(bookmarkIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { removedMappings: 0, freedAssets: 0, freedBytes: 0 };
  }

  let toRemove: BookmarkMediaRecord[];
  if (normalizedUrl && uniqueIds.length === 1) {
    const targetBookmarkId = uniqueIds[0]!;
    const rows = await db.bookmarkMedia
      .where('[bookmarkId+normalizedUrl]')
      .equals([targetBookmarkId, normalizedUrl])
      .toArray();
    // 若同时存在指向同一 assetHash 的别名行，一并处理确保彻底释放
    const targetHashes = new Set(rows.map((r) => r.assetHash).filter(Boolean));
    if (targetHashes.size > 0) {
      const allForBookmark = await db.bookmarkMedia
        .where('bookmarkId')
        .equals(targetBookmarkId)
        .toArray();
      toRemove = allForBookmark.filter(
        (r) => r.normalizedUrl === normalizedUrl || targetHashes.has(r.assetHash),
      );
    } else {
      toRemove = rows;
    }
  } else {
    toRemove = await db.bookmarkMedia.where('bookmarkId').anyOf(uniqueIds).toArray();
  }

  if (toRemove.length === 0) {
    return { removedMappings: 0, freedAssets: 0, freedBytes: 0 };
  }

  const candidateHashes = new Set(toRemove.map((r) => r.assetHash).filter(Boolean));
  const targetIds = toRemove.map((r) => r.id);

  if (options?.hardDelete) {
    await db.bookmarkMedia.bulkDelete(targetIds);
  } else {
    // 用户主动释放单帖/单图时写入 removed 墓碑行并清空 assetHash（防止多端同步复活）
    const now = Date.now();
    const tombstones: BookmarkMediaRecord[] = [];
    let removedCount = 0;
    for (const row of toRemove) {
      if (row.status === 'removed' && !row.assetHash) continue;
      removedCount += 1;
      tombstones.push({
        ...row,
        status: 'removed',
        assetHash: '',
        error: undefined,
        updatedAt: Math.max(now, row.updatedAt + 1),
      });
    }
    if (tombstones.length > 0) {
      await db.bookmarkMedia.bulkPut(tombstones);
    }
    if (removedCount === 0 && candidateHashes.size === 0) {
      return { removedMappings: 0, freedAssets: 0, freedBytes: 0 };
    }
  }

  let freedAssets = 0;
  let freedBytes = 0;
  for (const hash of candidateHashes) {
    const remaining = await db.bookmarkMedia.where('assetHash').equals(hash).count();
    if (remaining === 0) {
      const asset = await db.mediaAssets.get(hash);
      if (asset) {
        await db.mediaAssets.delete(hash);
        freedAssets += 1;
        freedBytes += asset.sizeBytes;
      }
    }
  }

  for (const bookmarkId of uniqueIds) {
    await recomputeBookmarkMediaStatsInTx(bookmarkId, db);
  }

  return {
    removedMappings: options?.hardDelete
      ? targetIds.length
      : toRemove.filter((r) => r.status !== 'removed' || Boolean(r.assetHash)).length,
    freedAssets,
    freedBytes,
  };
}

/**
 * 移除指定收藏的图片留档（若传 normalizedUrl 仅移除单图，否则移除该收藏全部图片）。
 * - 默认写入 status='removed' 墓碑行（用于跨设备同步防复活），引用计数归零时同步删除 mediaAssets；
 * - 永久删除书签时传 hardDelete=true 物理删除映射行。
 */
export async function removeMediaForBookmark(
  bookmarkId: string,
  normalizedUrl?: string,
  db: VaultDatabase = vaultDb,
  options?: { hardDelete?: boolean },
): Promise<{ removedMappings: number; freedAssets: number; freedBytes: number }> {
  return db.transaction('rw', [db.bookmarkMedia, db.mediaAssets, db.bookmarks], async () => {
    return removeMediaForBookmarksInTx([bookmarkId], db, normalizedUrl, options);
  });
}

/** 清空全部离线图片留档（保留全部收藏、文字快照、批注与 AI 摘要） */
export async function clearAllArchivedMedia(
  db: VaultDatabase = vaultDb,
): Promise<{ freedAssets: number; freedBytes: number }> {
  return db.transaction('rw', [db.mediaAssets, db.bookmarkMedia, db.bookmarks], async () => {
    const assets = await db.mediaAssets.toArray();
    const freedAssets = assets.length;
    const freedBytes = assets.reduce((sum, a) => sum + a.sizeBytes, 0);
    await db.bookmarkMedia.clear();
    await db.mediaAssets.clear();
    await db.bookmarks.toCollection().modify((row) => {
      if (row.archivedImageCount || row.archivedImageBytes) {
        row.archivedImageCount = 0;
        row.archivedImageBytes = 0;
      }
    });
    return { freedAssets, freedBytes };
  });
}

/**
 * 扫描并清理两类孤儿：
 * 1) 指向已永久删除书签的 bookmarkMedia 行（严格保留回收站 deletedAt != null 书签的映射！）
 * 2) 无任何 bookmarkMedia 引用的 mediaAssets 资产
 */
export async function gcOrphanMediaAssets(
  db: VaultDatabase = vaultDb,
): Promise<{ removedMappings: number; removedAssets: number; freedBytes: number }> {
  return db.transaction('rw', [db.bookmarks, db.bookmarkMedia, db.mediaAssets], async () => {
    const [bookmarks, mappings, assets] = await Promise.all([
      db.bookmarks.toArray(),
      db.bookmarkMedia.toArray(),
      db.mediaAssets.toArray(),
    ]);

    const existingBookmarkIds = new Set(bookmarks.map((b) => b.id));
    const orphanMappingIds: string[] = [];
    const referencedHashes = new Set<string>();

    for (const mapping of mappings) {
      if (!existingBookmarkIds.has(mapping.bookmarkId)) {
        orphanMappingIds.push(mapping.id);
      } else if (mapping.status === 'saved' && mapping.assetHash) {
        referencedHashes.add(mapping.assetHash);
      }
    }

    if (orphanMappingIds.length > 0) {
      await db.bookmarkMedia.bulkDelete(orphanMappingIds);
    }

    const orphanAssetHashes: string[] = [];
    let freedBytes = 0;
    for (const asset of assets) {
      if (!referencedHashes.has(asset.hash)) {
        orphanAssetHashes.push(asset.hash);
        freedBytes += asset.sizeBytes;
      }
    }

    if (orphanAssetHashes.length > 0) {
      await db.mediaAssets.bulkDelete(orphanAssetHashes);
    }

    return {
      removedMappings: orphanMappingIds.length,
      removedAssets: orphanAssetHashes.length,
      freedBytes,
    };
  });
}

/** 按收藏汇总返回图片占用 Top N 排行榜 */
export async function getTopMediaConsumers(
  limit = 10,
  db: VaultDatabase = vaultDb,
): Promise<MediaConsumerItem[]> {
  const [bookmarks, mappings, assets] = await Promise.all([
    db.bookmarks.toArray(),
    db.bookmarkMedia.toArray(),
    db.mediaAssets.toArray(),
  ]);

  const bookmarkById = new Map(bookmarks.map((b) => [b.id, b]));
  const assetByHash = new Map(assets.map((a) => [a.hash, a]));
  const hashesByBookmark = new Map<string, Set<string>>();

  for (const mapping of mappings) {
    if (mapping.status !== 'saved' || !mapping.assetHash) continue;
    if (!bookmarkById.has(mapping.bookmarkId)) continue;
    if (!assetByHash.has(mapping.assetHash)) continue;
    let set = hashesByBookmark.get(mapping.bookmarkId);
    if (!set) {
      set = new Set();
      hashesByBookmark.set(mapping.bookmarkId, set);
    }
    set.add(mapping.assetHash);
  }

  const items: MediaConsumerItem[] = [];
  for (const [bookmarkId, hashes] of hashesByBookmark.entries()) {
    const bookmark = bookmarkById.get(bookmarkId);
    if (!bookmark) continue;
    let totalBytes = 0;
    for (const hash of hashes) {
      totalBytes += assetByHash.get(hash)?.sizeBytes ?? 0;
    }
    items.push({
      bookmarkId,
      topicId: bookmark.topicId,
      postNumber: bookmark.postNumber,
      title: bookmark.title,
      imageCount: hashes.size,
      totalBytes,
    });
  }

  items.sort((a, b) => b.totalBytes - a.totalBytes || b.imageCount - a.imageCount);
  return items.slice(0, Math.max(0, limit));
}

/** 计算离线图片存储统计（独立于热表遍历） */
export async function computeMediaStorageStats(
  db: VaultDatabase = vaultDb,
): Promise<MediaStorageStats> {
  const [assets, mappings] = await Promise.all([
    db.mediaAssets.toArray(),
    db.bookmarkMedia.toArray(),
  ]);
  let mediaTotalBytes = 0;
  let mediaOriginalTotalBytes = 0;
  for (const asset of assets) {
    mediaTotalBytes += asset.sizeBytes;
    mediaOriginalTotalBytes += asset.originalSizeBytes;
  }
  const mediaMappingCount = mappings.filter((m) => m.status === 'saved' && m.assetHash).length;
  return {
    mediaAssetCount: assets.length,
    mediaMappingCount,
    mediaTotalBytes,
    mediaOriginalTotalBytes,
  };
}
