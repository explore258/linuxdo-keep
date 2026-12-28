import { classifySingleBookmark } from '@/core/ai/classifier';
import { type VaultDatabase, vaultDb } from '@/core/db';
import { getSettings } from '@/core/settings/store';
import type { AppSettings } from '@/types';

export interface AiQueueWorkerOptions {
  db?: VaultDatabase;
  getSettingsFn?: () => Promise<AppSettings>;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  intervalMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 持久化 AI 异步队列：支持 MV3 Service Worker 休眠恢复与限速串行调度 */
export class AiQueueWorker {
  private readonly db: VaultDatabase;
  private readonly getSettingsFn: () => Promise<AppSettings>;
  private readonly fetchImpl?: typeof fetch;
  private readonly maxAttempts: number;
  private readonly intervalMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private runningPromise: Promise<number> | null = null;

  constructor(options: AiQueueWorkerOptions = {}) {
    this.db = options.db ?? vaultDb;
    this.getSettingsFn = options.getSettingsFn ?? getSettings;
    this.fetchImpl = options.fetchImpl;
    this.maxAttempts = options.maxAttempts ?? 2;
    this.intervalMs = options.intervalMs ?? 300;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  /** 将收藏 ID 批量写入持久化队列（同 ID 幂等去重） */
  async enqueue(bookmarkIds: string[], mode: 'auto' | 'review' = 'auto'): Promise<number> {
    const now = Date.now();
    let queued = 0;

    await this.db.transaction('rw', [this.db.aiQueue, this.db.bookmarks], async () => {
      for (const bookmarkId of bookmarkIds) {
        const existing = await this.db.aiQueue.where('bookmarkId').equals(bookmarkId).first();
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
        await this.db.bookmarks.update(bookmarkId, {
          aiStatus: 'pending',
          aiError: undefined,
          updatedAt: now,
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

  private async drainQueue(): Promise<number> {
    await this.recoverInterruptedJobs();
    let processed = 0;

    while (true) {
      const nextJob = await this.db.aiQueue.where('status').equals('queued').first();
      if (!nextJob || nextJob.id === undefined) break;

      await this.db.aiQueue.update(nextJob.id, {
        status: 'running',
        attempts: nextJob.attempts + 1,
        updatedAt: Date.now(),
      });

      const settings = await this.getSettingsFn();
      const result = await classifySingleBookmark({
        bookmarkId: nextJob.bookmarkId,
        mode: nextJob.mode,
        settings,
        db: this.db,
        fetchImpl: this.fetchImpl,
      });

      processed++;

      if (result.status === 'failed' && nextJob.attempts + 1 < this.maxAttempts) {
        await this.db.aiQueue.update(nextJob.id, {
          status: 'queued',
          lastError: result.error,
          updatedAt: Date.now(),
        });
        await this.sleepFn(this.intervalMs * 2);
      } else if (result.status === 'failed') {
        await this.db.aiQueue.update(nextJob.id, {
          status: 'failed',
          lastError: result.error,
          updatedAt: Date.now(),
        });
      } else {
        await this.db.aiQueue.delete(nextJob.id);
      }

      if (this.intervalMs > 0) {
        await this.sleepFn(this.intervalMs);
      }
    }

    return processed;
  }
}

export const defaultAiWorker = new AiQueueWorker();
