import { browser } from 'wxt/browser';
import {
  detectCurrentDiscourseUser,
  fetchCategoryMap,
  fetchNativeBookmarksPaged,
  fetchPostCookedHtml,
} from '@/core/discourse/api';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';
import { type PiggybackBookmarkPayload, sendMessage } from '@/core/messaging/protocol';
import type { NativeBookmarkSyncConfig } from '@/types';

const SETTINGS_KEY = 'dokeep_settings_v1';
const LOCK_KEY = 'dokeep_piggyback_lock_v1';
const LOCK_TTL_MS = 5 * 60_000;
const MAX_PIGGYBACK_SNAPSHOTS = 10;

interface StoredSettingsShape {
  nativeSync?: Partial<NativeBookmarkSyncConfig>;
}

function isLocalOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

/**
 * 同源顺风车单向增量同步：
 * - 仅在用户主动开启 autoSyncEnabled 且超过冷却周期（默认 24h）时静默执行
 * - 借用当前已过 Cloudflare 盾的 linux.do 页面同源会话发只读 GET 请求，零写操作、极少撞盾
 * - 遇到 403 盾 / 429 / 未登录立即静默中止，不打扰正常刷帖
 */
export async function maybeRunPiggybackSync(): Promise<void> {
  try {
    const stored = await browser.storage.local.get([SETTINGS_KEY, LOCK_KEY]);
    const rawSettings = stored[SETTINGS_KEY] as StoredSettingsShape | undefined;
    const syncCfg = rawSettings?.nativeSync;

    if (!syncCfg?.autoSyncEnabled) return;

    const now = Date.now();
    const cooldownHours =
      typeof syncCfg.cooldownHours === 'number' && syncCfg.cooldownHours > 0
        ? syncCfg.cooldownHours
        : 24;
    const lastSyncedAt = syncCfg.lastSyncedAt ?? 0;
    if (lastSyncedAt > 0 && now - lastSyncedAt < cooldownHours * 3_600_000) {
      return;
    }

    const lockTs = typeof stored[LOCK_KEY] === 'number' ? stored[LOCK_KEY] : 0;
    if (lockTs > 0 && now - lockTs < LOCK_TTL_MS) {
      return;
    }

    // 仅在目标站点同源下运行（防止配置域名不匹配）
    const currentOrigin = window.location.origin.replace(/\/+$/, '');
    const configuredOrigin = (syncCfg.baseOrigin || 'https://linux.do').trim().replace(/\/+$/, '');
    const local = isLocalOrigin(currentOrigin);
    if (!local && currentOrigin !== configuredOrigin) {
      return;
    }

    await browser.storage.local.set({ [LOCK_KEY]: now });

    let username = syncCfg.username?.trim() || '';
    if (!username) {
      const detected = await detectCurrentDiscourseUser({ baseOrigin: currentOrigin });
      if (!detected.username) return;
      username = detected.username;
    }

    const { ids } = await sendMessage('getKnownBookmarkIds', undefined);
    const knownIds = new Set(ids);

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
      limiter: listLimiter,
    });

    const paged = await fetchNativeBookmarksPaged({
      baseOrigin: currentOrigin,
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
      const baseItem: PiggybackBookmarkPayload = {
        topicId: item.topicId,
        postNumber: item.postNumber,
        postId: item.postId,
        url: item.url,
        title: item.title,
        author: item.author,
        discourseCategory: item.discourseCategory,
        discourseTags: item.discourseTags,
        excerpt: item.excerpt,
        note: item.note,
        isPrivateMessage: item.isPrivateMessage,
        postCreatedAt: item.postCreatedAt,
        createdAt: item.createdAt,
      };

      if (shouldFetchSnapshots && snapshotAttempts < maxSnapshots) {
        snapshotAttempts++;
        try {
          const cooked = await fetchPostCookedHtml({
            baseOrigin: currentOrigin,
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

    await sendMessage('ingestPiggybackBookmarks', {
      baseOrigin: currentOrigin,
      username,
      items: payloadItems,
      skippedNonPostCount: paged.skippedNonPostCount,
    });
  } catch {
    // 顺风车同步完全静默，绝不向用户刷帖界面抛错或弹窗打扰
  }
}

export function schedulePiggybackSync(): void {
  const delayMs = isLocalOrigin(window.location.origin) ? 350 : 2800;
  setTimeout(() => {
    void maybeRunPiggybackSync();
  }, delayMs);
}
