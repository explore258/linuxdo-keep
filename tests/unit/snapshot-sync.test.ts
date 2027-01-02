// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import { compressText } from '@/core/db/compression';
import {
  deleteBookmark,
  getSnapshotContent,
  getSnapshotMarkdown,
  softDeleteBookmark,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { encodeSnapshotStructure } from '@/core/db/snapshot-codec';
import type { StructuredBlock } from '@/core/discourse/content-model';
import { bytesToBase64 } from '@/core/sync/exporter';
import {
  buildSnapshotSyncBundle,
  computeLocalSnapshotDigest,
  mergeSnapshotSyncBundle,
  type SnapshotSyncBundle,
} from '@/core/sync/snapshot-sync';

describe('离线文字快照伴生增量同步模块 (snapshot-sync)', () => {
  const T_BASE = 1_750_000_000_000;
  let dbA: VaultDatabase;
  let dbB: VaultDatabase;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T_BASE);
    dbA = createVaultDb(`test_snap_sync_a_${crypto.randomUUID()}`);
    dbB = createVaultDb(`test_snap_sync_b_${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await dbA.delete();
    await dbB.delete();
  });

  it('computeLocalSnapshotDigest 具备确定性，无变化时保持不变，内容/版本变化时立即改变', async () => {
    const emptyDigest = await computeLocalSnapshotDigest(dbA);
    expect(emptyDigest.count).toBe(0);
    expect(emptyDigest.totalBytes).toBe(0);

    await upsertBookmarkWithSnapshot(
      {
        topicId: 101,
        postNumber: 1,
        url: 'https://linux.do/t/topic/101/1',
        title: '快照摘要测试 1',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '第一篇快照正文内容',
      },
      dbA,
    );

    const d1 = await computeLocalSnapshotDigest(dbA);
    const d2 = await computeLocalSnapshotDigest(dbA);
    expect(d1).toEqual(d2);
    expect(d1.count).toBe(1);
    expect(d1.totalBytes).toBeGreaterThan(0);

    // 打包结果中的 digest 与本地摘要完全一致（供自动同步跳过重复上传）
    const bundle = await buildSnapshotSyncBundle(dbA);
    expect(bundle.digest).toBe(d1.digest);
    expect(bundle.snapshots).toHaveLength(1);

    // 更新 revision 后摘要改变
    await dbA.snapshots.update('101:1', { revision: 2 });
    const d3 = await computeLocalSnapshotDigest(dbA);
    expect(d3.digest).not.toBe(d1.digest);

    // 新增第二篇快照后摘要与计数均更新
    vi.setSystemTime(T_BASE + 5_000);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 102,
        postNumber: 1,
        url: 'https://linux.do/t/topic/102/1',
        title: '快照摘要测试 2',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '第二篇快照正文内容',
      },
      dbA,
    );
    const d4 = await computeLocalSnapshotDigest(dbA);
    expect(d4.count).toBe(2);
    expect(d4.digest).not.toBe(d3.digest);
  });

  it('buildSnapshotSyncBundle 自动跳过已删除、墓碑隔离、孤儿快照与损坏数据，并完整保留复杂结构', async () => {
    const complexBlocks: StructuredBlock[] = [
      {
        type: 'table',
        headers: [
          { text: '方案', isHeader: true },
          { text: '结论', isHeader: true },
        ],
        rows: [[{ text: 'WebDAV' }, { text: '支持伴生快照' }]],
        hasComplexStructure: true,
      },
    ];

    await upsertBookmarkWithSnapshot(
      {
        topicId: 201,
        postNumber: 1,
        url: 'https://linux.do/t/topic/201/1',
        title: '正常活项（含复杂结构）',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '| 方案 | 结论 |\n| --- | --- |\n| WebDAV | 支持伴生快照 |',
        snapshotStructure: {
          blocks: complexBlocks,
          hasComplexStructure: true,
          parserVersion: 2,
          editedAt: T_BASE - 1000,
        },
      },
      dbA,
    );
    await dbA.snapshots.update('201:1', { revision: 3 });

    // 软删除项：应被跳过
    await upsertBookmarkWithSnapshot(
      {
        topicId: 202,
        postNumber: 1,
        url: 'https://linux.do/t/topic/202/1',
        title: '回收站条目',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '回收站快照不应打包',
      },
      dbA,
    );
    await softDeleteBookmark('202:1', dbA);

    // 墓碑隔离项：应被跳过
    await upsertBookmarkWithSnapshot(
      {
        topicId: 203,
        postNumber: 1,
        url: 'https://linux.do/t/topic/203/1',
        title: '隔离条目',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '隔离快照不应打包',
      },
      dbA,
    );
    await dbA.bookmarks.update('203:1', { quarantinedByTombstoneAt: T_BASE });

    // 损坏快照（假 gzip 魔数 + 截断数据）：应被跳过
    await upsertBookmarkWithSnapshot(
      {
        topicId: 204,
        postNumber: 1,
        url: 'https://linux.do/t/topic/204/1',
        title: '损坏快照条目',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbA,
    );
    await dbA.snapshots.put({
      bookmarkId: '204:1',
      format: 'md-gzip',
      compressed: new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff]),
      rawCharCount: 10,
      capturedAt: T_BASE,
    });

    // 孤儿快照（无对应书签）：应被跳过
    await dbA.snapshots.put({
      bookmarkId: '999:1',
      format: 'md-gzip',
      compressed: new Uint8Array(gzipSync('孤儿正文')),
      rawCharCount: 4,
      capturedAt: T_BASE,
    });

    const bundle = await buildSnapshotSyncBundle(dbA);
    expect(bundle.version).toBe(1);
    expect(bundle.snapshots).toHaveLength(1);
    expect(bundle.snapshots[0]).toMatchObject({
      bookmarkId: '201:1',
      revision: 3,
      hasComplexStructure: true,
      editedAt: T_BASE - 1000,
    });
    expect(bundle.snapshots[0]?.structureGzipBase64).toBeTruthy();

    // 另一端拥有同书签（无快照）时安全导入并还原复杂结构与热表元数据
    await upsertBookmarkWithSnapshot(
      {
        topicId: 201,
        postNumber: 1,
        url: 'https://linux.do/t/topic/201/1',
        title: '正常活项（含复杂结构）',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbB,
    );
    expect((await dbB.bookmarks.get('201:1'))?.hasSnapshot).toBe(false);

    const mergeRes = await mergeSnapshotSyncBundle(bundle, dbB);
    expect(mergeRes).toEqual({ imported: 1, updated: 0, skipped: 0 });

    const bmB = await dbB.bookmarks.get('201:1');
    expect(bmB?.hasSnapshot).toBe(true);
    expect(bmB?.snapshotSizeBytes).toBeGreaterThan(0);

    const contentB = await getSnapshotContent('201:1', dbB);
    expect(contentB?.markdown).toContain('支持伴生快照');
    expect(contentB?.hasComplexStructure).toBe(true);
    expect(contentB?.structuredBlocks).toHaveLength(1);
    expect(contentB?.revision).toBe(3);

    // 再次合并同包完全幂等
    const secondRes = await mergeSnapshotSyncBundle(bundle, dbB);
    expect(secondRes).toEqual({ imported: 0, updated: 0, skipped: 1 });
  });

  it('mergeSnapshotSyncBundle 严格遵循 revision 与 capturedAt 规则，绝不以旧盖新', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 301,
        postNumber: 1,
        url: 'https://linux.do/t/topic/301/1',
        title: '版本覆盖规则测试',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '本地第 2 版正文',
      },
      dbB,
    );
    await dbB.snapshots.update('301:1', { revision: 2, capturedAt: T_BASE + 10_000 });

    // 1. 远端 revision 更低（即使 capturedAt 更晚）：必须跳过，绝不覆盖
    const olderRevBundle: SnapshotSyncBundle = {
      version: 1,
      exportedAt: T_BASE + 20_000,
      digest: 'test-older-rev',
      snapshots: [
        {
          bookmarkId: '301:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('旧版 revision=1 正文'))),
          rawCharCount: 18,
          capturedAt: T_BASE + 99_000,
          revision: 1,
        },
      ],
    };
    const r1 = await mergeSnapshotSyncBundle(olderRevBundle, dbB);
    expect(r1).toEqual({ imported: 0, updated: 0, skipped: 1 });
    expect(await getSnapshotMarkdown('301:1', dbB)).toBe('本地第 2 版正文');

    // 2. 远端 revision 更高（即使 capturedAt 稍早，模拟双机时钟偏差）：必须更新
    const newerRevBundle: SnapshotSyncBundle = {
      version: 1,
      exportedAt: T_BASE + 25_000,
      digest: 'test-newer-rev',
      snapshots: [
        {
          bookmarkId: '301:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('远端第 3 版最新正文'))),
          rawCharCount: 11,
          capturedAt: T_BASE + 5_000,
          revision: 3,
        },
      ],
    };
    const r2 = await mergeSnapshotSyncBundle(newerRevBundle, dbB);
    expect(r2).toEqual({ imported: 0, updated: 1, skipped: 0 });
    expect(await getSnapshotMarkdown('301:1', dbB)).toBe('远端第 3 版最新正文');
    expect((await dbB.snapshots.get('301:1'))?.revision).toBe(3);

    // 3. 相同 revision 但 capturedAt 严格更新：允许更新；更早则跳过
    const sameRevOlder: SnapshotSyncBundle = {
      version: 1,
      exportedAt: T_BASE + 30_000,
      digest: 'test-same-rev-old',
      snapshots: [
        {
          bookmarkId: '301:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('同版较旧正文'))),
          rawCharCount: 6,
          capturedAt: T_BASE + 4_000,
          revision: 3,
        },
      ],
    };
    expect(await mergeSnapshotSyncBundle(sameRevOlder, dbB)).toEqual({
      imported: 0,
      updated: 0,
      skipped: 1,
    });

    const sameRevNewer: SnapshotSyncBundle = {
      version: 1,
      exportedAt: T_BASE + 35_000,
      digest: 'test-same-rev-new',
      snapshots: [
        {
          bookmarkId: '301:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('同版更新正文'))),
          rawCharCount: 6,
          capturedAt: T_BASE + 12_000,
          revision: 3,
        },
      ],
    };
    expect(await mergeSnapshotSyncBundle(sameRevNewer, dbB)).toEqual({
      imported: 0,
      updated: 1,
      skipped: 0,
    });
    expect(await getSnapshotMarkdown('301:1', dbB)).toBe('同版更新正文');
  });

  it('mergeSnapshotSyncBundle 拒绝孤儿、回收站、墓碑、隔离、旧代快照及坏数据，并降级损坏结构', async () => {
    // 1. 活项（无快照）
    await upsertBookmarkWithSnapshot(
      {
        topicId: 401,
        postNumber: 1,
        url: 'https://linux.do/t/topic/401/1',
        title: '活项接受快照',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbB,
    );

    // 2. 软删除回收站项
    await upsertBookmarkWithSnapshot(
      {
        topicId: 402,
        postNumber: 1,
        url: 'https://linux.do/t/topic/402/1',
        title: '回收站拒绝快照',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbB,
    );
    await softDeleteBookmark('402:1', dbB);

    // 3. 永久删除墓碑项
    await upsertBookmarkWithSnapshot(
      {
        topicId: 403,
        postNumber: 1,
        url: 'https://linux.do/t/topic/403/1',
        title: '永删墓碑拒绝快照',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbB,
    );
    await deleteBookmark('403:1', dbB);

    // 4. 删后重建新代（带 purgedBefore），应拒绝旧代快照回灌
    await upsertBookmarkWithSnapshot(
      {
        topicId: 404,
        postNumber: 1,
        url: 'https://linux.do/t/topic/404/1',
        title: '重建新代',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbB,
    );
    vi.setSystemTime(T_BASE + 1_000);
    await deleteBookmark('404:1', dbB);
    vi.setSystemTime(T_BASE + 5_000);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 404,
        postNumber: 1,
        url: 'https://linux.do/t/topic/404/1',
        title: '重建新代',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbB,
    );

    const validEncodedStruct = await encodeSnapshotStructure(
      [{ type: 'paragraph', text: '正常段落' }],
      compressText,
    );
    expect(validEncodedStruct.ok).toBe(true);

    const mixedBundle: SnapshotSyncBundle = {
      version: 1,
      exportedAt: T_BASE + 10_000,
      digest: 'mixed-test',
      snapshots: [
        // 合法活项 + 损坏附加结构 → 保留正文并标记降级
        {
          bookmarkId: '401:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('401 合法 Markdown 正文'))),
          rawCharCount: 16,
          capturedAt: T_BASE + 6_000,
          hasComplexStructure: true,
          structureGzipBase64: bytesToBase64(new Uint8Array([0x00, 0x01, 0x02])),
        },
        // 回收站项
        {
          bookmarkId: '402:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('不应写入回收站'))),
          rawCharCount: 7,
          capturedAt: T_BASE + 6_000,
        },
        // 墓碑项
        {
          bookmarkId: '403:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('不应写入墓碑'))),
          rawCharCount: 6,
          capturedAt: T_BASE + 6_000,
        },
        // 旧代快照（capturedAt <= purgedBefore）
        {
          bookmarkId: '404:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('旧代污染正文'))),
          rawCharCount: 6,
          capturedAt: T_BASE + 500,
        },
        // 孤儿快照
        {
          bookmarkId: '499:1',
          gzipBase64: bytesToBase64(new Uint8Array(gzipSync('孤儿快照正文'))),
          rawCharCount: 6,
          capturedAt: T_BASE + 6_000,
        },
        // 坏 base64
        {
          bookmarkId: '401:1',
          gzipBase64: '!!!invalid-base64!!!',
          rawCharCount: 10,
          capturedAt: T_BASE + 9_000,
        },
      ],
    };

    const res = await mergeSnapshotSyncBundle(mixedBundle, dbB);
    expect(res).toEqual({ imported: 1, updated: 0, skipped: 5 });

    expect(await getSnapshotMarkdown('401:1', dbB)).toBe('401 合法 Markdown 正文');
    const snap401 = await dbB.snapshots.get('401:1');
    expect(snap401?.structureDegraded).toBe(true);
    expect(snap401?.structureCompressed).toBeUndefined();

    expect(await dbB.snapshots.get('402:1')).toBeUndefined();
    expect(await dbB.snapshots.get('403:1')).toBeUndefined();
    expect(await dbB.snapshots.get('404:1')).toBeUndefined();
    expect(await dbB.snapshots.get('499:1')).toBeUndefined();

    // 非法包版本抛出明确错误
    await expect(
      mergeSnapshotSyncBundle(
        { version: 2 as unknown as 1, exportedAt: T_BASE, digest: 'x', snapshots: [] },
        dbB,
      ),
    ).rejects.toThrow('不支持的快照同步包版本');
  });
});
