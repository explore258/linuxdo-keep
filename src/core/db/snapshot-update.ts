import type { StructuredBlock } from '@/core/discourse/content-model';
import { PARSER_VERSION } from '@/core/discourse/content-model';
import type { SnapshotHistoryRecord, SnapshotRecord } from '@/types';
import { compressText } from './compression';
import { type VaultDatabase, vaultDb } from './index';
import { makeTombstoneId, stampBookmarkFieldsFromRecord } from './merge-meta';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  encodeSnapshotStructure,
  SNAPSHOT_LIMITS,
} from './snapshot-codec';

export type SnapshotDiffKind =
  'new-snapshot' | 'unchanged' | 'content-changed' | 'structure-repaired' | 'content-and-structure';

export interface DiffLineItem {
  kind: 'same' | 'add' | 'remove';
  text: string;
}

export interface SnapshotUpdateCandidate {
  bookmarkId: string;
  topicId: number;
  postNumber: number;
  postId?: number;
  expectedOrigin: string;
  expectedPostId?: number;
  expectedAccount?: string;
  expectedBornAt: number;
  expectedHasSnapshot: boolean;
  expectedSnapshotEpoch: number;
  expectedRevision: number;
  expectedCapturedAt: number;
  expectedCompressedBytes: number;
  expectedContentHash: string;
  oldMarkdown: string;
  oldHasComplexStructure: boolean;
  oldStructuredBlocks?: StructuredBlock[];
  markdown: string;
  structuredBlocks?: StructuredBlock[];
  hasComplexStructure: boolean;
  parserVersion: number;
  editedAt?: number;
  warnings: string[];
  diffKind: SnapshotDiffKind;
  addedLines: number;
  removedLines: number;
  diffLines: DiffLineItem[];
  diffTruncated: boolean;
  checkedAt: number;
}

export type ApplySnapshotUpdateResult =
  | {
      ok: true;
      skippedUnchanged?: boolean;
      revision: number;
      capturedAt: number;
      snapshotBytes: number;
      hasHistory: boolean;
    }
  | {
      ok: false;
      reason:
        | 'deleted'
        | 'identity-mismatch'
        | 'conflict'
        | 'size-limit'
        | 'structure-invalid'
        | 'empty';
      detail: string;
    };

export type RestoreSnapshotResult =
  | {
      ok: true;
      revision: number;
      capturedAt: number;
      snapshotBytes: number;
      restoredFromRevision?: number;
    }
  | {
      ok: false;
      reason: 'deleted' | 'no-history' | 'conflict' | 'size-limit' | 'corrupt';
      detail: string;
    };

const MAX_DIFF_LINES = 240;
const textEncoder = new TextEncoder();

/** 轻量稳定哈希（FNV-1a 32 位），用于检测长度和压缩体积相同但内容/结构不同的并发改动 */
export function computeContentFingerprint(
  markdown: string,
  hasComplexStructure: boolean,
  structuredBlocks?: StructuredBlock[],
): string {
  const input = `${markdown}\u0000${hasComplexStructure ? '1' : '0'}\u0000${
    hasComplexStructure && structuredBlocks ? JSON.stringify(structuredBlocks) : ''
  }`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16).padStart(8, '0')}-${input.length}`;
}

function normalizeForDiffCompare(md: string): string {
  return md.replace(/\r\n/g, '\n').trim();
}

export function buildLineDiff(
  oldMd: string,
  newMd: string,
): {
  lines: DiffLineItem[];
  added: number;
  removed: number;
  truncated: boolean;
} {
  const a = normalizeForDiffCompare(oldMd) ? oldMd.replace(/\r\n/g, '\n').split('\n') : [];
  const b = normalizeForDiffCompare(newMd) ? newMd.replace(/\r\n/g, '\n').split('\n') : [];

  // 首尾公共前缀/后缀裁剪，保证长文比对毫秒级且准确保留代码缩进与表格边界
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const lines: DiffLineItem[] = [];
  let truncated = false;
  const pushLine = (item: DiffLineItem) => {
    if (lines.length < MAX_DIFF_LINES) {
      lines.push(item);
    } else {
      truncated = true;
    }
  };

  const contextStart = Math.max(0, prefix - 2);
  for (let i = contextStart; i < prefix; i++) {
    pushLine({ kind: 'same', text: a[i] ?? '' });
  }

  const removedSlice = a.slice(prefix, a.length - suffix);
  const addedSlice = b.slice(prefix, b.length - suffix);
  for (const text of removedSlice) pushLine({ kind: 'remove', text });
  for (const text of addedSlice) pushLine({ kind: 'add', text });

  const suffixStart = a.length - suffix;
  const contextEnd = Math.min(a.length, suffixStart + 2);
  for (let i = suffixStart; i < contextEnd; i++) {
    pushLine({ kind: 'same', text: a[i] ?? '' });
  }

  return {
    lines,
    added: addedSlice.length,
    removed: removedSlice.length,
    truncated,
  };
}

export function classifySnapshotDiff(params: {
  hasOldSnapshot: boolean;
  oldMarkdown: string;
  oldHasComplexStructure: boolean;
  oldStructuredBlocks?: StructuredBlock[];
  newMarkdown: string;
  newHasComplexStructure: boolean;
  newStructuredBlocks?: StructuredBlock[];
}): {
  diffKind: SnapshotDiffKind;
  addedLines: number;
  removedLines: number;
  diffLines: DiffLineItem[];
  diffTruncated: boolean;
} {
  if (!params.hasOldSnapshot) {
    const diff = buildLineDiff('', params.newMarkdown);
    return {
      diffKind: 'new-snapshot',
      addedLines: diff.added,
      removedLines: 0,
      diffLines: diff.lines,
      diffTruncated: diff.truncated,
    };
  }

  const contentSame =
    normalizeForDiffCompare(params.oldMarkdown) === normalizeForDiffCompare(params.newMarkdown);
  const oldStructSig = params.oldHasComplexStructure
    ? JSON.stringify(params.oldStructuredBlocks ?? [])
    : '';
  const newStructSig = params.newHasComplexStructure
    ? JSON.stringify(params.newStructuredBlocks ?? [])
    : '';
  const structureSame = oldStructSig === newStructSig;

  if (contentSame && structureSame) {
    return {
      diffKind: 'unchanged',
      addedLines: 0,
      removedLines: 0,
      diffLines: [],
      diffTruncated: false,
    };
  }

  const diff = buildLineDiff(params.oldMarkdown, params.newMarkdown);
  const diffKind: SnapshotDiffKind =
    contentSame && !structureSame
      ? 'structure-repaired'
      : !contentSame && structureSame
        ? 'content-changed'
        : 'content-and-structure';

  return {
    diffKind,
    addedLines: diff.added,
    removedLines: diff.removed,
    diffLines: diff.lines,
    diffTruncated: diff.truncated,
  };
}

/** 原子采用已预览的单楼层更新候选：事务外完成压缩与结构校验，事务内复核身份与版本并发 */
export async function applySnapshotUpdateCandidate(
  candidate: SnapshotUpdateCandidate,
  db: VaultDatabase = vaultDb,
  options?: { currentAccount?: string },
): Promise<ApplySnapshotUpdateResult> {
  if (candidate.diffKind === 'unchanged') {
    return {
      ok: true,
      skippedUnchanged: true,
      revision: candidate.expectedRevision,
      capturedAt: candidate.expectedCapturedAt,
      snapshotBytes: candidate.expectedCompressedBytes,
      hasHistory: false,
    };
  }

  // 若候选绑定了论坛账号且调用方传入了当前账号，先确认账号未切换
  if (
    candidate.expectedAccount &&
    options?.currentAccount !== undefined &&
    options.currentAccount.trim().toLowerCase() !== candidate.expectedAccount.trim().toLowerCase()
  ) {
    return {
      ok: false,
      reason: 'identity-mismatch',
      detail: '论坛账号或同步账号已切换，旧候选无法写入',
    };
  }

  if (!candidate.markdown.trim()) {
    return { ok: false, reason: 'empty', detail: '候选正文为空，未覆盖旧版' };
  }

  // 事务外先确认收藏未被删除/回收，再真实核对 expectedContentHash（捕获等长且压缩体积相同的底层并发改动）
  const [preBookmark, preTomb, preSnap] = await Promise.all([
    db.bookmarks.get(candidate.bookmarkId),
    db.tombstones.get(makeTombstoneId('bookmark', candidate.bookmarkId)),
    db.snapshots.get(candidate.bookmarkId),
  ]);
  if (!preBookmark || preBookmark.deletedAt || preTomb) {
    return {
      ok: false,
      reason: 'deleted',
      detail: '该收藏已被删除或移入回收站，旧候选无法写入',
    };
  }
  if (Boolean(preSnap) !== candidate.expectedHasSnapshot) {
    return {
      ok: false,
      reason: 'conflict',
      detail: '另一窗口已更新或清空该快照，请重新检查并预览',
    };
  }
  if (preSnap && candidate.expectedContentHash) {
    const isLegacyPre =
      preSnap.parserVersion === undefined &&
      !preSnap.structureCompressed &&
      preSnap.revision === undefined;
    let preMd = '';
    try {
      preMd = await decompressTextWithLimit(
        preSnap.compressed,
        isLegacyPre ? SNAPSHOT_LIMITS.maxLegacyMarkdownReadBytes : SNAPSHOT_LIMITS.maxMarkdownBytes,
      );
    } catch {
      preMd = '';
    }
    let preHasStruct = false;
    let preBlocks: StructuredBlock[] | undefined;
    if (preSnap.structureCompressed && preSnap.structureCompressed.byteLength > 0) {
      const decodedPre = await decodeSnapshotStructure(preSnap.structureCompressed);
      if (decodedPre.ok) {
        preHasStruct = true;
        preBlocks = decodedPre.blocks;
      }
    }
    const actualHash = computeContentFingerprint(preMd, preHasStruct, preBlocks);
    if (actualHash !== candidate.expectedContentHash) {
      return {
        ok: false,
        reason: 'conflict',
        detail: '当前快照内容或结构已变化，请重新检查并预览',
      };
    }
  }

  const mdBytes = textEncoder.encode(candidate.markdown).byteLength;
  if (mdBytes > SNAPSHOT_LIMITS.maxMarkdownBytes) {
    return {
      ok: false,
      reason: 'size-limit',
      detail: `候选正文超出单篇上限（${mdBytes} > ${SNAPSHOT_LIMITS.maxMarkdownBytes} 字节），已保留旧版`,
    };
  }

  const compressed = await compressText(candidate.markdown);
  if (compressed.byteLength > SNAPSHOT_LIMITS.maxCompressedMarkdownBytes) {
    return {
      ok: false,
      reason: 'size-limit',
      detail: `候选正文压缩后超出上限（${compressed.byteLength} > ${SNAPSHOT_LIMITS.maxCompressedMarkdownBytes} 字节），已保留旧版`,
    };
  }

  let encodedStruct:
    | {
        compressed: Uint8Array;
        rawChars: number;
        structureVersion: number;
        parserVersion: number;
      }
    | undefined;
  if (
    candidate.hasComplexStructure &&
    candidate.structuredBlocks &&
    candidate.structuredBlocks.length > 0
  ) {
    const encoded = await encodeSnapshotStructure(candidate.structuredBlocks, compressText);
    if (!encoded.ok) {
      return {
        ok: false,
        reason: 'structure-invalid',
        detail: `候选复杂结构未通过校验或超出上限（${encoded.detail}），已保留旧版`,
      };
    }
    encodedStruct = encoded;
  }

  const now = Date.now();
  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.snapshotHistory, db.tombstones],
    async () => {
      const [bookmark, currentSnap, tomb] = await Promise.all([
        db.bookmarks.get(candidate.bookmarkId),
        db.snapshots.get(candidate.bookmarkId),
        db.tombstones.get(makeTombstoneId('bookmark', candidate.bookmarkId)),
      ]);

      if (!bookmark || bookmark.deletedAt || tomb) {
        return {
          ok: false,
          reason: 'deleted',
          detail: '该收藏已被删除或移入回收站，旧候选无法写入',
        };
      }
      if (bookmark.topicId !== candidate.topicId || bookmark.postNumber !== candidate.postNumber) {
        return {
          ok: false,
          reason: 'identity-mismatch',
          detail: '收藏身份已变更，旧候选无法写入',
        };
      }

      let currentOrigin = '';
      try {
        currentOrigin = new URL(bookmark.url).origin;
      } catch {
        currentOrigin = '';
      }
      if (currentOrigin !== candidate.expectedOrigin) {
        return {
          ok: false,
          reason: 'identity-mismatch',
          detail: '收藏站点源站已变更，旧候选无法写入',
        };
      }
      if (bookmark.discoursePostId !== candidate.expectedPostId) {
        return {
          ok: false,
          reason: 'identity-mismatch',
          detail: '收藏绑定的帖子 postId 已变更，旧候选无法写入',
        };
      }
      const currentBornAt = Math.max(bookmark.recreatedAt ?? 0, bookmark.createdAt ?? 0);
      if (currentBornAt !== candidate.expectedBornAt) {
        return {
          ok: false,
          reason: 'conflict',
          detail: '收藏已重建或代际已变更，旧候选无法写入',
        };
      }
      if ((bookmark.snapshotEpoch ?? 0) !== candidate.expectedSnapshotEpoch) {
        return {
          ok: false,
          reason: 'conflict',
          detail: '另一窗口已清空快照，旧候选已失效，请重新检查并预览',
        };
      }

      const curHasSnap = Boolean(currentSnap);
      const curRev = currentSnap?.revision ?? 0;
      const curCapturedAt = currentSnap?.capturedAt ?? 0;
      const curBytes = currentSnap?.compressed.byteLength ?? 0;
      if (
        curHasSnap !== candidate.expectedHasSnapshot ||
        curRev !== candidate.expectedRevision ||
        curCapturedAt !== candidate.expectedCapturedAt ||
        curBytes !== candidate.expectedCompressedBytes
      ) {
        return {
          ok: false,
          reason: 'conflict',
          detail: '另一窗口已更新或清空该快照，请重新检查并预览',
        };
      }

      let hasHistory = false;
      if (currentSnap) {
        const histTotalBytes =
          currentSnap.compressed.byteLength + (currentSnap.structureCompressed?.byteLength ?? 0);
        if (histTotalBytes > SNAPSHOT_LIMITS.maxLocalHistoryCompressedBytes) {
          return {
            ok: false,
            reason: 'size-limit',
            detail: `当前快照体积超出本机历史归档上限（${histTotalBytes} > ${SNAPSHOT_LIMITS.maxLocalHistoryCompressedBytes} 字节），为保护可读旧版已取消覆盖`,
          };
        }
        const historyRecord: SnapshotHistoryRecord = {
          bookmarkId: candidate.bookmarkId,
          format: 'md-gzip',
          compressed: currentSnap.compressed,
          rawCharCount: currentSnap.rawCharCount,
          capturedAt: currentSnap.capturedAt,
          ...(currentSnap.parserVersion !== undefined
            ? { parserVersion: currentSnap.parserVersion }
            : {}),
          ...(currentSnap.structureCompressed
            ? { structureCompressed: currentSnap.structureCompressed }
            : {}),
          ...(currentSnap.structureRawChars !== undefined
            ? { structureRawChars: currentSnap.structureRawChars }
            : {}),
          ...(currentSnap.structureVersion !== undefined
            ? { structureVersion: currentSnap.structureVersion }
            : {}),
          ...(currentSnap.hasComplexStructure ? { hasComplexStructure: true } : {}),
          ...(currentSnap.revision !== undefined ? { revision: currentSnap.revision } : {}),
          ...(currentSnap.editedAt !== undefined ? { editedAt: currentSnap.editedAt } : {}),
          archivedAt: now,
        };
        await db.snapshotHistory.put(historyRecord);
        hasHistory = true;
      }

      const nextRevision = curRev + 1;
      const nextCapturedAt = Math.max(now, curCapturedAt + 1);
      const nextSnapshot: SnapshotRecord = {
        bookmarkId: candidate.bookmarkId,
        format: 'md-gzip',
        compressed,
        rawCharCount: candidate.markdown.length,
        capturedAt: nextCapturedAt,
        parserVersion: encodedStruct?.parserVersion ?? candidate.parserVersion ?? PARSER_VERSION,
        revision: nextRevision,
        ...(candidate.editedAt !== undefined ? { editedAt: candidate.editedAt } : {}),
        ...(encodedStruct
          ? {
              structureCompressed: encodedStruct.compressed,
              structureRawChars: encodedStruct.rawChars,
              structureVersion: encodedStruct.structureVersion,
              hasComplexStructure: true,
            }
          : {}),
      };

      await db.snapshots.put(nextSnapshot);

      // 仅更新快照元数据与检查时间，严格保留分类/标签/批注/已读/星标/AI/原始时间，不触发 AI 队列
      const clocks = stampBookmarkFieldsFromRecord(bookmark, ['meta'], now);
      await db.bookmarks.update(candidate.bookmarkId, {
        hasSnapshot: true,
        snapshotSizeBytes: compressed.byteLength,
        snapshotBackfillFailed: false,
        aliveStatus: 'alive',
        lastCheckedAt: now,
        updatedAt: now,
        ...clocks,
      });

      return {
        ok: true,
        revision: nextRevision,
        capturedAt: nextCapturedAt,
        snapshotBytes: compressed.byteLength,
        hasHistory,
      };
    },
  );
}

/** 原子恢复本机上一版历史快照：成为新的保存事件（revision 递增、capturedAt 推进），防旧备份逆转恢复 */
export async function restoreSnapshotFromHistory(
  bookmarkId: string,
  expectedRevision: number,
  expectedHistoryArchivedAt: number,
  db: VaultDatabase = vaultDb,
): Promise<RestoreSnapshotResult> {
  // 事务外校验历史 Markdown 本体与附加结构有效性，防止损坏历史覆盖可读当前版或异步流破坏 Dexie 事务
  const preHistory = await db.snapshotHistory.get(bookmarkId);
  if (!preHistory) {
    return { ok: false, reason: 'no-history', detail: '当前楼层没有可恢复的上一版历史' };
  }
  const isLegacyHist =
    preHistory.parserVersion === undefined &&
    !preHistory.structureCompressed &&
    preHistory.revision === undefined;
  try {
    const mdText = await decompressTextWithLimit(
      preHistory.compressed,
      isLegacyHist ? SNAPSHOT_LIMITS.maxLegacyMarkdownReadBytes : SNAPSHOT_LIMITS.maxMarkdownBytes,
    );
    if (!mdText.trim()) {
      return {
        ok: false,
        reason: 'corrupt',
        detail: '上一版历史正文为空，已取消恢复以保护当前可读版本',
      };
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'corrupt',
      detail: `上一版历史正文损坏或超限（${(err as Error).message || '解压失败'}），已取消恢复以保护当前可读版本`,
    };
  }
  if (preHistory.structureCompressed && preHistory.structureCompressed.byteLength > 0) {
    const validated = await decodeSnapshotStructure(preHistory.structureCompressed);
    if (!validated.ok) {
      return {
        ok: false,
        reason: 'corrupt',
        detail: `上一版附加结构校验失败（${validated.detail}），已取消恢复`,
      };
    }
  }

  const now = Date.now();
  return db.transaction(
    'rw',
    [db.bookmarks, db.snapshots, db.snapshotHistory, db.tombstones],
    async () => {
      const [bookmark, currentSnap, history, tomb] = await Promise.all([
        db.bookmarks.get(bookmarkId),
        db.snapshots.get(bookmarkId),
        db.snapshotHistory.get(bookmarkId),
        db.tombstones.get(makeTombstoneId('bookmark', bookmarkId)),
      ]);

      if (!bookmark || bookmark.deletedAt || tomb) {
        return { ok: false, reason: 'deleted', detail: '该收藏已被删除或移入回收站，无法恢复' };
      }
      if (!history) {
        return { ok: false, reason: 'no-history', detail: '上一版历史已不存在' };
      }
      if (history.archivedAt !== preHistory.archivedAt) {
        return {
          ok: false,
          reason: 'conflict',
          detail: '上一版历史在校验期间发生变化，请重新打开确认',
        };
      }
      const curRev = currentSnap?.revision ?? 0;
      if (curRev !== expectedRevision || history.archivedAt !== expectedHistoryArchivedAt) {
        return {
          ok: false,
          reason: 'conflict',
          detail: '快照或历史版本已在另一窗口变更，请重新打开确认',
        };
      }

      if (currentSnap) {
        const curHistBytes =
          currentSnap.compressed.byteLength + (currentSnap.structureCompressed?.byteLength ?? 0);
        if (curHistBytes > SNAPSHOT_LIMITS.maxLocalHistoryCompressedBytes) {
          return {
            ok: false,
            reason: 'size-limit',
            detail: `当前版本体积超出本机历史归档上限（${curHistBytes} > ${SNAPSHOT_LIMITS.maxLocalHistoryCompressedBytes} 字节），已取消恢复以保护当前版本`,
          };
        }
      }

      const nextRevision = curRev + 1;
      const nextCapturedAt = Math.max(
        now,
        (currentSnap?.capturedAt ?? 0) + 1,
        history.capturedAt + 1,
      );
      const restored: SnapshotRecord = {
        bookmarkId,
        format: 'md-gzip',
        compressed: history.compressed,
        rawCharCount: history.rawCharCount,
        capturedAt: nextCapturedAt,
        revision: nextRevision,
        ...(history.parserVersion !== undefined ? { parserVersion: history.parserVersion } : {}),
        ...(history.structureCompressed
          ? { structureCompressed: history.structureCompressed }
          : {}),
        ...(history.structureRawChars !== undefined
          ? { structureRawChars: history.structureRawChars }
          : {}),
        ...(history.structureVersion !== undefined
          ? { structureVersion: history.structureVersion }
          : {}),
        ...(history.hasComplexStructure ? { hasComplexStructure: true } : {}),
        ...(history.editedAt !== undefined ? { editedAt: history.editedAt } : {}),
        ...(history.revision !== undefined ? { restoredFromRevision: history.revision } : {}),
      };

      // 恢复同样保留当前版到 history（双向可撤销）
      if (currentSnap) {
        await db.snapshotHistory.put({
          bookmarkId,
          format: 'md-gzip',
          compressed: currentSnap.compressed,
          rawCharCount: currentSnap.rawCharCount,
          capturedAt: currentSnap.capturedAt,
          ...(currentSnap.parserVersion !== undefined
            ? { parserVersion: currentSnap.parserVersion }
            : {}),
          ...(currentSnap.structureCompressed
            ? { structureCompressed: currentSnap.structureCompressed }
            : {}),
          ...(currentSnap.structureRawChars !== undefined
            ? { structureRawChars: currentSnap.structureRawChars }
            : {}),
          ...(currentSnap.structureVersion !== undefined
            ? { structureVersion: currentSnap.structureVersion }
            : {}),
          ...(currentSnap.hasComplexStructure ? { hasComplexStructure: true } : {}),
          ...(currentSnap.structureDegraded ? { structureDegraded: true } : {}),
          ...(currentSnap.structureDegradeReason
            ? { structureDegradeReason: currentSnap.structureDegradeReason }
            : {}),
          ...(currentSnap.revision !== undefined ? { revision: currentSnap.revision } : {}),
          ...(currentSnap.editedAt !== undefined ? { editedAt: currentSnap.editedAt } : {}),
          archivedAt: now,
        });
      }

      await db.snapshots.put(restored);

      const clocks = stampBookmarkFieldsFromRecord(bookmark, ['meta'], now);
      await db.bookmarks.update(bookmarkId, {
        hasSnapshot: true,
        snapshotSizeBytes: restored.compressed.byteLength,
        lastCheckedAt: now,
        updatedAt: now,
        ...clocks,
      });

      return {
        ok: true,
        revision: nextRevision,
        capturedAt: nextCapturedAt,
        snapshotBytes: restored.compressed.byteLength,
        restoredFromRevision: history.revision,
      };
    },
  );
}
