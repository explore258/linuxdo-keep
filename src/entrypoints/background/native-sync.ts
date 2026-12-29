import { browser } from 'wxt/browser';
import { isLlmConfigured } from '@/core/ai/client';
import { vaultDb } from '@/core/db';
import {
  getBookmarksNeedingSnapshotBackfill,
  importNativeBookmarkRecord,
  markSnapshotBackfillUnavailable,
  saveBackfilledSnapshot,
} from '@/core/db/repository';
import {
  detectCurrentDiscourseUser,
  fetchCategoryMap,
  fetchNativeBookmarksPaged,
  fetchPostCookedHtml,
} from '@/core/discourse/api';
import { htmlToCleanMarkdown } from '@/core/discourse/markdown';
import {
  AbortOperationError,
  CircuitBreakerError,
  CloudflareChallengeError,
  DiscourseRateLimiter,
  RateLimitPauseError,
  UnauthorizedDiscourseError,
} from '@/core/discourse/rate-limiter';
import type {
  BackfillSnapshotsResponse,
  ImportNativeResponse,
  PiggybackBookmarkPayload,
} from '@/core/messaging/protocol';
import { getSettings, patchSettings } from '@/core/settings/store';
import type { NativeImportProgress } from '@/types';
import { defaultAiWorker } from './ai-worker';

export const NATIVE_IMPORT_PROGRESS_KEY = 'dokeep_native_import_progress_v1';

let activeController: AbortController | null = null;
let lastProgress: NativeImportProgress | null = null;

function isLocalTestOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

function isPauseError(err: unknown): boolean {
  return (
    err instanceof CloudflareChallengeError ||
    err instanceof UnauthorizedDiscourseError ||
    err instanceof RateLimitPauseError ||
    err instanceof CircuitBreakerError ||
    err instanceof AbortOperationError
  );
}

async function publishProgress(progress: NativeImportProgress): Promise<void> {
  lastProgress = progress;
  try {
    await browser.storage?.local?.set({ [NATIVE_IMPORT_PROGRESS_KEY]: progress });
  } catch {
    // 忽略测试环境无 storage 异常
  }
}

export function getActiveNativeSyncProgress(): NativeImportProgress | null {
  return lastProgress;
}

export function stopActiveNativeSync(): boolean {
  if (!activeController) return false;
  activeController.abort();
  return true;
}

export async function handleDetectDiscourseUser(baseOrigin: string): Promise<{
  ok: boolean;
  username: string | null;
  error?: string;
}> {
  try {
    const res = await detectCurrentDiscourseUser({ baseOrigin });
    if (res.username) {
      const settings = await getSettings();
      await patchSettings({
        nativeSync: {
          ...settings.nativeSync,
          baseOrigin: baseOrigin.trim().replace(/\/+$/, '') || settings.nativeSync.baseOrigin,
          username: res.username,
        },
      });
      return { ok: true, username: res.username };
    }
    return {
      ok: false,
      username: null,
      error: '未检测到登录账号，请先在当前浏览器登录 Linux.do 后重试',
    };
  } catch (err) {
    return {
      ok: false,
      username: null,
      error: (err as Error).message || '自动识别账号失败',
    };
  }
}

export async function runNativeBookmarkImport(params: {
  baseOrigin: string;
  username?: string;
  mode?: 'full' | 'incremental';
  fetchFullSnapshots?: boolean;
  maxSnapshots?: number;
  importAsRead?: boolean;
  triggerAi: boolean;
}): Promise<ImportNativeResponse> {
  if (activeController) {
    return {
      imported: 0,
      skipped: 0,
      skippedNonPost: 0,
      snapshotsFetched: 0,
      snapshotsUnavailable: 0,
      remainingWithoutSnapshot: (await getBookmarksNeedingSnapshotBackfill()).length,
      queuedForAi: 0,
      paused: false,
      summary: '已有原生书签同步任务正在运行中，请等待完成或先点击停止',
      errors: ['已有同步任务正在运行中'],
    };
  }

  const controller = new AbortController();
  activeController = controller;

  const settings = await getSettings();
  const mode = params.mode ?? 'full';
  const baseOrigin = (params.baseOrigin || settings.nativeSync.baseOrigin || 'https://linux.do')
    .trim()
    .replace(/\/+$/, '');
  const fetchFullSnapshots = params.fetchFullSnapshots ?? settings.nativeSync.fetchFullSnapshots;
  const maxSnapshots = Math.max(
    1,
    Math.min(100, params.maxSnapshots ?? settings.nativeSync.maxSnapshotsPerRun ?? 25),
  );
  // 首次全量导入支持默认记为已读避免炸屏；日常增量同步新增手机书签始终记为未读待看
  const markImportedAsRead =
    mode === 'incremental' ? false : (params.importAsRead ?? settings.nativeSync.importAsRead);
  const canUseAi = params.triggerAi && isLlmConfigured(settings.llm);

  const isLocal = isLocalTestOrigin(baseOrigin);
  const listLimiter = new DiscourseRateLimiter({
    minIntervalMs: isLocal ? 40 : 1200,
    jitterMs: isLocal ? 0 : 600,
    maxRetries: 2,
    maxConsecutiveRateLimits: 2,
  });
  const postLimiter = new DiscourseRateLimiter({
    minIntervalMs: isLocal ? 40 : 1800,
    jitterMs: isLocal ? 0 : 800,
    maxRetries: 2,
    maxConsecutiveRateLimits: 2,
  });

  const progress: NativeImportProgress = {
    running: true,
    mode,
    phase: 'detecting',
    message: '正在准备同步任务…',
    pagesFetched: 0,
    discoveredCount: 0,
    importedCount: 0,
    skippedCount: 0,
    skippedNonPostCount: 0,
    snapshotDone: 0,
    snapshotTotal: 0,
    snapshotFailedCount: 0,
    queuedAiCount: 0,
    updatedAt: Date.now(),
  };

  const errors: string[] = [];
  let paused = false;
  let resolvedUsername = params.username?.trim() || settings.nativeSync.username.trim();
  const newlyImported: Array<{
    id: string;
    topicId: number;
    postNumber: number;
    postId?: number;
  }> = [];
  const toQueueAi: string[] = [];

  try {
    // 1. 用户名留空时自动探测当前登录账号
    if (!resolvedUsername) {
      await publishProgress({
        ...progress,
        phase: 'detecting',
        message: '正在自动识别当前登录的 Linux.do 账号…',
        updatedAt: Date.now(),
      });
      const detected = await detectCurrentDiscourseUser({
        baseOrigin,
        signal: controller.signal,
      });
      if (!detected.username) {
        throw new UnauthorizedDiscourseError(
          '未能自动识别 Linux.do 账号，请先在当前浏览器登录 linux.do 或手动填写用户名。',
        );
      }
      resolvedUsername = detected.username;
    }

    // 2. 拉取一次板块映射（修复 category_id → 真实板块名，确保隐私板块防线与前置规则准确命中）
    await publishProgress({
      ...progress,
      phase: 'categories',
      message: '正在同步论坛板块名称映射…',
      updatedAt: Date.now(),
    });
    const categoryMap = await fetchCategoryMap({
      baseOrigin,
      limiter: listLimiter,
      signal: controller.signal,
    });

    // 3. 收集本地已知 ID（含活跃、回收站与已永久删除的忽略名单），用于增量早停与防复活
    const existingAll = await vaultDb.bookmarks.toArray();
    const ignoredIds = new Set(settings.nativeSync.ignoredBookmarkIds);
    const knownIds = new Set<string>([...existingAll.map((b) => b.id), ...ignoredIds]);

    await publishProgress({
      ...progress,
      phase: 'listing',
      message:
        mode === 'incremental' ? '正在增量检查最新原生书签…' : '正在限速翻页拉取全部历史书签…',
      updatedAt: Date.now(),
    });

    const pageRes = await fetchNativeBookmarksPaged({
      baseOrigin,
      username: resolvedUsername,
      mode,
      maxPages: mode === 'incremental' ? 10 : 50,
      categoryMap,
      existingIds: knownIds,
      consecutiveHitStopCount: 3,
      limiter: listLimiter,
      signal: controller.signal,
      onPage: async (pageItems, meta) => {
        progress.pagesFetched = meta.pageNumber;
        progress.skippedNonPostCount += meta.skippedNonPostInPage;

        for (const item of pageItems) {
          progress.discoveredCount++;
          const res = await importNativeBookmarkRecord({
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
            readStatus: markImportedAsRead ? 'read' : 'unread',
            source: mode === 'incremental' ? 'native-sync' : 'native-import',
            isPrivateMessage: item.isPrivateMessage,
            aiStatus: canUseAi ? 'pending' : 'skipped',
            postCreatedAt: item.postCreatedAt,
            createdAt: item.createdAt,
            ignoredIds,
          });

          if (res.status === 'imported' && res.bookmark) {
            progress.importedCount++;
            knownIds.add(res.bookmark.id);
            newlyImported.push({
              id: res.bookmark.id,
              topicId: res.bookmark.topicId,
              postNumber: res.bookmark.postNumber,
              postId: res.bookmark.discoursePostId,
            });
            if (canUseAi) {
              toQueueAi.push(res.bookmark.id);
            }
          } else {
            progress.skippedCount++;
          }
        }

        await publishProgress({
          ...progress,
          phase: 'listing',
          message: `已拉取第 ${progress.pagesFetched} 页：新增 ${progress.importedCount} 篇，跳过已有 ${progress.skippedCount} 篇`,
          updatedAt: Date.now(),
        });
      },
    });

    // 4. 按安全上限慢速补抓本次新增条目的完整离线正文快照
    if (fetchFullSnapshots && newlyImported.length > 0) {
      const targets = newlyImported.slice(0, maxSnapshots);
      progress.snapshotTotal = targets.length;
      await publishProgress({
        ...progress,
        phase: 'snapshots',
        message: `正在慢速补抓完整离线正文快照（0 / ${targets.length}）…`,
        updatedAt: Date.now(),
      });

      for (const target of targets) {
        if (controller.signal.aborted) throw new AbortOperationError();

        const cookedRes = await fetchPostCookedHtml({
          baseOrigin,
          topicId: target.topicId,
          postNumber: target.postNumber,
          postId: target.postId,
          limiter: postLimiter,
          signal: controller.signal,
        });

        if (cookedRes.status === 'ok') {
          const cleanMd = htmlToCleanMarkdown(cookedRes.cookedHtml, baseOrigin);
          if (cleanMd.trim()) {
            const catName =
              typeof cookedRes.categoryId === 'number'
                ? categoryMap.get(cookedRes.categoryId)
                : undefined;
            await saveBackfilledSnapshot(target.id, cleanMd, {
              discourseCategory: catName,
              discourseTags: cookedRes.tags,
              postId: cookedRes.postId,
              postCreatedAt: cookedRes.postCreatedAt,
            });
            progress.snapshotDone++;
          }
        } else {
          await markSnapshotBackfillUnavailable(target.id, cookedRes.status);
          progress.snapshotFailedCount++;
          // 失效帖子无需送入 AI 分类
          const aiIdx = toQueueAi.indexOf(target.id);
          if (aiIdx !== -1) toQueueAi.splice(aiIdx, 1);
        }

        await publishProgress({
          ...progress,
          phase: 'snapshots',
          message: `正在慢速补抓完整离线正文快照（${progress.snapshotDone + progress.snapshotFailedCount} / ${targets.length}）…`,
          updatedAt: Date.now(),
        });
      }
    }

    if (pageRes.reachedMaxPages) {
      errors.push('已达到单次安全翻页上限（50 页），如仍有更早书签可稍后再次导入');
    }
  } catch (err) {
    const msg = (err as Error).message || '导入中断';
    errors.push(msg);
    paused = isPauseError(err);
  } finally {
    activeController = null;
  }

  // 5. 无论是否中途暂停，对已成功落盘且未失效的新增书签送入 AI 审核台
  if (toQueueAi.length > 0 && canUseAi) {
    await defaultAiWorker.enqueue(toQueueAi, 'review');
    progress.queuedAiCount = toQueueAi.length;
    void defaultAiWorker.processAll();
  }

  const remainingWithoutSnapshot = (await getBookmarksNeedingSnapshotBackfill()).length;
  const parts: string[] = [
    `${mode === 'incremental' ? '增量同步' : '全量导入'}${paused ? '已安全暂停' : '完成'}：新增 ${progress.importedCount} 篇`,
  ];
  if (progress.skippedCount > 0) parts.push(`跳过已有 ${progress.skippedCount} 篇`);
  if (progress.skippedNonPostCount > 0) {
    parts.push(`跳过非帖子 ${progress.skippedNonPostCount} 条`);
  }
  if (progress.snapshotDone > 0) parts.push(`补抓完整快照 ${progress.snapshotDone} 份`);
  if (progress.snapshotFailedCount > 0) {
    parts.push(`失效/无权限 ${progress.snapshotFailedCount} 篇`);
  }
  if (progress.queuedAiCount > 0) parts.push(`已入 AI 审核台 ${progress.queuedAiCount} 篇`);
  const summary = parts.join('，');

  await publishProgress({
    ...progress,
    running: false,
    phase: paused ? 'paused' : errors.length > 0 ? 'error' : 'done',
    message: errors.length > 0 ? `${summary}（${errors[0]}）` : summary,
    updatedAt: Date.now(),
  });

  // 同步更新最近同步时间与简报（仅在未完全报错失败或已有成果时更新）
  const latestSettings = await getSettings();
  await patchSettings({
    nativeSync: {
      ...latestSettings.nativeSync,
      baseOrigin,
      username: resolvedUsername || latestSettings.nativeSync.username,
      ...(!paused && errors.length === 0
        ? {
            lastSyncedAt: Date.now(),
            lastSyncSummary: summary,
          }
        : progress.importedCount > 0
          ? { lastSyncSummary: summary }
          : {}),
    },
  });

  return {
    imported: progress.importedCount,
    skipped: progress.skippedCount,
    skippedNonPost: progress.skippedNonPostCount,
    snapshotsFetched: progress.snapshotDone,
    snapshotsUnavailable: progress.snapshotFailedCount,
    remainingWithoutSnapshot,
    queuedForAi: progress.queuedAiCount,
    paused,
    detectedUsername: resolvedUsername || undefined,
    summary,
    errors,
  };
}

/** 分批慢速补抓历史导入书签缺失的完整离线正文快照（断点续抓，404/403 自动标记失效不重复抓） */
export async function runSnapshotBackfillJob(params?: {
  baseOrigin?: string;
  maxCount?: number;
  triggerAi?: boolean;
}): Promise<BackfillSnapshotsResponse> {
  if (activeController) {
    return {
      fetched: 0,
      unavailable: 0,
      remaining: (await getBookmarksNeedingSnapshotBackfill()).length,
      paused: false,
      summary: '已有同步/补抓任务正在运行中',
      errors: ['已有同步任务正在运行中'],
    };
  }

  const settings = await getSettings();
  const baseOrigin = (params?.baseOrigin || settings.nativeSync.baseOrigin || 'https://linux.do')
    .trim()
    .replace(/\/+$/, '');
  const maxCount = Math.max(
    1,
    Math.min(100, params?.maxCount ?? settings.nativeSync.maxSnapshotsPerRun ?? 25),
  );
  const targets = await getBookmarksNeedingSnapshotBackfill(maxCount);

  if (targets.length === 0) {
    return {
      fetched: 0,
      unavailable: 0,
      remaining: 0,
      paused: false,
      summary: '所有有效收藏均已拥有完整离线快照',
      errors: [],
    };
  }

  const controller = new AbortController();
  activeController = controller;
  const isLocal = isLocalTestOrigin(baseOrigin);
  const postLimiter = new DiscourseRateLimiter({
    minIntervalMs: isLocal ? 40 : 1800,
    jitterMs: isLocal ? 0 : 800,
    maxRetries: 2,
    maxConsecutiveRateLimits: 2,
  });

  const progress: NativeImportProgress = {
    running: true,
    mode: 'backfill',
    phase: 'snapshots',
    message: `准备补抓 ${targets.length} 篇缺失的离线正文快照…`,
    pagesFetched: 0,
    discoveredCount: targets.length,
    importedCount: 0,
    skippedCount: 0,
    skippedNonPostCount: 0,
    snapshotDone: 0,
    snapshotTotal: targets.length,
    snapshotFailedCount: 0,
    queuedAiCount: 0,
    updatedAt: Date.now(),
  };

  const errors: string[] = [];
  let paused = false;
  const backfilledForAi: string[] = [];
  const canUseAi = Boolean(params?.triggerAi) && isLlmConfigured(settings.llm);

  try {
    const needCategoryMap = targets.some((t) => !t.discourseCategory);
    const categoryMap = needCategoryMap
      ? await fetchCategoryMap({ baseOrigin, limiter: postLimiter, signal: controller.signal })
      : new Map<number, string>();

    for (const target of targets) {
      if (controller.signal.aborted) throw new AbortOperationError();

      const itemOrigin = (() => {
        try {
          return new URL(target.url).origin;
        } catch {
          return baseOrigin;
        }
      })();

      const cookedRes = await fetchPostCookedHtml({
        baseOrigin: itemOrigin,
        topicId: target.topicId,
        postNumber: target.postNumber,
        postId: target.discoursePostId,
        limiter: postLimiter,
        signal: controller.signal,
      });

      if (cookedRes.status === 'ok') {
        const cleanMd = htmlToCleanMarkdown(cookedRes.cookedHtml, itemOrigin);
        if (cleanMd.trim()) {
          const catName =
            typeof cookedRes.categoryId === 'number'
              ? categoryMap.get(cookedRes.categoryId)
              : undefined;
          await saveBackfilledSnapshot(target.id, cleanMd, {
            discourseCategory: catName,
            discourseTags: cookedRes.tags,
            postId: cookedRes.postId,
            postCreatedAt: cookedRes.postCreatedAt,
          });
          progress.snapshotDone++;
          if (canUseAi && (target.aiStatus === 'pending' || target.aiStatus === 'skipped')) {
            backfilledForAi.push(target.id);
          }
        }
      } else {
        await markSnapshotBackfillUnavailable(target.id, cookedRes.status);
        progress.snapshotFailedCount++;
      }

      await publishProgress({
        ...progress,
        phase: 'snapshots',
        message: `正在慢速补抓完整离线快照（${progress.snapshotDone + progress.snapshotFailedCount} / ${targets.length}）…`,
        updatedAt: Date.now(),
      });
    }
  } catch (err) {
    errors.push((err as Error).message || '补抓中断');
    paused = isPauseError(err);
  } finally {
    activeController = null;
  }

  if (backfilledForAi.length > 0 && canUseAi) {
    await defaultAiWorker.enqueue(backfilledForAi, 'review');
    progress.queuedAiCount = backfilledForAi.length;
    void defaultAiWorker.processAll();
  }

  const remaining = (await getBookmarksNeedingSnapshotBackfill()).length;
  const summaryParts = [
    `正文快照补抓${paused ? '已安全暂停' : '完成'}：成功 ${progress.snapshotDone} 份`,
  ];
  if (progress.snapshotFailedCount > 0) {
    summaryParts.push(`失效/无权限 ${progress.snapshotFailedCount} 篇`);
  }
  if (remaining > 0) {
    summaryParts.push(`剩余 ${remaining} 篇待补抓`);
  }
  const summary = summaryParts.join('，');

  await publishProgress({
    ...progress,
    running: false,
    phase: paused ? 'paused' : errors.length > 0 ? 'error' : 'done',
    message: errors.length > 0 ? `${summary}（${errors[0]}）` : summary,
    updatedAt: Date.now(),
  });

  return {
    fetched: progress.snapshotDone,
    unavailable: progress.snapshotFailedCount,
    remaining,
    paused,
    summary,
    errors,
  };
}

/** 接收来自已过盾 linux.do 页面同源顺风车同步的新增书签并落盘 */
export async function handleIngestPiggybackBookmarks(data: {
  baseOrigin: string;
  username: string;
  items: PiggybackBookmarkPayload[];
  skippedNonPostCount?: number;
}): Promise<{ imported: number; snapshotsFetched: number; queuedForAi: number }> {
  const settings = await getSettings();
  const ignoredIds = new Set(settings.nativeSync.ignoredBookmarkIds);
  const canUseAi = settings.nativeSync.triggerAiOnSync && isLlmConfigured(settings.llm);

  let imported = 0;
  let snapshotsFetched = 0;
  const toQueueAi: string[] = [];

  for (const item of data.items) {
    const res = await importNativeBookmarkRecord({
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
      readStatus: 'unread',
      source: 'native-sync',
      isPrivateMessage: item.isPrivateMessage,
      aiStatus: canUseAi ? 'pending' : 'skipped',
      postCreatedAt: item.postCreatedAt,
      createdAt: item.createdAt,
      ignoredIds,
    });

    if (res.status !== 'imported' || !res.bookmark) continue;
    imported++;

    if (item.fetchStatus === 'ok' && item.cookedHtml?.trim()) {
      const cleanMd = htmlToCleanMarkdown(item.cookedHtml, data.baseOrigin);
      if (cleanMd.trim()) {
        await saveBackfilledSnapshot(res.bookmark.id, cleanMd, {
          postId: item.postId,
          postCreatedAt: item.postCreatedAt,
        });
        snapshotsFetched++;
      }
      if (canUseAi) toQueueAi.push(res.bookmark.id);
    } else if (item.fetchStatus === 'deleted' || item.fetchStatus === 'forbidden') {
      await markSnapshotBackfillUnavailable(res.bookmark.id, item.fetchStatus);
    } else if (canUseAi) {
      toQueueAi.push(res.bookmark.id);
    }
  }

  if (toQueueAi.length > 0 && canUseAi) {
    await defaultAiWorker.enqueue(toQueueAi, 'review');
    void defaultAiWorker.processAll();
  }

  const summary =
    imported > 0
      ? `自动增量同步新增 ${imported} 篇${snapshotsFetched > 0 ? `（含完整快照 ${snapshotsFetched} 份）` : ''}`
      : '自动增量检查完成（无新增书签）';

  await patchSettings({
    nativeSync: {
      ...settings.nativeSync,
      baseOrigin: data.baseOrigin.trim().replace(/\/+$/, '') || settings.nativeSync.baseOrigin,
      username: data.username.trim() || settings.nativeSync.username,
      lastSyncedAt: Date.now(),
      lastSyncSummary: summary,
    },
  });

  return {
    imported,
    snapshotsFetched,
    queuedForAi: toQueueAi.length,
  };
}
