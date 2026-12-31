import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultDb, ensureDefaultFolders, type VaultDatabase } from '@/core/db';
import {
  applyAiSuggestionsBatch,
  applyAiSuggestionToBookmark,
  dismissAiSuggestionsBatch,
  dismissAiSuggestionsBatchDetailed,
  getSnapshotMarkdown,
  getSuggestionVersion,
  softDeleteBookmark,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import type { AiSuggestion, BookmarkRecord } from '@/types';

function makeSuggestion(
  folderName: string,
  confidence: number,
  overrides?: Partial<AiSuggestion>,
): AiSuggestion {
  return {
    folderName,
    isNewFolder: false,
    tags: ['效率', '工具'],
    summary: `${folderName} 的 AI 建议摘要`,
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [{ label: '参考链接', url: 'https://example.com/ref' }],
    confidence,
    ...overrides,
  };
}

async function seedT06Set(db: VaultDatabase) {
  await ensureDefaultFolders(db);
  const items: Array<{
    id: string;
    topicId: number;
    postNumber: number;
    title: string;
    sug: AiSuggestion;
    note?: string;
    readStatus?: 'unread' | 'read';
    starred?: boolean;
    tags?: string[];
  }> = [
    {
      id: '701:1',
      topicId: 701,
      postNumber: 1,
      title: 'A 主楼：Docker 部署指南',
      sug: makeSuggestion('教程攻略', 0.92, { tags: ['docker', 'Deploy'] }),
      note: 'A 的人工批注',
      readStatus: 'unread',
      starred: true,
      tags: ['Docker'],
    },
    {
      id: '701:3',
      topicId: 701,
      postNumber: 3,
      title: 'B 三楼：Docker 调优补充',
      sug: makeSuggestion('教程攻略', 0.96, { tags: ['调优', 'docker'] }),
      note: 'B 的人工批注',
      readStatus: 'unread',
    },
    {
      id: '702:1',
      topicId: 702,
      postNumber: 1,
      title: 'C：开源终端工具推荐',
      sug: makeSuggestion('开源工具', 0.78, { tags: ['终端'], contentType: 'tool' }),
      readStatus: 'read',
    },
    {
      id: '703:1',
      topicId: 703,
      postNumber: 1,
      title: 'D：API 中转实践总结',
      sug: makeSuggestion('AI 与模型', 0.85, { tags: ['API'], contentType: 'api' }),
      readStatus: 'unread',
    },
    {
      id: '704:1',
      topicId: 704,
      postNumber: 1,
      title: 'E：旅行随笔与日常记录',
      sug: makeSuggestion('随笔故事', 0.64, {
        isNewFolder: true,
        tags: ['生活'],
        contentType: 'discussion',
      }),
      note: 'E 的人工批注',
      readStatus: 'unread',
    },
    {
      id: '705:1',
      topicId: 705,
      postNumber: 1,
      title: 'F：精选资源合集',
      sug: makeSuggestion('资料资源', 0.89, { tags: ['资源'], contentType: 'resource' }),
      readStatus: 'unread',
    },
  ];

  const baseTs = Date.now() - 60_000;
  for (const [idx, item] of items.entries()) {
    await upsertBookmarkWithSnapshot(
      {
        topicId: item.topicId,
        postNumber: item.postNumber,
        url: `https://linux.do/t/topic/${item.topicId}/${item.postNumber}`,
        title: item.title,
        author: `user_${idx}`,
        discourseCategory: '开发调优',
        discourseTags: ['linuxdo'],
        snapshotMarkdown: `# ${item.title}\n\n原始离线正文快照内容，不可被审核改写。`,
        tags: item.tags ?? [],
        note: item.note,
        readStatus: item.readStatus,
        starred: item.starred,
        createdAt: baseTs + idx * 1000,
      },
      db,
    );
    await db.bookmarks.update(item.id, {
      aiStatus: 'review',
      aiSuggestion: item.sug,
      importedAt: baseTs - 5000 + idx * 100,
      postCreatedAt: baseTs - 86_400_000,
    });
  }

  // 对照记录：普通收藏、已删除、已忽略、无建议的 review
  await upsertBookmarkWithSnapshot(
    {
      topicId: 790,
      postNumber: 1,
      url: 'https://linux.do/t/topic/790/1',
      title: '普通已完成收藏',
      author: 'ctrl',
      discourseCategory: '开发调优',
      discourseTags: [],
      snapshotMarkdown: '普通正文',
      folderId: 'guides',
      aiStatus: 'done',
    },
    db,
  );
  await upsertBookmarkWithSnapshot(
    {
      topicId: 791,
      postNumber: 1,
      url: 'https://linux.do/t/topic/791/1',
      title: '已软删除但残存 review 状态',
      author: 'ctrl',
      discourseCategory: '开发调优',
      discourseTags: [],
      snapshotMarkdown: '删除正文',
    },
    db,
  );
  await db.bookmarks.update('791:1', {
    aiStatus: 'review',
    aiSuggestion: makeSuggestion('教程攻略', 0.9),
  });
  await softDeleteBookmark('791:1', db);

  await upsertBookmarkWithSnapshot(
    {
      topicId: 792,
      postNumber: 1,
      url: 'https://linux.do/t/topic/792/1',
      title: '已忽略记录',
      author: 'ctrl',
      discourseCategory: '开发调优',
      discourseTags: [],
      snapshotMarkdown: '忽略正文',
      aiStatus: 'skipped',
    },
    db,
  );
  await db.bookmarks.update('792:1', { aiDismissed: true });

  await upsertBookmarkWithSnapshot(
    {
      topicId: 793,
      postNumber: 1,
      url: 'https://linux.do/t/topic/793/1',
      title: '无建议载荷的 review',
      author: 'ctrl',
      discourseCategory: '开发调优',
      discourseTags: [],
      snapshotMarkdown: '空建议正文',
      aiStatus: 'review',
    },
    db,
  );
}

describe('T06 AI 审核批量事务、建议版本复核与并发保护', () => {
  let db: VaultDatabase;

  beforeEach(async () => {
    db = createVaultDb(`test_review_${crypto.randomUUID()}`);
    await seedT06Set(db);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete();
  });

  it('一键全部采纳按条计数（同帖 A/B 各计 1 条），只建 1 个新目录，保留批注/未读/星标/快照/原始时间', async () => {
    const ids = ['701:1', '701:3', '702:1', '703:1', '704:1', '705:1'];
    const beforeA = (await db.bookmarks.get('701:1'))!;
    const beforeE = (await db.bookmarks.get('704:1'))!;

    // 传入重复 ID 验证去重幂等
    const res = await applyAiSuggestionsBatch(
      [...ids, '701:1', '704:1'],
      {
        allowCreateFolder: true,
      },
      db,
    );

    expect(res.appliedCount).toBe(6);
    expect(res.appliedIds).toEqual(ids);
    expect(res.skippedCount).toBe(0);
    expect(res.createdFolders).toEqual(['随笔故事']);

    const afterA = (await db.bookmarks.get('701:1'))!;
    expect(afterA.folderId).toBe('guides');
    expect(afterA.aiStatus).toBe('done');
    expect(afterA.aiSuggestion).toBeUndefined();
    expect(afterA.note).toBe('A 的人工批注');
    expect(afterA.readStatus).toBe('unread');
    expect(afterA.starred).toBe(true);
    expect(afterA.createdAt).toBe(beforeA.createdAt);
    expect(afterA.importedAt).toBe(beforeA.importedAt);
    expect(afterA.postCreatedAt).toBe(beforeA.postCreatedAt);
    expect(afterA.tags).toEqual(['Docker', 'Deploy']);
    expect(afterA.fieldTimestamps?.ai).toBeGreaterThanOrEqual(beforeA.updatedAt);
    expect(afterA.fieldTimestamps?.folderId).toBeGreaterThanOrEqual(beforeA.updatedAt);
    expect(await getSnapshotMarkdown('701:1', db)).toContain('原始离线正文快照内容');

    const afterB = (await db.bookmarks.get('701:3'))!;
    expect(afterB.folderId).toBe('guides');
    expect(afterB.note).toBe('B 的人工批注');

    const afterE = (await db.bookmarks.get('704:1'))!;
    expect(afterE.note).toBe('E 的人工批注');
    expect(afterE.createdAt).toBe(beforeE.createdAt);
    expect(afterE.importedAt).toBe(beforeE.importedAt);
    const createdFolder = await db.folders.where('name').equals('随笔故事').first();
    expect(createdFolder?.id).toBe(afterE.folderId);
  });

  it('冻结建议版本复核：并发删除 A、并发更新 B 建议、并发新增 G 时，采纳和忽略均跳过并报告原因', async () => {
    const frozenIds = ['701:1', '701:3', '702:1'];
    const frozenRecords = (await db.bookmarks.bulkGet(frozenIds)) as BookmarkRecord[];
    const expectedSuggestions = Object.fromEntries(
      frozenRecords.map((b) => [b.id, getSuggestionVersion(b.aiSuggestion)]),
    );

    // 并发变动：G 新增入队、A 被删除、B 建议被替换
    await upsertBookmarkWithSnapshot(
      {
        topicId: 799,
        postNumber: 1,
        url: 'https://linux.do/t/topic/799/1',
        title: 'G 并发新增',
        author: 'g',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: 'G 正文',
      },
      db,
    );
    await db.bookmarks.update('799:1', {
      aiStatus: 'review',
      aiSuggestion: makeSuggestion('教程攻略', 0.99),
    });
    await softDeleteBookmark('701:1', db);
    await db.bookmarks.update('701:3', {
      aiSuggestion: makeSuggestion('开源工具', 0.55, { summary: '新版建议' }),
    });

    const approveRes = await applyAiSuggestionsBatch(
      frozenIds,
      {
        allowCreateFolder: true,
        expectedSuggestions,
      },
      db,
    );
    expect(approveRes.appliedCount).toBe(1);
    expect(approveRes.appliedIds).toEqual(['702:1']);
    expect(approveRes.skippedCount).toBe(2);
    expect(approveRes.skippedItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: '701:1', reason: 'deleted' }),
        expect.objectContaining({ id: '701:3', reason: 'suggestion_changed' }),
      ]),
    );
    // G 不被并入本批，A 未被复活，B 新建议未被覆盖
    expect((await db.bookmarks.get('799:1'))?.aiStatus).toBe('review');
    expect((await db.bookmarks.get('701:1'))?.deletedAt).toBeTruthy();
    expect((await db.bookmarks.get('701:3'))?.aiStatus).toBe('review');
    expect((await db.bookmarks.get('701:3'))?.aiSuggestion?.summary).toBe('新版建议');

    // 同样的并发保护验证于忽略操作
    const dismissFrozen = ['701:1', '701:3', '703:1'];
    const dismissExpected = {
      '701:1': expectedSuggestions['701:1']!,
      '701:3': expectedSuggestions['701:3']!, // 旧版本
      '703:1': getSuggestionVersion((await db.bookmarks.get('703:1'))!.aiSuggestion),
    };
    const dismissRes = await dismissAiSuggestionsBatchDetailed(
      dismissFrozen,
      { expectedSuggestions: dismissExpected },
      db,
    );
    expect(dismissRes.dismissedCount).toBe(1);
    expect(dismissRes.dismissedIds).toEqual(['703:1']);
    expect(dismissRes.skippedItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: '701:1', reason: 'deleted' }),
        expect.objectContaining({ id: '701:3', reason: 'suggestion_changed' }),
      ]),
    );
    expect((await db.bookmarks.get('703:1'))?.aiStatus).toBe('skipped');
    expect((await db.bookmarks.get('703:1'))?.aiDismissed).toBe(true);
    expect(await getSnapshotMarkdown('703:1', db)).toContain('原始离线正文快照内容');
    // 兼容原返回值数字签名
    expect(await dismissAiSuggestionsBatch(['791:1'], db)).toBe(0);
  });

  it('空目录名/纯空白目录、不存在的覆盖目录与仅采纳已有目录均正确跳过且不虚报新建或已采纳', async () => {
    await db.bookmarks.update('704:1', {
      aiSuggestion: makeSuggestion('   ', 0.64, { isNewFolder: true }),
    });
    const emptyRes = await applyAiSuggestionsBatch(
      ['704:1', '705:1'],
      {
        allowCreateFolder: true,
        folderOverrides: { '705:1': 'nonexistent_folder_id' },
      },
      db,
    );
    expect(emptyRes.appliedCount).toBe(0);
    expect(emptyRes.createdFolders).toEqual([]);
    expect(emptyRes.skippedItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: '704:1', reason: 'empty_folder' }),
        expect.objectContaining({ id: '705:1', reason: 'override_missing' }),
      ]),
    );
    expect((await db.bookmarks.get('704:1'))?.aiStatus).toBe('review');
    expect((await db.bookmarks.get('705:1'))?.aiStatus).toBe('review');
  });

  it('事务失败注入：写入 bookmarks 失败时整体回滚（不残留新分类、不部分落库），清除故障后可重试', async () => {
    const ids = ['701:1', '704:1'];
    const beforeFolderCount = await db.folders.count();

    const originalBulkPut = db.bookmarks.bulkPut.bind(db.bookmarks);
    const spy = vi.spyOn(db.bookmarks, 'bulkPut').mockImplementationOnce((() => {
      throw new Error('injected-tx-failure');
    }) as typeof db.bookmarks.bulkPut);

    await expect(applyAiSuggestionsBatch(ids, { allowCreateFolder: true }, db)).rejects.toThrow(
      'injected-tx-failure',
    );

    expect(await db.folders.count()).toBe(beforeFolderCount);
    expect(await db.folders.where('name').equals('随笔故事').first()).toBeUndefined();
    expect((await db.bookmarks.get('701:1'))?.aiStatus).toBe('review');
    expect((await db.bookmarks.get('704:1'))?.aiStatus).toBe('review');

    spy.mockImplementation(originalBulkPut);
    const retryRes = await applyAiSuggestionsBatch(ids, { allowCreateFolder: true }, db);
    expect(retryRes.appliedCount).toBe(2);
    expect(retryRes.createdFolders).toEqual(['随笔故事']);
  });

  it('单条改后采纳事务化：支持覆盖分类/标签/摘要并校验版本，失败不残留孤立新分类', async () => {
    const beforeA = (await db.bookmarks.get('701:1'))!;
    const version = getSuggestionVersion(beforeA.aiSuggestion);

    const wrongVersionRes = await applyAiSuggestionToBookmark(
      '701:1',
      beforeA.aiSuggestion!,
      {
        allowCreateFolder: true,
        expectedSuggestionVersion: 'stale_version',
        requireReviewStatus: true,
      },
      db,
    );
    expect(wrongVersionRes).toBeNull();
    expect((await db.bookmarks.get('701:1'))?.aiStatus).toBe('review');

    const okRes = await applyAiSuggestionToBookmark(
      '701:1',
      beforeA.aiSuggestion!,
      {
        allowCreateFolder: false,
        overrideFolderId: 'tools',
        overrideTags: ['docker', '运维自改'],
        overrideSummary: '用户手动修订后的摘要',
        expectedSuggestionVersion: version,
        requireReviewStatus: true,
      },
      db,
    );
    expect(okRes).not.toBeNull();
    expect(okRes?.folderId).toBe('tools');
    expect(okRes?.tags).toEqual(['Docker', '运维自改']);
    expect(okRes?.summary).toBe('用户手动修订后的摘要');
    expect(okRes?.note).toBe('A 的人工批注');
    expect(okRes?.readStatus).toBe('unread');
    expect(okRes?.starred).toBe(true);
    expect(okRes?.createdAt).toBe(beforeA.createdAt);
    expect(okRes?.importedAt).toBe(beforeA.importedAt);
    expect(await getSnapshotMarkdown('701:1', db)).toContain('原始离线正文快照内容');
  });

  it('批量采纳支持同一事务写入用户修订的 summaryOverrides / tagOverrides / folderOverrides，且建议版本冲突时不套用旧草稿', async () => {
    const beforeA = (await db.bookmarks.get('701:1'))!;
    const beforeB = (await db.bookmarks.get('701:3'))!;
    const versionA = getSuggestionVersion(beforeA.aiSuggestion);
    const versionB = getSuggestionVersion(beforeB.aiSuggestion);

    // 并发更新 B 的建议，模拟用户旧草稿与新建议冲突
    await db.bookmarks.update('701:3', {
      aiSuggestion: makeSuggestion('开源工具', 0.55, { summary: '并发更新后的 B 新建议' }),
    });

    const res = await applyAiSuggestionsBatch(
      ['701:1', '701:3', '702:1'],
      {
        allowCreateFolder: true,
        folderOverrides: { '701:1': 'tools', '701:3': 'resources' },
        tagOverrides: { '701:1': ['docker', '草稿自改'], '701:3': ['旧草稿标签'] },
        summaryOverrides: {
          '701:1': 'Codex draft test 930',
          '701:3': '不应覆盖新建议的旧草稿摘要',
        },
        expectedSuggestions: {
          '701:1': versionA,
          '701:3': versionB,
          '702:1': getSuggestionVersion((await db.bookmarks.get('702:1'))!.aiSuggestion),
        },
      },
      db,
    );

    expect(res.appliedIds).toEqual(['701:1', '702:1']);
    expect(res.skippedItems).toEqual([
      expect.objectContaining({ id: '701:3', reason: 'suggestion_changed' }),
    ]);

    const afterA = (await db.bookmarks.get('701:1'))!;
    expect(afterA.aiStatus).toBe('done');
    expect(afterA.folderId).toBe('tools');
    expect(afterA.summary).toBe('Codex draft test 930');
    expect(afterA.tags).toEqual(['Docker', '草稿自改']);
    expect(afterA.note).toBe('A 的人工批注');
    expect(afterA.readStatus).toBe('unread');

    const afterB = (await db.bookmarks.get('701:3'))!;
    expect(afterB.aiStatus).toBe('review');
    expect(afterB.folderId).toBe('inbox');
    expect(afterB.aiSuggestion?.summary).toBe('并发更新后的 B 新建议');
    expect(afterB.tags).toEqual([]);
  });
});
