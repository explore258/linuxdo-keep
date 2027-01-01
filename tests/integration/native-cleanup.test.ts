import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { vaultDb as db } from '@/core/db';
import { getSnapshotMarkdown, saveBackfilledSnapshot } from '@/core/db/repository';
import { type RawBookmarkItem, readNativeCleanupTarget } from '@/core/discourse/api';
import { nativeCleanupForum } from '@/core/discourse/native-cleanup';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';
import { patchSettings } from '@/core/settings/store';
import { buildSanitizedBackupPayload, mergeBackupPayload } from '@/core/sync/exporter';
import { type NativeCleanupGrant, resetNativeCleanup } from '@/core/sync/native-cleanup-state';
import { migrate, nativeKey } from '@/core/sync/native-migration';
import { finishNativeCleanup } from '@/entrypoints/background/native-cleanup';

const origin = 'http://localhost:8080';
const username = 'tester';
const created = '2026-12-29T12:00:01.000Z';
const grant: NativeCleanupGrant = {
  key: 'current',
  id: 'grant',
  origin,
  username,
  after: Date.parse('2026-12-29T12:00:00.999Z'),
};
const signal = () => new AbortController().signal;
const deltaKey = `${nativeKey(origin, username)}:delta`;

function post(nativeId: number, floor: number, patch?: Partial<RawBookmarkItem>): RawBookmarkItem {
  return {
    id: nativeId,
    topic_id: 10,
    linked_post_number: floor,
    bookmarkable_id: 60 + floor,
    bookmarkable_type: 'Post',
    archetype: 'regular',
    pinned: false,
    deleted: false,
    hidden: false,
    name: null,
    reminder_at: null,
    created_at: created,
    updated_at: created,
    ...patch,
  };
}

function feed(pages: RawBookmarkItem[][]): Parameters<typeof migrate>[0] {
  return {
    baseOrigin: origin,
    username,
    read: false,
    mode: 'incremental',
    ignored: new Set(),
    onProgress: async () => {},
    onAdded: () => {},
    cleanupGrant: grant,
    limiter: new DiscourseRateLimiter({ minIntervalMs: 0, maxRetries: 0 }),
    fetchImpl: async (url) => {
      const page = Number(new URL(String(url)).searchParams.get('page') ?? 0);
      return Response.json({
        user_bookmark_list: {
          bookmarks: pages[page],
          more_bookmarks_url:
            page + 1 < pages.length ? `/u/tester/bookmarks?page=${page + 1}` : undefined,
        },
      });
    },
  };
}

function forum(
  bookmarks: () => RawBookmarkItem[],
  remove: (url: URL) => Response | Promise<Response>,
) {
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/session/current.json')
      return Response.json(
        { current_user: { username } },
        { headers: { date: 'Tue, 29 Dec 2026 12:00:00 GMT' } },
      );
    if (url.pathname === '/session/csrf')
      return Response.json({ csrf: 'syntheticTokenForTesting==' });
    if (init?.method === 'DELETE') {
      expect(init).toMatchObject({
        mode: 'same-origin',
        redirect: 'error',
        credentials: 'same-origin',
      });
      expect(new Headers(init.headers).get('x-csrf-token')).toBe('syntheticTokenForTesting==');
      return remove(url);
    }
    return Response.json({ user_bookmark_list: { bookmarks: bookmarks() } });
  };
  return nativeCleanupForum(origin, username, fetcher);
}

describe('原站书签清理', () => {
  beforeEach(async () => {
    await patchSettings({ nativeSync: { baseOrigin: origin, username } });
    await db.nativeCleanupGrant.put(grant);
  });
  afterEach(async () => {
    for (const table of db.tables) await table.clear();
  });

  it('扫描提交后仅取消正文已保存的对应书签，并清除失效边界', async () => {
    const first = post(100, 1);
    const next = post(101, 2);
    expect((await migrate({ ...feed([[first], [next]]), maxPages: 1 })).phase).toBe('delta');
    expect(await db.nativeCleanupQueue.toArray()).toMatchObject([{ state: 'staged' }]);
    await saveBackfilledSnapshot('10:1', '第一楼的完整正文');
    const remove = vi.fn(() => Response.json({ success: 'OK' }));
    const cleaner = forum(() => [first, next], remove);
    expect(await cleaner.baseline()).toBe(grant.after);
    expect(await finishNativeCleanup(grant, signal(), cleaner.remove)).toMatchObject({
      cancelled: 0,
    });
    expect(remove).not.toHaveBeenCalled();
    expect((await migrate(feed([[first], [next]]))).phase).toBe('done');
    expect(await finishNativeCleanup(grant, signal(), cleaner.remove)).toEqual({
      cancelled: 1,
      pending: 1,
      retained: 0,
    });
    expect(remove.mock.calls).toHaveLength(1);
    expect(remove).toHaveBeenCalledWith(new URL(`${origin}/bookmarks/100.json`));
    expect((await db.nativeTasks.get(deltaKey))?.head).toBeUndefined();
    expect(await getSnapshotMarkdown('10:1')).toBe('第一楼的完整正文');
    await saveBackfilledSnapshot('10:2', '第二楼的完整正文');
    const third = post(102, 3);
    expect((await migrate(feed([[third, next]]))).imported).toBe(1);
    expect(
      await finishNativeCleanup(grant, signal(), forum(() => [third, next], remove).remove),
    ).toMatchObject({
      cancelled: 1,
      pending: 1,
    });
  });

  it('保留边界秒、历史、重复、忽略和保护字段不完整的条目', async () => {
    const protectedItems = [
      post(100, 1, { created_at: '2026-12-29T12:00:00.999Z' }),
      post(101, 2, { created_at: undefined }),
      post(102, 3, { pinned: true }),
      post(103, 4, { name: '命名书签' }),
      post(104, 5, { reminder_at: created }),
      post(105, 6, { reminder_at: undefined }),
      post(106, 7, { archetype: 'private_message' }),
      post(107, 8, { hidden: undefined }),
      post(108, 9, { linked_post_number: undefined }),
      post(109, 10, { bookmarkable_type: undefined }),
    ];
    await migrate({ ...feed([[post(110, 11)]]), migrationTail: true });
    const task = await migrate({
      ...feed([[...protectedItems, post(110, 11), post(111, 12), post(112, 13)]]),
      ignored: new Set(['10:12']),
    });
    expect(task.phase).toBe('done');
    expect((await db.nativeCleanupQueue.toArray()).map((row) => row.nativeId)).toEqual([112]);
    expect(
      readNativeCleanupTarget(post(800, 1, { bookmarkable_type: 'Topic', bookmarkable_id: 10 })),
    ).toMatchObject({ type: 'Topic', targetId: 10, nativeId: 800 });
  });

  it('响应丢失后复核原书签 ID，保留替代 ID 且不报取消成功', async () => {
    const item = post(100, 1);
    await migrate(feed([[item]]));
    await saveBackfilledSnapshot('10:1', '可正常解码的正文');
    const remove = vi.fn(() => {
      throw new TypeError('response lost');
    });
    let list = [item];
    const cleaner = forum(() => list, remove);
    expect(await finishNativeCleanup(grant, signal(), cleaner.remove)).toEqual({
      cancelled: 0,
      pending: 1,
      retained: 0,
      stopped: true,
    });
    expect((await db.nativeCleanupQueue.toCollection().first())?.attempts).toBe(1);
    list = [post(900, 1)];
    expect(await finishNativeCleanup(grant, signal(), cleaner.remove)).toEqual({
      cancelled: 0,
      pending: 0,
      retained: 1,
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await getSnapshotMarkdown('10:1')).toBe('可正常解码的正文');
  });

  it('账号切换后停止处理并撤销授权，不会因切回旧账号自动重试', async () => {
    await migrate(feed([[post(101, 1)]]));
    await saveBackfilledSnapshot('10:1', '完整正文');
    const fetcher = vi.fn(async () => Response.json({ current_user: { username: 'other' } }));
    const result = await finishNativeCleanup(
      grant,
      signal(),
      nativeCleanupForum(origin, username, fetcher).remove,
    );
    expect(result).toMatchObject({ cancelled: 0, stopped: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await db.nativeCleanupGrant.count()).toBe(0);
    expect(await db.nativeCleanupQueue.count()).toBe(0);
  });

  it('两次异常响应后不再尝试写入，过期候选也不发请求', async () => {
    const item = post(101, 1);
    await migrate(feed([[item]]));
    await saveBackfilledSnapshot('10:1', '完整正文');
    const remove = vi.fn(() => Response.json({ success: false }));
    const cleaner = forum(() => [item], remove);
    for (let run = 0; run < 3; run++) {
      expect((await finishNativeCleanup(grant, signal(), cleaner.remove)).cancelled).toBe(0);
    }
    expect(remove).toHaveBeenCalledTimes(2);
    expect(await db.nativeCleanupQueue.count()).toBe(0);
    await migrate(feed([[post(102, 2)]]));
    await saveBackfilledSnapshot('10:2', '另一篇正文');
    const old = Date.now() - 15 * 86400000;
    await db.nativeCleanupQueue.toCollection().modify({ importedAt: old });
    await db.bookmarks.update('10:2', { importedAt: old });
    const dispatch = vi.fn(cleaner.remove);
    expect((await finishNativeCleanup(grant, signal(), dispatch)).retained).toBe(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([403, 404, 429, 500])('HTTP %i 停止本轮并避免立即重发', async (status) => {
    const first = post(100, 1);
    const second = post(101, 2);
    await migrate(feed([[first, second]]));
    await saveBackfilledSnapshot('10:1', '第一楼正文');
    await saveBackfilledSnapshot('10:2', '第二楼正文');
    const remove = vi.fn(() => Response.json({ error: 'synthetic failure' }, { status }));
    const cleaner = forum(() => [first, second], remove);
    expect(await finishNativeCleanup(grant, signal(), cleaner.remove)).toEqual({
      cancelled: 0,
      pending: 2,
      retained: 0,
      stopped: true,
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await getSnapshotMarkdown('10:1')).toBe('第一楼正文');
    expect(await getSnapshotMarkdown('10:2')).toBe('第二楼正文');
  });

  it('复查后有备注或关闭授权均保留，备份合并清除授权和候选', async () => {
    const item = post(100, 1);
    const next = post(101, 2);
    await migrate(feed([[item, next]]));
    await saveBackfilledSnapshot('10:1', '一楼正文');
    await saveBackfilledSnapshot('10:2', '二楼正文');
    const remove = vi.fn(() => Response.json({ success: 'OK' }));
    const cleaner = forum(() => [{ ...item, name: '新备注' }, next], remove);
    let checks = 0;
    const result = await finishNativeCleanup(grant, signal(), (t, authorize) => {
      if (++checks === 2)
        return cleaner.remove(t, async () => {
          await resetNativeCleanup();
          return authorize();
        });
      return cleaner.remove(t, authorize);
    });
    expect(result).toMatchObject({ cancelled: 0, retained: 1, stopped: true });
    expect(remove).not.toHaveBeenCalled();
    await db.nativeCleanupGrant.put(grant);
    await migrate(feed([[post(102, 3), next]]));
    expect(await db.nativeCleanupQueue.count()).toBe(1);
    await mergeBackupPayload(await buildSanitizedBackupPayload({ includeSnapshots: false }));
    expect(await db.nativeCleanupGrant.count()).toBe(0);
    expect(await db.nativeCleanupQueue.count()).toBe(0);
  });
});
