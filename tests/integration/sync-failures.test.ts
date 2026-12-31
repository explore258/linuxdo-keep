import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultDatabase } from '@/core/db';
import { GistSyncAdapter, WebDavSyncAdapter } from '@/core/sync/adapter';
import { executeSyncRun } from '@/entrypoints/background/handlers';
import { type AppSettings, type BookmarkRecord, DEFAULT_SETTINGS } from '@/types';

async function seedLocalVault(db: VaultDatabase) {
  const now = Date.now();
  const snapBytes = new Uint8Array(gzipSync('## 本地核心正文\n\n云同步失败时必须完好保留。'));
  const bookmark: BookmarkRecord = {
    id: '501:1',
    topicId: 501,
    postNumber: 1,
    url: 'https://linux.do/t/topic/501/1',
    title: '本地重要收藏：云同步失败保护验证',
    author: 'local_user',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: ['重要'],
    summary: '保留人工摘要',
    note: '保留人工批注',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'unread',
    aliveStatus: 'alive',
    starred: true,
    hasSnapshot: true,
    snapshotSizeBytes: snapBytes.byteLength,
    createdAt: now - 10_000,
    updatedAt: now - 5_000,
    source: 'inpage',
  };
  await db.bookmarks.put(bookmark);
  await db.snapshots.put({
    bookmarkId: '501:1',
    format: 'md-gzip',
    compressed: snapBytes,
    rawCharCount: 28,
    capturedAt: now - 5_000,
  });
}

async function expectVaultIntact(db: VaultDatabase) {
  const bms = await db.bookmarks.toArray();
  const snaps = await db.snapshots.toArray();
  expect(bms).toHaveLength(1);
  expect(bms[0]?.summary).toBe('保留人工摘要');
  expect(bms[0]?.note).toBe('保留人工批注');
  expect(snaps).toHaveLength(1);
  expect(snaps[0]?.bookmarkId).toBe('501:1');
}

describe('T12 模拟 WebDAV / GitHub Gist 同步失败保护', () => {
  let db: VaultDatabase;
  let webdavSettings: AppSettings;
  let gistSettings: AppSettings;

  beforeEach(async () => {
    db = new VaultDatabase(`dokeep_sync_fail_${crypto.randomUUID().slice(0, 8)}`);
    await db.open();
    await seedLocalVault(db);

    webdavSettings = structuredClone(DEFAULT_SETTINGS);
    webdavSettings.sync = {
      provider: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'demo-user',
      webdavPassword: 'demo-password-placeholder',
      webdavPath: '/dokeep/backup.json',
      gistToken: '',
      gistId: '',
    };

    gistSettings = structuredClone(DEFAULT_SETTINGS);
    gistSettings.sync = {
      provider: 'gist',
      webdavUrl: '',
      webdavUsername: '',
      webdavPassword: '',
      webdavPath: '/dokeep/backup.json',
      gistToken: 'ghp_mock_placeholder_only',
      gistId: 'mock_gist_id',
    };
  });

  it('WebDAV pull 返回 401/500、坏 JSON 或网络异常时不报成功且不损毁本地收藏与快照', async () => {
    const cases: Array<{ label: string; fetchFn: typeof fetch; expectMsg: RegExp }> = [
      {
        label: 'HTTP 401',
        fetchFn: vi.fn(async () => new Response('Unauthorized', { status: 401 })),
        expectMsg: /WebDAV 拉取失败 \(HTTP 401\)/,
      },
      {
        label: 'HTTP 500',
        fetchFn: vi.fn(async () => new Response('Server Error', { status: 500 })),
        expectMsg: /WebDAV 拉取失败 \(HTTP 500\)/,
      },
      {
        label: 'Malformed JSON',
        fetchFn: vi.fn(async () => new Response('{not-json', { status: 200 })),
        expectMsg: /JSON|Expected|position|Unexpected/i,
      },
      {
        label: 'Network error',
        fetchFn: vi.fn(async () => {
          throw new TypeError('Failed to fetch');
        }),
        expectMsg: /Failed to fetch/,
      },
    ];

    for (const c of cases) {
      const adapter = new WebDavSyncAdapter(webdavSettings.sync, c.fetchFn);
      const res = await executeSyncRun({
        direction: 'merge',
        settings: webdavSettings,
        adapter,
        db,
      });
      expect(res.ok, c.label).toBe(false);
      expect(res.message, c.label).toMatch(c.expectMsg);
      expect(res.message, c.label).not.toContain('同步完成');
      await expectVaultIntact(db);
    }
  });

  it('WebDAV push 返回 500 或网络异常时失败可见且本地快照与收藏保持完好', async () => {
    const onPersistSync = vi.fn(async () => undefined);
    const pushFail500 = new WebDavSyncAdapter(
      webdavSettings.sync,
      vi.fn(async () => new Response('Error', { status: 500 })),
    );
    const res500 = await executeSyncRun({
      direction: 'push',
      settings: webdavSettings,
      adapter: pushFail500,
      db,
      onPersistSync,
    });
    expect(res500.ok).toBe(false);
    expect(res500.message).toContain('HTTP 500');
    expect(onPersistSync).not.toHaveBeenCalled();
    await expectVaultIntact(db);

    const mergePushFail = new WebDavSyncAdapter(
      webdavSettings.sync,
      vi.fn(async (_url, init) => {
        if (init?.method === 'GET') return new Response('Not Found', { status: 404 });
        throw new Error('socket hang up');
      }),
    );
    const resNet = await executeSyncRun({
      direction: 'merge',
      settings: webdavSettings,
      adapter: mergePushFail,
      db,
      onPersistSync,
    });
    expect(resNet.ok).toBe(false);
    expect(resNet.message).toContain('socket hang up');
    expect(onPersistSync).not.toHaveBeenCalled();
    await expectVaultIntact(db);
  });

  it('Gist pull/push 返回 403/500、坏 JSON 或网络异常时不报成功且不损毁本地收藏与快照', async () => {
    const onPersistSync = vi.fn(async () => undefined);
    const cases: Array<{
      direction: 'pull' | 'push' | 'merge';
      fetchFn: typeof fetch;
      expectMsg: RegExp;
    }> = [
      {
        direction: 'pull',
        fetchFn: vi.fn(async () => new Response('Forbidden', { status: 403 })),
        expectMsg: /GitHub Gist 拉取失败 \(HTTP 403\)/,
      },
      {
        direction: 'merge',
        fetchFn: vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                files: { 'dokeep-backup.json': { content: '{broken' } },
              }),
              { status: 200 },
            ),
        ),
        expectMsg: /JSON|Expected|position|Unexpected/i,
      },
      {
        direction: 'push',
        fetchFn: vi.fn(async () => new Response('Bad Gateway', { status: 502 })),
        expectMsg: /GitHub Gist 同步失败 \(HTTP 502\)/,
      },
      {
        direction: 'merge',
        fetchFn: vi.fn(async (_url, init) => {
          if (init?.method === 'GET') return new Response('Not Found', { status: 404 });
          throw new TypeError('network offline');
        }),
        expectMsg: /network offline/,
      },
    ];

    for (const c of cases) {
      const adapter = new GistSyncAdapter(gistSettings.sync, c.fetchFn);
      const res = await executeSyncRun({
        direction: c.direction,
        settings: gistSettings,
        adapter,
        db,
        onPersistSync,
      });
      expect(res.ok).toBe(false);
      expect(res.message).toMatch(c.expectMsg);
      expect(res.message).not.toContain('同步完成');
      expect(onPersistSync).not.toHaveBeenCalled();
      await expectVaultIntact(db);
    }
  });
});
