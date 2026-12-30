import { browser } from 'wxt/browser';
import { isLlmConfigured } from '@/core/ai/client';
import { type NativeTask, vaultDb } from '@/core/db';
import {
  getBookmarksNeedingSnapshotBackfill,
  markSnapshotBackfillUnavailable,
  saveBackfilledSnapshot,
} from '@/core/db/repository';
import {
  detectCurrentDiscourseUser,
  fetchCategoryMap,
  fetchPostCookedHtml,
  type NativeDiscourseBookmark,
} from '@/core/discourse/api';
import { htmlToCleanMarkdown } from '@/core/discourse/markdown';
import {
  AbortOperationError,
  CircuitBreakerError,
  CloudflareChallengeError,
  DiscourseRateLimiter,
  ForumAccessError,
  RateLimitPauseError,
  UnauthorizedDiscourseError,
} from '@/core/discourse/rate-limiter';
import type { BackfillSnapshotsResponse, ImportNativeResponse } from '@/core/messaging/protocol';
import { getSettings, patchSettings } from '@/core/settings/store';
import { migrate } from '@/core/sync/native-migration';
import type { NativeImportProgress } from '@/types';
import { defaultAiWorker } from './ai-worker';
import { forumOrigin, resolveForumAccount } from './forum-account';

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
    err instanceof ForumAccessError ||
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

export async function getActiveNativeSyncProgress(): Promise<NativeImportProgress | null> {
  if (lastProgress) return lastProgress;
  const old = (await browser.storage.local.get(NATIVE_IMPORT_PROGRESS_KEY))[
    NATIVE_IMPORT_PROGRESS_KEY
  ] as NativeImportProgress | undefined;
  if (!old) return null;
  return old.running
    ? { ...old, running: false, phase: 'paused', message: '任务已中断，保留上次断点，请继续' }
    : old;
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
  source?: 'page' | 'api';
}> {
  try {
    baseOrigin = forumOrigin(baseOrigin);
    const res = await resolveForumAccount(baseOrigin);
    if (res.username) {
      const settings = await getSettings();
      await patchSettings({
        nativeSync: {
          ...settings.nativeSync,
          baseOrigin,
          username: res.username,
          ...(settings.nativeSync.username.toLowerCase() !== res.username.toLowerCase() ||
          settings.nativeSync.baseOrigin !== baseOrigin
            ? { lastSyncedAt: undefined, lastSyncSummary: undefined }
            : {}),
        },
      });
      return { ok: true, ...res };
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
      error:
        err instanceof TypeError
          ? '账号识别失败，请检查站点地址和网络连接。'
          : (err as Error).message || '自动识别账号失败',
    };
  }
}

type ImportOptions = Parameters<
  import('@/core/messaging/protocol').ProtocolMap['importNativeBookmarks']
>[0];

function emptyResult(): ImportNativeResponse {
  return {
    imported: 0,
    skipped: 0,
    skippedNonPost: 0,
    snapshotsFetched: 0,
    snapshotsUnavailable: 0,
    remainingWithoutSnapshot: 0,
    queuedForAi: 0,
    paused: false,
    summary: '',
    errors: [],
  };
}

function progressFor(mode: NativeImportProgress['mode']): NativeImportProgress {
  return {
    running: true,
    mode,
    phase: 'detecting',
    message: '正在准备任务…',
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
}

export async function runNativeBookmarkImport(
  params: ImportOptions,
  fetchImpl?: typeof fetch,
): Promise<ImportNativeResponse> {
  const res = emptyResult();
  if (activeController) {
    res.summary = '已有导入或补抓任务正在运行';
    res.errors.push(res.summary);
    return res;
  }
  const controller = new AbortController();
  activeController = controller;
  const mode = params.mode ?? 'full';
  const progress = progressFor(mode);
  let status: NativeImportProgress['phase'] = 'done';
  try {
    const settings = await getSettings();
    const cfg = settings.nativeSync;
    const baseOrigin = forumOrigin(params.baseOrigin || cfg.baseOrigin);
    const local = isLocalTestOrigin(baseOrigin);
    const signal = controller.signal;
    const listLimiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 40 : 1200,
      jitterMs: local ? 0 : 600,
      maxRetries: fetchImpl ? 1 : 2,
      maxConsecutiveRateLimits: 2,
    });
    const postLimiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 40 : 1800,
      jitterMs: local ? 0 : 800,
      maxRetries: fetchImpl ? 1 : 2,
      maxConsecutiveRateLimits: 2,
    });
    const publish = async (message: string) => {
      progress.message = message;
      progress.updatedAt = Date.now();
      await publishProgress({ ...progress });
    };
    await publish('正在准备书签同步…');
    const username =
      params.username?.trim() ||
      (params.username === undefined && cfg.baseOrigin === baseOrigin ? cfg.username.trim() : '') ||
      (fetchImpl
        ? (await detectCurrentDiscourseUser({ baseOrigin, signal, fetchImpl })).username
        : (await resolveForumAccount(baseOrigin, signal)).username);
    if (!username) throw new UnauthorizedDiscourseError('请先登录 Linux.do');
    res.detectedUsername = username;
    const full = mode === 'full';
    const added: NativeDiscourseBookmark[] = [];
    const onProgress = async (task: NativeTask) => {
      progress.phase = 'listing';
      progress.pagesFetched = task.paths.length;
      progress.discoveredCount = task.scanned;
      progress.importedCount = task.imported;
      progress.skippedCount = task.existing + task.ignored;
      progress.skippedNonPostCount = task.nonPost;
      await publish(
        task.phase === 'write'
          ? `正在写入第 ${task.written} / ${task.paths.length} 页`
          : `已检查 ${task.paths.length} 页，共 ${task.scanned} 条`,
      );
    };
    const opts = {
      baseOrigin,
      username,
      mode,
      fetchImpl,
      signal,
      limiter: listLimiter,
      action: params.action,
      read: params.importAsRead ?? cfg.importAsRead,
      ignored: new Set(cfg.ignoredBookmarkIds),
      onProgress,
      onAdded: (item: NativeDiscourseBookmark) => {
        if (!full) added.push(item);
      },
    };
    if (
      full &&
      params.action === 'scan' &&
      !fetchImpl &&
      (cfg.username !== username || cfg.baseOrigin !== baseOrigin)
    ) {
      await patchSettings({
        nativeSync: {
          ...cfg,
          username,
          baseOrigin,
          lastSyncedAt: undefined,
          lastSyncSummary: undefined,
        },
      });
    }
    if (params.action === 'discard') {
      await migrate(opts);
      res.summary = '已取消扫描，已保存的收藏保留';
      status = 'idle';
      return res;
    }
    const categoryMap =
      params.action === 'confirm'
        ? new Map<number, string>()
        : await fetchCategoryMap({ baseOrigin, fetchImpl, signal, limiter: listLimiter });
    const task = await migrate({ ...opts, categoryMap, maxPages: full ? 50 : fetchImpl ? 3 : 10 });
    res.imported = task.imported;
    res.skipped = task.existing + task.ignored;
    res.skippedNonPost = task.nonPost;
    if (task.phase === 'preview') {
      status = 'preview';
      res.summary = `已扫描 ${task.scanned} 条，预计新增 ${task.estimated} 篇，请核对后确认导入`;
      return res;
    }
    if (full && task.phase !== 'done') {
      status = 'paused';
      res.paused = true;
      res.summary = `已分批处理 ${task.paths.length} 页，尚有下一页，请继续${full ? '扫描' : '增量同步'}`;
      return res;
    }
    if (full) {
      // 首次写入不触发 AI 或正文。回查扫描期间新增书签，按未读保存。
      await publish('历史书签已核对，正在检查扫描期间的新增…');
      const delta = await migrate({
        ...opts,
        mode: 'incremental',
        action: undefined,
        categoryMap: await fetchCategoryMap({ baseOrigin, signal, limiter: listLimiter }),
        maxPages: 10,
        onProgress: async (current) => {
          progress.importedCount = task.imported + current.imported;
          await publish(`已核对历史，正在检查新增第 ${current.paths.length} 页`);
        },
      });
      if (delta.phase !== 'done') {
        status = 'paused';
        res.paused = true;
        res.summary = '历史书签已核对，新增检查仍有下一页，请继续增量同步';
        return res;
      }
      res.imported += delta.imported;
    }
    if (task.phase !== 'done') {
      res.paused = true;
      status = 'paused';
      res.summary = `已处理 ${task.paths.length} 页，新增 ${task.imported} 篇，尚有下一页，请继续增量同步`;
    } else {
      res.summary = `${full ? '全量导入核对' : '增量同步'}完成，新增 ${res.imported} 篇`;
      const latest = (await getSettings()).nativeSync;
      await patchSettings({
        nativeSync: {
          ...latest,
          username,
          baseOrigin,
          lastSyncedAt: Date.now(),
          lastSyncSummary: res.summary,
        },
      });
    }
    if (!full) {
      const targets = added.slice(
        0,
        Math.max(1, Math.min(fetchImpl ? 10 : 100, params.maxSnapshots ?? cfg.maxSnapshotsPerRun)),
      );
      const invalid = new Set<string>();
      if (params.fetchFullSnapshots ?? cfg.fetchFullSnapshots) {
        progress.phase = 'snapshots';
        progress.snapshotTotal = targets.length;
        for (const item of targets) {
          if (signal.aborted) throw new AbortOperationError();
          const id = `${item.topicId}:${item.postNumber}`;
          const result = await fetchPostCookedHtml({
            baseOrigin,
            fetchImpl,
            signal,
            limiter: postLimiter,
            topicId: item.topicId,
            postId: item.postId,
            postNumber: item.postNumber,
          });
          if (result.status === 'ok') {
            const md = htmlToCleanMarkdown(result.cookedHtml, baseOrigin);
            if (!md.trim()) throw new Error('正文为空，请稍后重试补抓');
            if (
              await saveBackfilledSnapshot(id, md, {
                postId: result.postId,
                postCreatedAt: result.postCreatedAt,
                discourseTags: result.tags,
                discourseCategory: categoryMap.get(result.categoryId ?? -1),
              })
            )
              progress.snapshotDone++;
          } else {
            invalid.add(id);
            await markSnapshotBackfillUnavailable(id, result.status);
            progress.snapshotFailedCount++;
          }
          await publish(
            `书签已保存，补抓正文 ${progress.snapshotDone + progress.snapshotFailedCount} / ${targets.length}`,
          );
        }
        if (progress.snapshotDone) res.summary += `，补抓完整快照 ${progress.snapshotDone} 份`;
      }
      if (params.triggerAi && isLlmConfigured(settings.llm) && added.length) {
        progress.queuedAiCount = await defaultAiWorker.enqueue(
          added
            .slice(0, Math.min(100, cfg.maxSnapshotsPerRun))
            .map((item) => `${item.topicId}:${item.postNumber}`)
            .filter((id) => !invalid.has(id)),
          'review',
        );
        if (progress.queuedAiCount) void defaultAiWorker.processAll();
        res.summary += `，提交 AI 审核 ${progress.queuedAiCount} 篇`;
      }
    }
    return res;
  } catch (error) {
    const msg = (error as Error).message || '未知错误';
    res.errors.push(msg);
    res.paused = isPauseError(error) || controller.signal.aborted;
    status = res.paused ? 'paused' : 'error';
    res.summary =
      progress.phase === 'snapshots'
        ? '书签已保存，正文补抓中断'
        : mode === 'full' && params.action === 'confirm'
          ? '导入或新增核对中断，请按进度继续'
          : '书签检查中断，请重试';
    return res;
  } finally {
    try {
      res.snapshotsFetched = progress.snapshotDone;
      res.snapshotsUnavailable = progress.snapshotFailedCount;
      res.queuedForAi = progress.queuedAiCount;
      if (mode === 'incremental' || params.action === 'confirm')
        res.remainingWithoutSnapshot = (await getBookmarksNeedingSnapshotBackfill()).length;
      await publishProgress({
        ...progress,
        running: false,
        phase: status,
        message: [res.summary, ...res.errors].join(' · '),
        updatedAt: Date.now(),
      });
    } finally {
      activeController = null;
    }
  }
}

// 连续任务只持久化待处理 ID。重启后从本地快照状态恢复，不自动重试已暂停的任务。
const BACKFILL_KEY = 'dokeep_continuous_backfill';
type BackfillParams = NonNullable<
  Parameters<import('@/core/messaging/protocol').ProtocolMap['backfillMissingSnapshots']>[0]
>;
export async function resumeBackfill() {
  const saved = (await browser.storage.local.get(BACKFILL_KEY))[BACKFILL_KEY] as
    | { baseOrigin: string; ids: string[] }
    | undefined;
  if (saved?.ids?.length && !activeController)
    await runSnapshotBackfillJob({ baseOrigin: saved.baseOrigin, continuous: true }, saved.ids);
}

export async function runSnapshotBackfillJob(
  params: BackfillParams = {},
  resume?: string[],
): Promise<BackfillSnapshotsResponse> {
  const result: BackfillSnapshotsResponse = {
    fetched: 0,
    unavailable: 0,
    remaining: 0,
    paused: false,
    summary: '',
    errors: [],
  };
  if (activeController) {
    result.summary = '已有同步或补抓任务正在运行';
    result.errors.push(result.summary);
    return result;
  }
  const controller = new AbortController();
  activeController = controller;
  const signal = controller.signal;
  const progress = progressFor('backfill');
  progress.phase = 'snapshots';
  let current = '';
  let baseOrigin: string | undefined;
  try {
    const cfg = (await getSettings()).nativeSync;
    baseOrigin = forumOrigin(params.baseOrigin || cfg.baseOrigin);
    const local = isLocalTestOrigin(baseOrigin);
    const max = Math.max(1, Math.min(100, params.maxCount ?? cfg.maxSnapshotsPerRun));
    const ids =
      resume ??
      (params.retryId
        ? [params.retryId]
        : (
            await getBookmarksNeedingSnapshotBackfill(
              params.continuous ? undefined : max,
              vaultDb,
              baseOrigin,
            )
          ).map((b) => b.id));
    await publishProgress({ ...progress, message: '正在准备补抓队列…', updatedAt: Date.now() });
    if (params.continuous) await browser.storage.local.set({ [BACKFILL_KEY]: { baseOrigin, ids } });
    progress.snapshotTotal = ids.length;
    progress.discoveredCount = ids.length;
    const limiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 40 : 1800,
      jitterMs: local ? 0 : 800,
      maxRetries: 2,
      maxConsecutiveRateLimits: 2,
    });
    let categories: Map<number, string> | undefined;
    let processed = 0;
    for (const id of ids) {
      if (signal.aborted) throw new AbortOperationError();
      current = id;
      const row = await vaultDb.bookmarks.get(id);
      if (
        !row ||
        row.deletedAt ||
        row.hasSnapshot ||
        (!params.retryId && row.snapshotBackfillFailed)
      ) {
        progress.snapshotTotal--;
        continue;
      }
      if (new URL(row.url).origin !== baseOrigin) {
        progress.snapshotTotal--;
        continue;
      }
      if (!row.discourseCategory && !categories)
        categories = await fetchCategoryMap({ baseOrigin, signal, limiter });
      const data = await fetchPostCookedHtml({
        baseOrigin,
        topicId: row.topicId,
        postNumber: row.postNumber,
        postId: row.discoursePostId,
        limiter,
        signal,
      });
      if (data.status === 'ok') {
        const md = htmlToCleanMarkdown(data.cookedHtml, baseOrigin);
        if (!md.trim()) throw new Error('正文为空，未保存');
        if (
          await saveBackfilledSnapshot(id, md, {
            postId: data.postId,
            postCreatedAt: data.postCreatedAt,
            discourseTags: data.tags,
            discourseCategory: categories?.get(data.categoryId ?? -1),
          })
        )
          progress.snapshotDone++;
      } else {
        await markSnapshotBackfillUnavailable(id, data.status);
        progress.snapshotFailedCount++;
      }
      processed++;
      const left = progress.snapshotTotal - processed;
      const eta = local ? '' : ` · 约剩 ${Math.ceil((left * 2.2) / 60)} 分钟`;
      await publishProgress({
        ...progress,
        message: `正文补抓 ${processed} / ${progress.snapshotTotal}${eta}`,
        updatedAt: Date.now(),
      });
    }
  } catch (error) {
    result.paused = isPauseError(error) || signal.aborted;
    result.errors.push((current ? `${current} · ` : '') + (error as Error).message);
  } finally {
    try {
      await browser.storage.local.remove(BACKFILL_KEY);
      result.fetched = progress.snapshotDone;
      result.unavailable = progress.snapshotFailedCount;
      result.remaining = (
        await getBookmarksNeedingSnapshotBackfill(undefined, vaultDb, baseOrigin)
      ).length;
      const state = result.paused ? '已暂停' : result.errors.length ? '中断' : '本批结束';
      result.summary = `正文补抓${state}，成功 ${result.fetched} 份，失效/无权限 ${result.unavailable} 篇，剩余 ${result.remaining} 篇`;
      await publishProgress({
        ...progress,
        running: false,
        phase: result.paused ? 'paused' : result.errors.length ? 'error' : 'done',
        message: [result.summary, ...result.errors].join(' · '),
        updatedAt: Date.now(),
      });
    } finally {
      activeController = null;
    }
  }
  return result;
}
