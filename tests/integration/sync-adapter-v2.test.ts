// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import {
  listMergeConflicts,
  moveBookmarksFolderBatch,
  updateBookmarkAliveStatus,
  updateBookmarkNote,
  updateBookmarkReadStatus,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import {
  discoverExistingDoKeepGists,
  GistSyncAdapter,
  SyncPreconditionError,
  WebDavSyncAdapter,
} from '@/core/sync/adapter';
import {
  buildSanitizedBackupPayload,
  bytesToBase64,
  isUntouchedDefaultPlaceholder,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';
import type { SnapshotSyncBundle } from '@/core/sync/snapshot-sync';
import { DEFAULT_SETTINGS, type SyncConfig } from '@/types';

function makeWebDavConfig(overrides?: Partial<SyncConfig>): SyncConfig {
  return {
    ...DEFAULT_SETTINGS.sync,
    provider: 'webdav',
    webdavUrl: 'https://dav.example.com/dav/',
    webdavUsername: 'alice',
    webdavPassword: 'app-password-secret',
    webdavPath: '/dokeep/backup.json',
    ...overrides,
  };
}

function makeGistConfig(overrides?: Partial<SyncConfig>): SyncConfig {
  return {
    ...DEFAULT_SETTINGS.sync,
    provider: 'gist',
    gistToken: 'ghp_test_token_placeholder',
    gistId: '',
    ...overrides,
  };
}

function makeSamplePayload(overrides?: Partial<VaultBackupPayload>): VaultBackupPayload {
  return {
    version: 1,
    exportedAt: 1_750_000_000_000,
    syncRevision: 3,
    syncDeviceId: 'dev-a',
    folders: [],
    bookmarks: [],
    ...overrides,
  };
}

describe('云同步适配器 v2：乐观锁、自动 MKCOL、伴生快照、连接诊断与 Gist 寻库', () => {
  describe('WebDavSyncAdapter v2', () => {
    it('pullWithMeta 读取 ETag 与 payload.syncRevision，404 返回 null', async () => {
      const payload = makeSamplePayload({ syncRevision: 7 });
      const fetchFn = vi.fn<typeof fetch>(async () => {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            ETag: '"rev-7-etag"',
          },
        });
      });

      const adapter = new WebDavSyncAdapter(makeWebDavConfig(), fetchFn);
      const pulled = await adapter.pullWithMeta();
      expect(pulled.payload?.syncRevision).toBe(7);
      expect(pulled.etag).toBe('"rev-7-etag"');
      expect(pulled.revision).toBe('7');

      const adapter404 = new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(async () => new Response('Not Found', { status: 404 })),
      );
      expect(await adapter404.pullWithMeta()).toEqual({ payload: null });
    });

    it('pushWithMeta 携带 If-Match 并在服务端返回 HTTP 412 时抛出 SyncPreconditionError', async () => {
      let sentIfMatch: string | null = null;
      const fetchFn = vi.fn<typeof fetch>(async (_input, init) => {
        const headers = new Headers(init?.headers);
        sentIfMatch = headers.get('if-match');
        return new Response('Precondition Failed', {
          status: 412,
          headers: { ETag: '"remote-newer-etag"' },
        });
      });

      const adapter = new WebDavSyncAdapter(makeWebDavConfig(), fetchFn);
      const err = await adapter
        .pushWithMeta(makeSamplePayload({ syncRevision: 4 }), { expectedEtag: '"stale-etag"' })
        .catch((e) => e);

      expect(sentIfMatch).toBe('"stale-etag"');
      expect(err).toBeInstanceOf(SyncPreconditionError);
      expect((err as SyncPreconditionError).remoteEtag).toBe('"remote-newer-etag"');
    });

    it('pushWithMeta 无 ETag 但传 expectedRevision 时先核对远端 syncRevision，已被推进则抛 SyncPreconditionError', async () => {
      const methods: string[] = [];
      const fetchFn = vi.fn<typeof fetch>(async (_input, init) => {
        methods.push(init?.method ?? 'GET');
        if (init?.method === 'GET') {
          return new Response(JSON.stringify(makeSamplePayload({ syncRevision: 9 })), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(null, { status: 201 });
      });

      const adapter = new WebDavSyncAdapter(makeWebDavConfig(), fetchFn);
      const err = await adapter
        .pushWithMeta(makeSamplePayload({ syncRevision: 6 }), { expectedRevision: '5' })
        .catch((e) => e);

      expect(err).toBeInstanceOf(SyncPreconditionError);
      expect((err as SyncPreconditionError).remoteRevision).toBe('9');
      expect(methods).toEqual(['GET']); // 冲突时绝不发送 PUT 覆写远端
    });

    it('WebDAV PUT 遇 409 自动沿父目录逐级 MKCOL（容忍 405 已存在）并重试 PUT 成功', async () => {
      const calls: Array<{ method: string; url: string }> = [];
      let putAttempts = 0;

      const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ method, url });

        if (method === 'PUT') {
          putAttempts++;
          if (putAttempts === 1) {
            return new Response('Conflict - missing parent', { status: 409 });
          }
          return new Response(null, {
            status: 201,
            headers: { ETag: '"created-etag-1"' },
          });
        }
        if (method === 'MKCOL' && url.endsWith('/dokeep')) {
          return new Response('Method Not Allowed', { status: 405 }); // 已存在
        }
        if (method === 'MKCOL' && url.endsWith('/dokeep/vault')) {
          return new Response(null, { status: 201 }); // 新建成功
        }
        return new Response('Unexpected', { status: 500 });
      });

      const adapter = new WebDavSyncAdapter(
        makeWebDavConfig({ webdavPath: '/dokeep/vault/backup.json' }),
        fetchFn,
      );
      const res = await adapter.pushWithMeta(makeSamplePayload({ syncRevision: 1 }));

      expect(res).toEqual({ etag: '"created-etag-1"', revision: '1' });
      expect(calls).toEqual([
        { method: 'PUT', url: 'https://dav.example.com/dav/dokeep/vault/backup.json' },
        { method: 'MKCOL', url: 'https://dav.example.com/dav/dokeep' },
        { method: 'MKCOL', url: 'https://dav.example.com/dav/dokeep/vault' },
        { method: 'PUT', url: 'https://dav.example.com/dav/dokeep/vault/backup.json' },
      ]);
    });

    it('WebDAV 伴生快照 pushSnapshots / pullSnapshots 读写同目录 .snapshots.json 并支持 409 自动 MKCOL', async () => {
      let storedBundle = '';
      let putCount = 0;
      const calls: Array<{ method: string; url: string }> = [];

      const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ method, url });

        if (method === 'PUT' && url.endsWith('/dokeep/backup.snapshots.json')) {
          putCount++;
          if (putCount === 1) return new Response('Conflict', { status: 409 });
          storedBundle = String(init?.body ?? '');
          return new Response(null, { status: 201 });
        }
        if (method === 'MKCOL' && url.endsWith('/dokeep')) {
          return new Response(null, { status: 201 });
        }
        if (method === 'GET' && url.endsWith('/dokeep/backup.snapshots.json')) {
          if (!storedBundle) return new Response('Not Found', { status: 404 });
          return new Response(storedBundle, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      });

      const adapter = new WebDavSyncAdapter(makeWebDavConfig(), fetchFn);
      expect(await adapter.pullSnapshots()).toBeNull();

      const bundle: SnapshotSyncBundle = {
        version: 1,
        exportedAt: 1_750_000_000_000,
        digest: 'v1:1:abcd1234',
        snapshots: [
          {
            bookmarkId: '100:1',
            gzipBase64: bytesToBase64(new Uint8Array(gzipSync('快照正文'))),
            rawCharCount: 4,
            capturedAt: 1_750_000_000_000,
          },
        ],
      };

      await adapter.pushSnapshots(bundle);
      const pulled = await adapter.pullSnapshots();
      expect(pulled).toEqual(bundle);
      expect(calls.some((c) => c.method === 'MKCOL' && c.url.endsWith('/dokeep'))).toBe(true);
    });

    it('WebDAV testConnection 针对 200/404/401/403/409 与网络错误返回清晰中文诊断', async () => {
      // 1. 200 已有备份
      const ok200 = await new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(
          async () =>
            new Response(
              JSON.stringify(
                makeSamplePayload({
                  syncRevision: 12,
                  bookmarks: [{ id: '1:1' } as never, { id: '2:1' } as never],
                }),
              ),
              { status: 200, headers: { ETag: '"e12"' } },
            ),
        ),
      ).testConnection();
      expect(ok200.ok).toBe(true);
      expect(ok200.remoteExists).toBe(true);
      expect(ok200.remoteBookmarkCount).toBe(2);
      expect(ok200.remoteRevision).toBe('12');
      expect(ok200.message).toContain('2 条');

      // 2. 404 + PROPFIND 207 → 连接正常等待首次同步
      const ok404 = await new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(async (_u, init) => {
          if (init?.method === 'PROPFIND') return new Response('', { status: 207 });
          return new Response('Not Found', { status: 404 });
        }),
      ).testConnection();
      expect(ok404.ok).toBe(true);
      expect(ok404.remoteExists).toBe(false);
      expect(ok404.message).toContain('尚未创建');

      // 3. 404 + PROPFIND 401 → 鉴权失败
      const auth404 = await new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(async (_u, init) => {
          if (init?.method === 'PROPFIND') return new Response('Unauthorized', { status: 401 });
          return new Response('Not Found', { status: 404 });
        }),
      ).testConnection();
      expect(auth404.ok).toBe(false);
      expect(auth404.message).toContain('401');

      // 4. 401 鉴权失败提示应用专用密码
      const fail401 = await new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(async () => new Response('Unauthorized', { status: 401 })),
      ).testConnection();
      expect(fail401.ok).toBe(false);
      expect(fail401.hint).toContain('应用专用密码');

      // 5. 403 / 405 读写权限提示
      const fail403 = await new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(async () => new Response('Forbidden', { status: 403 })),
      ).testConnection();
      expect(fail403.ok).toBe(false);
      expect(fail403.hint).toContain('读写权限');

      // 6. 409 父目录尚未创建
      const ok409 = await new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(async () => new Response('Conflict', { status: 409 })),
      ).testConnection();
      expect(ok409.ok).toBe(true);
      expect(ok409.remoteExists).toBe(false);
      expect(ok409.message).toContain('父目录');

      // 7. 网络错误
      const failNet = await new WebDavSyncAdapter(
        makeWebDavConfig(),
        vi.fn<typeof fetch>(async () => {
          throw new TypeError('Failed to fetch');
        }),
      ).testConnection();
      expect(failNet.ok).toBe(false);
      expect(failNet.hint).toContain('站点访问权限');
    });
  });

  describe('GistSyncAdapter v2 与 Gist 自动寻库', () => {
    it('pullWithMeta 提取 Gist history[0].version / updated_at 作为 revision，pushWithMeta 并发变更抛 SyncPreconditionError', async () => {
      const remotePayload = makeSamplePayload({ syncRevision: 5 });
      const calls: string[] = [];

      const fetchFn = vi.fn<typeof fetch>(async (_u, init) => {
        const method = init?.method ?? 'GET';
        calls.push(method);
        if (method === 'GET') {
          return new Response(
            JSON.stringify({
              id: 'gist_abc',
              updated_at: '2026-06-01T10:00:00Z',
              history: [{ version: 'commit_sha_v2' }],
              files: {
                'dokeep-backup.json': { content: JSON.stringify(remotePayload) },
              },
            }),
            { status: 200, headers: { ETag: 'W/"gist-v2"' } },
          );
        }
        return new Response(
          JSON.stringify({
            id: 'gist_abc',
            updated_at: '2026-06-01T10:05:00Z',
            history: [{ version: 'commit_sha_v3' }],
          }),
          { status: 200, headers: { ETag: 'W/"gist-v3"' } },
        );
      });

      const adapter = new GistSyncAdapter(makeGistConfig({ gistId: 'gist_abc' }), fetchFn);
      const pulled = await adapter.pullWithMeta();
      expect(pulled.revision).toBe('commit_sha_v2');
      expect(pulled.etag).toBe('W/"gist-v2"');
      expect(pulled.payload?.syncRevision).toBe(5);

      // 传入过期 expectedRevision：在 GET 阶段即阻断并抛 SyncPreconditionError，绝不发 PATCH
      calls.length = 0;
      const conflictErr = await adapter
        .pushWithMeta(makeSamplePayload({ syncRevision: 6 }), {
          expectedRevision: 'commit_sha_v1',
        })
        .catch((e) => e);
      expect(conflictErr).toBeInstanceOf(SyncPreconditionError);
      expect((conflictErr as SyncPreconditionError).remoteRevision).toBe('commit_sha_v2');
      expect(calls).toEqual(['GET']);

      // 传入匹配 expectedRevision：正常 PATCH 并返回新 revision
      calls.length = 0;
      const pushed = await adapter.pushWithMeta(makeSamplePayload({ syncRevision: 6 }), {
        expectedRevision: 'commit_sha_v2',
      });
      expect(calls).toEqual(['GET', 'PATCH']);
      expect(pushed).toEqual({ etag: 'W/"gist-v3"', revision: 'commit_sha_v3' });
    });

    it('Gist testConnection 检测 Token 有效性、X-OAuth-Scopes 的 gist 权限与远端条目数', async () => {
      // 无 gistId 且有 gist 权限
      const userOk = await new GistSyncAdapter(
        makeGistConfig(),
        vi.fn<typeof fetch>(
          async () =>
            new Response(JSON.stringify({ login: 'octocat' }), {
              status: 200,
              headers: { 'X-OAuth-Scopes': 'gist, read:user' },
            }),
        ),
      ).testConnection();
      expect(userOk.ok).toBe(true);
      expect(userOk.message).toContain('@octocat');

      // 无 gistId 但缺少 gist scope
      const missingScope = await new GistSyncAdapter(
        makeGistConfig(),
        vi.fn<typeof fetch>(
          async () =>
            new Response(JSON.stringify({ login: 'octocat' }), {
              status: 200,
              headers: { 'X-OAuth-Scopes': 'repo, read:user' },
            }),
        ),
      ).testConnection();
      expect(missingScope.ok).toBe(false);
      expect(missingScope.message).toContain('gist');

      // 有 gistId 且返回远端备份计数
      const gistOk = await new GistSyncAdapter(
        makeGistConfig({ gistId: 'gist_existing' }),
        vi.fn<typeof fetch>(
          async () =>
            new Response(
              JSON.stringify({
                id: 'gist_existing',
                updated_at: '2026-06-01T12:00:00Z',
                history: [{ version: 'ver_9' }],
                files: {
                  'dokeep-backup.json': {
                    content: JSON.stringify(
                      makeSamplePayload({ bookmarks: [{ id: '1:1' } as never] }),
                    ),
                  },
                },
              }),
              { status: 200, headers: { 'X-OAuth-Scopes': 'gist' } },
            ),
        ),
      ).testConnection();
      expect(gistOk.ok).toBe(true);
      expect(gistOk.remoteExists).toBe(true);
      expect(gistOk.remoteBookmarkCount).toBe(1);
      expect(gistOk.remoteRevision).toBe('ver_9');

      // 401 无效 Token
      const gist401 = await new GistSyncAdapter(
        makeGistConfig({ gistId: 'gist_existing' }),
        vi.fn<typeof fetch>(async () => new Response('Bad credentials', { status: 401 })),
      ).testConnection();
      expect(gist401.ok).toBe(false);
      expect(gist401.message).toContain('401');
    });

    it('discoverExistingDoKeepGists 筛出含 dokeep-backup.json 的私有 Gist，优先 DoKeep 描述并按更新时间倒序', async () => {
      const fetchFn = vi.fn<typeof fetch>(async (input) => {
        expect(String(input)).toBe('https://api.github.com/gists?per_page=100');
        return new Response(
          JSON.stringify([
            // 公开 Gist：必须过滤
            {
              id: 'public_gist',
              description: 'DoKeep Public Leak',
              public: true,
              updated_at: '2026-06-10T00:00:00Z',
              files: { 'dokeep-backup.json': { filename: 'dokeep-backup.json', size: 100 } },
            },
            // 无目标文件的私有 Gist：必须过滤
            {
              id: 'other_private',
              description: 'DoKeep Notes',
              public: false,
              updated_at: '2026-06-09T00:00:00Z',
              files: { 'notes.md': { filename: 'notes.md', size: 50 } },
            },
            // 非 DoKeep 描述但含目标文件的私有 Gist（时间最新，但排在含 DoKeep 描述之后）
            {
              id: 'private_generic',
              description: 'My personal backup',
              public: false,
              updated_at: '2026-06-08T00:00:00Z',
              files: { 'dokeep-backup.json': { filename: 'dokeep-backup.json', size: 1024 } },
            },
            // 含 DoKeep 描述（较早）
            {
              id: 'dokeep_older',
              description: 'DoKeep Backup (Sanitized)',
              public: false,
              updated_at: '2026-06-01T00:00:00Z',
              files: { 'dokeep-backup.json': { filename: 'dokeep-backup.json', size: 2048 } },
            },
            // 含 DoKeep 描述（较新，应排第一）
            {
              id: 'dokeep_newer',
              description: 'dokeep sync home',
              public: false,
              updated_at: '2026-06-05T12:00:00Z',
              files: { 'dokeep-backup.json': { filename: 'dokeep-backup.json', size: 4096 } },
            },
          ]),
          { status: 200 },
        );
      });

      const found = await discoverExistingDoKeepGists('ghp_test', fetchFn);
      expect(found).toEqual([
        {
          id: 'dokeep_newer',
          description: 'dokeep sync home',
          updatedAt: '2026-06-05T12:00:00Z',
          filename: 'dokeep-backup.json',
          sizeBytes: 4096,
        },
        {
          id: 'dokeep_older',
          description: 'DoKeep Backup (Sanitized)',
          updatedAt: '2026-06-01T00:00:00Z',
          filename: 'dokeep-backup.json',
          sizeBytes: 2048,
        },
        {
          id: 'private_generic',
          description: 'My personal backup',
          updatedAt: '2026-06-08T00:00:00Z',
          filename: 'dokeep-backup.json',
          sizeBytes: 1024,
        },
      ]);
    });
  });
});

describe('合并引擎降假冲突升级：双空库首次同步零假冲突与严格冲突红线', () => {
  const T1 = 1_750_000_001_000;
  const T2 = 1_750_000_002_000;
  const T3 = 1_750_000_003_000;
  const T4 = 1_750_000_004_000;
  const openedDbs: VaultDatabase[] = [];

  function openDb(name: string): VaultDatabase {
    const db = createVaultDb(`test_smart_conflict_${name}_${crypto.randomUUID()}`);
    openedDbs.push(db);
    return db;
  }

  function jsonRoundTrip<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T1);
  });

  afterEach(async () => {
    vi.useRealTimers();
    while (openedDbs.length > 0) {
      const db = openedDbs.pop();
      if (db) await db.delete();
    }
  });

  it('isUntouchedDefaultPlaceholder 精确判定四类初始默认占位值，排除非默认与用户修改态', () => {
    expect(isUntouchedDefaultPlaceholder('folderId', 'inbox')).toBe(true);
    expect(isUntouchedDefaultPlaceholder('folderId', 'guides')).toBe(false);

    expect(isUntouchedDefaultPlaceholder('readStatus', 'unread')).toBe(true);
    expect(isUntouchedDefaultPlaceholder('readStatus', 'read')).toBe(false);

    expect(
      isUntouchedDefaultPlaceholder('ai', {
        summary: '',
        extractedLinks: [],
        aiStatus: 'pending',
        aiSuggestion: undefined,
        aiDismissed: undefined,
      }),
    ).toBe(true);
    expect(
      isUntouchedDefaultPlaceholder('ai', {
        summary: '',
        extractedLinks: [],
        aiStatus: 'skipped',
      }),
    ).toBe(true);
    expect(
      isUntouchedDefaultPlaceholder('ai', {
        summary: '',
        extractedLinks: [],
        aiStatus: 'failed',
      }),
    ).toBe(true);
    expect(
      isUntouchedDefaultPlaceholder('ai', {
        summary: '已有摘要',
        extractedLinks: [],
        aiStatus: 'done',
      }),
    ).toBe(false);
    expect(
      isUntouchedDefaultPlaceholder('ai', {
        summary: '',
        extractedLinks: [],
        aiStatus: 'skipped',
        aiDismissed: true,
      }),
    ).toBe(false);

    expect(
      isUntouchedDefaultPlaceholder('aliveStatus', {
        aliveStatus: 'alive',
        lastCheckedAt: undefined,
        snapshotBackfillFailed: undefined,
      }),
    ).toBe(true);
    expect(
      isUntouchedDefaultPlaceholder('aliveStatus', {
        aliveStatus: 'alive',
        lastCheckedAt: T2,
        snapshotBackfillFailed: undefined,
      }),
    ).toBe(false);

    expect(isUntouchedDefaultPlaceholder('note', '')).toBe(false);
    expect(isUntouchedDefaultPlaceholder('note', '批注')).toBe(false);
  });

  it('双空库独立首次收藏同帖后一端产生真实进展（已读/归类/AI完成/巡检）：双向合并零假冲突且完整收敛', async () => {
    const dbA = openDb('dual_a');
    const dbB = openDb('dual_b');

    // 设备 A 于 T1 首次收藏（全部为未触碰默认占位值）
    vi.setSystemTime(T1);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8801,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8801/1',
        title: '双空库零假冲突验证帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['sync'],
        aiStatus: 'skipped',
      },
      dbA,
    );

    // 设备 B 于 T2 独立首次收藏同帖，并在 T3 完成已读、归类、AI 摘要与存活巡检
    vi.setSystemTime(T2);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8801,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8801/1',
        title: '双空库零假冲突验证帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['sync'],
        aiStatus: 'pending',
      },
      dbB,
    );

    vi.setSystemTime(T3);
    await updateBookmarkReadStatus('8801:1', 'read', dbB);
    await moveBookmarksFolderBatch(['8801:1'], 'guides', dbB);
    await updateBookmarkAliveStatus('8801:1', 'alive', dbB);
    const bmB = (await dbB.bookmarks.get('8801:1'))!;
    await dbB.bookmarks.put({
      ...bmB,
      summary: 'AI 自动整理摘要',
      contentType: 'guide',
      aiStatus: 'done',
      updatedAt: T3,
      fieldTimestamps: { ...(bmB.fieldTimestamps ?? {}), ai: T3 },
      fieldPrevTimestamps: { ...(bmB.fieldPrevTimestamps ?? {}), ai: T2 },
    });

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbA,
        syncRevision: 1,
        syncDeviceId: 'dev-a',
        snapshotBundleDigest: 'v1:0:empty',
      }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbB,
        syncRevision: 2,
        syncDeviceId: 'dev-b',
        snapshotBundleDigest: 'v1:0:empty',
      }),
    );
    expect(payloadA.syncRevision).toBe(1);
    expect(payloadA.syncDeviceId).toBe('dev-a');
    expect(payloadA.snapshotBundleDigest).toBe('v1:0:empty');

    // A ← B 与 B ← A 双向均应零假冲突且收敛至 B 的真实进展
    const targetAB = openDb('dual_ab');
    await mergeBackupPayload(jsonRoundTrip(payloadA), targetAB);
    const resAB = await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);

    const targetBA = openDb('dual_ba');
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetBA);
    const resBA = await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);

    expect(resAB.conflictCount).toBe(0);
    expect(resBA.conflictCount).toBe(0);
    expect(await listMergeConflicts({ status: 'open' }, targetAB)).toHaveLength(0);
    expect(await listMergeConflicts({ status: 'open' }, targetBA)).toHaveLength(0);

    for (const target of [targetAB, targetBA]) {
      const merged = await target.bookmarks.get('8801:1');
      expect(merged?.readStatus).toBe('read');
      expect(merged?.folderId).toBe('guides');
      expect(merged?.aiStatus).toBe('done');
      expect(merged?.summary).toBe('AI 自动整理摘要');
      expect(merged?.lastCheckedAt).toBe(T3);
    }
  });

  it('红线保护：用户显式改回 inbox/unread、双非默认分类、双端批注与等时间戳平局必须严格保留冲突', async () => {
    // 1. 显式改回 inbox / unread（loserWasEdited === true）：不得压制冲突
    const dbA = openDb('redline_a');
    const dbB = openDb('redline_b');
    vi.setSystemTime(T1);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8802,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8802/1',
        title: '显式改回默认红线测试',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'tools',
        readStatus: 'read',
      },
      dbA,
    );
    const base = jsonRoundTrip(await buildSanitizedBackupPayload({ db: dbA }));
    await mergeBackupPayload(base, dbB);

    // A 于 T2 显式移回 inbox 并标回 unread（fieldPrevTimestamps 已记录，属于显式编辑）
    vi.setSystemTime(T2);
    await moveBookmarksFolderBatch(['8802:1'], 'inbox', dbA);
    await updateBookmarkReadStatus('8802:1', 'unread', dbA);

    // B 于 T3 并发改为 guides 与 archived
    vi.setSystemTime(T3);
    await moveBookmarksFolderBatch(['8802:1'], 'guides', dbB);
    await updateBookmarkReadStatus('8802:1', 'archived', dbB);

    const mergeRes = await mergeBackupPayload(
      jsonRoundTrip(await buildSanitizedBackupPayload({ db: dbB })),
      dbA,
    );
    expect(mergeRes.conflictCount).toBe(2);
    const conflicts = await listMergeConflicts({ status: 'open', entityId: '8802:1' }, dbA);
    expect(conflicts.map((c) => c.field).sort()).toEqual(['folderId', 'readStatus']);

    // 2. 双空库独立收藏但选择两个不同非默认分类 + 不同批注：必须保留两条冲突
    const dbC = openDb('redline_c');
    const dbD = openDb('redline_d');
    vi.setSystemTime(T1);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8803,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8803/1',
        title: '双非默认分类与批注红线',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'tools',
        note: 'C 端初始批注',
      },
      dbC,
    );
    vi.setSystemTime(T4);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8803,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8803/1',
        title: '双非默认分类与批注红线',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'guides',
        note: 'D 端初始批注',
      },
      dbD,
    );
    const resCD = await mergeBackupPayload(
      jsonRoundTrip(await buildSanitizedBackupPayload({ db: dbD })),
      dbC,
    );
    expect(resCD.conflictCount).toBe(2);
    const conflictsCD = await listMergeConflicts({ status: 'open', entityId: '8803:1' }, dbC);
    expect(conflictsCD.map((c) => c.field).sort()).toEqual(['folderId', 'note']);

    // 3. 等时间戳平局（T2 === T2）：即使一侧为 inbox，平局仍严格保留冲突
    const dbE = openDb('redline_e');
    const dbF = openDb('redline_f');
    vi.setSystemTime(T2);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8804,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8804/1',
        title: '等时间戳平局红线',
        author: 'carol',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'inbox',
      },
      dbE,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8804,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8804/1',
        title: '等时间戳平局红线',
        author: 'carol',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'guides',
      },
      dbF,
    );
    const resEF = await mergeBackupPayload(
      jsonRoundTrip(await buildSanitizedBackupPayload({ db: dbF })),
      dbE,
    );
    expect(resEF.conflictCount).toBe(1);
    const conflictsEF = await listMergeConflicts({ status: 'open', entityId: '8804:1' }, dbE);
    expect(conflictsEF[0]?.reason).toBe('equal-timestamp');
    expect(conflictsEF[0]?.field).toBe('folderId');

    // 同步测试 updateBookmarkNote 明确编辑不丢失
    await updateBookmarkNote('8804:1', '确认批注', dbE);
    expect((await dbE.bookmarks.get('8804:1'))?.note).toBe('确认批注');
  });
});
