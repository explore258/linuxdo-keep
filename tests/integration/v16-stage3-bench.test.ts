import os from 'node:os';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { createVaultDb, ensureDefaultFolders, type VaultDatabase } from '@/core/db';
import { compressText, decompressText } from '@/core/db/compression';
import { getSnapshotContent, upsertBookmarkWithSnapshot } from '@/core/db/repository';
import { parsePostContent } from '@/core/discourse/markdown';

const SYNTH_ORIGIN = 'https://forum.example.invalid';

const SIMPLE_TABLE_HTML = `
  <p>普通短文样本：不包含复杂合并单元格。</p>
  <table>
    <thead><tr><th>名称</th><th>优点</th><th>缺点</th></tr></thead>
    <tbody>
      <tr><td>工具甲</td><td>轻量</td><td>功能简</td></tr>
      <tr><td>工具乙</td><td>稳定</td><td>偏重</td></tr>
    </tbody>
  </table>
`;

const COMPLEX_TABLE_HTML = `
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

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function summarizeMs(values: number[]) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    medianMs: Number(median(values).toFixed(2)),
    meanMs: Number(mean.toFixed(2)),
    maxMs: Number(Math.max(...values).toFixed(2)),
  };
}

const openDbs: Array<{ close: () => void; name: string }> = [];

afterEach(async () => {
  while (openDbs.length > 0) {
    const item = openDbs.pop()!;
    item.close();
    await Dexie.delete(item.name);
  }
});

describe('v1.6.0 阶段 3 A11 同环境对照基准（v1.5.0 基线 vs v1.6.0 新版）', () => {
  it('100 份混合合成样本：5 轮重复测量列表读取与正文打开，输出空间与耗时对照', async () => {
    const v15Name = `dokeep_bench_v15_${Date.now()}`;
    const v16Name = `dokeep_bench_v16_${Date.now()}`;

    // 1. 构造隔离的 v1.5.0（Dexie v4，纯 md-gzip，无 structure/history）基线库
    const v15Db = new Dexie(v15Name);
    v15Db.version(1).stores({
      bookmarks:
        'id, topicId, folderId, *tags, aiStatus, readStatus, aliveStatus, createdAt, updatedAt',
      snapshots: 'bookmarkId, capturedAt',
      folders: 'id, &name, order',
      aiQueue: '++id, &bookmarkId, status, updatedAt',
    });
    v15Db.version(4).stores({
      tombstones: 'id, kind, targetId, deletedAt',
      mergeConflicts: 'id, entityType, entityId, [entityType+entityId], field, status, updatedAt',
    });
    await v15Db.open();
    openDbs.push({ close: () => v15Db.close(), name: v15Name });

    // 2. 构造隔离的 v1.6.0（Dexie v5）新版库
    const v16Db: VaultDatabase = createVaultDb(v16Name);
    await ensureDefaultFolders(v16Db);
    openDbs.push({ close: () => v16Db.close(), name: v16Name });

    const enc = new TextEncoder();
    const samples: Array<{
      id: string;
      topicId: number;
      kind: 'short' | 'long-caption' | 'simple-table' | 'complex-table';
      html: string;
    }> = [];

    for (let i = 0; i < 100; i++) {
      const mod = i % 4;
      const kind =
        mod === 0
          ? 'short'
          : mod === 1
            ? 'long-caption'
            : mod === 2
              ? 'simple-table'
              : 'complex-table';
      const html =
        kind === 'short'
          ? `<p>短文样本 #${i}：记录常用命令与配置要点。</p>`
          : kind === 'long-caption'
            ? `<p>${'长文图注样本段落内容，用于对比压缩比例与读取耗时。'.repeat(30)}</p><figure><img src="${SYNTH_ORIGIN}/pic/${i}.png" alt="图 ${i}" /><figcaption>图注 ${i}</figcaption></figure>`
            : kind === 'simple-table'
              ? SIMPLE_TABLE_HTML
              : COMPLEX_TABLE_HTML;
      samples.push({ id: `${2000 + i}:1`, topicId: 2000 + i, kind, html });
    }

    let totalRawMdBytes = 0;
    let v15MdGzipBytes = 0;
    let v16MdGzipBytes = 0;
    let v16StructGzipBytes = 0;
    let v16StructCount = 0;

    for (const s of samples) {
      const parsed = parsePostContent(s.html, SYNTH_ORIGIN);
      expect(parsed.ok).toBe(true);
      const mdBytes = enc.encode(parsed.markdown).byteLength;
      totalRawMdBytes += mdBytes;
      const gz = await compressText(parsed.markdown);
      v15MdGzipBytes += gz.byteLength;
      const now = Date.now();

      await v15Db.table('bookmarks').put({
        id: s.id,
        topicId: s.topicId,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/b/${s.topicId}`,
        title: `基准样本 ${s.id}`,
        author: 'bench_author',
        discourseCategory: '基准',
        discourseTags: ['合成'],
        folderId: 'inbox',
        tags: [],
        summary: '',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        readStatus: 'unread',
        aliveStatus: 'alive',
        hasSnapshot: true,
        snapshotSizeBytes: gz.byteLength,
        createdAt: now,
        updatedAt: now,
      });
      await v15Db.table('snapshots').put({
        bookmarkId: s.id,
        format: 'md-gzip',
        compressed: gz,
        rawCharCount: parsed.markdown.length,
        capturedAt: now,
      });

      await upsertBookmarkWithSnapshot(
        {
          topicId: s.topicId,
          postNumber: 1,
          url: `${SYNTH_ORIGIN}/t/b/${s.topicId}`,
          title: `基准样本 ${s.id}`,
          author: 'bench_author',
          discourseCategory: '基准',
          discourseTags: ['合成'],
          snapshotMarkdown: parsed.markdown,
          snapshotStructure: {
            blocks: parsed.blocks,
            hasComplexStructure: parsed.hasComplexStructure,
            parserVersion: parsed.parserVersion,
          },
        },
        v16Db,
      );
      const row = await v16Db.snapshots.get(s.id);
      v16MdGzipBytes += row?.compressed.byteLength ?? 0;
      if (row?.structureCompressed) {
        v16StructGzipBytes += row.structureCompressed.byteLength;
        v16StructCount++;
      }
    }

    // 预热 1 轮 + 正式 5 轮重复测量
    const ROUNDS = 5;
    const v15ListSamples: number[] = [];
    const v16ListSamples: number[] = [];
    const v15OpenComplexSamples: number[] = [];
    const v16OpenComplexSamples: number[] = [];
    const v16OpenLongSamples: number[] = [];
    const representativeComplexId = '2003:1';
    const representativeLongId = '2001:1';

    // warmup
    await v15Db.table('bookmarks').orderBy('createdAt').reverse().toArray();
    await v16Db.bookmarks.orderBy('createdAt').reverse().toArray();
    await decompressText((await v15Db.table('snapshots').get(representativeComplexId)).compressed);
    await getSnapshotContent(representativeComplexId, v16Db);

    for (let r = 0; r < ROUNDS; r++) {
      let t0 = performance.now();
      const l15 = await v15Db.table('bookmarks').orderBy('createdAt').reverse().toArray();
      v15ListSamples.push(performance.now() - t0);
      expect(l15).toHaveLength(100);

      t0 = performance.now();
      const l16 = await v16Db.bookmarks.orderBy('createdAt').reverse().toArray();
      v16ListSamples.push(performance.now() - t0);
      expect(l16).toHaveLength(100);

      t0 = performance.now();
      const s15 = await v15Db.table('snapshots').get(representativeComplexId);
      const md15 = await decompressText(s15.compressed);
      v15OpenComplexSamples.push(performance.now() - t0);
      expect(md15.length).toBeGreaterThan(0);

      t0 = performance.now();
      const c16 = await getSnapshotContent(representativeComplexId, v16Db);
      v16OpenComplexSamples.push(performance.now() - t0);
      expect(c16?.structuredBlocks?.some((b) => b.type === 'table')).toBe(true);

      t0 = performance.now();
      const l16Long = await getSnapshotContent(representativeLongId, v16Db);
      v16OpenLongSamples.push(performance.now() - t0);
      expect(l16Long?.markdown.length).toBeGreaterThan(0);
    }

    const report = {
      env: {
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        cpu: os.cpus()[0]?.model ?? 'unknown',
        storageBackend: 'fake-indexeddb (Vitest happy-dom)',
        rounds: ROUNDS,
        warmup: 1,
      },
      spaceBytes: {
        samples: 100,
        breakdown: { short: 25, longCaption: 25, simpleTable: 25, complexTable: 25 },
        totalRawMdBytes,
        v15MdGzipBytes,
        v16MdGzipBytes,
        v16StructGzipBytes,
        v16StructCount,
        v16TotalCurrentBytes: v16MdGzipBytes + v16StructGzipBytes,
        /** 假设全量 100 份均更新过 1 次后的本机历史空间测算（阶段 3 默认不主动创建历史） */
        projectedOneLocalHistoryPerItemBytes: v16MdGzipBytes + v16StructGzipBytes,
        actualLocalHistoryStoredCount: await v16Db.snapshotHistory.count(),
        compressionRatioVsRaw: Number((v16MdGzipBytes / totalRawMdBytes).toFixed(3)),
        structOverheadVsMdGzip: Number((v16StructGzipBytes / v16MdGzipBytes).toFixed(3)),
      },
      latency: {
        listReadNoDecompress: {
          v15: summarizeMs(v15ListSamples),
          v16: summarizeMs(v16ListSamples),
        },
        openComplexPost: {
          v15MdOnly: summarizeMs(v15OpenComplexSamples),
          v16MdPlusStructure: summarizeMs(v16OpenComplexSamples),
        },
        openLongCaptionPost: {
          v16MdOnly: summarizeMs(v16OpenLongSamples),
        },
      },
    };

    expect(v16StructCount).toBe(25);
    expect(report.spaceBytes.actualLocalHistoryStoredCount).toBe(0);
    console.info(JSON.stringify({ stage3BaselineComparison: report }));
  });
});
