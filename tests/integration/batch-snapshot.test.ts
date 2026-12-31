import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultDb, ensureDefaultFolders, type VaultDatabase } from '@/core/db';
import { compressText } from '@/core/db/compression';
import { decompressTextWithLimit, SNAPSHOT_LIMITS } from '@/core/db/snapshot-codec';
import { BatchSnapshotManager } from '@/entrypoints/background/batch-snapshot';
import { checkSingleFloorCandidate } from '@/entrypoints/background/snapshot-update-runner';
import { type BatchSnapshotJobState, DEFAULT_SETTINGS } from '@/types';

let db: VaultDatabase;
let persisted: BatchSnapshotJobState | null = null;

async function seedBookmark(params: {
  id: string;
  topicId: number;
  postNumber: number;
  title?: string;
  markdown?: string;
  note?: string;
  tags?: string[];
  folderId?: string;
  readStatus?: 'unread' | 'read';
  starred?: boolean;
}) {
  const now = Date.now();
  const hasSnapshot = params.markdown !== undefined;
  let compressed: Uint8Array | undefined;
  if (params.markdown !== undefined) {
    compressed = await compressText(params.markdown);
  }
  await db.bookmarks.put({
    id: params.id,
    topicId: params.topicId,
    postNumber: params.postNumber,
    url: `https://linux.do/t/topic/${params.topicId}${params.postNumber > 1 ? `/${params.postNumber}` : ''}`,
    title: params.title ?? `主题 ${params.topicId}`,
    author: 'tester',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: params.folderId ?? 'guides',
    tags: params.tags ?? ['原标签'],
    summary: '',
    note: params.note ?? '个人批注不可丢失',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: params.readStatus ?? 'read',
    aliveStatus: 'alive',
    starred: params.starred ?? true,
    hasSnapshot,
    snapshotSizeBytes: compressed?.byteLength ?? 0,
    createdAt: now - 10_000,
    updatedAt: now - 10_000,
  });
  if (compressed) {
    await db.snapshots.put({
      bookmarkId: params.id,
      format: 'md-gzip',
      compressed,
      rawCharCount: params.markdown!.length,
      capturedAt: now - 10_000,
      revision: 1,
    });
  }
}

describe('BatchSnapshotManager 批量快照维护', () => {
  beforeEach(async () => {
    db = createVaultDb(`dokeep_batch_test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    await ensureDefaultFolders(db);
    persisted = null;
  });

  afterEach(async () => {
    await db.delete();
  });

  it('returns a persisted running checkpoint and shares it across concurrent starts', async () => {
    await seedBookmark({ id: '101:1', topicId: 101, postNumber: 1 });
    const checkFloor = vi.fn(async ({ signal }: { signal?: AbortSignal }) => {
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      return { ok: false, status: 'network', message: 'aborted' } as const;
    });
    const manager = new BatchSnapshotManager({
      db,
      settings: DEFAULT_SETTINGS,
      persist: async (state) => {
        persisted = state ? structuredClone(state) : null;
      },
      load: async () => null,
      checkFloor,
    });

    const first = manager.startDetached({ scope: 'selected', bookmarkIds: ['101:1'] });
    const second = manager.startDetached({ scope: 'missing', bookmarkIds: ['102:1'] });
    const [started, concurrent] = await Promise.all([first, second]);
    expect(started.status).toBe('running');
    expect(concurrent.jobId).toBe(started.jobId);
    expect(persisted?.jobId).toBe(started.jobId);
    expect(await manager.clearState()).toBe(false);
    expect(manager.pause().paused).toBe(true);
    await manager.waitForIdle();
    expect(checkFloor).toHaveBeenCalledTimes(1);
    expect((await manager.getState())?.status).toBe('paused');
  });

  it('共用单篇安全逻辑局部写入，不覆盖批注/标签/分类/已读/星标及非目标楼层', async () => {
    await seedBookmark({
      id: '100:1',
      topicId: 100,
      postNumber: 1,
      markdown: '主楼原始正文',
      note: '主楼批注',
      tags: ['核心'],
      folderId: 'tools',
      readStatus: 'read',
      starred: true,
    });
    await seedBookmark({
      id: '100:5',
      topicId: 100,
      postNumber: 5,
      markdown: '回复 5 楼原始正文',
      note: '回复批注',
    });

    const manager = new BatchSnapshotManager({
      db,
      settings: DEFAULT_SETTINGS,
      persist: async (s) => {
        persisted = s ? structuredClone(s) : null;
      },
      load: async () => (persisted ? structuredClone(persisted) : null),
      checkFloor: async (opts) =>
        checkSingleFloorCandidate({
          ...opts,
          db,
          settings: DEFAULT_SETTINGS,
          fetchPost: async ({ topicId, postNumber }) => ({
            status: 'ok',
            topicId,
            postNumber,
            postId: 500 + postNumber,
            cookedHtml: '<p>主楼更新后正文</p>',
          }),
        }),
    });

    const result = await manager.start({
      scope: 'selected',
      bookmarkIds: ['100:1'],
    });

    expect(result.status).toBe('done');
    expect(result.updatedCount).toBe(1);
    expect(result.failedCount).toBe(0);

    const bm1 = await db.bookmarks.get('100:1');
    expect(bm1?.note).toBe('主楼批注');
    expect(bm1?.tags).toEqual(['核心']);
    expect(bm1?.folderId).toBe('tools');
    expect(bm1?.readStatus).toBe('read');
    expect(bm1?.starred).toBe(true);

    const snap1 = await db.snapshots.get('100:1');
    expect(snap1?.revision).toBe(2);
    const md1 = await decompressTextWithLimit(snap1!.compressed, SNAPSHOT_LIMITS.maxMarkdownBytes);
    expect(md1).toContain('主楼更新后正文');

    // 非目标楼层 #5 正文保持不变
    const snap5 = await db.snapshots.get('100:5');
    expect(snap5?.revision).toBe(1);
    const md5 = await decompressTextWithLimit(snap5!.compressed, SNAPSHOT_LIMITS.maxMarkdownBytes);
    expect(md5).toBe('回复 5 楼原始正文');
  });

  it('无变化楼层标记 unchanged 且不增加历史版本，失败项单独报告并支持重试', async () => {
    await seedBookmark({ id: '201:1', topicId: 201, postNumber: 1, markdown: '完全相同的正文' });
    await seedBookmark({ id: '202:1', topicId: 202, postNumber: 1, markdown: '旧正文保留' });

    let shouldFail202 = true;
    const manager = new BatchSnapshotManager({
      db,
      settings: DEFAULT_SETTINGS,
      persist: async (s) => {
        persisted = s ? structuredClone(s) : null;
      },
      load: async () => (persisted ? structuredClone(persisted) : null),
      checkFloor: async (opts) =>
        checkSingleFloorCandidate({
          ...opts,
          db,
          settings: DEFAULT_SETTINGS,
          fetchPost: async ({ topicId, postNumber }) => {
            if (topicId === 202 && shouldFail202) {
              return { status: 'deleted' };
            }
            return {
              status: 'ok',
              topicId,
              postNumber,
              cookedHtml: topicId === 201 ? '<p>完全相同的正文</p>' : '<p>重试后成功正文</p>',
            };
          },
        }),
    });

    const first = await manager.start({
      scope: 'all-in-scope',
      bookmarkIds: ['201:1', '202:1'],
    });
    expect(first.status).toBe('partial');
    expect(first.unchangedCount).toBe(1);
    expect(first.failedCount).toBe(1);
    expect(await db.snapshotHistory.get('201:1')).toBeUndefined();
    expect((await db.snapshots.get('201:1'))?.revision).toBe(1);

    // 失败项重试
    shouldFail202 = false;
    const retried = await manager.start({
      scope: 'failed',
      bookmarkIds: ['202:1'],
      mode: 'retry-failed',
    });
    expect(retried.status).toBe('done');
    expect(retried.updatedCount).toBe(1);
    expect(retried.total).toBe(1);
    expect((await db.snapshots.get('202:1'))?.revision).toBe(2);
  });

  it('支持暂停后继续、主动取消不误报完成、以及重启后从 running 恢复为 paused', async () => {
    await seedBookmark({ id: '301:1', topicId: 301, postNumber: 1, markdown: 'A' });
    await seedBookmark({ id: '302:1', topicId: 302, postNumber: 1, markdown: 'B' });

    const seen: string[] = [];
    let didPause = false;
    const manager = new BatchSnapshotManager({
      db,
      settings: DEFAULT_SETTINGS,
      persist: async (s) => {
        persisted = s ? structuredClone(s) : null;
      },
      load: async () => (persisted ? structuredClone(persisted) : null),
      checkFloor: async (opts) => {
        seen.push(opts.bookmarkId);
        if (opts.bookmarkId === '301:1' && !didPause) {
          didPause = true;
          manager.pause();
          return checkSingleFloorCandidate({
            ...opts,
            db,
            settings: DEFAULT_SETTINGS,
            fetchPost: async ({ topicId, postNumber }) => ({
              status: 'ok',
              topicId,
              postNumber,
              cookedHtml: '<p>A2</p>',
            }),
          });
        }
        return checkSingleFloorCandidate({
          ...opts,
          db,
          settings: DEFAULT_SETTINGS,
          fetchPost: async ({ topicId, postNumber }) => ({
            status: 'ok',
            topicId,
            postNumber,
            cookedHtml: topicId === 301 ? '<p>A2</p>' : '<p>B2</p>',
          }),
        });
      },
    });

    const paused = await manager.start({
      scope: 'all-in-scope',
      bookmarkIds: ['301:1', '302:1'],
    });
    expect(paused.status).toBe('paused');
    expect(paused.canResume).toBe(true);
    expect(paused.items.find((i) => i.bookmarkId === '302:1')?.status).toBe('pending');

    // 从断点继续
    const resumed = await manager.start({
      scope: 'all-in-scope',
      bookmarkIds: ['302:1'],
      mode: 'resume',
    });
    expect(resumed.status).toBe('done');
    expect(resumed.items.find((i) => i.bookmarkId === '302:1')?.status).toBe('updated');

    // 取消语义验证：取消后 status 为 cancelled 而非 done
    const cancelManager = new BatchSnapshotManager({
      db,
      settings: DEFAULT_SETTINGS,
      persist: async (s) => {
        persisted = s ? structuredClone(s) : null;
      },
      load: async () => (persisted ? structuredClone(persisted) : null),
      checkFloor: async () => {
        cancelManager.cancel();
        return { ok: false, status: 'network', message: 'aborted' };
      },
    });
    const cancelled = await cancelManager.start({
      scope: 'all-in-scope',
      bookmarkIds: ['301:1', '302:1'],
    });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelledCount).toBe(2);
    expect(cancelled.canResume).toBe(false);

    // 模拟刷新/重启恢复 running 状态
    const fakeRunning: BatchSnapshotJobState = {
      ...paused,
      status: 'running',
      currentBookmarkId: '302:1',
      items: [
        { ...paused.items[0]!, status: 'updated' },
        { ...paused.items[1]!, status: 'checking' },
      ],
    };
    const recoverManager = new BatchSnapshotManager({
      load: async () => fakeRunning,
      persist: vi.fn(async () => undefined),
    });
    const recovered = await recoverManager.getState();
    expect(recovered?.status).toBe('paused');
    expect(recovered?.canResume).toBe(true);
    expect(recovered?.items[1]?.status).toBe('pending');
  });
});
