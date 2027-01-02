import { ensureDefaultFolders, type VaultDatabase, vaultDb } from '@/core/db';
import { decompressText } from '@/core/db/compression';
import {
  getBookmarkFieldGroupValue,
  hasOwnKey,
  makeMergeConflictId,
  makeTombstoneId,
  maxFieldTimestamp,
  stableHash,
  stableStringify,
} from '@/core/db/merge-meta';
import { getSnapshotMarkdown } from '@/core/db/repository';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  SNAPSHOT_LIMITS,
} from '@/core/db/snapshot-codec';
import { sanitizeSettingsForExport } from '@/core/settings/store';
import { cleanTagText, withTagNames } from '@/core/tags/normalize';
import type {
  AppSettings,
  BookmarkFieldGroup,
  BookmarkFieldHashes,
  BookmarkFieldTimestamps,
  BookmarkRecord,
  FolderFieldGroup,
  FolderFieldHashes,
  FolderFieldTimestamps,
  FolderRecord,
  MergeConflictRecord,
  TagMetaEntry,
  TombstoneRecord,
} from '@/types';

export interface VaultBackupPayload {
  version: 1;
  exportedAt: number;
  /** 可选：单调递增云同步版本号（非破坏扩展，完全兼容 v1） */
  syncRevision?: number;
  /** 可选：推送该同步包的设备标识（非破坏扩展，完全兼容 v1） */
  syncDeviceId?: string;
  /** 可选：伴生快照包摘要指纹（WebDAV 增量快照同步使用） */
  snapshotBundleDigest?: string;
  /** 可选：伴生离线图片清单摘要指纹（WebDAV 不可变增量媒体同步使用） */
  mediaManifestDigest?: string;
  folders: FolderRecord[];
  bookmarks: BookmarkRecord[];
  settings?: AppSettings;
  snapshots?: Array<{
    bookmarkId: string;
    gzipBase64: string;
    rawCharCount: number;
    capturedAt: number;
    parserVersion?: number;
    structureGzipBase64?: string;
    structureRawChars?: number;
    structureVersion?: number;
    hasComplexStructure?: boolean;
    structureDegraded?: boolean;
    structureDegradeReason?: string;
    editedAt?: number;
    revision?: number;
  }>;
  tombstones?: TombstoneRecord[];
  conflicts?: MergeConflictRecord[];
}

export interface MergeBackupResult {
  importedBookmarks: number;
  importedFolders: number;
  importedSnapshots: number;
  conflictCount: number;
  quarantinedCount: number;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 构造导出/云同步数据包：默认强制脱敏全部 API Key、WebDAV 密码与 Gist Token，默认不回推未决隔离项与本机旧代恢复记录 */
export async function buildSanitizedBackupPayload(options: {
  db?: VaultDatabase;
  settings?: AppSettings;
  includeSnapshots?: boolean;
  includeTrashed?: boolean;
  includeQuarantined?: boolean;
  /** 仅本机手动 JSON 备份开启：在 conflicts 中附带被远端新代替换的本机旧代可恢复记录（云同步默认关闭绝不回推） */
  includeLocalRecovery?: boolean;
  /** 可选：云同步单调递增修订号 */
  syncRevision?: number;
  /** 可选：云同步来源设备标识 */
  syncDeviceId?: string;
  /** 可选：关联的伴生快照包摘要指纹 */
  snapshotBundleDigest?: string;
  /** 可选：关联的伴生媒体清单摘要指纹 */
  mediaManifestDigest?: string;
}): Promise<VaultBackupPayload> {
  const db = options.db ?? vaultDb;
  await ensureDefaultFolders(db);

  const includeSnapshots = Boolean(options.includeSnapshots);
  const includeTrashed = options.includeTrashed ?? true;
  const includeQuarantined = options.includeQuarantined ?? false;
  const includeLocalRecovery = options.includeLocalRecovery ?? false;

  const [folders, allBookmarks, allSnapshots, allTombstones, allConflicts] = await Promise.all([
    db.folders.orderBy('order').toArray(),
    db.bookmarks.toArray(),
    includeSnapshots ? db.snapshots.toArray() : Promise.resolve([]),
    db.tombstones.toArray(),
    db.mergeConflicts.toArray(),
  ]);

  const quarantinedIds = new Set<string>();
  const trashedIds = new Set<string>();
  for (const b of allBookmarks) {
    if (b.quarantinedByTombstoneAt) quarantinedIds.add(b.id);
    if (b.deletedAt) trashedIds.add(b.id);
  }

  const bookmarks = allBookmarks
    .filter((b) => {
      if (!includeQuarantined && b.quarantinedByTombstoneAt) return false;
      if (!includeTrashed && b.deletedAt) return false;
      return true;
    })
    .map(
      ({ archivedImageCount: _aic, archivedImageBytes: _aib, ...rest }) =>
        rest as BookmarkRecord,
    );

  const keptIds = new Set(bookmarks.map((b) => b.id));
  const snapshots = allSnapshots.filter(
    (s) => keptIds.has(s.bookmarkId) && s.compressed.byteLength > 0,
  );

  const conflicts = allConflicts.filter((c) => {
    // 已解决状态仅留存本机防旧包重开，绝不外发（避免外部 resolved 状态替代对端本机确认）
    if (c.status !== 'open') return false;
    if (c.reason === 'displaced-old-incarnation') {
      // 轻量 JSON（includeSnapshots=false）与云端同步绝不夹带旧代快照正文与压缩字节；完整恢复限定在含快照本机导出
      if (!includeSnapshots || (!includeLocalRecovery && !includeQuarantined)) return false;
      if (c.entityType === 'bookmark' && !includeTrashed && trashedIds.has(c.entityId)) {
        return false;
      }
      return true;
    }
    if (!includeQuarantined && c.reason === 'remote-tombstone-vs-local-live') {
      return false;
    }
    if (c.entityType === 'bookmark') {
      if (!includeQuarantined && quarantinedIds.has(c.entityId)) return false;
      if (!includeTrashed && trashedIds.has(c.entityId)) return false;
      if (!includeTrashed && !keptIds.has(c.entityId) && c.field !== 'lifecycle') {
        return false;
      }
    }
    return true;
  });

  return {
    version: 1,
    exportedAt: Date.now(),
    ...(typeof options.syncRevision === 'number' && Number.isFinite(options.syncRevision)
      ? { syncRevision: options.syncRevision }
      : {}),
    ...(options.syncDeviceId ? { syncDeviceId: options.syncDeviceId } : {}),
    ...(options.snapshotBundleDigest ? { snapshotBundleDigest: options.snapshotBundleDigest } : {}),
    ...(options.mediaManifestDigest ? { mediaManifestDigest: options.mediaManifestDigest } : {}),
    folders,
    bookmarks,
    settings: options.settings ? sanitizeSettingsForExport(options.settings) : undefined,
    snapshots: options.includeSnapshots
      ? snapshots.map((s) => ({
          bookmarkId: s.bookmarkId,
          gzipBase64: bytesToBase64(s.compressed),
          rawCharCount: s.rawCharCount,
          capturedAt: s.capturedAt,
          ...(s.parserVersion !== undefined ? { parserVersion: s.parserVersion } : {}),
          ...(s.structureCompressed && s.structureCompressed.byteLength > 0
            ? {
                structureGzipBase64: bytesToBase64(s.structureCompressed),
                structureRawChars: s.structureRawChars,
                structureVersion: s.structureVersion,
                hasComplexStructure: true,
              }
            : s.structureDegraded
              ? {
                  structureDegraded: true,
                  ...(s.structureDegradeReason
                    ? { structureDegradeReason: s.structureDegradeReason }
                    : {}),
                }
              : {}),
          ...(s.editedAt !== undefined ? { editedAt: s.editedAt } : {}),
          ...(s.revision !== undefined ? { revision: s.revision } : {}),
        }))
      : undefined,
    ...(allTombstones.length > 0 ? { tombstones: allTombstones } : {}),
    ...(conflicts.length > 0 ? { conflicts } : {}),
  };
}

function effectiveBornAt(record: { createdAt?: number; recreatedAt?: number }): number {
  return Math.max(record.recreatedAt ?? 0, record.createdAt ?? 0);
}

/** 仅当重建记录同时证明 recreatedAt > deletedAt 且 purgedBefore >= deletedAt 时，才证明其知晓该次删除并主动重建 */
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

function maxOptional(a?: number, b?: number): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

const MAX_VALID_TIMESTAMP_MS = 8_640_000_000_000_000;

function validTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_VALID_TIMESTAMP_MS
    ? value
    : undefined;
}

function minOptional(a?: number, b?: number): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

const PROVENANCE_TIE_RANK: Record<NonNullable<BookmarkRecord['source']>, number> = {
  'native-import': 0,
  'native-sync': 1,
  inpage: 2,
};

function sanitizeIncomingSource(source: unknown): BookmarkRecord['source'] {
  if (source === 'inpage' || source === 'native-import' || source === 'native-sync') {
    return source;
  }
  return undefined;
}

function pickStableSource(
  a?: BookmarkRecord['source'],
  b?: BookmarkRecord['source'],
): BookmarkRecord['source'] {
  if (a === b) return a;
  if (a && !b) return a;
  if (!a && b) return b;
  if (a && b) {
    return PROVENANCE_TIE_RANK[a] <= PROVENANCE_TIE_RANK[b] ? a : b;
  }
  return undefined;
}

/** 方向无关地合并来源与首次原生导入时间：有明确有效导入时间的记录优先，保留最早有效时间及对应来源，同时间稳定裁决，纯旧记录保留已有来源且不补造 */
function mergeBookmarkProvenance(
  local: BookmarkRecord,
  remote: BookmarkRecord,
): { source?: BookmarkRecord['source']; importedAt?: number } {
  const localSource = sanitizeIncomingSource(local.source);
  const remoteSource = sanitizeIncomingSource(remote.source);
  const localImportedAt = validTimestamp(local.importedAt);
  const remoteImportedAt = validTimestamp(remote.importedAt);
  const importedAt = minOptional(localImportedAt, remoteImportedAt);

  // 1. 两侧均有有效导入时间：保留最早有效时间对应的来源；同时间稳定裁决
  if (localImportedAt !== undefined && remoteImportedAt !== undefined) {
    if (localImportedAt < remoteImportedAt) {
      return { source: localSource ?? remoteSource, importedAt };
    }
    if (remoteImportedAt < localImportedAt) {
      return { source: remoteSource ?? localSource, importedAt };
    }
    return { source: pickStableSource(localSource, remoteSource), importedAt };
  }

  // 2. 仅一侧有明确有效原生导入时间：优先采用该侧来源（保留 importedAt，绝不清空）
  if (localImportedAt !== undefined) {
    return { source: localSource ?? remoteSource, importedAt };
  }
  if (remoteImportedAt !== undefined) {
    return { source: remoteSource ?? localSource, importedAt };
  }

  // 3. 两侧均无有效导入时间：纯旧记录保留已有来源；双侧不同有效来源按较早 createdAt 与稳定优先级裁决
  if (localSource === remoteSource) {
    return { source: localSource, importedAt: undefined };
  }
  if (localSource && !remoteSource) {
    return { source: localSource, importedAt: undefined };
  }
  if (!localSource && remoteSource) {
    return { source: remoteSource, importedAt: undefined };
  }
  const localCreated = validTimestamp(local.createdAt);
  const remoteCreated = validTimestamp(remote.createdAt);
  if (localCreated !== undefined && remoteCreated !== undefined && localCreated !== remoteCreated) {
    return {
      source: localCreated < remoteCreated ? localSource : remoteSource,
      importedAt: undefined,
    };
  }
  return { source: pickStableSource(localSource, remoteSource), importedAt: undefined };
}

function isLegacyMutatedBookmark(record: BookmarkRecord): boolean {
  if (!record.fieldTimestamps) return true;
  const maxClock = maxFieldTimestamp(record.fieldTimestamps);
  return record.updatedAt > maxClock;
}

function isLegacyMutatedFolder(record: FolderRecord): boolean {
  if (!record.fieldTimestamps) return true;
  const maxClock = maxFieldTimestamp(record.fieldTimestamps);
  const updated = record.updatedAt ?? record.createdAt ?? 0;
  return updated > maxClock;
}

function isUntouchedDefaultFolder(record: FolderRecord): boolean {
  return !record.fieldTimestamps && record.updatedAt === undefined;
}

function isMeaningfulValue(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * 显式、方向无关的初始默认占位值判定：
 * 仅用于识别从未被用户或 AI 编辑过的初始默认字段（folderId / readStatus / ai / aliveStatus），
 * 避免双空库独立首次收藏后一端产生真实进展时触发假冲突。
 */
export function isUntouchedDefaultPlaceholder(field: string, val: unknown): boolean {
  if (field === 'folderId') {
    return val === 'inbox';
  }
  if (field === 'readStatus') {
    return val === 'unread';
  }
  if (field === 'ai') {
    if (!val || typeof val !== 'object') return false;
    const ai = val as {
      summary?: unknown;
      extractedLinks?: unknown;
      aiStatus?: unknown;
      aiSuggestion?: unknown;
      aiDismissed?: unknown;
    };
    const emptyLinks =
      !ai.extractedLinks || (Array.isArray(ai.extractedLinks) && ai.extractedLinks.length === 0);
    const untouchedStatus =
      ai.aiStatus === 'pending' || ai.aiStatus === 'skipped' || ai.aiStatus === 'failed';
    return (
      ai.summary === '' && emptyLinks && !ai.aiSuggestion && !ai.aiDismissed && untouchedStatus
    );
  }
  if (field === 'aliveStatus') {
    if (!val || typeof val !== 'object') return false;
    const alive = val as {
      aliveStatus?: unknown;
      lastCheckedAt?: unknown;
      snapshotBackfillFailed?: unknown;
    };
    return (
      alive.aliveStatus === 'alive' &&
      alive.lastCheckedAt === undefined &&
      !alive.snapshotBackfillFailed
    );
  }
  return false;
}

async function recordConflictIfNewInTx(
  db: VaultDatabase,
  candidate: MergeConflictRecord,
): Promise<boolean> {
  const existingById = await db.mergeConflicts.get(candidate.id);
  if (existingById) {
    return false;
  }

  const siblings = await db.mergeConflicts
    .where('[entityType+entityId]')
    .equals([candidate.entityType, candidate.entityId])
    .toArray();

  const loserTs = candidate.discardedUpdatedAt ?? 0;
  const loserCanonical = stableStringify(candidate.discardedValue);
  const candidateAtomKey = candidate.id.split('@')[0];

  for (const row of siblings) {
    if (row.field !== candidate.field) continue;
    // 已被本机显式解决或显式清空覆盖的历史版本不再重开冲突；tags 按单标签原子前缀隔离，互不压制
    if (
      row.status === 'resolved' &&
      typeof row.resolvedAt === 'number' &&
      loserTs <= row.resolvedAt &&
      (row.field !== 'tags' || row.id.split('@')[0] === candidateAtomKey)
    ) {
      return false;
    }
    // 同一未决败者版本已完整留存，避免普通后续编辑后重放旧包产生重复冲突副本
    if (row.status === 'open') {
      if (
        (row.discardedUpdatedAt ?? 0) === loserTs &&
        stableStringify(row.discardedValue) === loserCanonical
      ) {
        return false;
      }
      if (
        (row.keptUpdatedAt ?? 0) === loserTs &&
        stableStringify(row.keptValue) === loserCanonical
      ) {
        return false;
      }
    }
  }

  await db.mergeConflicts.put(candidate);
  return true;
}

interface ScalarResolveResult<T> {
  value: T;
  clockTs?: number;
  prevClockTs?: number;
  prevHash?: string;
  conflict?: MergeConflictRecord;
}

function resolveFieldValue<T>(params: {
  entityType: 'bookmark' | 'folder';
  entityId: string;
  entityBornAt: number;
  field: string;
  localVal: T;
  remoteVal: T;
  localClockTs?: number;
  remoteClockTs?: number;
  localPrevClockTs?: number;
  remotePrevClockTs?: number;
  localPrevHash?: string;
  remotePrevHash?: string;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  localLegacyMutated: boolean;
  remoteLegacyMutated: boolean;
  localKeyPresent: boolean;
  remoteKeyPresent: boolean;
  now: number;
  safetyPick?: (localVal: T, remoteVal: T) => 'local' | 'remote' | null;
}): ScalarResolveResult<T> {
  const {
    entityType,
    entityId,
    entityBornAt,
    field,
    localVal,
    remoteVal,
    localClockTs,
    remoteClockTs,
    localPrevClockTs,
    remotePrevClockTs,
    localPrevHash,
    remotePrevHash,
    localUpdatedAt,
    remoteUpdatedAt,
    localLegacyMutated,
    remoteLegacyMutated,
    localKeyPresent,
    remoteKeyPresent,
    now,
    safetyPick,
  } = params;

  const cLocal = stableStringify(localVal);
  const cRemote = stableStringify(remoteVal);

  if (cLocal === cRemote) {
    const mergedClock = maxOptional(localClockTs, remoteClockTs);
    const localPick = (localClockTs ?? 0) >= (remoteClockTs ?? 0);
    return {
      value: localVal,
      clockTs: mergedClock,
      prevClockTs: localPick ? localPrevClockTs : remotePrevClockTs,
      prevHash: localPick ? localPrevHash : remotePrevHash,
    };
  }

  // 纯旧版缺键保护：远端无该字段时钟且 JSON 中缺失该键时，不能证明显式清空，保留本地非空值
  if (!remoteKeyPresent && remoteClockTs === undefined && isMeaningfulValue(localVal)) {
    const tsL = localClockTs ?? localUpdatedAt;
    const tsR = remoteUpdatedAt;
    const conflict: MergeConflictRecord | undefined =
      tsR >= tsL
        ? {
            id: makeMergeConflictId({
              entityType,
              entityId,
              field,
              valueA: localVal,
              valueB: undefined,
              tsA: tsL,
              tsB: tsR,
            }),
            entityType,
            entityId,
            entityBornAt,
            field,
            reason: 'ambiguous-legacy',
            status: 'open',
            keptValue: localVal,
            discardedValue: undefined,
            keptUpdatedAt: tsL,
            discardedUpdatedAt: tsR,
            detectedAt: now,
            updatedAt: now,
          }
        : undefined;
    return {
      value: localVal,
      clockTs: localClockTs,
      prevClockTs: localPrevClockTs,
      prevHash: localPrevHash,
      conflict,
    };
  }

  // 对称：本地无该字段时钟且值为缺失态，远端携带非空值时优先保留远端非空值
  if (!localKeyPresent && localClockTs === undefined && isMeaningfulValue(remoteVal)) {
    const tsL = localUpdatedAt;
    const tsR = remoteClockTs ?? remoteUpdatedAt;
    const conflict: MergeConflictRecord | undefined =
      tsL >= tsR
        ? {
            id: makeMergeConflictId({
              entityType,
              entityId,
              field,
              valueA: undefined,
              valueB: remoteVal,
              tsA: tsL,
              tsB: tsR,
            }),
            entityType,
            entityId,
            entityBornAt,
            field,
            reason: 'ambiguous-legacy',
            status: 'open',
            keptValue: remoteVal,
            discardedValue: undefined,
            keptUpdatedAt: tsR,
            discardedUpdatedAt: tsL,
            detectedAt: now,
            updatedAt: now,
          }
        : undefined;
    return {
      value: remoteVal,
      clockTs: remoteClockTs,
      prevClockTs: remotePrevClockTs,
      prevHash: remotePrevHash,
      conflict,
    };
  }

  const bothCleanClocked =
    !localLegacyMutated &&
    !remoteLegacyMutated &&
    typeof localClockTs === 'number' &&
    typeof remoteClockTs === 'number';

  if (bothCleanClocked) {
    if (localClockTs !== remoteClockTs) {
      const localWins = localClockTs > remoteClockTs;
      const winnerVal = localWins ? localVal : remoteVal;
      const loserVal = localWins ? remoteVal : localVal;
      const winnerTs = localWins ? localClockTs : remoteClockTs;
      const loserTs = localWins ? remoteClockTs : localClockTs;
      const winnerPrev = localWins ? localPrevClockTs : remotePrevClockTs;
      const winnerPrevHash = localWins ? localPrevHash : remotePrevHash;
      const loserCanonical = localWins ? cRemote : cLocal;

      // 仅当胜者前驱时间戳与前驱内容哈希均精确匹配败者版本时，才判定为因果顺序快进；
      // 缺少可靠同版本前驱证据时：若败者仅为从未被用户/AI 改过的初始默认占位值，则自动收敛胜者不产生假冲突；
      // 只要败者曾被显式编辑或携带非默认有效内容（如批注、非默认分类、已读进展）均保守保留候选
      const isCausalFastForward =
        winnerPrev === loserTs &&
        winnerPrevHash !== undefined &&
        winnerPrevHash === stableHash(loserCanonical);
      const loserWasEdited = (localWins ? remotePrevClockTs : localPrevClockTs) !== undefined;
      const loserIsUntouchedDefault =
        !loserWasEdited && isUntouchedDefaultPlaceholder(field, loserVal);
      const conflict: MergeConflictRecord | undefined =
        !isCausalFastForward &&
        !loserIsUntouchedDefault &&
        (loserWasEdited || isMeaningfulValue(loserVal))
          ? {
              id: makeMergeConflictId({
                entityType,
                entityId,
                field,
                valueA: localVal,
                valueB: remoteVal,
                tsA: localClockTs,
                tsB: remoteClockTs,
              }),
              entityType,
              entityId,
              entityBornAt,
              field,
              reason: 'concurrent-edit',
              status: 'open',
              keptValue: winnerVal,
              discardedValue: loserVal,
              keptUpdatedAt: winnerTs,
              discardedUpdatedAt: loserTs,
              detectedAt: now,
              updatedAt: now,
            }
          : undefined;

      return {
        value: winnerVal,
        clockTs: winnerTs,
        prevClockTs: winnerPrev,
        prevHash: winnerPrevHash,
        conflict,
      };
    }

    // 等时间戳且值不同：方向无关确定性收敛（安全优先，否则按规范序列化字典序）+ 记录冲突
    const safety = safetyPick?.(localVal, remoteVal) ?? null;
    const localWins = safety ? safety === 'local' : cLocal >= cRemote;
    const winnerVal = localWins ? localVal : remoteVal;
    const loserVal = localWins ? remoteVal : localVal;
    return {
      value: winnerVal,
      clockTs: localClockTs,
      prevClockTs: localWins ? localPrevClockTs : remotePrevClockTs,
      prevHash: localWins ? localPrevHash : remotePrevHash,
      conflict: {
        id: makeMergeConflictId({
          entityType,
          entityId,
          field,
          valueA: localVal,
          valueB: remoteVal,
          tsA: localClockTs,
          tsB: remoteClockTs,
        }),
        entityType,
        entityId,
        entityBornAt,
        field,
        reason: 'equal-timestamp',
        status: 'open',
        keptValue: winnerVal,
        discardedValue: loserVal,
        keptUpdatedAt: localClockTs,
        discardedUpdatedAt: remoteClockTs,
        detectedAt: now,
        updatedAt: now,
      },
    };
  }

  // 至少一侧为旧版 v1 或经旧客户端修改：采用保守可逆比较
  const effLocalTs = localLegacyMutated ? localUpdatedAt : (localClockTs ?? localUpdatedAt);
  const effRemoteTs = remoteLegacyMutated ? remoteUpdatedAt : (remoteClockTs ?? remoteUpdatedAt);

  // 安全优先钩子（如回收站软删除不被无时钟的旧活跃记录复活）
  const safety = safetyPick?.(localVal, remoteVal) ?? null;
  if (safety) {
    const localWins = safety === 'local';
    const winnerVal = localWins ? localVal : remoteVal;
    const loserVal = localWins ? remoteVal : localVal;
    const winnerTs = localWins ? effLocalTs : effRemoteTs;
    const loserTs = localWins ? effRemoteTs : effLocalTs;
    const conflict: MergeConflictRecord | undefined =
      loserTs >= winnerTs
        ? {
            id: makeMergeConflictId({
              entityType,
              entityId,
              field,
              valueA: localVal,
              valueB: remoteVal,
              tsA: effLocalTs,
              tsB: effRemoteTs,
            }),
            entityType,
            entityId,
            entityBornAt,
            field,
            reason: 'ambiguous-legacy',
            status: 'open',
            keptValue: winnerVal,
            discardedValue: loserVal,
            keptUpdatedAt: winnerTs,
            discardedUpdatedAt: loserTs,
            detectedAt: now,
            updatedAt: now,
          }
        : undefined;
    return {
      value: winnerVal,
      clockTs: localWins ? localClockTs : remoteClockTs,
      prevClockTs: localWins ? localPrevClockTs : remotePrevClockTs,
      prevHash: localWins ? localPrevHash : remotePrevHash,
      conflict,
    };
  }

  let localWins: boolean;
  let reason: MergeConflictRecord['reason'] = 'ambiguous-legacy';
  if (effLocalTs !== effRemoteTs) {
    localWins = effLocalTs > effRemoteTs;
  } else {
    localWins = cLocal >= cRemote;
    reason = 'equal-timestamp';
  }

  const winnerVal = localWins ? localVal : remoteVal;
  const loserVal = localWins ? remoteVal : localVal;
  const winnerTs = localWins ? effLocalTs : effRemoteTs;
  const loserTs = localWins ? effRemoteTs : effLocalTs;

  // 双方都有非空异值，或者同时间戳分叉时记录冲突供恢复
  const shouldRecordConflict =
    effLocalTs === effRemoteTs || (isMeaningfulValue(localVal) && isMeaningfulValue(remoteVal));

  return {
    value: winnerVal,
    clockTs: localWins ? localClockTs : remoteClockTs,
    prevClockTs: localWins ? localPrevClockTs : remotePrevClockTs,
    prevHash: localWins ? localPrevHash : remotePrevHash,
    conflict: shouldRecordConflict
      ? {
          id: makeMergeConflictId({
            entityType,
            entityId,
            field,
            valueA: localVal,
            valueB: remoteVal,
            tsA: effLocalTs,
            tsB: effRemoteTs,
          }),
          entityType,
          entityId,
          entityBornAt,
          field,
          reason,
          status: 'open',
          keptValue: winnerVal,
          discardedValue: loserVal,
          keptUpdatedAt: winnerTs,
          discardedUpdatedAt: loserTs,
          detectedAt: now,
          updatedAt: now,
        }
      : undefined,
  };
}

function mergeBookmarkTags(params: {
  entityId: string;
  entityBornAt: number;
  local: BookmarkRecord;
  remote: BookmarkRecord;
  localLegacy: boolean;
  remoteLegacy: boolean;
  now: number;
}): {
  tags: string[];
  tagMeta?: Record<string, TagMetaEntry>;
  clockTs?: number;
  prevClockTs?: number;
  prevHash?: string;
  conflicts: MergeConflictRecord[];
} {
  const { entityId, entityBornAt, local, remote, localLegacy, remoteLegacy, now } = params;
  const localHasMeta = Boolean(local.tagMeta && !localLegacy);
  const remoteHasMeta = Boolean(remote.tagMeta && !remoteLegacy);
  const conflicts: MergeConflictRecord[] = [];

  // 情形 1：双侧均持有 tagMeta（精确 LWW 集合，同刻平局不复活删除并记录候选）
  if (localHasMeta && remoteHasMeta) {
    const lMeta = local.tagMeta!;
    const rMeta = remote.tagMeta!;
    const keys = new Set<string>([...Object.keys(lMeta), ...Object.keys(rMeta)]);
    for (const raw of local.tags) {
      const k = cleanTagText(raw).toLowerCase();
      if (k) keys.add(k);
    }
    for (const raw of remote.tags) {
      const k = cleanTagText(raw).toLowerCase();
      if (k) keys.add(k);
    }

    const mergedMeta: Record<string, TagMetaEntry> = {};
    const activeEntries: Array<{ tag: string; addedAt: number }> = [];
    const equalTieTags: Array<{ key: string; tag: string; ts: number }> = [];

    for (const key of keys) {
      const le = lMeta[key];
      const re = rMeta[key];
      const lAdded =
        le?.addedAt ??
        (local.tags.some((t) => cleanTagText(t).toLowerCase() === key) ? local.createdAt : 0);
      const rAdded =
        re?.addedAt ??
        (remote.tags.some((t) => cleanTagText(t).toLowerCase() === key) ? remote.createdAt : 0);
      const lRemoved = le?.removedAt ?? 0;
      const rRemoved = re?.removedAt ?? 0;

      const addedAt = Math.max(lAdded, rAdded);
      const removedAt = Math.max(lRemoved, rRemoved);

      const lTag = le?.tag ?? local.tags.find((t) => cleanTagText(t).toLowerCase() === key) ?? '';
      const rTag = re?.tag ?? remote.tags.find((t) => cleanTagText(t).toLowerCase() === key) ?? '';
      let chosenTag: string;
      if (lTag && rTag) {
        if (lAdded !== rAdded) chosenTag = lAdded > rAdded ? lTag : rTag;
        else chosenTag = lTag.localeCompare(rTag) <= 0 ? lTag : rTag;
      } else {
        chosenTag = lTag || rTag;
      }
      if (!chosenTag) continue;

      mergedMeta[key] = {
        tag: chosenTag,
        ...(addedAt > 0 ? { addedAt } : {}),
        ...(removedAt > 0 ? { removedAt } : {}),
      };

      if (addedAt > removedAt) {
        activeEntries.push({ tag: chosenTag, addedAt });
      } else if (addedAt > 0 && addedAt === removedAt) {
        // 同刻删增平局：不静默复活删除，保留移除态并按单标签生成原子待确认候选
        equalTieTags.push({ key, tag: chosenTag, ts: addedAt });
      }
    }

    activeEntries.sort((a, b) => a.addedAt - b.addedAt || a.tag.localeCompare(b.tag, 'zh-CN'));
    const nextTags = activeEntries.map((e) => e.tag);

    equalTieTags.sort((a, b) => a.tag.localeCompare(b.tag, 'zh-CN'));
    for (const item of equalTieTags) {
      conflicts.push({
        id: makeMergeConflictId({
          entityType: 'bookmark',
          entityId,
          field: 'tags',
          valueA: { tag: item.key, active: false },
          valueB: { tag: item.key, candidate: item.tag },
          tsA: item.ts,
          tsB: item.ts,
        }),
        entityType: 'bookmark',
        entityId,
        entityBornAt,
        field: 'tags',
        reason: 'equal-timestamp',
        status: 'open',
        keptValue: { removed: [item.tag] },
        discardedValue: { added: [item.tag] },
        keptUpdatedAt: item.ts,
        discardedUpdatedAt: item.ts,
        detectedAt: now,
        updatedAt: now,
      });
    }

    const clockTs = maxOptional(local.fieldTimestamps?.tags, remote.fieldTimestamps?.tags);
    const localPick = (local.fieldTimestamps?.tags ?? 0) >= (remote.fieldTimestamps?.tags ?? 0);
    const prevClockTs = localPick
      ? local.fieldPrevTimestamps?.tags
      : remote.fieldPrevTimestamps?.tags;
    const prevHash = localPick ? local.fieldPrevHashes?.tags : remote.fieldPrevHashes?.tags;

    return { tags: nextTags, tagMeta: mergedMeta, clockTs, prevClockTs, prevHash, conflicts };
  }

  // 情形 2：单侧持有 tagMeta，另一侧为纯旧版 v1
  if (localHasMeta !== remoteHasMeta) {
    const metaSide = localHasMeta ? local : remote;
    const legacySide = localHasMeta ? remote : local;
    const meta = metaSide.tagMeta!;
    const legUpdatedAt = legacySide.updatedAt;
    const legMap = new Map<string, string>();
    for (const raw of legacySide.tags) {
      const cleaned = cleanTagText(raw);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!legMap.has(key)) legMap.set(key, cleaned);
    }

    const keys = new Set<string>([...Object.keys(meta), ...legMap.keys()]);
    const mergedMeta: Record<string, TagMetaEntry> = {};
    const activeEntries: Array<{ tag: string; addedAt: number }> = [];
    const candidates: Array<{ key: string; tag: string; sourceTs: number }> = [];

    for (const key of keys) {
      const m = meta[key];
      const legTag = legMap.get(key);
      const inLeg = legTag !== undefined;
      const mAdded = m?.addedAt ?? 0;
      const mRemoved = m?.removedAt ?? 0;
      const mActive = mAdded > mRemoved;
      const mExplicitRemoved = mRemoved >= mAdded && mRemoved > 0;

      if (m) mergedMeta[key] = { ...m };

      if (mActive && inLeg) {
        activeEntries.push({ tag: m!.tag, addedAt: mAdded });
      } else if (mExplicitRemoved && inLeg) {
        // 显式删除不被纯旧包复活；若旧包更新时间 >= removedAt，记入单标签原子候选
        if (legUpdatedAt >= mRemoved) {
          candidates.push({ key, tag: m?.tag ?? legTag, sourceTs: legUpdatedAt });
        }
      } else if (mActive && !inLeg) {
        if (mAdded > legUpdatedAt) {
          activeEntries.push({ tag: m!.tag, addedAt: mAdded });
        } else {
          candidates.push({ key, tag: m!.tag, sourceTs: mAdded });
        }
      } else if (!m && inLeg) {
        candidates.push({ key, tag: legTag, sourceTs: legUpdatedAt });
      }
    }

    activeEntries.sort((a, b) => a.addedAt - b.addedAt || a.tag.localeCompare(b.tag, 'zh-CN'));
    const nextTags = activeEntries.map((e) => e.tag);

    candidates.sort((a, b) => a.tag.localeCompare(b.tag, 'zh-CN'));
    for (const item of candidates) {
      conflicts.push({
        id: makeMergeConflictId({
          entityType: 'bookmark',
          entityId,
          field: 'tags',
          valueA: { tag: item.key, active: false },
          valueB: { tag: item.key, candidate: item.tag },
          tsA: item.sourceTs,
          tsB: item.sourceTs,
        }),
        entityType: 'bookmark',
        entityId,
        entityBornAt,
        field: 'tags',
        reason: 'ambiguous-legacy',
        status: 'open',
        keptValue: { tag: item.tag, active: false },
        discardedValue: { candidates: [item.tag] },
        keptUpdatedAt: item.sourceTs,
        discardedUpdatedAt: item.sourceTs,
        detectedAt: now,
        updatedAt: now,
      });
    }

    return {
      tags: nextTags,
      tagMeta: mergedMeta,
      clockTs: metaSide.fieldTimestamps?.tags,
      prevClockTs: metaSide.fieldPrevTimestamps?.tags,
      prevHash: metaSide.fieldPrevHashes?.tags,
      conflicts,
    };
  }

  // 情形 3：纯旧版 v1 vs 纯旧版 v1（无 tagMeta、无共同历史）：固定取精确交集，对称差集按单标签原子候选去重（重放任意旧包不漂移、不重复）
  const lMap = new Map<string, string>();
  for (const raw of local.tags) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!lMap.has(key)) lMap.set(key, cleaned);
  }
  const rMap = new Map<string, string>();
  for (const raw of remote.tags) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!rMap.has(key)) rMap.set(key, cleaned);
  }

  const intersection: string[] = [];
  const symDiff: Array<{ key: string; tag: string; sourceTs: number }> = [];
  const allKeys = new Set<string>([...lMap.keys(), ...rMap.keys()]);

  for (const key of allKeys) {
    const lt = lMap.get(key);
    const rt = rMap.get(key);
    if (lt && rt) {
      intersection.push(lt.localeCompare(rt) <= 0 ? lt : rt);
    } else if (lt) {
      symDiff.push({ key, tag: lt, sourceTs: local.updatedAt });
    } else if (rt) {
      symDiff.push({ key, tag: rt, sourceTs: remote.updatedAt });
    }
  }

  intersection.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  symDiff.sort((a, b) => a.tag.localeCompare(b.tag, 'zh-CN'));

  for (const item of symDiff) {
    conflicts.push({
      id: makeMergeConflictId({
        entityType: 'bookmark',
        entityId,
        field: 'tags',
        valueA: { tag: item.key, active: false },
        valueB: { tag: item.key, candidate: item.tag },
        tsA: item.sourceTs,
        tsB: item.sourceTs,
      }),
      entityType: 'bookmark',
      entityId,
      entityBornAt,
      field: 'tags',
      reason: 'ambiguous-legacy',
      status: 'open',
      keptValue: { tag: item.tag, active: false },
      discardedValue: { candidates: [item.tag] },
      keptUpdatedAt: item.sourceTs,
      discardedUpdatedAt: item.sourceTs,
      detectedAt: now,
      updatedAt: now,
    });
  }

  return { tags: intersection, conflicts };
}

/**
 * 冲突安全的字段级备份合并（单 Dexie 7 表 rw 事务原子提交，失败全量回滚）：
 * - 字段级时钟与 tagMeta 保留双向及等时间戳独立修改
 * - 同字段冲突按方案 A 保持主值干净、结构化留存 mergeConflicts（绝不自动执行外部冲突指令）
 * - 永久删除墓碑与 purgedBefore 边界阻止旧备份与旧快照复活；远端墓碑命中本地活项时可逆隔离至回收站（豁免自动清理）
 */
export async function mergeBackupPayload(
  payload: VaultBackupPayload,
  db: VaultDatabase = vaultDb,
): Promise<MergeBackupResult> {
  if (!payload || typeof payload !== 'object') {
    throw new Error('无效的备份数据包');
  }

  let importedFolders = 0;
  let importedBookmarks = 0;
  let importedSnapshots = 0;
  let conflictCount = 0;
  let quarantinedCount = 0;
  const now = Date.now();

  // 事务前预解压可能被远端重建新代替换的本机旧快照（纯只读预处理，避免在 Dexie rw 事务内等待非 IndexedDB 异步流）
  const preDecompressedOldSnapshots = new Map<
    string,
    { capturedAt: number; byteLength: number; markdown: string }
  >();
  for (const rawBookmark of payload.bookmarks ?? []) {
    if (
      rawBookmark &&
      typeof rawBookmark.id === 'string' &&
      typeof rawBookmark.purgedBefore === 'number' &&
      provesSupersedesDeletion(rawBookmark, rawBookmark.purgedBefore)
    ) {
      const existingSnap = await db.snapshots.get(rawBookmark.id);
      if (existingSnap && existingSnap.compressed.byteLength > 0) {
        try {
          const markdown = await decompressText(existingSnap.compressed);
          preDecompressedOldSnapshots.set(rawBookmark.id, {
            capturedAt: existingSnap.capturedAt,
            byteLength: existingSnap.compressed.byteLength,
            markdown,
          });
        } catch {
          // 解压失败时仍保留原始 gzipBase64，不阻断主流程
        }
      }
    }
  }

  // 在进入 IndexedDB 读写事务前完成所有 gzip 解压与结构白名单校验，防止 DecompressionStream 导致 PrematureCommitError
  const preparedSnapshots = new Map<string, import('@/types').SnapshotRecord>();
  for (const snap of payload.snapshots ?? []) {
    if (
      typeof snap.gzipBase64 !== 'string' ||
      snap.gzipBase64.length === 0 ||
      snap.gzipBase64.length > SNAPSHOT_LIMITS.maxBackupBase64Chars
    ) {
      continue;
    }
    const compressed = base64ToBytes(snap.gzipBase64);
    if (
      compressed.byteLength === 0 ||
      compressed.byteLength > SNAPSHOT_LIMITS.maxCompressedMarkdownBytes
    ) {
      continue;
    }
    let decompressedMd: string;
    try {
      decompressedMd = await decompressTextWithLimit(compressed, SNAPSHOT_LIMITS.maxMarkdownBytes);
    } catch {
      continue;
    }

    const record: import('@/types').SnapshotRecord = {
      bookmarkId: snap.bookmarkId,
      format: 'md-gzip',
      compressed,
      rawCharCount:
        typeof snap.rawCharCount === 'number' && snap.rawCharCount > 0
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
      snap.structureDegraded === true ||
      (typeof snap.structureGzipBase64 === 'string' && snap.structureGzipBase64.length > 0);
    if (declaresStructure) {
      if (snap.structureDegraded === true && !snap.structureGzipBase64) {
        record.structureDegraded = true;
        record.structureDegradeReason =
          typeof snap.structureDegradeReason === 'string' && snap.structureDegradeReason
            ? snap.structureDegradeReason
            : '备份中的附加结构已降级，已回退 Markdown 显示';
      } else if (
        typeof snap.structureGzipBase64 !== 'string' ||
        snap.structureGzipBase64.length === 0
      ) {
        record.structureDegraded = true;
        record.structureDegradeReason = '备份声明包含附加结构但数据缺失，已回退 Markdown 显示';
      } else if (snap.structureGzipBase64.length > SNAPSHOT_LIMITS.maxBackupBase64Chars) {
        record.structureDegraded = true;
        record.structureDegradeReason = '附加结构数据超出备份上限，已回退 Markdown 显示';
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

    const prev = preparedSnapshots.get(snap.bookmarkId);
    if (!prev || record.capturedAt > prev.capturedAt) {
      preparedSnapshots.set(snap.bookmarkId, record);
    }
  }

  await db.transaction(
    'rw',
    [
      db.folders,
      db.bookmarks,
      db.snapshots,
      db.snapshotHistory,
      db.tombstones,
      db.mergeConflicts,
      db.nativeIgnored,
      db.aiQueue,
      db.nativeCleanupGrant,
      db.nativeCleanupQueue,
    ],
    async () => {
      await db.nativeCleanupGrant.clear();
      await db.nativeCleanupQueue.clear();
      // 默认分类初始化纳入同一事务，确保空库导入失败时零残留
      await ensureDefaultFolders(db);

      const existingTombs = await db.tombstones.toArray();
      const tombstoneMap = new Map<string, TombstoneRecord>(existingTombs.map((t) => [t.id, t]));

      // Phase 1：合并远端永久删除墓碑（对本地活项实施可逆隔离，绝不直接抹除本地编辑与快照）
      for (const rawTomb of payload.tombstones ?? []) {
        if (
          !rawTomb ||
          (rawTomb.kind !== 'bookmark' && rawTomb.kind !== 'folder') ||
          typeof rawTomb.targetId !== 'string' ||
          !rawTomb.targetId ||
          typeof rawTomb.deletedAt !== 'number' ||
          !Number.isFinite(rawTomb.deletedAt)
        ) {
          continue;
        }
        const tombId = makeTombstoneId(rawTomb.kind, rawTomb.targetId);
        const normalizedTomb: TombstoneRecord = {
          id: tombId,
          kind: rawTomb.kind,
          targetId: rawTomb.targetId,
          deletedAt: rawTomb.deletedAt,
          ...(rawTomb.targetFolderId ? { targetFolderId: rawTomb.targetFolderId } : {}),
        };

        if (rawTomb.kind === 'bookmark') {
          const local = await db.bookmarks.get(rawTomb.targetId);
          if (local) {
            if (provesSupersedesDeletion(local, rawTomb.deletedAt)) {
              const nextPurgedBefore = Math.max(local.purgedBefore ?? 0, rawTomb.deletedAt);
              if (nextPurgedBefore !== local.purgedBefore) {
                await db.bookmarks.put({ ...local, purgedBefore: nextPurgedBefore });
              }
              continue;
            }

            // 本地活项或普通回收站项：可逆隔离（加独立隔离标记以豁免 30 天自动清理），保留全部本地字段与快照
            const wasAlreadyQuarantined = Boolean(local.quarantinedByTombstoneAt);
            const nextQuarantineAt = Math.max(
              local.quarantinedByTombstoneAt ?? 0,
              rawTomb.deletedAt,
            );
            const nextDeletedAt = Math.max(local.deletedAt ?? 0, rawTomb.deletedAt);
            const nextDeletedClock = Math.max(
              local.fieldTimestamps?.deletedAt ?? 0,
              rawTomb.deletedAt,
            );
            const nextFieldTimestamps: BookmarkFieldTimestamps = {
              ...(local.fieldTimestamps ?? {}),
              deletedAt: nextDeletedClock,
            };
            const cancelledAi = local.aiStatus === 'pending' || local.aiStatus === 'processing';
            const quarantined: BookmarkRecord = {
              ...local,
              deletedAt: nextDeletedAt,
              quarantinedByTombstoneAt: nextQuarantineAt,
              aiStatus: cancelledAi ? 'skipped' : local.aiStatus,
              updatedAt: Math.max(local.updatedAt, rawTomb.deletedAt),
              fieldTimestamps: nextFieldTimestamps,
            };
            await db.bookmarks.put(quarantined);
            await db.aiQueue.where('bookmarkId').equals(local.id).delete();

            const prevTomb = tombstoneMap.get(tombId);
            const mergedTomb: TombstoneRecord =
              prevTomb && prevTomb.deletedAt >= normalizedTomb.deletedAt
                ? prevTomb
                : normalizedTomb;
            await db.tombstones.put(mergedTomb);
            tombstoneMap.set(tombId, mergedTomb);

            if (!wasAlreadyQuarantined) {
              quarantinedCount++;
            }

            const lifecycleConflict: MergeConflictRecord = {
              id: makeMergeConflictId({
                entityType: 'bookmark',
                entityId: local.id,
                field: 'lifecycle',
                valueA: { quarantined: true, deletedAt: rawTomb.deletedAt },
                valueB: { note: local.note, title: local.title, updatedAt: local.updatedAt },
                tsA: rawTomb.deletedAt,
                tsB: local.updatedAt,
              }),
              entityType: 'bookmark',
              entityId: local.id,
              field: 'lifecycle',
              reason: 'remote-tombstone-vs-local-live',
              status: 'open',
              keptValue: { quarantined: true, deletedAt: rawTomb.deletedAt },
              discardedValue: { note: local.note, title: local.title, updatedAt: local.updatedAt },
              keptUpdatedAt: rawTomb.deletedAt,
              discardedUpdatedAt: local.updatedAt,
              detectedAt: now,
              updatedAt: now,
            };
            if (await recordConflictIfNewInTx(db, lifecycleConflict)) {
              conflictCount++;
            }
          } else {
            const prevTomb = tombstoneMap.get(tombId);
            if (!prevTomb || normalizedTomb.deletedAt > prevTomb.deletedAt) {
              await db.tombstones.put(normalizedTomb);
              tombstoneMap.set(tombId, normalizedTomb);
            }
            // 本地无此书签：清理可能残留的旧冲突避免泄露
            const staleConflicts = await db.mergeConflicts
              .where('[entityType+entityId]')
              .equals(['bookmark', rawTomb.targetId])
              .toArray();
            if (staleConflicts.length > 0) {
              await db.mergeConflicts.bulkDelete(staleConflicts.map((c) => c.id));
            }
          }
        } else {
          // 分类墓碑（系统 inbox 不可删除）
          if (rawTomb.targetId === 'inbox') continue;
          const localFolder = await db.folders.get(rawTomb.targetId);
          if (localFolder) {
            if (provesSupersedesDeletion(localFolder, rawTomb.deletedAt)) {
              const nextPurgedBefore = Math.max(localFolder.purgedBefore ?? 0, rawTomb.deletedAt);
              if (nextPurgedBefore !== localFolder.purgedBefore) {
                await db.folders.put({ ...localFolder, purgedBefore: nextPurgedBefore });
              }
              continue;
            }
            const targetFolderId =
              rawTomb.targetFolderId && (await db.folders.get(rawTomb.targetFolderId))
                ? rawTomb.targetFolderId
                : 'inbox';
            const affectedBookmarks = await db.bookmarks
              .where('folderId')
              .equals(localFolder.id)
              .toArray();
            if (affectedBookmarks.length > 0) {
              await db.bookmarks.bulkPut(
                affectedBookmarks.map((b) => ({
                  ...b,
                  folderId: targetFolderId,
                  updatedAt: Math.max(b.updatedAt, rawTomb.deletedAt),
                })),
              );
            }
            if (
              affectedBookmarks.length > 0 ||
              (localFolder.updatedAt ?? localFolder.createdAt) > rawTomb.deletedAt
            ) {
              const folderConflict: MergeConflictRecord = {
                id: makeMergeConflictId({
                  entityType: 'folder',
                  entityId: localFolder.id,
                  field: 'lifecycle',
                  valueA: { deletedAt: rawTomb.deletedAt, targetFolderId },
                  valueB: {
                    name: localFolder.name,
                    description: localFolder.description,
                    icon: localFolder.icon,
                  },
                  tsA: rawTomb.deletedAt,
                  tsB: localFolder.updatedAt ?? localFolder.createdAt,
                }),
                entityType: 'folder',
                entityId: localFolder.id,
                field: 'lifecycle',
                reason: 'remote-folder-tombstone',
                status: 'open',
                keptValue: { deletedAt: rawTomb.deletedAt, targetFolderId },
                discardedValue: {
                  name: localFolder.name,
                  description: localFolder.description,
                  icon: localFolder.icon,
                },
                keptUpdatedAt: rawTomb.deletedAt,
                discardedUpdatedAt: localFolder.updatedAt ?? localFolder.createdAt,
                detectedAt: now,
                updatedAt: now,
              };
              if (await recordConflictIfNewInTx(db, folderConflict)) {
                conflictCount++;
              }
            }
            await db.folders.delete(localFolder.id);
          }

          const prevTomb = tombstoneMap.get(tombId);
          if (!prevTomb || normalizedTomb.deletedAt > prevTomb.deletedAt) {
            await db.tombstones.put(normalizedTomb);
            tombstoneMap.set(tombId, normalizedTomb);
          }
        }
      }

      // Phase 2：合并分类（支持字段级合并、同名异 ID 映射、墓碑防复活）
      const aliases = new Map<string, string>();
      const staleIncarnationFolderIds = new Set<string>();
      const folderTombTarget = new Map<string, string>();
      for (const tomb of tombstoneMap.values()) {
        if (tomb.kind === 'folder') {
          folderTombTarget.set(tomb.targetId, tomb.targetFolderId ?? 'inbox');
        }
      }

      for (const folder of payload.folders ?? []) {
        const fTomb = tombstoneMap.get(makeTombstoneId('folder', folder.id));
        if (fTomb) {
          if (provesSupersedesDeletion(folder, fTomb.deletedAt)) {
            await db.tombstones.delete(fTomb.id);
            tombstoneMap.delete(fTomb.id);
          } else {
            aliases.set(folder.id, fTomb.targetFolderId ?? 'inbox');
            continue;
          }
        }

        const existing = await db.folders.get(folder.id);
        if (!existing) {
          const sameName = await db.folders.where('name').equalsIgnoreCase(folder.name).first();
          if (sameName) {
            aliases.set(folder.id, sameName.id);
          } else {
            await db.folders.put(folder);
            importedFolders++;
          }
          continue;
        }

        // 旧代分类隔离
        if (existing.purgedBefore && effectiveBornAt(folder) <= existing.purgedBefore) {
          staleIncarnationFolderIds.add(folder.id);
          continue;
        }

        const localUntouched = isUntouchedDefaultFolder(existing);
        const remoteUntouched = isUntouchedDefaultFolder(folder);
        if (remoteUntouched && !localUntouched) {
          continue;
        }

        const localUpdatedAt = localUntouched ? 0 : (existing.updatedAt ?? existing.createdAt ?? 0);
        const remoteUpdatedAt = remoteUntouched ? 0 : (folder.updatedAt ?? folder.createdAt ?? 0);
        const localLegacy = isLegacyMutatedFolder(existing);
        const remoteLegacy = isLegacyMutatedFolder(folder);

        const nextFieldTimestamps: FolderFieldTimestamps = {
          ...(existing.fieldTimestamps ?? {}),
        };
        const nextFieldPrev: FolderFieldTimestamps = {
          ...(existing.fieldPrevTimestamps ?? {}),
        };
        const nextFieldPrevHashes: FolderFieldHashes = {
          ...(existing.fieldPrevHashes ?? {}),
        };
        let hasClocks = Boolean(existing.fieldTimestamps || folder.fieldTimestamps);
        let hasPrev = Boolean(existing.fieldPrevTimestamps || folder.fieldPrevTimestamps);
        let hasPrevHashes = Boolean(existing.fieldPrevHashes || folder.fieldPrevHashes);

        const folderBornAt = Math.max(effectiveBornAt(existing), effectiveBornAt(folder));
        const folderFields: FolderFieldGroup[] = ['name', 'description', 'icon', 'color', 'order'];
        const resolved: Partial<Record<FolderFieldGroup, unknown>> = {};

        for (const field of folderFields) {
          const res = resolveFieldValue({
            entityType: 'folder',
            entityId: existing.id,
            entityBornAt: folderBornAt,
            field,
            localVal: existing[field],
            remoteVal: folder[field],
            localClockTs: localUntouched ? 0 : existing.fieldTimestamps?.[field],
            remoteClockTs: remoteUntouched ? 0 : folder.fieldTimestamps?.[field],
            localPrevClockTs: existing.fieldPrevTimestamps?.[field],
            remotePrevClockTs: folder.fieldPrevTimestamps?.[field],
            localPrevHash: existing.fieldPrevHashes?.[field],
            remotePrevHash: folder.fieldPrevHashes?.[field],
            localUpdatedAt,
            remoteUpdatedAt,
            localLegacyMutated: localUntouched ? false : localLegacy,
            remoteLegacyMutated: remoteUntouched ? false : remoteLegacy,
            localKeyPresent: hasOwnKey(existing, field),
            remoteKeyPresent: hasOwnKey(folder, field),
            now,
          });
          resolved[field] = res.value;
          if (typeof res.clockTs === 'number' && res.clockTs > 0) {
            nextFieldTimestamps[field] = res.clockTs;
            hasClocks = true;
          }
          if (typeof res.prevClockTs === 'number') {
            nextFieldPrev[field] = res.prevClockTs;
            hasPrev = true;
          }
          if (typeof res.prevHash === 'string') {
            nextFieldPrevHashes[field] = res.prevHash;
            hasPrevHashes = true;
          }
          if (res.conflict && (await recordConflictIfNewInTx(db, res.conflict))) {
            conflictCount++;
          }
        }

        let finalName = existing.isSystem
          ? existing.name
          : typeof resolved.name === 'string' && resolved.name.trim()
            ? resolved.name
            : existing.name;
        if (finalName.toLowerCase() !== existing.name.toLowerCase()) {
          const nameConflict = await db.folders.where('name').equalsIgnoreCase(finalName).first();
          if (nameConflict && nameConflict.id !== existing.id) {
            finalName = existing.name;
          }
        }

        const nextFolder: FolderRecord = {
          ...existing,
          name: finalName,
          description: resolved.description as string | undefined,
          icon: (resolved.icon as FolderRecord['icon']) ?? existing.icon,
          color: (resolved.color as string | undefined) ?? existing.color,
          order: existing.isSystem
            ? 0
            : typeof resolved.order === 'number'
              ? resolved.order
              : existing.order,
          updatedAt: Math.max(
            existing.updatedAt ?? existing.createdAt ?? 0,
            folder.updatedAt ?? folder.createdAt ?? 0,
          ),
          recreatedAt: maxOptional(existing.recreatedAt, folder.recreatedAt),
          purgedBefore: maxOptional(existing.purgedBefore, folder.purgedBefore),
          ...(hasClocks ? { fieldTimestamps: nextFieldTimestamps } : {}),
          ...(hasPrev ? { fieldPrevTimestamps: nextFieldPrev } : {}),
          ...(hasPrevHashes ? { fieldPrevHashes: nextFieldPrevHashes } : {}),
        };

        if (stableStringify(nextFolder) !== stableStringify(existing)) {
          await db.folders.put(nextFolder);
          importedFolders++;
        }
      }

      // Phase 3：合并书签（墓碑 / nativeIgnored / purgedBefore / 字段级时钟 / 标签 LWW / 私信保护）
      const affected = new Set<string>();
      const blockedBookmarkIds = new Set<string>();
      const staleIncarnationBookmarkIds = new Set<string>();
      const folderIds = new Set(await db.folders.toCollection().primaryKeys());

      const resolveValidFolderId = (rawFolderId: string): string => {
        const mapped = aliases.get(rawFolderId) ?? rawFolderId;
        if (folderIds.has(mapped)) return mapped;
        const tombTarget = folderTombTarget.get(rawFolderId);
        if (tombTarget) {
          const mappedTarget = aliases.get(tombTarget) ?? tombTarget;
          if (folderIds.has(mappedTarget)) return mappedTarget;
        }
        return 'inbox';
      };

      for (const rawBookmark of payload.bookmarks ?? []) {
        const sanitizedSource = sanitizeIncomingSource(rawBookmark.source);
        const sanitizedImportedAt = validTimestamp(rawBookmark.importedAt);
        const incoming = withTagNames({
          ...rawBookmark,
          source: sanitizedSource,
          importedAt: sanitizedImportedAt,
        });
        const existing = await db.bookmarks.get(incoming.id);
        const tomb = tombstoneMap.get(makeTombstoneId('bookmark', incoming.id));
        const ignored = await db.nativeIgnored.get(incoming.id);

        // 3a. 命中永久删除墓碑：必须同时具备 recreatedAt > deletedAt 且 purgedBefore >= deletedAt 证据才允许自动激活
        if (tomb) {
          const hasExplicitRecreate = provesSupersedesDeletion(incoming, tomb.deletedAt);
          if (!hasExplicitRecreate) {
            blockedBookmarkIds.add(incoming.id);
            const incomingClaimedTs = Math.max(incoming.recreatedAt ?? 0, incoming.createdAt ?? 0);
            if (!existing && incomingClaimedTs > tomb.deletedAt) {
              const ambigConflict: MergeConflictRecord = {
                id: makeMergeConflictId({
                  entityType: 'bookmark',
                  entityId: incoming.id,
                  field: 'lifecycle',
                  valueA: { deletedAt: tomb.deletedAt },
                  valueB: {
                    title: incoming.title,
                    note: incoming.note,
                    createdAt: incoming.createdAt,
                    recreatedAt: incoming.recreatedAt,
                    purgedBefore: incoming.purgedBefore,
                  },
                  tsA: tomb.deletedAt,
                  tsB: incomingClaimedTs,
                }),
                entityType: 'bookmark',
                entityId: incoming.id,
                field: 'lifecycle',
                reason: 'tombstone-ambiguous-recreate',
                status: 'open',
                keptValue: { deletedAt: tomb.deletedAt },
                discardedValue: {
                  title: incoming.title,
                  note: incoming.note,
                  createdAt: incoming.createdAt,
                  recreatedAt: incoming.recreatedAt,
                  purgedBefore: incoming.purgedBefore,
                },
                keptUpdatedAt: tomb.deletedAt,
                discardedUpdatedAt: incomingClaimedTs,
                detectedAt: now,
                updatedAt: now,
              };
              if (await recordConflictIfNewInTx(db, ambigConflict)) {
                conflictCount++;
              }
            }
            continue;
          }
          // 合法明确重建（已证知晓本次及更早删除）：清除旧墓碑，继续合并
          await db.tombstones.delete(tomb.id);
          tombstoneMap.delete(tomb.id);
        }

        // 3b. 本地无活项、无墓碑但命中 nativeIgnored：缺少明确 recreatedAt 证据一律阻止自动激活
        if (!existing && !tomb && ignored) {
          if (typeof incoming.recreatedAt !== 'number') {
            blockedBookmarkIds.add(incoming.id);
            const ignoredConflict: MergeConflictRecord = {
              id: makeMergeConflictId({
                entityType: 'bookmark',
                entityId: incoming.id,
                field: 'lifecycle',
                valueA: { nativeIgnored: true },
                valueB: {
                  title: incoming.title,
                  note: incoming.note,
                  source: incoming.source,
                  updatedAt: incoming.updatedAt,
                },
                tsA: 0,
                tsB: incoming.updatedAt,
              }),
              entityType: 'bookmark',
              entityId: incoming.id,
              field: 'lifecycle',
              reason: 'native-ignored-ambiguous',
              status: 'open',
              keptValue: { nativeIgnored: true },
              discardedValue: {
                title: incoming.title,
                note: incoming.note,
                source: incoming.source,
                updatedAt: incoming.updatedAt,
              },
              keptUpdatedAt: 0,
              discardedUpdatedAt: incoming.updatedAt,
              detectedAt: now,
              updatedAt: now,
            };
            if (await recordConflictIfNewInTx(db, ignoredConflict)) {
              conflictCount++;
            }
            continue;
          }
        }

        // 3c. purgedBefore 删除边界隔离：旧代记录及其快照/冲突严禁污染重建后的新记录
        if (existing?.purgedBefore && effectiveBornAt(incoming) <= existing.purgedBefore) {
          staleIncarnationBookmarkIds.add(incoming.id);
          continue;
        }

        // 3d. 本地处于远端墓碑未决隔离态且远端未证明覆盖该隔离删除边界：保持隔离不变
        if (
          existing?.quarantinedByTombstoneAt &&
          !provesSupersedesDeletion(incoming, existing.quarantinedByTombstoneAt)
        ) {
          blockedBookmarkIds.add(incoming.id);
          continue;
        }

        affected.add(incoming.id);

        // 3e. 本地不存在该记录：直接落库（不伪造旧记录的 fieldTimestamps / tagMeta）
        if (!existing) {
          const folderId = resolveValidFolderId(incoming.folderId);
          const {
            archivedImageCount: _aic,
            archivedImageBytes: _aib,
            ...incomingWithoutMediaStats
          } = incoming;
          const toStore: BookmarkRecord =
            folderId === incoming.folderId
              ? (incomingWithoutMediaStats as BookmarkRecord)
              : ({ ...incomingWithoutMediaStats, folderId } as BookmarkRecord);
          await db.bookmarks.put(toStore);
          importedBookmarks++;
          continue;
        }

        // 3f. 远端是严格更新的删后重建代（incoming.recreatedAt > incoming.purgedBefore >= local born）：
        // 同事务清理旧代快照、AI 队列与旧代活跃冲突（绝不删除更早轮次已留存的 displaced-old-incarnation 恢复记录），
        // 将本机旧代批注、明文快照与原未决候选统一封装为本机可恢复记录（SettingsCenter 本机 JSON 导出可见，云同步默认绝不回推）
        if (
          typeof incoming.purgedBefore === 'number' &&
          provesSupersedesDeletion(incoming, incoming.purgedBefore) &&
          effectiveBornAt(existing) <= incoming.purgedBefore
        ) {
          const oldSnap = await db.snapshots.get(existing.id);
          const oldSnapBase64 =
            oldSnap && oldSnap.compressed.byteLength > 0
              ? bytesToBase64(oldSnap.compressed)
              : undefined;
          const preSnap = preDecompressedOldSnapshots.get(existing.id);
          const oldSnapMarkdown =
            oldSnap &&
            preSnap &&
            preSnap.capturedAt === oldSnap.capturedAt &&
            preSnap.byteLength === oldSnap.compressed.byteLength
              ? preSnap.markdown
              : undefined;

          await db.snapshots.delete(existing.id);
          await db.snapshotHistory.delete(existing.id);
          await db.aiQueue.where('bookmarkId').equals(existing.id).delete();

          const oldConflicts = await db.mergeConflicts
            .where('[entityType+entityId]')
            .equals(['bookmark', existing.id])
            .toArray();
          const priorOpenConflicts: Array<{
            id: string;
            field: string;
            reason: MergeConflictRecord['reason'];
            keptValue?: unknown;
            discardedValue?: unknown;
            keptUpdatedAt?: number;
            discardedUpdatedAt?: number;
          }> = [];
          const conflictIdsToDelete: string[] = [];
          for (const row of oldConflicts) {
            // 保留更早轮次已留存的被替换旧代恢复记录，连续多次重建绝不互相抹除
            if (row.reason === 'displaced-old-incarnation') continue;
            if (row.status === 'open' && row.reason !== 'remote-tombstone-vs-local-live') {
              priorOpenConflicts.push({
                id: row.id,
                field: row.field,
                reason: row.reason,
                keptValue: row.keptValue,
                discardedValue: row.discardedValue,
                keptUpdatedAt: row.keptUpdatedAt,
                discardedUpdatedAt: row.discardedUpdatedAt,
              });
            }
            conflictIdsToDelete.push(row.id);
          }
          if (conflictIdsToDelete.length > 0) {
            await db.mergeConflicts.bulkDelete(conflictIdsToDelete);
          }

          const folderId = resolveValidFolderId(incoming.folderId);
          const isPrivateMessage =
            existing.isPrivateMessage || incoming.isPrivateMessage
              ? true
              : incoming.isPrivateMessage;
          const {
            archivedImageCount: _aic2,
            archivedImageBytes: _aib2,
            ...incomingRecreateClean
          } = incoming;
          await db.bookmarks.put({
            ...incomingRecreateClean,
            folderId,
            isPrivateMessage,
            hasSnapshot: false,
            snapshotSizeBytes: 0,
            quarantinedByTombstoneAt: undefined,
          });
          importedBookmarks++;

          const displacedPayload = {
            note: existing.note,
            title: existing.title,
            tags: existing.tags,
            folderId: existing.folderId,
            updatedAt: existing.updatedAt,
            ...(oldSnapMarkdown !== undefined ? { snapshotMarkdown: oldSnapMarkdown } : {}),
            ...(oldSnapBase64 && oldSnap
              ? {
                  snapshotGzipBase64: oldSnapBase64,
                  snapshotRawCharCount: oldSnap.rawCharCount,
                  snapshotCapturedAt: oldSnap.capturedAt,
                }
              : {}),
            ...(priorOpenConflicts.length > 0 ? { priorConflicts: priorOpenConflicts } : {}),
          };
          const displacedConflict: MergeConflictRecord = {
            id: makeMergeConflictId({
              entityType: 'bookmark',
              entityId: existing.id,
              field: 'lifecycle',
              valueA: {
                incarnationReplaced: true,
                recreatedAt: incoming.recreatedAt,
                purgedBefore: incoming.purgedBefore,
              },
              valueB: displacedPayload,
              tsA: incoming.recreatedAt!,
              tsB: existing.updatedAt,
            }),
            entityType: 'bookmark',
            entityId: existing.id,
            entityBornAt: effectiveBornAt(existing),
            field: 'lifecycle',
            reason: 'displaced-old-incarnation',
            status: 'open',
            keptValue: {
              incarnationReplaced: true,
              recreatedAt: incoming.recreatedAt,
              purgedBefore: incoming.purgedBefore,
            },
            discardedValue: displacedPayload,
            keptUpdatedAt: incoming.recreatedAt,
            discardedUpdatedAt: existing.updatedAt,
            detectedAt: now,
            updatedAt: now,
          };
          if (await recordConflictIfNewInTx(db, displacedConflict)) {
            conflictCount++;
          }
          continue;
        }

        // 3g. 同代书签：字段级独立合并
        const bookmarkBornAt = Math.max(effectiveBornAt(existing), effectiveBornAt(incoming));
        const localLegacy = isLegacyMutatedBookmark(existing);
        const remoteLegacy = isLegacyMutatedBookmark(incoming);
        const nextFieldTimestamps: BookmarkFieldTimestamps = {
          ...(existing.fieldTimestamps ?? {}),
        };
        const nextFieldPrev: BookmarkFieldTimestamps = {
          ...(existing.fieldPrevTimestamps ?? {}),
        };
        const nextFieldPrevHashes: BookmarkFieldHashes = {
          ...(existing.fieldPrevHashes ?? {}),
        };
        let hasClocks = Boolean(existing.fieldTimestamps || incoming.fieldTimestamps);
        let hasPrev = Boolean(existing.fieldPrevTimestamps || incoming.fieldPrevTimestamps);
        let hasPrevHashes = Boolean(existing.fieldPrevHashes || incoming.fieldPrevHashes);

        const applyFieldClocks = (
          field: BookmarkFieldGroup,
          clockTs?: number,
          prevClockTs?: number,
          prevHash?: string,
        ) => {
          if (typeof clockTs === 'number') {
            nextFieldTimestamps[field] = clockTs;
            hasClocks = true;
          }
          if (typeof prevClockTs === 'number') {
            nextFieldPrev[field] = prevClockTs;
            hasPrev = true;
          }
          if (typeof prevHash === 'string') {
            nextFieldPrevHashes[field] = prevHash;
            hasPrevHashes = true;
          }
        };

        // 1) note
        const noteRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'note',
          localVal: existing.note,
          remoteVal: incoming.note,
          localClockTs: existing.fieldTimestamps?.note,
          remoteClockTs: incoming.fieldTimestamps?.note,
          localPrevClockTs: existing.fieldPrevTimestamps?.note,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.note,
          localPrevHash: existing.fieldPrevHashes?.note,
          remotePrevHash: incoming.fieldPrevHashes?.note,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: hasOwnKey(existing, 'note'),
          remoteKeyPresent: hasOwnKey(rawBookmark, 'note'),
          now,
        });
        applyFieldClocks('note', noteRes.clockTs, noteRes.prevClockTs, noteRes.prevHash);
        if (noteRes.conflict && (await recordConflictIfNewInTx(db, noteRes.conflict))) {
          conflictCount++;
        }

        // 2) readStatus
        const readRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'readStatus',
          localVal: existing.readStatus,
          remoteVal: incoming.readStatus,
          localClockTs: existing.fieldTimestamps?.readStatus,
          remoteClockTs: incoming.fieldTimestamps?.readStatus,
          localPrevClockTs: existing.fieldPrevTimestamps?.readStatus,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.readStatus,
          localPrevHash: existing.fieldPrevHashes?.readStatus,
          remotePrevHash: incoming.fieldPrevHashes?.readStatus,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: true,
          remoteKeyPresent: hasOwnKey(rawBookmark, 'readStatus'),
          now,
        });
        applyFieldClocks('readStatus', readRes.clockTs, readRes.prevClockTs, readRes.prevHash);
        if (readRes.conflict && (await recordConflictIfNewInTx(db, readRes.conflict))) {
          conflictCount++;
        }

        // 3) folderId（先经 aliases 与现存分类映射，消除悬空引用）
        const localFolderResolved = resolveValidFolderId(existing.folderId);
        const remoteFolderResolved = resolveValidFolderId(incoming.folderId);
        const folderRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'folderId',
          localVal: localFolderResolved,
          remoteVal: remoteFolderResolved,
          localClockTs: existing.fieldTimestamps?.folderId,
          remoteClockTs: incoming.fieldTimestamps?.folderId,
          localPrevClockTs: existing.fieldPrevTimestamps?.folderId,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.folderId,
          localPrevHash: existing.fieldPrevHashes?.folderId,
          remotePrevHash: incoming.fieldPrevHashes?.folderId,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: true,
          remoteKeyPresent: hasOwnKey(rawBookmark, 'folderId'),
          now,
        });
        applyFieldClocks('folderId', folderRes.clockTs, folderRes.prevClockTs, folderRes.prevHash);
        if (folderRes.conflict && (await recordConflictIfNewInTx(db, folderRes.conflict))) {
          conflictCount++;
        }
        const finalFolderId = resolveValidFolderId(folderRes.value);

        // 4) starred + starredAt
        const starRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'starred',
          localVal: Boolean(existing.starred),
          remoteVal: Boolean(incoming.starred),
          localClockTs: existing.fieldTimestamps?.starred,
          remoteClockTs: incoming.fieldTimestamps?.starred,
          localPrevClockTs: existing.fieldPrevTimestamps?.starred,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.starred,
          localPrevHash: existing.fieldPrevHashes?.starred,
          remotePrevHash: incoming.fieldPrevHashes?.starred,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: hasOwnKey(existing, 'starred'),
          remoteKeyPresent: hasOwnKey(rawBookmark, 'starred'),
          now,
        });
        applyFieldClocks('starred', starRes.clockTs, starRes.prevClockTs, starRes.prevHash);
        if (starRes.conflict && (await recordConflictIfNewInTx(db, starRes.conflict))) {
          conflictCount++;
        }
        const finalStarred = starRes.value;
        const finalStarredAt = finalStarred
          ? maxOptional(existing.starredAt, incoming.starredAt)
          : undefined;

        // 5) deletedAt（软删除与恢复：平局或活跃侧缺少 deletedAt 时钟时优先保持回收站防错误复活）
        const deletedRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'deletedAt',
          localVal: existing.deletedAt,
          remoteVal: incoming.deletedAt,
          localClockTs: existing.fieldTimestamps?.deletedAt,
          remoteClockTs: incoming.fieldTimestamps?.deletedAt,
          localPrevClockTs: existing.fieldPrevTimestamps?.deletedAt,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.deletedAt,
          localPrevHash: existing.fieldPrevHashes?.deletedAt,
          remotePrevHash: incoming.fieldPrevHashes?.deletedAt,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: true,
          remoteKeyPresent: true,
          now,
          safetyPick: (lDel, rDel) => {
            if (typeof lDel === 'number' && rDel === undefined) {
              if (remoteLegacy || typeof incoming.fieldTimestamps?.deletedAt !== 'number') {
                return 'local';
              }
              if (
                (existing.fieldTimestamps?.deletedAt ?? 0) === incoming.fieldTimestamps.deletedAt
              ) {
                return 'local';
              }
            }
            if (typeof rDel === 'number' && lDel === undefined) {
              if (localLegacy || typeof existing.fieldTimestamps?.deletedAt !== 'number') {
                return 'remote';
              }
              if (
                (incoming.fieldTimestamps?.deletedAt ?? 0) === existing.fieldTimestamps.deletedAt
              ) {
                return 'remote';
              }
            }
            if (typeof lDel === 'number' && typeof rDel === 'number') {
              return lDel >= rDel ? 'local' : 'remote';
            }
            return null;
          },
        });
        applyFieldClocks(
          'deletedAt',
          deletedRes.clockTs,
          deletedRes.prevClockTs,
          deletedRes.prevHash,
        );
        if (deletedRes.conflict && (await recordConflictIfNewInTx(db, deletedRes.conflict))) {
          conflictCount++;
        }

        // 6) remindAt
        const remindRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'remindAt',
          localVal: existing.remindAt,
          remoteVal: incoming.remindAt,
          localClockTs: existing.fieldTimestamps?.remindAt,
          remoteClockTs: incoming.fieldTimestamps?.remindAt,
          localPrevClockTs: existing.fieldPrevTimestamps?.remindAt,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.remindAt,
          localPrevHash: existing.fieldPrevHashes?.remindAt,
          remotePrevHash: incoming.fieldPrevHashes?.remindAt,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: hasOwnKey(existing, 'remindAt'),
          remoteKeyPresent: hasOwnKey(rawBookmark, 'remindAt'),
          now,
        });
        applyFieldClocks('remindAt', remindRes.clockTs, remindRes.prevClockTs, remindRes.prevHash);
        if (remindRes.conflict && (await recordConflictIfNewInTx(db, remindRes.conflict))) {
          conflictCount++;
        }

        // 7) tags + tagMeta
        const tagRes = mergeBookmarkTags({
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          local: existing,
          remote: incoming,
          localLegacy,
          remoteLegacy,
          now,
        });
        applyFieldClocks('tags', tagRes.clockTs, tagRes.prevClockTs, tagRes.prevHash);
        for (const tagConflict of tagRes.conflicts) {
          if (await recordConflictIfNewInTx(db, tagConflict)) {
            conflictCount++;
          }
        }

        // 8) ai 分组
        const localAi = getBookmarkFieldGroupValue(existing, 'ai') as {
          summary: BookmarkRecord['summary'];
          contentType: BookmarkRecord['contentType'];
          timeliness: BookmarkRecord['timeliness'];
          extractedLinks: BookmarkRecord['extractedLinks'];
          aiStatus: BookmarkRecord['aiStatus'];
          aiSuggestion: BookmarkRecord['aiSuggestion'];
          aiError: BookmarkRecord['aiError'];
          aiDismissed: BookmarkRecord['aiDismissed'];
        };
        const remoteAi = getBookmarkFieldGroupValue(incoming, 'ai') as typeof localAi;
        const aiRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'ai',
          localVal: localAi,
          remoteVal: remoteAi,
          localClockTs: existing.fieldTimestamps?.ai,
          remoteClockTs: incoming.fieldTimestamps?.ai,
          localPrevClockTs: existing.fieldPrevTimestamps?.ai,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.ai,
          localPrevHash: existing.fieldPrevHashes?.ai,
          remotePrevHash: incoming.fieldPrevHashes?.ai,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: true,
          remoteKeyPresent: true,
          now,
        });
        applyFieldClocks('ai', aiRes.clockTs, aiRes.prevClockTs, aiRes.prevHash);
        if (aiRes.conflict && (await recordConflictIfNewInTx(db, aiRes.conflict))) {
          conflictCount++;
        }

        // 9) aliveStatus 分组
        const localAlive = getBookmarkFieldGroupValue(existing, 'aliveStatus') as {
          aliveStatus: BookmarkRecord['aliveStatus'];
          lastCheckedAt: BookmarkRecord['lastCheckedAt'];
          snapshotBackfillFailed: BookmarkRecord['snapshotBackfillFailed'];
        };
        const remoteAlive = getBookmarkFieldGroupValue(
          incoming,
          'aliveStatus',
        ) as typeof localAlive;
        const aliveRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'aliveStatus',
          localVal: localAlive,
          remoteVal: remoteAlive,
          localClockTs: existing.fieldTimestamps?.aliveStatus,
          remoteClockTs: incoming.fieldTimestamps?.aliveStatus,
          localPrevClockTs: existing.fieldPrevTimestamps?.aliveStatus,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.aliveStatus,
          localPrevHash: existing.fieldPrevHashes?.aliveStatus,
          remotePrevHash: incoming.fieldPrevHashes?.aliveStatus,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: true,
          remoteKeyPresent: true,
          now,
        });
        applyFieldClocks('aliveStatus', aliveRes.clockTs, aliveRes.prevClockTs, aliveRes.prevHash);

        // 10) meta 分组
        const localMeta = getBookmarkFieldGroupValue(existing, 'meta') as {
          title: BookmarkRecord['title'];
          url: BookmarkRecord['url'];
          author: BookmarkRecord['author'];
          discourseCategory: BookmarkRecord['discourseCategory'];
          discourseTags: BookmarkRecord['discourseTags'];
          excerpt: BookmarkRecord['excerpt'];
          legacySummary: BookmarkRecord['legacySummary'];
          postCreatedAt: BookmarkRecord['postCreatedAt'];
          discoursePostId: BookmarkRecord['discoursePostId'];
          source: BookmarkRecord['source'];
        };
        const remoteMeta = getBookmarkFieldGroupValue(incoming, 'meta') as typeof localMeta;
        const metaRes = resolveFieldValue({
          entityType: 'bookmark',
          entityId: existing.id,
          entityBornAt: bookmarkBornAt,
          field: 'meta',
          localVal: localMeta,
          remoteVal: remoteMeta,
          localClockTs: existing.fieldTimestamps?.meta,
          remoteClockTs: incoming.fieldTimestamps?.meta,
          localPrevClockTs: existing.fieldPrevTimestamps?.meta,
          remotePrevClockTs: incoming.fieldPrevTimestamps?.meta,
          localPrevHash: existing.fieldPrevHashes?.meta,
          remotePrevHash: incoming.fieldPrevHashes?.meta,
          localUpdatedAt: existing.updatedAt,
          remoteUpdatedAt: incoming.updatedAt,
          localLegacyMutated: localLegacy,
          remoteLegacyMutated: remoteLegacy,
          localKeyPresent: true,
          remoteKeyPresent: true,
          now,
        });
        applyFieldClocks('meta', metaRes.clockTs, metaRes.prevClockTs, metaRes.prevHash);

        // 私信保护：单调 true，绝不降级
        const isPrivateMessage =
          existing.isPrivateMessage || incoming.isPrivateMessage ? true : incoming.isPrivateMessage;
        // 来源与首次导入时间保护：方向无关，保留原始来源与最早导入时间，不向旧数据补造
        const provenance = mergeBookmarkProvenance(existing, incoming);

        const mergedBookmark: BookmarkRecord = withTagNames({
          ...existing,
          ...metaRes.value,
          ...aiRes.value,
          ...aliveRes.value,
          folderId: finalFolderId,
          tags: tagRes.tags,
          note: noteRes.value,
          readStatus: readRes.value,
          starred: finalStarred,
          starredAt: finalStarredAt,
          deletedAt: deletedRes.value,
          remindAt: remindRes.value,
          source: provenance.source,
          importedAt: provenance.importedAt,
          isPrivateMessage,
          createdAt: Math.min(existing.createdAt, incoming.createdAt),
          updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
          recreatedAt: maxOptional(existing.recreatedAt, incoming.recreatedAt),
          purgedBefore: maxOptional(existing.purgedBefore, incoming.purgedBefore),
          quarantinedByTombstoneAt: undefined,
          ...(hasClocks ? { fieldTimestamps: nextFieldTimestamps } : {}),
          ...(hasPrev ? { fieldPrevTimestamps: nextFieldPrev } : {}),
          ...(hasPrevHashes ? { fieldPrevHashes: nextFieldPrevHashes } : {}),
          ...(tagRes.tagMeta ? { tagMeta: tagRes.tagMeta } : {}),
        });

        // archivedImageCount / archivedImageBytes 为纯本机冷表派生缓存，合并时始终保留本机状态
        if (existing.archivedImageCount !== undefined) {
          mergedBookmark.archivedImageCount = existing.archivedImageCount;
        } else {
          delete mergedBookmark.archivedImageCount;
        }
        if (existing.archivedImageBytes !== undefined) {
          mergedBookmark.archivedImageBytes = existing.archivedImageBytes;
        } else {
          delete mergedBookmark.archivedImageBytes;
        }

        if (stableStringify(mergedBookmark) !== stableStringify(existing)) {
          await db.bookmarks.put(mergedBookmark);
          importedBookmarks++;
        }
      }

      // Phase 4：合并快照（事务前已完成解压与结构白名单校验；拒绝 0 字节、超限、墓碑项、旧代项、隔离项与非空孤儿快照）
      for (const nextRecord of preparedSnapshots.values()) {
        if (
          blockedBookmarkIds.has(nextRecord.bookmarkId) ||
          staleIncarnationBookmarkIds.has(nextRecord.bookmarkId)
        ) {
          continue;
        }
        const tomb = tombstoneMap.get(makeTombstoneId('bookmark', nextRecord.bookmarkId));
        const localBookmark = await db.bookmarks.get(nextRecord.bookmarkId);
        if (!localBookmark) continue;
        if (tomb && !provesSupersedesDeletion(localBookmark, tomb.deletedAt)) {
          continue;
        }
        if (localBookmark.quarantinedByTombstoneAt) {
          continue;
        }
        if (
          typeof localBookmark.purgedBefore === 'number' &&
          nextRecord.capturedAt <= localBookmark.purgedBefore
        ) {
          continue;
        }

        const existingSnap = await db.snapshots.get(nextRecord.bookmarkId);
        if (existingSnap && nextRecord.capturedAt <= existingSnap.capturedAt) {
          affected.add(nextRecord.bookmarkId);
          continue;
        }

        affected.add(nextRecord.bookmarkId);
        await db.snapshots.put(nextRecord);
        importedSnapshots++;
      }

      // Phase 5：分批修复 hasSnapshot 与 snapshotSizeBytes（保持与冷表严格一致）
      const ids = [...affected];
      const batchSize = 64;
      for (let offset = 0; offset < ids.length; offset += batchSize) {
        const batch = ids.slice(offset, offset + batchSize);
        const [records, snapshots] = await Promise.all([
          db.bookmarks.bulkGet(batch),
          db.snapshots.bulkGet(batch),
        ]);
        const repairs: BookmarkRecord[] = [];
        for (const [index, local] of records.entries()) {
          if (!local) continue;
          const bytes = snapshots[index]?.compressed.byteLength ?? 0;
          const hasSnapshot = bytes > 0;
          if (local.hasSnapshot !== hasSnapshot || local.snapshotSizeBytes !== bytes) {
            repairs.push({ ...local, hasSnapshot, snapshotSizeBytes: bytes });
          }
        }
        if (repairs.length) await db.bookmarks.bulkPut(repairs);
      }

      // Phase 6：合并外部携带的未决冲突记录（严禁外部 resolved 状态/时间替代本机解决，严禁旧代冲突凭较晚 detectedAt 绕过 purgedBefore）
      for (const rawConflict of payload.conflicts ?? []) {
        if (
          !rawConflict ||
          typeof rawConflict.id !== 'string' ||
          !rawConflict.id ||
          (rawConflict.entityType !== 'bookmark' && rawConflict.entityType !== 'folder') ||
          typeof rawConflict.entityId !== 'string' ||
          typeof rawConflict.field !== 'string' ||
          rawConflict.status !== 'open'
        ) {
          continue;
        }
        if (
          rawConflict.reason === 'remote-tombstone-vs-local-live' ||
          rawConflict.reason === 'displaced-old-incarnation'
        ) {
          continue;
        }
        if (
          rawConflict.entityType === 'bookmark' &&
          (blockedBookmarkIds.has(rawConflict.entityId) ||
            staleIncarnationBookmarkIds.has(rawConflict.entityId))
        ) {
          continue;
        }
        if (
          rawConflict.entityType === 'folder' &&
          staleIncarnationFolderIds.has(rawConflict.entityId)
        ) {
          continue;
        }
        const tomb = tombstoneMap.get(
          makeTombstoneId(rawConflict.entityType, rawConflict.entityId),
        );
        if (tomb) continue;

        const targetEntity =
          rawConflict.entityType === 'bookmark'
            ? await db.bookmarks.get(rawConflict.entityId)
            : await db.folders.get(rawConflict.entityId);

        if (!targetEntity && rawConflict.field !== 'lifecycle') continue;
        // 严格按来源代际 entityBornAt 过滤：绝不把离线端较晚的 detectedAt / updatedAt 当作重建新代依据
        if (typeof targetEntity?.purgedBefore === 'number') {
          if (
            typeof rawConflict.entityBornAt !== 'number' ||
            rawConflict.entityBornAt <= targetEntity.purgedBefore
          ) {
            continue;
          }
        }
        if (
          rawConflict.entityType === 'bookmark' &&
          targetEntity &&
          (targetEntity as BookmarkRecord).quarantinedByTombstoneAt
        ) {
          continue;
        }

        const sanitizedIncoming: MergeConflictRecord = {
          id: rawConflict.id,
          entityType: rawConflict.entityType,
          entityId: rawConflict.entityId,
          ...(typeof rawConflict.entityBornAt === 'number'
            ? { entityBornAt: rawConflict.entityBornAt }
            : {}),
          field: rawConflict.field,
          reason: rawConflict.reason,
          status: 'open',
          keptValue: rawConflict.keptValue,
          discardedValue: rawConflict.discardedValue,
          keptUpdatedAt: rawConflict.keptUpdatedAt,
          discardedUpdatedAt: rawConflict.discardedUpdatedAt,
          detectedAt: rawConflict.detectedAt ?? now,
          updatedAt: rawConflict.updatedAt ?? now,
        };

        const existingConflict = await db.mergeConflicts.get(sanitizedIncoming.id);
        if (existingConflict) {
          continue;
        }

        if (await recordConflictIfNewInTx(db, sanitizedIncoming)) {
          conflictCount++;
        }
      }
    },
  );

  return {
    importedBookmarks,
    importedFolders,
    importedSnapshots,
    conflictCount,
    quarantinedCount,
  };
}

/** 生成合并结果中的冲突/隔离追加提示（无冲突与隔离时返回空字符串，不干扰既有文案） */
export function formatMergeSafetyNotice(result: {
  conflictCount: number;
  quarantinedCount: number;
}): string {
  const parts: string[] = [];
  if (result.conflictCount > 0) {
    parts.push(`保留 ${result.conflictCount} 条合并冲突`);
  }
  if (result.quarantinedCount > 0) {
    parts.push(`隔离 ${result.quarantinedCount} 条远端已删收藏至回收站`);
  }
  if (parts.length === 0) return '';
  return `；${parts.join('，')}（可导出含快照的 JSON 备份搜索 conflicts 查看恢复，隔离项可在回收站还原或清理）`;
}

function escapeCsvCell(value: string): string {
  const safe = value.replace(/"/g, '""');
  return /[",\n\r]/.test(safe) ? `"${safe}"` : safe;
}

/** 导出带 UTF-8 BOM 的标准 CSV（Excel 直接打开无乱码） */
export function exportBookmarksToCsv(bookmarks: BookmarkRecord[], folders: FolderRecord[]): string {
  const folderMap = new Map(folders.map((f) => [f.id, f.name]));
  const headers = [
    '标题',
    '链接',
    '分类',
    '星标',
    '标签',
    'AI 摘要',
    '个人批注',
    '类型',
    '时效性',
    '作者',
    '原板块',
    '状态',
    '发帖时间',
    '收藏时间',
    '原站摘录',
    '旧版摘要（来源未确认）',
  ];
  const rows = bookmarks.map((b) =>
    [
      b.title,
      b.url,
      folderMap.get(b.folderId) ?? b.folderId,
      b.starred ? '★' : '',
      b.tags.join('; '),
      b.summary,
      b.note ?? '',
      b.contentType,
      b.timeliness,
      b.author,
      b.discourseCategory,
      b.aliveStatus,
      b.postCreatedAt ? new Date(b.postCreatedAt).toISOString() : '',
      new Date(b.createdAt).toISOString(),
      b.excerpt ?? '',
      b.legacySummary ?? '',
    ]
      .map((cell) => escapeCsvCell(String(cell ?? '')))
      .join(','),
  );
  return `\uFEFF${[headers.join(','), ...rows].join('\n')}`;
}

/** 导出适配 Obsidian / Notion 的 Markdown 合集（含 YAML Frontmatter 与快照正文） */
export async function exportBookmarksToObsidianMarkdown(
  bookmarks: BookmarkRecord[],
  folders: FolderRecord[],
  db: VaultDatabase = vaultDb,
): Promise<string> {
  const folderMap = new Map(folders.map((f) => [f.id, f.name]));
  const sections: string[] = [
    '---',
    `title: "DoKeep 收藏导出"`,
    `exported_at: "${new Date().toISOString()}"`,
    `total: ${bookmarks.length}`,
    '---',
    '',
    '# DoKeep 收藏合集',
    '',
  ];

  for (const b of bookmarks) {
    const folderName = folderMap.get(b.folderId) ?? '待整理';
    const tagsInline = b.tags.map((t) => `#${t.replace(/\s+/g, '_')}`).join(' ');
    const snap = b.hasSnapshot ? await getSnapshotMarkdown(b.id, db) : null;

    sections.push(`## ${b.starred ? '⭐ ' : ''}[${b.title}](${b.url})`);
    const postDatePart = b.postCreatedAt
      ? ` | **发帖时间**：${new Date(b.postCreatedAt).toISOString().slice(0, 10)}`
      : '';
    sections.push(
      `- **分类**：${folderName} | **作者**：@${b.author} | **板块**：${b.discourseCategory || '未知'}${postDatePart}`,
    );
    if (tagsInline) sections.push(`- **标签**：${tagsInline}`);
    if (b.summary) sections.push(`- **AI 摘要**：${b.summary}`);
    if (!snap && b.excerpt) sections.push(`- **原站摘录**：${b.excerpt}`);
    if (b.legacySummary) sections.push(`- **旧版摘要（来源未确认）**：${b.legacySummary}`);
    if (b.note?.trim()) sections.push(`- **个人批注**：${b.note.trim().replace(/\n+/g, ' ')}`);
    if (b.extractedLinks.length > 0) {
      const linkList = b.extractedLinks.map((l) => `[${l.label}](${l.url})`).join(' · ');
      sections.push(`- **提取链接**：${linkList}`);
    }
    if (snap) {
      sections.push('', '<details><summary>离线正文快照</summary>', '', snap, '', '</details>');
    }
    sections.push('', '---', '');
  }

  return sections.join('\n');
}
