import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import { deleteBookmark, upsertBookmarkWithSnapshot } from '@/core/db/repository';
import { sha256Hex } from '@/core/media/hash';
import { saveArchivedMediaForBookmark } from '@/core/media/repository';
import type { SyncAdapter } from '@/core/sync/adapter';
import { executeSmartCloudSync } from '@/core/sync/coordinator';
import type { VaultBackupPayload } from '@/core/sync/exporter';
import type { MediaSyncManifest } from '@/core/sync/media-sync';
import {
  clearRemoteWebdavMedia,
  pruneRemoteUnreferencedMediaFiles,
} from '@/core/sync/media-sync';
import { removeMediaForBookmark } from '@/core/media/repository';
import { deriveWebdavMediaDirPath, deriveWebdavMediaManifestPath } from '@/core/sync/presets';
import { DEFAULT_SETTINGS, type AppSettings } from '@/types';

function makeImageBytes(seed: number, len = 256): Uint8Array {
  const bytes = new Uint8Array(len);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes[16] = seed;
  return bytes;
}

function makeWebdavSettings(syncMedia = true): AppSettings {
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    sync: {
      ...structuredClone(DEFAULT_SETTINGS.sync),
      provider: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'u',
      webdavPassword: 'p',
      webdavPath: '/dokeep/backup.json',
      syncMedia,
    },
  };
}

function createInMemoryWebdavAdapter() {
  let payload: VaultBackupPayload | null = null;
  let manifest: MediaSyncManifest | null = null;
  const blobs = new Map<string, Uint8Array>();

  const pushAssetSpy = vi.fn(async (hash: string, ext: string, bytes: Uint8Array) => {
    blobs.set(`${hash}.${ext}`, new Uint8Array(bytes));
  });
  const pullAssetSpy = vi.fn(async (hash: string, ext: string) => {
    const found = blobs.get(`${hash}.${ext}`);
    return found ? new Uint8Array(found) : null;
  });
  const pushManifestSpy = vi.fn(async (m: MediaSyncManifest) => {
    manifest = structuredClone(m);
  });

  const adapter: SyncAdapter = {
    name: 'MockWebDAV',
    async pull() {
      return payload ? structuredClone(payload) : null;
    },
    async pullWithMeta() {
      return {
        payload: payload ? structuredClone(payload) : null,
        revision: payload?.syncRevision ? String(payload.syncRevision) : undefined,
      };
    },
    async push(next) {
      payload = structuredClone(next);
    },
    async pushWithMeta(next) {
      payload = structuredClone(next);
      return { revision: next.syncRevision ? String(next.syncRevision) : '1' };
    },
    async pullMediaManifest() {
      return manifest ? structuredClone(manifest) : null;
    },
    pushMediaManifest: pushManifestSpy,
    async hasMediaAsset(hash, ext) {
      return blobs.has(`${hash}.${ext}`);
    },
    pullMediaAsset: pullAssetSpy,
    pushMediaAsset: pushAssetSpy,
  };

  return {
    adapter,
    blobs,
    pushAssetSpy,
    pullAssetSpy,
    pushManifestSpy,
    getManifest: () => manifest,
    setManifest: (m: MediaSyncManifest | null) => {
      manifest = m;
    },
    getPayload: () => payload,
  };
}

describe('WebDAV immutable media sync', () => {
  let dbA: VaultDatabase;
  let dbB: VaultDatabase;

  beforeEach(() => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    dbA = createVaultDb(`test_media_sync_a_${suffix}`);
    dbB = createVaultDb(`test_media_sync_b_${suffix}`);
  });

  afterEach(async () => {
    await dbA.delete();
    await dbB.delete();
  });

  it('正确派生伴生媒体清单路径与不可变目录路径', () => {
    expect(deriveWebdavMediaManifestPath('/dokeep/backup.json')).toBe('/dokeep/backup.media.json');
    expect(deriveWebdavMediaDirPath('/dokeep/backup.json')).toBe('/dokeep/media');
    expect(deriveWebdavMediaManifestPath('custom/vault.json')).toBe('/custom/vault.media.json');
    expect(deriveWebdavMediaDirPath('custom/vault.json')).toBe('/custom/media');
  });

  it('设备 A 推送 → 重复同步跳过已上传哈希 → 设备 B 拉取完整恢复', async () => {
    const remote = createInMemoryWebdavAdapter();
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 1001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/1001',
        title: '跨设备同步测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![fig](https://cdn.example.com/fig.png)',
      },
      dbA,
    );
    const bytes = makeImageBytes(42, 320);
    const hash = await sha256Hex(bytes);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/fig.png',
        normalizedUrl: 'https://cdn.example.com/fig.png',
        order: 0,
        assetHash: hash,
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 1024,
        width: 800,
        height: 600,
      },
      dbA,
    );

    const res1 = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(res1.ok).toBe(true);
    expect(res1.mediaPushed).toBe(1);
    expect(remote.pushAssetSpy).toHaveBeenCalledTimes(1);
    expect(remote.getPayload()?.mediaManifestDigest).toBeTruthy();

    // 设备 A 重复同步：无变化，跳过上传
    const res2 = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(res2.ok).toBe(true);
    expect(res2.mediaPushed).toBe(0);
    expect(remote.pushAssetSpy).toHaveBeenCalledTimes(1);

    // 设备 B 从空库拉取：完整恢复书签 + 图片资产 + 热表统计
    const resB = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbB,
    });
    expect(resB.ok).toBe(true);
    expect(resB.mediaPulled).toBe(1);
    expect(await dbB.mediaAssets.count()).toBe(1);
    expect(await dbB.bookmarkMedia.count()).toBe(1);
    expect((await dbB.bookmarks.get(bookmark.id))?.archivedImageCount).toBe(1);
  });

  it('SHA-256 损坏校验：远端返回被篡改字节时拒绝落库', async () => {
    const remote = createInMemoryWebdavAdapter();
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 1002,
        postNumber: 1,
        url: 'https://linux.do/t/topic/1002',
        title: '损坏校验测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![bad](https://cdn.example.com/bad.png)',
      },
      dbA,
    );
    const bytes = makeImageBytes(11, 200);
    const hash = await sha256Hex(bytes);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/bad.png',
        normalizedUrl: 'https://cdn.example.com/bad.png',
        order: 0,
        assetHash: hash,
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 500,
        width: 100,
        height: 100,
      },
      dbA,
    );

    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });

    // 篡改远端字节
    const key = `${hash}.webp`;
    const corrupted = new Uint8Array(bytes);
    corrupted[20] = (corrupted[20] ?? 0) ^ 0xff;
    remote.blobs.set(key, corrupted);

    const resB = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbB,
    });
    expect(resB.ok).toBe(true);
    expect(resB.mediaPulled).toBe(0);
    expect(resB.mediaWarnings?.length).toBeGreaterThan(0);
    expect(await dbB.mediaAssets.count()).toBe(0);
    expect(await dbB.bookmarkMedia.count()).toBe(0);
  });

  it('尊重本地墓碑：已永久删除的书签图片绝不复活', async () => {
    const remote = createInMemoryWebdavAdapter();
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 1003,
        postNumber: 1,
        url: 'https://linux.do/t/topic/1003',
        title: '墓碑测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![tomb](https://cdn.example.com/tomb.png)',
      },
      dbA,
    );
    const bytes = makeImageBytes(55, 180);
    const hash = await sha256Hex(bytes);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/tomb.png',
        normalizedUrl: 'https://cdn.example.com/tomb.png',
        order: 0,
        assetHash: hash,
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 500,
        width: 100,
        height: 100,
      },
      dbA,
    );
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });

    // 在设备 B 上先创建并永久删除该书签（写入墓碑，时间戳晚于清单 createdAt）
    await upsertBookmarkWithSnapshot(
      {
        topicId: 1003,
        postNumber: 1,
        url: 'https://linux.do/t/topic/1003',
        title: '墓碑测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '正文',
      },
      dbB,
    );
    await new Promise((r) => setTimeout(r, 15));
    await deleteBookmark(bookmark.id, dbB);

    const resB = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbB,
    });
    expect(resB.ok).toBe(true);
    expect(await dbB.mediaAssets.count()).toBe(0);
    expect(await dbB.bookmarkMedia.count()).toBe(0);
  });

  it('导入/合并轻量备份时绝不继承远端 archivedImageCount / archivedImageBytes 假计数，导出时也剥离', async () => {
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 2001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/2001',
        title: '假计数隔离测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '正文',
      },
      dbA,
    );
    const bytes = makeImageBytes(77, 300);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/only-on-a.png',
        normalizedUrl: 'https://cdn.example.com/only-on-a.png',
        order: 0,
        assetHash: await sha256Hex(bytes),
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 600,
        width: 200,
        height: 200,
      },
      dbA,
    );

    const { buildSanitizedBackupPayload, mergeBackupPayload } = await import('@/core/sync/exporter');
    const exported = await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: false });
    expect(exported.bookmarks[0]?.archivedImageCount).toBeUndefined();
    expect(exported.bookmarks[0]?.archivedImageBytes).toBeUndefined();

    // 模拟外部旧包仍携带假计数 archivedImageCount: 5 / archivedImageBytes: 99999
    const forgedPayload: VaultBackupPayload = {
      ...exported,
      bookmarks: exported.bookmarks.map((b) => ({
        ...b,
        archivedImageCount: 5,
        archivedImageBytes: 99999,
      })),
    };
    await mergeBackupPayload(forgedPayload, dbB);
    const importedOnB = await dbB.bookmarks.get(bookmark.id);
    expect(importedOnB?.archivedImageCount ?? 0).toBe(0);
    expect(importedOnB?.archivedImageBytes ?? 0).toBe(0);
  });

  it('开启 syncMedia 但 0 张本地图且远端无 mediaManifestDigest 时，重复 merge 跳过无意义 PUT', async () => {
    const remote = createInMemoryWebdavAdapter();
    await upsertBookmarkWithSnapshot(
      {
        topicId: 2002,
        postNumber: 1,
        url: 'https://linux.do/t/topic/2002',
        title: '无图同步测试',
        author: 'bob',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '纯文字内容',
      },
      dbA,
    );

    const res1 = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(res1.ok).toBe(true);
    expect(res1.skippedPush).toBe(false);

    const res2 = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(res2.ok).toBe(true);
    expect(res2.skippedPush).toBe(true);
    expect(remote.pushManifestSpy).not.toHaveBeenCalled();
  });

  it('Pull 阶段媒体拉取异常时，Push 阶段跳过覆盖远端 backup.media.json', async () => {
    const remote = createInMemoryWebdavAdapter();
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 2003,
        postNumber: 1,
        url: 'https://linux.do/t/topic/2003',
        title: '弱网防覆写测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![img](https://cdn.example.com/a.png)',
      },
      dbA,
    );
    const bytes = makeImageBytes(88, 220);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/a.png',
        normalizedUrl: 'https://cdn.example.com/a.png',
        order: 0,
        assetHash: await sha256Hex(bytes),
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 500,
        width: 100,
        height: 100,
      },
      dbA,
    );
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    remote.pushManifestSpy.mockClear();

    // 设备 B 模拟拉取媒体资产抛错（弱网），验证不会用本地空/不完整集合覆盖远端清单
    remote.pullAssetSpy.mockRejectedValueOnce(new Error('network timeout'));
    const resB = await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbB,
    });
    expect(resB.ok).toBe(true);
    expect(remote.pushManifestSpy).not.toHaveBeenCalled();
    expect(resB.mediaWarnings?.some((w) => w.includes('跳过推送媒体清单'))).toBe(true);
  });

  it('单帖释放图片后双向同步不再复活，并从远端 backup.media.json 移除该帖', async () => {
    const remote = createInMemoryWebdavAdapter();
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 3001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/3001',
        title: '单帖释放防复活测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![img](https://cdn.example.com/r1.png)',
      },
      dbA,
    );
    const bytes = makeImageBytes(91, 240);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/r1.png',
        normalizedUrl: 'https://cdn.example.com/r1.png',
        order: 0,
        assetHash: await sha256Hex(bytes),
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 600,
        width: 200,
        height: 200,
      },
      dbA,
    );

    // A 上传 → B 拉取
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbB,
    });
    expect((await dbB.bookmarks.get(bookmark.id))?.archivedImageCount).toBe(1);

    // A 主动释放该帖图片 → 产生 removed 墓碑并回收资产
    await new Promise((r) => setTimeout(r, 10));
    await removeMediaForBookmark(bookmark.id, undefined, dbA);
    expect(await dbA.mediaAssets.count()).toBe(0);

    // A 再次双向同步：不复活，且远端清单中移除映射并携带 removals
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(await dbA.mediaAssets.count()).toBe(0);
    expect(remote.getManifest()?.mappings).toHaveLength(0);
    expect(remote.getManifest()?.removals).toHaveLength(1);

    // B 同步后也同步释放该帖图片
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbB,
    });
    expect(await dbB.mediaAssets.count()).toBe(0);
    expect((await dbB.bookmarks.get(bookmark.id))?.archivedImageCount).toBe(0);
  });

  it('单图移除后双向同步不复活，重新留档后可恢复', async () => {
    const remote = createInMemoryWebdavAdapter();
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 3002,
        postNumber: 1,
        url: 'https://linux.do/t/topic/3002',
        title: '单图移除与恢复测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![a](https://cdn.example.com/1.png) ![b](https://cdn.example.com/2.png)',
      },
      dbA,
    );
    const bytes1 = makeImageBytes(1, 200);
    const bytes2 = makeImageBytes(2, 200);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/1.png',
        normalizedUrl: 'https://cdn.example.com/1.png',
        order: 0,
        assetHash: await sha256Hex(bytes1),
        mimeType: 'image/webp',
        bytes: bytes1,
        originalSizeBytes: 500,
        width: 100,
        height: 100,
      },
      dbA,
    );
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/2.png',
        normalizedUrl: 'https://cdn.example.com/2.png',
        order: 1,
        assetHash: await sha256Hex(bytes2),
        mimeType: 'image/webp',
        bytes: bytes2,
        originalSizeBytes: 500,
        width: 100,
        height: 100,
      },
      dbA,
    );
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });

    await new Promise((r) => setTimeout(r, 10));
    await removeMediaForBookmark(bookmark.id, 'https://cdn.example.com/1.png', dbA);
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(remote.getManifest()?.mappings.map((m) => m.normalizedUrl)).toEqual([
      'https://cdn.example.com/2.png',
    ]);

    // 重新留档 1.png 后，恢复为 saved 并重新同步回远端清单
    await new Promise((r) => setTimeout(r, 10));
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/1.png',
        normalizedUrl: 'https://cdn.example.com/1.png',
        order: 0,
        assetHash: await sha256Hex(bytes1),
        mimeType: 'image/webp',
        bytes: bytes1,
        originalSizeBytes: 500,
        width: 100,
        height: 100,
      },
      dbA,
    );
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(remote.getManifest()?.mappings).toHaveLength(2);
    expect(remote.getManifest()?.removals ?? []).toHaveLength(0);
  });

  it('clearRemoteWebdavMedia 彻底清空远端文件、清单并清除 mediaManifestDigest', async () => {
    const remote = createInMemoryWebdavAdapter();
    const deleteAssetSpy = vi.fn(async (hash: string, ext: string) => {
      remote.blobs.delete(`${hash}.${ext}`);
      return true;
    });
    const deleteManifestSpy = vi.fn(async () => {
      remote.setManifest(null);
      return true;
    });
    remote.adapter.deleteMediaAsset = deleteAssetSpy;
    remote.adapter.deleteMediaManifest = deleteManifestSpy;
    remote.adapter.listRemoteMediaFiles = async () => ({
      supported: true,
      files: [...remote.blobs.keys()].map((name) => {
        const [hash, ext] = name.split('.');
        return { name, hash: hash!, ext: ext! };
      }),
    });

    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 3003,
        postNumber: 1,
        url: 'https://linux.do/t/topic/3003',
        title: '清空云端测试',
        author: 'alice',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '![img](https://cdn.example.com/c.png)',
      },
      dbA,
    );
    const bytes = makeImageBytes(3, 180);
    await saveArchivedMediaForBookmark(
      {
        bookmarkId: bookmark.id,
        originalUrl: 'https://cdn.example.com/c.png',
        normalizedUrl: 'https://cdn.example.com/c.png',
        order: 0,
        assetHash: await sha256Hex(bytes),
        mimeType: 'image/webp',
        bytes,
        originalSizeBytes: 500,
        width: 100,
        height: 100,
      },
      dbA,
    );
    await executeSmartCloudSync({
      direction: 'merge',
      settings: makeWebdavSettings(true),
      adapter: remote.adapter,
      db: dbA,
    });
    expect(remote.blobs.size).toBe(1);
    expect(remote.getPayload()?.mediaManifestDigest).toBeTruthy();

    const clearRes = await clearRemoteWebdavMedia({ adapter: remote.adapter });
    expect(clearRes.remoteDeleted).toBe(1);
    expect(clearRes.remoteFailed).toBe(0);
    expect(remote.blobs.size).toBe(0);
    expect(remote.getManifest()).toBeNull();
    expect(remote.getPayload()?.mediaManifestDigest).toBeUndefined();
  });

  it('pruneRemoteUnreferencedMediaFiles 仅删除未引用冗余文件，并在不支持 PROPFIND 时友好返回', async () => {
    const remote = createInMemoryWebdavAdapter();
    const keepBytes = makeImageBytes(10, 120);
    const keepHash = await sha256Hex(keepBytes);
    const orphanHash = 'f'.repeat(64);
    remote.blobs.set(`${keepHash}.webp`, keepBytes);
    remote.blobs.set(`${orphanHash}.webp`, makeImageBytes(99, 120));
    remote.setManifest({
      version: 1,
      exportedAt: Date.now(),
      digest: 'abc',
      assets: [
        {
          hash: keepHash,
          mimeType: 'image/webp',
          sizeBytes: 120,
          originalSizeBytes: 240,
          width: 100,
          height: 100,
        },
      ],
      mappings: [],
    });

    remote.adapter.deleteMediaAsset = vi.fn(async (hash: string, ext: string) => {
      remote.blobs.delete(`${hash}.${ext}`);
      return true;
    });
    remote.adapter.listRemoteMediaFiles = async () => ({
      supported: true,
      files: [
        { name: `${keepHash}.webp`, hash: keepHash, ext: 'webp' },
        { name: `${orphanHash}.webp`, hash: orphanHash, ext: 'webp' },
      ],
    });

    const pruneRes = await pruneRemoteUnreferencedMediaFiles({ adapter: remote.adapter, db: dbA });
    expect(pruneRes.ok).toBe(true);
    expect(pruneRes.deleted).toBe(1);
    expect(remote.blobs.has(`${keepHash}.webp`)).toBe(true);
    expect(remote.blobs.has(`${orphanHash}.webp`)).toBe(false);

    // 不支持 PROPFIND 时返回友好提示
    remote.adapter.listRemoteMediaFiles = async () => ({ supported: false, files: [] });
    const unsupportedRes = await pruneRemoteUnreferencedMediaFiles({
      adapter: remote.adapter,
      db: dbA,
    });
    expect(unsupportedRes.ok).toBe(false);
    expect(unsupportedRes.unsupported).toBe(true);
    expect(unsupportedRes.error).toContain('PROPFIND');
  });
});
