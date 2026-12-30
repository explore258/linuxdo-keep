import { describe, expect, it } from 'vitest';
import type { BookmarkRecord } from '@/types';
import {
  formatBookmarkSource,
  formatBookmarkSourcesSummary,
  formatShortDate,
  sortBookmarks,
} from '@/ui/lib/utils';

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

  it('按最近修改与星标视图支持升降序', () => {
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

  it('按导入时间排序：最近导入/最早导入均按 importedAt 排，缺失 importedAt 始终排在最后', () => {
    const earlyImport = makeBookmark({
      id: '301:1',
      topicId: 301,
      source: 'native-import',
      createdAt: Date.parse('2024-01-01T00:00:00.000Z'),
      importedAt: Date.parse('2026-12-20T10:00:00.000Z'),
    });
    const recentImport = makeBookmark({
      id: '302:1',
      topicId: 302,
      source: 'native-sync',
      createdAt: Date.parse('2023-06-01T00:00:00.000Z'),
      importedAt: Date.parse('2026-12-30T09:00:00.000Z'),
    });
    const inpageNew = makeBookmark({
      id: '303:1',
      topicId: 303,
      source: 'inpage',
      createdAt: Date.parse('2026-12-30T12:00:00.000Z'),
      importedAt: undefined,
    });
    const legacyOld = makeBookmark({
      id: '304:1',
      topicId: 304,
      source: undefined,
      createdAt: Date.parse('2025-05-01T00:00:00.000Z'),
      importedAt: undefined,
    });

    const input = [legacyOld, earlyImport, inpageNew, recentImport];

    // 最近导入（降序）：recentImport -> earlyImport -> 缺失尾部按收藏时间倒序 (inpageNew -> legacyOld)
    const desc = sortBookmarks(input, 'importedAt', 'desc');
    expect(desc.map((b) => b.id)).toEqual(['302:1', '301:1', '303:1', '304:1']);

    // 最早导入（升序）：earlyImport -> recentImport -> 缺失依然排后 (inpageNew -> legacyOld)
    const asc = sortBookmarks(input, 'importedAt', 'asc');
    expect(asc.map((b) => b.id)).toEqual(['301:1', '302:1', '303:1', '304:1']);

    // 非法导入时间（0、负值、超出 JS Date 范围）按未知处理，升降序均排在有效项之后
    const invalidZero = makeBookmark({
      id: '305:1',
      topicId: 305,
      createdAt: Date.parse('2026-12-30T15:00:00.000Z'),
      importedAt: 0,
    });
    const invalidNeg = makeBookmark({
      id: '306:1',
      topicId: 306,
      createdAt: Date.parse('2026-12-30T14:00:00.000Z'),
      importedAt: -5000,
    });
    const invalidOverflow = makeBookmark({
      id: '307:1',
      topicId: 307,
      createdAt: Date.parse('2026-12-30T13:00:00.000Z'),
      importedAt: 9e15,
    });
    const withInvalidDesc = sortBookmarks(
      [invalidZero, invalidNeg, invalidOverflow, earlyImport, recentImport],
      'importedAt',
      'desc',
    );
    expect(withInvalidDesc.map((b) => b.id)).toEqual(['302:1', '301:1', '305:1', '306:1', '307:1']);
    const withInvalidAsc = sortBookmarks(
      [invalidZero, invalidNeg, invalidOverflow, earlyImport, recentImport],
      'importedAt',
      'asc',
    );
    expect(withInvalidAsc.map((b) => b.id)).toEqual(['301:1', '302:1', '305:1', '306:1', '307:1']);
  });

  it('来源标签映射区分插件收藏、原站历史导入、原站增量同步与未知', () => {
    expect(formatBookmarkSource('inpage')).toBe('插件收藏');
    expect(formatBookmarkSource('native-import')).toBe('原站历史导入');
    expect(formatBookmarkSource('native-sync')).toBe('原站增量同步');
    expect(formatBookmarkSource(undefined)).toBe('未知');
    expect(
      formatBookmarkSourcesSummary([
        { source: 'native-import' },
        { source: 'native-import' },
        { source: 'inpage' },
      ]),
    ).toBe('原站历史导入 / 插件收藏');
  });

  it('formatShortDate 输出补零的 YYYY-MM-DD', () => {
    const ts = new Date(2026, 2, 5, 14, 30, 0).getTime();
    expect(formatShortDate(ts)).toBe('2026-03-05');
  });
});
