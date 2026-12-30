import { describe, expect, it } from 'vitest';
import type { BookmarkRecord } from '@/types';
import {
  buildCombinedTopicMarkdown,
  buildFloorLabel,
  dedupeBookmarksByTopic,
  formatGroupFloorsBrief,
  groupBookmarksByTopic,
} from '@/ui/lib/topic-grouping';

function makeBookmark(overrides: Partial<BookmarkRecord> & { id: string }): BookmarkRecord {
  const [topicStr, postStr] = overrides.id.split(':');
  const topicId = overrides.topicId ?? Number(topicStr);
  const postNumber = overrides.postNumber ?? Number(postStr);
  return {
    topicId,
    postNumber,
    url: `https://linux.do/t/topic/${topicId}/${postNumber}`,
    title: `帖子 ${topicId}`,
    author: `user_${postNumber}`,
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: [],
    summary: '',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'read',
    aliveStatus: 'alive',
    starred: false,
    hasSnapshot: true,
    snapshotSizeBytes: 1024,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

describe('同帖多楼层聚合工具 (topic-grouping)', () => {
  it('按原帖合并时将同 topicId 的多楼层按楼层升序聚合，主楼优先作代表并汇总标签/状态/外链', () => {
    const reply14 = makeBookmark({
      id: '100:14',
      author: 'helper',
      tags: ['Cloudflare', '避坑'],
      discourseTags: ['workers', 'tips'],
      extractedLinks: [
        { label: '文档A', url: 'https://a.example.com' },
        { label: '文档B', url: 'https://b.example.com' },
      ],
      readStatus: 'unread',
      starred: true,
      starredAt: 1700000090000,
      snapshotSizeBytes: 2000,
      createdAt: 1700000050000,
      postCreatedAt: 1690000050000,
    });
    const op = makeBookmark({
      id: '100:1',
      author: 'author_op',
      tags: ['cloudflare', '图床'],
      discourseTags: ['workers'],
      extractedLinks: [{ label: '文档A', url: 'https://a.example.com' }],
      readStatus: 'read',
      starred: false,
      snapshotSizeBytes: 3000,
      createdAt: 1700000010000,
      postCreatedAt: 1690000000000,
    });
    const otherTopic = makeBookmark({
      id: '200:5',
      createdAt: 1700000030000,
      postCreatedAt: 1695000000000,
    });

    const groups = groupBookmarksByTopic([reply14, otherTopic, op], {
      groupByTopic: true,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });

    expect(groups).toHaveLength(2);
    // topic 100 最新楼层 createdAt(50000) > topic 200 createdAt(30000)
    expect(groups[0]?.key).toBe('topic:100');
    expect(groups[0]?.isMultiPost).toBe(true);
    expect(groups[0]?.primary.id).toBe('100:1');
    expect(groups[0]?.items.map((i) => i.postNumber)).toEqual([1, 14]);
    expect(groups[0]?.mergedTags).toEqual(['cloudflare', '图床', '避坑']);
    expect(groups[0]?.mergedDiscourseTags).toEqual(['workers', 'tips']);
    expect(groups[0]?.mergedExtractedLinks).toHaveLength(2);
    expect(groups[0]?.hasUnread).toBe(true);
    expect(groups[0]?.hasStarred).toBe(true);
    expect(groups[0]?.totalSnapshotBytes).toBe(5000);
    expect(groups[0]?.earliestPostCreatedAt).toBe(1690000000000);

    // 切按发帖时间降序：topic 200 (1695...) > topic 100 主楼 (1690...)
    const byPostDesc = groupBookmarksByTopic([reply14, otherTopic, op], {
      groupByTopic: true,
      sortBy: 'postCreatedAt',
      sortOrder: 'desc',
    });
    expect(byPostDesc.map((g) => g.topicId)).toEqual([200, 100]);

    // 切按发帖时间升序严格互逆
    const byPostAsc = groupBookmarksByTopic([reply14, otherTopic, op], {
      groupByTopic: true,
      sortBy: 'postCreatedAt',
      sortOrder: 'asc',
    });
    expect(byPostAsc.map((g) => g.topicId)).toEqual([100, 200]);
  });

  it('未收藏主楼时以最小楼层作代表；切平铺模式时保持逐楼层独立展示', () => {
    const f8 = makeBookmark({ id: '300:8', createdAt: 100 });
    const f23 = makeBookmark({ id: '300:23', createdAt: 200 });

    const grouped = groupBookmarksByTopic([f23, f8], { groupByTopic: true });
    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.primary.id).toBe('300:8');
    expect(formatGroupFloorsBrief(grouped[0]!.items)).toBe('#8 · #23');

    const flat = groupBookmarksByTopic([f23, f8], { groupByTopic: false });
    expect(flat).toHaveLength(2);
    expect(flat.every((g) => !g.isMultiPost)).toBe(true);
    expect(flat.map((g) => g.primary.id)).toEqual(['300:23', '300:8']);
  });

  it('buildFloorLabel、formatGroupFloorsBrief 与 dedupeBookmarksByTopic 正确处理边界', () => {
    expect(buildFloorLabel(1)).toBe('主楼');
    expect(buildFloorLabel(15)).toBe('#15');

    const floors = [1, 5, 12, 28, 40].map((pn) => makeBookmark({ id: `500:${pn}` }));
    expect(formatGroupFloorsBrief(floors, 3)).toBe('主楼 · #5 · #12 +2');

    const mixed = [
      makeBookmark({ id: '10:15' }),
      makeBookmark({ id: '20:1' }),
      makeBookmark({ id: '10:1' }),
      makeBookmark({ id: '10:30' }),
    ];
    const deduped = dedupeBookmarksByTopic(mixed);
    expect(deduped.map((b) => b.id)).toEqual(['10:1', '20:1']);
  });

  it('buildCombinedTopicMarkdown 单楼直出正文，多楼拼装结构化连读 Markdown', () => {
    const op = makeBookmark({
      id: '600:1',
      title: 'Docker 网络调优指南',
      author: 'alice',
      summary: '主楼完整配置',
    });
    const r12 = makeBookmark({
      id: '600:12',
      title: 'Docker 网络调优指南',
      author: 'bob',
      note: '实测需要重启服务',
    });

    expect(buildCombinedTopicMarkdown([op], { '600:1': '主楼正文' })).toBe('主楼正文');

    const combined = buildCombinedTopicMarkdown([r12, op], {
      '600:1': '主楼正文内容',
      '600:12': '12楼补充脚本',
    });
    expect(combined).toContain('# Docker 网络调优指南');
    expect(combined).toContain('## 主楼（@alice）');
    expect(combined).toContain('主楼正文内容');
    expect(combined).toContain('## 第 #12 楼回复（@bob）');
    expect(combined).toContain('个人批注：实测需要重启服务');
    expect(combined).toContain('12楼补充脚本');
    expect(combined.indexOf('主楼正文内容')).toBeLessThan(combined.indexOf('12楼补充脚本'));
  });

  it('按帖聚合按 importedAt 排序时：降序取组内最近导入、升序取最早导入，无导入时间整组始终排后', () => {
    const t1Floor1 = makeBookmark({
      id: '701:1',
      source: 'native-import',
      createdAt: 1000,
      importedAt: 2000,
    });
    const t1Floor2 = makeBookmark({
      id: '701:2',
      source: 'native-sync',
      createdAt: 1100,
      importedAt: 5000,
    });
    const t2Floor1 = makeBookmark({
      id: '702:1',
      source: 'native-import',
      createdAt: 1200,
      importedAt: 3500,
    });
    const t3Inpage = makeBookmark({
      id: '703:1',
      source: 'inpage',
      createdAt: 9000,
      importedAt: undefined,
    });

    const desc = groupBookmarksByTopic([t3Inpage, t2Floor1, t1Floor1, t1Floor2], {
      groupByTopic: true,
      sortBy: 'importedAt',
      sortOrder: 'desc',
    });
    // t1 latestImportedAt=5000 > t2 latestImportedAt=3500 > t3 missing
    expect(desc.map((g) => g.topicId)).toEqual([701, 702, 703]);
    expect(desc[0]?.latestImportedAt).toBe(5000);
    expect(desc[0]?.earliestImportedAt).toBe(2000);

    const asc = groupBookmarksByTopic([t3Inpage, t2Floor1, t1Floor1, t1Floor2], {
      groupByTopic: true,
      sortBy: 'importedAt',
      sortOrder: 'asc',
    });
    // t1 earliestImportedAt=2000 < t2 earliestImportedAt=3500 < t3 missing (依然排最后)
    expect(asc.map((g) => g.topicId)).toEqual([701, 702, 703]);
  });
});

if (process.env.DOKEEP_BENCH === '1') {
  it('同帖聚合和冷表解压基准', async () => {
    const { compressText, decompressText } = await import('@/core/db/compression');
    const body = '这是用于连续阅读测试的代码部署记录。'.repeat(90);
    const bytes = await compressText(body);
    const start = performance.now();
    const bodies = await Promise.all(Array.from({ length: 49 }, () => decompressText(bytes)));
    console.log('49 gzip snapshots ms', Math.round(performance.now() - start));
    expect(bodies.every((text) => text === body)).toBe(true);
    for (const count of [100, 1000, 5000, 10000]) {
      const items = Array.from({ length: count }, (_, i) =>
        makeBookmark({
          id: `${Math.floor(i / 5) + 1}:${5 - (i % 5)}`,
          tags: ['开发', 'Docker'],
          createdAt: i,
        }),
      );
      const times = [];
      for (let n = 0; n < 7; n++) {
        const before = performance.now();
        const groups = groupBookmarksByTopic(items, { groupByTopic: true });
        times.push(performance.now() - before);
        expect(groups.length).toBe(count / 5);
        expect(groups[0]?.primary.postNumber).toBe(1);
      }
      console.log('grouping', count, 'median ms', times.sort((a, b) => a - b)[3]?.toFixed(2));
    }
  });
}
