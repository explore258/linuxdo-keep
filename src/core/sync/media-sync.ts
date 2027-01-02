import { type VaultDatabase, vaultDb } from '@/core/db';
import { makeTombstoneId, stableHash, stableStringify } from '@/core/db/merge-meta';
import { mimeTypeToExt } from '@/core/media/compress';
import { makeBookmarkMediaId, sha256Hex } from '@/core/media/hash';
import { recomputeBookmarkMediaStatsInTx } from '@/core/media/repository';
import type { MediaMimeType } from '@/types';
import type { SyncAdapter } from './adapter';

export interface MediaManifestAssetMeta {
  hash: string;
  mimeType: MediaMimeType;
  sizeBytes: number;
  originalSizeBytes: number;
  width: number;
  height: number;
  animated?: boolean;
}

export interface MediaManifestMapping {
  bookmarkId: string;
  originalUrl: string;
  normalizedUrl: string;
  assetHash: string;
  order: number;
  createdAt: number;
}

export interface MediaManifestRemoval {
  bookmarkId: string;
  normalizedUrl: string;
  removedAt: number;
}

export interface MediaSyncManifest {
  version: 1;
  exportedAt: number;
  digest: string;
  assets: MediaManifestAssetMeta[];
  mappings: MediaManifestMapping[];
  removals?: MediaManifestRemoval[];
}

export interface LocalMediaDigestInfo {
  digest: string;
  assetCount: number;
  mappingCount: number;
  removalCount: number;
}

export async function computeLocalMediaDigest(
  db: VaultDatabase = vaultDb,
): Promise<LocalMediaDigestInfo> {
  const [bookmarks, mappings, assets] = await Promise.all([
    db.bookmarks.toArray(),
    db.bookmarkMedia.toArray(),
    db.mediaAssets.toArray(),
  ]);

  const liveBookmarkIds = new Set(bookmarks.filter((b) => !b.deletedAt).map((b) => b.id));
  const assetByHash = new Map(assets.map((a) => [a.hash, a]));

  const validMappings = mappings
    .filter(
      (m) =>
        m.status === 'saved' &&
        Boolean(m.assetHash) &&
        liveBookmarkIds.has(m.bookmarkId) &&
        assetByHash.has(m.assetHash),
    )
    .map((m) => ({
      bookmarkId: m.bookmarkId,
      normalizedUrl: m.normalizedUrl,
      assetHash: m.assetHash,
      order: m.order,
    }))
    .sort((a, b) =>
      a.bookmarkId !== b.bookmarkId
        ? a.bookmarkId < b.bookmarkId
          ? -1
          : 1
        : a.normalizedUrl < b.normalizedUrl
          ? -1
          : a.normalizedUrl > b.normalizedUrl
            ? 1
            : 0,
    );

  const usedHashes = new Set(validMappings.map((m) => m.assetHash));
  const validAssets = [...usedHashes].sort();
  const validRemovals = mappings
    .filter((m) => m.status === 'removed' && liveBookmarkIds.has(m.bookmarkId))
    .map((m) => ({
      bookmarkId: m.bookmarkId,
      normalizedUrl: m.normalizedUrl,
      removedAt: m.updatedAt,
    }))
    .sort((a, b) =>
      a.bookmarkId !== b.bookmarkId
        ? a.bookmarkId < b.bookmarkId
          ? -1
          : 1
        : a.normalizedUrl < b.normalizedUrl
          ? -1
          : a.normalizedUrl > b.normalizedUrl
            ? 1
            : 0,
    );

  return {
    digest: stableHash(
      stableStringify({ assets: validAssets, mappings: validMappings, removals: validRemovals }),
    ),
    assetCount: validAssets.length,
    mappingCount: validMappings.length,
    removalCount: validRemovals.length,
  };
}

export async function buildMediaSyncManifest(
  db: VaultDatabase = vaultDb,
): Promise<MediaSyncManifest> {
  const [bookmarks, mappings, assets] = await Promise.all([
    db.bookmarks.toArray(),
    db.bookmarkMedia.toArray(),
    db.mediaAssets.toArray(),
  ]);

  const liveBookmarkIds = new Set(bookmarks.filter((b) => !b.deletedAt).map((b) => b.id));
  const assetByHash = new Map(assets.map((a) => [a.hash, a]));

  const manifestMappings: MediaManifestMapping[] = mappings
    .filter(
      (m) =>
        m.status === 'saved' &&
        Boolean(m.assetHash) &&
        liveBookmarkIds.has(m.bookmarkId) &&
        assetByHash.has(m.assetHash),
    )
    .map((m) => ({
      bookmarkId: m.bookmarkId,
      originalUrl: m.originalUrl,
      normalizedUrl: m.normalizedUrl,
      assetHash: m.assetHash,
      order: m.order,
      createdAt: m.createdAt,
    }))
    .sort((a, b) =>
      a.bookmarkId !== b.bookmarkId
        ? a.bookmarkId < b.bookmarkId
          ? -1
          : 1
        : a.normalizedUrl < b.normalizedUrl
          ? -1
          : a.normalizedUrl > b.normalizedUrl
            ? 1
            : 0,
    );

  const usedHashes = new Set(manifestMappings.map((m) => m.assetHash));
  const manifestAssets: MediaManifestAssetMeta[] = [...usedHashes]
    .sort()
    .map((hash) => {
      const a = assetByHash.get(hash)!;
      return {
        hash: a.hash,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        originalSizeBytes: a.originalSizeBytes,
        width: a.width,
        height: a.height,
        ...(a.animated ? { animated: true } : {}),
      };
    });

  const manifestRemovals: MediaManifestRemoval[] = mappings
    .filter((m) => m.status === 'removed' && liveBookmarkIds.has(m.bookmarkId))
    .map((m) => ({
      bookmarkId: m.bookmarkId,
      normalizedUrl: m.normalizedUrl,
      removedAt: m.updatedAt,
    }))
    .sort((a, b) =>
      a.bookmarkId !== b.bookmarkId
        ? a.bookmarkId < b.bookmarkId
          ? -1
          : 1
        : a.normalizedUrl < b.normalizedUrl
          ? -1
          : a.normalizedUrl > b.normalizedUrl
            ? 1
            : 0,
    );

  const digest = stableHash(
    stableStringify({
      assets: manifestAssets.map((a) => a.hash),
      mappings: manifestMappings.map((m) => ({
        bookmarkId: m.bookmarkId,
        normalizedUrl: m.normalizedUrl,
        assetHash: m.assetHash,
        order: m.order,
      })),
      removals: manifestRemovals,
    }),
  );

  return {
    version: 1,
    exportedAt: Date.now(),
    digest,
    assets: manifestAssets,
    mappings: manifestMappings,
    ...(manifestRemovals.length > 0 ? { removals: manifestRemovals } : {}),
  };
}

/** 受控并发辅助（最大并发 <= 2） */
async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (true) {
        const idx = cursor;
        cursor += 1;
        if (idx >= items.length) break;
        await fn(items[idx]!);
      }
    }),
  );
}

/**
 * Pull 阶段：
 * - 过滤本地墓碑已删除或早于 purgedBefore 的映射（绝不复活已删帖图片）
 * - 仅拉取本机缺失的 assetHash（并发 <= 2）
 * - 严格重算 SHA-256 校验完整性，不匹配立即拒绝落库
 */
export async function syncWebdavMediaPull(params: {
  manifest: MediaSyncManifest;
  adapter: SyncAdapter;
  db?: VaultDatabase;
}): Promise<{ pulledAssets: number; importedMappings: number; warnings: string[] }> {
  const db = params.db ?? vaultDb;
  const warnings: string[] = [];
  let pulledAssets = 0;
  let importedMappings = 0;

  if (!params.adapter.pullMediaAsset) {
    return { pulledAssets, importedMappings, warnings };
  }

  const [bookmarks, tombstones, existingAssets, existingMappings] = await Promise.all([
    db.bookmarks.toArray(),
    db.tombstones.toArray(),
    db.mediaAssets.toArray(),
    db.bookmarkMedia.toArray(),
  ]);

  const bookmarkById = new Map(bookmarks.map((b) => [b.id, b]));
  const tombById = new Map(tombstones.map((t) => [t.id, t]));
  const localAssetHashes = new Set(existingAssets.map((a) => a.hash));
  const localMappingById = new Map(existingMappings.map((m) => [m.id, m]));
  const remoteAssetMeta = new Map(params.manifest.assets.map((a) => [a.hash, a]));

  // 先应用远端 removals 墓碑（释放本地较早保存的映射并回收引用归零的资产）
  const remoteRemovals = params.manifest.removals ?? [];
  if (remoteRemovals.length > 0) {
    await db.transaction('rw', [db.bookmarkMedia, db.mediaAssets, db.bookmarks], async () => {
      const candidateHashes = new Set<string>();
      const affectedBookmarkIds = new Set<string>();
      for (const rem of remoteRemovals) {
        const bookmark = bookmarkById.get(rem.bookmarkId);
        if (!bookmark || bookmark.deletedAt) continue;
        const id = makeBookmarkMediaId(rem.bookmarkId, rem.normalizedUrl);
        const local = localMappingById.get(id);
        if (local && local.status === 'saved' && rem.removedAt > local.updatedAt) {
          if (local.assetHash) candidateHashes.add(local.assetHash);
          const nextRow = {
            ...local,
            status: 'removed' as const,
            assetHash: '',
            error: undefined,
            updatedAt: rem.removedAt,
          };
          await db.bookmarkMedia.put(nextRow);
          localMappingById.set(id, nextRow);
          affectedBookmarkIds.add(rem.bookmarkId);
        } else if (!local) {
          const nextRow = {
            id,
            bookmarkId: rem.bookmarkId,
            originalUrl: rem.normalizedUrl,
            normalizedUrl: rem.normalizedUrl,
            assetHash: '',
            order: 0,
            status: 'removed' as const,
            createdAt: rem.removedAt,
            updatedAt: rem.removedAt,
          };
          await db.bookmarkMedia.put(nextRow);
          localMappingById.set(id, nextRow);
        }
      }
      for (const hash of candidateHashes) {
        const remaining = await db.bookmarkMedia.where('assetHash').equals(hash).count();
        if (remaining === 0) {
          await db.mediaAssets.delete(hash);
          localAssetHashes.delete(hash);
        }
      }
      for (const bookmarkId of affectedBookmarkIds) {
        await recomputeBookmarkMediaStatsInTx(bookmarkId, db);
      }
    });
  }

  // 过滤合法可落库映射：尊重本地墓碑、purgedBefore 与本地 removed 墓碑
  const eligibleMappings = params.manifest.mappings.filter((mapping) => {
    const tomb = tombById.get(makeTombstoneId('bookmark', mapping.bookmarkId));
    if (tomb && mapping.createdAt <= tomb.deletedAt) {
      return false;
    }
    const bookmark = bookmarkById.get(mapping.bookmarkId);
    if (!bookmark || bookmark.deletedAt) {
      return false;
    }
    if (bookmark.purgedBefore && mapping.createdAt <= bookmark.purgedBefore) {
      return false;
    }
    const id = makeBookmarkMediaId(mapping.bookmarkId, mapping.normalizedUrl);
    const local = localMappingById.get(id);
    if (local && local.status === 'removed' && local.updatedAt >= mapping.createdAt) {
      return false;
    }
    return remoteAssetMeta.has(mapping.assetHash);
  });

  if (eligibleMappings.length === 0) {
    return { pulledAssets, importedMappings, warnings };
  }

  // 仅下载本地缺失的不可变资产
  const missingHashes = Array.from(
    new Set(
      eligibleMappings
        .map((m) => m.assetHash)
        .filter((hash) => !localAssetHashes.has(hash)),
    ),
  );

  await runWithConcurrency(missingHashes, 2, async (hash) => {
    const meta = remoteAssetMeta.get(hash);
    if (!meta) return;
    const ext = mimeTypeToExt(meta.mimeType);
    try {
      const bytes = await params.adapter.pullMediaAsset!(hash, ext);
      if (!bytes || bytes.byteLength === 0) {
        warnings.push(`远端媒体缺失：${hash.slice(0, 8)}.${ext}`);
        return;
      }
      // 强制 SHA-256 完整性校验，防止网盘截断/损坏脏数据落库
      const actualHash = await sha256Hex(bytes);
      if (actualHash !== hash) {
        warnings.push(`媒体完整性校验失败，已拒绝写入：${hash.slice(0, 8)}.${ext}`);
        return;
      }
      const now = Date.now();
      await db.mediaAssets.put({
        hash,
        mimeType: meta.mimeType,
        bytes,
        sizeBytes: bytes.byteLength,
        originalSizeBytes: meta.originalSizeBytes || bytes.byteLength,
        width: meta.width || 0,
        height: meta.height || 0,
        ...(meta.animated ? { animated: true } : {}),
        createdAt: now,
        lastAccessedAt: now,
      });
      localAssetHashes.add(hash);
      pulledAssets += 1;
    } catch (err) {
      warnings.push(
        `拉取媒体 ${hash.slice(0, 8)}.${ext} 失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  // 仅写入对应资产已在本机存在的映射
  const affectedBookmarkIds = new Set<string>();
  const now = Date.now();
  await db.transaction('rw', [db.bookmarkMedia, db.mediaAssets, db.bookmarks], async () => {
    for (const mapping of eligibleMappings) {
      if (!localAssetHashes.has(mapping.assetHash)) continue;
      const id = makeBookmarkMediaId(mapping.bookmarkId, mapping.normalizedUrl);
      const prev = await db.bookmarkMedia.get(id);
      if (prev && prev.status === 'saved' && prev.assetHash === mapping.assetHash) {
        continue;
      }
      await db.bookmarkMedia.put({
        id,
        bookmarkId: mapping.bookmarkId,
        originalUrl: mapping.originalUrl,
        normalizedUrl: mapping.normalizedUrl,
        assetHash: mapping.assetHash,
        order: mapping.order,
        status: 'saved',
        createdAt: mapping.createdAt || now,
        updatedAt: now,
      });
      affectedBookmarkIds.add(mapping.bookmarkId);
      importedMappings += 1;
    }
    for (const bookmarkId of affectedBookmarkIds) {
      await recomputeBookmarkMediaStatsInTx(bookmarkId, db);
    }
  });

  return { pulledAssets, importedMappings, warnings };
}

/**
 * Push 阶段：
 * - 先合并远端清单中已存在的哈希集合
 * - 对差集中的每个哈希优先 HEAD 探测（已存在直接跳过，仅 PUT 真正缺失的新资产）
 * - 全部新资产上传成功后再 PUT backup.media.json
 */
export async function syncWebdavMediaPush(params: {
  adapter: SyncAdapter;
  remoteManifest?: MediaSyncManifest | null;
  db?: VaultDatabase;
}): Promise<{
  pushedAssets: number;
  skippedAssets: number;
  manifest: MediaSyncManifest;
  manifestUploaded: boolean;
  warnings: string[];
}> {
  const db = params.db ?? vaultDb;
  const warnings: string[] = [];
  let pushedAssets = 0;
  let skippedAssets = 0;

  const localManifest = await buildMediaSyncManifest(db);
  const hasRemovalsToPush = (localManifest.removals?.length ?? 0) > 0;
  const remoteHasMappings = (params.remoteManifest?.mappings.length ?? 0) > 0;
  if (localManifest.assets.length === 0 && !hasRemovalsToPush && !remoteHasMappings) {
    return {
      pushedAssets: 0,
      skippedAssets: 0,
      manifest: localManifest,
      manifestUploaded: false,
      warnings,
    };
  }

  if (params.remoteManifest && params.remoteManifest.digest === localManifest.digest) {
    return {
      pushedAssets: 0,
      skippedAssets: localManifest.assets.length,
      manifest: localManifest,
      manifestUploaded: false,
      warnings,
    };
  }

  const remoteHashes = new Set(params.remoteManifest?.assets.map((a) => a.hash) ?? []);
  const assetsToUpload = localManifest.assets.filter((meta) => {
    if (remoteHashes.has(meta.hash)) {
      skippedAssets += 1;
      return false;
    }
    return true;
  });

  let anyUploadFailed = false;
  if (params.adapter.pushMediaAsset && assetsToUpload.length > 0) {
    await runWithConcurrency(assetsToUpload, 2, async (meta) => {
      const ext = mimeTypeToExt(meta.mimeType);
      try {
        if (params.adapter.hasMediaAsset) {
          const exists = await params.adapter.hasMediaAsset(meta.hash, ext);
          if (exists) {
            skippedAssets += 1;
            return;
          }
        }
        const record = await db.mediaAssets.get(meta.hash);
        if (!record) return;
        await params.adapter.pushMediaAsset!(meta.hash, ext, record.bytes, meta.mimeType);
        pushedAssets += 1;
      } catch (err) {
        anyUploadFailed = true;
        warnings.push(
          `上传媒体 ${meta.hash.slice(0, 8)}.${ext} 失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }

  let manifestUploaded = false;
  if (!anyUploadFailed && params.adapter.pushMediaManifest) {
    await params.adapter.pushMediaManifest(localManifest);
    manifestUploaded = true;
  }

  return {
    pushedAssets,
    skippedAssets,
    manifest: localManifest,
    manifestUploaded,
    warnings,
  };
}

/** 清空 WebDAV 远端全部已同步媒体文件与清单，并清除主备份 mediaManifestDigest */
export async function clearRemoteWebdavMedia(params: {
  adapter: SyncAdapter;
}): Promise<{ remoteDeleted: number; remoteFailed: number; remoteError?: string }> {
  let remoteDeleted = 0;
  let remoteFailed = 0;

  try {
    const targets = new Map<string, { hash: string; ext: string }>();
    if (params.adapter.pullMediaManifest) {
      const manifest = await params.adapter.pullMediaManifest().catch(() => null);
      if (manifest) {
        for (const meta of manifest.assets) {
          const ext = mimeTypeToExt(meta.mimeType);
          targets.set(`${meta.hash}.${ext}`, { hash: meta.hash, ext });
        }
      }
    }
    if (params.adapter.listRemoteMediaFiles) {
      const listed = await params.adapter.listRemoteMediaFiles().catch(() => ({
        supported: false,
        files: [] as Array<{ name: string; hash: string; ext: string }>,
      }));
      if (listed.supported) {
        for (const file of listed.files) {
          targets.set(file.name, { hash: file.hash, ext: file.ext });
        }
      }
    }

    if (params.adapter.deleteMediaAsset && targets.size > 0) {
      await runWithConcurrency([...targets.values()], 2, async (item) => {
        try {
          await params.adapter.deleteMediaAsset!(item.hash, item.ext);
          remoteDeleted += 1;
        } catch {
          remoteFailed += 1;
        }
      });
    }

    if (params.adapter.deleteMediaManifest) {
      await params.adapter.deleteMediaManifest().catch(() => {
        remoteFailed += 1;
      });
    }

    // 清除主备份中的 mediaManifestDigest，避免后续同步误拉回旧图
    if (params.adapter.pullWithMeta && params.adapter.pushWithMeta) {
      const remotePull = await params.adapter.pullWithMeta().catch(() => null);
      if (remotePull?.payload && remotePull.payload.mediaManifestDigest) {
        const nextPayload = { ...remotePull.payload };
        delete nextPayload.mediaManifestDigest;
        await params.adapter
          .pushWithMeta(nextPayload, {
            expectedEtag: remotePull.etag,
            expectedRevision: remotePull.revision,
          })
          .catch(() => undefined);
      }
    }

    return {
      remoteDeleted,
      remoteFailed,
      ...(remoteFailed > 0 ? { remoteError: `有 ${remoteFailed} 个远端文件未能删除` } : {}),
    };
  } catch (err) {
    return {
      remoteDeleted,
      remoteFailed: remoteFailed + 1,
      remoteError: err instanceof Error ? err.message : String(err),
    };
  }
}

/** 扫描并删除 WebDAV /dokeep/media 中未在最新清单 assets 引用的闲置文件 */
export async function pruneRemoteUnreferencedMediaFiles(params: {
  adapter: SyncAdapter;
  db?: VaultDatabase;
}): Promise<{ ok: boolean; unsupported?: boolean; deleted: number; failed: number; error?: string }> {
  if (!params.adapter.listRemoteMediaFiles || !params.adapter.deleteMediaAsset) {
    return {
      ok: false,
      unsupported: true,
      deleted: 0,
      failed: 0,
      error: '当前 WebDAV 服务不支持目录列举（PROPFIND），请手动到网盘清理 /dokeep/media 目录',
    };
  }

  const listed = await params.adapter.listRemoteMediaFiles();
  if (!listed.supported) {
    return {
      ok: false,
      unsupported: true,
      deleted: 0,
      failed: 0,
      error: '当前 WebDAV 服务不支持目录列举（PROPFIND），请手动到网盘清理 /dokeep/media 目录',
    };
  }

  const activeHashes = new Set<string>();
  const db = params.db ?? vaultDb;
  const localManifest = await buildMediaSyncManifest(db);
  for (const meta of localManifest.assets) {
    activeHashes.add(meta.hash);
  }
  if (params.adapter.pullMediaManifest) {
    const remoteManifest = await params.adapter.pullMediaManifest().catch(() => null);
    if (remoteManifest) {
      for (const meta of remoteManifest.assets) {
        activeHashes.add(meta.hash);
      }
    }
  }

  const orphans = listed.files.filter((file) => !activeHashes.has(file.hash));
  let deleted = 0;
  let failed = 0;

  if (orphans.length > 0) {
    await runWithConcurrency(orphans, 2, async (file) => {
      try {
        await params.adapter.deleteMediaAsset!(file.hash, file.ext);
        deleted += 1;
      } catch {
        failed += 1;
      }
    });
  }

  return {
    ok: failed === 0,
    deleted,
    failed,
    ...(failed > 0 ? { error: `有 ${failed} 个云端冗余文件删除失败` } : {}),
  };
}
