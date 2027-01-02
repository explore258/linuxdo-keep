import { describe, expect, it } from 'vitest';
import {
  BookmarkSearchEngine,
  extractMatchSnippet,
  searchBookmarksFallback,
  tokenizeBilingual,
} from '@/core/search/engine';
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

describe('搜索引擎升级：URL 索引、高级语法 searchDetailed 与上下文摘录', () => {
  const richList: BookmarkRecord[] = [
    makeBookmark({
      id: '101:1',
      topicId: 101,
      url: 'https://linux.do/t/cloudflare-r2-guide/101',
      title: '零成本搭建 Cloudflare R2 个人图床',
      author: 'alice_dev',
      tags: ['Cloudflare', '图床'],
      discourseTags: ['r2'],
      summary: '静态图片托管与自定义域名配置方案',
      note: '线上生产环境配置自定义域名时务必开启缓存规则，避免回源流量激增导致额外计费。',
      extractedLinks: [
        { label: '官方开源仓库', url: 'https://github.com/explore258/linuxdo-keep' },
      ],
      starred: true,
      readStatus: 'unread',
      aliveStatus: 'alive',
      hasSnapshot: true,
      updatedAt: 3000,
    }),
    makeBookmark({
      id: '202:1',
      topicId: 202,
      url: 'https://linux.do/t/postgres-index-tuning/202',
      title: 'PostgreSQL 联合索引优化实录',
      author: 'bob_dba',
      tags: ['数据库'],
      discourseTags: ['postgres'],
      summary: '里面顺带提了一句图床日志表与慢查询分析',
      note: '生产库迁移前务必先建并发索引',
      extractedLinks: [],
      starred: false,
      readStatus: 'read',
      aliveStatus: 'deleted',
      hasSnapshot: true,
      updatedAt: 2000,
    }),
    makeBookmark({
      id: '303:1',
      topicId: 303,
      url: 'https://linux.do/t/caddy-reverse-proxy/303',
      title: 'Caddy 自动 HTTPS 反向代理避坑',
      author: 'charlie_ops',
      tags: ['Caddy', '代理'],
      discourseTags: ['selfhosted'],
      summary: '广告推广软文清理与证书自动续期',
      note: undefined,
      extractedLinks: [
        { label: 'Caddy 官网', url: 'https://caddyserver.com/docs/automatic-https' },
      ],
      starred: true,
      readStatus: 'read',
      aliveStatus: 'forbidden',
      hasSnapshot: false,
      updatedAt: 1000,
    }),
  ];

  const richSnapshots = new Map<string, string>([
    [
      '101:1',
      '### 第一步\n\n配置 `Cloudflare R2` 存储桶，并绑定公开访问域名。\n\n```bash\nwrangler r2 bucket create photos\n```',
    ],
    [
      '202:1',
      '## 慢查询排查记录\n\n> 当数据量超过千万行时，普通回表成本极高。\n\n因此需要使用 **EXPLAIN ANALYZE** 检查是否命中了 `覆盖索引` 与聚簇扫描，如果出现大量 heap fetches 需要先执行 VACUUM 清理可见性映射表。',
    ],
  ]);

  it('索引 url 与 extractedLinks，支持直接按域名/仓库名检索命中并标注 url 来源', () => {
    const engine = new BookmarkSearchEngine();
    engine.rebuild(richList, richSnapshots);

    expect(engine.searchIds('explore258')).toEqual(['101:1']);
    expect(engine.searchIds('linuxdo-keep')).toEqual(['101:1']);
    expect(engine.searchIds('caddyserver.com')).toEqual(['303:1']);

    const repoHits = engine.searchDetailed('github.com/explore258', richList, richSnapshots);
    expect(repoHits).toHaveLength(1);
    expect(repoHits[0]?.id).toBe('101:1');
    expect(repoHits[0]?.matchedField).toBe('url');
    expect(repoHits[0]?.snippet).toContain('github.com/explore258/linuxdo-keep');
  });

  it('searchDetailed 支持全部高级操作符组合与纯筛选模式', () => {
    const engine = new BookmarkSearchEngine();
    engine.rebuild(richList, richSnapshots);

    // 纯筛选：星标且有批注
    const starredNote = engine.searchDetailed('is:starred has:note', richList, richSnapshots);
    expect(starredNote.map((h) => h.id)).toEqual(['101:1']);
    expect(starredNote[0]?.matchedField).toBe('filter');

    // is:404 与 is:forbidden 与 has:links 与 is:unread / is:read
    expect(engine.searchDetailed('is:404', richList, richSnapshots).map((h) => h.id)).toEqual([
      '202:1',
    ]);
    expect(engine.searchDetailed('is:forbidden', richList, richSnapshots).map((h) => h.id)).toEqual(
      ['303:1'],
    );
    expect(
      engine.searchDetailed('has:links is:read', richList, richSnapshots).map((h) => h.id),
    ).toEqual(['303:1']);
    expect(
      engine.searchDetailed('has:snapshot is:unread', richList, richSnapshots).map((h) => h.id),
    ).toEqual(['101:1']);

    // #标签 / tag:标签（大小写不敏感匹配 tags 与 discourseTags）
    expect(engine.searchDetailed('#r2', richList, richSnapshots).map((h) => h.id)).toEqual([
      '101:1',
    ]);
    expect(engine.searchDetailed('tag:POSTGRES', richList, richSnapshots).map((h) => h.id)).toEqual(
      ['202:1'],
    );

    // @作者 / author:作者（大小写不敏感包含匹配）
    expect(engine.searchDetailed('@DBA', richList, richSnapshots).map((h) => h.id)).toEqual([
      '202:1',
    ]);
    expect(
      engine.searchDetailed('author:charlie', richList, richSnapshots).map((h) => h.id),
    ).toEqual(['303:1']);

    // -排除词排除标题/摘要/批注/标签/正文命中的记录
    const withoutLog = engine.searchDetailed('图床 -日志表', richList, richSnapshots);
    expect(withoutLog.map((h) => h.id)).toEqual(['101:1']);
    const withoutVacuum = engine.searchDetailed('has:snapshot -VACUUM', richList, richSnapshots);
    expect(withoutVacuum.map((h) => h.id)).toEqual(['101:1']);

    // "精确短语" 严格连续子串匹配
    const exactPhrase = engine.searchDetailed('"Cloudflare R2"', richList, richSnapshots);
    expect(exactPhrase.map((h) => h.id)).toEqual(['101:1']);
    const nonContiguous = engine.searchDetailed('"Cloudflare 图床"', richList, richSnapshots);
    expect(nonContiguous).toEqual([]);

    // in:title / in:note / in:summary / in:body 字段限定
    expect(
      engine.searchDetailed('in:title 图床', richList, richSnapshots).map((h) => h.id),
    ).toEqual(['101:1']);
    expect(
      engine.searchDetailed('in:summary 图床', richList, richSnapshots).map((h) => h.id),
    ).toEqual(['202:1']);
    expect(
      engine.searchDetailed('in:note 并发索引', richList, richSnapshots).map((h) => h.id),
    ).toEqual(['202:1']);
    expect(
      engine.searchDetailed('in:title 并发索引', richList, richSnapshots).map((h) => h.id),
    ).toEqual([]);
    const bodyOnly = engine.searchDetailed('in:body 覆盖索引', richList, richSnapshots);
    expect(bodyOnly.map((h) => h.id)).toEqual(['202:1']);
    expect(bodyOnly[0]?.matchedField).toBe('body');
    expect(bodyOnly[0]?.snippet).toContain('覆盖索引');

    // searchIds 也透传兼容高级语法
    expect(engine.searchIds('is:starred has:note')).toEqual(['101:1']);
  });

  it('按相关度降序排列，并对 note/body 折叠 Markdown 噪音生成带省略号的干净上下文摘录', () => {
    const engine = new BookmarkSearchEngine();
    engine.rebuild(richList, richSnapshots);

    // 标题命中排序高于摘要命中
    const hits = engine.searchDetailed('图床', richList, richSnapshots);
    expect(hits.map((h) => h.id)).toEqual(['101:1', '202:1']);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
    expect(hits[0]?.matchedField).toBe('title');
    expect(hits[1]?.matchedField).toBe('summary');

    // 批注命中生成 snippet
    const noteHit = engine.searchDetailed('回源流量', richList, richSnapshots);
    expect(noteHit[0]?.matchedField).toBe('note');
    expect(noteHit[0]?.snippet).toContain('回源流量');

    // 长 Markdown 正文提取干净摘录（清理 ## / ** / ` / > 噪音并带省略号）
    const snippet = extractMatchSnippet(richSnapshots.get('202:1')!, ['覆盖索引'], {
      beforeChars: 24,
      afterChars: 28,
    });
    expect(snippet).toBeDefined();
    expect(snippet).toContain('覆盖索引');
    expect(snippet).not.toContain('**');
    expect(snippet).not.toContain('`');
    expect(snippet).not.toContain('##');
    expect(snippet?.startsWith('…') || snippet?.endsWith('…')).toBe(true);
  });

  it('首屏兜底检索 searchBookmarksFallback 同样完整支持高级语法与正文摘录', () => {
    const hits = searchBookmarksFallback('in:body #数据库 "覆盖索引"', richList, richSnapshots);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe('202:1');
    expect(hits[0]?.matchedField).toBe('body');
    expect(hits[0]?.snippet).toContain('覆盖索引');
  });
});
