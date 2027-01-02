import { type VaultDatabase, vaultDb } from '@/core/db';
import { stableHash, stableStringify } from '@/core/db/merge-meta';
import type { SyncRunResponse } from '@/core/messaging/protocol';
import {
  createSyncAdapter,
  GistSyncAdapter,
  type SyncAdapter,
  SyncPreconditionError,
  type SyncPullResult,
} from '@/core/sync/adapter';
import {
  buildSanitizedBackupPayload,
  formatMergeSafetyNotice,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';
import {
  computeLocalMediaDigest,
  type MediaSyncManifest,
  syncWebdavMediaPull,
  syncWebdavMediaPush,
} from '@/core/sync/media-sync';
import { withSuppressedSyncMutation } from '@/core/sync/mutation-signal';
import {
  buildSnapshotSyncBundle,
  computeLocalSnapshotDigest,
  mergeSnapshotSyncBundle,
} from '@/core/sync/snapshot-sync';
import type { AppSettings } from '@/types';

export const MAX_OPTIMISTIC_LOCK_RETRIES = 3;

export interface SmartSyncRunResult extends SyncRunResponse {
  skippedPush?: boolean;
  retriesUsed?: number;
  snapshotsPulled?: number;
  snapshotsPushed?: number;
  mediaPulled?: number;
  mediaPushed?: number;
  mediaWarnings?: string[];
  openConflictCount?: number;
  isOfflineError?: boolean;
}

export function ensureSyncDeviceId(existing?: string): string {
  if (existing?.trim()) return existing.trim();
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `dev_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 仅针对同步相关业务数据（folders / bookmarks / tombstones / conflicts）生成确定性摘要，忽略挥发与本机缓存字段 */
export function computePayloadContentDigest(payload: VaultBackupPayload): string {
  const folders = [...(payload.folders ?? [])]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((f) => ({
      id: f.id,
      name: f.name,
      description: f.description ?? '',
      icon: f.icon,
      color: f.color,
      order: f.order,
      isSystem: Boolean(f.isSystem),
      fieldTimestamps: f.fieldTimestamps,
      recreatedAt: f.recreatedAt,
      purgedBefore: f.purgedBefore,
    }));
  const bookmarks = [...(payload.bookmarks ?? [])]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(
      ({
        hasSnapshot: _hs,
        snapshotSizeBytes: _ssb,
        archivedImageCount: _aic,
        archivedImageBytes: _aib,
        ...syncFields
      }) => syncFields,
    );
  const tombstones = [...(payload.tombstones ?? [])].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const conflicts = [...(payload.conflicts ?? [])]
    .filter((c) => c.status === 'open')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return stableHash(
    stableStringify({
      folders,
      bookmarks,
      tombstones,
      conflicts,
    }),
  );
}

export function isLikelyNetworkOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  const msg = ((err as Error)?.message ?? String(err ?? '')).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('err_name_not_resolved') ||
    msg.includes('load failed')
  );
}

async function pullAdapterWithFallback(adapter: SyncAdapter): Promise<SyncPullResult> {
  if (typeof adapter.pullWithMeta === 'function') {
    return adapter.pullWithMeta();
  }
  const payload = await adapter.pull();
  return {
    payload,
    revision:
      payload && typeof payload.syncRevision === 'number'
        ? String(payload.syncRevision)
        : undefined,
  };
}

/**
 * 智能双向云同步引擎：
 * - 支持乐观锁（ETag / Revision）并发冲突自动重拉合并再推送（最多重试 3 次）
 * - 内容摘要未变化时跳过无意义的远端 PUT/PATCH，减少网盘限流与 ETag 抖动
 * - WebDAV 可选开启独立伴生文件 `.snapshots.json` 增量同步（仅摘要变化时上传/拉取），Gist 自动保持元数据轻量模式
 * - 100% 兼容现有简版测试 Mock Adapter（无 pullWithMeta/pushWithMeta 时平滑降级）
 */
export async function executeSmartCloudSync(params: {
  direction: 'push' | 'pull' | 'merge';
  settings: AppSettings;
  adapter?: SyncAdapter;
  db?: VaultDatabase;
  onPersistSync?: (nextSync: AppSettings['sync']) => Promise<void>;
  maxRetries?: number;
}): Promise<SmartSyncRunResult> {
  const db = params.db ?? vaultDb;
  const maxRetries = Math.max(0, params.maxRetries ?? MAX_OPTIMISTIC_LOCK_RETRIES);

  try {
    const adapter = params.adapter ?? createSyncAdapter(params.settings.sync);
    const deviceId = ensureSyncDeviceId(params.settings.sync.syncDeviceId);
    const enableWebdavSnapshots =
      params.settings.sync.provider === 'webdav' &&
      Boolean(params.settings.sync.syncSnapshots) &&
      typeof adapter.pullSnapshots === 'function' &&
      typeof adapter.pushSnapshots === 'function';
    const enableWebdavMedia =
      params.settings.sync.provider === 'webdav' &&
      Boolean(params.settings.sync.syncMedia) &&
      typeof adapter.pullMediaManifest === 'function' &&
      typeof adapter.pushMediaManifest === 'function';

    let pulledCount = 0;
    let pushedCount = 0;
    let conflictCount = 0;
    let quarantinedCount = 0;
    let snapshotsPulled = 0;
    let snapshotsPushed = 0;
    let mediaPulled = 0;
    let mediaPushed = 0;
    const mediaWarnings: string[] = [];
    let skippedPush = false;
    let retriesUsed = 0;
    let latestEtag = params.settings.sync.lastRemoteEtag;
    let latestRevision = params.settings.sync.lastRemoteRevision;
    let latestSnapshotDigest = params.settings.sync.lastSnapshotDigest;
    let latestMediaManifestDigest = params.settings.sync.lastMediaManifestDigest;
    let cachedRemoteMediaManifest: MediaSyncManifest | null | undefined;
    let mediaPullHadErrors = false;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let remotePull: SyncPullResult = { payload: null };

      if (params.direction === 'pull' || params.direction === 'merge') {
        remotePull = await pullAdapterWithFallback(adapter);
        latestEtag = remotePull.etag ?? latestEtag;
        latestRevision = remotePull.revision ?? latestRevision;

        if (remotePull.payload) {
          const merged = await withSuppressedSyncMutation(() =>
            mergeBackupPayload(remotePull.payload!, db),
          );
          pulledCount += merged.importedBookmarks;
          conflictCount += merged.conflictCount;
          quarantinedCount += merged.quarantinedCount;
        }

        // WebDAV 可选同步压缩文字快照：仅当远端存在快照摘要且与本机不同时拉取伴生快照文件
        if (enableWebdavSnapshots && adapter.pullSnapshots) {
          const localSnapBefore = await computeLocalSnapshotDigest(db);
          const remoteSnapDigest = remotePull.payload?.snapshotBundleDigest;
          const shouldPullSnaps =
            (remoteSnapDigest && remoteSnapDigest !== localSnapBefore.digest) ||
            (params.direction === 'pull' && remotePull.payload === null) ||
            (params.direction === 'pull' && !remoteSnapDigest);
          if (shouldPullSnaps) {
            const remoteBundle = await adapter.pullSnapshots();
            if (remoteBundle && remoteBundle.snapshots.length > 0) {
              const snapMerged = await withSuppressedSyncMutation(() =>
                mergeSnapshotSyncBundle(remoteBundle, db),
              );
              snapshotsPulled += snapMerged.imported + snapMerged.updated;
            }
          }
        }

        // WebDAV 可选同步离线留档图片（单张失败不影响主元数据与文字快照同步）
        if (enableWebdavMedia && adapter.pullMediaManifest) {
          try {
            const localMediaBefore = await computeLocalMediaDigest(db);
            const remoteMediaDigest = remotePull.payload?.mediaManifestDigest;
            const shouldPullMedia =
              (remoteMediaDigest && remoteMediaDigest !== localMediaBefore.digest) ||
              (params.direction === 'pull' && !remoteMediaDigest);
            if (shouldPullMedia) {
              const remoteManifest = await adapter.pullMediaManifest();
              cachedRemoteMediaManifest = remoteManifest;
              if (
                remoteManifest &&
                (remoteManifest.mappings.length > 0 || (remoteManifest.removals?.length ?? 0) > 0)
              ) {
                const mediaRes = await withSuppressedSyncMutation(() =>
                  syncWebdavMediaPull({ manifest: remoteManifest, adapter, db }),
                );
                mediaPulled += mediaRes.pulledAssets;
                mediaWarnings.push(...mediaRes.warnings);
                if (mediaRes.warnings.length > 0) {
                  mediaPullHadErrors = true;
                } else {
                  latestMediaManifestDigest = remoteManifest.digest;
                }
              }
            }
          } catch (err) {
            mediaPullHadErrors = true;
            mediaWarnings.push(
              `拉取媒体清单失败：${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }

      if (params.direction === 'push' || params.direction === 'merge') {
        let localSnapDigest: string | undefined;
        let localSnapCount = 0;
        if (enableWebdavSnapshots) {
          const snapInfo = await computeLocalSnapshotDigest(db);
          localSnapDigest = snapInfo.digest;
          localSnapCount = snapInfo.count;
        }

        const remoteRevNum =
          typeof remotePull.payload?.syncRevision === 'number' &&
          Number.isFinite(remotePull.payload.syncRevision)
            ? remotePull.payload.syncRevision
            : 0;
        const nextRevision = remoteRevNum + 1;

        const payload = await buildSanitizedBackupPayload({
          db,
          settings: params.settings,
          includeSnapshots: false,
          syncRevision: nextRevision,
          syncDeviceId: deviceId,
          snapshotBundleDigest: enableWebdavSnapshots ? localSnapDigest : undefined,
          mediaManifestDigest: enableWebdavMedia ? latestMediaManifestDigest : undefined,
        });

        // 推送 WebDAV 伴生快照（仅当摘要变化且本地存在快照时才上传）
        let snapshotUploadedThisRound = false;
        if (enableWebdavSnapshots && adapter.pushSnapshots && localSnapCount > 0) {
          const remoteSnapDigest = remotePull.payload?.snapshotBundleDigest;
          if (params.direction === 'push' || localSnapDigest !== remoteSnapDigest) {
            const bundle = await buildSnapshotSyncBundle(db);
            if (bundle.snapshots.length > 0) {
              await adapter.pushSnapshots(bundle);
              snapshotsPushed = bundle.snapshots.length;
              localSnapDigest = bundle.digest;
              payload.snapshotBundleDigest = bundle.digest;
              snapshotUploadedThisRound = true;
            }
          }
        }
        if (localSnapDigest) {
          latestSnapshotDigest = localSnapDigest;
        }

        // 推送 WebDAV 不可变内容寻址媒体（先上传缺失资产，再 PUT 清单，单张失败不破坏主同步）
        let mediaUploadedThisRound = false;
        let localMediaDigestForSkip: string | undefined = remotePull.payload?.mediaManifestDigest;
        if (enableWebdavMedia && adapter.pushMediaManifest) {
          if (mediaPullHadErrors) {
            mediaWarnings.push('本轮拉取媒体存在异常，已跳过推送媒体清单以免覆盖远端已有条目');
          } else {
            try {
              const localMediaInfo = await computeLocalMediaDigest(db);
              const hasLocalMediaState =
                localMediaInfo.assetCount > 0 || localMediaInfo.removalCount > 0;
              localMediaDigestForSkip = hasLocalMediaState ? localMediaInfo.digest : undefined;
              const remoteMediaDigest = remotePull.payload?.mediaManifestDigest;
              if (
                hasLocalMediaState &&
                (params.direction === 'push' || localMediaInfo.digest !== remoteMediaDigest)
              ) {
                if (cachedRemoteMediaManifest === undefined && adapter.pullMediaManifest) {
                  cachedRemoteMediaManifest = await adapter.pullMediaManifest().catch(() => null);
                }
                const mediaPushRes = await syncWebdavMediaPush({
                  adapter,
                  remoteManifest: cachedRemoteMediaManifest,
                  db,
                });
                mediaPushed += mediaPushRes.pushedAssets;
                mediaWarnings.push(...mediaPushRes.warnings);
                if (mediaPushRes.manifestUploaded) {
                  latestMediaManifestDigest = mediaPushRes.manifest.digest;
                  payload.mediaManifestDigest = mediaPushRes.manifest.digest;
                  mediaUploadedThisRound = true;
                }
              }
            } catch (err) {
              mediaWarnings.push(
                `上传媒体清单失败：${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }

        // merge 模式下若远端已存在且合并后业务数据摘要与远端一致、且快照/媒体未变化，直接跳过无意义 PUT/PATCH
        const canSkipMetadataPush =
          params.direction === 'merge' &&
          remotePull.payload !== null &&
          !snapshotUploadedThisRound &&
          !mediaUploadedThisRound &&
          computePayloadContentDigest(payload) ===
            computePayloadContentDigest(remotePull.payload) &&
          (!enableWebdavSnapshots || localSnapDigest === remotePull.payload.snapshotBundleDigest) &&
          (!enableWebdavMedia ||
            localMediaDigestForSkip === remotePull.payload.mediaManifestDigest);

        if (canSkipMetadataPush) {
          skippedPush = true;
          pushedCount = 0;
          break;
        }

        try {
          if (typeof adapter.pushWithMeta === 'function') {
            const expectedEtag =
              params.direction === 'merge' ? remotePull.etag : params.settings.sync.lastRemoteEtag;
            const expectedRevision =
              params.direction === 'merge'
                ? remotePull.revision
                : params.settings.sync.lastRemoteRevision;
            const pushRes = await adapter.pushWithMeta(payload, {
              expectedEtag,
              expectedRevision,
            });
            latestEtag = pushRes.etag ?? latestEtag;
            latestRevision = pushRes.revision ?? String(nextRevision);
          } else {
            await adapter.push(payload);
            latestRevision = String(nextRevision);
          }
          pushedCount = payload.bookmarks.length;
          skippedPush = false;
          break;
        } catch (err) {
          if (err instanceof SyncPreconditionError && attempt < maxRetries) {
            retriesUsed += 1;
            latestEtag = err.remoteEtag ?? latestEtag;
            latestRevision = err.remoteRevision ?? latestRevision;
            continue;
          }
          throw err;
        }
      }

      // 仅 pull 分支执行一轮即结束
      break;
    }

    const openConflictCount = await db.mergeConflicts.where('status').equals('open').count();

    if (params.onPersistSync) {
      const nextSync: AppSettings['sync'] = {
        ...params.settings.sync,
        syncDeviceId: deviceId,
        lastSyncedAt: Date.now(),
        ...(adapter instanceof GistSyncAdapter && adapter.resolvedGistId
          ? { gistId: adapter.resolvedGistId }
          : {}),
        ...(latestEtag ? { lastRemoteEtag: latestEtag } : {}),
        ...(latestRevision ? { lastRemoteRevision: latestRevision } : {}),
        ...(latestSnapshotDigest ? { lastSnapshotDigest: latestSnapshotDigest } : {}),
        ...(latestMediaManifestDigest
          ? { lastMediaManifestDigest: latestMediaManifestDigest }
          : {}),
      };
      await params.onPersistSync(nextSync);
    }

    const safetyNotice = formatMergeSafetyNotice({ conflictCount, quarantinedCount });
    const snapParts: string[] = [];
    if (snapshotsPulled > 0) snapParts.push(`拉取快照 ${snapshotsPulled} 份`);
    if (snapshotsPushed > 0) snapParts.push(`上传快照 ${snapshotsPushed} 份`);
    if (mediaPulled > 0) snapParts.push(`拉取图片 ${mediaPulled} 张`);
    if (mediaPushed > 0) snapParts.push(`上传图片 ${mediaPushed} 张`);
    const snapSuffix = snapParts.length > 0 ? `，${snapParts.join('，')}` : '';
    const retrySuffix = retriesUsed > 0 ? `（并发自动重合并 ${retriesUsed} 次）` : '';

    const detail = skippedPush
      ? `拉取更新 ${pulledCount} 条，本地与云端一致无需重推${snapSuffix}`
      : `拉取更新 ${pulledCount} 条，推送 ${pushedCount} 条${snapSuffix}`;

    return {
      ok: true,
      pushedCount,
      pulledCount,
      conflictCount,
      quarantinedCount,
      skippedPush,
      retriesUsed,
      snapshotsPulled,
      snapshotsPushed,
      mediaPulled,
      mediaPushed,
      ...(mediaWarnings.length > 0 ? { mediaWarnings } : {}),
      openConflictCount,
      message: `${adapter.name} 同步完成（${detail}）${retrySuffix}${safetyNotice}`,
    };
  } catch (err) {
    const openConflictCount = await db.mergeConflicts
      .where('status')
      .equals('open')
      .count()
      .catch(() => 0);
    return {
      ok: false,
      pushedCount: 0,
      pulledCount: 0,
      conflictCount: 0,
      quarantinedCount: 0,
      openConflictCount,
      isOfflineError: isLikelyNetworkOfflineError(err),
      message: (err as Error).message || '同步失败',
    };
  }
}
