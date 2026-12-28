import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import {
  clearAllSnapshots,
  createFolder,
  deleteBookmark,
  deleteFolder,
  getSnapshotMarkdown,
  getStorageStats,
  getTopicBookmarkStatuses,
  toggleBookmarkStar,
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
});
