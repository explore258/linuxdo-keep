import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import {
  addTagToBookmark,
  applyAiSuggestionsBatch,
  clearAllSnapshots,
  createFolder,
  deleteBookmark,
  deleteEmptyFolders,
  deleteFolder,
  deleteTagsFromAllBookmarks,
  dismissAiSuggestionsBatch,
  emptyTrash,
  getActiveBookmarksByTopic,
  getBookmarksNeedingSnapshotBackfill,
  getSnapshotMarkdown,
  getStorageStats,
  getTopicBookmarkStatuses,
  importNativeBookmarkRecord,
  markAllBookmarksRead,
  markSnapshotBackfillUnavailable,
  mergeOrDeleteFolder,
  moveBookmarksFolderBatch,
  permanentlyDeleteBookmarksBatch,
  purgeExpiredTrash,
  renameOrMergeTag,
  reorderFolders,
  resolveTopicExistingFolderId,
  restoreBookmark,
  restoreBookmarksBatch,
  saveBackfilledSnapshot,
  softDeleteBookmark,
  softDeleteBookmarksBatch,
  toggleBookmarkStar,
  unifyTopicBookmarksFolder,
  updateBookmarkNote,
  updateBookmarksReadStatusBatch,
  updateBookmarksStarBatch,
  updateBookmarksTagsBatch,
  updateFolder,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { BookmarkSearchEngine } from '@/core/search/engine';
import type { BookmarkRecord } from '@/types';

describe('IndexedDB 冷热分表仓库与大数据量性能基准 (db-repository)', () => {
  let db: VaultDatabase;

  beforeEach(() => {
    db = createVaultDb(`test_vault_${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('冷热分表写入、幂等更新、级联删除与空间统计准确', async () => {
    const first = await upsertBookmarkWithSnapshot(
      {
        topicId: 123456,
        postNumber: 1,
        url: 'https://linux.do/t/topic/123456',
        title: 'Cloudflare R2 图床指南',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['cloudflare'],
        snapshotMarkdown: '# 指南\n\n这里是完整的 R2 配置正文内容。'.repeat(20),
      },
      db,
    );

    expect(first.duplicated).toBe(false);
    expect(first.snapshotBytes).toBeGreaterThan(0);

    // 模拟用户已手动分类后再次点击收藏（应保留用户分类，仅刷新快照）
    await db.bookmarks.update(first.bookmark.id, { folderId: 'guides', tags: ['图床'] });

    const second = await upsertBookmarkWithSnapshot(
      {
        topicId: 123456,
        postNumber: 1,
        url: 'https://linux.do/t/topic/123456',
        title: 'Cloudflare R2 图床指南（更新版）',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['cloudflare'],
        snapshotMarkdown: '更新后的最新快照内容',
      },
      db,
    );

    expect(second.duplicated).toBe(true);
    expect(second.bookmark.folderId).toBe('guides');
    expect(second.bookmark.tags).toEqual(['图床']);
    expect(await getSnapshotMarkdown('123456:1', db)).toBe('更新后的最新快照内容');

    // 状态批量查询
    const statuses = await getTopicBookmarkStatuses(123456, [1, 2, 3], db);
    expect(statuses).toEqual({ 1: true, 2: false, 3: false });

    const stats = await getStorageStats(db);
    expect(stats.bookmarkCount).toBe(1);
    expect(stats.snapshotCount).toBe(1);
    expect(stats.starredCount).toBe(0);

    // 加星标 & 取消星标
    expect(await toggleBookmarkStar('123456:1', db)).toBe(true);
    const starredRec = await db.bookmarks.get('123456:1');
    expect(starredRec?.starred).toBe(true);
    expect(starredRec?.starredAt).toBeTypeOf('number');
    expect((await getStorageStats(db)).starredCount).toBe(1);

    expect(await toggleBookmarkStar('123456:1', db)).toBe(false);
    expect((await getStorageStats(db)).starredCount).toBe(0);

    // 清空快照保留书签
    const cleared = await clearAllSnapshots(db);
    expect(cleared).toBe(1);
    expect(await getSnapshotMarkdown('123456:1', db)).toBeNull();
    expect(await db.bookmarks.count()).toBe(1);

    // 级联删除同时清理队列
    await db.aiQueue.add({
      bookmarkId: '123456:1',
      mode: 'auto',
      status: 'queued',
      attempts: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await deleteBookmark('123456:1', db);
    expect(await db.bookmarks.count()).toBe(0);
    expect(await db.aiQueue.count()).toBe(0);
  });

  it('删除自定义分类时安全将收藏迁回 inbox，并禁止删除系统分类 inbox', async () => {
    const custom = await createFolder('硬件折腾', '迷你主机', db);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 888,
        postNumber: 1,
        url: 'https://linux.do/t/topic/888',
        title: 'NAS 静音改造',
        author: 'bob',
        discourseCategory: '硬件',
        discourseTags: [],
        folderId: custom.id,
      },
      db,
    );

    await expect(deleteFolder('inbox', db)).rejects.toThrow(/不可删除/);

    await deleteFolder(custom.id, db);
    const moved = await db.bookmarks.get('888:1');
    expect(moved?.folderId).toBe('inbox');
  });

  it('批量标为已读、大小写对齐新增标签与全局标签重命名/合并/批量清理准确无误', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 301,
        postNumber: 1,
        url: 'https://linux.do/t/topic/301',
        title: '帖子 A',
        author: 'u1',
        discourseCategory: '开发调优',
        discourseTags: ['telegram'],
        tags: ['Telegram', 'tg', '一次性标签'],
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 302,
        postNumber: 1,
        url: 'https://linux.do/t/topic/302',
        title: '帖子 B',
        author: 'u2',
        discourseCategory: '开发调优',
        discourseTags: [],
        tags: ['tg'],
      },
      db,
    );

    // 1. 新增小写同义标签时自动复用全库已有大小写 `Telegram`
    const added = await addTagToBookmark('302:1', 'telegram', db);
    expect(added.addedTag).toBe('Telegram');
    expect(added.tags).toEqual(['tg', 'Telegram']);

    // 2. 合并 tg -> Telegram：帖子 A/B 均去重，不出现重复 Telegram
    const mergeRes = await renameOrMergeTag('tg', 'Telegram', db);
    expect(mergeRes.merged).toBe(true);
    expect(mergeRes.updatedBookmarks).toBe(2);
    expect((await db.bookmarks.get('301:1'))?.tags).toEqual(['Telegram', '一次性标签']);
    expect((await db.bookmarks.get('302:1'))?.tags).toEqual(['Telegram']);

    // 3. 普通重命名 Telegram -> TG电报
    const renameRes = await renameOrMergeTag('Telegram', 'TG电报', db);
    expect(renameRes.merged).toBe(false);
    expect(renameRes.updatedBookmarks).toBe(2);
    expect((await db.bookmarks.get('302:1'))?.tags).toEqual(['TG电报']);

    // 4. 批量清理低频标签
    const delRes = await deleteTagsFromAllBookmarks(['一次性标签'], db);
    expect(delRes).toEqual({ updatedBookmarks: 1, removedTags: 1 });
    expect((await db.bookmarks.get('301:1'))?.tags).toEqual(['TG电报']);

    // 5. 批量全部标为已读
    const readCount = await markAllBookmarksRead(undefined, db);
    expect(readCount).toBe(2);
    expect((await db.bookmarks.get('301:1'))?.readStatus).toBe('read');
    expect((await db.bookmarks.get('302:1'))?.readStatus).toBe('read');
    // 再次执行应为 0（幂等）
    expect(await markAllBookmarksRead(undefined, db)).toBe(0);
  });

  it('批量采纳 AI 建议支持仅采纳已有目录、去重新建目录与批量忽略', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 401,
        postNumber: 1,
        url: 'https://linux.do/t/topic/401',
        title: '待审已有目录',
        author: 'a',
        discourseCategory: '开发',
        discourseTags: [],
        tags: ['Cloudflare'],
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 402,
        postNumber: 1,
        url: 'https://linux.do/t/topic/402',
        title: '待审新建目录 1',
        author: 'b',
        discourseCategory: '硬件',
        discourseTags: [],
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 403,
        postNumber: 1,
        url: 'https://linux.do/t/topic/403',
        title: '待审新建目录 2（同名）',
        author: 'c',
        discourseCategory: '硬件',
        discourseTags: [],
      },
      db,
    );

    await db.bookmarks.update('401:1', {
      aiStatus: 'review',
      aiSuggestion: {
        folderName: '教程攻略',
        isNewFolder: false,
        tags: ['cloudflare', '图床'],
        summary: '摘要1',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        confidence: 0.9,
      },
    });
    await db.bookmarks.update('402:1', {
      aiStatus: 'review',
      aiSuggestion: {
        folderName: '硬件折腾',
        isNewFolder: true,
        tags: ['NAS'],
        summary: '摘要2',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        confidence: 0.8,
      },
    });
    await db.bookmarks.update('403:1', {
      aiStatus: 'review',
      aiSuggestion: {
        folderName: '硬件折腾',
        isNewFolder: true,
        tags: ['nas', '散热'],
        summary: '摘要3',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        confidence: 0.78,
      },
    });

    // 1. 仅采纳已有目录：只通过 401:1，402/403 保持 review 且不建新目录
    const existingOnly = await applyAiSuggestionsBatch(
      ['401:1', '402:1', '403:1'],
      {
        allowCreateFolder: false,
        onlyExistingFolders: true,
      },
      db,
    );
    expect(existingOnly.appliedCount).toBe(1);
    expect(existingOnly.createdFolders).toEqual([]);
    const b401 = await db.bookmarks.get('401:1');
    expect(b401?.folderId).toBe('guides');
    expect(b401?.tags).toEqual(['Cloudflare', '图床']); // 自动大小写对齐

    // 2. 全部采纳 402 & 403：同名新建目录仅创建 1 次，且同批次 NAS/nas 归一化
    const batchAll = await applyAiSuggestionsBatch(
      ['402:1', '403:1'],
      {
        allowCreateFolder: true,
      },
      db,
    );
    expect(batchAll.appliedCount).toBe(2);
    expect(batchAll.createdFolders).toEqual(['硬件折腾']);
    const b402 = await db.bookmarks.get('402:1');
    const b403 = await db.bookmarks.get('403:1');
    expect(b402?.folderId).toBe(b403?.folderId);
    expect(b403?.tags).toEqual(['NAS', '散热']);

    // 3. 批量忽略
    await db.bookmarks.update('401:1', {
      aiStatus: 'review',
      aiSuggestion: {
        folderName: '测试',
        isNewFolder: true,
        tags: [],
        summary: 's',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        confidence: 0.5,
      },
    });
    expect(await dismissAiSuggestionsBatch(['401:1'], db)).toBe(1);
    expect((await db.bookmarks.get('401:1'))?.aiDismissed).toBe(true);
    expect((await db.bookmarks.get('401:1'))?.aiStatus).toBe('skipped');
  });

  it('回收站完整生命周期：软删除保留快照、一键恢复、重新收藏复活、按天自动清理与一键清空', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 501,
        postNumber: 1,
        url: 'https://linux.do/t/topic/501',
        title: '回收站测试帖 1',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '这是测试帖 1 的离线正文快照内容。',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 502,
        postNumber: 1,
        url: 'https://linux.do/t/topic/502',
        title: '回收站测试帖 2',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '这是测试帖 2 的离线正文快照内容。',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 503,
        postNumber: 1,
        url: 'https://linux.do/t/topic/503',
        title: '正常保留活跃帖',
        author: 'charlie',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '活跃帖正文',
      },
      db,
    );

    // 1. 软删除 501:1：清理 AI 队列、保留快照、统计归入 trashCount、贴内查询变为未收藏
    await db.aiQueue.add({
      bookmarkId: '501:1',
      mode: 'auto',
      status: 'queued',
      attempts: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    expect(await softDeleteBookmark('501:1', db)).toBe(true);
    expect(await db.aiQueue.count()).toBe(0);
    expect(await getSnapshotMarkdown('501:1', db)).toBe('这是测试帖 1 的离线正文快照内容。');
    expect(await getTopicBookmarkStatuses(501, [1], db)).toEqual({ 1: false });
    const statsAfterSoftDelete = await getStorageStats(db);
    expect(statsAfterSoftDelete.bookmarkCount).toBe(2);
    expect(statsAfterSoftDelete.trashCount).toBe(1);

    // 2. 单条恢复后重回活跃
    expect(await restoreBookmark('501:1', db)).toBe(true);
    expect(await getTopicBookmarkStatuses(501, [1], db)).toEqual({ 1: true });
    expect((await getStorageStats(db)).trashCount).toBe(0);

    // 3. 再次软删除后通过重新收藏自动复活
    await softDeleteBookmark('501:1', db);
    const revived = await upsertBookmarkWithSnapshot(
      {
        topicId: 501,
        postNumber: 1,
        url: 'https://linux.do/t/topic/501',
        title: '回收站测试帖 1',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '重新收藏后的新快照',
      },
      db,
    );
    expect(revived.duplicated).toBe(false);
    expect(revived.bookmark.deletedAt).toBeUndefined();

    // 4. 定时自动清理：构造 501 (10 天前删除) 和 502 (2 天前删除)
    const now = Date.now();
    await db.bookmarks.update('501:1', { deletedAt: now - 10 * 86_400_000 });
    await db.bookmarks.update('502:1', { deletedAt: now - 2 * 86_400_000 });

    // 保留天数设为 0（永不自动清除）时不清理
    expect((await purgeExpiredTrash(0, db, now)).deletedCount).toBe(0);

    // 保留 7 天：仅彻底清除 501:1 及其快照，502:1 仍在回收站，503:1 完好保留
    const purged = await purgeExpiredTrash(7, db, now);
    expect(purged.deletedCount).toBe(1);
    expect(purged.freedSnapshotBytes).toBeGreaterThan(0);
    expect(await db.bookmarks.get('501:1')).toBeUndefined();
    expect(await getSnapshotMarkdown('501:1', db)).toBeNull();
    expect((await db.bookmarks.get('502:1'))?.deletedAt).toBeTypeOf('number');

    // 5. 批量恢复与一键清空回收站
    expect(await restoreBookmarksBatch(undefined, db)).toBe(1);
    expect((await getStorageStats(db)).trashCount).toBe(0);

    await softDeleteBookmark('502:1', db);
    const emptied = await emptyTrash(db);
    expect(emptied.deletedCount).toBe(1);
    expect(emptied.freedSnapshotBytes).toBeGreaterThan(0);
    expect(await db.bookmarks.get('502:1')).toBeUndefined();
    expect(await getSnapshotMarkdown('502:1', db)).toBeNull();
    // 活跃帖 503:1 丝毫不受影响
    expect(await db.bookmarks.get('503:1')).toBeDefined();
    expect(await getSnapshotMarkdown('503:1', db)).toBe('活跃帖正文');
  });

  it('中间栏多选单事务批量接口：移分类、增删标签归一化、已读/星标、批量软删与批量永久删除', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 601,
        postNumber: 1,
        url: 'https://linux.do/t/topic/601',
        title: '批量测试 1',
        author: 'a',
        discourseCategory: '开发调优',
        discourseTags: [],
        tags: ['Telegram'],
        snapshotMarkdown: '正文一',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 602,
        postNumber: 1,
        url: 'https://linux.do/t/topic/602',
        title: '批量测试 2',
        author: 'b',
        discourseCategory: '开发调优',
        discourseTags: [],
        tags: ['旧标签'],
        snapshotMarkdown: '正文二',
      },
      db,
    );

    // 1. 批量移动分类
    expect(await moveBookmarksFolderBatch(['601:1', '602:1'], 'tools', db)).toBe(2);
    expect((await db.bookmarks.get('601:1'))?.folderId).toBe('tools');
    expect((await db.bookmarks.get('602:1'))?.folderId).toBe('tools');
    await expect(moveBookmarksFolderBatch(['601:1'], 'nonexistent', db)).rejects.toThrow(/不存在/);

    // 2. 批量加标签（自动对齐已有 `Telegram` 大小写）+ 批量移除标签（大小写不敏感）
    expect(
      await updateBookmarksTagsBatch(['601:1', '602:1'], { addTags: ['telegram', '干货'] }, db),
    ).toBe(2);
    expect((await db.bookmarks.get('601:1'))?.tags).toEqual(['Telegram', '干货']);
    expect((await db.bookmarks.get('602:1'))?.tags).toEqual(['旧标签', 'Telegram', '干货']);

    expect(await updateBookmarksTagsBatch(['601:1', '602:1'], { removeTags: ['旧标签'] }, db)).toBe(
      1,
    );
    expect((await db.bookmarks.get('602:1'))?.tags).toEqual(['Telegram', '干货']);

    // 3. 批量已读与星标
    expect(await updateBookmarksReadStatusBatch(['601:1', '602:1'], 'read', db)).toBe(2);
    expect(await updateBookmarksStarBatch(['601:1', '602:1'], true, db)).toBe(2);
    expect((await db.bookmarks.get('601:1'))?.readStatus).toBe('read');
    expect((await db.bookmarks.get('602:1'))?.starred).toBe(true);

    // 4. 批量软删除（清理队列、保留快照）→ 批量永久删除（级联释放快照）
    await db.aiQueue.add({
      bookmarkId: '601:1',
      mode: 'auto',
      status: 'queued',
      attempts: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const moved = await softDeleteBookmarksBatch(['601:1', '602:1'], db);
    expect(moved).toEqual(['601:1', '602:1']);
    expect(await db.aiQueue.count()).toBe(0);
    expect((await getStorageStats(db)).trashCount).toBe(2);

    const perm = await permanentlyDeleteBookmarksBatch(['601:1'], db);
    expect(perm.deletedCount).toBe(1);
    expect(perm.freedSnapshotBytes).toBeGreaterThan(0);
    expect(await db.bookmarks.get('601:1')).toBeUndefined();
    expect(await getSnapshotMarkdown('601:1', db)).toBeNull();
    expect(await db.bookmarks.get('602:1')).toBeDefined();
  });

  it('分类管理单事务操作：自选图标新建、重命名防重名、置顶保护排序、合并迁移与清理空分类', async () => {
    const fA = await createFolder('美卡基建', '海外卡与节点', db, 'wallet');
    const fB = await createFolder('待清理空类', '', db, 'coffee');
    expect(fA.icon).toBe('wallet');

    // 1. 更新名称、说明与图标，并拦截重名与系统目录改名
    const updated = await updateFolder(
      fA.id,
      { name: '海外数字基建', description: '银行卡、ITIN、接码', icon: 'globe' },
      db,
    );
    expect(updated.name).toBe('海外数字基建');
    expect(updated.icon).toBe('globe');
    expect(updated.description).toBe('银行卡、ITIN、接码');

    await expect(updateFolder(fA.id, { name: '教程攻略' }, db)).rejects.toThrow(/已存在同名分类/);
    await expect(updateFolder('inbox', { name: '收件箱' }, db)).rejects.toThrow(/不可重命名/);
    // 系统目录允许修改图标
    const inboxUpdated = await updateFolder('inbox', { icon: 'bookmark' }, db);
    expect(inboxUpdated.icon).toBe('bookmark');

    // 2. 重排顺序：inbox 永远置顶（order=0），fA 排到第 1 位
    const reordered = await reorderFolders([fA.id, 'tools', 'guides'], db);
    expect(reordered[0]?.id).toBe('inbox');
    expect(reordered[0]?.order).toBe(0);
    expect(reordered[1]?.id).toBe(fA.id);
    expect(reordered[1]?.order).toBe(1);
    expect(reordered[2]?.id).toBe('tools');
    expect(reordered[2]?.order).toBe(2);

    // 3. 合并/迁移分类：活跃帖与回收站内的帖子均随分类一并迁移到目标目录
    await upsertBookmarkWithSnapshot(
      {
        topicId: 701,
        postNumber: 1,
        url: 'https://linux.do/t/topic/701',
        title: '活跃帖',
        author: 'a',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: fA.id,
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 702,
        postNumber: 1,
        url: 'https://linux.do/t/topic/702',
        title: '回收站帖',
        author: 'b',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: fA.id,
      },
      db,
    );
    await softDeleteBookmark('702:1', db);

    const merged = await mergeOrDeleteFolder(fA.id, 'guides', db);
    expect(merged.movedBookmarks).toBe(2);
    expect(await db.folders.get(fA.id)).toBeUndefined();
    expect((await db.bookmarks.get('701:1'))?.folderId).toBe('guides');
    expect((await db.bookmarks.get('702:1'))?.folderId).toBe('guides');

    // 4. 清理空分类：仅删除确实为空的非系统分类（guides 非空、inbox 系统均跳过）
    const cleaned = await deleteEmptyFolders(['inbox', 'guides', fB.id], db);
    expect(cleaned.deletedCount).toBe(1);
    expect(cleaned.deletedIds).toEqual([fB.id]);
    expect(await db.folders.get(fB.id)).toBeUndefined();
    expect(await db.folders.get('guides')).toBeDefined();
  });

  it('原生书签幂等导入、回收站与永久删除防复活、缺失快照分批补抓与失效跳过', async () => {
    // 1. 首次导入带手机备注与真实板块名，初始 hasSnapshot 为 false
    const imported = await importNativeBookmarkRecord(
      {
        topicId: 810,
        postNumber: 1,
        postId: 81001,
        url: 'https://linux.do/t/topic/810',
        title: '手机导入测试帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['linux'],
        excerpt: '简短预览摘要',
        note: '手机端随手记的备注',
        readStatus: 'read',
        source: 'native-import',
        aiStatus: 'skipped',
        createdAt: 1700000000000,
      },
      db,
    );
    expect(imported.status).toBe('imported');
    expect(imported.bookmark?.hasSnapshot).toBe(false);
    expect(imported.bookmark).toMatchObject({ summary: '', excerpt: '简短预览摘要' });
    expect(imported.bookmark?.note).toBe('手机端随手记的备注');
    expect(imported.bookmark?.readStatus).toBe('read');

    // 待补抓清单包含 810:1
    expect((await getBookmarksNeedingSnapshotBackfill(10, db)).map((b) => b.id)).toEqual(['810:1']);

    // 2. 补抓完整正文快照后 hasSnapshot 变为 true，并移出待补抓清单
    const saved = await saveBackfilledSnapshot(
      '810:1',
      '## 完整离线正文\n\n含代码块与步骤。',
      undefined,
      db,
    );
    expect(saved?.snapshotBytes).toBeGreaterThan(0);
    expect(await getSnapshotMarkdown('810:1', db)).toContain('完整离线正文');
    expect(await getBookmarksNeedingSnapshotBackfill(10, db)).toHaveLength(0);

    const current = await db.bookmarks.get('810:1');
    expect(current).toMatchObject({ summary: '', excerpt: '简短预览摘要', hasSnapshot: true });
    const legacy = { ...current!, excerpt: undefined, summary: '旧版文字' };
    await db.bookmarks.put(legacy);
    expect(await db.bookmarks.get(legacy.id)).toMatchObject({
      summary: '',
      excerpt: '旧版文字',
      updatedAt: legacy.updatedAt,
    });
    await db.bookmarks.put({ ...legacy, aiStatus: 'done' });
    expect(await db.bookmarks.get(legacy.id)).toMatchObject({
      summary: '',
      legacySummary: '旧版文字',
    });
    await db.bookmarks.put({ ...legacy, aiStatus: 'done', contentType: 'guide' });
    expect(await db.bookmarks.get(legacy.id)).toMatchObject({ summary: '旧版文字', excerpt: '' });

    // 3. 移入回收站后再次增量导入：绝不复活回收站记录
    await softDeleteBookmark('810:1', db);
    const repeatWhileTrashed = await importNativeBookmarkRecord(
      {
        topicId: 810,
        postNumber: 1,
        url: 'https://linux.do/t/topic/810',
        title: '手机导入测试帖',
        author: 'alice',
        discourseCategory: '开发调优',
        excerpt: '同步补齐的摘录',
        discourseTags: [],
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        createdAt: 1700000000000,
      },
      db,
    );
    expect(repeatWhileTrashed.status).toBe('existing');
    expect(await db.bookmarks.get('810:1')).toMatchObject({
      summary: '旧版文字',
      excerpt: '同步补齐的摘录',
    });
    expect((await db.bookmarks.get('810:1'))?.deletedAt).toBeTypeOf('number');

    // 4. 永久删除返回 wasNative=true；进入 ignoredIds 后后续增量同步彻底忽略不复活
    const delRes = await deleteBookmark('810:1', db);
    expect(delRes.wasNative).toBe(true);
    const ignoredRes = await importNativeBookmarkRecord(
      {
        topicId: 810,
        postNumber: 1,
        url: 'https://linux.do/t/topic/810',
        title: '手机导入测试帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        createdAt: 1700000000000,
        ignoredIds: new Set(['810:1']),
      },
      db,
    );
    expect(ignoredRes.status).toBe('ignored');
    expect(await db.bookmarks.get('810:1')).toBeUndefined();

    // 5. 404 不可补抓项标记失效后不再出现在待补抓清单
    await importNativeBookmarkRecord(
      {
        topicId: 811,
        postNumber: 1,
        url: 'https://linux.do/t/topic/811',
        title: '已失效老帖',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        readStatus: 'read',
        source: 'native-import',
        aiStatus: 'skipped',
        createdAt: 1700000001000,
      },
      db,
    );
    await markSnapshotBackfillUnavailable('811:1', 'deleted', db);
    expect((await db.bookmarks.get('811:1'))?.aliveStatus).toBe('deleted');
    expect(await getBookmarksNeedingSnapshotBackfill(10, db)).toHaveLength(0);

    // 6. 补抓快照同步写入真实原帖发帖时间 postCreatedAt，且再次导入不会覆盖已有 postCreatedAt
    const postTs = Date.parse('2025-02-20T09:30:00.000Z');
    await importNativeBookmarkRecord(
      {
        topicId: 812,
        postNumber: 1,
        url: 'https://linux.do/t/topic/812',
        title: '带发帖时间的补抓验证帖',
        author: 'carol',
        discourseCategory: '开发调优',
        discourseTags: [],
        readStatus: 'read',
        source: 'native-import',
        aiStatus: 'skipped',
        createdAt: 1700000002000,
      },
      db,
    );
    await saveBackfilledSnapshot('812:1', '# 补抓正文更新', { postCreatedAt: postTs }, db);
    expect((await db.bookmarks.get('812:1'))?.postCreatedAt).toBe(postTs);
    await importNativeBookmarkRecord(
      {
        topicId: 812,
        postNumber: 1,
        url: 'https://linux.do/t/topic/812',
        title: '带发帖时间的补抓验证帖',
        author: 'carol',
        discourseCategory: '开发调优',
        discourseTags: [],
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        postCreatedAt: Date.parse('2026-01-01T00:00:00.000Z'),
        createdAt: 1700000002000,
      },
      db,
    );
    expect((await db.bookmarks.get('812:1'))?.postCreatedAt).toBe(postTs);
  });

  it('同帖新收藏与原生导入自动继承同帖已有分类，并支持一键统一历史跨分类楼层', async () => {
    // 1. 主楼先归入「教程攻略」
    await upsertBookmarkWithSnapshot(
      {
        topicId: 910,
        postNumber: 1,
        url: 'https://linux.do/t/topic/910',
        title: '同帖分类继承测试',
        author: 'op',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'guides',
        snapshotMarkdown: '主楼正文',
      },
      db,
    );

    // 2. 新收藏同帖 #14 楼未指定 folderId → 自动直接落入 guides（绝不进 inbox）
    const replyRes = await upsertBookmarkWithSnapshot(
      {
        topicId: 910,
        postNumber: 14,
        url: 'https://linux.do/t/topic/910/14',
        title: '同帖分类继承测试',
        author: 'helper',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '14楼补充',
      },
      db,
    );
    expect(replyRes.bookmark.folderId).toBe('guides');
    expect(await resolveTopicExistingFolderId(910, '910:99', db)).toBe('guides');

    // 3. 原生书签导入同帖 #28 楼 → 同样自动继承 guides
    const nativeRes = await importNativeBookmarkRecord(
      {
        topicId: 910,
        postNumber: 28,
        url: 'https://linux.do/t/topic/910/28',
        title: '同帖分类继承测试',
        author: 'helper2',
        discourseCategory: '开发调优',
        discourseTags: [],
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        createdAt: Date.now(),
      },
      db,
    );
    expect(nativeRes.status).toBe('imported');
    expect(nativeRes.bookmark?.folderId).toBe('guides');

    // 4. 模拟历史跨分类：把 #28 移到 tools，然后调用 unifyTopicBookmarksFolder 统一归入 ai
    await db.bookmarks.update('910:28', { folderId: 'tools' });
    const moved = await unifyTopicBookmarksFolder(910, 'ai', db);
    expect(moved).toBe(3);

    const activeFloors = await getActiveBookmarksByTopic(910, db);
    expect(activeFloors.map((b) => b.postNumber)).toEqual([1, 14, 28]);
    expect(activeFloors.every((b) => b.folderId === 'ai')).toBe(true);
  });

  it('【性能压测】5,000 条热表收藏读取与中文全文检索保持毫秒级响应', async () => {
    const now = Date.now();
    const bulk: BookmarkRecord[] = Array.from({ length: 5000 }, (_, i) => ({
      id: `${100000 + i}:1`,
      topicId: 100000 + i,
      postNumber: 1,
      url: `https://linux.do/t/topic/${100000 + i}`,
      title:
        i === 4321
          ? '独一无二的边缘计算 KV 分布式图床实战教程'
          : `Linux.do 技术讨论帖 #${i} 关于 Docker 与容器网络调优`,
      author: `user_${i % 50}`,
      discourseCategory: i % 2 === 0 ? '开发调优' : '前沿快讯',
      discourseTags: i % 3 === 0 ? ['docker', 'linux'] : ['ai'],
      folderId: 'guides',
      tags: ['技术'],
      summary: `第 ${i} 篇摘要内容`,
      contentType: 'guide',
      timeliness: 'evergreen',
      extractedLinks: [],
      aiStatus: 'done',
      readStatus: 'unread',
      aliveStatus: 'alive',
      hasSnapshot: false,
      snapshotSizeBytes: 0,
      createdAt: now - i * 1000,
      updatedAt: now - i * 1000,
    }));

    await db.bookmarks.bulkPut(bulk);

    const readStart = performance.now();
    const loaded = await db.bookmarks.orderBy('createdAt').reverse().toArray();
    const readMs = performance.now() - readStart;
    expect(loaded).toHaveLength(5000);
    expect(readMs).toBeLessThan(1500);

    const engine = new BookmarkSearchEngine();
    engine.rebuild(loaded);

    const searchStart = performance.now();
    const hits = engine.searchIds('边缘计算 图床');
    const searchMs = performance.now() - searchStart;

    expect(hits[0]).toBe('104321:1');
    expect(searchMs).toBeLessThan(100);
  });

  it('原生首次导入独立记录 importedAt 与 source，重复同步/更新不覆盖，旧记录不补造时间', async () => {
    const oldForumCreatedAt = Date.parse('2023-08-15T10:00:00.000Z');
    const beforeImport = Date.now();
    const first = await importNativeBookmarkRecord(
      {
        topicId: 960,
        postNumber: 1,
        url: 'https://linux.do/t/topic/960',
        title: '历史原生收藏帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['linux'],
        excerpt: '原站摘录',
        readStatus: 'read',
        source: 'native-import',
        aiStatus: 'skipped',
        createdAt: oldForumCreatedAt,
      },
      db,
    );
    const afterImport = Date.now();
    expect(first.status).toBe('imported');
    expect(first.bookmark?.source).toBe('native-import');
    expect(first.bookmark?.createdAt).toBe(oldForumCreatedAt);
    expect(first.bookmark?.importedAt).toBeGreaterThanOrEqual(beforeImport);
    expect(first.bookmark?.importedAt).toBeLessThanOrEqual(afterImport);
    const originalImportedAt = first.bookmark!.importedAt!;

    // 重复以 native-sync 同步、补抓正文、修改批注、软删恢复均不改变首次 importedAt 或原始 source
    await new Promise((resolve) => setTimeout(resolve, 10));
    const resync = await importNativeBookmarkRecord(
      {
        topicId: 960,
        postNumber: 1,
        url: 'https://linux.do/t/topic/960',
        title: '历史原生收藏帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['linux'],
        note: '补充备注',
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        createdAt: oldForumCreatedAt,
      },
      db,
    );
    expect(resync.status).toBe('existing');
    expect(resync.bookmark?.source).toBe('native-import');
    expect(resync.bookmark?.importedAt).toBe(originalImportedAt);

    await saveBackfilledSnapshot('960:1', '# 补抓正文', undefined, db);
    await updateBookmarkNote('960:1', '手写批注', db);
    await softDeleteBookmark('960:1', db);
    await restoreBookmark('960:1', db);
    const afterUpdates = await db.bookmarks.get('960:1');
    expect(afterUpdates?.source).toBe('native-import');
    expect(afterUpdates?.importedAt).toBe(originalImportedAt);

    // 插件直接收藏记录 source='inpage' 且不写 importedAt；后续原生同步也不改写 source 或补造 importedAt
    const inpage = await upsertBookmarkWithSnapshot(
      {
        topicId: 961,
        postNumber: 1,
        url: 'https://linux.do/t/topic/961',
        title: '插件直接收藏帖',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '正文',
      },
      db,
    );
    expect(inpage.bookmark.source).toBe('inpage');
    expect(inpage.bookmark.importedAt).toBeUndefined();

    await importNativeBookmarkRecord(
      {
        topicId: 961,
        postNumber: 1,
        url: 'https://linux.do/t/topic/961',
        title: '插件直接收藏帖',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        createdAt: oldForumCreatedAt,
      },
      db,
    );
    const afterInpageSync = await db.bookmarks.get('961:1');
    expect(afterInpageSync?.source).toBe('inpage');
    expect(afterInpageSync?.importedAt).toBeUndefined();

    // 旧版无 source / 无 importedAt 记录遇到原生同步时：不补造 importedAt、不改写未知 source
    await db.bookmarks.put({
      id: '962:1',
      topicId: 962,
      postNumber: 1,
      url: 'https://linux.do/t/topic/962',
      title: '无来源旧记录',
      author: 'legacy',
      discourseCategory: '',
      discourseTags: [],
      folderId: 'inbox',
      tags: [],
      summary: '',
      contentType: 'other',
      timeliness: 'evergreen',
      extractedLinks: [],
      aiStatus: 'skipped',
      readStatus: 'read',
      aliveStatus: 'alive',
      hasSnapshot: false,
      snapshotSizeBytes: 0,
      createdAt: oldForumCreatedAt,
      updatedAt: oldForumCreatedAt,
    });
    await importNativeBookmarkRecord(
      {
        topicId: 962,
        postNumber: 1,
        url: 'https://linux.do/t/topic/962',
        title: '无来源旧记录',
        author: 'legacy',
        discourseCategory: '开发调优',
        discourseTags: [],
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        createdAt: oldForumCreatedAt,
      },
      db,
    );
    const legacyAfterSync = await db.bookmarks.get('962:1');
    expect(legacyAfterSync?.source).toBeUndefined();
    expect(legacyAfterSync?.importedAt).toBeUndefined();
  });
});
