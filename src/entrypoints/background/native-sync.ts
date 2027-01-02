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
  type FetchPostCookedResult,
  fetchCategoryMap,
  fetchPostCookedHtml,
  type NativeDiscourseBookmark,
} from '@/core/discourse/api';
import { parsePostContent } from '@/core/discourse/markdown';
import {
  AbortOperationError,
  CircuitBreakerError,
  CloudflareChallengeError,
  DiscourseRateLimiter,
  ForumAccessError,
  RateLimitPauseError,
  UnauthorizedDiscourseError,
  waitForForum,
} from '@/core/discourse/rate-limiter';
import type {
  BackfillSnapshotsResponse,
  ImportNativeResponse,
  NativeCleanupSummary,
} from '@/core/messaging/protocol';
import { getSettings, patchSettings } from '@/core/settings/store';
import { matchesCleanupAccount, resetNativeCleanup } from '@/core/sync/native-cleanup-state';
import { migrate, nativeKey } from '@/core/sync/native-migration';
import type { NativeImportProgress } from '@/types';
import { defaultAiWorker } from './ai-worker';
import { forumOrigin, resolveForumAccount, snapshotReader } from './forum-account';
import { confirmNativeCleanupAccount, finishNativeCleanup } from './native-cleanup';

export const NATIVE_IMPORT_PROGRESS_KEY = 'dokeep_native_import_progress_v1';

const SNAPSHOT_INTERVAL = 5000;
const REST_EVERY = 20;
const REST_MS = 20_000;

let activeController: AbortController | null = null;
let activeStopReason: 'pause' | 'cancel' | null = null;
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

interface ResumeCapability {
  canResume: boolean;
  resumeLabel?: string;
  baseOrigin?: string;
  username?: string;
  fullAction?: 'scan' | 'confirm';
  recoveryHint?: string;
}

/** 统一根据真实持久化断点计算可恢复能力，确保 UI 按钮与后台 resumeNativeSyncFromProgress 严格一致 */
export async function resolveResumeCapability(
  progress: NativeImportProgress,
): Promise<ResumeCapability> {
  if (progress.mode === 'backfill') {
    const saved = (await browser.storage?.local?.get(BACKFILL_KEY))?.[BACKFILL_KEY] as
      | { baseOrigin: string; ids: string[] }
      | undefined;
    if (saved?.ids?.length) {
      return {
        canResume: true,
        resumeLabel: '继续补抓',
        baseOrigin: saved.baseOrigin,
        recoveryHint: '已保留剩余待补抓队列，点击继续补抓将跳过已完成的楼层。',
      };
    }
    if (progress.retryIds?.length) {
      return {
        canResume: true,
        resumeLabel: '继续补抓',
        baseOrigin: progress.batchBaseOrigin,
        recoveryHint: '已保留剩余待补抓队列，点击继续补抓将跳过已完成的楼层。',
      };
    }
    const remaining = await getBookmarksNeedingSnapshotBackfill(
      undefined,
      vaultDb,
      progress.batchBaseOrigin,
    );
    if (remaining.length > 0) {
      return {
        canResume: true,
        resumeLabel: '继续补抓',
        baseOrigin: progress.batchBaseOrigin,
        recoveryHint: '检测到仍有缺失正文的收藏，点击继续将按队列补抓。',
      };
    }
    return { canResume: false };
  }

  const cfg = (await getSettings()).nativeSync;
  const origin = progress.batchBaseOrigin || cfg.baseOrigin;
  const username = progress.batchUsername || cfg.username;
  if (!origin || !username) {
    return { canResume: false };
  }
  const key = nativeKey(origin, username);

  if (progress.mode === 'full') {
    const task = await vaultDb.nativeTasks.get(key);
    if (task?.phase === 'scan') {
      return {
        canResume: true,
        resumeLabel: '继续扫描',
        baseOrigin: origin,
        username,
        fullAction: 'scan',
        recoveryHint: '已保留扫描页断点，点击继续仅扫描未完成的页面。',
      };
    }
    if (task?.phase === 'write') {
      return {
        canResume: true,
        resumeLabel: '继续写入',
        baseOrigin: origin,
        username,
        fullAction: 'confirm',
        recoveryHint: '已保留写入页断点，点击继续将从上次中断页写入。',
      };
    }
    return { canResume: false };
  }

  if (progress.mode === 'incremental') {
    const delta = await vaultDb.nativeTasks.get(`${key}:delta`);
    if (delta?.phase === 'delta') {
      return {
        canResume: true,
        resumeLabel: '继续同步',
        baseOrigin: origin,
        username,
        recoveryHint: '已保留增量同步断点，点击继续将从上次中断页核对。',
      };
    }
    return { canResume: false };
  }

  return { canResume: false };
}

export async function getActiveNativeSyncProgress(): Promise<NativeImportProgress | null> {
  if (lastProgress && (!lastProgress.running || activeController)) return lastProgress;
  const old =
    lastProgress ??
    ((await browser.storage.local.get(NATIVE_IMPORT_PROGRESS_KEY))[NATIVE_IMPORT_PROGRESS_KEY] as
      | NativeImportProgress
      | undefined);
  if (!old) return null;
  if (old.running && !activeController) {
    const cap = await resolveResumeCapability(old);
    const recovered: NativeImportProgress = {
      ...old,
      running: false,
      phase: 'paused',
      outcome: 'paused',
      canResume: cap.canResume,
      resumeLabel: cap.resumeLabel,
      recoveryHint:
        cap.recoveryHint ??
        '任务因后台休眠、刷新或重启中断，已自动回收阻塞状态；请在「原站同步」中重新发起。',
      message: cap.canResume
        ? '任务已中断，保留上次断点，请继续'
        : '任务已中断，请核对当前状态后重试',
      updatedAt: Date.now(),
    };
    lastProgress = recovered;
    await publishProgress(recovered);
    return recovered;
  }
  return old;
}

export async function stopActiveNativeSync(reason: 'pause' | 'cancel' = 'pause'): Promise<boolean> {
  if (activeController) {
    activeStopReason = reason;
    activeController.abort();
    return true;
  }
  // 无活跃控制器但存储仍残留 running=true（如 MV3 Service Worker 休眠/重启遗留僵尸态）时，立即回收状态让用户脱困
  const stored = (await browser.storage?.local?.get(NATIVE_IMPORT_PROGRESS_KEY))?.[
    NATIVE_IMPORT_PROGRESS_KEY
  ] as NativeImportProgress | undefined;
  const zombie = lastProgress?.running ? lastProgress : stored?.running ? stored : null;
  if (!zombie) return false;
  const finishedAt = Date.now();
  const isCancel = reason === 'cancel';
  const cap = isCancel ? { canResume: false } : await resolveResumeCapability(zombie);
  await publishProgress({
    ...zombie,
    running: false,
    phase: isCancel ? 'cancelled' : 'paused',
    outcome: isCancel ? 'cancelled' : 'paused',
    canResume: cap.canResume,
    resumeLabel: cap.resumeLabel,
    recoveryHint: isCancel
      ? '已清理异常中断的同步状态，可随时重新发起同步。'
      : (cap.recoveryHint ?? '已暂停并清理中断的同步状态，可在「原站同步」中重新发起。'),
    finishedAt,
    message: isCancel ? '已取消中断的同步任务' : '已暂停中断的同步任务',
    updatedAt: finishedAt,
  });
  return true;
}

export async function resumeNativeSyncFromProgress(): Promise<BackfillSnapshotsResponse> {
  const progress = await getActiveNativeSyncProgress();
  if (!progress) {
    return {
      fetched: 0,
      unavailable: 0,
      remaining: (await getBookmarksNeedingSnapshotBackfill()).length,
      paused: false,
      summary: '当前没有可从断点继续的任务',
      errors: [],
    };
  }

  const cap = await resolveResumeCapability(progress);
  if (!cap.canResume) {
    await publishProgress({
      ...progress,
      canResume: false,
      resumeLabel: undefined,
      updatedAt: Date.now(),
    });
    return {
      fetched: 0,
      unavailable: 0,
      remaining: (await getBookmarksNeedingSnapshotBackfill()).length,
      paused: false,
      summary: '未检测到可续跑的断点，请在「原站同步」中确认当前任务状态',
      errors: [],
    };
  }

  if (progress.mode === 'backfill') {
    const saved = (await browser.storage.local.get(BACKFILL_KEY))[BACKFILL_KEY] as
      | { baseOrigin: string; ids: string[] }
      | undefined;
    if (saved?.ids?.length) {
      return runSnapshotBackfillJob({ baseOrigin: saved.baseOrigin, continuous: true }, saved.ids);
    }
    if (progress.retryIds?.length) {
      return runSnapshotBackfillJob(
        {
          baseOrigin: progress.batchBaseOrigin,
          continuous: Boolean(progress.batchContinuous),
        },
        progress.retryIds,
      );
    }
    return runSnapshotBackfillJob({
      baseOrigin: progress.batchBaseOrigin,
      continuous: Boolean(progress.batchContinuous),
    });
  }

  const cfg = (await getSettings()).nativeSync;
  const importedRes = await runNativeBookmarkImport({
    baseOrigin: cap.baseOrigin || cfg.baseOrigin,
    username: cap.username || cfg.username,
    mode: progress.mode,
    action: progress.mode === 'full' ? cap.fullAction : undefined,
    fetchFullSnapshots: cfg.fetchFullSnapshots,
    maxSnapshots: cfg.maxSnapshotsPerRun,
    triggerAi: progress.mode === 'incremental' ? cfg.triggerAiOnSync : false,
  });
  return {
    fetched: importedRes.snapshotsFetched,
    unavailable: importedRes.snapshotsUnavailable,
    remaining: importedRes.remainingWithoutSnapshot,
    paused: importedRes.paused,
    summary: importedRes.summary,
    errors: importedRes.errors,
  };
}

export function appendCleanupSummary(summary: string, cleanup?: NativeCleanupSummary): string {
  if (!cleanup || summary.includes('；清理队列已取消 ')) return summary;
  return `${summary}；清理队列已取消 ${cleanup.cancelled} 条，保留 ${cleanup.retained} 条，待核实 ${cleanup.pending} 条${cleanup.stopped ? '，本轮清理已停止' : ''}`;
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
          baseOrigin,
          username: res.username,
          ...(settings.nativeSync.username.toLowerCase() !== res.username.toLowerCase() ||
          settings.nativeSync.baseOrigin !== baseOrigin
            ? { lastSyncedAt: undefined, lastSyncSummary: undefined }
            : {}),
        },
      });
      const grant = await vaultDb.nativeCleanupGrant.get('current');
      const grantId = grant?.id;
      if (grant && !matchesCleanupAccount(grant, baseOrigin, res.username)) {
        await resetNativeCleanup(vaultDb, grantId);
      }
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
  const now = Date.now();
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
    updatedAt: now,
    startedAt: now,
    canResume: false,
    failedItems: [],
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
  activeStopReason = null;
  const mode = params.mode ?? 'full';
  const progress = progressFor(mode);
  let status: NativeImportProgress['phase'] = 'done';
  try {
    const settings = await getSettings();
    const cfg = settings.nativeSync;
    const baseOrigin = forumOrigin(params.baseOrigin || cfg.baseOrigin);
    progress.batchBaseOrigin = baseOrigin;
    const local = isLocalTestOrigin(baseOrigin);
    const signal = controller.signal;
    const listLimiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 40 : 1200,
      jitterMs: local ? 0 : 600,
      maxRetries: fetchImpl ? 1 : 2,
      maxConsecutiveRateLimits: 2,
    });
    const postLimiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 40 : SNAPSHOT_INTERVAL,
      jitterMs: 0,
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
    progress.batchUsername = username;
    const full = mode === 'full';
    const grant = await vaultDb.nativeCleanupGrant.get('current');
    const matchingGrant = matchesCleanupAccount(grant, baseOrigin, username) ? grant : undefined;
    if (grant && !matchingGrant) await resetNativeCleanup(vaultDb, grant.id);
    const cleanupGrant =
      !full && matchingGrant && (await confirmNativeCleanupAccount(matchingGrant, signal))
        ? matchingGrant
        : undefined;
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
      cleanupGrant,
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
        migrationTail: true,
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
      if (latest.baseOrigin === cfg.baseOrigin && latest.username === cfg.username)
        await patchSettings({
          nativeSync: {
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
      if (targets.length && (params.fetchFullSnapshots ?? cfg.fetchFullSnapshots)) {
        progress.phase = 'snapshots';
        progress.snapshotTotal = targets.length;
        const reader = fetchImpl ?? (await snapshotReader(baseOrigin, username)).fetchImpl;
        progress.snapshotSource = reader ? 'page' : 'background';
        for (const item of targets) {
          if (signal.aborted) throw new AbortOperationError();
          const id = `${item.topicId}:${item.postNumber}`;
          progress.blockedFloor = {
            origin: baseOrigin,
            topicId: item.topicId,
            postNumber: item.postNumber,
          };
          if (
            !local &&
            progress.snapshotDone + progress.snapshotFailedCount > 0 &&
            (progress.snapshotDone + progress.snapshotFailedCount) % REST_EVERY === 0
          ) {
            await publish(`书签已保存，正文补抓休息 ${REST_MS / 1000} 秒后继续`);
            await waitForForum(REST_MS, signal);
          }
          const result = await fetchPostCookedHtml({
            baseOrigin,
            fetchImpl: reader,
            signal,
            limiter: postLimiter,
            topicId: item.topicId,
            postId: item.postId,
            postNumber: item.postNumber,
          });
          progress.blockedFloor = undefined;
          if (result.status === 'ok') {
            const parsed = parsePostContent(result.cookedHtml, baseOrigin);
            if (!parsed.ok || !parsed.markdown.trim()) throw new Error('正文为空，请稍后重试补抓');
            if (
              await saveBackfilledSnapshot(id, parsed.markdown, {
                postId: result.postId,
                postCreatedAt: result.postCreatedAt,
                discourseTags: result.tags,
                discourseCategory: categoryMap.get(result.categoryId ?? -1),
                snapshotStructure: {
                  blocks: parsed.blocks,
                  hasComplexStructure: parsed.hasComplexStructure,
                  parserVersion: parsed.parserVersion,
                  editedAt: result.editedAt,
                },
              })
            )
              progress.snapshotDone++;
          } else if (result.status === 'mismatch') {
            throw new Error(`楼层身份校验未通过（${result.reason}），未写入快照`);
          } else if (result.status === 'missing-floor') {
            throw new Error('接口未返回目标楼层，保留待补抓且未标为失效');
          } else if (result.status === 'empty') {
            throw new Error('接口返回空正文，未写入快照且未标为失效');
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
      if (matchingGrant && !cleanupGrant && task.phase === 'done') {
        res.summary += '；未能核实论坛账号，本轮未清理原站书签';
      }
      if (
        cleanupGrant &&
        task.phase === 'done' &&
        !task.migrationTail &&
        !task.historyAudit &&
        !signal.aborted
      ) {
        await publish('正在复核可取消的原站书签…');
        const cleanup = await finishNativeCleanup(cleanupGrant, signal);
        res.cleanup = cleanup;
        res.summary = appendCleanupSummary(res.summary, cleanup);
        const latest = (await getSettings()).nativeSync;
        if (
          latest.baseOrigin === baseOrigin &&
          latest.username.toLowerCase() === username.toLowerCase()
        )
          await patchSettings({ nativeSync: { lastSyncSummary: res.summary } });
      }
      if (signal.aborted) throw new AbortOperationError();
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
    if (!(error instanceof CloudflareChallengeError || error instanceof ForumAccessError))
      progress.blockedFloor = undefined;
    const isCancelled = controller.signal.aborted && activeStopReason === 'cancel';
    res.paused = !isCancelled && (isPauseError(error) || controller.signal.aborted);
    status = isCancelled ? 'cancelled' : res.paused ? 'paused' : 'error';
    res.summary = isCancelled
      ? progress.phase === 'snapshots'
        ? '已取消补抓，已保存的收藏与正文已保留'
        : '已取消同步，已保存的收藏已保留'
      : progress.phase === 'snapshots'
        ? '书签已保存，正文补抓中断'
        : mode === 'full' && params.action === 'confirm'
          ? '导入或新增核对中断，请按进度继续'
          : '书签检查中断，请重试';
    if (
      isCancelled &&
      mode === 'incremental' &&
      progress.batchBaseOrigin &&
      progress.batchUsername
    ) {
      const taskKey = `${nativeKey(progress.batchBaseOrigin, progress.batchUsername)}:delta`;
      await vaultDb.transaction(
        'rw',
        [vaultDb.nativeTasks, vaultDb.nativeCleanupQueue],
        async () => {
          const task = await vaultDb.nativeTasks.get(taskKey);
          if (!task?.cleanupBatch) return;
          await vaultDb.nativeCleanupQueue.where('batchId').equals(task.cleanupBatch.id).delete();
          await vaultDb.nativeTasks.update(taskKey, { cleanupBatch: undefined });
        },
      );
    }
    res.summary = appendCleanupSummary(res.summary, res.cleanup);
    return res;
  } finally {
    try {
      const finishedAt = Date.now();
      res.snapshotsFetched = progress.snapshotDone;
      res.snapshotsUnavailable = progress.snapshotFailedCount;
      res.queuedForAi = progress.queuedAiCount;
      if (mode === 'incremental' || params.action === 'confirm')
        res.remainingWithoutSnapshot = (await getBookmarksNeedingSnapshotBackfill()).length;
      if (status === 'done' && progress.snapshotFailedCount > 0) {
        status = 'partial';
      }
      const outcome: NativeImportProgress['outcome'] =
        status === 'cancelled'
          ? 'cancelled'
          : status === 'paused'
            ? 'paused'
            : status === 'partial'
              ? 'partial'
              : status === 'error'
                ? 'failed'
                : 'completed';
      const resumeCap =
        status === 'paused' ? await resolveResumeCapability(progress) : { canResume: false };
      await publishProgress({
        ...progress,
        running: false,
        phase: status,
        outcome: status === 'idle' || status === 'preview' ? undefined : outcome,
        canResume: resumeCap.canResume,
        resumeLabel: resumeCap.resumeLabel,
        recoveryHint:
          status === 'cancelled'
            ? '任务已主动取消，已保存的数据不会回滚。'
            : status === 'paused'
              ? (resumeCap.recoveryHint ??
                '未检测到可直接续跑的断点，请在「原站同步」中核对并重新发起。')
              : status === 'partial'
                ? '部分楼层失效或无权限，可在下方失败列表查看或单独重试。'
                : undefined,
        finishedAt,
        message: [res.summary, ...res.errors].filter(Boolean).join(' · '),
        updatedAt: finishedAt,
      });
    } finally {
      activeController = null;
      activeStopReason = null;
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
  const old = (await browser.storage.local.get(NATIVE_IMPORT_PROGRESS_KEY))[
    NATIVE_IMPORT_PROGRESS_KEY
  ] as NativeImportProgress | undefined;
  // 用户主动暂停或取消的任务不自动在后台重启续跑，仅恢复意外中断（running=true）的连续任务
  if (old && !old.running && (old.phase === 'paused' || old.phase === 'cancelled')) {
    return;
  }
  if (saved?.ids?.length && !activeController) {
    await runSnapshotBackfillJob({ baseOrigin: saved.baseOrigin, continuous: true }, saved.ids);
    return;
  }
  // 后台刚唤醒时若发现非连续补抓的遗留僵尸 running=true 状态，立即自动回收为 paused 避免界面永久卡在「进行中」
  if (old?.running && !activeController) {
    await getActiveNativeSyncProgress();
  }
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
  activeStopReason = null;
  const signal = controller.signal;
  const progress = progressFor('backfill');
  progress.phase = 'snapshots';
  let baseOrigin: string | undefined;
  let shouldKeepBackfillKey = false;
  let remainingIds: string[] = [];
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
    if (params.fromOpenPage && (!params.retryId || params.continuous))
      throw new Error('请选择要保存的单个楼层');
    if (params.continuous) await browser.storage.local.set({ [BACKFILL_KEY]: { baseOrigin, ids } });
    remainingIds = [...ids];
    progress.batchBaseOrigin = baseOrigin;
    progress.batchContinuous = Boolean(params.continuous);
    progress.snapshotTotal = ids.length;
    progress.discoveredCount = ids.length;
    const limiter = new DiscourseRateLimiter({
      minIntervalMs: local ? 40 : SNAPSHOT_INTERVAL,
      jitterMs: 0,
      maxRetries: 2,
      maxConsecutiveRateLimits: 2,
    });
    let categories: Map<number, string> | undefined;
    let processed = 0;
    let reader: Awaited<ReturnType<typeof snapshotReader>> | undefined;
    for (const id of ids) {
      if (signal.aborted) throw new AbortOperationError();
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
      const floor = { topicId: row.topicId, postNumber: row.postNumber };
      progress.blockedFloor = { origin: baseOrigin, ...floor };
      if (!reader) {
        reader = await snapshotReader(
          baseOrigin,
          cfg.username,
          params.fromOpenPage ? floor : undefined,
        );
        progress.snapshotSource = reader.post
          ? 'open-floor'
          : reader.fetchImpl
            ? 'page'
            : 'background';
        await publishProgress({
          ...progress,
          message: reader.post ? '正在保存已打开的楼层…' : '正在准备补抓正文…',
          updatedAt: Date.now(),
        });
      }
      if (signal.aborted) throw new AbortOperationError();
      if (!local && processed && processed % REST_EVERY === 0) {
        await publishProgress({
          ...progress,
          message: `正文补抓 ${processed} / ${progress.snapshotTotal} · 休息 ${REST_MS / 1000} 秒后继续`,
          updatedAt: Date.now(),
        });
        await waitForForum(REST_MS, signal);
      }
      if (!reader.post && !row.discourseCategory && !categories)
        categories = await fetchCategoryMap({
          baseOrigin,
          signal,
          limiter,
          fetchImpl: reader.fetchImpl,
        });
      const data: FetchPostCookedResult = reader.post
        ? {
            status: 'ok',
            cookedHtml: reader.post.rawHtml,
            postCreatedAt: reader.post.postCreatedAt,
            tags: reader.post.discourseTags,
          }
        : await fetchPostCookedHtml({
            baseOrigin,
            fetchImpl: reader.fetchImpl,
            topicId: row.topicId,
            postNumber: row.postNumber,
            postId: row.discoursePostId,
            limiter,
            signal,
          });
      if (signal.aborted) throw new AbortOperationError();
      if (data.status === 'ok') {
        const parsed = parsePostContent(data.cookedHtml, baseOrigin);
        if (!parsed.ok || !parsed.markdown.trim()) throw new Error('正文为空，未保存');
        if (
          await saveBackfilledSnapshot(id, parsed.markdown, {
            postId: data.postId,
            postCreatedAt: data.postCreatedAt,
            discourseTags: data.tags,
            discourseCategory:
              reader.post?.discourseCategory || categories?.get(data.categoryId ?? -1),
            isPrivateMessage: reader.post?.isPrivateMessage,
            snapshotStructure: {
              blocks: parsed.blocks,
              hasComplexStructure: parsed.hasComplexStructure,
              parserVersion: parsed.parserVersion,
              editedAt: data.editedAt,
            },
          })
        )
          progress.snapshotDone++;
      } else if (data.status === 'mismatch') {
        throw new Error(`楼层身份校验未通过（${data.reason}），已保留原状`);
      } else if (data.status === 'missing-floor') {
        throw new Error('接口未返回目标楼层，保留待补抓且未标为失效');
      } else if (data.status === 'empty') {
        throw new Error('接口返回空正文，已保留原状且未标为失效');
      } else {
        await markSnapshotBackfillUnavailable(id, data.status);
        progress.snapshotFailedCount++;
        progress.failedItems = [
          ...(progress.failedItems ?? []).slice(-49),
          {
            bookmarkId: id,
            label: `${row.title} #${row.postNumber}`,
            reason: data.status === 'deleted' ? '原帖或楼层已删除（404）' : '无权访问该楼层（403）',
            status: data.status,
          },
        ];
      }
      remainingIds = remainingIds.filter((itemId) => itemId !== id);
      progress.blockedFloor = undefined;
      processed++;
      const left = progress.snapshotTotal - processed;
      const rests =
        Math.floor((progress.snapshotTotal - 1) / REST_EVERY) -
        Math.floor((processed - 1) / REST_EVERY);
      const eta =
        local || !left
          ? ''
          : ` · 约剩 ${Math.ceil((left * SNAPSHOT_INTERVAL + rests * (REST_MS - SNAPSHOT_INTERVAL)) / 60000)} 分钟`;
      await publishProgress({
        ...progress,
        message: `正文补抓 ${processed} / ${progress.snapshotTotal}${eta}`,
        updatedAt: Date.now(),
      });
    }
  } catch (error) {
    if (
      !(
        error instanceof CloudflareChallengeError ||
        error instanceof ForumAccessError ||
        params.fromOpenPage
      )
    )
      progress.blockedFloor = undefined;
    const isCancelled = signal.aborted && activeStopReason === 'cancel';
    result.cancelled = isCancelled;
    result.paused = !isCancelled && (isPauseError(error) || signal.aborted);
    shouldKeepBackfillKey = Boolean(params.continuous) && result.paused && remainingIds.length > 0;
    result.errors.push((error as Error).message);
  } finally {
    try {
      if (shouldKeepBackfillKey && baseOrigin) {
        await browser.storage.local.set({
          [BACKFILL_KEY]: { baseOrigin, ids: remainingIds },
        });
      } else {
        await browser.storage.local.remove(BACKFILL_KEY);
      }
      const finishedAt = Date.now();
      result.fetched = progress.snapshotDone;
      result.unavailable = progress.snapshotFailedCount;
      result.remaining = (
        await getBookmarksNeedingSnapshotBackfill(undefined, vaultDb, baseOrigin)
      ).length;
      const isPartial =
        !result.cancelled && !result.paused && result.errors.length === 0 && result.unavailable > 0;
      const state = result.cancelled
        ? '已取消'
        : result.paused
          ? '已暂停'
          : result.errors.length
            ? '中断'
            : isPartial
              ? '部分完成'
              : '本批结束';
      result.summary = `正文补抓${state}，成功 ${result.fetched} 份，失效/无权限 ${result.unavailable} 篇，剩余 ${result.remaining} 篇`;
      const phase: NativeImportProgress['phase'] = result.cancelled
        ? 'cancelled'
        : result.paused
          ? 'paused'
          : result.errors.length
            ? 'error'
            : isPartial
              ? 'partial'
              : 'done';
      const outcome: NativeImportProgress['outcome'] = result.cancelled
        ? 'cancelled'
        : result.paused
          ? 'paused'
          : result.errors.length
            ? 'failed'
            : isPartial
              ? 'partial'
              : 'completed';
      const canResume = result.paused && (remainingIds.length > 0 || result.remaining > 0);
      await publishProgress({
        ...progress,
        running: false,
        phase,
        outcome,
        canResume,
        resumeLabel: canResume ? '继续补抓' : undefined,
        retryIds: canResume ? remainingIds : undefined,
        recoveryHint: result.cancelled
          ? '任务已主动取消，已保存的正文快照均已保留。'
          : canResume
            ? '已保留剩余待补抓队列，点击继续补抓将跳过已完成的楼层。'
            : isPartial
              ? '部分楼层已标记为失效或无权限，可在下方查看明细或单独重试。'
              : undefined,
        finishedAt,
        message: [result.summary, ...result.errors].filter(Boolean).join(' · '),
        updatedAt: finishedAt,
      });
    } finally {
      activeController = null;
      activeStopReason = null;
    }
  }
  return result;
}
