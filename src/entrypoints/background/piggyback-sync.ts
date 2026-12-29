import { browser } from 'wxt/browser';
import { vaultDb } from '@/core/db';
import {
  detectCurrentDiscourseUser,
  fetchCategoryMap,
  fetchNativeBookmarksPaged,
  fetchPostCookedHtml,
} from '@/core/discourse/api';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';
import { type PiggybackBookmarkPayload, sendMessage } from '@/core/messaging/protocol';
import { getSettings } from '@/core/settings/store';
import { isPiggybackDue, PIGGYBACK_LOCK } from '@/core/sync/piggyback';
import { handleIngestPiggybackBookmarks } from './native-sync';

const MAX_PIGGYBACK_SNAPSHOTS = 10;
let running = false;

// 保留 Discourse API 原有的 Response 处理流程，分页链接只允许访问本源的只读接口。
function pageFetcher(tabId: number, session: string, origin: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      url.origin !== origin ||
      (init?.method ?? 'GET') !== 'GET' ||
      !/^\/(?:session\/current|site|u\/[^/]+\/bookmarks|posts\/\d+|t\/\d+(?:\/\d+)?)\.json$/.test(
        url.pathname,
      )
    ) {
      throw new Error('非法的同步地址');
    }
    const result = await sendMessage(
      'readPiggybackJson',
      { session, url: url.href },
      { tabId, frameId: 0 },
    );
    const headers = new Headers();
    if (result.contentType) headers.set('content-type', result.contentType);
    if (result.retryAfter) headers.set('retry-after', result.retryAfter);
    if (result.cfMitigated) headers.set('cf-mitigated', result.cfMitigated);
    return new Response(result.body || null, { status: result.status, headers });
  };
}

export async function runPiggybackSync(
  tabId: number,
  pageUrl: string,
  session: string,
): Promise<void> {
  if (running) return;
  running = true;
  try {
    const currentOrigin = new URL(pageUrl).origin;
    const local = ['localhost', '127.0.0.1'].includes(new URL(currentOrigin).hostname);
    if (!local && currentOrigin !== 'https://linux.do') return;
    const [settings, stored] = await Promise.all([
      getSettings(),
      browser.storage.local.get(PIGGYBACK_LOCK),
    ]);
    const syncCfg = settings.nativeSync;
    if (!isPiggybackDue(syncCfg, currentOrigin, stored[PIGGYBACK_LOCK])) return;
    await browser.storage.local.set({ [PIGGYBACK_LOCK]: Date.now() });
    const fetchImpl = pageFetcher(tabId, session, currentOrigin);
    let username = syncCfg.username?.trim() || '';
    if (!username) {
      const detected = await detectCurrentDiscourseUser({ baseOrigin: currentOrigin, fetchImpl });
      if (!detected.username) return;
      username = detected.username;
    }

    const ids = await vaultDb.bookmarks.toCollection().primaryKeys();
    const knownIds = new Set([...ids, ...syncCfg.ignoredBookmarkIds]);

    const listLimiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 30 : 1200,
      jitterMs: local ? 0 : 600,
      maxRetries: 1,
      maxConsecutiveRateLimits: 2,
    });
    const postLimiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 30 : 1800,
      jitterMs: local ? 0 : 800,
      maxRetries: 1,
      maxConsecutiveRateLimits: 2,
    });

    const categoryMap = await fetchCategoryMap({
      baseOrigin: currentOrigin,
      fetchImpl,
      limiter: listLimiter,
    });

    const paged = await fetchNativeBookmarksPaged({
      baseOrigin: currentOrigin,
      fetchImpl,
      username,
      mode: 'incremental',
      maxPages: 3,
      categoryMap,
      existingIds: knownIds,
      consecutiveHitStopCount: 3,
      limiter: listLimiter,
    });

    const freshItems = paged.items.filter(
      (item) => !knownIds.has(`${item.topicId}:${item.postNumber}`),
    );

    const payloadItems: PiggybackBookmarkPayload[] = [];
    const shouldFetchSnapshots = syncCfg.fetchFullSnapshots !== false;
    const maxSnapshots = Math.min(
      MAX_PIGGYBACK_SNAPSHOTS,
      Math.max(1, syncCfg.maxSnapshotsPerRun ?? 25),
    );

    let snapshotAttempts = 0;
    for (const item of freshItems) {
      const baseItem: PiggybackBookmarkPayload = { ...item };

      if (shouldFetchSnapshots && snapshotAttempts < maxSnapshots) {
        snapshotAttempts++;
        try {
          const cooked = await fetchPostCookedHtml({
            baseOrigin: currentOrigin,
            fetchImpl,
            topicId: item.topicId,
            postNumber: item.postNumber,
            postId: item.postId,
            limiter: postLimiter,
          });
          if (cooked.status === 'ok') {
            baseItem.cookedHtml = cooked.cookedHtml;
            baseItem.postId = cooked.postId ?? baseItem.postId;
            baseItem.postCreatedAt = cooked.postCreatedAt ?? baseItem.postCreatedAt;
            baseItem.fetchStatus = 'ok';
          } else {
            baseItem.fetchStatus = cooked.status;
          }
        } catch {
          // 单次顺风车遇限流/盾挑战直接停止继续抓正文，把已拉到的书签安全落盘
          payloadItems.push(baseItem);
          break;
        }
      }

      payloadItems.push(baseItem);
    }

    await handleIngestPiggybackBookmarks({
      baseOrigin: currentOrigin,
      username,
      items: payloadItems,
      skippedNonPostCount: paged.skippedNonPostCount,
    });
  } finally {
    running = false;
  }
}
