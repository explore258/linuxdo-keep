import type { VaultDatabase } from '@/core/db';
import { vaultDb } from '@/core/db';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  SNAPSHOT_LIMITS,
} from '@/core/db/snapshot-codec';
import {
  type ApplySnapshotUpdateResult,
  applySnapshotUpdateCandidate,
  classifySnapshotDiff,
  computeContentFingerprint,
  type SnapshotUpdateCandidate,
} from '@/core/db/snapshot-update';
import { type FetchPostCookedResult, fetchPostCookedHtml } from '@/core/discourse/api';
import type { StructuredBlock } from '@/core/discourse/content-model';
import { extractUpdateCandidate } from '@/core/discourse/markdown';
import {
  CloudflareChallengeError,
  DiscourseRateLimiter,
  ForumAccessError,
  RateLimitPauseError,
  UnauthorizedDiscourseError,
} from '@/core/discourse/rate-limiter';
import type { CheckFloorUpdateResponse } from '@/core/messaging/protocol';
import { getSettings } from '@/core/settings/store';
import type { AppSettings } from '@/types';
import { resolveForumAccount, snapshotReader } from './forum-account';

const siteUpdateLimiters = new Map<string, DiscourseRateLimiter>();

export function getSiteUpdateLimiter(origin: string): DiscourseRateLimiter {
  let limiter = siteUpdateLimiters.get(origin);
  if (!limiter) {
    let minIntervalMs = 300;
    try {
      const host = new URL(origin).hostname.toLowerCase();
      if (host === '127.0.0.1' || host === 'localhost') minIntervalMs = 40;
    } catch {
      minIntervalMs = 300;
    }
    limiter = new DiscourseRateLimiter({ minIntervalMs, maxConsecutiveRateLimits: 1 });
    siteUpdateLimiters.set(origin, limiter);
  }
  return limiter;
}

export interface CheckSingleFloorOptions {
  bookmarkId: string;
  signal?: AbortSignal;
  db?: VaultDatabase;
  settings?: AppSettings;
  limiter?: DiscourseRateLimiter;
  resolveAccount?: (
    baseOrigin: string,
    signal?: AbortSignal,
  ) => Promise<{ username: string | null; source?: 'page' | 'api' }>;
  getReader?: (baseOrigin: string, username: string) => Promise<{ fetchImpl?: typeof fetch }>;
  fetchPost?: (params: {
    baseOrigin: string;
    topicId: number;
    postNumber: number;
    postId?: number;
    limiter: DiscourseRateLimiter;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  }) => Promise<FetchPostCookedResult>;
}

/**
 * 检查单个楼层的最新内容并生成更新候选。
 * 单篇“更新快照”和“批量快照维护”共用此安全检查逻辑。
 */
export async function checkSingleFloorCandidate(
  opts: CheckSingleFloorOptions,
): Promise<CheckFloorUpdateResponse> {
  const db = opts.db ?? vaultDb;
  const bookmark = await db.bookmarks.get(opts.bookmarkId);
  if (!bookmark || bookmark.deletedAt) {
    return {
      ok: false,
      status: 'not-found',
      message: '该收藏已不存在或位于回收站中，无法更新快照',
    };
  }

  let baseOrigin: string;
  try {
    baseOrigin = new URL(bookmark.url).origin;
  } catch {
    return {
      ok: false,
      status: 'mismatch',
      message: '收藏地址无效，无法确认原帖站点',
      canOpenOriginal: false,
    };
  }

  const settings = opts.settings ?? (await getSettings());
  const syncOrigin = settings.nativeSync.baseOrigin?.trim().replace(/\/+$/, '');
  const syncUsername = settings.nativeSync.username?.trim() ?? '';
  const isNativeBookmark = bookmark.source === 'native-import' || bookmark.source === 'native-sync';
  const requiresAccountCheck =
    Boolean(syncUsername) && (!syncOrigin || syncOrigin === baseOrigin || isNativeBookmark);

  // 单次读取快照记录作为版本与旧内容的唯一观测来源，避免两次读取间产生不一致
  const currentSnap = await db.snapshots.get(bookmark.id);
  const expectedHasSnapshot = Boolean(currentSnap);
  const expectedSnapshotEpoch = bookmark.snapshotEpoch ?? 0;
  const expectedRevision = currentSnap?.revision ?? 0;
  const expectedCapturedAt = currentSnap?.capturedAt ?? 0;
  const expectedCompressedBytes = currentSnap?.compressed.byteLength ?? 0;
  const expectedBornAt = Math.max(bookmark.recreatedAt ?? 0, bookmark.createdAt ?? 0);

  let oldMarkdown = '';
  let oldHasComplexStructure = false;
  let oldStructuredBlocks: StructuredBlock[] | undefined;
  if (currentSnap) {
    const isLegacy =
      currentSnap.parserVersion === undefined &&
      !currentSnap.structureCompressed &&
      currentSnap.revision === undefined;
    try {
      oldMarkdown = await decompressTextWithLimit(
        currentSnap.compressed,
        isLegacy ? SNAPSHOT_LIMITS.maxLegacyMarkdownReadBytes : SNAPSHOT_LIMITS.maxMarkdownBytes,
      );
    } catch {
      oldMarkdown = '';
    }
    if (currentSnap.structureCompressed && currentSnap.structureCompressed.byteLength > 0) {
      const decoded = await decodeSnapshotStructure(currentSnap.structureCompressed);
      if (decoded.ok) {
        oldHasComplexStructure = true;
        oldStructuredBlocks = decoded.blocks;
      }
    }
  }
  const expectedContentHash = computeContentFingerprint(
    oldMarkdown,
    oldHasComplexStructure,
    oldStructuredBlocks,
  );

  const limiter = opts.limiter ?? getSiteUpdateLimiter(baseOrigin);
  const accountResolver = opts.resolveAccount ?? resolveForumAccount;
  const readerResolver = opts.getReader ?? snapshotReader;
  const postFetcher = opts.fetchPost ?? fetchPostCookedHtml;

  try {
    let verifiedAccount: string | undefined;
    let boundFetch: typeof fetch | undefined;
    if (requiresAccountCheck) {
      const accountInfo = await accountResolver(baseOrigin, opts.signal);
      if (!accountInfo.username) {
        return {
          ok: false,
          status: 'unauthorized',
          message: '当前论坛未登录或已退出账号，请先登录后重试',
          canOpenOriginal: true,
        };
      }
      if (accountInfo.username.toLowerCase() !== syncUsername.toLowerCase()) {
        return {
          ok: false,
          status: 'unauthorized',
          message: `当前论坛账号（${accountInfo.username}）与期望账号（${syncUsername}）不一致，已阻止生成更新候选`,
          canOpenOriginal: true,
        };
      }
      verifiedAccount = accountInfo.username;
      const reader = await readerResolver(baseOrigin, syncUsername);
      boundFetch = reader.fetchImpl;
    }

    const fetched = await postFetcher({
      baseOrigin,
      topicId: bookmark.topicId,
      postNumber: bookmark.postNumber,
      postId: bookmark.discoursePostId,
      limiter,
      fetchImpl: boundFetch,
      signal: opts.signal,
    });

    if (fetched.status === 'deleted') {
      return {
        ok: false,
        status: 'deleted',
        message: '原帖或该楼层已被删除（HTTP 404/410），已保留本地离线快照',
        canOpenOriginal: true,
      };
    }
    if (fetched.status === 'forbidden') {
      return {
        ok: false,
        status: 'forbidden',
        message: '没有访问该楼层的权限（HTTP 403），已保留本地离线快照',
        canOpenOriginal: true,
      };
    }
    if (fetched.status === 'missing-floor') {
      return {
        ok: false,
        status: 'missing-floor',
        message: `接口未返回第 #${bookmark.postNumber} 楼，已保留旧版且未标为失效`,
        canOpenOriginal: true,
      };
    }
    if (fetched.status === 'empty') {
      return {
        ok: false,
        status: 'empty',
        message: '接口返回空正文，已保留本地旧版快照',
        canOpenOriginal: true,
      };
    }
    if (fetched.status === 'mismatch') {
      return {
        ok: false,
        status: 'mismatch',
        message: `楼层身份校验未通过（${fetched.reason}），已拒绝生成更新候选`,
        canOpenOriginal: true,
      };
    }

    const candidateRes = extractUpdateCandidate({
      cookedHtml: fetched.cookedHtml,
      baseOrigin,
      expectedTopicId: bookmark.topicId,
      expectedPostNumber: bookmark.postNumber,
      expectedPostId: bookmark.discoursePostId,
      actualTopicId: fetched.topicId,
      actualPostNumber: fetched.postNumber,
      actualPostId: fetched.postId,
      postCreatedAt: fetched.postCreatedAt,
      editedAt: fetched.editedAt,
    });

    if (!candidateRes.ok) {
      return {
        ok: false,
        status:
          candidateRes.reason === 'size-limit' ||
          candidateRes.reason === 'node-limit' ||
          candidateRes.reason === 'depth-limit'
            ? 'size-limit'
            : candidateRes.reason === 'identity-mismatch'
              ? 'mismatch'
              : 'empty',
        message: `正文解析未通过（${candidateRes.detail}），已保留本地旧版快照`,
        canOpenOriginal: true,
      };
    }

    const diff = classifySnapshotDiff({
      hasOldSnapshot: Boolean(currentSnap),
      oldMarkdown,
      oldHasComplexStructure,
      oldStructuredBlocks,
      newMarkdown: candidateRes.markdown,
      newHasComplexStructure: candidateRes.hasComplexStructure,
      newStructuredBlocks: candidateRes.blocks,
    });

    return {
      ok: true,
      candidate: {
        bookmarkId: bookmark.id,
        topicId: candidateRes.topicId,
        postNumber: candidateRes.postNumber,
        postId: candidateRes.postId,
        expectedOrigin: baseOrigin,
        expectedPostId: bookmark.discoursePostId,
        ...(verifiedAccount ? { expectedAccount: verifiedAccount } : {}),
        expectedBornAt,
        expectedHasSnapshot,
        expectedSnapshotEpoch,
        expectedRevision,
        expectedCapturedAt,
        expectedCompressedBytes,
        expectedContentHash,
        oldMarkdown,
        oldHasComplexStructure,
        oldStructuredBlocks,
        markdown: candidateRes.markdown,
        structuredBlocks: candidateRes.hasComplexStructure ? candidateRes.blocks : undefined,
        hasComplexStructure: candidateRes.hasComplexStructure,
        parserVersion: candidateRes.parserVersion,
        editedAt: candidateRes.editedAt,
        warnings: candidateRes.warnings,
        diffKind: diff.diffKind,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        diffLines: diff.diffLines,
        diffTruncated: diff.diffTruncated,
        checkedAt: Date.now(),
      },
    };
  } catch (err) {
    if (err instanceof CloudflareChallengeError) {
      return {
        ok: false,
        status: 'challenge',
        message: '站点要求人机验证，已暂停检查；请先在原帖完成验证后重试',
        canOpenOriginal: true,
        paused: true,
      };
    }
    if (err instanceof RateLimitPauseError) {
      return {
        ok: false,
        status: 'rate-limit',
        message: '触发站点限流（HTTP 429），已暂停检查；请稍后再试',
        canOpenOriginal: true,
        paused: true,
      };
    }
    if (err instanceof UnauthorizedDiscourseError) {
      return {
        ok: false,
        status: 'unauthorized',
        message: '登录状态已失效或无权访问，请重新登录论坛后重试',
        canOpenOriginal: true,
      };
    }
    if (err instanceof ForumAccessError) {
      return {
        ok: false,
        status: 'forbidden',
        message: err.message || '访问受限，已保留旧版快照',
        canOpenOriginal: true,
      };
    }
    return {
      ok: false,
      status: 'network',
      message:
        (err as Error).name === 'AbortError'
          ? '请求超时或已中止，已保留旧版快照'
          : `网络或请求失败（${(err as Error).message || '未知错误'}），已保留旧版快照`,
      canOpenOriginal: true,
    };
  }
}

export interface ApplySingleFloorOptions {
  candidate: SnapshotUpdateCandidate;
  db?: VaultDatabase;
  settings?: AppSettings;
  verifyAccount?: boolean;
  resolveAccount?: (
    baseOrigin: string,
    signal?: AbortSignal,
  ) => Promise<{ username: string | null; source?: 'page' | 'api' }>;
  timeoutMs?: number;
}

/**
 * 原子采用已生成的单楼层候选快照。
 * 单篇“更新快照”和“批量快照维护”共用此局部写入与并发校验逻辑。
 */
export async function applySingleFloorCandidate(
  opts: ApplySingleFloorOptions,
): Promise<ApplySnapshotUpdateResult> {
  const db = opts.db ?? vaultDb;
  const { candidate } = opts;
  const settings = opts.settings ?? (await getSettings());
  const syncOrigin = settings.nativeSync.baseOrigin?.trim().replace(/\/+$/, '');
  const syncUsername = settings.nativeSync.username?.trim() ?? '';
  const bookmark = await db.bookmarks.get(candidate.bookmarkId);
  if (!bookmark || bookmark.deletedAt) {
    return {
      ok: false,
      reason: 'deleted',
      detail: '该收藏已被删除或移入回收站，旧候选无法写入',
    };
  }

  let bookmarkOrigin: string;
  try {
    bookmarkOrigin = new URL(bookmark.url).origin;
  } catch {
    return {
      ok: false,
      reason: 'identity-mismatch',
      detail: '收藏地址无效，无法核对源站，已拒绝采用旧候选',
    };
  }
  if (candidate.expectedOrigin !== bookmarkOrigin) {
    return {
      ok: false,
      reason: 'identity-mismatch',
      detail: '候选源站与数据库收藏源站不一致，已拒绝采用且未发起任何网络请求',
    };
  }

  const isNativeBookmark = bookmark.source === 'native-import' || bookmark.source === 'native-sync';
  const requiresAccountCheck =
    opts.verifyAccount !== false &&
    (Boolean(candidate.expectedAccount) ||
      (Boolean(syncUsername) &&
        (!syncOrigin || syncOrigin === bookmarkOrigin || isNativeBookmark)));

  let verifiedAccount: string | undefined = candidate.expectedAccount;
  if (requiresAccountCheck) {
    const expectedAcct = candidate.expectedAccount?.trim() || syncUsername;
    if (syncUsername && expectedAcct && syncUsername.toLowerCase() !== expectedAcct.toLowerCase()) {
      return {
        ok: false,
        reason: 'identity-mismatch',
        detail: `同步账号配置已从 ${expectedAcct} 变更为 ${syncUsername}，已拒绝采用旧候选`,
      };
    }
    const accountResolver = opts.resolveAccount ?? resolveForumAccount;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 25_000);
    try {
      const accountInfo = await accountResolver(bookmarkOrigin, controller.signal);
      if (!accountInfo.username) {
        return {
          ok: false,
          reason: 'identity-mismatch',
          detail: '当前论坛未登录或已退出账号，已拒绝采用旧候选',
        };
      }
      if (expectedAcct && accountInfo.username.toLowerCase() !== expectedAcct.toLowerCase()) {
        return {
          ok: false,
          reason: 'identity-mismatch',
          detail: `当前论坛实际登录账号（${accountInfo.username}）与候选账号（${expectedAcct}）不一致，已拒绝采用旧候选`,
        };
      }
      verifiedAccount = accountInfo.username;
    } catch (err) {
      return {
        ok: false,
        reason: 'identity-mismatch',
        detail:
          (err as Error).name === 'AbortError'
            ? '复核论坛账号超时，已拒绝采用旧候选'
            : `复核论坛账号失败（${(err as Error).message || '请稍后重试'}），已拒绝采用旧候选`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return applySnapshotUpdateCandidate(candidate, db, {
    currentAccount: verifiedAccount,
  });
}
