import { describe, expect, it } from 'vitest';
import { BookmarkSearchEngine, tokenizeBilingual } from '@/core/search/engine';
import type { BookmarkRecord } from '@/types';

function makeBookmark(overrides: Partial<BookmarkRecord>): BookmarkRecord {
  return {
    id: '1:1',
    topicId: 1,
    postNumber: 1,
    url: 'https://linux.do/t/topic/1',
    title: '默认标题',
    author: 'alice',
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
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('中英双语本地搜索引擎 (BookmarkSearchEngine)', () => {
  it('tokenizeBilingual 正确切分英文词与中文二元组', () => {
    const tokens = tokenizeBilingual('Cloudflare 图床部署');
    expect(tokens).toContain('cloudflare');
    expect(tokens).toContain('图床');
    expect(tokens).toContain('部署');
  });

  it('支持中文短语、英文前缀、标题加权排序及按需全文快照命中', () => {
    const engine = new BookmarkSearchEngine();
    const list: BookmarkRecord[] = [
      makeBookmark({
        id: '10:1',
        title: '零成本搭建 Cloudflare R2 个人图床',
        tags: ['图床', 'Workers'],
        summary: '静态图片托管方案',
        excerpt: '证书续期',
      }),
      makeBookmark({
        id: '20:1',
        title: 'PostgreSQL 联合索引优化实录',
        tags: ['数据库'],
        summary: '里面顺带提了一句图床日志表',
        note: '生产库迁移前务必先建并发索引',
      }),
    ];

    const snapshots = new Map<string, string>([
      ['20:1', '正文隐藏关键词：EXPLAIN ANALYZE 覆盖索引与聚簇扫描'],
    ]);

    engine.rebuild(list, snapshots);
    expect(engine.searchIds('证书续期')).toEqual(['10:1']);
    expect(engine.searchIds('图片托管')).toEqual(['10:1']);

    // 标题命中权重大于摘要命中
    const imgHits = engine.searchIds('图床');
    expect(imgHits[0]).toBe('10:1');

    // 英文前缀命中
    expect(engine.searchIds('cloudfl')).toContain('10:1');

    // 个人批注字段也能精准检索命中
    expect(engine.searchIds('并发索引')).toEqual(['20:1']);

    // 仅在冷表正文快照中的词也能命中
    expect(engine.searchIds('覆盖索引')).toEqual(['20:1']);
  });
});

it('增量更新仅处理搜索字段变化，删除、快照切换和中断后重建保持一致', () => {
  const engine = new BookmarkSearchEngine();
  const rows = Array.from({ length: 150 }, (_, i) =>
    makeBookmark({ id: String(i), title: `sample${i}` }),
  );
  const partial = engine.updateSteps(rows);
  expect(partial.next().done).toBe(false);
  const active = rows.slice(1);
  engine.sync(active);
  expect(engine.searchIds('sample')).toHaveLength(149);
  expect(engine.searchIds('sample')).not.toContain('0');
  expect(
    engine.sync(active.map((b) => ({ ...b, starred: true, readStatus: 'read', updatedAt: 999 }))),
  ).toBe(0);
  const next = active.map((b) =>
    b.id === '2' ? { ...b, note: 'memorandum', title: 'replacement', tags: ['tagged'] } : b,
  );
  expect(engine.sync(next)).toBe(1);
  expect(engine.searchIds('memorandum')).toEqual(['2']);
  expect(engine.searchIds('tagged')).toEqual(['2']);
  expect(engine.searchIds('sample')).not.toContain('2');
  expect(engine.sync(next, new Map([['2', 'snapshottest']]))).toBe(1);
  expect(engine.searchIds('snapshottest')).toEqual(['2']);
  expect(engine.sync(next)).toBe(1);
  expect(engine.searchIds('snapshottest')).toEqual([]);
  expect(engine.sync(rows)).toBe(2);
  expect(engine.searchIds('memorandum')).toEqual([]);
});
