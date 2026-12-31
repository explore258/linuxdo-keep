import { browser } from 'wxt/browser';
import type { VaultDatabase } from '@/core/db';
import { vaultDb } from '@/core/db';
import type { CheckFloorUpdateResponse } from '@/core/messaging/protocol';
import { getSettings } from '@/core/settings/store';
import type {
  AppSettings,
  BatchSnapshotItemResult,
  BatchSnapshotJobState,
  BatchSnapshotScope,
} from '@/types';
import { applySingleFloorCandidate, checkSingleFloorCandidate } from './snapshot-update-runner';

export const BATCH_SNAPSHOT_JOB_KEY = 'dokeep_batch_snapshot_job_v1';

export interface BatchSnapshotRunnerDeps {
  db?: VaultDatabase;
  settings?: AppSettings;
  checkFloor?: (opts: {
    bookmarkId: string;
    signal?: AbortSignal;
    db?: VaultDatabase;
    settings?: AppSettings;
  }) => Promise<CheckFloorUpdateResponse>;
  applyCandidate?: typeof applySingleFloorCandidate;
  persist?: (state: BatchSnapshotJobState | null) => Promise<void>;
  load?: () => Promise<BatchSnapshotJobState | null>;
}

const DEFAULT_SCOPE_LABELS: Record<BatchSnapshotScope, string> = {
  selected: '已选收藏',
  missing: '缺失快照',
  failed: '失败重试',
  'all-in-scope': '当前范围全部收藏',
};

interface BatchSnapshotStartParams {
  scope: BatchSnapshotScope;
  scopeLabel?: string;
  bookmarkIds: string[];
  mode?: 'new' | 'resume' | 'retry-failed';
}

function recalcCounts(items: BatchSnapshotItemResult[]) {
  let updatedCount = 0;
  let unchangedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let cancelledCount = 0;
  let done = 0;
  for (const item of items) {
    if (item.status === 'updated') {
      updatedCount++;
      done++;
    } else if (item.status === 'unchanged') {
      unchangedCount++;
      done++;
    } else if (item.status === 'failed') {
      failedCount++;
      done++;
    } else if (item.status === 'skipped') {
      skippedCount++;
      done++;
    } else if (item.status === 'cancelled') {
      cancelledCount++;
    }
  }
  return { updatedCount, unchangedCount, failedCount, skippedCount, cancelledCount, done };
}

async function defaultPersist(state: BatchSnapshotJobState | null): Promise<void> {
  try {
    if (!state) {
      await browser.storage?.local?.remove(BATCH_SNAPSHOT_JOB_KEY);
    } else {
      await browser.storage?.local?.set({ [BATCH_SNAPSHOT_JOB_KEY]: state });
    }
  } catch {
    // 测试环境无 storage 时忽略
  }
}

async function defaultLoad(): Promise<BatchSnapshotJobState | null> {
  try {
    const raw = (await browser.storage?.local?.get(BATCH_SNAPSHOT_JOB_KEY))?.[
      BATCH_SNAPSHOT_JOB_KEY
    ] as BatchSnapshotJobState | undefined;
    return raw ?? null;
  } catch {
    return null;
  }
}

export class BatchSnapshotManager {
  private activeController: AbortController | null = null;
  private stopReason: 'pause' | 'cancel' | null = null;
  private memoryState: BatchSnapshotJobState | null = null;
  private runningJob: {
    started: Promise<BatchSnapshotJobState>;
    finished: Promise<BatchSnapshotJobState>;
  } | null = null;

  constructor(private readonly defaultDeps: BatchSnapshotRunnerDeps = {}) {}

  private async persist(state: BatchSnapshotJobState | null, deps?: BatchSnapshotRunnerDeps) {
    this.memoryState = state ? structuredClone(state) : null;
    await (deps?.persist ?? this.defaultDeps.persist ?? defaultPersist)(state);
  }

  async getState(deps?: BatchSnapshotRunnerDeps): Promise<BatchSnapshotJobState | null> {
    if (this.memoryState) {
      return structuredClone(this.memoryState);
    }
    const stored = await (deps?.load ?? this.defaultDeps.load ?? defaultLoad)();
    if (this.memoryState) return structuredClone(this.memoryState);
    if (!stored) return null;
    if (stored.status === 'running') {
      // 刷新或 SW 重启后，未完成的 running 状态恢复为 paused 并保留断点
      const recovered: BatchSnapshotJobState = {
        ...stored,
        status: 'paused',
        currentBookmarkId: undefined,
        canResume: stored.items.some((i) => i.status === 'pending' || i.status === 'checking'),
        updatedAt: Date.now(),
        message: '任务因刷新或重启中断，已保留断点与逐条结果，可继续执行',
        recoveryHint: '点击「继续维护」将从未完成的楼层继续，已完成或无变化的楼层不会重复写入。',
        items: stored.items.map((item) =>
          item.status === 'checking' ? { ...item, status: 'pending', updatedAt: Date.now() } : item,
        ),
      };
      await this.persist(recovered, deps);
      return structuredClone(recovered);
    }
    this.memoryState = structuredClone(stored);
    return structuredClone(stored);
  }

  async clearState(deps?: BatchSnapshotRunnerDeps): Promise<boolean> {
    if (this.runningJob) return false;
    await this.persist(null, deps);
    return true;
  }

  pause(): { paused: boolean; state: BatchSnapshotJobState | null } {
    if (!this.activeController) {
      return { paused: false, state: this.memoryState ? structuredClone(this.memoryState) : null };
    }
    this.stopReason = 'pause';
    this.activeController.abort();
    return { paused: true, state: this.memoryState ? structuredClone(this.memoryState) : null };
  }

  cancel(): { cancelled: boolean; state: BatchSnapshotJobState | null } {
    if (!this.activeController) {
      return {
        cancelled: false,
        state: this.memoryState ? structuredClone(this.memoryState) : null,
      };
    }
    this.stopReason = 'cancel';
    this.activeController.abort();
    return { cancelled: true, state: this.memoryState ? structuredClone(this.memoryState) : null };
  }

  private async startInternal(
    params: BatchSnapshotStartParams,
    deps: BatchSnapshotRunnerDeps | undefined,
    onStarted: (state: BatchSnapshotJobState) => void,
  ): Promise<BatchSnapshotJobState> {
    const db = deps?.db ?? this.defaultDeps.db ?? vaultDb;
    const settings = deps?.settings ?? this.defaultDeps.settings ?? (await getSettings());
    const checkFloor = deps?.checkFloor ?? this.defaultDeps.checkFloor ?? checkSingleFloorCandidate;
    const applyCandidate =
      deps?.applyCandidate ?? this.defaultDeps.applyCandidate ?? applySingleFloorCandidate;

    const now = Date.now();
    let job: BatchSnapshotJobState;
    const prev = await this.getState(deps);

    if (params.mode === 'resume' && prev && prev.items.some((i) => i.status === 'pending')) {
      job = {
        ...prev,
        status: 'running',
        currentBookmarkId: undefined,
        finishedAt: undefined,
        updatedAt: now,
        canResume: false,
        recoveryHint: undefined,
        message: '正在从断点继续批量快照维护…',
        items: prev.items.map((item) => ({ ...item })),
      };
    } else {
      const targetIds =
        params.mode === 'retry-failed' && prev
          ? prev.items.filter((i) => i.status === 'failed').map((i) => i.bookmarkId)
          : Array.from(new Set(params.bookmarkIds.filter(Boolean)));

      const items: BatchSnapshotItemResult[] = [];
      const bookmarks = await db.bookmarks.bulkGet(targetIds);
      for (const [index, id] of targetIds.entries()) {
        const bm = bookmarks[index];
        if (!bm || bm.deletedAt) {
          items.push({
            bookmarkId: id,
            topicId: bm?.topicId ?? 0,
            postNumber: bm?.postNumber ?? 0,
            title: bm?.title ?? id,
            url: bm?.url,
            status: 'skipped',
            error: '该收藏不存在或位于回收站中',
            updatedAt: now,
          });
          continue;
        }
        items.push({
          bookmarkId: bm.id,
          topicId: bm.topicId,
          postNumber: bm.postNumber,
          title: bm.title,
          url: bm.url,
          status: 'pending',
          updatedAt: now,
        });
      }

      const counts = recalcCounts(items);
      job = {
        jobId: `batch-${now}-${Math.random().toString(36).slice(2, 7)}`,
        status: 'running',
        scope: params.scope,
        scopeLabel:
          params.scopeLabel?.trim() ||
          (params.mode === 'retry-failed' ? '失败项重试' : DEFAULT_SCOPE_LABELS[params.scope]),
        total: items.length,
        ...counts,
        cursor: 0,
        startedAt: now,
        updatedAt: now,
        message:
          items.length > 0 ? `正在准备批量检查（共 ${items.length} 条）…` : '当前范围无待处理收藏',
        canResume: false,
        items,
      };
    }

    const controller = new AbortController();
    this.activeController = controller;
    this.stopReason = null;
    await this.persist(job, deps);
    onStarted(structuredClone(job));

    const runLoop = async (): Promise<BatchSnapshotJobState> => {
      let autoPauseReason: string | null = null;
      let autoPauseHint: string | undefined;

      try {
        for (let i = 0; i < job.items.length; i++) {
          const item = job.items[i]!;
          if (item.status !== 'pending') continue;

          if (controller.signal.aborted) break;

          job.cursor = i;
          job.currentBookmarkId = item.bookmarkId;
          item.status = 'checking';
          item.updatedAt = Date.now();
          job.updatedAt = Date.now();
          job.message = `正在检查 ${i + 1} / ${job.total}：${item.title} (#${item.postNumber})`;
          await this.persist(job, deps);

          const checkRes = await checkFloor({
            bookmarkId: item.bookmarkId,
            signal: controller.signal,
            db,
            settings,
          });

          if (controller.signal.aborted) {
            item.status = this.stopReason === 'cancel' ? 'cancelled' : 'pending';
            item.updatedAt = Date.now();
            break;
          }

          if (!checkRes.ok) {
            if (checkRes.status === 'challenge' || checkRes.status === 'rate-limit') {
              item.status = 'pending';
              item.error = checkRes.message;
              item.errorStatus = checkRes.status;
              item.updatedAt = Date.now();
              autoPauseReason = checkRes.message;
              autoPauseHint =
                checkRes.status === 'challenge'
                  ? '请先在浏览器打开原帖完成站点验证，再回来点击「继续维护」。'
                  : '请稍等片刻降低请求频率后，点击「继续维护」。';
              break;
            }
            if (checkRes.status === 'unauthorized') {
              item.status = 'pending';
              item.error = checkRes.message;
              item.errorStatus = checkRes.status;
              item.updatedAt = Date.now();
              autoPauseReason = checkRes.message;
              autoPauseHint = '请先确认论坛登录账号正确，再点击「继续维护」。';
              break;
            }
            item.status = 'failed';
            item.error = checkRes.message;
            item.errorStatus = checkRes.status;
            item.updatedAt = Date.now();
          } else if (checkRes.candidate.diffKind === 'unchanged') {
            item.status = 'unchanged';
            item.diffKind = 'unchanged';
            item.error = undefined;
            item.errorStatus = undefined;
            item.updatedAt = Date.now();
          } else {
            const applied = await applyCandidate({
              candidate: checkRes.candidate,
              db,
              settings,
            });
            if (!applied.ok) {
              item.status = 'failed';
              item.error = applied.detail;
              item.errorStatus = applied.reason;
              item.updatedAt = Date.now();
            } else if (applied.skippedUnchanged) {
              item.status = 'unchanged';
              item.diffKind = 'unchanged';
              item.updatedAt = Date.now();
            } else {
              item.status = 'updated';
              item.diffKind = checkRes.candidate.diffKind;
              item.addedLines = checkRes.candidate.addedLines;
              item.removedLines = checkRes.candidate.removedLines;
              item.revision = applied.revision;
              item.error = undefined;
              item.errorStatus = undefined;
              item.updatedAt = Date.now();
            }
          }

          Object.assign(job, recalcCounts(job.items));
          job.updatedAt = Date.now();
          await this.persist(job, deps);
        }

        const finishedAt = Date.now();
        job.currentBookmarkId = undefined;

        if (this.stopReason === 'cancel') {
          for (const item of job.items) {
            if (item.status === 'pending' || item.status === 'checking') {
              item.status = 'cancelled';
              item.updatedAt = finishedAt;
            }
          }
          Object.assign(job, recalcCounts(job.items));
          job.status = 'cancelled';
          job.finishedAt = finishedAt;
          job.canResume = false;
          job.message = `批量维护已取消（已更新 ${job.updatedCount}，无变化 ${job.unchangedCount}，失败 ${job.failedCount}，已取消 ${job.cancelledCount}）`;
          job.recoveryHint =
            job.failedCount > 0
              ? '已写入的更新保留，可点击「重试失败项」单独补救失败记录。'
              : '已写入的更新均已保留，未处理项未改动。';
        } else if (this.stopReason === 'pause' || autoPauseReason) {
          for (const item of job.items) {
            if (item.status === 'checking') {
              item.status = 'pending';
              item.updatedAt = finishedAt;
            }
          }
          Object.assign(job, recalcCounts(job.items));
          job.status = 'paused';
          job.canResume = job.items.some((i) => i.status === 'pending');
          job.message =
            autoPauseReason ??
            `批量维护已暂停（已处理 ${job.done} / ${job.total}，已更新 ${job.updatedCount}，失败 ${job.failedCount}）`;
          job.recoveryHint =
            autoPauseHint ?? '点击「继续维护」将从断点继续，已处理楼层不会重复写入。';
        } else {
          Object.assign(job, recalcCounts(job.items));
          job.finishedAt = finishedAt;
          job.canResume = false;
          if (job.total === 0) {
            job.status = 'done';
            job.message = '当前范围没有需要检查的收藏';
          } else if (job.failedCount > 0) {
            job.status = 'partial';
            job.message = `批量维护部分完成：更新 ${job.updatedCount}，无变化 ${job.unchangedCount}，失败 ${job.failedCount}`;
            job.recoveryHint = '可展开逐条结果查看失败原因，或点击「重试失败项」重新检查。';
          } else {
            job.status = 'done';
            job.message = `批量维护完成：更新 ${job.updatedCount}，无变化 ${job.unchangedCount}${job.skippedCount > 0 ? `，跳过 ${job.skippedCount}` : ''}`;
          }
        }

        job.updatedAt = finishedAt;
        await this.persist(job, deps);
        return structuredClone(job);
      } catch (err) {
        const finishedAt = Date.now();
        job.currentBookmarkId = undefined;
        for (const item of job.items) {
          if (item.status === 'checking') item.status = 'pending';
        }
        Object.assign(job, recalcCounts(job.items));
        job.status = 'error';
        job.finishedAt = finishedAt;
        job.updatedAt = finishedAt;
        job.canResume = job.items.some((i) => i.status === 'pending');
        job.message = `批量维护异常中断：${(err as Error).message || '未知错误'}`;
        job.recoveryHint = job.canResume ? '可点击「继续维护」从断点恢复。' : undefined;
        await this.persist(job, deps);
        return structuredClone(job);
      }
    };

    return runLoop();
  }

  private launch(params: BatchSnapshotStartParams, deps?: BatchSnapshotRunnerDeps) {
    if (this.runningJob) return this.runningJob;

    let resolveStarted!: (state: BatchSnapshotJobState) => void;
    let rejectStarted!: (error: unknown) => void;
    const started = new Promise<BatchSnapshotJobState>((resolve, reject) => {
      resolveStarted = resolve;
      rejectStarted = reject;
    });
    const finished = this.startInternal(params, deps, resolveStarted)
      .catch((error: unknown) => {
        rejectStarted(error);
        throw error;
      })
      .finally(() => {
        this.activeController = null;
        this.stopReason = null;
        this.runningJob = null;
      });
    void started.catch(() => undefined);
    void finished.catch(() => undefined);
    this.runningJob = { started, finished };
    return this.runningJob;
  }

  start(params: BatchSnapshotStartParams, deps?: BatchSnapshotRunnerDeps) {
    return this.launch(params, deps).finished;
  }

  /** Run in the background after the initial checkpoint has been saved. */
  startDetached(params: BatchSnapshotStartParams, deps?: BatchSnapshotRunnerDeps) {
    return this.launch(params, deps).started;
  }

  async waitForIdle(): Promise<void> {
    await this.runningJob?.finished;
  }
}

export const defaultBatchSnapshotManager = new BatchSnapshotManager();
