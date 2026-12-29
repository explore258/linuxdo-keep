// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import { upsertBookmarkWithSnapshot } from '@/core/db/repository';
import { AiQueueWorker } from '@/entrypoints/background/ai-worker';
import { DEFAULT_SETTINGS } from '@/types';
import llm from '../fixtures/llm-responses.json';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
describe('AI 批量整理压力和异常隔离', () => {
  let db: VaultDatabase;
  beforeEach(() => {
    db = createVaultDb(`stress-${crypto.randomUUID()}`);
  });
  afterEach(async () => {
    await db.delete();
  });
  async function seed(count: number) {
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 1,
        postNumber: 1,
        title: '任务1',
        author: 'demo',
        url: 'https://linux.do/t/topic/1',
        discourseTags: [],
        discourseCategory: '开发',
      },
      db,
    );
    const rows = Array.from({ length: count }, (_, i) => ({
      ...bookmark,
      id: `${i + 1}:1`,
      topicId: i + 1,
      title: `任务${i + 1}`,
      isPrivateMessage: i % 5 === 0,
      author: i % 5 === 0 ? 'privateAuthor' : 'publicAuthor',
    }));
    await db.bookmarks.bulkPut(rows);
    return rows.map((b) => b.id);
  }
  function worker(fetchImpl: typeof fetch, concurrency = 3, sleepFn = delay, maxAttempts = 2) {
    return new AiQueueWorker({
      db,
      fetchImpl,
      intervalMs: 0,
      sleepFn,
      maxAttempts,
      getSettingsFn: async () => ({
        ...DEFAULT_SETTINGS,
        llm: {
          ...DEFAULT_SETTINGS.llm,
          model: 'mock',
          baseUrl: 'http://localhost/v1',
          concurrency,
          timeoutMs: 3000,
        },
      }),
    });
  }
  it('排队和运行中重复点击都不能重置任务或丢弃结果', async () => {
    const ids = await seed(1);
    let repeated = -1;
    let calls = 0;
    const w = worker(async () => {
      calls++;
      if (calls === 1) repeated = await w.enqueue(ids);
      return Response.json(llm.valid);
    });
    expect(await w.enqueue([...ids, ...ids])).toBe(1);
    expect(await w.enqueue(ids)).toBe(0);
    await w.processAll();
    expect(repeated).toBe(0);
    expect(calls).toBe(1);
    expect((await db.bookmarks.get('1:1'))?.aiStatus).toBe('done');
    expect(await db.aiQueue.count()).toBe(0);
  });
  it('最后一次尝试也遇到 429 时，后续任务仍退避并串行', async () => {
    const ids = await seed(6);
    const waits: number[] = [];
    let calls = 0;
    let active = 0;
    let peak = 0;
    const w = worker(
      async () => {
        if (++calls === 1) return new Response('slow', { status: 429 });
        active++;
        // 第一批已领取的请求不能撤回，只统计限流后新派发的请求。
        if (calls > 3) peak = Math.max(peak, active);
        await delay(15);
        active--;
        return Response.json(llm.valid);
      },
      3,
      async (ms) => {
        waits.push(ms);
      },
      1,
    );
    await w.enqueue(ids);
    await w.processAll();
    expect(waits).toContain(1200);
    expect(peak).toBe(1);
    expect(await db.bookmarks.where('aiStatus').equals('done').count()).toBe(5);
  });
  it('超时会重试，坏 JSON 只影响单条，其余任务照常完成', async () => {
    const ids = await seed(4);
    let first = true;
    const w = worker(async (_, init) => {
      const body = String(init?.body);
      if (body.includes('任务1') && first) {
        first = false;
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('timeout', 'AbortError')),
          ),
        );
      }
      if (body.includes('任务2')) return Response.json(llm.malformed);
      return Response.json(llm.valid);
    });
    await w.enqueue(ids);
    expect(await w.processAll()).toBe(6);
    expect((await db.bookmarks.bulkGet(ids)).map((b) => b?.aiStatus)).toEqual([
      'done',
      'failed',
      'done',
      'done',
    ]);
    expect(await db.aiQueue.count()).toBe(1);
  }, 10000);
  it.each([1, 3, 5])(
    '并发 %i 路，100 条独立任务无重复、无遗漏',
    async (concurrency) => {
      const ids = await seed(100);
      let active = 0;
      let peak = 0;
      const seen: string[] = [];
      let publicCount = 0;
      let leaked = 0;
      const w = worker(async (_, init) => {
        if (String(init?.body).includes('publicAuthor')) publicCount++;
        if (String(init?.body).includes('privateAuthor')) leaked++;
        seen.push(String(init?.body).match(/任务\d+/)?.[0] ?? '');
        peak = Math.max(peak, ++active);
        await delay(30);
        active--;
        return Response.json(llm.valid);
      }, concurrency);
      await w.enqueue(ids);
      const start = performance.now();
      expect(await w.processAll()).toBe(100);
      console.log({ concurrency, peak, elapsedMs: Math.round(performance.now() - start) });
      expect(peak).toBe(concurrency);
      expect(publicCount).toBe(80);
      expect(leaked).toBe(0);
      expect(new Set(seen).size).toBe(100);
      expect(await db.aiQueue.count()).toBe(0);
      expect(await db.bookmarks.where('aiStatus').equals('done').count()).toBe(100);
    },
    20000,
  );
});
