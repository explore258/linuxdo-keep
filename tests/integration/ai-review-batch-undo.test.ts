import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVaultDb, ensureDefaultFolders, type VaultDatabase } from '@/core/db';
import {
  applyAiSuggestionsBatch,
  deleteFolder,
  dismissAiSuggestionsBatchDetailed,
  listUndoableAiReviewBatches,
  moveBookmarksFolderBatch,
  permanentlyDeleteBookmarksBatch,
  reorderFolders,
  softDeleteBookmark,
  toggleBookmarkStar,
  undoAiReviewBatch,
  updateBookmarkNote,
  updateBookmarkReadStatus,
  updateBookmarksTagsBatch,
  updateFolder,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { buildSanitizedBackupPayload, mergeBackupPayload } from '@/core/sync/exporter';
import type { AiSuggestion, BookmarkRecord } from '@/types';

const openDbs: VaultDatabase[] = [];
const dbNames: string[] = [];

function createTestDb(prefix = 'dokeep_undo_test'): VaultDatabase {
  const name = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  dbNames.push(name);
  const db = createVaultDb(name);
  openDbs.push(db);
  return db;
}

function makeSuggestion(folderName: string, overrides?: Partial<AiSuggestion>): AiSuggestion {
  return {
    folderName,
    isNewFolder: false,
    tags: ['AI建议标签', '效率'],
    summary: `AI 建议摘要：${folderName}`,
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [{ label: '文档', url: 'https://example.com/doc' }],
    confidence: 0.91,
    ...overrides,
  };
}

async function seedReviewBookmark(
  db: VaultDatabase,
  params: {
    topicId: number;
    postNumber?: number;
    title: string;
    folderId?: string;
    tags?: string[];
    note?: string;
    readStatus?: 'unread' | 'read';
    starred?: boolean;
    suggestion: AiSuggestion;
  },
): Promise<BookmarkRecord> {
  const postNumber = params.postNumber ?? 1;
  const { bookmark } = await upsertBookmarkWithSnapshot(
    {
      topicId: params.topicId,
      postNumber,
      url: `https://linux.do/t/topic/${params.topicId}/${postNumber}`,
      title: params.title,
      author: 'tester',
      discourseCategory: '开发调优',
      discourseTags: ['linuxdo'],
      snapshotMarkdown: `# ${params.title}\n\n离线正文快照`,
      folderId: params.folderId ?? 'inbox',
      tags: params.tags ?? ['原标签'],
      note: params.note,
      readStatus: params.readStatus ?? 'unread',
      starred: params.starred ?? false,
      aiStatus: 'review',
    },
    db,
  );
  const withSug: BookmarkRecord = {
    ...bookmark,
    aiStatus: 'review',
    aiSuggestion: params.suggestion,
  };
  await db.bookmarks.put(withSug);
  return withSug;
}

describe('AI 审核批次撤销（Dexie v7 + 字段级精准回退 + 跨端冲突保护）', () => {
  let db: VaultDatabase;

  beforeEach(async () => {
    db = createTestDb();
    await ensureDefaultFolders(db);
  });

  afterEach(async () => {
    while (openDbs.length > 0) {
      openDbs.pop()!.close();
    }
    while (dbNames.length > 0) {
      await Dexie.delete(dbNames.pop()!);
    }
  });

  it('批量采纳后撤销：完整恢复原分类、原标签、原 AI 建议并安全清理新建空目录', async () => {
    const sugA = makeSuggestion('教程攻略', { tags: ['Docker', '指南'] });
    const sugB = makeSuggestion('全新灵感目录', { isNewFolder: true, tags: ['灵感'] });
    await seedReviewBookmark(db, {
      topicId: 1001,
      title: 'A 教程帖',
      tags: ['旧A'],
      note: 'A 个人批注',
      suggestion: sugA,
    });
    await seedReviewBookmark(db, {
      topicId: 1002,
      title: 'B 灵感帖',
      tags: ['旧B'],
      suggestion: sugB,
    });

    const approveRes = await applyAiSuggestionsBatch(
      ['1001:1', '1002:1'],
      {
        allowCreateFolder: true,
      },
      db,
    );
    expect(approveRes.appliedCount).toBe(2);
    expect(approveRes.createdFolders).toEqual(['全新灵感目录']);
    expect(approveRes.batchId).toBeTruthy();

    const batchesBefore = await listUndoableAiReviewBatches(5, db);
    expect(batchesBefore).toHaveLength(1);
    expect(batchesBefore[0]!.id).toBe(approveRes.batchId);

    const newFolder = await db.folders.where('name').equals('全新灵感目录').first();
    expect(newFolder).toBeDefined();

    const undoRes = await undoAiReviewBatch(approveRes.batchId!, db);
    expect(undoRes.found).toBe(true);
    expect(undoRes.alreadyUndone).toBe(false);
    expect(undoRes.summary.revertedCount).toBe(2);
    expect(undoRes.summary.deletedFolderNames).toEqual(['全新灵感目录']);

    const b1 = (await db.bookmarks.get('1001:1'))!;
    const b2 = (await db.bookmarks.get('1002:1'))!;
    expect(b1.folderId).toBe('inbox');
    expect(b1.tags).toEqual(['旧A']);
    expect(b1.aiStatus).toBe('review');
    expect(b1.aiSuggestion).toEqual(sugA);
    expect(b1.note).toBe('A 个人批注');

    expect(b2.folderId).toBe('inbox');
    expect(b2.tags).toEqual(['旧B']);
    expect(b2.aiStatus).toBe('review');
    expect(b2.aiSuggestion).toEqual(sugB);

    // 新建空目录已被安全删除
    expect(await db.folders.get(newFolder!.id)).toBeUndefined();
    expect(await listUndoableAiReviewBatches(5, db)).toHaveLength(0);

    // 严格幂等性：重复撤销返回 alreadyUndone: true
    const secondUndo = await undoAiReviewBatch(approveRes.batchId!, db);
    expect(secondUndo.found).toBe(true);
    expect(secondUndo.alreadyUndone).toBe(true);
  });

  it('批量忽略后撤销：恢复为待审核状态与原 AI 建议，不触碰其他字段', async () => {
    const sug = makeSuggestion('开源工具', { tags: ['CLI'] });
    await seedReviewBookmark(db, {
      topicId: 1010,
      title: '被忽略的帖子',
      tags: ['手工标签'],
      note: '保留批注',
      suggestion: sug,
    });

    const dismissRes = await dismissAiSuggestionsBatchDetailed(['1010:1'], undefined, db);
    expect(dismissRes.dismissedCount).toBe(1);
    expect(dismissRes.batchId).toBeTruthy();

    const afterDismiss = (await db.bookmarks.get('1010:1'))!;
    expect(afterDismiss.aiStatus).toBe('skipped');
    expect(afterDismiss.aiDismissed).toBe(true);
    expect(afterDismiss.aiSuggestion).toBeUndefined();

    const undoRes = await undoAiReviewBatch(dismissRes.batchId!, db);
    expect(undoRes.summary.revertedCount).toBe(1);

    const afterUndo = (await db.bookmarks.get('1010:1'))!;
    expect(afterUndo.aiStatus).toBe('review');
    expect(afterUndo.aiDismissed).toBeUndefined();
    expect(afterUndo.aiSuggestion).toEqual(sug);
    expect(afterUndo.tags).toEqual(['手工标签']);
    expect(afterUndo.note).toBe('保留批注');
  });

  it('保留后续手工编辑：分类、标签、批注、星标、已读状态修改后撤销绝不覆盖', async () => {
    const sug1 = makeSuggestion('教程攻略', { tags: ['教程A'] });
    const sug2 = makeSuggestion('开源工具', { tags: ['工具B'] });
    await seedReviewBookmark(db, {
      topicId: 1020,
      title: '手工改分类与批注',
      tags: ['旧1'],
      suggestion: sug1,
    });
    await seedReviewBookmark(db, {
      topicId: 1021,
      title: '手工改标签与星标已读',
      tags: ['旧2'],
      suggestion: sug2,
    });

    const approveRes = await applyAiSuggestionsBatch(
      ['1020:1', '1021:1'],
      { allowCreateFolder: true },
      db,
    );

    // 后续手工编辑 1020:1：移动分类到 resources + 添加批注
    await moveBookmarksFolderBatch(['1020:1'], 'resources', db);
    await updateBookmarkNote('1020:1', '采纳后新写的批注', db);

    // 后续手工编辑 1021:1：增删标签 + 星标 + 标为已读
    await updateBookmarksTagsBatch(['1021:1'], { addTags: ['手工新增'] }, db);
    await toggleBookmarkStar('1021:1', db);
    await updateBookmarkReadStatus('1021:1', 'read', db);

    const undoRes = await undoAiReviewBatch(approveRes.batchId!, db);
    expect(undoRes.summary.partialCount).toBe(2);
    expect(undoRes.summary.preservedFields.folderId).toBe(1);
    expect(undoRes.summary.preservedFields.tags).toBe(1);

    const b1 = (await db.bookmarks.get('1020:1'))!;
    expect(b1.folderId).toBe('resources'); // 手工分类保留
    expect(b1.note).toBe('采纳后新写的批注'); // 手工批注保留
    expect(b1.tags).toEqual(['旧1']); // 未改标签回退
    expect(b1.aiStatus).toBe('review'); // 未改 AI 状态回退

    const b2 = (await db.bookmarks.get('1021:1'))!;
    expect(b2.folderId).toBe('inbox'); // 未改分类回退
    expect(b2.tags).toContain('手工新增'); // 手工标签保留
    expect(b2.starred).toBe(true); // 星标保留
    expect(b2.readStatus).toBe('read'); // 已读保留
    expect(b2.aiStatus).toBe('review'); // 未改 AI 状态回退
  });

  it('保留跨端 mergeBackupPayload 合并变更，且撤销后时钟单调推进防旧包反冲', async () => {
    const dbRemote = createTestDb('dokeep_undo_remote');
    await ensureDefaultFolders(dbRemote);

    const sugA = makeSuggestion('教程攻略', { tags: ['跨端A'] });
    const sugB = makeSuggestion('开源工具', { tags: ['跨端B'] });
    await seedReviewBookmark(db, { topicId: 1030, title: 'A 将被跨端改分类', suggestion: sugA });
    await seedReviewBookmark(db, { topicId: 1031, title: 'B 将防旧包反冲', suggestion: sugB });

    const approveRes = await applyAiSuggestionsBatch(
      ['1030:1', '1031:1'],
      { allowCreateFolder: true },
      db,
    );

    // 采纳后立刻导出旧快照（模拟撤销前另一端持有的旧备份）
    const preUndoBackup = await buildSanitizedBackupPayload({ db, includeSnapshots: false });
    // 验证本机私有表绝不进入导出包
    expect(Object.hasOwn(preUndoBackup, 'aiReviewBatches')).toBe(false);
    expect(JSON.stringify(preUndoBackup)).not.toContain(approveRes.batchId!);

    // 模拟另一端把 1030:1 的分类改为 deals，合入本机
    await mergeBackupPayload(preUndoBackup, dbRemote);
    expect(await dbRemote.aiReviewBatches.count()).toBe(0);
    // 推进时间确保远端更新时钟严格晚于采纳时钟
    const remoteBefore = (await dbRemote.bookmarks.get('1030:1'))!;
    const remoteTs = Math.max(Date.now() + 50, remoteBefore.updatedAt + 50);
    await dbRemote.bookmarks.put({
      ...remoteBefore,
      folderId: 'deals',
      updatedAt: remoteTs,
      fieldTimestamps: {
        ...remoteBefore.fieldTimestamps,
        folderId: remoteTs,
      },
    });
    const remotePayload = await buildSanitizedBackupPayload({
      db: dbRemote,
      includeSnapshots: false,
    });
    await mergeBackupPayload(remotePayload, db);

    // 本机执行撤销：1030:1 的跨端 folderId 必须保留，1031:1 完整回退
    const undoRes = await undoAiReviewBatch(approveRes.batchId!, db);
    expect(undoRes.summary.preservedFields.folderId).toBe(1);

    const afterUndoA = (await db.bookmarks.get('1030:1'))!;
    const afterUndoB = (await db.bookmarks.get('1031:1'))!;
    expect(afterUndoA.folderId).toBe('deals');
    expect(afterUndoB.folderId).toBe('inbox');
    expect(afterUndoB.aiStatus).toBe('review');
    expect(afterUndoB.tags).toEqual(['原标签']);

    // 再把撤销前的旧包合并进来：撤销推进的单调时钟必须胜出，绝不被冲回采纳态！
    await mergeBackupPayload(preUndoBackup, db);
    const afterOldMergeB = (await db.bookmarks.get('1031:1'))!;
    expect(afterOldMergeB.folderId).toBe('inbox');
    expect(afterOldMergeB.aiStatus).toBe('review');
    expect(afterOldMergeB.tags).toEqual(['原标签']);
  });

  it('回收站与永久删除记录绝不复活；原分类已删时安全回退至待整理', async () => {
    const customFolder = {
      id: 'folder_custom_old',
      name: '即将被删的旧分类',
      order: 99,
      createdAt: Date.now() - 10_000,
      updatedAt: Date.now() - 10_000,
    };
    await db.folders.put(customFolder);

    await seedReviewBookmark(db, {
      topicId: 1040,
      title: '进回收站',
      suggestion: makeSuggestion('教程攻略'),
    });
    await seedReviewBookmark(db, {
      topicId: 1041,
      title: '永久删除',
      suggestion: makeSuggestion('教程攻略'),
    });
    await seedReviewBookmark(db, {
      topicId: 1042,
      title: '旧分类已删',
      folderId: customFolder.id,
      suggestion: makeSuggestion('教程攻略'),
    });

    const approveRes = await applyAiSuggestionsBatch(
      ['1040:1', '1041:1', '1042:1'],
      { allowCreateFolder: true },
      db,
    );

    await softDeleteBookmark('1040:1', db);
    await permanentlyDeleteBookmarksBatch(['1041:1'], db);
    await deleteFolder(customFolder.id, db);

    const undoRes = await undoAiReviewBatch(approveRes.batchId!, db);
    expect(undoRes.summary.skippedCount).toBe(2);
    expect(undoRes.summary.revertedCount).toBe(1);
    expect(undoRes.summary.fallbackInboxCount).toBe(1);

    const trashed = (await db.bookmarks.get('1040:1'))!;
    expect(trashed.deletedAt).toBeDefined();
    expect(trashed.aiStatus).toBe('done');
    expect(await db.bookmarks.get('1041:1')).toBeUndefined();

    const fallback = (await db.bookmarks.get('1042:1'))!;
    expect(fallback.folderId).toBe('inbox');
    expect(fallback.aiStatus).toBe('review');
  });

  it('新建目录被编辑、改序或仍有收藏引用时保留不误删', async () => {
    await seedReviewBookmark(db, {
      topicId: 1050,
      title: '重命名测试',
      suggestion: makeSuggestion('新目录甲', { isNewFolder: true }),
    });
    await seedReviewBookmark(db, {
      topicId: 1051,
      title: '被引用测试',
      suggestion: makeSuggestion('新目录乙', { isNewFolder: true }),
    });
    await seedReviewBookmark(db, {
      topicId: 1052,
      title: '改序测试',
      suggestion: makeSuggestion('新目录丙', { isNewFolder: true }),
    });

    const approveRes = await applyAiSuggestionsBatch(
      ['1050:1', '1051:1', '1052:1'],
      { allowCreateFolder: true },
      db,
    );
    const fA = (await db.folders.where('name').equals('新目录甲').first())!;
    const fB = (await db.folders.where('name').equals('新目录乙').first())!;
    const fC = (await db.folders.where('name').equals('新目录丙').first())!;

    // 1. 重命名目录甲
    await updateFolder(fA.id, { name: '手工改名后的甲' }, db);
    // 2. 把另一条收藏移入目录乙
    await upsertBookmarkWithSnapshot(
      {
        topicId: 1059,
        postNumber: 1,
        url: 'https://linux.do/t/topic/1059/1',
        title: '额外移入目录乙的收藏',
        author: 'other',
        discourseCategory: '常规',
        discourseTags: [],
        folderId: fB.id,
      },
      db,
    );
    // 3. 调整目录丙的排序
    const allFolders = await db.folders.orderBy('order').toArray();
    const reordered = [fC.id, ...allFolders.filter((f) => f.id !== fC.id).map((f) => f.id)];
    await reorderFolders(reordered, db);

    const undoRes = await undoAiReviewBatch(approveRes.batchId!, db);
    expect(undoRes.summary.deletedFolderNames).toEqual([]);
    expect(undoRes.summary.preservedFolderNames).toHaveLength(3);
    expect(await db.folders.get(fA.id)).toBeDefined();
    expect(await db.folders.get(fB.id)).toBeDefined();
    expect(await db.folders.get(fC.id)).toBeDefined();
  });

  it('批次历史自动裁剪，最多保留最近 10 条', async () => {
    for (let i = 0; i < 12; i++) {
      await seedReviewBookmark(db, {
        topicId: 2000 + i,
        title: `裁剪测试 ${i}`,
        suggestion: makeSuggestion('教程攻略'),
      });
      await applyAiSuggestionsBatch([`${2000 + i}:1`], { allowCreateFolder: true }, db);
    }
    const count = await db.aiReviewBatches.count();
    expect(count).toBe(10);
    const undoable = await listUndoableAiReviewBatches(5, db);
    expect(undoable).toHaveLength(5);
  });

  it('带历史 aiError 的待审核条目批量忽略后仍可完整撤销并恢复原状', async () => {
    await seedReviewBookmark(db, {
      topicId: 2100,
      title: '带残留报错的待审核条目',
      suggestion: makeSuggestion('教程攻略'),
    });
    await db.bookmarks.update('2100:1', { aiError: '此前一次调用超时' });

    const dismissRes = await dismissAiSuggestionsBatchDetailed(['2100:1'], undefined, db);
    expect(dismissRes.dismissedCount).toBe(1);
    expect(dismissRes.batchId).toBeTruthy();

    const afterDismiss = (await db.bookmarks.get('2100:1'))!;
    expect(afterDismiss.aiError).toBeUndefined();
    expect(afterDismiss.aiStatus).toBe('skipped');

    const undoRes = await undoAiReviewBatch(dismissRes.batchId!, db);
    expect(undoRes.summary.revertedCount).toBe(1);
    expect(undoRes.summary.preservedFields.ai).toBe(0);

    const restored = (await db.bookmarks.get('2100:1'))!;
    expect(restored.aiStatus).toBe('review');
    expect(restored.aiError).toBe('此前一次调用超时');
    expect(restored.aiSuggestion?.folderName).toBe('教程攻略');
  });
});
