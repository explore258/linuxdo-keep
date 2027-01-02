import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import {
  deleteBookmark,
  emptyTrash,
  getStorageStats,
  restoreBookmark,
  softDeleteBookmark,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { sha256Hex } from '@/core/media/hash';
import {
  clearAllArchivedMedia,
  gcOrphanMediaAssets,
  getBookmarkMediaMap,
  getTopMediaConsumers,
  removeMediaForBookmark,
  saveArchivedMediaForBookmark,
} from '@/core/media/repository';

function makeFakePng(seed: number, length = 128): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes[12] = seed;
  return bytes;
}

describe('media repository & lifecycle GC', () => {
  let db: VaultDatabase;

  beforeEach(() => {
    db = createVaultDb(`test_media_${Date.now()}_${Math.random().toString(36).slice(2)}`);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('相同图片跨收藏 SHA-256 去重仅存 1 份字节，引用计数归零才释放', async () => {
    const b1 = await upsertBookmarkWithSnapshot(
      {
        topicId: 101,
        postNumber: 1,
        url: 'https://linux.do/t/topic/101',
        title: '帖子一',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![img](https://img.test/shared.png)',
      },
      db,
    );
    const b2 = await upsertBookmarkWithSnapshot(
      {
        topicId: 102,
        postNumber: 1,
        url: 'https://linux.do/t/topic/102',
        title: '帖子二',
        author: 'bob',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![img](https://img.test/shared-copy.png)',
      },
      db,
    );

    const bytes = makeFakePng(7, 512);
    const hash = await sha256Hex(bytes);

    const s1 = await saveArchivedMediaForBookmark(
      {
        bookmarkId: b1.bookmark.id,
        originalUrl: 'https://img.test/shared.png',
        normalizedUrl: 'https://img.test/shared.png',
        order: 0,
        assetHash: hash,
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 2048,
        width: 800,
        height: 600,
      },
      db,
    );
    expect(s1.reusedAsset).toBe(false);

    const s2 = await saveArchivedMediaForBookmark(
      {
        bookmarkId: b2.bookmark.id,
        originalUrl: 'https://img.test/shared-copy.png',
        normalizedUrl: 'https://img.test/shared-copy.png',
        order: 0,
        assetHash: hash,
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 2048,
        width: 800,
        height: 600,
      },
      db,
    );
    expect(s2.reusedAsset).toBe(true);

    const stats = await getStorageStats(db);
    expect(stats.mediaAssetCount).toBe(1);
    expect(stats.mediaMappingCount).toBe(2);
    expect(stats.mediaTotalBytes).toBe(512);
    expect(stats.mediaOriginalTotalBytes).toBe(2048);

    // 移除帖子一的图片后，帖子二仍引用，资产不得删除
    const rm1 = await removeMediaForBookmark(b1.bookmark.id, undefined, db);
    expect(rm1.freedAssets).toBe(0);
    expect(await db.mediaAssets.count()).toBe(1);
    expect((await db.bookmarks.get(b1.bookmark.id))?.archivedImageCount).toBe(0);

    // 移除帖子二的图片后，引用归零立即删除资产
    const rm2 = await removeMediaForBookmark(b2.bookmark.id, undefined, db);
    expect(rm2.freedAssets).toBe(1);
    expect(rm2.freedBytes).toBe(512);
    expect(await db.mediaAssets.count()).toBe(0);
  });

  it('软删除保留图片映射可恢复；永久删除与清空回收站联动清理', async () => {
    const b1 = await upsertBookmarkWithSnapshot(
      {
        topicId: 201,
        postNumber: 1,
        url: 'https://linux.do/t/topic/201',
        title: '软删测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![a](https://img.test/a.png)',
      },
      db,
    );
    const bytes = makeFakePng(1, 300);
    const hash = await sha256Hex(bytes);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: b1.bookmark.id,
        originalUrl: 'https://img.test/a.png',
        normalizedUrl: 'https://img.test/a.png',
        order: 0,
        assetHash: hash,
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 900,
        width: 400,
        height: 300,
      },
      db,
    );

    await softDeleteBookmark(b1.bookmark.id, db);
    // GC 不得误删回收站书签的图片
    const gcRes = await gcOrphanMediaAssets(db);
    expect(gcRes.removedMappings).toBe(0);
    expect(gcRes.removedAssets).toBe(0);

    await restoreBookmark(b1.bookmark.id, db);
    const mapAfterRestore = await getBookmarkMediaMap(b1.bookmark.id, db);
    expect(mapAfterRestore.has('https://img.test/a.png')).toBe(true);

    // 永久删除联动清理
    await deleteBookmark(b1.bookmark.id, db);
    expect(await db.bookmarkMedia.count()).toBe(0);
    expect(await db.mediaAssets.count()).toBe(0);

    // 清空回收站联动清理
    const b2 = await upsertBookmarkWithSnapshot(
      {
        topicId: 202,
        postNumber: 1,
        url: 'https://linux.do/t/topic/202',
        title: '清空回收站测试',
        author: 'bob',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![b](https://img.test/b.png)',
      },
      db,
    );
    const bytes2 = makeFakePng(2, 400);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: b2.bookmark.id,
        originalUrl: 'https://img.test/b.png',
        normalizedUrl: 'https://img.test/b.png',
        order: 0,
        assetHash: await sha256Hex(bytes2),
        mimeType: 'image/webp',
        bytes: bytes2,
        originalSizeBytes: 1200,
        width: 400,
        height: 300,
      },
      db,
    );
    await softDeleteBookmark(b2.bookmark.id, db);
    await emptyTrash(db);
    expect(await db.bookmarkMedia.count()).toBe(0);
    expect(await db.mediaAssets.count()).toBe(0);
  });

  it('getTopMediaConsumers 正确排序，clearAllArchivedMedia 清空图片但保留文字快照', async () => {
    const small = await upsertBookmarkWithSnapshot(
      {
        topicId: 301,
        postNumber: 1,
        url: 'https://linux.do/t/topic/301',
        title: '小图帖',
        author: 'a',
        discourseCategory: 'c',
        discourseTags: [],
        snapshotMarkdown: '正文一',
      },
      db,
    );
    const big = await upsertBookmarkWithSnapshot(
      {
        topicId: 302,
        postNumber: 1,
        url: 'https://linux.do/t/topic/302',
        title: '大图帖',
        author: 'b',
        discourseCategory: 'c',
        discourseTags: [],
        snapshotMarkdown: '正文二',
      },
      db,
    );

    const bSmall = makeFakePng(3, 150);
    const bBig = makeFakePng(4, 1500);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: small.bookmark.id,
        originalUrl: 'https://img.test/s.png',
        normalizedUrl: 'https://img.test/s.png',
        order: 0,
        assetHash: await sha256Hex(bSmall),
        mimeType: 'image/webp',
        bytes: bSmall,
        originalSizeBytes: 300,
        width: 100,
        height: 100,
      },
      db,
    );
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: big.bookmark.id,
        originalUrl: 'https://img.test/l.png',
        normalizedUrl: 'https://img.test/l.png',
        order: 0,
        assetHash: await sha256Hex(bBig),
        mimeType: 'image/webp',
        bytes: bBig,
        originalSizeBytes: 3000,
        width: 1000,
        height: 800,
      },
      db,
    );

    const top = await getTopMediaConsumers(10, db);
    expect(top.map((item) => item.bookmarkId)).toEqual([big.bookmark.id, small.bookmark.id]);
    expect(top[0]?.totalBytes).toBe(1500);

    const cleared = await clearAllArchivedMedia(db);
    expect(cleared.freedAssets).toBe(2);
    expect(cleared.freedBytes).toBe(1650);
    expect(await db.snapshots.count()).toBe(2);
    expect((await db.bookmarks.get(big.bookmark.id))?.archivedImageCount).toBe(0);
  });

  it('gcOrphanMediaAssets 清理无书签引用的映射与无引用资产', async () => {
    const bytes = makeFakePng(9, 256);
    const hash = await sha256Hex(bytes);
    await db.mediaAssets.put({
      hash,
      mimeType: 'image/webp',
      bytes,
      sizeBytes: 256,
      originalSizeBytes: 512,
      width: 200,
      height: 200,
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    });
    await db.bookmarkMedia.put({
      id: '999:1::deadbeef',
      bookmarkId: '999:1',
      originalUrl: 'https://img.test/orphan.png',
      normalizedUrl: 'https://img.test/orphan.png',
      assetHash: hash,
      order: 0,
      status: 'saved',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const gc = await gcOrphanMediaAssets(db);
    expect(gc.removedMappings).toBe(1);
    expect(gc.removedAssets).toBe(1);
    expect(gc.freedBytes).toBe(256);
  });
});
