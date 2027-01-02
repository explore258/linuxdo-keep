import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createVaultDb, ensureDefaultFolders } from '@/core/db';
import { compressText, decompressText } from '@/core/db/compression';
import { stampBookmarkFieldsFromRecord } from '@/core/db/merge-meta';
import { saveSettings } from '@/core/settings/store';
import { WebDavSyncAdapter } from '@/core/sync/adapter';
import { executeSmartCloudSync } from '@/core/sync/coordinator';
import { resetMutationSignalForTest } from '@/core/sync/mutation-signal';
import { getSyncRuntimeState } from '@/core/sync/runtime-state';
import { CLOUD_SYNC_PERIODIC_ALARM, CloudSyncManager } from '@/entrypoints/background/cloud-sync';
import { type AppSettings, type BookmarkRecord, DEFAULT_SETTINGS } from '@/types';

/** 内存有状态 WebDAV 服务器模拟器：支持真实 ETag、If-Match 412、MKCOL 与伴生快照文件 */
function createStatefulWebDavMock() {
  const files = new Map<string, { body: string; etag: string }>();
  const dirs = new Set<string>(['/dav']);
  let etagSeq = 0;
  let putCount = 0;
  let snapshotPutCount = 0;
  let mkcolCount = 0;
  let forceNext412Once = false;

  const getPath = (url: string) => new URL(url).pathname;

  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const pathname = getPath(url);
    const headers = new Headers(init?.headers);

    if (method === 'MKCOL') {
      mkcolCount += 1;
      dirs.add(pathname.replace(/\/+$/, ''));
      return new Response(null, { status: 201 });
    }

    if (method === 'GET') {
      const entry = files.get(pathname);
      if (!entry) return new Response('Not Found', { status: 404 });
      return new Response(entry.body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          ETag: entry.etag,
        },
      });
    }

    if (method === 'HEAD') {
      const entry = files.get(pathname);
      if (!entry) return new Response(null, { status: 404 });
      return new Response(null, { status: 200, headers: { ETag: entry.etag } });
    }

    if (method === 'PUT') {
      const parentDir = pathname.slice(0, pathname.lastIndexOf('/'));
      if (parentDir && !dirs.has(parentDir)) {
        return new Response('Parent Missing', { status: 409 });
      }

      const existing = files.get(pathname);
      const ifMatch = headers.get('If-Match');
      if (
        !pathname.endsWith('.snapshots.json') &&
        (forceNext412Once || (ifMatch && existing && ifMatch !== existing.etag))
      ) {
        forceNext412Once = false;
        return new Response('Precondition Failed', {
          status: 412,
          headers: existing ? { ETag: existing.etag } : undefined,
        });
      }

      etagSeq += 1;
      const nextEtag = `"v${etagSeq}"`;
      const body = String(init?.body ?? '');
      files.set(pathname, { body, etag: nextEtag });
      if (pathname.endsWith('.snapshots.json')) {
        snapshotPutCount += 1;
      } else {
        putCount += 1;
      }
      return new Response(null, { status: 204, headers: { ETag: nextEtag } });
    }

    return new Response('Method Not Allowed', { status: 405 });
  }) as unknown as typeof fetch;

  return {
    fetchImpl,
    files,
    dirs,
    get putCount() {
      return putCount;
    },
    get snapshotPutCount() {
      return snapshotPutCount;
    },
    get mkcolCount() {
      return mkcolCount;
    },
    triggerNext412Once() {
      forceNext412Once = true;
    },
  };
}

function makeBookmark(id: string, overrides?: Partial<BookmarkRecord>): BookmarkRecord {
  const now = overrides?.createdAt ?? 1_760_000_000_000;
  const base: BookmarkRecord = {
    id,
    topicId: Number(id.split(':')[0]) || 1001,
    postNumber: Number(id.split(':')[1]) || 1,
    url: `https://linux.do/t/topic/${id.split(':')[0] || 1001}`,
    title: `测试书签 ${id}`,
    author: 'tester',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'inbox',
    tags: [],
    summary: '',
    note: '',
    contentType: 'other',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'pending',
    readStatus: 'unread',
    aliveStatus: 'alive',
    starred: false,
    hasSnapshot: false,
    snapshotSizeBytes: 0,
    createdAt: now,
    updatedAt: now,
    fieldTimestamps: {
      note: now,
      readStatus: now,
      folderId: now,
      tags: now,
      starred: now,
      deletedAt: now,
      ai: now,
      aliveStatus: now,
      meta: now,
      remindAt: now,
    },
    tagMeta: {},
    ...overrides,
  };
  return base;
}

function makeWebDavSettings(overrides?: Partial<AppSettings['sync']>): AppSettings {
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    sync: {
      ...structuredClone(DEFAULT_SETTINGS.sync),
      provider: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'alice',
      webdavPassword: 'app-password',
      webdavPath: '/dokeep/backup.json',
      autoSyncEnabled: true,
      autoSyncIntervalMinutes: 15,
      autoSyncDebounceSeconds: 5,
      syncSnapshots: true,
      ...overrides,
    },
  };
}

describe('阶段二：多端无冲突自动云同步协调器与调度器集成测试', () => {
  afterEach(() => {
    resetMutationSignalForTest();
    vi.restoreAllMocks();
  });

  it('双设备并发编辑 + ETag 412 乐观锁自动重拉合并再推送，零覆盖零丢数据且跳过无变化重推', async () => {
    const server = createStatefulWebDavMock();
    const dbA = createVaultDb(`sync_coord_a_${Date.now()}`);
    const dbB = createVaultDb(`sync_coord_b_${Date.now()}`);
    await ensureDefaultFolders(dbA);
    await ensureDefaultFolders(dbB);

    const t0 = 1_760_000_000_000;
    const baseItem = makeBookmark('5001:1', { createdAt: t0, updatedAt: t0 });
    await dbA.bookmarks.put(baseItem);

    let settingsA = makeWebDavSettings({ syncDeviceId: 'dev_A', syncSnapshots: false });
    let settingsB = makeWebDavSettings({ syncDeviceId: 'dev_B', syncSnapshots: false });

    const adapterA = new WebDavSyncAdapter(settingsA.sync, server.fetchImpl);
    const adapterB = new WebDavSyncAdapter(settingsB.sync, server.fetchImpl);

    // 1. 设备 A 首次同步（触发自动 MKCOL 建 /dav/dokeep 目录并推送 v1）
    const r1 = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsA,
      adapter: adapterA,
      db: dbA,
      onPersistSync: async (next) => {
        settingsA = { ...settingsA, sync: next };
      },
    });
    expect(r1.ok).toBe(true);
    expect(server.mkcolCount).toBeGreaterThan(0);
    expect(server.putCount).toBe(1);

    // 2. 设备 B 拉取到相同基线，且无本地改动时跳过重复 PUT
    const r2 = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsB,
      adapter: adapterB,
      db: dbB,
      onPersistSync: async (next) => {
        settingsB = { ...settingsB, sync: next };
      },
    });
    expect(r2.ok).toBe(true);
    expect(r2.skippedPush).toBe(true);
    expect(server.putCount).toBe(1);

    // 3. 并发修改：A 写个人批注，B 加标签 + 标已读
    const tA = t0 + 10_000;
    const tB = t0 + 12_000;
    const recA = (await dbA.bookmarks.get('5001:1'))!;
    await dbA.bookmarks.put({
      ...recA,
      note: '设备 A 的排错心得',
      updatedAt: tA,
      ...stampBookmarkFieldsFromRecord(recA, ['note'], tA),
    });

    const recB = (await dbB.bookmarks.get('5001:1'))!;
    await dbB.bookmarks.put({
      ...recB,
      tags: ['网络'],
      readStatus: 'read',
      updatedAt: tB,
      ...stampBookmarkFieldsFromRecord(recB, ['tags', 'readStatus'], tB),
      tagMeta: { 网络: { tag: '网络', addedAt: tB } },
    });

    // B 先推送成功（服务器 ETag 升至 v2）
    const rB = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsB,
      adapter: adapterB,
      db: dbB,
      onPersistSync: async (next) => {
        settingsB = { ...settingsB, sync: next };
      },
    });
    expect(rB.ok).toBe(true);
    expect(server.putCount).toBe(2);

    // 模拟设备 A 推送瞬间遇到并发 412（乐观锁前置条件失败）
    server.triggerNext412Once();
    const rA = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsA,
      adapter: adapterA,
      db: dbA,
      onPersistSync: async (next) => {
        settingsA = { ...settingsA, sync: next };
      },
    });
    expect(rA.ok).toBe(true);
    expect(rA.retriesUsed).toBe(1);
    expect(rA.conflictCount).toBe(0);

    // 设备 A 最终同时拥有 A 的批注 + B 的标签与已读，零冲突
    const finalA = (await dbA.bookmarks.get('5001:1'))!;
    expect(finalA.note).toBe('设备 A 的排错心得');
    expect(finalA.tags).toEqual(['网络']);
    expect(finalA.readStatus).toBe('read');

    // 设备 B 再同步一次，收敛一致且无需再次 PUT
    const putBefore = server.putCount;
    const rB2 = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsB,
      adapter: adapterB,
      db: dbB,
    });
    expect(rB2.ok).toBe(true);
    expect(rB2.skippedPush).toBe(true);
    expect(server.putCount).toBe(putBefore);
    expect((await dbB.bookmarks.get('5001:1'))!.note).toBe('设备 A 的排错心得');

    await dbA.delete();
    await dbB.delete();
  });

  it('WebDAV 可选伴生快照增量漫游：404 已删帖离线正文跨设备同步，未变更快照零重复上传', async () => {
    const server = createStatefulWebDavMock();
    const dbA = createVaultDb(`sync_snap_a_${Date.now()}`);
    const dbB = createVaultDb(`sync_snap_b_${Date.now()}`);
    await ensureDefaultFolders(dbA);
    await ensureDefaultFolders(dbB);

    const t0 = 1_760_100_000_000;
    const md = '# 已删绝版教程\n\n通过 WebDAV 独立伴生快照文件漫游到第二台浏览器。';
    const compressed = await compressText(md);
    await dbA.bookmarks.put(
      makeBookmark('6001:1', {
        title: '绝版离线教程',
        aliveStatus: 'deleted',
        hasSnapshot: true,
        snapshotSizeBytes: compressed.byteLength,
        createdAt: t0,
        updatedAt: t0,
      }),
    );
    await dbA.snapshots.put({
      bookmarkId: '6001:1',
      format: 'md-gzip',
      compressed,
      rawCharCount: md.length,
      capturedAt: t0,
      revision: 1,
    });

    let settingsA = makeWebDavSettings({ syncDeviceId: 'dev_A', syncSnapshots: true });
    let settingsB = makeWebDavSettings({ syncDeviceId: 'dev_B', syncSnapshots: true });
    const adapterA = new WebDavSyncAdapter(settingsA.sync, server.fetchImpl);
    const adapterB = new WebDavSyncAdapter(settingsB.sync, server.fetchImpl);

    // A 上传元数据 + 1 份伴生快照
    const resA = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsA,
      adapter: adapterA,
      db: dbA,
      onPersistSync: async (next) => {
        settingsA = { ...settingsA, sync: next };
      },
    });
    expect(resA.ok).toBe(true);
    expect(resA.snapshotsPushed).toBe(1);
    expect(server.snapshotPutCount).toBe(1);

    // B 首次拉取，自动恢复元数据与离线快照正文
    const resB = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsB,
      adapter: adapterB,
      db: dbB,
      onPersistSync: async (next) => {
        settingsB = { ...settingsB, sync: next };
      },
    });
    expect(resB.ok).toBe(true);
    expect(resB.snapshotsPulled).toBe(1);
    const snapB = await dbB.snapshots.get('6001:1');
    expect(snapB).toBeDefined();
    expect(await decompressText(snapB!.compressed)).toBe(md);

    // B 仅修改批注再同步：快照摘要未变，绝不重复上传 .snapshots.json
    const recB = (await dbB.bookmarks.get('6001:1'))!;
    await dbB.bookmarks.put({
      ...recB,
      note: 'B 端补充批注',
      updatedAt: t0 + 5000,
      ...stampBookmarkFieldsFromRecord(recB, ['note'], t0 + 5000),
    });
    const resB2 = await executeSmartCloudSync({
      direction: 'merge',
      settings: settingsB,
      adapter: adapterB,
      db: dbB,
    });
    expect(resB2.ok).toBe(true);
    expect(resB2.snapshotsPushed).toBe(0);
    expect(server.snapshotPutCount).toBe(1);

    await dbA.delete();
    await dbB.delete();
  });

  it('CloudSyncManager 支持定时 alarm 调度、待推送标记、离线退避与恢复清零', async () => {
    const db = createVaultDb(`sync_mgr_${Date.now()}`);
    await ensureDefaultFolders(db);

    let shouldFailOffline = true;
    const mockAdapter = {
      name: 'WebDAV',
      pull: vi.fn(async () => {
        if (shouldFailOffline) throw new Error('Failed to fetch');
        return null;
      }),
      push: vi.fn(async () => {
        if (shouldFailOffline) throw new Error('Failed to fetch');
      }),
    };

    const settings = makeWebDavSettings({
      autoSyncEnabled: true,
      autoSyncIntervalMinutes: 15,
      autoSyncDebounceSeconds: 30,
      syncSnapshots: false,
    });
    await saveSettings(settings);

    const createAlarmSpy = vi.spyOn(fakeBrowser.alarms, 'create');
    const manager = new CloudSyncManager({
      db,
      adapterFactory: () => mockAdapter,
    });

    await manager.reconcileAlarms(settings);
    expect(createAlarmSpy).toHaveBeenCalledWith(
      CLOUD_SYNC_PERIODIC_ALARM,
      expect.objectContaining({ periodInMinutes: 15 }),
    );

    await manager.markLocalDirty('bookmarks:update');
    const pendingState = await getSyncRuntimeState();
    expect(pendingState.status).toBe('pending');
    expect(pendingState.dirtySince).toBeGreaterThan(0);

    // 离线失败 → 进入 offline 状态并递增重试计数与退避时间
    const failedRes = await manager.syncNow('merge', { automatic: true });
    expect(failedRes.ok).toBe(false);
    const offlineState = await getSyncRuntimeState();
    expect(offlineState.status).toBe('offline');
    expect(offlineState.retryCount).toBe(1);
    expect(offlineState.nextRetryAt).toBeGreaterThan(Date.now());

    // 网络恢复 → 同步成功并重置重试计数与 dirtySince
    shouldFailOffline = false;
    const okRes = await manager.syncNow('merge');
    expect(okRes.ok).toBe(true);
    const syncedState = await getSyncRuntimeState();
    expect(syncedState.status).toBe('synced');
    expect(syncedState.retryCount).toBe(0);
    expect(syncedState.dirtySince).toBeUndefined();

    manager.disposeForTest();
    await db.delete();
  });
});
