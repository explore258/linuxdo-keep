import { classifySingleBookmark, type SharedClassifyContext } from '@/core/ai/classifier';
import { ensureDefaultFolders, type VaultDatabase, vaultDb } from '@/core/db';
import { stampBookmarkFieldsFromRecord } from '@/core/db/merge-meta';
import { getSettings } from '@/core/settings/store';
import { computeTagStats } from '@/core/tags/normalize';
import type { AiQueueRecord, AppSettings } from '@/types';

export interface AiQueueWorkerOptions {
  db?: VaultDatabase;
  getSettingsFn?: () => Promise<AppSettings>;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  intervalMs?: number;
  concurrency?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function parseBookmarkKey(bookmarkId: string): { topicId: number | null; postNumber: number } {
  const [topicPart, postPart] = bookmarkId.split(':');
  const topicId = Number(topicPart);
  const postNumber = Number(postPart);
  return {
    topicId: Number.isFinite(topicId) ? topicId : null,
    postNumber: Number.isFinite(postNumber) ? postNumber : Number.MAX_SAFE_INTEGER,
  };
}

function clampConcurrency(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 3;
  return Math.min(5, Math.max(1, Math.round(value)));
}

/** 启动极轻 MV3 Service Worker 保活心跳（仅在队列运行期间存活，排空后立即销毁） */
function startSwKeepAlive(): () => void {
  const chromeRuntime = (
    globalThis as unknown as {
      chrome?: { runtime?: { getPlatformInfo?: (cb?: () => void) => void } };
    }
  ).chrome?.runtime;
  if (!chromeRuntime?.getPlatformInfo) {
    return () => undefined;
  }
  const timer = setInterval(() => {
    try {
      chromeRuntime.getPlatformInfo?.(() => undefined);
    } catch {
      // 忽略保活异常
    }
  }, 20_000);
  return () => clearInterval(timer);
}

/**
 * 持久化 AI 异步调度队列：
 * - 跨帖有界并发（默认 3 路，批量整理提速 ~3x）
 * - 同 topicId 严格串行且主楼优先（保障同帖多楼层自动继承同一分类零竞态）
 * - 轮次级目录/标签只读上下文缓存（消除批量逐条全表扫库）
 * - 遇 429 限流自动降为单路并退避；运行期间防 MV3 Service Worker 休眠断流
 */
export class AiQueueWorker {
  private readonly db: VaultDatabase;
  private readonly getSettingsFn: () => Promise<AppSettings>;
  private readonly fetchImpl?: typeof fetch;
  private readonly maxAttempts: number;
  private readonly intervalMs: number;
  private readonly overrideConcurrency?: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private runningPromise: Promise<number> | null = null;

  constructor(options: AiQueueWorkerOptions = {}) {
    this.db = options.db ?? vaultDb;
    this.getSettingsFn = options.getSettingsFn ?? getSettings;
    this.fetchImpl = options.fetchImpl;
    this.maxAttempts = options.maxAttempts ?? 2;
    this.intervalMs = options.intervalMs ?? 60;
    this.overrideConcurrency = options.concurrency;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  /** 将收藏 ID 批量写入持久化队列（同 ID 幂等去重） */
  async enqueue(bookmarkIds: string[], mode: 'auto' | 'review' = 'auto'): Promise<number> {
    const now = Date.now();
    let queued = 0;

    await this.db.transaction('rw', [this.db.aiQueue, this.db.bookmarks], async () => {
      for (const bookmarkId of new Set(bookmarkIds)) {
        const existing = await this.db.aiQueue.where('bookmarkId').equals(bookmarkId).first();
        // 重复点击不能重置已领取的任务，否则正在返回的结果会被当成过期请求。
        if (existing && existing.status !== 'failed') continue;
        const bookmark = await this.db.bookmarks.get(bookmarkId);
        if (!bookmark || bookmark.deletedAt) continue;
        if (existing?.id !== undefined) {
          await this.db.aiQueue.update(existing.id, {
            mode,
            status: 'queued',
            attempts: 0,
            lastError: undefined,
            updatedAt: now,
          });
        } else {
          await this.db.aiQueue.add({
            bookmarkId,
            mode,
            status: 'queued',
            attempts: 0,
            createdAt: now,
            updatedAt: now,
          });
        }
        const clocks = stampBookmarkFieldsFromRecord(bookmark, ['ai'], now);
        await this.db.bookmarks.update(bookmarkId, {
          aiStatus: 'pending',
          aiError: undefined,
          updatedAt: now,
          ...clocks,
        });
        queued++;
      }
    });

    return queued;
  }

  /** 将因 Service Worker 休眠遗留的 running 状态任务重置回 queued */
  async recoverInterruptedJobs(): Promise<number> {
    const stale = await this.db.aiQueue.where('status').equals('running').toArray();
    if (stale.length === 0) return 0;
    const now = Date.now();
    await this.db.aiQueue.where('status').equals('running').modify({
      status: 'queued',
      updatedAt: now,
    });
    return stale.length;
  }

  /** 启动单实例队列消费循环，返回本次处理的任务数量 */
  processAll(): Promise<number> {
    if (this.runningPromise) return this.runningPromise;
    this.runningPromise = this.drainQueue().finally(() => {
      this.runningPromise = null;
    });
    return this.runningPromise;
  }

  private async buildSharedContext(): Promise<SharedClassifyContext> {
    await ensureDefaultFolders(this.db);
    const [folders, allBookmarks] = await Promise.all([
      this.db.folders.orderBy('order').toArray(),
      this.db.bookmarks.toArray(),
    ]);
    const existingTags = computeTagStats(allBookmarks.filter((b) => !b.deletedAt)).map(
      (s) => s.tag,
    );
    return { folders, existingTags };
  }

  private pickNextRunnableJob(
    queuedJobs: AiQueueRecord[],
    activeTopics: Set<number>,
    claimedJobIds: Set<number>,
  ): AiQueueRecord | null {
    // 对同 topicId 的待处理任务优先调度楼层号更小的（主楼 #1 永远先于回复楼层）
    const bestPerTopic = new Map<number, AiQueueRecord>();
    const orderedCandidates: AiQueueRecord[] = [];

    for (const job of queuedJobs) {
      if (job.id === undefined || claimedJobIds.has(job.id)) continue;
      const { topicId, postNumber } = parseBookmarkKey(job.bookmarkId);
      if (topicId !== null && activeTopics.has(topicId)) continue;

      if (topicId === null) {
        orderedCandidates.push(job);
        continue;
      }

      const prev = bestPerTopic.get(topicId);
      if (!prev) {
        bestPerTopic.set(topicId, job);
        orderedCandidates.push(job);
      } else {
        const prevPost = parseBookmarkKey(prev.bookmarkId).postNumber;
        if (postNumber < prevPost) {
          bestPerTopic.set(topicId, job);
          const idx = orderedCandidates.indexOf(prev);
          if (idx !== -1) orderedCandidates[idx] = job;
        }
      }
    }

    return orderedCandidates[0] ?? null;
  }

  private async drainQueue(): Promise<number> {
    await this.recoverInterruptedJobs();
    const stopKeepAlive = startSwKeepAlive();

    let processed = 0;
    const activeTopics = new Set<number>();
    const claimedJobIds = new Set<number>();
    const inFlight = new Set<Promise<void>>();
    let rateLimitedMode = false;

    try {
      const settingsSnapshot = await this.getSettingsFn();
      const baseConcurrency = clampConcurrency(
        this.overrideConcurrency ?? settingsSnapshot.llm.concurrency,
      );
      const sharedContext = await this.buildSharedContext();
      const knownTagsLower = new Set(sharedContext.existingTags.map((t) => t.toLowerCase()));

      while (true) {
        const queuedJobs = await this.db.aiQueue.where('status').equals('queued').toArray();

        const maxConcurrency = rateLimitedMode ? 1 : baseConcurrency;
        if (queuedJobs.length === 0 && inFlight.size === 0) {
          break;
        }

        const nextJob =
          inFlight.size < maxConcurrency
            ? this.pickNextRunnableJob(queuedJobs, activeTopics, claimedJobIds)
            : null;

        if (nextJob && nextJob.id !== undefined) {
          const jobId = nextJob.id;
          const { topicId } = parseBookmarkKey(nextJob.bookmarkId);
          claimedJobIds.add(jobId);
          if (topicId !== null) activeTopics.add(topicId);

          // 启动异步分类前先将队列记录置为 running，确保后续循环重查队列时绝不重复领取
          await this.db.aiQueue.update(jobId, {
            status: 'running',
            attempts: nextJob.attempts + 1,
            updatedAt: Date.now(),
          });

          const runPromise = (async () => {
            try {
              const settings = await this.getSettingsFn();
              const result = await classifySingleBookmark({
                bookmarkId: nextJob.bookmarkId,
                mode: nextJob.mode,
                settings,
                db: this.db,
                fetchImpl: this.fetchImpl,
                sharedContext,
              });

              processed++;

              // 增量同步新产生的规范标签到轮次缓存中，保持标签一致性且零额外全表扫描
              if (result.bookmark?.tags?.length) {
                for (const tag of result.bookmark.tags) {
                  const lower = tag.toLowerCase();
                  if (!knownTagsLower.has(lower)) {
                    knownTagsLower.add(lower);
                    sharedContext.existingTags.push(tag);
                  }
                }
              }

              const isRateLimited = Boolean(result.error && /429|限流/i.test(result.error));
              if (isRateLimited) {
                rateLimitedMode = true;
                // 即使当前任务已耗尽重试，也要为后续任务留出冷却时间。
                await this.sleepFn(Math.max(1200, this.intervalMs * 6));
              }

              if (result.status === 'failed' && nextJob.attempts + 1 < this.maxAttempts) {
                await this.db.aiQueue.update(jobId, {
                  status: 'queued',
                  lastError: result.error,
                  updatedAt: Date.now(),
                });
                const backoff = isRateLimited ? 0 : this.intervalMs * 2;
                if (backoff > 0) {
                  await this.sleepFn(backoff);
                }
              } else if (result.status === 'failed') {
                await this.db.aiQueue.update(jobId, {
                  status: 'failed',
                  lastError: result.error,
                  updatedAt: Date.now(),
                });
              } else {
                await this.db.aiQueue.delete(jobId);
              }
            } finally {
              claimedJobIds.delete(jobId);
              if (topicId !== null) activeTopics.delete(topicId);
            }
          })();

          inFlight.add(runPromise);
          void runPromise.finally(() => {
            inFlight.delete(runPromise);
          });

          // 轻微错峰后回到外层循环重查最新队列，杜绝快响应任务在错峰窗口内结束导致的过期快照重复领取
          if (this.intervalMs > 0 && inFlight.size < maxConcurrency) {
            await this.sleepFn(this.intervalMs);
          }
          continue;
        }

        if (inFlight.size > 0) {
          await Promise.race(inFlight);
        } else {
          break;
        }
      }
    } finally {
      stopKeepAlive();
    }

    return processed;
  }
}

export const defaultAiWorker = new AiQueueWorker();
