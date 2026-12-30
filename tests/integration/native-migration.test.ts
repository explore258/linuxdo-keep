import Dexie from 'dexie';
import { afterEach, expect, it } from 'vitest';
import { createVaultDb, vaultDb as db } from '@/core/db';
import { deleteBookmark } from '@/core/db/repository';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';
import { appendIgnoredNativeBookmarkIds, getSettings } from '@/core/settings/store';
import { migrate, nativeKey } from '@/core/sync/native-migration';
import { nativeWork } from '@/core/sync/native-work';

const baseOrigin = 'https://linux.do';
const username = 'tester';
const key = nativeKey(baseOrigin, username);
afterEach(async () => {
  for (const table of db.tables) await table.clear();
});

function source(pages: number[][]) {
  const calls: number[] = [];
  const opts: Parameters<typeof migrate>[0] = {
    baseOrigin,
    username,
    read: true,
    ignored: new Set(),
    mode: 'incremental',
    onProgress: async () => {},
    onAdded: () => {},
    limiter: new DiscourseRateLimiter({ minIntervalMs: 0, jitterMs: 0, maxRetries: 0 }),
    fetchImpl: async (url) => {
      const i = Number(new URL(String(url)).searchParams.get('page') ?? 0);
      calls.push(i);
      const ids = pages[i];
      if (!ids) throw new TypeError('offline');
      return Response.json({
        user_bookmark_list: {
          bookmarks: ids.map((id) => ({ id, topic_id: id, name: '手机备注' })),
          more_bookmarks_url:
            i < pages.length - 1 ? `/u/tester/bookmarks?page=${i + 1}` : undefined,
        },
      });
    },
  };
  return { calls, opts };
}
it('日常任务按站点统计，跳过隐私、忽略、已有摘要与回收站，并优先新任务', async () => {
  await migrate(source([[1]]).opts);
  const b = (await db.bookmarks.get('1:1'))!;
  const settings = await getSettings();
  const config = { ...settings, privacy: { ...settings.privacy, strategy: 'skip' as const } };
  const ready = { ...b, discourseCategory: '开发调优', hasSnapshot: true };
  const failed = { ...ready, id: 'failed', aiStatus: 'failed' as const };
  const rows = [
    failed,
    ready,
    { ...ready, id: 'ignored', aiDismissed: true },
    { ...ready, id: 'private', isPrivateMessage: true },
    { ...ready, id: 'summarized', summary: '摘要' },
    { ...ready, id: 'review', aiStatus: 'review' as const },
    { ...ready, id: 'local', source: 'inpage' as const },
    { ...b, id: 'deleted', deletedAt: 1 },
    { ...b, id: 'bad', url: 'invalid' },
    { ...b, id: 'other', url: 'https://example.com/t/123' },
    { ...b, id: 'missing', discourseCategory: '开发调优' },
    { ...b, id: 'unavailable', snapshotBackfillFailed: true },
  ];
  const work = nativeWork(rows, config, baseOrigin);
  expect(work.missingSnapshotCount).toBe(1);
  expect(work.failures.map((item) => item.id)).toEqual(['unavailable']);
  expect(work.eligible.map((item) => item.id)).toEqual(['1:1', 'failed']);
  expect(nativeWork(rows, config, baseOrigin, true).eligible.map((item) => item.id)).toEqual([
    '1:1',
    'missing',
    'failed',
  ]);
});

it('自动同步三页后断点继续，同页连续旧记录后仍接收新书签', async () => {
  const { calls, opts } = source([[1, 2, 3], [4], [5], [6]]);
  expect((await migrate({ ...opts, maxPages: 3 })).phase).toBe('delta');
  expect((await migrate(opts)).phase).toBe('done');
  expect(calls).toEqual([0, 1, 2, 3]);
  expect(await db.bookmarks.count()).toBe(6);
  const again = source([
    [1, 2, 3, 7, 8],
    [4, 5],
  ]);
  expect((await migrate(again.opts)).imported).toBe(2);
  expect(again.calls).toEqual([0]);
  expect(await db.bookmarks.count()).toBe(8);
});
it('分页断网、缓存恢复、重复与永久删除、保留原批注和星标', async () => {
  const pages = [[1, 2], [], [2, 3]];
  const { calls, opts } = source(pages);
  await migrate(source([[1, 2]]).opts);
  await db.bookmarks.update('1:1', { note: '我的批注', starred: true, readStatus: 'unread' });
  await deleteBookmark('2:1');
  opts.mode = 'full';
  const broken = {
    ...opts,
    fetchImpl: async (url: Parameters<typeof fetch>[0]) => {
      if (String(url).includes('page=1')) throw new TypeError('offline');
      return opts.fetchImpl!(url);
    },
  };
  await expect(migrate(broken)).rejects.toThrow('offline');
  expect((await db.nativeTasks.get(key))?.next).toContain('page=1');
  pages[1] = [3];
  const preview = await migrate(opts);
  expect(preview).toMatchObject({ phase: 'preview', estimated: 1, existing: 2, ignored: 2 });
  expect(calls).toEqual([0, 1, 2]);
  expect(await db.bookmarks.count()).toBe(1);
  const controller = new AbortController();
  await expect(
    migrate({
      ...opts,
      action: 'confirm',
      signal: controller.signal,
      onProgress: async () => controller.abort(),
    }),
  ).rejects.toThrow();
  expect((await db.nativeTasks.get(key))?.written).toBe(1);
  const final = await migrate({ ...opts, action: 'confirm' });
  expect(final).toMatchObject({ phase: 'done', scanned: 5, imported: 1, existing: 2, ignored: 2 });
  expect(await db.nativePages.count()).toBe(0);
  expect(await db.bookmarks.get('1:1')).toMatchObject({
    note: '我的批注',
    starred: true,
    readStatus: 'unread',
  });
  expect(await db.bookmarks.get('2:1')).toBeUndefined();
  expect(await db.bookmarks.get('3:1')).toMatchObject({ readStatus: 'read', aiStatus: 'skipped' });
});
it.each([
  {},
  {
    user_bookmark_list: {
      bookmarks: [{ id: 1, topic_id: 1 }],
      more_bookmarks_url: '/u/tester/bookmarks.json',
    },
  },
  {
    user_bookmark_list: {
      bookmarks: [{ id: 1, topic_id: 1 }],
      more_bookmarks_url: 'https://example.invalid/u/tester/bookmarks.json',
    },
  },
])('异常或循环分页不推进断点 %j', async (body) => {
  await expect(
    migrate({ ...source([]).opts, mode: 'full', fetchImpl: async () => Response.json(body) }),
  ).rejects.toThrow();
  expect((await db.nativeTasks.get(key))?.phase).toBe('scan');
  expect(await db.bookmarks.count()).toBe(0);
});
it('忽略记录超过 2000 条仍保留首尾记录', async () => {
  await appendIgnoredNativeBookmarkIds(Array.from({ length: 2000 }, (_, i) => `${i + 1}:1`));
  await appendIgnoredNativeBookmarkIds(['2001:1']);
  const ids = (await getSettings()).nativeSync.ignoredBookmarkIds;
  expect(ids).toHaveLength(2001);
  expect(ids).toContain('1:1');
  expect(ids).toContain('2001:1');
});

it('升级前暂存的对象标签在确认导入时转换为名称', async () => {
  const { opts } = source([[10]]);
  opts.mode = 'full';
  await migrate(opts);
  const page = await db.nativePages.get(`${key}:1`);
  if (!page?.items[0]) throw Error('未生成扫描缓存');
  await db.nativePages.put({
    ...page,
    items: [
      { ...page.items[0], discourseTags: JSON.parse('[{"name":"Docker"},{"slug":"linux"},null]') },
    ],
  });
  await migrate({ ...opts, action: 'confirm' });
  expect((await db.bookmarks.toCollection().raw().first())?.discourseTags).toEqual([
    'Docker',
    'linux',
  ]);
});
it('旧版数据库升级后保留批注、星标、快照和待执行 AI 任务', async () => {
  const name = 'native-migration-v2-test';
  const previous = new Dexie(name);
  previous.version(2).stores({
    bookmarks:
      'id, topicId, folderId, *tags, aiStatus, readStatus, aliveStatus, createdAt, updatedAt',
    snapshots: 'bookmarkId, capturedAt',
    folders: 'id, &name, order',
    aiQueue: '++id, &bookmarkId, status, updatedAt',
  });
  const bookmark = {
    id: '101:2',
    note: '不要覆盖我',
    folderId: 'keep',
    starred: true,
  };
  await previous.table('bookmarks').put(bookmark);
  await previous.table('folders').put({ id: 'keep', name: '保留' });
  await previous
    .table('snapshots')
    .put({ bookmarkId: bookmark.id, compressed: new Uint8Array([1, 2, 3]) });
  await previous.table('aiQueue').put({ bookmarkId: bookmark.id, status: 'queued' });
  previous.close();
  const upgraded = createVaultDb(name);
  try {
    expect(await upgraded.bookmarks.get(bookmark.id)).toEqual({
      ...bookmark,
      tags: [],
      discourseTags: [],
    });
    expect(await upgraded.bookmarks.toCollection().raw().first()).toEqual(bookmark);
    expect((await upgraded.folders.get('keep'))?.name).toBe('保留');
    expect((await upgraded.snapshots.get(bookmark.id))?.compressed).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(await upgraded.aiQueue.count()).toBe(1);
    expect(await upgraded.nativeTasks.count()).toBe(0);
  } finally {
    await upgraded.delete();
  }
});
