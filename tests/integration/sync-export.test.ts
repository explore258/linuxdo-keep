// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import {
  getBookmarksNeedingSnapshotBackfill,
  getSnapshotMarkdown,
  reorderFolders,
  updateBookmarkNote,
  updateFolder,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { GistSyncAdapter, WebDavSyncAdapter } from '@/core/sync/adapter';
import {
  buildSanitizedBackupPayload,
  exportBookmarksToCsv,
  exportBookmarksToObsidianMarkdown,
  mergeBackupPayload,
} from '@/core/sync/exporter';
import { type AppSettings, DEFAULT_SETTINGS } from '@/types';

let webdavStoredBody = '';
let gistStoredBody = '';

const server = setupServer(
  http.put('https://dav.example.com/dav/dokeep/backup.json', async ({ request }) => {
    expect(request.headers.get('authorization')).toMatch(/^Basic /);
    webdavStoredBody = await request.text();
    return new HttpResponse(null, { status: 201 });
  }),
  http.get('https://dav.example.com/dav/dokeep/backup.json', () => {
    if (!webdavStoredBody) return new HttpResponse(null, { status: 404 });
    return new HttpResponse(webdavStoredBody, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }),
  http.post('https://api.github.com/gists', async ({ request }) => {
    const body = (await request.json()) as {
      public: boolean;
      files: Record<string, { content: string }>;
    };
    expect(body.public).toBe(false);
    gistStoredBody = body.files['dokeep-backup.json']?.content ?? '';
    return HttpResponse.json({ id: 'gist_mock_999' }, { status: 201 });
  }),
  http.get('https://api.github.com/gists/gist_mock_999', () => {
    return HttpResponse.json({
      id: 'gist_mock_999',
      files: { 'dokeep-backup.json': { content: gistStoredBody } },
    });
  }),
);

describe('脱敏导出、冲突合并与 WebDAV/Gist 云同步 (sync-export)', () => {
  let dbA: VaultDatabase;
  let dbB: VaultDatabase;

  it('旧库对象标签兼容单条、批量、导出与恢复，读取不会重写记录', async () => {
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 512,
        postNumber: 2,
        author: 'tester',
        title: '旧数据',
        url: 'https://linux.do/t/topic/512/2',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '原正文',
        note: '我的批注',
        starred: true,
      },
      dbA,
    );
    const raw = JSON.parse(
      JSON.stringify({
        ...bookmark,
        discourseTags: [
          { id: 1, name: '  docker ' },
          null,
          { slug: 'linux' },
          false,
          {},
          '原生标签',
        ],
      }),
    );
    await dbA.bookmarks.put(raw);
    const clean = { ...bookmark, discourseTags: ['docker', 'linux', '原生标签'] };
    expect(await dbA.bookmarks.get(bookmark.id)).toEqual(clean);
    expect(await dbA.bookmarks.bulkGet(['missing', bookmark.id])).toEqual([undefined, clean]);
    const payload = await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true });
    expect(payload.bookmarks).toEqual([clean]);
    expect(await dbA.bookmarks.toCollection().raw().first()).toEqual(raw);
    await mergeBackupPayload({ ...payload, bookmarks: [raw] }, dbB);
    expect(await dbB.bookmarks.toCollection().raw().first()).toEqual(clean);
    expect(await getSnapshotMarkdown(bookmark.id, dbB)).toBe('原正文');
  });

  it('仅同步元数据时按本机快照修正标记，完整恢复不受书签更新时间限制', async () => {
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 910,
        postNumber: 1,
        title: '测试',
        author: 'test',
        url: 'https://linux.do/t/topic/910',
        discourseCategory: '开发',
        discourseTags: [],
        snapshotMarkdown: '离线正文',
      },
      dbA,
    );
    const id = bookmark.id;
    const metadata = await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: false });
    await mergeBackupPayload(metadata, dbB);
    expect(await dbB.bookmarks.get(id)).toMatchObject({ hasSnapshot: false, snapshotSizeBytes: 0 });
    expect((await getBookmarksNeedingSnapshotBackfill(undefined, dbB)).map((b) => b.id)).toEqual([
      id,
    ]);
    await dbB.bookmarks.put(bookmark);
    await mergeBackupPayload(metadata, dbB);
    expect((await dbB.bookmarks.get(id))?.hasSnapshot).toBe(false);
    await mergeBackupPayload(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true }),
      dbB,
    );
    expect(await dbB.bookmarks.get(id)).toMatchObject({
      hasSnapshot: true,
      snapshotSizeBytes: bookmark.snapshotSizeBytes,
    });
    await mergeBackupPayload(
      {
        ...metadata,
        bookmarks: [
          {
            ...bookmark,
            updatedAt: bookmark.updatedAt + 1,
            hasSnapshot: false,
            snapshotSizeBytes: 0,
            note: '远端批注',
          },
        ],
      },
      dbB,
    );
    expect(await dbB.bookmarks.get(id)).toMatchObject({
      hasSnapshot: true,
      snapshotSizeBytes: bookmark.snapshotSizeBytes,
      note: '远端批注',
    });
    expect(await getSnapshotMarkdown(id, dbB)).toBe('离线正文');
  });

  it('同名异 ID 分类双向映射，修复旧悬空引用并保留本机新批注和私信标记', async () => {
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId: 911,
        postNumber: 1,
        title: '测试',
        author: 'user',
        url: 'https://linux.do/t/topic/911',
        discourseCategory: '开发',
        discourseTags: [],
      },
      dbA,
    );
    const payload = await buildSanitizedBackupPayload({ db: dbA });
    await mergeBackupPayload(payload, dbB);
    const folder = { ...payload.folders[0]!, isSystem: false, id: 'remote', name: 'MyNotes' };
    await dbA.folders.put(folder);
    await dbB.folders.put({ ...folder, id: 'local', name: 'mynotes' });
    await dbA.bookmarks.update(bookmark.id, {
      folderId: 'remote',
      updatedAt: bookmark.updatedAt + 1,
    });
    const incoming = await buildSanitizedBackupPayload({ db: dbA });
    await mergeBackupPayload(incoming, dbB);
    expect((await dbB.bookmarks.get(bookmark.id))?.folderId).toBe('local');
    await dbB.bookmarks.update(bookmark.id, {
      folderId: 'remote',
      note: '保留',
      updatedAt: bookmark.updatedAt + 2,
      isPrivateMessage: true,
    });
    await mergeBackupPayload(incoming, dbB);
    expect(await dbB.bookmarks.get(bookmark.id)).toMatchObject({ folderId: 'local', note: '保留' });
    await mergeBackupPayload(await buildSanitizedBackupPayload({ db: dbB }), dbA);
    expect(await dbA.bookmarks.get(bookmark.id)).toMatchObject({
      folderId: 'remote',
      note: '保留',
      isPrivateMessage: true,
    });
    await mergeBackupPayload(
      {
        ...incoming,
        bookmarks: [{ ...bookmark, folderId: 'missing', updatedAt: bookmark.updatedAt + 3 }],
      },
      dbA,
    );
    expect(await dbA.bookmarks.get(bookmark.id)).toMatchObject({
      folderId: 'inbox',
      isPrivateMessage: true,
    });
  });

  beforeAll(() => server.listen());
  afterAll(() => server.close());

  beforeEach(() => {
    dbA = createVaultDb(`test_sync_a_${crypto.randomUUID()}`);
    dbB = createVaultDb(`test_sync_b_${crypto.randomUUID()}`);
    webdavStoredBody = '';
    gistStoredBody = '';
  });

  afterEach(async () => {
    server.resetHandlers();
    await dbA.delete();
    await dbB.delete();
  });

  it('【密钥安全强断言】备份数据包强制剥离所有 API Key、WebDAV 密码和 Gist Token', async () => {
    const dirtySettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_SETTINGS.llm, apiKey: 'sk-live-secret-key-xyz' },
      sync: {
        ...DEFAULT_SETTINGS.sync,
        provider: 'webdav',
        webdavUrl: 'https://dav.example.com/dav',
        webdavUsername: 'me',
        webdavPassword: 'super-secret-dav-pass',
        gistToken: 'ghp_secret_token_999',
      },
    };

    await upsertBookmarkWithSnapshot(
      {
        topicId: 500,
        postNumber: 1,
        url: 'https://linux.do/t/topic/500',
        title: '密钥脱敏测试帖',
        author: 'sec',
        discourseCategory: '安全',
        discourseTags: ['security'],
        snapshotMarkdown: '快照正文测试',
      },
      dbA,
    );

    const payload = await buildSanitizedBackupPayload({
      db: dbA,
      settings: dirtySettings,
      includeSnapshots: true,
    });

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('sk-live-secret-key-xyz');
    expect(serialized).not.toContain('super-secret-dav-pass');
    expect(serialized).not.toContain('ghp_secret_token_999');
    expect(payload.settings?.llm.apiKey).toBe('');
    expect(payload.settings?.sync.webdavPassword).toBe('');
    expect(payload.settings?.sync.gistToken).toBe('');

    // 在另一台设备恢复（含压缩快照无损恢复）
    const merged = await mergeBackupPayload(payload, dbB);
    expect(merged.importedBookmarks).toBe(1);
    expect(merged.importedSnapshots).toBe(1);
    expect(await getSnapshotMarkdown('500:1', dbB)).toBe('快照正文测试');
  });

  it('WebDAV 与 GitHub Gist 适配器完整支持推送与拉取', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 501,
        postNumber: 1,
        url: 'https://linux.do/t/topic/501',
        title: '多端同步测试',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      dbA,
    );
    const payload = await buildSanitizedBackupPayload({ db: dbA });

    const webdav = new WebDavSyncAdapter({
      ...DEFAULT_SETTINGS.sync,
      provider: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'alice',
      webdavPassword: 'pw',
      webdavPath: '/dokeep/backup.json',
    });
    await webdav.push(payload);
    const pulledDav = await webdav.pull();
    expect(pulledDav?.bookmarks).toHaveLength(1);

    const gist = new GistSyncAdapter({
      ...DEFAULT_SETTINGS.sync,
      provider: 'gist',
      gistToken: 'ghp_mock',
      gistId: '',
    });
    await gist.push(payload);
    expect(gist.resolvedGistId).toBe('gist_mock_999');
    const pulledGist = await gist.pull();
    expect(pulledGist?.bookmarks[0]?.title).toBe('多端同步测试');
  });

  it('CSV 与 Obsidian Markdown 导出格式正确', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 502,
        postNumber: 1,
        url: 'https://linux.do/t/topic/502',
        title: '带"引号",逗号的标题',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'guides',
        tags: ['Obsidian', '笔记'],
        summary: '导出格式测试摘要',
        snapshotMarkdown: '这是离线快照正文。',
      },
      dbA,
    );

    await dbA.bookmarks.update('502:1', { excerpt: '原站预览文字' });
    await updateBookmarkNote('502:1', '亲测导出需带个人批注字段', dbA);

    const bookmarks = await dbA.bookmarks.toArray();
    const folders = await dbA.folders.toArray();

    const csv = exportBookmarksToCsv(bookmarks, folders);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"带""引号"",逗号的标题"');
    expect(csv).toContain('亲测导出需带个人批注字段');

    const md = await exportBookmarksToObsidianMarkdown(bookmarks, folders, dbA);
    expect(md).toContain('---');
    expect(md).toContain('#Obsidian #笔记');
    expect(md).toContain('**个人批注**：亲测导出需带个人批注字段');
    expect(md).toContain('这是离线快照正文。');
    expect(csv).toContain('原站预览文字');
    expect(md).not.toContain('原站预览文字');
    expect(md).toContain('**AI 摘要**：导出格式测试摘要');
  });

  it('备份合并按 updatedAt 同步分类改名、自定义图标与排序', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 503,
        postNumber: 1,
        url: 'https://linux.do/t/topic/503',
        title: '分类同步测试',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'guides',
      },
      dbB,
    );

    // 设备 A 对分类进行了改名、更换图标与排序调整（较新的 updatedAt）
    await updateFolder(
      'guides',
      { name: '实战攻略', description: '最新攻略说明', icon: 'flame' },
      dbA,
    );
    await reorderFolders(['tools', 'guides'], dbA);
    const futureTs = Date.now() + 5000;
    await dbA.folders.update('guides', { updatedAt: futureTs });
    await dbA.folders.update('tools', { updatedAt: futureTs });

    const payload = await buildSanitizedBackupPayload({ db: dbA });
    await mergeBackupPayload(payload, dbB);

    const syncedGuides = await dbB.folders.get('guides');
    const syncedTools = await dbB.folders.get('tools');
    expect(syncedGuides?.name).toBe('实战攻略');
    expect(syncedGuides?.icon).toBe('flame');
    expect(syncedGuides?.description).toBe('最新攻略说明');
    expect(syncedTools?.order).toBe(1);
    expect(syncedGuides?.order).toBe(2);
  });
});
