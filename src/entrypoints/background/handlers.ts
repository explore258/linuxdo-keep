import { browser } from 'wxt/browser';
import { isLlmConfigured, testLlmConnection } from '@/core/ai/client';
import type { VaultDatabase } from '@/core/db';
import { vaultDb } from '@/core/db';
import {
  getTopicBookmarkStatuses,
  restoreBookmark,
  softDeleteBookmark,
  updateBookmarkAliveStatus,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  SNAPSHOT_LIMITS,
} from '@/core/db/snapshot-codec';
import {
  applySnapshotUpdateCandidate,
  classifySnapshotDiff,
  computeContentFingerprint,
} from '@/core/db/snapshot-update';
import { checkBookmarkAlive, fetchPostCookedHtml } from '@/core/discourse/api';
import { extractUpdateCandidate, parsePostContent } from '@/core/discourse/markdown';
import {
  CloudflareChallengeError,
  DiscourseRateLimiter,
  ForumAccessError,
  RateLimitPauseError,
  UnauthorizedDiscourseError,
} from '@/core/discourse/rate-limiter';
import { onMessage, type SyncRunResponse } from '@/core/messaging/protocol';
import { getSettings, patchSettings } from '@/core/settings/store';
import { createSyncAdapter, GistSyncAdapter, type SyncAdapter } from '@/core/sync/adapter';
import {
  buildSanitizedBackupPayload,
  bytesToBase64,
  formatMergeSafetyNotice,
  mergeBackupPayload,
} from '@/core/sync/exporter';
import type { AliveStatus, AppSettings } from '@/types';
import { defaultAiWorker } from './ai-worker';
import { resolveForumAccount, snapshotReader } from './forum-account';
import {
  getActiveNativeSyncProgress,
  handleDetectDiscourseUser,
  runNativeBookmarkImport,
  runSnapshotBackfillJob,
  stopActiveNativeSync,
} from './native-sync';
import { runPiggybackSync } from './piggyback-sync';

/** 执行一次 WebDAV / Gist 拉取、合并或推送（与后台 runSync 共用，便于独立回归验证） */
export async function executeSyncRun(params: {
  direction: 'push' | 'pull' | 'merge';
  settings: AppSettings;
  adapter?: SyncAdapter;
  db?: VaultDatabase;
  onPersistSync?: (nextSync: AppSettings['sync']) => Promise<void>;
}): Promise<SyncRunResponse> {
  try {
    const adapter = params.adapter ?? createSyncAdapter(params.settings.sync);
    let pulledCount = 0;
    let pushedCount = 0;
    let conflictCount = 0;
    let quarantinedCount = 0;

    if (params.direction === 'pull' || params.direction === 'merge') {
      const remote = await adapter.pull();
      if (remote) {
        const merged = await mergeBackupPayload(remote, params.db);
        pulledCount = merged.importedBookmarks;
        conflictCount = merged.conflictCount;
        quarantinedCount = merged.quarantinedCount;
      }
    }

    if (params.direction === 'push' || params.direction === 'merge') {
      const payload = await buildSanitizedBackupPayload({
        db: params.db,
        settings: params.settings,
        includeSnapshots: false,
      });
      await adapter.push(payload);
      pushedCount = payload.bookmarks.length;

      const nextSync: AppSettings['sync'] =
        adapter instanceof GistSyncAdapter && adapter.resolvedGistId
          ? {
              ...params.settings.sync,
              gistId: adapter.resolvedGistId,
              lastSyncedAt: Date.now(),
            }
          : {
              ...params.settings.sync,
              lastSyncedAt: Date.now(),
            };
      if (params.onPersistSync) {
        await params.onPersistSync(nextSync);
      }
    }

    const safetyNotice = formatMergeSafetyNotice({ conflictCount, quarantinedCount });
    return {
      ok: true,
      pushedCount,
      pulledCount,
      conflictCount,
      quarantinedCount,
      message: `${adapter.name} 同步完成（拉取更新 ${pulledCount} 条，推送 ${pushedCount} 条）${safetyNotice}`,
    };
  } catch (err) {
    return {
      ok: false,
      pushedCount: 0,
      pulledCount: 0,
      conflictCount: 0,
      quarantinedCount: 0,
      message: (err as Error).message || '同步失败',
    };
  }
}

const siteUpdateLimiters = new Map<string, DiscourseRateLimiter>();
function getSiteUpdateLimiter(origin: string): DiscourseRateLimiter {
  let limiter = siteUpdateLimiters.get(origin);
  if (!limiter) {
    limiter = new DiscourseRateLimiter({ minIntervalMs: 300, maxConsecutiveRateLimits: 1 });
    siteUpdateLimiters.set(origin, limiter);
  }
  return limiter;
}

const FLOOR_CHECK_TIMEOUT_MS = 25_000;
const activeFloorCheckControllers = new Map<string, AbortController>();

export function registerBackgroundHandlers(): void {
  onMessage('saveBookmark', async ({ data }) => {
    const settings = await getSettings();
    let origin: string | undefined;
    try {
      origin = new URL(data.url).origin;
    } catch {
      origin = undefined;
    }
    const snapshotDisabled = !settings.autoCaptureSnapshot;
    const parsedSnapshot = settings.autoCaptureSnapshot
      ? parsePostContent(data.rawHtml, origin)
      : undefined;
    const snapshotMarkdown = parsedSnapshot?.ok ? parsedSnapshot.markdown : undefined;
    const snapshotStructure = parsedSnapshot?.ok
      ? {
          blocks: parsedSnapshot.blocks,
          hasComplexStructure: parsedSnapshot.hasComplexStructure,
          parserVersion: parsedSnapshot.parserVersion,
        }
      : undefined;

    const parseErrorReason =
      parsedSnapshot && !parsedSnapshot.ok
        ? (parsedSnapshot.errorReason ?? 'parse-failed')
        : undefined;
    const parseErrorDetail =
      parsedSnapshot && !parsedSnapshot.ok
        ? (parsedSnapshot.warnings[0] ?? `正文解析未通过（${parseErrorReason}）`)
        : undefined;

    const shouldTriggerAi =
      (data.triggerAi ?? settings.autoClassifyOnSave) && isLlmConfigured(settings.llm);

    const result = await upsertBookmarkWithSnapshot({
      topicId: data.topicId,
      postNumber: data.postNumber,
      url: data.url,
      title: data.title,
      author: data.author,
      discourseCategory: data.discourseCategory,
      isPrivateMessage: data.isPrivateMessage,
      discourseTags: data.discourseTags,
      postCreatedAt: data.postCreatedAt,
      snapshotMarkdown,
      snapshotStructure,
      aiStatus: shouldTriggerAi ? 'pending' : 'skipped',
    });

    if (shouldTriggerAi) {
      await defaultAiWorker.enqueue([result.bookmark.id], 'auto');
      // 异步触发不阻塞当前收藏响应，保证点击毫秒级反馈
      void defaultAiWorker.processAll();
    }

    const snapshotSkippedReason = result.snapshotSkippedReason ?? parseErrorReason;
    const snapshotSkippedDetail = result.snapshotSkippedDetail ?? parseErrorDetail;

    return {
      bookmarkId: result.bookmark.id,
      duplicated: result.duplicated,
      snapshotBytes: result.snapshotBytes,
      ...(snapshotDisabled ? { snapshotDisabled: true } : {}),
      ...(snapshotSkippedReason ? { snapshotSkippedReason } : {}),
      ...(snapshotSkippedDetail ? { snapshotSkippedDetail } : {}),
    };
  });

  onMessage('checkFloorSnapshotUpdate', async ({ data }) => {
    const bookmark = await vaultDb.bookmarks.get(data.bookmarkId);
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

    const settings = await getSettings();
    const syncOrigin = settings.nativeSync.baseOrigin?.trim().replace(/\/+$/, '');
    const syncUsername = settings.nativeSync.username?.trim() ?? '';
    const isNativeBookmark =
      bookmark.source === 'native-import' || bookmark.source === 'native-sync';
    const requiresAccountCheck =
      Boolean(syncUsername) && (!syncOrigin || syncOrigin === baseOrigin || isNativeBookmark);

    // 单次读取快照记录作为版本与旧内容的唯一观测来源，避免两次读取间产生不一致
    const currentSnap = await vaultDb.snapshots.get(bookmark.id);
    const expectedHasSnapshot = Boolean(currentSnap);
    const expectedSnapshotEpoch = bookmark.snapshotEpoch ?? 0;
    const expectedRevision = currentSnap?.revision ?? 0;
    const expectedCapturedAt = currentSnap?.capturedAt ?? 0;
    const expectedCompressedBytes = currentSnap?.compressed.byteLength ?? 0;
    const expectedBornAt = Math.max(bookmark.recreatedAt ?? 0, bookmark.createdAt ?? 0);

    let oldMarkdown = '';
    let oldHasComplexStructure = false;
    let oldStructuredBlocks: import('@/core/discourse/content-model').StructuredBlock[] | undefined;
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

    const limiter = getSiteUpdateLimiter(baseOrigin);
    const controller = new AbortController();
    if (data.requestId) {
      activeFloorCheckControllers.get(data.requestId)?.abort();
      activeFloorCheckControllers.set(data.requestId, controller);
    }
    const timer = setTimeout(() => controller.abort(), FLOOR_CHECK_TIMEOUT_MS);
    try {
      // A14：对同源原生收藏或已设同步账号，必须先校验当前站点账号并优先复用已绑定同账号文档读取器
      let verifiedAccount: string | undefined;
      let boundFetch: typeof fetch | undefined;
      if (requiresAccountCheck) {
        const accountInfo = await resolveForumAccount(baseOrigin, controller.signal);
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
        const reader = await snapshotReader(baseOrigin, syncUsername);
        boundFetch = reader.fetchImpl;
      }

      const fetched = await fetchPostCookedHtml({
        baseOrigin,
        topicId: bookmark.topicId,
        postNumber: bookmark.postNumber,
        postId: bookmark.discoursePostId,
        limiter,
        fetchImpl: boundFetch,
        signal: controller.signal,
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
            ? '请求超时，已中止检查并保留旧版快照'
            : `网络或请求失败（${(err as Error).message || '未知错误'}），已保留旧版快照`,
        canOpenOriginal: true,
      };
    } finally {
      clearTimeout(timer);
      if (data.requestId && activeFloorCheckControllers.get(data.requestId) === controller) {
        activeFloorCheckControllers.delete(data.requestId);
      }
    }
  });

  onMessage('cancelFloorSnapshotUpdate', async ({ data }) => {
    const controller = activeFloorCheckControllers.get(data.requestId);
    if (!controller) return { cancelled: false };
    activeFloorCheckControllers.delete(data.requestId);
    controller.abort();
    return { cancelled: true };
  });

  onMessage('applyFloorSnapshotUpdate', async ({ data }) => {
    const { candidate } = data;
    const settings = await getSettings();
    const syncOrigin = settings.nativeSync.baseOrigin?.trim().replace(/\/+$/, '');
    const syncUsername = settings.nativeSync.username?.trim() ?? '';
    const bookmark = await vaultDb.bookmarks.get(candidate.bookmarkId);
    if (!bookmark || bookmark.deletedAt) {
      return {
        ok: false,
        reason: 'deleted',
        detail: '该收藏已被删除或移入回收站，旧候选无法写入',
      };
    }

    // 目标站点必须由数据库中的收藏 URL 决定，绝不由外部消息字段决定网络复核目的地址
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

    const isNativeBookmark =
      bookmark.source === 'native-import' || bookmark.source === 'native-sync';
    const requiresAccountCheck =
      Boolean(candidate.expectedAccount) ||
      (Boolean(syncUsername) && (!syncOrigin || syncOrigin === bookmarkOrigin || isNativeBookmark));

    let verifiedAccount: string | undefined;
    if (requiresAccountCheck) {
      const expectedAcct = candidate.expectedAccount?.trim() || syncUsername;
      if (
        syncUsername &&
        expectedAcct &&
        syncUsername.toLowerCase() !== expectedAcct.toLowerCase()
      ) {
        return {
          ok: false,
          reason: 'identity-mismatch',
          detail: `同步账号配置已从 ${expectedAcct} 变更为 ${syncUsername}，已拒绝采用旧候选`,
        };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FLOOR_CHECK_TIMEOUT_MS);
      try {
        // 采用前在后台重新核实论坛实际登录账号，不再仅信任扩展设置
        const accountInfo = await resolveForumAccount(bookmarkOrigin, controller.signal);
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

    return applySnapshotUpdateCandidate(candidate, vaultDb, {
      currentAccount: verifiedAccount,
    });
  });

  onMessage('removeBookmark', async ({ data }) => {
    await softDeleteBookmark(data.bookmarkId);
    return { ok: true };
  });

  onMessage('restoreBookmark', async ({ data }) => {
    const ok = await restoreBookmark(data.bookmarkId);
    return { ok };
  });

  onMessage('getBookmarkStatuses', async ({ data }) => {
    return getTopicBookmarkStatuses(data.topicId, data.postNumbers);
  });

  onMessage('enqueueAiClassify', async ({ data }) => {
    const queued = await defaultAiWorker.enqueue(data.bookmarkIds, data.mode);
    void defaultAiWorker.processAll();
    return { queued };
  });

  onMessage('processAiQueue', async () => {
    const processed = await defaultAiWorker.processAll();
    return { processed };
  });

  onMessage('testLlmConnection', async ({ data }) => {
    return testLlmConnection(data);
  });

  onMessage('importNativeBookmarks', async ({ data }) => {
    return runNativeBookmarkImport(data);
  });

  onMessage('detectDiscourseUser', async ({ data }) => {
    return handleDetectDiscourseUser(data.baseOrigin);
  });

  onMessage('backfillMissingSnapshots', async ({ data }) => {
    return runSnapshotBackfillJob(data);
  });

  onMessage('stopNativeBookmarkSync', () => {
    return { stopped: stopActiveNativeSync() };
  });

  onMessage('getNativeSyncProgress', () => {
    return getActiveNativeSyncProgress();
  });

  onMessage('runPiggybackSync', async ({ sender, data }) => {
    if (sender.tab?.id === undefined || !sender.url || sender.frameId !== 0) return;
    await runPiggybackSync(sender.tab.id, sender.url, data.session);
  });

  onMessage('runSync', async ({ data }) => {
    const settings = await getSettings();
    return executeSyncRun({
      direction: data.direction,
      settings,
      onPersistSync: async (nextSync) => {
        await patchSettings({ sync: nextSync });
      },
    });
  });

  onMessage('checkAliveStatuses', async ({ data }) => {
    const limiter = new DiscourseRateLimiter({ minIntervalMs: 900 });
    const results: Record<string, AliveStatus> = {};
    let checked = 0;

    const { vaultDb } = await import('@/core/db');
    for (const id of data.bookmarkIds) {
      const record = await vaultDb.bookmarks.get(id);
      if (!record) continue;
      const status = await checkBookmarkAlive({
        url: record.url,
        topicId: record.topicId,
        limiter,
      });
      await updateBookmarkAliveStatus(id, status);
      results[id] = status;
      checked++;
    }

    return { checked, results };
  });

  onMessage('openSidePanel', async (message) => {
    const tabId = message.sender.tab?.id;
    const windowId = message.sender.tab?.windowId;
    const chromeSidePanel = (
      globalThis as unknown as {
        chrome?: {
          sidePanel?: {
            open?: (opts: { tabId?: number; windowId?: number }) => Promise<void>;
          };
        };
      }
    ).chrome?.sidePanel;

    if (chromeSidePanel?.open) {
      if (tabId !== undefined) {
        await chromeSidePanel.open({ tabId }).catch(() => undefined);
      } else if (windowId !== undefined) {
        await chromeSidePanel.open({ windowId }).catch(() => undefined);
      }
      return { ok: true };
    }

    // Firefox 或不支持 SidePanel 时的回退方案：打开独立大屏页面
    await browser.tabs.create({ url: browser.runtime.getURL('/vault.html') });
    return { ok: true };
  });

  onMessage('openBackgroundTabs', async ({ data }) => {
    const validUrls: string[] = [];
    const seen = new Set<string>();
    for (const raw of data.urls) {
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
        const normalized = parsed.toString();
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        validUrls.push(normalized);
      } catch {
        // 忽略非法链接
      }
    }

    let opened = 0;
    for (let i = 0; i < validUrls.length; i++) {
      const targetUrl = validUrls[i]!;
      if (i > 0) {
        // 轻微错开 90ms，防止瞬间高并发请求触发原站限流
        await new Promise((resolve) => setTimeout(resolve, 90));
      }
      await browser.tabs.create({ url: targetUrl, active: false });
      opened++;
    }

    return { opened };
  });

  onMessage('openFullPage', async ({ data }) => {
    const baseUrl = browser.runtime.getURL('/vault.html');
    const hashParts: string[] = [];
    if (data?.view) hashParts.push(`view=${encodeURIComponent(data.view)}`);
    if (data?.bookmarkId) hashParts.push(`id=${encodeURIComponent(data.bookmarkId)}`);
    if (data?.settingsTab) hashParts.push(`settings=${encodeURIComponent(data.settingsTab)}`);
    const targetUrl = hashParts.length > 0 ? `${baseUrl}#${hashParts.join('&')}` : baseUrl;

    const existingTabs = await browser.tabs.query({ url: `${baseUrl}*` });
    const firstTab = existingTabs[0];
    if (firstTab?.id !== undefined) {
      await browser.tabs.update(firstTab.id, { url: targetUrl, active: true });
      if (firstTab.windowId !== undefined) {
        await browser.windows.update(firstTab.windowId, { focused: true }).catch(() => undefined);
      }
      return { ok: true };
    }

    await browser.tabs.create({ url: targetUrl });
    return { ok: true };
  });

  onMessage('fetchImageProxy', async ({ data }) => {
    let parsed: URL;
    try {
      parsed = new URL(data.url);
    } catch {
      return { ok: false, error: '图片地址格式无效' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: '仅允许加载 HTTP/HTTPS 图片' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(parsed.toString(), {
        credentials: 'include',
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, error: `图片加载失败 (HTTP ${res.status})` };
      }

      const rawType = (res.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase();
      const mimeType = rawType?.startsWith('image/') ? rawType : 'image/png';
      const buf = await res.arrayBuffer();
      if (buf.byteLength > 8 * 1024 * 1024) {
        return { ok: false, error: '图片体积超过 8 MB 代理上限，请新窗口打开原图' };
      }

      const base64 = bytesToBase64(new Uint8Array(buf));
      return { ok: true, dataUrl: `data:${mimeType};base64,${base64}` };
    } catch (err) {
      return { ok: false, error: (err as Error).message || '图片代理请求异常' };
    } finally {
      clearTimeout(timer);
    }
  });
}
