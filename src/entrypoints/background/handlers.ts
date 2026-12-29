import { browser } from 'wxt/browser';
import { isLlmConfigured, testLlmConnection } from '@/core/ai/client';
import {
  getTopicBookmarkStatuses,
  restoreBookmark,
  softDeleteBookmark,
  updateBookmarkAliveStatus,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { checkBookmarkAlive } from '@/core/discourse/api';
import { htmlToCleanMarkdown } from '@/core/discourse/markdown';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';
import { onMessage } from '@/core/messaging/protocol';
import { getSettings, patchSettings } from '@/core/settings/store';
import { createSyncAdapter, GistSyncAdapter } from '@/core/sync/adapter';
import {
  buildSanitizedBackupPayload,
  bytesToBase64,
  mergeBackupPayload,
} from '@/core/sync/exporter';
import type { AliveStatus } from '@/types';
import { defaultAiWorker } from './ai-worker';
import {
  getActiveNativeSyncProgress,
  handleDetectDiscourseUser,
  handleIngestPiggybackBookmarks,
  runNativeBookmarkImport,
  runSnapshotBackfillJob,
  stopActiveNativeSync,
} from './native-sync';

export function registerBackgroundHandlers(): void {
  onMessage('saveBookmark', async ({ data }) => {
    const settings = await getSettings();
    let origin: string | undefined;
    try {
      origin = new URL(data.url).origin;
    } catch {
      origin = undefined;
    }
    const snapshotMarkdown = settings.autoCaptureSnapshot
      ? htmlToCleanMarkdown(data.rawHtml, origin)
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
      aiStatus: shouldTriggerAi ? 'pending' : 'skipped',
    });

    if (shouldTriggerAi) {
      await defaultAiWorker.enqueue([result.bookmark.id], 'auto');
      // 异步触发不阻塞当前收藏响应，保证点击毫秒级反馈
      void defaultAiWorker.processAll();
    }

    return {
      bookmarkId: result.bookmark.id,
      duplicated: result.duplicated,
      snapshotBytes: result.snapshotBytes,
    };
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

  onMessage('getKnownBookmarkIds', async () => {
    const [{ vaultDb }, settings] = await Promise.all([import('@/core/db'), getSettings()]);
    const existing = await vaultDb.bookmarks.toArray();
    const merged = Array.from(
      new Set([...existing.map((b) => b.id), ...settings.nativeSync.ignoredBookmarkIds]),
    );
    return { ids: merged };
  });

  onMessage('ingestPiggybackBookmarks', async ({ data }) => {
    return handleIngestPiggybackBookmarks(data);
  });

  onMessage('runSync', async ({ data }) => {
    try {
      const settings = await getSettings();
      const adapter = createSyncAdapter(settings.sync);
      let pulledCount = 0;
      let pushedCount = 0;

      if (data.direction === 'pull' || data.direction === 'merge') {
        const remote = await adapter.pull();
        if (remote) {
          const merged = await mergeBackupPayload(remote);
          pulledCount = merged.importedBookmarks;
        }
      }

      if (data.direction === 'push' || data.direction === 'merge') {
        const payload = await buildSanitizedBackupPayload({
          settings,
          includeSnapshots: false,
        });
        await adapter.push(payload);
        pushedCount = payload.bookmarks.length;

        if (adapter instanceof GistSyncAdapter && adapter.resolvedGistId) {
          await patchSettings({
            sync: {
              ...settings.sync,
              gistId: adapter.resolvedGistId,
              lastSyncedAt: Date.now(),
            },
          });
        } else {
          await patchSettings({
            sync: {
              ...settings.sync,
              lastSyncedAt: Date.now(),
            },
          });
        }
      }

      return {
        ok: true,
        pushedCount,
        pulledCount,
        message: `${adapter.name} 同步完成（拉取更新 ${pulledCount} 条，推送 ${pushedCount} 条）`,
      };
    } catch (err) {
      return {
        ok: false,
        pushedCount: 0,
        pulledCount: 0,
        message: (err as Error).message || '同步失败',
      };
    }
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
