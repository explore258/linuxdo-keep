import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { createVaultDb, ensureDefaultFolders, type VaultDatabase } from '@/core/db';
import { compressText } from '@/core/db/compression';
import {
  clearAllSnapshots,
  clearSnapshotHistory,
  deleteBookmark,
  emptyTrash,
  getSnapshotContent,
  getSnapshotHistory,
  getSnapshotMarkdown,
  permanentlyDeleteBookmarksBatch,
  purgeExpiredTrash,
  restoreBookmark,
  saveBackfilledSnapshot,
  softDeleteBookmark,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  encodeSnapshotStructure,
  SNAPSHOT_LIMITS,
  validateStructuredBlocks,
} from '@/core/db/snapshot-codec';
import { parsePostContent } from '@/core/discourse/markdown';
import {
  buildSanitizedBackupPayload,
  bytesToBase64,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';

const SYNTH_ORIGIN = 'https://forum.example.invalid';

const SIMPLE_HTML = `
  <p>普通短文样本：不包含复杂合并单元格。</p>
  <table>
    <thead><tr><th>名称</th><th>优点</th><th>缺点</th></tr></thead>
    <tbody>
      <tr><td>工具甲</td><td>轻量</td><td>功能简</td></tr>
      <tr><td>工具乙</td><td>稳定</td><td>偏重</td></tr>
    </tbody>
  </table>
`;

const COMPLEX_HTML = `
  <p>复杂表格样本：含表注、行列合并与多段单元格。</p>
  <table>
    <caption>合成能力矩阵表</caption>
    <thead>
      <tr><th align="left">项</th><th align="center">规则</th><th align="right">备注</th></tr>
    </thead>
    <tbody>
      <tr><td rowspan="2">分组甲</td><td colspan="2">跨两列说明</td></tr>
      <tr><td><p>第一段</p><p>第二段</p></td><td>对齐正常</td></tr>
    </tbody>
  </table>
`;

const openDbs: VaultDatabase[] = [];
const dbNames: string[] = [];

function nextDbName(prefix: string): string {
  const name = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  dbNames.push(name);
  return name;
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!;
    db.close();
  }
  while (dbNames.length > 0) {
    const name = dbNames.pop()!;
    await Dexie.delete(name);
  }
});

describe('v1.6.0 阶段 3 冷存储结构化、旧库兼容、备份隔离与性能基线 (A09–A11)', () => {
  it('A09：v1.5.0（Dexie v4）旧库平滑升级到 v6，不改写旧记录、不丢快照且损坏结构自动降级回退 Markdown', async () => {
    const dbName = nextDbName('dokeep_v4_legacy');
    const legacyMd = '# 旧版正文\n\n这是 v1.5.0 遗留的纯 Markdown 快照，检索关键词：遗留稳态。';
    const legacyCompressed = await compressText(legacyMd);
    const now = Date.now() - 86_400_000;

    // 1. 构造真实 Dexie v4 旧库（无 snapshotHistory 表，无结构字段）
    const v4 = new Dexie(dbName);
    v4.version(1).stores({
      bookmarks:
        'id, topicId, folderId, *tags, aiStatus, readStatus, aliveStatus, createdAt, updatedAt',
      snapshots: 'bookmarkId, capturedAt',
      folders: 'id, &name, order',
      aiQueue: '++id, &bookmarkId, status, updatedAt',
    });
    v4.version(2).stores({
      bookmarks:
        'id, topicId, folderId, *tags, aiStatus, readStatus, aliveStatus, createdAt, updatedAt',
      snapshots: 'bookmarkId, capturedAt',
      folders: 'id, &name, order',
      aiQueue: '++id, &bookmarkId, status, updatedAt',
    });
    v4.version(3).stores({
      nativeTasks: 'key',
      nativePages: 'id, task',
      nativeIgnored: 'id',
    });
    v4.version(4).stores({
      tombstones: 'id, kind, targetId, deletedAt',
      mergeConflicts: 'id, entityType, entityId, [entityType+entityId], field, status, updatedAt',
    });
    await v4.open();
    await v4.table('folders').put({ id: 'inbox', name: '待整理', order: 0, createdAt: now });
    await v4.table('bookmarks').bulkPut([
      {
        id: '101:1',
        topicId: 101,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/old/101`,
        title: '旧库已读主楼',
        author: 'legacy_a',
        discourseCategory: '常规',
        discourseTags: ['旧标签'],
        folderId: 'inbox',
        tags: [],
        summary: '摘要 A',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'done',
        readStatus: 'read',
        aliveStatus: 'alive',
        hasSnapshot: true,
        snapshotSizeBytes: legacyCompressed.byteLength,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: '101:5',
        topicId: 101,
        postNumber: 5,
        url: `${SYNTH_ORIGIN}/t/old/101/5`,
        title: '旧库未读回复（已失效）',
        author: 'legacy_b',
        discourseCategory: '常规',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        readStatus: 'unread',
        aliveStatus: 'deleted',
        hasSnapshot: true,
        snapshotSizeBytes: legacyCompressed.byteLength,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: '102:1',
        topicId: 102,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/old/102`,
        title: '旧库回收站记录',
        author: 'legacy_c',
        discourseCategory: '常规',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        readStatus: 'unread',
        aliveStatus: 'alive',
        deletedAt: now + 1000,
        hasSnapshot: true,
        snapshotSizeBytes: legacyCompressed.byteLength,
        createdAt: now,
        updatedAt: now + 1000,
      },
    ]);
    await v4.table('snapshots').bulkPut([
      {
        bookmarkId: '101:1',
        format: 'md-gzip',
        compressed: legacyCompressed,
        rawCharCount: legacyMd.length,
        capturedAt: now,
      },
      {
        bookmarkId: '101:5',
        format: 'md-gzip',
        compressed: legacyCompressed,
        rawCharCount: legacyMd.length,
        capturedAt: now,
      },
      {
        bookmarkId: '102:1',
        format: 'md-gzip',
        compressed: legacyCompressed,
        rawCharCount: legacyMd.length,
        capturedAt: now,
      },
    ]);
    v4.close();

    // 2. 用 v7 打开旧库，核对旧数据完整且无隐式清理授权
    const db = createVaultDb(dbName);
    openDbs.push(db);
    await db.open();
    expect(db.verno).toBe(8);
    expect(await db.mediaAssets.count()).toBe(0);
    expect(await db.bookmarkMedia.count()).toBe(0);
    expect(await db.nativeCleanupGrant.count()).toBe(0);
    expect(await db.nativeCleanupQueue.count()).toBe(0);
    expect(await db.snapshotHistory.count()).toBe(0);
    expect(await db.aiReviewBatches.count()).toBe(0);

    const b1 = await db.bookmarks.get('101:1');
    const b2 = await db.bookmarks.get('101:5');
    const b3 = await db.bookmarks.get('102:1');
    expect(b1?.readStatus).toBe('read');
    expect(b1?.folderId).toBe('inbox');
    expect(b2?.aliveStatus).toBe('deleted');
    expect(b3?.deletedAt).toBe(now + 1000);

    const content = await getSnapshotContent('101:1', db);
    expect(content?.markdown).toBe(legacyMd);
    expect(content?.structuredBlocks).toBeUndefined();
    expect(content?.structureDegraded).toBeUndefined();
    expect(await getSnapshotMarkdown('101:5', db)).toBe(legacyMd);

    // 3. 模拟损坏附加结构时自动回退可读 Markdown 并标记 structureDegraded
    await db.snapshots.update('101:1', {
      structureCompressed: new Uint8Array([1, 2, 3, 4]),
      hasComplexStructure: true,
      structureVersion: 1,
    });
    const degraded = await getSnapshotContent('101:1', db);
    expect(degraded?.markdown).toBe(legacyMd);
    expect(degraded?.structuredBlocks).toBeUndefined();
    expect(degraded?.structureDegraded).toBe(true);

    // 4. 正常 v4 形态超 1 MiB 长文（~1,174,500 字节，无 parserVersion/structure/revision）仍必须完整可读，不因新写限额隐藏旧内容
    const legacyLongMd = `${'旧版长文段落内容ABCDE12345。'.repeat(32_000)}`;
    const legacyLongBytes = new TextEncoder().encode(legacyLongMd).byteLength;
    expect(legacyLongBytes).toBeGreaterThan(1_048_576);
    const legacyLongGz = await compressText(legacyLongMd);
    await db.bookmarks.put({
      ...b1!,
      id: '103:1',
      topicId: 103,
      postNumber: 1,
      title: '旧库超1MB长文',
      hasSnapshot: true,
      snapshotSizeBytes: legacyLongGz.byteLength,
    });
    await db.snapshots.put({
      bookmarkId: '103:1',
      format: 'md-gzip',
      compressed: legacyLongGz,
      rawCharCount: legacyLongMd.length,
      capturedAt: now,
    });
    const longViaLegacy = await getSnapshotMarkdown('103:1', db);
    const longViaNew = await getSnapshotContent('103:1', db);
    expect(longViaLegacy).toBe(legacyLongMd);
    expect(longViaNew?.markdown).toBe(legacyLongMd);
    expect(longViaNew?.legacyReadCompat).toBe(true);

    // 5. 同帖相邻楼层故障隔离：一个彻底损坏的快照抛出明确读取错误，不影响相邻正常楼层读取
    await db.bookmarks.put({
      ...b1!,
      id: '103:2',
      topicId: 103,
      postNumber: 2,
      title: '损坏楼层 #2',
      hasSnapshot: true,
      snapshotSizeBytes: 4,
    });
    await db.snapshots.put({
      bookmarkId: '103:2',
      format: 'md-gzip',
      compressed: new Uint8Array([0xff, 0x00, 0xfe, 0x01]),
      rawCharCount: 10,
      capturedAt: now,
    });
    await expect(getSnapshotContent('103:2', db)).rejects.toThrow();
    expect((await getSnapshotContent('103:1', db))?.markdown).toBe(legacyLongMd);
  });

  it('A11：主动写入复杂结构超限时保护性保留旧快照、旧结构与历史，并显式返回跳过原因', async () => {
    const db = createVaultDb(nextDbName('dokeep_s3_protect'));
    openDbs.push(db);
    await ensureDefaultFolders(db);

    const goodParsed = parsePostContent(COMPLEX_HTML, SYNTH_ORIGIN);
    expect(goodParsed.ok && goodParsed.hasComplexStructure).toBe(true);

    const initial = await upsertBookmarkWithSnapshot(
      {
        topicId: 501,
        postNumber: 11,
        url: `${SYNTH_ORIGIN}/t/p/501/11`,
        title: '已有完整复杂结构收藏',
        author: 'demo',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: goodParsed.markdown,
        snapshotStructure: {
          blocks: goodParsed.blocks,
          hasComplexStructure: true,
          parserVersion: goodParsed.parserVersion,
        },
      },
      db,
    );
    expect(initial.snapshotSkippedReason).toBeUndefined();

    // 放入一份本机历史用于确认未被误删/改动
    await db.snapshotHistory.put({
      bookmarkId: '501:11',
      format: 'md-gzip',
      compressed: await compressText('既有本机历史'),
      rawCharCount: 6,
      capturedAt: Date.now() - 10_000,
      archivedAt: Date.now(),
    });

    // 构造合法但单单元格 > 65,536 字符的复杂合并表（Markdown 本身仍低于 1 MiB）
    const hugeCell = '超'.repeat(70_000);
    const hugeMd = `| 列 |\n|---|\n| ${hugeCell} |`;
    expect(new TextEncoder().encode(hugeMd).byteLength).toBeLessThan(
      SNAPSHOT_LIMITS.maxMarkdownBytes,
    );

    const protectedRes = await upsertBookmarkWithSnapshot(
      {
        topicId: 501,
        postNumber: 11,
        url: `${SYNTH_ORIGIN}/t/p/501/11`,
        title: '已有完整复杂结构收藏（元数据更新）',
        author: 'demo',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: hugeMd,
        snapshotStructure: {
          blocks: [
            {
              type: 'table',
              hasComplexStructure: true,
              headers: [{ text: '列' }],
              rows: [[{ text: hugeCell, colspan: 2 }]],
            },
          ],
          hasComplexStructure: true,
          parserVersion: goodParsed.parserVersion,
        },
      },
      db,
    );

    expect(protectedRes.snapshotSkippedReason).toBe('structure-string-limit');
    expect(protectedRes.snapshotSkippedDetail).toContain('已保留原版本');

    const preserved = await getSnapshotContent('501:11', db);
    expect(preserved?.markdown).toBe(goodParsed.markdown);
    expect(
      preserved?.structuredBlocks?.some(
        (b) => b.type === 'table' && b.caption === '合成能力矩阵表',
      ),
    ).toBe(true);
    expect(preserved?.structureDegraded).toBeUndefined();
    expect(await getSnapshotHistory('501:11', db)).toBeDefined();

    // 初次保存遇到复杂结构超限时：保留收藏元数据且 hasSnapshot === false，明确提示待补抓
    const firstSaveOversized = await upsertBookmarkWithSnapshot(
      {
        topicId: 502,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/p/502`,
        title: '初次保存结构超限',
        author: 'demo',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: hugeMd,
        snapshotStructure: {
          blocks: [
            {
              type: 'table',
              hasComplexStructure: true,
              headers: [{ text: '列' }],
              rows: [[{ text: hugeCell, colspan: 2 }]],
            },
          ],
          hasComplexStructure: true,
          parserVersion: goodParsed.parserVersion,
        },
      },
      db,
    );
    expect(firstSaveOversized.snapshotSkippedReason).toBe('structure-string-limit');
    expect(firstSaveOversized.bookmark.hasSnapshot).toBe(false);
    expect(firstSaveOversized.bookmark.title).toBe('初次保存结构超限');
    expect(await db.snapshots.get('502:1')).toBeUndefined();
  });

  it('A10：普通快照不重复存结构、复杂结构备份往返完整、轻量/云同步隔离、旧备份不覆盖且防复活', async () => {
    const srcDb = createVaultDb(nextDbName('dokeep_s3_src'));
    const dstDb = createVaultDb(nextDbName('dokeep_s3_dst'));
    openDbs.push(srcDb, dstDb);
    await ensureDefaultFolders(srcDb);
    await ensureDefaultFolders(dstDb);

    const simpleParsed = parsePostContent(SIMPLE_HTML, SYNTH_ORIGIN);
    const complexParsed = parsePostContent(COMPLEX_HTML, SYNTH_ORIGIN);
    expect(simpleParsed.ok && !simpleParsed.hasComplexStructure).toBe(true);
    expect(complexParsed.ok && complexParsed.hasComplexStructure).toBe(true);

    // 保存普通快照（不应写入 structureCompressed）
    await upsertBookmarkWithSnapshot(
      {
        topicId: 201,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/s/201`,
        title: '普通表格楼层',
        author: 'demo_user',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: simpleParsed.markdown,
        snapshotStructure: {
          blocks: simpleParsed.blocks,
          hasComplexStructure: simpleParsed.hasComplexStructure,
          parserVersion: simpleParsed.parserVersion,
        },
      },
      srcDb,
    );
    const simpleSnapRow = await srcDb.snapshots.get('201:1');
    expect(simpleSnapRow?.structureCompressed).toBeUndefined();
    expect(simpleSnapRow?.hasComplexStructure).toBeUndefined();

    // 同帖 #11 保存复杂合并表格（仅绑定 201:11）
    await upsertBookmarkWithSnapshot(
      {
        topicId: 201,
        postNumber: 11,
        url: `${SYNTH_ORIGIN}/t/s/201/11`,
        title: '复杂表格楼层',
        author: 'demo_user',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: complexParsed.markdown,
        snapshotStructure: {
          blocks: complexParsed.blocks,
          hasComplexStructure: complexParsed.hasComplexStructure,
          parserVersion: complexParsed.parserVersion,
        },
      },
      srcDb,
    );
    const complexSnapRow = await srcDb.snapshots.get('201:11');
    expect(complexSnapRow?.structureCompressed?.byteLength).toBeGreaterThan(0);
    expect(complexSnapRow?.hasComplexStructure).toBe(true);

    // 验证多楼层结构隔离
    const c1 = await getSnapshotContent('201:1', srcDb);
    const c11 = await getSnapshotContent('201:11', srcDb);
    expect(c1?.structuredBlocks).toBeUndefined();
    expect(
      c11?.structuredBlocks?.some((b) => b.type === 'table' && b.caption === '合成能力矩阵表'),
    ).toBe(true);

    // 模拟本机存在一条上一版历史（必须被排除在完整备份、轻量导出和云同步之外）
    await srcDb.snapshotHistory.put({
      bookmarkId: '201:11',
      format: 'md-gzip',
      compressed: await compressText('本机上一版历史内容'),
      rawCharCount: 9,
      capturedAt: Date.now() - 60_000,
      archivedAt: Date.now(),
    });

    // 1. 轻量导出 / 云同步不含正文、结构和历史
    const lightPayload = await buildSanitizedBackupPayload({
      db: srcDb,
      includeSnapshots: false,
    });
    expect(lightPayload.snapshots).toBeUndefined();
    expect(JSON.stringify(lightPayload)).not.toContain('structureGzipBase64');
    expect(JSON.stringify(lightPayload)).not.toContain('本机上一版历史内容');

    // 2. 完整 JSON 备份仍保持 version: 1 供旧工具读取 md-gzip，且携带必要结构但不含本机历史
    const fullPayload = await buildSanitizedBackupPayload({
      db: srcDb,
      includeSnapshots: true,
    });
    expect(fullPayload.version).toBe(1);
    expect(fullPayload.snapshots).toHaveLength(2);
    const s11Export = fullPayload.snapshots!.find((s) => s.bookmarkId === '201:11')!;
    expect(s11Export.gzipBase64.length).toBeGreaterThan(0);
    expect(s11Export.structureGzipBase64?.length).toBeGreaterThan(0);
    expect(JSON.stringify(fullPayload)).not.toContain('本机上一版历史内容');

    // 3. 重导至新库后完整还原复杂结构，且不带本机历史
    await mergeBackupPayload(fullPayload, dstDb);
    const restored11 = await getSnapshotContent('201:11', dstDb);
    expect(restored11?.markdown).toBe(complexParsed.markdown);
    expect(
      restored11?.structuredBlocks?.some(
        (b) => b.type === 'table' && b.caption === '合成能力矩阵表',
      ),
    ).toBe(true);
    expect(await getSnapshotHistory('201:11', dstDb)).toBeUndefined();

    // 4. 旧备份（无结构、较早 capturedAt）不能覆盖较新的本地快照
    const olderMd = '# 旧版本快照';
    const olderPayload: VaultBackupPayload = {
      version: 1,
      exportedAt: Date.now() - 10_000,
      folders: fullPayload.folders,
      bookmarks: fullPayload.bookmarks,
      snapshots: [
        {
          bookmarkId: '201:11',
          gzipBase64: bytesToBase64(await compressText(olderMd)),
          rawCharCount: olderMd.length,
          capturedAt: s11Export.capturedAt - 100_000,
        },
      ],
    };
    await mergeBackupPayload(olderPayload, dstDb);
    expect((await getSnapshotContent('201:11', dstDb))?.markdown).toBe(complexParsed.markdown);

    // 5. 软删除与恢复保留快照与本机历史
    await softDeleteBookmark('201:11', srcDb);
    expect(await srcDb.snapshots.get('201:11')).toBeDefined();
    expect(await getSnapshotHistory('201:11', srcDb)).toBeDefined();
    await restoreBookmark('201:11', srcDb);
    expect(await srcDb.snapshots.get('201:11')).toBeDefined();
    expect(await getSnapshotHistory('201:11', srcDb)).toBeDefined();

    // 6. 永久删除同步清理冷快照与本机历史，且旧备份无法复活
    await deleteBookmark('201:11', srcDb);
    expect(await srcDb.snapshots.get('201:11')).toBeUndefined();
    expect(await getSnapshotHistory('201:11', srcDb)).toBeUndefined();
    await mergeBackupPayload(fullPayload, srcDb);
    expect(await srcDb.bookmarks.get('201:11')).toBeUndefined();
    expect(await srcDb.snapshots.get('201:11')).toBeUndefined();

    // 7. 验证清空回收站、批量永久删除、过期清理、清空全部快照均级联清理 snapshotHistory
    const helperAdd = async (topicId: number) => {
      await upsertBookmarkWithSnapshot(
        {
          topicId,
          postNumber: 1,
          url: `${SYNTH_ORIGIN}/t/s/${topicId}`,
          title: `清理测试 ${topicId}`,
          author: 'demo',
          discourseCategory: '常规',
          discourseTags: [],
          snapshotMarkdown: '正文',
        },
        dstDb,
      );
      await dstDb.snapshotHistory.put({
        bookmarkId: `${topicId}:1`,
        format: 'md-gzip',
        compressed: await compressText('历史'),
        rawCharCount: 2,
        capturedAt: Date.now() - 1000,
        archivedAt: Date.now(),
      });
    };
    await helperAdd(301);
    await helperAdd(302);
    await helperAdd(303);
    await helperAdd(304);

    await permanentlyDeleteBookmarksBatch(['301:1'], dstDb);
    expect(await getSnapshotHistory('301:1', dstDb)).toBeUndefined();

    await softDeleteBookmark('302:1', dstDb);
    await emptyTrash(dstDb);
    expect(await getSnapshotHistory('302:1', dstDb)).toBeUndefined();

    await softDeleteBookmark('303:1', dstDb);
    await dstDb.bookmarks.update('303:1', { deletedAt: Date.now() - 40 * 86_400_000 });
    await purgeExpiredTrash(30, dstDb);
    expect(await getSnapshotHistory('303:1', dstDb)).toBeUndefined();

    await clearSnapshotHistory('304:1', dstDb);
    expect(await getSnapshotHistory('304:1', dstDb)).toBeUndefined();

    await clearAllSnapshots(dstDb);
    expect(await dstDb.snapshots.count()).toBe(0);
    expect(await dstDb.snapshotHistory.count()).toBe(0);

    // 8. 完整备份声明有必要结构但附加部分损坏/缺失/版本不可读时：不保存坏字节、保留有效 Markdown、阅读返回明确降级状态；合法旧纯 Markdown 不误标损坏
    const corruptStructPayload: VaultBackupPayload = {
      version: 1,
      exportedAt: Date.now() + 20_000,
      folders: fullPayload.folders,
      bookmarks: fullPayload.bookmarks,
      snapshots: [
        {
          bookmarkId: '201:11',
          gzipBase64: bytesToBase64(await compressText('# 降级可读正文')),
          rawCharCount: 8,
          capturedAt: Date.now() + 20_000,
          hasComplexStructure: true,
          structureGzipBase64: '!!!corrupt-structure!!!',
        },
        {
          bookmarkId: '201:1',
          gzipBase64: bytesToBase64(await compressText('# 纯旧格式正文')),
          rawCharCount: 8,
          capturedAt: Date.now() + 20_000,
        },
      ],
    };
    const degradedDb = createVaultDb(nextDbName('dokeep_s3_degraded'));
    openDbs.push(degradedDb);
    await ensureDefaultFolders(degradedDb);
    await mergeBackupPayload(corruptStructPayload, degradedDb);

    const rawDegradedRow = await degradedDb.snapshots.get('201:11');
    expect(rawDegradedRow?.structureCompressed).toBeUndefined();
    expect(rawDegradedRow?.structureDegraded).toBe(true);
    const readDegraded = await getSnapshotContent('201:11', degradedDb);
    expect(readDegraded?.markdown).toBe('# 降级可读正文');
    expect(readDegraded?.structureDegraded).toBe(true);
    expect(readDegraded?.degradeReason).toContain('附加结构');

    const rawPlainOldRow = await degradedDb.snapshots.get('201:1');
    expect(rawPlainOldRow?.structureDegraded).toBeUndefined();
    const readPlainOld = await getSnapshotContent('201:1', degradedDb);
    expect(readPlainOld?.markdown).toBe('# 纯旧格式正文');
    expect(readPlainOld?.structureDegraded).toBeUndefined();

    // 9. 补抓路径写入复杂结构，且不覆盖已有快照
    await dstDb.bookmarks.put({
      ...(await dstDb.bookmarks.get('201:1'))!,
      id: '401:11',
      topicId: 401,
      postNumber: 11,
      hasSnapshot: false,
      snapshotSizeBytes: 0,
    });
    const bf = await saveBackfilledSnapshot(
      '401:11',
      complexParsed.markdown,
      {
        snapshotStructure: {
          blocks: complexParsed.blocks,
          hasComplexStructure: true,
          parserVersion: complexParsed.parserVersion,
        },
      },
      dstDb,
    );
    expect(bf?.snapshotBytes).toBeGreaterThan(0);
    expect(
      (await getSnapshotContent('401:11', dstDb))?.structuredBlocks?.some(
        (b) => b.type === 'table' && b.caption === '合成能力矩阵表',
      ),
    ).toBe(true);
  });

  it('A11：安全白名单、危险 URL 拒绝、各层大小上限与 100 份混合样本空间/耗时基线', async () => {
    // 1. 正向校验拒绝危险协议与超深结构
    expect(
      validateStructuredBlocks([{ type: 'image', src: 'javascript:alert(1)', alt: 'bad' }]),
    ).toMatchObject({ ok: false, reason: 'invalid-url' });
    expect(
      validateStructuredBlocks([{ type: 'onebox', url: 'data:text/html,<script>', title: 'bad' }]),
    ).toMatchObject({ ok: false, reason: 'invalid-url' });

    let deep: unknown = { type: 'paragraph', text: 'leaf' };
    for (let i = 0; i < 20; i++) {
      deep = { type: 'quote', blocks: [deep] };
    }
    expect(validateStructuredBlocks([deep])).toMatchObject({ ok: false, reason: 'depth-limit' });

    // 2. 流式解压上限保护（防止 gzip 炸弹）
    const oversizedText = 'A'.repeat(20_000);
    const oversizedGzip = await compressText(oversizedText);
    await expect(decompressTextWithLimit(oversizedGzip, 1_024)).rejects.toThrow(/超出上限/);

    // 3. 100 份混合样本（短文、图注长文、普通三列表、复杂合并表）测量
    const benchDb = createVaultDb(nextDbName('dokeep_s3_bench'));
    openDbs.push(benchDb);
    await ensureDefaultFolders(benchDb);

    let totalRawMdBytes = 0;
    let totalMdGzipBytes = 0;
    let totalStructGzipBytes = 0;
    let complexCount = 0;
    const enc = new TextEncoder();

    for (let i = 0; i < 100; i++) {
      const mod = i % 4;
      const html =
        mod === 0
          ? `<p>短文样本 #${i}：记录常用命令与配置要点。</p>`
          : mod === 1
            ? `<p>${'长文图注样本段落内容，用于对比压缩比例与读取耗时。'.repeat(30)}</p><figure><img src="${SYNTH_ORIGIN}/pic/${i}.png" alt="图 ${i}" /><figcaption>图注 ${i}</figcaption></figure>`
            : mod === 2
              ? SIMPLE_HTML
              : COMPLEX_HTML;
      const parsed = parsePostContent(html, SYNTH_ORIGIN);
      expect(parsed.ok).toBe(true);

      await upsertBookmarkWithSnapshot(
        {
          topicId: 1000 + i,
          postNumber: 1,
          url: `${SYNTH_ORIGIN}/t/bench/${1000 + i}`,
          title: `合成基准样本 #${i}`,
          author: `author_${i % 5}`,
          discourseCategory: '基准',
          discourseTags: ['合成'],
          snapshotMarkdown: parsed.markdown,
          snapshotStructure: {
            blocks: parsed.blocks,
            hasComplexStructure: parsed.hasComplexStructure,
            parserVersion: parsed.parserVersion,
          },
        },
        benchDb,
      );

      totalRawMdBytes += enc.encode(parsed.markdown).byteLength;
      const row = await benchDb.snapshots.get(`${1000 + i}:1`);
      totalMdGzipBytes += row?.compressed.byteLength ?? 0;
      if (row?.structureCompressed) {
        totalStructGzipBytes += row.structureCompressed.byteLength;
        complexCount++;
      }
    }

    // 列表读取不解压正文（仅读 bookmarks 热表）
    const tListStart = performance.now();
    const list = await benchDb.bookmarks.orderBy('createdAt').reverse().toArray();
    const listMs = performance.now() - tListStart;
    expect(list).toHaveLength(100);

    // 打开 1 份复杂表正文耗时
    const tOpenStart = performance.now();
    const opened = await getSnapshotContent('1003:1', benchDb);
    const openMs = performance.now() - tOpenStart;
    expect(opened?.structuredBlocks?.some((b) => b.type === 'table')).toBe(true);

    // 确保普通样本不产生结构重复存储
    expect(complexCount).toBe(25);
    expect(totalMdGzipBytes).toBeLessThan(totalRawMdBytes);

    // 结构编码与解码往返
    const encoded = await encodeSnapshotStructure(opened!.structuredBlocks!, compressText);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) {
      const decoded = await decodeSnapshotStructure(encoded.compressed);
      expect(decoded.ok).toBe(true);
    }

    // 超限上限常量核对
    expect(SNAPSHOT_LIMITS.maxMarkdownBytes).toBe(1_048_576);
    expect(SNAPSHOT_LIMITS.maxStructureJsonBytes).toBe(524_288);

    console.info(
      JSON.stringify({
        stage3Bench100: {
          samples: 100,
          complexCount,
          totalRawMdBytes,
          totalMdGzipBytes,
          totalStructGzipBytes,
          compressionRatio: Number((totalMdGzipBytes / totalRawMdBytes).toFixed(3)),
          structureOverheadRatio: Number((totalStructGzipBytes / totalMdGzipBytes).toFixed(3)),
          listReadMs: Number(listMs.toFixed(2)),
          openComplexPostMs: Number(openMs.toFixed(2)),
        },
      }),
    );
  });
});
