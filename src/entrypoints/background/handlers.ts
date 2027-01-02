import { browser } from 'wxt/browser';
import { isLlmConfigured, testLlmConnection } from '@/core/ai/client';
import type { VaultDatabase } from '@/core/db';
import {
  getTopicBookmarkStatuses,
  restoreBookmark,
  softDeleteBookmark,
  updateBookmarkAliveStatus,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { checkBookmarkAlive } from '@/core/discourse/api';
import { parsePostContent } from '@/core/discourse/markdown';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';
import { onMessage, type SyncRunResponse } from '@/core/messaging/protocol';
import { getSettings, patchSettings } from '@/core/settings/store';
import {
  createSyncAdapter,
  discoverExistingDoKeepGists,
  type SyncAdapter,
} from '@/core/sync/adapter';
import { executeSmartCloudSync } from '@/core/sync/coordinator';
import { bytesToBase64 } from '@/core/sync/exporter';
import {
  clearRemoteWebdavMedia,
  pruneRemoteUnreferencedMediaFiles,
} from '@/core/sync/media-sync';
import { getSyncRuntimeState } from '@/core/sync/runtime-state';
import type { AliveStatus, AppSettings } from '@/types';
import { defaultAiWorker } from './ai-worker';
import { defaultBatchSnapshotManager } from './batch-snapshot';
import { defaultCloudSyncManager } from './cloud-sync';
import {
  clearAllArchivedMedia,
  gcOrphanMediaAssets,
  removeMediaForBookmark,
} from '@/core/media/repository';
import { maybeAutoArchiveBookmarkMedia, scheduleArchiveBookmarkMedia } from './media-worker';
import { authorizeNativeCleanupDispatch, setNativeCleanup } from './native-cleanup';
import {
  getActiveNativeSyncProgress,
  handleDetectDiscourseUser,
  resumeNativeSyncFromProgress,
  runNativeBookmarkImport,
  runSnapshotBackfillJob,
  stopActiveNativeSync,
} from './native-sync';
import { runPiggybackSync } from './piggyback-sync';
import { applySingleFloorCandidate, checkSingleFloorCandidate } from './snapshot-update-runner';

/** 执行一次 WebDAV / Gist 拉取、合并或推送（与后台 runSync 共用，便于独立回归验证） */
export async function executeSyncRun(params: {
  direction: 'push' | 'pull' | 'merge';
  settings: AppSettings;
  adapter?: SyncAdapter;
  db?: VaultDatabase;
  onPersistSync?: (nextSync: AppSettings['sync']) => Promise<void>;
}): Promise<SyncRunResponse> {
  return executeSmartCloudSync(params);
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

    // 非阻塞触发分级自动留图（仅当命中策略且未开启无图模式时生效）
    void maybeAutoArchiveBookmarkMedia(result.bookmark.id);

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
    const controller = new AbortController();
    if (data.requestId) {
      activeFloorCheckControllers.get(data.requestId)?.abort();
      activeFloorCheckControllers.set(data.requestId, controller);
    }
    const timer = setTimeout(() => controller.abort(), FLOOR_CHECK_TIMEOUT_MS);
    try {
      return await checkSingleFloorCandidate({
        bookmarkId: data.bookmarkId,
        signal: controller.signal,
      });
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
    return applySingleFloorCandidate({
      candidate: data.candidate,
      timeoutMs: FLOOR_CHECK_TIMEOUT_MS,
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

  onMessage('setNativeCleanup', ({ data, sender }) => {
    const page = sender.url && new URL(sender.url);
    const extension = new URL(browser.runtime.getURL('/'));
    if (
      !page ||
      page.protocol !== extension.protocol ||
      page.host !== extension.host ||
      !['/vault.html', '/options.html'].includes(page.pathname)
    )
      throw new Error('请在设置中心修改原站清理开关');
    return setNativeCleanup(data);
  });

  onMessage('authorizeNativeCleanupDispatch', ({ data, sender }) =>
    authorizeNativeCleanupDispatch(data.dispatch, sender),
  );

  onMessage('backfillMissingSnapshots', async ({ data }) => {
    return runSnapshotBackfillJob(data);
  });

  onMessage('stopNativeBookmarkSync', async ({ data }) => {
    return { stopped: await stopActiveNativeSync(data?.reason ?? 'pause') };
  });

  onMessage('getNativeSyncProgress', () => {
    return getActiveNativeSyncProgress();
  });

  onMessage('resumeNativeSync', () => {
    return resumeNativeSyncFromProgress();
  });

  onMessage('startBatchSnapshotMaintenance', ({ data }) => {
    return defaultBatchSnapshotManager.startDetached(data);
  });

  onMessage('pauseBatchSnapshotMaintenance', () => {
    return defaultBatchSnapshotManager.pause();
  });

  onMessage('resumeBatchSnapshotMaintenance', async () => {
    const prev = await defaultBatchSnapshotManager.getState();
    if (!prev?.canResume) return prev;
    return defaultBatchSnapshotManager.startDetached({
      scope: prev.scope,
      scopeLabel: prev.scopeLabel,
      bookmarkIds: prev.items.filter((i) => i.status === 'pending').map((i) => i.bookmarkId),
      mode: 'resume',
    });
  });

  onMessage('cancelBatchSnapshotMaintenance', () => {
    return defaultBatchSnapshotManager.cancel();
  });

  onMessage('getBatchSnapshotJobState', () => {
    return defaultBatchSnapshotManager.getState();
  });

  onMessage('clearBatchSnapshotJobState', async () => {
    return { cleared: await defaultBatchSnapshotManager.clearState() };
  });

  onMessage('runPiggybackSync', async ({ sender, data }) => {
    if (sender.tab?.id === undefined || !sender.url || sender.frameId !== 0) return;
    await runPiggybackSync(sender.tab.id, sender.url, data.session);
  });

  onMessage('runSync', async ({ data }) => {
    return defaultCloudSyncManager.syncNow(data.direction);
  });

  onMessage('testSyncConnection', async ({ data }) => {
    try {
      const adapter = createSyncAdapter(data.sync);
      return await adapter.testConnection();
    } catch (err) {
      return {
        ok: false,
        message: (err as Error).message || '连接测试失败',
      };
    }
  });

  onMessage('discoverGistSyncTargets', async ({ data }) => {
    try {
      const gists = await discoverExistingDoKeepGists(data.token);
      return { ok: true, gists };
    } catch (err) {
      return {
        ok: false,
        gists: [],
        error: (err as Error).message || '查找已有 Gist 失败',
      };
    }
  });

  onMessage('notifyCloudSyncDirty', async ({ data }) => {
    await defaultCloudSyncManager.markLocalDirty(data?.reason ?? 'ui-write');
    return { ok: true };
  });

  onMessage('triggerCloudSyncIfStale', async () => {
    return defaultCloudSyncManager.triggerIfStale();
  });

  onMessage('getCloudSyncState', async () => {
    return getSyncRuntimeState();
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
    if (data?.settingsSection) {
      hashParts.push(`section=${encodeURIComponent(data.settingsSection)}`);
    }
    if (data?.onboarding) hashParts.push('onboarding=1');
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

  onMessage('archiveBookmarkImages', async ({ data }) => {
    return scheduleArchiveBookmarkMedia({
      bookmarkId: data.bookmarkId,
      urls: data.urls,
      trigger: data.trigger ?? 'manual',
      forceRetry: data.forceRetry,
    });
  });

  onMessage('removeBookmarkMedia', async ({ data }) => {
    const res = await removeMediaForBookmark(data.bookmarkId, data.normalizedUrl);
    return { ok: true, ...res };
  });

  onMessage('clearAllMediaAssets', async ({ data }) => {
    const res = await clearAllArchivedMedia();
    if (!data?.alsoClearRemote) {
      return { ok: true, ...res };
    }
    const settings = await getSettings();
    if (settings.sync.provider !== 'webdav' || !settings.sync.webdavUrl.trim()) {
      return { ok: true, ...res };
    }
    const adapter = createSyncAdapter(settings.sync);
    const remoteRes = await clearRemoteWebdavMedia({ adapter });
    await patchSettings({ sync: { lastMediaManifestDigest: undefined } });
    return {
      ok: true,
      ...res,
      remoteDeleted: remoteRes.remoteDeleted,
      remoteFailed: remoteRes.remoteFailed,
      ...(remoteRes.remoteError ? { remoteError: remoteRes.remoteError } : {}),
    };
  });

  onMessage('pruneRemoteUnreferencedMedia', async () => {
    const settings = await getSettings();
    if (settings.sync.provider !== 'webdav' || !settings.sync.webdavUrl.trim()) {
      return {
        ok: false,
        unsupported: true,
        deleted: 0,
        error: '请先配置并启用 WebDAV 云同步',
      };
    }
    const adapter = createSyncAdapter(settings.sync);
    return pruneRemoteUnreferencedMediaFiles({ adapter });
  });

  onMessage('gcOrphanMedia', async () => {
    const res = await gcOrphanMediaAssets();
    return { ok: true, ...res };
  });
}
