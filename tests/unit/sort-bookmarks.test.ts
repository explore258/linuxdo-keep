import { describe, expect, it } from 'vitest';
import type { BookmarkRecord } from '@/types';
import { formatShortDate, sortBookmarks } from '@/ui/lib/utils';

function makeBookmark(overrides: Partial<BookmarkRecord>): BookmarkRecord {
  return {
    id: '1:1',
    topicId: 1,
    postNumber: 1,
    url: 'https://linux.do/t/topic/1',
    title: '测试帖',
    author: 'tester',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: [],
    summary: '',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'unread',
    aliveStatus: 'alive',
    hasSnapshot: false,
    snapshotSizeBytes: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('收藏列表排序与日期格式化 (sortBookmarks)', () => {
  const bOldPostNewSave = makeBookmark({
    id: '100:1',
    topicId: 100,
    title: '早期神帖但今天刚收藏',
    postCreatedAt: Date.parse('2024-03-10T08:00:00.000Z'),
    createdAt: Date.parse('2026-12-29T12:00:00.000Z'),
    updatedAt: Date.parse('2026-12-29T12:00:00.000Z'),
  });
  const bNewPostOldSave = makeBookmark({
    id: '200:1',
    topicId: 200,
    title: '近期新帖较早收藏',
    postCreatedAt: Date.parse('2026-12-01T08:00:00.000Z'),
    createdAt: Date.parse('2026-12-02T08:00:00.000Z'),
    updatedAt: Date.parse('2026-12-28T08:00:00.000Z'),
  });
  const bNoPostDate = makeBookmark({
    id: '150:1',
    topicId: 150,
    title: '未获取发帖时间的历史收藏',
    postCreatedAt: undefined,
    createdAt: Date.parse('2025-07-15T08:00:00.000Z'),
    updatedAt: Date.parse('2026-12-29T15:00:00.000Z'),
  });

  it('按收藏时间支持降序（最新在前）与升序（最早在前）', () => {
    const desc = sortBookmarks(
      [bNewPostOldSave, bOldPostNewSave, bNoPostDate],
      'createdAt',
      'desc',
    );
    expect(desc.map((b) => b.id)).toEqual(['100:1', '200:1', '150:1']);

    const asc = sortBookmarks([bNewPostOldSave, bOldPostNewSave, bNoPostDate], 'createdAt', 'asc');
    expect(asc.map((b) => b.id)).toEqual(['150:1', '200:1', '100:1']);
  });

  it('按原帖发帖时间排序：有 postCreatedAt 严格按发帖时间，缺失时温和回退至 createdAt', () => {
    const desc = sortBookmarks(
      [bOldPostNewSave, bNewPostOldSave, bNoPostDate],
      'postCreatedAt',
      'desc',
    );
    // 2026-12-01 > 2025-07-15(回退) > 2024-03-10
    expect(desc.map((b) => b.id)).toEqual(['200:1', '150:1', '100:1']);

    const asc = sortBookmarks(
      [bOldPostNewSave, bNewPostOldSave, bNoPostDate],
      'postCreatedAt',
      'asc',
    );
    expect(asc.map((b) => b.id)).toEqual(['100:1', '150:1', '200:1']);
  });

  it('按最近更新与星标视图支持升降序', () => {
    const updatedDesc = sortBookmarks(
      [bOldPostNewSave, bNewPostOldSave, bNoPostDate],
      'updatedAt',
      'desc',
    );
    expect(updatedDesc.map((b) => b.id)).toEqual(['150:1', '100:1', '200:1']);

    const s1 = makeBookmark({ id: '1:1', starred: true, starredAt: 5000, createdAt: 9000 });
    const s2 = makeBookmark({ id: '2:1', starred: true, starredAt: 8000, createdAt: 1000 });
    expect(
      sortBookmarks([s1, s2], 'createdAt', 'desc', { useStarredAt: true }).map((b) => b.id),
    ).toEqual(['2:1', '1:1']);
    expect(
      sortBookmarks([s1, s2], 'createdAt', 'asc', { useStarredAt: true }).map((b) => b.id),
    ).toEqual(['1:1', '2:1']);
  });

  it('formatShortDate 输出补零的 YYYY-MM-DD', () => {
    const ts = new Date(2026, 2, 5, 14, 30, 0).getTime();
    expect(formatShortDate(ts)).toBe('2026-03-05');
  });
});
