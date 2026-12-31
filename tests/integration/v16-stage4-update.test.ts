import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { createVaultDb, ensureDefaultFolders, type VaultDatabase } from '@/core/db';
import { compressText } from '@/core/db/compression';
import {
  clearAllSnapshots,
  deleteBookmark,
  getSnapshotContent,
  getSnapshotHistory,
  softDeleteBookmark,
  updateBookmarkNote,
  updateBookmarkReadStatus,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import {
  applySnapshotUpdateCandidate,
  classifySnapshotDiff,
  computeContentFingerprint,
  restoreSnapshotFromHistory,
  type SnapshotUpdateCandidate,
} from '@/core/db/snapshot-update';
import { parsePostContent } from '@/core/discourse/markdown';
import {
  buildSanitizedBackupPayload,
  bytesToBase64,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';

const SYNTH_ORIGIN = 'https://forum.example.invalid';

const COMPLEX_HTML = `
  <p>标题说明</p>
  <table>
    <caption>更新后矩阵表</caption>
    <thead><tr><th>项目</th><th>规则</th></tr></thead>
    <tbody>
      <tr><td rowspan="2">组甲</td><td>一</td></tr>
      <tr><td>二</td></tr>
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
    openDbs.pop()!.close();
  }
  while (dbNames.length > 0) {
    await Dexie.delete(dbNames.pop()!);
  }
});

async function makeCandidate(
  db: VaultDatabase,
  bookmarkId: string,
  newMd: string,
  opts?: {
    hasComplexStructure?: boolean;
    structuredBlocks?: SnapshotUpdateCandidate['structuredBlocks'];
    editedAt?: number;
  },
): Promise<SnapshotUpdateCandidate> {
  const bm = (await db.bookmarks.get(bookmarkId))!;
  const snap = await db.snapshots.get(bookmarkId);
  const oldContent = snap ? await getSnapshotContent(bookmarkId, db) : null;
  const oldMd = oldContent?.markdown ?? '';
  const oldHasStruct = Boolean(oldContent?.hasComplexStructure);
  const newHasStruct = Boolean(opts?.hasComplexStructure);
  const diff = classifySnapshotDiff({
    hasOldSnapshot: Boolean(snap),
    oldMarkdown: oldMd,
    oldHasComplexStructure: oldHasStruct,
    oldStructuredBlocks: oldContent?.structuredBlocks,
    newMarkdown: newMd,
    newHasComplexStructure: newHasStruct,
    newStructuredBlocks: opts?.structuredBlocks,
  });
  return {
    bookmarkId,
    topicId: bm.topicId,
    postNumber: bm.postNumber,
    expectedOrigin: new URL(bm.url).origin,
    expectedPostId: bm.discoursePostId,
    expectedBornAt: Math.max(bm.recreatedAt ?? 0, bm.createdAt ?? 0),
    expectedHasSnapshot: Boolean(snap),
    expectedSnapshotEpoch: bm.snapshotEpoch ?? 0,
    expectedRevision: snap?.revision ?? 0,
    expectedCapturedAt: snap?.capturedAt ?? 0,
    expectedCompressedBytes: snap?.compressed.byteLength ?? 0,
    expectedContentHash: computeContentFingerprint(
      oldMd,
      oldHasStruct,
      oldContent?.structuredBlocks,
    ),
    oldMarkdown: oldMd,
    oldHasComplexStructure: oldHasStruct,
    oldStructuredBlocks: oldContent?.structuredBlocks,
    markdown: newMd,
    structuredBlocks: opts?.structuredBlocks,
    hasComplexStructure: newHasStruct,
    parserVersion: 2,
    editedAt: opts?.editedAt,
    warnings: [],
    diffKind: diff.diffKind,
    addedLines: diff.addedLines,
    removedLines: diff.removedLines,
    diffLines: diff.diffLines,
    diffTruncated: diff.diffTruncated,
    checkedAt: Date.now(),
  };
}

describe('v1.6.0 阶段 4 单楼层更新、竞态保护与恢复上一版 (A12–A16)', () => {
  it('A12 & A13：无变化不写入、纯结构修复可识别、采用仅改目标楼层且保留全部元数据与 AI 状态', async () => {
    const db = createVaultDb(nextDbName('dokeep_s4_apply'));
    openDbs.push(db);
    await ensureDefaultFolders(db);

    const parsedComplex = parsePostContent(COMPLEX_HTML, SYNTH_ORIGIN);
    expect(parsedComplex.ok && parsedComplex.hasComplexStructure).toBe(true);

    // 写入同帖 #1 与 #11（#11 先只有纯 Markdown，无复杂结构）
    await upsertBookmarkWithSnapshot(
      {
        topicId: 601,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/s4/601`,
        title: '同帖主楼 #1',
        author: 'demo_a',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: '主楼 #1 固定正文',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 601,
        postNumber: 11,
        url: `${SYNTH_ORIGIN}/t/s4/601/11`,
        title: '目标楼层 #11',
        author: 'demo_b',
        discourseCategory: '常规',
        discourseTags: ['标签A'],
        folderId: 'guides',
        tags: ['个人标签'],
        summary: '既有 AI 摘要',
        note: '我的个人批注',
        readStatus: 'read',
        starred: true,
        aiStatus: 'done',
        snapshotMarkdown: parsedComplex.markdown,
        createdAt: 1_700_000_000_000,
      },
      db,
    );

    const snap1Before = await db.snapshots.get('601:1');
    const bm11Before = (await db.bookmarks.get('601:11'))!;

    // 1. 无变化候选：不写入新快照、不写入历史
    const unchanged = await makeCandidate(db, '601:11', parsedComplex.markdown);
    expect(unchanged.diffKind).toBe('unchanged');
    const unchangedRes = await applySnapshotUpdateCandidate(unchanged, db);
    expect(unchangedRes).toMatchObject({ ok: true, skippedUnchanged: true });
    expect(await getSnapshotHistory('601:11', db)).toBeUndefined();

    // 2. 纯结构修复（Markdown 文字相同，但还原了复杂合并表结构）：识别为 structure-repaired 并可采用
    const repaired = await makeCandidate(db, '601:11', parsedComplex.markdown, {
      hasComplexStructure: true,
      structuredBlocks: parsedComplex.blocks,
    });
    expect(repaired.diffKind).toBe('structure-repaired');
    const repairedRes = await applySnapshotUpdateCandidate(repaired, db);
    expect(repairedRes.ok).toBe(true);
    if (repairedRes.ok) {
      expect(repairedRes.revision).toBe(1);
      expect(repairedRes.hasHistory).toBe(true);
    }

    // 校验非目标楼层 #1 未变动
    expect((await db.snapshots.get('601:1'))?.capturedAt).toBe(snap1Before?.capturedAt);

    // 校验 #11 元数据全部保留、未排入 AI 队列
    const bm11After = (await db.bookmarks.get('601:11'))!;
    expect(bm11After.folderId).toBe('guides');
    expect(bm11After.tags).toEqual(['个人标签']);
    expect(bm11After.summary).toBe('既有 AI 摘要');
    expect(bm11After.note).toBe('我的个人批注');
    expect(bm11After.readStatus).toBe('read');
    expect(bm11After.starred).toBe(true);
    expect(bm11After.aiStatus).toBe('done');
    expect(bm11After.createdAt).toBe(bm11Before.createdAt);
    expect(await db.aiQueue.count()).toBe(0);

    const content11 = await getSnapshotContent('601:11', db);
    expect(
      content11?.structuredBlocks?.some((b) => b.type === 'table' && b.caption === '更新后矩阵表'),
    ).toBe(true);
  });

  it('A15：双窗口竞态拒绝旧候选、并行元数据编辑不冲突、删除/清空后旧候选无法复活', async () => {
    const db = createVaultDb(nextDbName('dokeep_s4_race'));
    openDbs.push(db);
    await ensureDefaultFolders(db);

    await upsertBookmarkWithSnapshot(
      {
        topicId: 602,
        postNumber: 11,
        url: `${SYNTH_ORIGIN}/t/s4/602/11`,
        title: '竞态测试 #11',
        author: 'demo',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: '初始版本正文 AAA',
      },
      db,
    );

    const candA = await makeCandidate(db, '602:11', '窗口 A 采用正文 BBB');
    const candB = await makeCandidate(db, '602:11', '窗口 B 竞争正文 CCC');

    // 并行编辑已读与批注不应阻止 candA 采用
    await updateBookmarkReadStatus('602:11', 'read', db);
    await updateBookmarkNote('602:11', '并行新批注', db);

    const resA = await applySnapshotUpdateCandidate(candA, db);
    expect(resA.ok).toBe(true);
    const resB = await applySnapshotUpdateCandidate(candB, db);
    expect(resB).toMatchObject({ ok: false, reason: 'conflict' });

    // 验证并行批注与已读状态仍保留
    const bm = (await db.bookmarks.get('602:11'))!;
    expect(bm.readStatus).toBe('read');
    expect(bm.note).toBe('并行新批注');
    expect((await getSnapshotContent('602:11', db))?.markdown).toBe('窗口 A 采用正文 BBB');

    // 保持快照不变，仅篡改源站或 discoursePostId：旧候选必须被身份校验拒绝
    const candBeforeOriginChange = await makeCandidate(db, '602:11', '源站变更后不应写入');
    await db.bookmarks.update('602:11', { url: 'https://other.example.invalid/t/s4/602/11' });
    expect(await applySnapshotUpdateCandidate(candBeforeOriginChange, db)).toMatchObject({
      ok: false,
      reason: 'identity-mismatch',
    });
    await db.bookmarks.update('602:11', { url: `${SYNTH_ORIGIN}/t/s4/602/11` });

    const candBeforePostIdChange = await makeCandidate(db, '602:11', 'postId变更后不应写入');
    await db.bookmarks.update('602:11', { discoursePostId: 99999 });
    expect(await applySnapshotUpdateCandidate(candBeforePostIdChange, db)).toMatchObject({
      ok: false,
      reason: 'identity-mismatch',
    });
    await db.bookmarks.update('602:11', { discoursePostId: undefined });

    // 打开新候选后软删除 → 无法落盘或复活
    const candAfterSoftDel = await makeCandidate(db, '602:11', '软删后不应落盘');
    await softDeleteBookmark('602:11', db);
    expect(await applySnapshotUpdateCandidate(candAfterSoftDel, db)).toMatchObject({
      ok: false,
      reason: 'deleted',
    });

    // 永久删除与清空快照后均拒绝旧候选
    await deleteBookmark('602:11', db);
    expect(await applySnapshotUpdateCandidate(candAfterSoftDel, db)).toMatchObject({
      ok: false,
      reason: 'deleted',
    });

    await upsertBookmarkWithSnapshot(
      {
        topicId: 603,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/s4/603`,
        title: '清空快照竞态测试',
        author: 'demo',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: '清空前正文',
      },
      db,
    );
    const candBeforeClear = await makeCandidate(db, '603:1', '清空后不应写入');
    await clearAllSnapshots(db);
    expect(await applySnapshotUpdateCandidate(candBeforeClear, db)).toMatchObject({
      ok: false,
      reason: 'conflict',
    });

    // A15：预览前目标原本无快照，之后另一窗口执行清空全部快照 → snapshotEpoch 递增，旧候选必须失效
    await upsertBookmarkWithSnapshot(
      {
        topicId: 605,
        postNumber: 1,
        url: `${SYNTH_ORIGIN}/t/s4/605`,
        title: '无快照清空代际测试',
        author: 'demo',
        discourseCategory: '常规',
        discourseTags: [],
      },
      db,
    );
    const candFromNoSnap = await makeCandidate(db, '605:1', '清空前生成的首次候选');
    await clearAllSnapshots(db);
    expect(await applySnapshotUpdateCandidate(candFromNoSnap, db)).toMatchObject({
      ok: false,
      reason: 'conflict',
    });

    // A14：绑定账号后若采用前账号已切换 → 拒绝旧候选
    const candWithAccount = {
      ...(await makeCandidate(db, '605:1', '账号切换后不应落盘')),
      expectedAccount: 'expected_demo',
    };
    expect(
      await applySnapshotUpdateCandidate(candWithAccount, db, { currentAccount: 'other_demo' }),
    ).toMatchObject({ ok: false, reason: 'identity-mismatch' });
  });

  it('A16：恢复上一版成为新保存事件且后续旧备份无法逆转恢复；完整再导出保留降级标记', async () => {
    const db = createVaultDb(nextDbName('dokeep_s4_restore'));
    openDbs.push(db);
    await ensureDefaultFolders(db);

    await upsertBookmarkWithSnapshot(
      {
        topicId: 604,
        postNumber: 11,
        url: `${SYNTH_ORIGIN}/t/s4/604/11`,
        title: '恢复测试 #11',
        author: 'demo',
        discourseCategory: '常规',
        discourseTags: [],
        snapshotMarkdown: '第一版原始正文',
      },
      db,
    );

    const candV2 = await makeCandidate(db, '604:11', '第二版更新正文');
    const applyRes = await applySnapshotUpdateCandidate(candV2, db);
    expect(applyRes.ok).toBe(true);
    const hist = (await getSnapshotHistory('604:11', db))!;
    expect(hist).toBeDefined();

    // 构造基于第二版的较旧备份包
    const backupV2 = await buildSanitizedBackupPayload({ db, includeSnapshots: true });
    const v2SnapCapturedAt = backupV2.snapshots![0]!.capturedAt;

    // 恢复回第一版
    const restoreRes = await restoreSnapshotFromHistory(
      '604:11',
      applyRes.ok ? applyRes.revision : 0,
      hist.archivedAt,
      db,
    );
    expect(restoreRes.ok).toBe(true);
    if (restoreRes.ok) {
      expect(restoreRes.revision).toBe(2);
      expect(restoreRes.capturedAt).toBeGreaterThan(v2SnapCapturedAt);
    }
    expect((await getSnapshotContent('604:11', db))?.markdown).toBe('第一版原始正文');

    // 再合并第二版旧备份：不得逆转恢复结果
    await mergeBackupPayload(backupV2, db);
    expect((await getSnapshotContent('604:11', db))?.markdown).toBe('第一版原始正文');

    // A16 损坏历史不可覆盖可读当前版（无效 gzip，无附加结构）
    const currentSnapNow = (await db.snapshots.get('604:11'))!;
    await db.snapshotHistory.put({
      bookmarkId: '604:11',
      format: 'md-gzip',
      compressed: new Uint8Array([0xff, 0x00, 0xfe, 0x01]),
      rawCharCount: 10,
      capturedAt: Date.now() - 5000,
      archivedAt: Date.now(),
    });
    const corruptHistNow = (await db.snapshotHistory.get('604:11'))!;
    const badRestore = await restoreSnapshotFromHistory(
      '604:11',
      currentSnapNow.revision ?? 0,
      corruptHistNow.archivedAt,
      db,
    );
    expect(badRestore).toMatchObject({ ok: false, reason: 'corrupt' });
    expect((await getSnapshotContent('604:11', db))?.markdown).toBe('第一版原始正文');

    // 阶段 3 小边缘：完整备份曾经降级的结构标记在完整再导出时保持可辨，轻量导出排除降级字段
    await db.snapshots.update('604:11', {
      structureDegraded: true,
      structureDegradeReason: '测试降级原因保留',
    });
    const fullReexport = await buildSanitizedBackupPayload({ db, includeSnapshots: true });
    expect(fullReexport.snapshots![0]).toMatchObject({
      structureDegraded: true,
      structureDegradeReason: '测试降级原因保留',
    });
    const lightReexport = await buildSanitizedBackupPayload({ db, includeSnapshots: false });
    expect(lightReexport.snapshots).toBeUndefined();
    expect(JSON.stringify(lightReexport)).not.toContain('structureDegraded');
    expect(JSON.stringify(lightReexport)).not.toContain('第二版更新正文');

    // 验证重导降级备份至新库仍保留降级标记
    const dstDb = createVaultDb(nextDbName('dokeep_s4_dst'));
    openDbs.push(dstDb);
    await ensureDefaultFolders(dstDb);
    const downgradedPayload: VaultBackupPayload = {
      ...fullReexport,
      snapshots: [
        {
          bookmarkId: '604:11',
          gzipBase64: bytesToBase64(await compressText('降级正文')),
          rawCharCount: 4,
          capturedAt: Date.now() + 50_000,
          structureDegraded: true,
          structureDegradeReason: '历史降级保留',
        },
      ],
    };
    await mergeBackupPayload(downgradedPayload, dstDb);
    expect(await getSnapshotContent('604:11', dstDb)).toMatchObject({
      markdown: '降级正文',
      structureDegraded: true,
      degradeReason: '历史降级保留',
    });
  });
});
