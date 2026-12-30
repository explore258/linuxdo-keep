// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import {
  addTagToBookmark,
  createFolder,
  deleteBookmark,
  getBookmarksNeedingSnapshotBackfill,
  getSnapshotMarkdown,
  importNativeBookmarkRecord,
  listMergeConflicts,
  mergeOrDeleteFolder,
  moveBookmarksFolderBatch,
  purgeExpiredTrash,
  reorderFolders,
  resolveMergeConflict,
  restoreBookmark,
  restoreBookmarksBatch,
  saveBackfilledSnapshot,
  softDeleteBookmark,
  toggleBookmarkStar,
  updateBookmarkNote,
  updateBookmarkReadStatus,
  updateBookmarksTagsBatch,
  updateFolder,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { GistSyncAdapter, WebDavSyncAdapter } from '@/core/sync/adapter';
import {
  buildSanitizedBackupPayload,
  exportBookmarksToCsv,
  exportBookmarksToObsidianMarkdown,
  formatMergeSafetyNotice,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';
import { executeSyncRun } from '@/entrypoints/background/handlers';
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

describe('备份合并安全与冲突保留回归（合成数据隔离验证）', () => {
  const T_BASE = 1_700_000_001_000;
  const T_A = 1_700_000_002_000;
  const T_B = 1_700_000_003_000;
  const T_C = 1_700_000_004_000;
  const openedDbs: VaultDatabase[] = [];

  function openTempDb(label: string): VaultDatabase {
    const db = createVaultDb(`test_merge_safety_${label}_${crypto.randomUUID()}`);
    openedDbs.push(db);
    return db;
  }

  /** 模拟真实 JSON 文件 / WebDAV / Gist 往返，验证 undefined 键被 JSON 序列化移除后的行为 */
  function jsonRoundTrip(payload: VaultBackupPayload): VaultBackupPayload {
    return JSON.parse(JSON.stringify(payload)) as VaultBackupPayload;
  }

  /** 构造去掉全部可能新增元数据的纯旧版 v1 备份（并在末尾做 JSON 往返确保不重新注入 undefined 键） */
  function toPureLegacyV1Payload(payload: VaultBackupPayload): VaultBackupPayload {
    const cloned = jsonRoundTrip(payload);
    return jsonRoundTrip({
      version: 1,
      exportedAt: cloned.exportedAt,
      folders: cloned.folders.map((f) => ({
        id: f.id,
        name: f.name,
        description: f.description,
        icon: f.icon,
        color: f.color,
        order: f.order,
        isSystem: f.isSystem,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
      })),
      bookmarks: cloned.bookmarks.map((b) => ({
        id: b.id,
        topicId: b.topicId,
        postNumber: b.postNumber,
        url: b.url,
        title: b.title,
        author: b.author,
        discourseCategory: b.discourseCategory,
        discourseTags: b.discourseTags,
        excerpt: b.excerpt,
        legacySummary: b.legacySummary,
        folderId: b.folderId,
        tags: b.tags,
        summary: b.summary,
        note: b.note,
        contentType: b.contentType,
        timeliness: b.timeliness,
        extractedLinks: b.extractedLinks,
        aiSuggestion: b.aiSuggestion,
        aiError: b.aiError,
        aiDismissed: b.aiDismissed,
        aiStatus: b.aiStatus,
        readStatus: b.readStatus,
        aliveStatus: b.aliveStatus,
        starred: b.starred,
        starredAt: b.starredAt,
        deletedAt: b.deletedAt,
        remindAt: b.remindAt,
        discoursePostId: b.discoursePostId,
        source: b.source,
        snapshotBackfillFailed: b.snapshotBackfillFailed,
        isPrivateMessage: b.isPrivateMessage,
        hasSnapshot: b.hasSnapshot,
        snapshotSizeBytes: b.snapshotSizeBytes,
        postCreatedAt: b.postCreatedAt,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
        lastCheckedAt: b.lastCheckedAt,
      })),
      settings: cloned.settings,
      snapshots: cloned.snapshots,
    });
  }

  async function seedBaselineBookmark(
    db: VaultDatabase,
    overrides?: {
      topicId?: number;
      postNumber?: number;
      note?: string;
      tags?: string[];
      folderId?: string;
      readStatus?: 'unread' | 'read' | 'archived';
      starred?: boolean;
      source?: 'inpage' | 'native-import' | 'native-sync';
      isPrivateMessage?: boolean;
      snapshotMarkdown?: string;
    },
  ): Promise<string> {
    vi.setSystemTime(T_BASE);
    const topicId = overrides?.topicId ?? 2001;
    const postNumber = overrides?.postNumber ?? 1;
    const { bookmark } = await upsertBookmarkWithSnapshot(
      {
        topicId,
        postNumber,
        url: `https://linux.do/t/topic/${topicId}/${postNumber}`,
        title: `合成基线帖 ${topicId}#${postNumber}`,
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['baseline'],
        folderId: overrides?.folderId ?? 'inbox',
        tags: overrides?.tags ?? ['基础标签'],
        note: overrides?.note,
        readStatus: overrides?.readStatus ?? 'unread',
        starred: overrides?.starred ?? false,
        source: overrides?.source ?? 'inpage',
        isPrivateMessage: overrides?.isPrivateMessage,
        snapshotMarkdown: overrides?.snapshotMarkdown ?? `基线正文 ${topicId}#${postNumber}`,
        createdAt: T_BASE,
      },
      db,
    );
    return bookmark.id;
  }

  async function clonePayloadToCleanDb(
    label: string,
    payload: VaultBackupPayload,
  ): Promise<VaultDatabase> {
    const target = openTempDb(label);
    await mergeBackupPayload(jsonRoundTrip(payload), target);
    return target;
  }

  async function captureDbState(db: VaultDatabase) {
    const [folders, bookmarks, snapshots, tombstones, mergeConflicts, nativeIgnored, aiQueue] =
      await Promise.all([
        db.folders.orderBy('id').toArray(),
        db.bookmarks.orderBy('id').toArray(),
        db.snapshots.orderBy('bookmarkId').toArray(),
        db.tombstones.orderBy('id').toArray(),
        db.mergeConflicts.orderBy('id').toArray(),
        db.nativeIgnored.orderBy('id').toArray(),
        db.aiQueue.orderBy('bookmarkId').toArray(),
      ]);
    return {
      folders,
      bookmarks,
      snapshots: snapshots.map((s) => ({
        bookmarkId: s.bookmarkId,
        format: s.format,
        rawCharCount: s.rawCharCount,
        capturedAt: s.capturedAt,
        bytes: Array.from(s.compressed),
      })),
      tombstones,
      mergeConflicts,
      nativeIgnored,
      aiQueue,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T_BASE);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (openedDbs.length > 0) {
      const db = openedDbs.pop();
      if (db) await db.delete();
    }
  });

  it('同源 A 新增批注(T_A) 与 B 稍后改已读(T_B)：干净副本 A←B（JSON 往返）应保留两项独立修改', async () => {
    const seedDb = openTempDb('seed_ab_1');
    const id = await seedBaselineBookmark(seedDb);
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('a_note_1', basePayload);
    const dbB = await clonePayloadToCleanDb('b_read_1', basePayload);

    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '设备 A 新增的个人批注', dbA);

    vi.setSystemTime(T_B);
    await updateBookmarkReadStatus(id, 'read', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const targetAB = await clonePayloadToCleanDb('target_ab', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    const recAB = await targetAB.bookmarks.get(id);
    expect({ note: recAB?.note, readStatus: recAB?.readStatus }).toEqual({
      note: '设备 A 新增的个人批注',
      readStatus: 'read',
    });
  });

  it('同源 A 新增批注(T_A) 与 B 稍后改已读(T_B)：干净副本 B←A（JSON 往返）应保留两项独立修改', async () => {
    const seedDb = openTempDb('seed_ab_2');
    const id = await seedBaselineBookmark(seedDb);
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('a_note_2', basePayload);
    const dbB = await clonePayloadToCleanDb('b_read_2', basePayload);

    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '设备 A 新增的个人批注', dbA);

    vi.setSystemTime(T_B);
    await updateBookmarkReadStatus(id, 'read', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const targetBA = await clonePayloadToCleanDb('target_ba', payloadB);
    await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);
    const recBA = await targetBA.bookmarks.get(id);
    expect({ note: recBA?.note, readStatus: recBA?.readStatus }).toEqual({
      note: '设备 A 新增的个人批注',
      readStatus: 'read',
    });
  });

  it('等时间戳(T_A === T_B) 独立修改：双向合并(A←B 与 B←A)应收敛一致且不丢失任一方变更', async () => {
    const seedDb = openTempDb('seed_eq');
    const id = await seedBaselineBookmark(seedDb);
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('eq_a', basePayload);
    const dbB = await clonePayloadToCleanDb('eq_b', basePayload);

    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '等时间戳下的 A 批注', dbA);
    await updateBookmarkReadStatus(id, 'read', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const targetAB = await clonePayloadToCleanDb('eq_ab', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    const recAB = await targetAB.bookmarks.get(id);

    const targetBA = await clonePayloadToCleanDb('eq_ba', payloadB);
    await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);
    const recBA = await targetBA.bookmarks.get(id);

    expect({
      ab: { note: recAB?.note, readStatus: recAB?.readStatus },
      ba: { note: recBA?.note, readStatus: recBA?.readStatus },
    }).toEqual({
      ab: { note: '等时间戳下的 A 批注', readStatus: 'read' },
      ba: { note: '等时间戳下的 A 批注', readStatus: 'read' },
    });
  });

  it('重复导入幂等且完整导出恢复到第三库 dbC 不丢字段与快照', async () => {
    const seedDb = openTempDb('seed_c');
    const id = await seedBaselineBookmark(seedDb, { snapshotMarkdown: '完整正文供第三库恢复' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('repeat_a', basePayload);
    const dbB = await clonePayloadToCleanDb('repeat_b', basePayload);

    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '重复导入校验批注', dbA);
    vi.setSystemTime(T_B);
    await updateBookmarkReadStatus(id, 'read', dbB);

    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    await mergeBackupPayload(jsonRoundTrip(payloadB), dbA);
    const afterFirst = await captureDbState(dbA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), dbA);
    const afterSecond = await captureDbState(dbA);

    expect(afterSecond.bookmarks).toHaveLength(1);
    expect(afterSecond).toEqual(afterFirst);

    const mergedExport = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const dbC = openTempDb('restore_c');
    await mergeBackupPayload(mergedExport, dbC);

    const recC = await dbC.bookmarks.get(id);
    expect({
      note: recC?.note,
      readStatus: recC?.readStatus,
      snapshot: await getSnapshotMarkdown(id, dbC),
    }).toEqual({
      note: '重复导入校验批注',
      readStatus: 'read',
      snapshot: '完整正文供第三库恢复',
    });
  });

  it('同字段并发冲突（双方均修改批注）：双向、等时与导出恢复均保留可识别可恢复信息且重复合并不增副本', async () => {
    const seedDb = openTempDb('seed_conflict');
    const id = await seedBaselineBookmark(seedDb, { note: '原始基线批注' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('conflict_a', basePayload);
    const dbB = await clonePayloadToCleanDb('conflict_b', basePayload);

    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '设备 A 修订批注内容', dbA);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, '设备 B 修订批注内容', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    // A←B：主批注保持干净（方案 A 选较新的 B），但导出 JSON 必须携带可恢复的 A 修订信息
    const targetAB = await clonePayloadToCleanDb('conflict_ab', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    const exportedABOnce = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: targetAB,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    // B←A：反向合并后导出 JSON 也必须同时保留双方修订信息
    const targetBA = await clonePayloadToCleanDb('conflict_ba', payloadB);
    await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);
    const exportedBA = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: targetBA,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    expect((await targetAB.bookmarks.get(id))?.note).toBe('设备 B 修订批注内容');
    expect((await targetBA.bookmarks.get(id))?.note).toBe('设备 B 修订批注内容');
    expect(JSON.stringify(exportedABOnce)).toContain('设备 A 修订批注内容');
    expect(JSON.stringify(exportedBA)).toContain('设备 A 修订批注内容');

    // 重复导入同一份 payloadB 不得重复追加冲突副本
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    const exportedABTwice = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: targetAB,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    expect(exportedABTwice).toEqual(exportedABOnce);
  });

  it('同字段等时间戳冲突（T_A === T_B 双方修改批注）：A←B 与 B←A 主值方向无关收敛一致且保留双方内容', async () => {
    const seedDb = openTempDb('seed_conflict_eq');
    const id = await seedBaselineBookmark(seedDb, { note: '原始基线批注' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const eqA = await clonePayloadToCleanDb('conflict_eq_a', basePayload);
    const eqB = await clonePayloadToCleanDb('conflict_eq_b', basePayload);
    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '等时冲突版本 A', eqA);
    await updateBookmarkNote(id, '等时冲突版本 B', eqB);

    const eqPayloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: eqA, includeSnapshots: true, includeTrashed: true }),
    );
    const eqPayloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: eqB, includeSnapshots: true, includeTrashed: true }),
    );
    const eqTargetAB = await clonePayloadToCleanDb('conflict_eq_ab', eqPayloadA);
    await mergeBackupPayload(jsonRoundTrip(eqPayloadB), eqTargetAB);
    const eqTargetBA = await clonePayloadToCleanDb('conflict_eq_ba', eqPayloadB);
    await mergeBackupPayload(jsonRoundTrip(eqPayloadA), eqTargetBA);

    expect((await eqTargetAB.bookmarks.get(id))?.note).toBe(
      (await eqTargetBA.bookmarks.get(id))?.note,
    );
    const eqExportAB = JSON.stringify(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: eqTargetAB,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
    );
    expect(eqExportAB).toContain('等时冲突版本 A');
    expect(eqExportAB).toContain('等时冲突版本 B');
  });

  it('普通自动保存（updateBookmarkNote 非空编辑）不得销毁未决冲突候选，且后续重放旧包不覆盖新主值', async () => {
    const seedDb = openTempDb('seed_autosave_conflict');
    const id = await seedBaselineBookmark(seedDb, { note: '初始批注' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('autosave_a', basePayload);
    const dbB = await clonePayloadToCleanDb('autosave_b', basePayload);
    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '未读败者批注 A', dbA);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, '当前主批注 B', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const target = await clonePayloadToCleanDb('autosave_target', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), target);

    // 模拟 vault/App.tsx:1372,1468 普通编辑自动保存（非显式解决冲突、非显式清空）
    vi.setSystemTime(T_C);
    await updateBookmarkNote(id, '当前主批注 B（自动保存顺手修正）', target);

    // 再重放旧包 A，不得覆盖新主值，且未读败者 A 仍须完整保留在导出 JSON 的未决冲突中
    await mergeBackupPayload(jsonRoundTrip(payloadA), target);
    const exported = JSON.stringify(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: target,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
    );
    expect((await target.bookmarks.get(id))?.note).toBe('当前主批注 B（自动保存顺手修正）');
    expect(exported).toContain('未读败者批注 A');
  });

  it('标签并发增删（真实写入口+固定时钟）与旧格式对象标签：保留双方新增、待删标签不复活且规范化对象标签', async () => {
    const seedDb = openTempDb('seed_tags');
    const id = await seedBaselineBookmark(seedDb, { tags: ['共享标签', '待删标签'] });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('tags_a', basePayload);
    const dbB = await clonePayloadToCleanDb('tags_b', basePayload);

    vi.setSystemTime(T_A);
    await addTagToBookmark(id, '标签A', dbA);

    vi.setSystemTime(T_B);
    await updateBookmarksTagsBatch([id], { addTags: ['标签B'], removeTags: ['待删标签'] }, dbB);

    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );
    const legacyPayloadB: VaultBackupPayload = {
      ...payloadB,
      bookmarks: payloadB.bookmarks.map((b) => ({
        ...b,
        discourseTags: [
          { id: 1, name: ' 旧对象标签 ' },
          { slug: 'legacy-slug' },
          null,
        ] as unknown as string[],
      })),
    };

    await mergeBackupPayload(legacyPayloadB, dbA);
    const merged = await dbA.bookmarks.get(id);
    expect(merged?.tags).toContain('共享标签');
    expect(merged?.tags).toContain('标签A');
    expect(merged?.tags).toContain('标签B');
    expect(merged?.tags).not.toContain('待删标签');
    expect(merged?.discourseTags).toEqual(['旧对象标签', 'legacy-slug']);
  });

  it('标签同刻删增(T_A === T_B) 与纯旧包差异：双向收敛一致、不静默复活已删标签且保留可恢复差异', async () => {
    const seedDb = openTempDb('seed_tags_tie');
    const id = await seedBaselineBookmark(seedDb, { tags: ['共享标签', '临界标签'] });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('tags_tie_a', basePayload);
    const dbB = await clonePayloadToCleanDb('tags_tie_b', basePayload);

    // 同一时刻：A 删除 '临界标签'，B 新增 '并发标签'（同时仍带着 '临界标签'）
    vi.setSystemTime(T_A);
    await updateBookmarksTagsBatch([id], { removeTags: ['临界标签'] }, dbA);
    await addTagToBookmark(id, '并发标签', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const targetAB = await clonePayloadToCleanDb('tags_tie_ab', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);

    const targetBA = await clonePayloadToCleanDb('tags_tie_ba', payloadB);
    await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);

    const tagsAB = (await targetAB.bookmarks.get(id))?.tags ?? [];
    const tagsBA = (await targetBA.bookmarks.get(id))?.tags ?? [];
    expect(tagsAB).toEqual(tagsBA);
    expect(tagsAB).toContain('共享标签');
    expect(tagsAB).toContain('并发标签');
    expect(tagsAB).not.toContain('临界标签');
  });

  it('同标签同刻删增(addedAt === removedAt)：双向收敛一致、不静默复活删除且保留待确认候选', async () => {
    const seedDb = openTempDb('seed_tags_same_tie');
    const id = await seedBaselineBookmark(seedDb, { tags: ['共享标签'] });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    // A 先增后于 T_A 删除 '临界同刻标签'，B 于同刻 T_A 新增 '临界同刻标签'
    const dbA = await clonePayloadToCleanDb('same_tag_a', basePayload);
    const dbB = await clonePayloadToCleanDb('same_tag_b', basePayload);
    vi.setSystemTime(T_BASE + 500);
    await addTagToBookmark(id, '临界同刻标签', dbA);
    vi.setSystemTime(T_A);
    await updateBookmarksTagsBatch([id], { removeTags: ['临界同刻标签'] }, dbA);
    await addTagToBookmark(id, '临界同刻标签', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const tieAB = await clonePayloadToCleanDb('same_tag_ab', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), tieAB);
    const tieBA = await clonePayloadToCleanDb('same_tag_ba', payloadB);
    await mergeBackupPayload(jsonRoundTrip(payloadA), tieBA);

    const tieTagsAB = (await tieAB.bookmarks.get(id))?.tags ?? [];
    const tieTagsBA = (await tieBA.bookmarks.get(id))?.tags ?? [];
    expect(tieTagsAB).toEqual(tieTagsBA);
    expect(tieTagsAB).not.toContain('临界同刻标签');
    const tieExport = JSON.stringify(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: tieAB,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
    );
    expect(tieExport).toContain('临界同刻标签');
  });

  it('纯旧版 v1 标签无共同历史差异：固定取精确交集、双向收敛且差集保留为待确认候选', async () => {
    const seedDb = openTempDb('seed_tags_pure_legacy');
    const id = await seedBaselineBookmark(seedDb, { tags: ['共享标签'] });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    // 即使 B 的 updatedAt(T_B) 晚于 A(T_A)，纯旧包无 tagMeta 无法证明差集是新增还是删除，必须固定取精确交集
    const legacyA = toPureLegacyV1Payload({
      ...basePayload,
      bookmarks: basePayload.bookmarks.map((b) => ({
        ...b,
        tags: ['共享标签', '纯旧A独有'],
        updatedAt: T_A,
      })),
    });
    const legacyB = toPureLegacyV1Payload({
      ...basePayload,
      bookmarks: basePayload.bookmarks.map((b) => ({
        ...b,
        tags: ['共享标签', '纯旧B独有'],
        updatedAt: T_B,
      })),
    });

    const legAB = await clonePayloadToCleanDb('leg_tag_ab', legacyA);
    await mergeBackupPayload(jsonRoundTrip(legacyB), legAB);
    const legBA = await clonePayloadToCleanDb('leg_tag_ba', legacyB);
    await mergeBackupPayload(jsonRoundTrip(legacyA), legBA);

    const tagsAB = (await legAB.bookmarks.get(id))?.tags ?? [];
    const tagsBA = (await legBA.bookmarks.get(id))?.tags ?? [];
    expect(tagsAB).toEqual(['共享标签']);
    expect(tagsBA).toEqual(['共享标签']);

    const legExport = JSON.stringify(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: legAB,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
    );
    expect(legExport).toContain('纯旧A独有');
    expect(legExport).toContain('纯旧B独有');
  });

  it('回收站软删除不因另一端较晚修改无关字段（已读）而被复活', async () => {
    const seedDb = openTempDb('seed_trash');
    const trashId = await seedBaselineBookmark(seedDb, { topicId: 2010, postNumber: 1 });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('trash_a', basePayload);
    const dbB = await clonePayloadToCleanDb('trash_b', basePayload);

    vi.setSystemTime(T_A);
    await softDeleteBookmark(trashId, dbA);

    vi.setSystemTime(T_B);
    await updateBookmarkReadStatus(trashId, 'read', dbB);

    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );
    await mergeBackupPayload(payloadB, dbA);

    expect((await dbA.bookmarks.get(trashId))?.deletedAt).toBe(T_A);
  });

  it('显式永久删除（普通与原生收藏）：旧备份与较晚仅改已读/更新快照的远端包均不得复活条目及快照', async () => {
    const seedDb = openTempDb('seed_perm_del');
    const permInpageId = await seedBaselineBookmark(seedDb, {
      topicId: 2011,
      postNumber: 1,
      source: 'inpage',
    });
    const permNativeId = await seedBaselineBookmark(seedDb, {
      topicId: 2012,
      postNumber: 1,
      source: 'native-import',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('perm_a', basePayload);
    const dbB = await clonePayloadToCleanDb('perm_b', basePayload);

    // A 在 T_A 永久删除两条收藏
    vi.setSystemTime(T_A);
    await deleteBookmark(permInpageId, dbA);
    await deleteBookmark(permNativeId, dbA);

    // B 在更晚时刻 T_B 仅改已读并写入更新快照（并非删后重建）
    vi.setSystemTime(T_B);
    await updateBookmarkReadStatus(permInpageId, 'read', dbB);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 2012,
        postNumber: 1,
        url: 'https://linux.do/t/topic/2012/1',
        title: '合成基线帖 2012#1',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['baseline'],
        source: 'native-import',
        snapshotMarkdown: 'B 在 T_B 抓取的更新快照正文',
      },
      dbB,
    );

    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    // 先导入旧基线，再导入 T_B 仅改已读/含更新快照的远端包，均不得复活
    await mergeBackupPayload(jsonRoundTrip(basePayload), dbA);
    await mergeBackupPayload(payloadB, dbA);

    expect({
      inpageBookmark: Boolean(await dbA.bookmarks.get(permInpageId)),
      inpageSnapshot: Boolean(await dbA.snapshots.get(permInpageId)),
      nativeBookmark: Boolean(await dbA.bookmarks.get(permNativeId)),
      nativeSnapshot: Boolean(await dbA.snapshots.get(permNativeId)),
    }).toEqual({
      inpageBookmark: false,
      inpageSnapshot: false,
      nativeBookmark: false,
      nativeSnapshot: false,
    });
  });

  it('仅远端永久删除对本地活项（B←A 与等时间戳）：应移入可逆隔离而非无感知保留活项或直接抹除本地编辑', async () => {
    const seedDb = openTempDb('seed_remote_tomb');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 2015,
      postNumber: 1,
      snapshotMarkdown: '本地需保护的离线正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('remote_tomb_a', basePayload);
    const dbB = await clonePayloadToCleanDb('remote_tomb_b', basePayload);

    // 同一时刻 T_A：A 永久删除，B 编辑批注
    vi.setSystemTime(T_A);
    await deleteBookmark(id, dbA);
    await updateBookmarkNote(id, '本地并发编辑的珍贵批注', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    await mergeBackupPayload(payloadA, dbB);

    const recB = await dbB.bookmarks.get(id);
    // 期望：可逆隔离（非活跃态即 deletedAt 非空，同时保留本地批注与离线快照供恢复）
    expect({
      quarantinedInTrash: Boolean(recB?.deletedAt),
      localNotePreserved: recB?.note,
      localSnapshotPreserved: await getSnapshotMarkdown(id, dbB),
    }).toEqual({
      quarantinedInTrash: true,
      localNotePreserved: '本地并发编辑的珍贵批注',
      localSnapshotPreserved: '本地需保护的离线正文',
    });
  });

  it('31 天前远端墓碑隔离本地活项：执行 purgeExpiredTrash(30) 及时间推进 31 天重复清理后仍完整保留', async () => {
    const DAY_MS = 86_400_000;
    const T_DEL_31D_AGO = T_BASE;
    const T_NOW = T_BASE + 31 * DAY_MS;

    const seedDb = openTempDb('seed_quarantine_purge');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 20151,
      postNumber: 1,
      snapshotMarkdown: '超 30 天墓碑隔离需保护的离线正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('qp_a', basePayload);
    const dbB = await clonePayloadToCleanDb('qp_b', basePayload);

    // A 在 31 天前永久删除，B 在今天仍有本地活项及新批注
    vi.setSystemTime(T_DEL_31D_AGO);
    await deleteBookmark(id, dbA);
    vi.setSystemTime(T_NOW);
    await updateBookmarkNote(id, '本地未决隔离批注', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    await mergeBackupPayload(payloadA, dbB);

    // 模拟 vault/sidepanel/background 启动时以默认 30 天执行过期清理，再推进 31 天重复清理
    await purgeExpiredTrash(30, dbB, T_NOW);
    await purgeExpiredTrash(30, dbB, T_NOW + 31 * DAY_MS);

    const recAfterPurge = await dbB.bookmarks.get(id);
    expect({
      stillQuarantined: Boolean(recAfterPurge?.deletedAt),
      notePreserved: recAfterPurge?.note,
      snapshotPreserved: await getSnapshotMarkdown(id, dbB),
    }).toEqual({
      stillQuarantined: true,
      notePreserved: '本地未决隔离批注',
      snapshotPreserved: '超 30 天墓碑隔离需保护的离线正文',
    });
  });

  it('合并回推(handlers.ts merge→push 模拟)：本地隔离项及其本地内容与冲突不得回推至已永删端', async () => {
    const seedDb = openTempDb('seed_pushback');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 20152,
      postNumber: 1,
      snapshotMarkdown: '本地正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('pb_a', basePayload);
    const dbB = await clonePayloadToCleanDb('pb_b', basePayload);

    vi.setSystemTime(T_A);
    await deleteBookmark(id, dbA);
    await updateBookmarkNote(id, '仅在 B 本地的私密隔离批注', dbB);

    // 1. B 拉取 A 的删除包合并（本地隔离）
    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    await mergeBackupPayload(payloadA, dbB);

    // 2. 模拟 handlers.ts:145 默认 includeTrashed=true, includeSnapshots=false 生成回推包（含密钥脱敏校验）
    const dirtySettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_SETTINGS.llm, apiKey: 'sk-pushback-secret' },
      sync: { ...DEFAULT_SETTINGS.sync, webdavPassword: 'dav-pushback-secret' },
    };
    const pushBackPayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbB,
        settings: dirtySettings,
        includeSnapshots: false,
      }),
    );

    const serializedPush = JSON.stringify(pushBackPayload);
    expect(serializedPush).not.toContain('sk-pushback-secret');
    expect(serializedPush).not.toContain('dav-pushback-secret');
    expect(pushBackPayload.bookmarks.find((b) => b.id === id)).toBeUndefined();
    expect(serializedPush).not.toContain('仅在 B 本地的私密隔离批注');

    // 3. 已永删端 A 拉取该回推包后仍保持永删，且本地未收到 B 的隔离内容
    await mergeBackupPayload(pushBackPayload, dbA);
    expect(await dbA.bookmarks.get(id)).toBeUndefined();
  });

  it('nativeIgnored 命中但缺少明确重建证据（含旧手工 inpage 备份）：阻止自动激活到活跃库', async () => {
    const seedDb = openTempDb('seed_native_ignored');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 2018,
      postNumber: 1,
      source: 'native-import',
      snapshotMarkdown: '旧原生书签正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('ni_a', basePayload);
    vi.setSystemTime(T_A);
    await deleteBookmark(id, dbA);
    expect(await dbA.nativeIgnored.get(id)).toEqual({ id });

    // 构造早于永删或无 recreatedAt 证据的纯旧版手工 inpage 备份
    const legacyManualInpage = toPureLegacyV1Payload({
      ...basePayload,
      bookmarks: basePayload.bookmarks.map((b) => ({
        ...b,
        source: 'inpage',
        createdAt: T_B,
        updatedAt: T_B,
      })),
    });

    await mergeBackupPayload(legacyManualInpage, dbA);
    const rec = await dbA.bookmarks.get(id);
    // 缺少明确删除后重建证据，不得自动激活为活跃收藏
    expect(Boolean(rec && !rec.deletedAt)).toBe(false);
  });

  it('永久删除后明确重新收藏(T_C > T_A)再导旧包（含原生收藏）：保留新记录并隔离删除前的旧字段与旧快照', async () => {
    const seedDb = openTempDb('seed_recreate');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 2016,
      postNumber: 1,
      source: 'native-import',
      note: '删除前的旧批注',
      snapshotMarkdown: '删除前的旧正文',
    });
    const oldPayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: seedDb,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    const dbA = await clonePayloadToCleanDb('recreate_a', oldPayload);
    vi.setSystemTime(T_A);
    await deleteBookmark(id, dbA);

    // 删除后于 T_C 明确重新收藏同一楼层（新正文、无旧批注）
    vi.setSystemTime(T_C);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 2016,
        postNumber: 1,
        url: 'https://linux.do/t/topic/2016/1',
        title: '合成基线帖 2016#1（重建）',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['recreated'],
        snapshotMarkdown: '重建后的新正文',
      },
      dbA,
    );

    // 构造携带删除前旧批注和旧快照、但 updatedAt 被无关同步抬高到 T_C+1000 的旧代备份
    const staleIncarnationPayload = jsonRoundTrip(oldPayload);
    staleIncarnationPayload.bookmarks = staleIncarnationPayload.bookmarks.map((b) =>
      b.id === id ? { ...b, updatedAt: T_C + 1000 } : b,
    );
    staleIncarnationPayload.snapshots = staleIncarnationPayload.snapshots?.map((s) =>
      s.bookmarkId === id ? { ...s, capturedAt: T_C + 1000 } : s,
    );

    await mergeBackupPayload(staleIncarnationPayload, dbA);

    const rec = await dbA.bookmarks.get(id);
    expect({
      exists: Boolean(rec && !rec.deletedAt),
      noteNotPolluted: rec?.note,
      snapshotNotPolluted: await getSnapshotMarkdown(id, dbA),
    }).toEqual({
      exists: true,
      noteNotPolluted: undefined,
      snapshotNotPolluted: '重建后的新正文',
    });
  });

  it('自定义分类删除与引用：旧备份不得复活已删分类且关联书签不产生悬空分类引用', async () => {
    const seedDb = openTempDb('seed_del_folder');
    vi.setSystemTime(T_BASE);
    const custom = await createFolder('待删专栏', '旧专栏说明', seedDb, 'book-open');
    const bid = await seedBaselineBookmark(seedDb, {
      topicId: 2017,
      postNumber: 1,
      folderId: custom.id,
    });
    const basePayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: seedDb,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    const dbA = await clonePayloadToCleanDb('del_folder_a', basePayload);
    vi.setSystemTime(T_A);
    await mergeOrDeleteFolder(custom.id, 'inbox', dbA);

    // 再导入旧备份（仍包含 custom 分类和指向 custom.id 的书签）
    await mergeBackupPayload(jsonRoundTrip(basePayload), dbA);

    const deletedFolder = await dbA.folders.get(custom.id);
    const bookmark = await dbA.bookmarks.get(bid);
    const folderStillExists = bookmark ? Boolean(await dbA.folders.get(bookmark.folderId)) : false;
    expect({
      deletedFolderResurrected: Boolean(deletedFolder),
      bookmarkFolderValid: folderStillExists,
      bookmarkFolderId: bookmark?.folderId,
    }).toEqual({
      deletedFolderResurrected: false,
      bookmarkFolderValid: true,
      bookmarkFolderId: 'inbox',
    });
  });

  it('区分纯旧版 v1 缺字段与显式清空字段（JSON 往返）：缺 note/starred 不清空本地批注与星标，显式清空不复活', async () => {
    const seedDb = openTempDb('seed_clear');
    const missingFieldId = await seedBaselineBookmark(seedDb, { topicId: 2013, postNumber: 1 });
    const explicitClearId = await seedBaselineBookmark(seedDb, {
      topicId: 2014,
      postNumber: 1,
      note: '基线已有批注',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('clear_a', basePayload);
    const dbB = await clonePayloadToCleanDb('clear_b', basePayload);

    // A 侧真实写入口：为 missingFieldId 添加批注并标星；显式清空 explicitClearId 的批注
    vi.setSystemTime(T_A);
    await updateBookmarkNote(missingFieldId, '本地待保留批注', dbA);
    await toggleBookmarkStar(missingFieldId, dbA);
    await updateBookmarkNote(explicitClearId, '', dbA);

    // B 侧在更晚时间仅改已读
    vi.setSystemTime(T_B);
    await updateBookmarkReadStatus(missingFieldId, 'read', dbB);
    await updateBookmarkReadStatus(explicitClearId, 'read', dbB);

    // 对 missingFieldId 构造纯旧版 v1（去掉全部扩展元数据，并删去 note 与 starred 键），走真实 JSON 往返
    const rawPayloadB = await buildSanitizedBackupPayload({
      db: dbB,
      includeSnapshots: true,
      includeTrashed: true,
    });
    const pureLegacyMissing = jsonRoundTrip(
      toPureLegacyV1Payload({
        ...rawPayloadB,
        bookmarks: rawPayloadB.bookmarks
          .filter((b) => b.id === missingFieldId)
          .map((b) => {
            const legacy = { ...b };
            delete legacy.note;
            delete legacy.starred;
            delete legacy.starredAt;
            return legacy;
          }),
      }),
    );
    expect('note' in (pureLegacyMissing.bookmarks[0] ?? {})).toBe(false);
    expect('starred' in (pureLegacyMissing.bookmarks[0] ?? {})).toBe(false);

    const newPayloadExplicit = jsonRoundTrip({
      ...rawPayloadB,
      bookmarks: rawPayloadB.bookmarks.filter((b) => b.id === explicitClearId),
    });

    await mergeBackupPayload(pureLegacyMissing, dbA);
    await mergeBackupPayload(newPayloadExplicit, dbA);

    // 同时验证显式清空经 JSON 往返导出后再导入第三库也能覆盖旧批注
    const exportedA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const dbC = await clonePayloadToCleanDb('clear_c', basePayload);
    await mergeBackupPayload(exportedA, dbC);

    const recMissing = await dbA.bookmarks.get(missingFieldId);
    const recExplicitA = await dbA.bookmarks.get(explicitClearId);
    const recExplicitC = await dbC.bookmarks.get(explicitClearId);

    expect({
      missingFieldNote: recMissing?.note,
      missingFieldStarred: recMissing?.starred,
      explicitClearNoteInA: recExplicitA?.note,
      explicitClearReadInA: recExplicitA?.readStatus,
      explicitClearNoteInC: recExplicitC?.note,
    }).toEqual({
      missingFieldNote: '本地待保留批注',
      missingFieldStarred: true,
      explicitClearNoteInA: undefined,
      explicitClearReadInA: 'read',
      explicitClearNoteInC: undefined,
    });
  });

  it('分类独立字段更新、同名映射、悬空引用与私信保护', async () => {
    const seedDb = openTempDb('seed_folder');
    vi.setSystemTime(T_BASE);
    const custom = await createFolder('自建专栏', '初始说明', seedDb, 'book-open');
    const pmId = await seedBaselineBookmark(seedDb, {
      topicId: 2020,
      postNumber: 1,
      folderId: custom.id,
      isPrivateMessage: true,
    });

    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('folder_a', basePayload);
    const dbB = await clonePayloadToCleanDb('folder_b', basePayload);

    vi.setSystemTime(T_A);
    await updateFolder(custom.id, { description: '设备 A 更新的分类说明' }, dbA);

    vi.setSystemTime(T_B);
    await updateFolder(custom.id, { icon: 'flame' }, dbB);
    await dbB.bookmarks.update(pmId, { isPrivateMessage: false, updatedAt: T_B });

    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    await mergeBackupPayload(payloadB, dbA);

    const mergedFolder = await dbA.folders.get(custom.id);
    expect({
      description: mergedFolder?.description,
      icon: mergedFolder?.icon,
      isPrivateMessage: (await dbA.bookmarks.get(pmId))?.isPrivateMessage,
    }).toEqual({
      description: '设备 A 更新的分类说明',
      icon: 'flame',
      isPrivateMessage: true,
    });
  });

  it('多楼层不串数据、元数据与快照时间逆序、缺快照恢复', async () => {
    const seedDb = openTempDb('seed_multi');
    const f1 = await seedBaselineBookmark(seedDb, {
      topicId: 3001,
      postNumber: 1,
      snapshotMarkdown: '主楼基线正文',
    });
    const f5 = await seedBaselineBookmark(seedDb, {
      topicId: 3001,
      postNumber: 5,
      snapshotMarkdown: '五楼旧正文',
    });
    const f12 = await seedBaselineBookmark(seedDb, {
      topicId: 3001,
      postNumber: 12,
      snapshotMarkdown: '',
    });

    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('multi_a', basePayload);
    const dbB = await clonePayloadToCleanDb('multi_b', basePayload);

    // 1 楼：A 改批注、B 改已读
    vi.setSystemTime(T_A);
    await updateBookmarkNote(f1, '1楼专属批注', dbA);
    vi.setSystemTime(T_B);
    await updateBookmarkReadStatus(f1, 'read', dbB);

    // 5 楼：A 快照更新(T_B+2000)但元数据较旧(T_BASE)，B 元数据更新(T_B)但快照较旧(T_BASE)
    vi.setSystemTime(T_B + 2000);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 3001,
        postNumber: 5,
        url: 'https://linux.do/t/topic/3001/5',
        title: '合成基线帖 3001#5',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['baseline'],
        snapshotMarkdown: '五楼最新离线正文（不应被旧快照覆盖）',
      },
      dbA,
    );
    await dbA.bookmarks.update(f5, { updatedAt: T_BASE });
    vi.setSystemTime(T_B);
    await updateBookmarkNote(f5, '5楼远端批注', dbB);

    // 12 楼：A 缺快照，B 拥有补抓快照但元数据较旧
    vi.setSystemTime(T_A);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 3001,
        postNumber: 12,
        url: 'https://linux.do/t/topic/3001/12',
        title: '合成基线帖 3001#12',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['baseline'],
        snapshotMarkdown: '十二楼补抓离线正文',
      },
      dbB,
    );
    await dbB.bookmarks.update(f12, { updatedAt: T_BASE });

    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    await mergeBackupPayload(payloadB, dbA);

    const rec1 = await dbA.bookmarks.get(f1);
    const rec5 = await dbA.bookmarks.get(f5);
    const rec12 = await dbA.bookmarks.get(f12);

    expect({
      f1Note: rec1?.note,
      f1Read: rec1?.readStatus,
      f5Note: rec5?.note,
      f5Snap: await getSnapshotMarkdown(f5, dbA),
      f5HasSnap: rec5?.hasSnapshot,
      f5BytesMatch:
        rec5?.snapshotSizeBytes === (await dbA.snapshots.get(f5))?.compressed.byteLength,
      f12HasSnap: rec12?.hasSnapshot,
      f12Snap: await getSnapshotMarkdown(f12, dbA),
      f12BytesMatch:
        rec12?.snapshotSizeBytes === (await dbA.snapshots.get(f12))?.compressed.byteLength,
    }).toEqual({
      f1Note: '1楼专属批注',
      f1Read: 'read',
      f5Note: '5楼远端批注',
      f5Snap: '五楼最新离线正文（不应被旧快照覆盖）',
      f5HasSnap: true,
      f5BytesMatch: true,
      f12HasSnap: true,
      f12Snap: '十二楼补抓离线正文',
      f12BytesMatch: true,
    });
  });

  it('空字节快照与非空孤儿快照均不得污染冷表 snapshots', async () => {
    const dbSrc = openTempDb('orphan_snap_src');
    await seedBaselineBookmark(dbSrc, {
      topicId: 9998,
      postNumber: 1,
      snapshotMarkdown: '非空孤儿快照正文内容',
    });
    const validOrphanSnap = (
      await buildSanitizedBackupPayload({ db: dbSrc, includeSnapshots: true, includeTrashed: true })
    ).snapshots?.[0];
    expect(validOrphanSnap?.gzipBase64.length).toBeGreaterThan(0);

    const dbLocal = openTempDb('empty_snap_local');
    const id = await seedBaselineBookmark(dbLocal, {
      topicId: 3002,
      postNumber: 1,
      snapshotMarkdown: '',
    });
    const payload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbLocal,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    payload.snapshots = [
      {
        bookmarkId: id,
        gzipBase64: '',
        rawCharCount: 0,
        capturedAt: T_B,
      },
      ...(validOrphanSnap ? [{ ...validOrphanSnap, capturedAt: T_B }] : []),
    ];

    await mergeBackupPayload(payload, dbLocal);
    expect({
      emptySnapStored: Boolean(await dbLocal.snapshots.get(id)),
      nonEmptyOrphanStored: Boolean(await dbLocal.snapshots.get('9998:1')),
    }).toEqual({
      emptySnapStored: false,
      nonEmptyOrphanStored: false,
    });
  });

  it('部分写入后注入失败（已初始化库）：事务原子回滚，分类、书签、快照字节与无关记录保持完全一致', async () => {
    const dbLocal = openTempDb('atomic_local');
    const keepFolder = await createFolder('原库保留分类', '原有说明', dbLocal, 'shield');
    const unrelatedId = await seedBaselineBookmark(dbLocal, {
      topicId: 4001,
      postNumber: 1,
      folderId: keepFolder.id,
      note: '无关记录批注',
      snapshotMarkdown: '无关记录离线正文',
    });
    const targetId = await seedBaselineBookmark(dbLocal, {
      topicId: 4002,
      postNumber: 1,
      folderId: keepFolder.id,
      note: '原库目标批注',
      snapshotMarkdown: '原库目标离线正文',
    });

    const beforeState = await captureDbState(dbLocal);

    const dbIncoming = openTempDb('atomic_incoming');
    vi.setSystemTime(T_B);
    const incomingFolder = await createFolder('新导入分类', '新说明', dbIncoming, 'zap');
    await seedBaselineBookmark(dbIncoming, {
      topicId: 4002,
      postNumber: 1,
      folderId: incomingFolder.id,
      note: '待写入的新批注',
      snapshotMarkdown: '待写入的新快照正文',
    });
    await dbIncoming.bookmarks.update(targetId, { updatedAt: T_B });
    await dbIncoming.snapshots.update(targetId, { capturedAt: T_B });

    const extraId = await seedBaselineBookmark(dbIncoming, {
      topicId: 4003,
      postNumber: 1,
      folderId: incomingFolder.id,
      snapshotMarkdown: '新增记录正文',
    });
    const incomingPayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbIncoming,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    // 1. 写入分类、书签与首条快照后，第二条快照解码失败
    const brokenPayload = jsonRoundTrip(incomingPayload);
    const secondSnap = brokenPayload.snapshots?.find((s) => s.bookmarkId === extraId);
    expect(secondSnap).toBeDefined();
    if (secondSnap) {
      secondSnap.gzipBase64 = '!!!invalid-base64!!!';
    }
    await expect(mergeBackupPayload(brokenPayload, dbLocal)).rejects.toThrow();
    expect(await captureDbState(dbLocal)).toEqual(beforeState);
    expect(await getSnapshotMarkdown(unrelatedId, dbLocal)).toBe('无关记录离线正文');

    // 2. 在 snapshots.put 第 2 次写入时注入数据库异常，确认所有前序写入回滚
    const originalPut = dbLocal.snapshots.put.bind(dbLocal.snapshots);
    let snapshotWrites = 0;
    vi.spyOn(dbLocal.snapshots, 'put').mockImplementation(((
      ...args: Parameters<typeof dbLocal.snapshots.put>
    ) => {
      snapshotWrites++;
      if (snapshotWrites === 2) {
        return Promise.reject(new Error('INJECTED_PARTIAL_WRITE_FAILURE'));
      }
      return originalPut(...args);
    }) as typeof dbLocal.snapshots.put);

    await expect(mergeBackupPayload(jsonRoundTrip(incomingPayload), dbLocal)).rejects.toThrow(
      'INJECTED_PARTIAL_WRITE_FAILURE',
    );
    expect(snapshotWrites).toBe(2);
    expect(await captureDbState(dbLocal)).toEqual(beforeState);
  });

  it('空库导入失败原子性：未初始化默认分类的空库失败后不得残留默认分类写入', async () => {
    const dbSrc = openTempDb('empty_fail_src');
    const id = await seedBaselineBookmark(dbSrc, {
      topicId: 4010,
      postNumber: 1,
      snapshotMarkdown: '用于构造损坏包的正常正文',
    });
    const brokenPayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbSrc,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    const snap = brokenPayload.snapshots?.find((s) => s.bookmarkId === id);
    if (snap) snap.gzipBase64 = '!!!invalid-base64!!!';

    // 全新空库（folders/bookmarks/snapshots 均为 0 条）
    const emptyDb = openTempDb('empty_fail_target');
    const beforeEmpty = await captureDbState(emptyDb);
    expect(beforeEmpty.folders).toHaveLength(0);

    await expect(mergeBackupPayload(brokenPayload, emptyDb)).rejects.toThrow();

    const afterEmpty = await captureDbState(emptyDb);
    expect(afterEmpty).toEqual(beforeEmpty);
  });

  it('方案 A 结构化冲突全周期：方向无关 ID、多冲突独立解决、旧包不重开、新一轮同值冲突正常建新项、禁止外部指令自动改写', async () => {
    const seedDb = openTempDb('seed_scheme_a');
    const id = await seedBaselineBookmark(seedDb, { note: '基线批注', folderId: 'inbox' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('sa_a', basePayload);
    const dbB = await clonePayloadToCleanDb('sa_b', basePayload);

    // 两侧并发修改两个不同字段（note 与 folderId），产生两条独立同字段冲突
    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '冲突批注 A', dbA);
    await moveBookmarksFolderBatch([id], 'guides', dbA);

    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, '冲突批注 B', dbB);
    await moveBookmarksFolderBatch([id], 'tools', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const targetAB = await clonePayloadToCleanDb('sa_ab', payloadA);
    const mergeAB = await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    const targetBA = await clonePayloadToCleanDb('sa_ba', payloadB);
    const mergeBA = await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);

    expect(mergeAB.conflictCount).toBe(2);
    expect(mergeBA.conflictCount).toBe(2);

    const openAB = await listMergeConflicts({ status: 'open', entityId: id }, targetAB);
    const openBA = await listMergeConflicts({ status: 'open', entityId: id }, targetBA);
    expect(openAB.map((c) => c.id)).toEqual(openBA.map((c) => c.id));
    expect(openAB).toHaveLength(2);

    const noteConflict = openAB.find((c) => c.field === 'note');
    const folderConflict = openAB.find((c) => c.field === 'folderId');
    expect(noteConflict).toMatchObject({
      status: 'open',
      reason: 'concurrent-edit',
      keptValue: '冲突批注 B',
      discardedValue: '冲突批注 A',
    });
    expect(folderConflict).toMatchObject({
      status: 'open',
      keptValue: 'tools',
      discardedValue: 'guides',
    });

    // 严禁自动执行外部备份中夹带的 applyResolution 指令（防止未经用户确认覆盖主值）
    const tamperedPayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: targetAB,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    if (tamperedPayload.conflicts?.[0]) {
      (tamperedPayload.conflicts[0] as unknown as Record<string, unknown>).applyResolution =
        'restore';
    }
    await mergeBackupPayload(tamperedPayload, targetAB);
    expect((await targetAB.bookmarks.get(id))?.note).toBe('冲突批注 B');
    expect(await listMergeConflicts({ status: 'open', entityId: id }, targetAB)).toHaveLength(2);

    // 显式解决 note 冲突（restore 恢复 A），不得影响未处理的 folderId 冲突，且剥离 resolved 载荷
    const T_RESOLVE = T_C;
    vi.setSystemTime(T_RESOLVE);
    const resolvedNote = await resolveMergeConflict(noteConflict!.id, 'restore', targetAB);
    expect(resolvedNote).toMatchObject({
      id: noteConflict!.id,
      status: 'resolved',
      resolution: 'restore',
      resolvedAt: T_RESOLVE,
    });
    expect(resolvedNote?.keptValue).toBeUndefined();
    expect(resolvedNote?.discardedValue).toBeUndefined();
    expect((await targetAB.bookmarks.get(id))?.note).toBe('冲突批注 A');

    // 未处理的 folderId 冲突保持 open 且载荷完整
    const remainingOpen = await listMergeConflicts({ status: 'open', entityId: id }, targetAB);
    expect(remainingOpen.map((c) => c.id)).toEqual([folderConflict!.id]);
    expect(remainingOpen[0]?.discardedValue).toBe('guides');

    // 再导旧包 payloadA / payloadB 不得重开已解决的 note 冲突，也不得回滚已恢复的主值
    await mergeBackupPayload(jsonRoundTrip(payloadA), targetAB);
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    expect((await targetAB.bookmarks.get(id))?.note).toBe('冲突批注 A');
    expect(
      (await listMergeConflicts({ status: 'open', entityId: id }, targetAB)).map((c) => c.id),
    ).toEqual([folderConflict!.id]);

    // 导出恢复到第三库 dbC：主值完整同步，且本地 resolved 状态仅留存本机、绝不外发或泄露原文
    const exportAfterResolve = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: targetAB,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    const exportedResolvedNote = exportAfterResolve.conflicts?.find(
      (c) => c.id === noteConflict!.id,
    );
    expect(exportedResolvedNote).toBeUndefined();

    const dbC = openTempDb('sa_c');
    await mergeBackupPayload(exportAfterResolve, dbC);
    expect((await dbC.bookmarks.get(id))?.note).toBe('冲突批注 A');

    // 新一轮同值并发冲突（在 resolvedAt 之后双方再次各自编辑回相同旧文本）：必须生成新 ID 的 open 冲突
    const dbD = await clonePayloadToCleanDb('sa_round2_d', exportAfterResolve);
    const dbE = await clonePayloadToCleanDb('sa_round2_e', exportAfterResolve);
    vi.setSystemTime(T_RESOLVE + 5000);
    await updateBookmarkNote(id, '冲突批注 A', dbD);
    await updateBookmarkNote(id, '冲突批注 B', dbD);
    vi.setSystemTime(T_RESOLVE + 6000);
    await updateBookmarkNote(id, '冲突批注 B', dbE);
    await updateBookmarkNote(id, '冲突批注 A', dbE);

    const round2PayloadE = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbE, includeSnapshots: true, includeTrashed: true }),
    );
    const round2Res = await mergeBackupPayload(round2PayloadE, dbD);
    expect(round2Res.conflictCount).toBe(1);
    const round2OpenNotes = (
      await listMergeConflicts({ status: 'open', entityId: id }, dbD)
    ).filter((c) => c.field === 'note');
    expect(round2OpenNotes).toHaveLength(1);
    expect(round2OpenNotes[0]?.id).not.toBe(noteConflict!.id);
  });

  it('显式清空批注与永久删除：剥离或清除旧冲突敏感载荷，导出不泄露且重放旧包不重开', async () => {
    const seedDb = openTempDb('seed_clear_leak');
    const id1 = await seedBaselineBookmark(seedDb, { topicId: 5001, postNumber: 1, note: '基线1' });
    const id2 = await seedBaselineBookmark(seedDb, { topicId: 5002, postNumber: 1, note: '基线2' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('leak_a', basePayload);
    const dbB = await clonePayloadToCleanDb('leak_b', basePayload);

    vi.setSystemTime(T_A);
    await updateBookmarkNote(id1, '机密批注一A', dbA);
    await updateBookmarkNote(id2, '机密批注二A', dbA);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id1, '机密批注一B', dbB);
    await updateBookmarkNote(id2, '机密批注二B', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const target = await clonePayloadToCleanDb('leak_target', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), target);
    expect(await listMergeConflicts({ status: 'open' }, target)).toHaveLength(2);

    // 显式清空 id1 批注，永久删除 id2
    vi.setSystemTime(T_C);
    await updateBookmarkNote(id1, '', target);
    await deleteBookmark(id2, target);

    const exported = JSON.stringify(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: target,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
    );
    expect(exported).not.toContain('机密批注一A');
    expect(exported).not.toContain('机密批注一B');
    expect(exported).not.toContain('机密批注二A');
    expect(exported).not.toContain('机密批注二B');

    // 重放旧包 payloadA / payloadB 均不得重开 id1 或 id2 的冲突
    await mergeBackupPayload(jsonRoundTrip(payloadA), target);
    await mergeBackupPayload(jsonRoundTrip(payloadB), target);
    expect(await listMergeConflicts({ status: 'open' }, target)).toHaveLength(0);
    expect((await target.bookmarks.get(id1))?.note).toBeUndefined();
    expect(await target.bookmarks.get(id2)).toBeUndefined();
  });

  it('SettingsCenter(includeTrashed=false) 同步过滤回收站冲突 + handlers.ts executeSyncRun(merge→push) 脱敏、防回推与提示传递', async () => {
    const seedDb = openTempDb('seed_callers');
    const activeId = await seedBaselineBookmark(seedDb, {
      topicId: 6001,
      postNumber: 1,
      note: '基线活跃',
    });
    const trashId = await seedBaselineBookmark(seedDb, {
      topicId: 6002,
      postNumber: 1,
      note: '基线回收站',
    });
    const tombId = await seedBaselineBookmark(seedDb, {
      topicId: 6003,
      postNumber: 1,
      note: '基线隔离',
      snapshotMarkdown: '隔离条目正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbRemote = await clonePayloadToCleanDb('callers_remote', basePayload);
    const dbLocal = await clonePayloadToCleanDb('callers_local', basePayload);

    // 1. 构造活跃冲突、回收站冲突以及远端永久删除
    vi.setSystemTime(T_A);
    await updateBookmarkNote(activeId, '活跃冲突本地版', dbLocal);
    await updateBookmarkNote(trashId, '回收站冲突本地版', dbLocal);
    await updateBookmarkNote(tombId, '仅本地隔离私密批注', dbLocal);

    vi.setSystemTime(T_B);
    await updateBookmarkNote(activeId, '活跃冲突远端版', dbRemote);
    await updateBookmarkNote(trashId, '回收站冲突远端版', dbRemote);
    await deleteBookmark(tombId, dbRemote);

    const remotePayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbRemote,
        includeSnapshots: false,
        includeTrashed: true,
      }),
    );

    // 2. 通过真实 handlers.ts executeSyncRun 执行 merge（pull → merge → push）
    let pushedPayload: VaultBackupPayload | null = null;
    const mockAdapter = {
      name: 'MockDAV',
      pull: async () => jsonRoundTrip(remotePayload),
      push: async (p: VaultBackupPayload) => {
        pushedPayload = jsonRoundTrip(p);
      },
    };
    const dirtySettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_SETTINGS.llm, apiKey: 'sk-handler-secret-xyz' },
      sync: {
        ...DEFAULT_SETTINGS.sync,
        provider: 'webdav',
        webdavPassword: 'dav-handler-secret-xyz',
        gistToken: 'ghp-handler-secret-xyz',
      },
    };

    const syncRes = await executeSyncRun({
      direction: 'merge',
      settings: dirtySettings,
      adapter: mockAdapter,
      db: dbLocal,
    });

    expect(syncRes.ok).toBe(true);
    expect(syncRes.conflictCount).toBe(3); // active note + trash note + tomb lifecycle
    expect(syncRes.quarantinedCount).toBe(1);
    expect(syncRes.message).toContain('保留 3 条合并冲突');
    expect(syncRes.message).toContain('隔离 1 条远端已删收藏至回收站');

    const pushedStr = JSON.stringify(pushedPayload);
    expect(pushedStr).not.toContain('sk-handler-secret-xyz');
    expect(pushedStr).not.toContain('dav-handler-secret-xyz');
    expect(pushedStr).not.toContain('ghp-handler-secret-xyz');
    expect(pushedStr).not.toContain('仅本地隔离私密批注');
    expect(pushedPayload!.bookmarks.find((b) => b.id === tombId)).toBeUndefined();

    // 3. 将 trashId 移入回收站后，模拟 SettingsCenter.tsx:522 includeTrashed=false 导出：排除回收站条目及其冲突
    vi.setSystemTime(T_C);
    await softDeleteBookmark(trashId, dbLocal);
    const settingsExport = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbLocal,
        settings: dirtySettings,
        includeSnapshots: false,
        includeTrashed: false,
      }),
    );
    expect(settingsExport.bookmarks.find((b) => b.id === trashId)).toBeUndefined();
    expect(settingsExport.conflicts?.find((c) => c.entityId === trashId)).toBeUndefined();
    expect(settingsExport.conflicts?.find((c) => c.entityId === activeId)).toBeDefined();

    // 4. 在本地显式恢复隔离项 tombId，确认解除隔离、写入 recreatedAt 并在下次 merge→push 中正常同步
    vi.setSystemTime(T_C + 1000);
    expect(await restoreBookmark(tombId, dbLocal)).toBe(true);
    const restoredRec = await dbLocal.bookmarks.get(tombId);
    expect(restoredRec?.deletedAt).toBeUndefined();
    expect(restoredRec?.quarantinedByTombstoneAt).toBeUndefined();
    expect((restoredRec?.recreatedAt ?? 0) > T_B).toBe(true);

    const pushAfterRestore = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbLocal,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    expect(pushAfterRestore.bookmarks.find((b) => b.id === tombId)?.note).toBe(
      '仅本地隔离私密批注',
    );
    // 远端已永删库导入显式恢复包后正确接受明确重建项
    await mergeBackupPayload(pushAfterRestore, dbRemote);
    expect((await dbRemote.bookmarks.get(tombId))?.note).toBe('仅本地隔离私密批注');
    expect(await getSnapshotMarkdown(tombId, dbRemote)).toBe('隔离条目正文');
  });

  it('7 表多点故障注入原子回滚（folders / bookmarks / tombstones / mergeConflicts / snapshots）：已初始化库与空库均零部分提交', async () => {
    const seedDb = openTempDb('seed_7table');
    const keepId = await seedBaselineBookmark(seedDb, {
      topicId: 7001,
      postNumber: 1,
      note: '原库无关批注',
      snapshotMarkdown: '原库无关正文',
    });
    const conflictId = await seedBaselineBookmark(seedDb, {
      topicId: 7002,
      postNumber: 1,
      note: '基线冲突批注',
      snapshotMarkdown: '基线冲突正文',
    });
    const delId = await seedBaselineBookmark(seedDb, {
      topicId: 7003,
      postNumber: 1,
      note: '待永删项',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbIncoming = await clonePayloadToCleanDb('7t_incoming', basePayload);
    vi.setSystemTime(T_B);
    await createFolder('故障注入新分类', '说明', dbIncoming, 'zap');
    await updateBookmarkNote(conflictId, '远端新冲突批注', dbIncoming);
    await deleteBookmark(delId, dbIncoming);
    await seedBaselineBookmark(dbIncoming, {
      topicId: 7004,
      postNumber: 1,
      snapshotMarkdown: '远端新增正文',
    });
    const incomingPayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbIncoming,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    const injectionTables = [
      'folders',
      'bookmarks',
      'tombstones',
      'mergeConflicts',
      'snapshots',
    ] as const;

    for (const tableName of injectionTables) {
      const dbLocal = await clonePayloadToCleanDb(`7t_local_${tableName}`, basePayload);
      vi.setSystemTime(T_A);
      await updateBookmarkNote(conflictId, '本地旧冲突批注', dbLocal);
      const before = await captureDbState(dbLocal);

      const spy = vi
        .spyOn(dbLocal[tableName], 'put')
        .mockRejectedValueOnce(new Error(`INJECTED_${tableName}_FAILURE`));

      await expect(mergeBackupPayload(jsonRoundTrip(incomingPayload), dbLocal)).rejects.toThrow(
        `INJECTED_${tableName}_FAILURE`,
      );
      spy.mockRestore();

      const after = await captureDbState(dbLocal);
      expect(after).toEqual(before);
      expect(await getSnapshotMarkdown(keepId, dbLocal)).toBe('原库无关正文');
    }

    // 空库在 bookmarks.put 注入失败：7 表全空（包括默认分类也必须回滚为 0）
    const emptyDb = openTempDb('7t_empty');
    const beforeEmpty = await captureDbState(emptyDb);
    const spyEmpty = vi
      .spyOn(emptyDb.bookmarks, 'put')
      .mockRejectedValueOnce(new Error('INJECTED_EMPTY_BOOKMARK_FAILURE'));
    await expect(mergeBackupPayload(jsonRoundTrip(incomingPayload), emptyDb)).rejects.toThrow(
      'INJECTED_EMPTY_BOOKMARK_FAILURE',
    );
    spyEmpty.mockRestore();
    expect(await captureDbState(emptyDb)).toEqual(beforeEmpty);
  });

  it('反例 1a：外部 JSON / 云包伪造同 ID 或未知 ID 的 status=resolved 与 resolvedAt 不得解决本地未决冲突或压制其他候选', async () => {
    const seedDb = openTempDb('seed_ext_resolved');
    const id = await seedBaselineBookmark(seedDb, { note: '基线批注' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('ext_res_a', basePayload);
    const dbB = await clonePayloadToCleanDb('ext_res_b', basePayload);
    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '本地未读候选 A', dbA);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, '远端主值 B', dbB);

    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );
    await mergeBackupPayload(payloadB, dbA);

    const openBefore = await listMergeConflicts({ status: 'open', entityId: id }, dbA);
    expect(openBefore).toHaveLength(1);
    const originalConflict = openBefore[0]!;

    // 1. 导出含未决 note 冲突的 JSON，保持主值不变，仅将同 ID 的 status 改为 resolved 并加 resolvedAt 后导回
    const tamperedSameId = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    tamperedSameId.conflicts = [
      {
        ...originalConflict,
        status: 'resolved',
        resolution: 'keep',
        resolvedAt: T_C + 99_999,
        updatedAt: T_C + 99_999,
      },
    ];
    await mergeBackupPayload(tamperedSameId, dbA);

    const afterSameId = await listMergeConflicts({ status: 'open', entityId: id }, dbA);
    expect(afterSameId).toHaveLength(1);
    expect(afterSameId[0]?.discardedValue).toBe('本地未读候选 A');

    // 2. 通过云端 executeSyncRun(merge) 导入一个未知 ID 的外部 resolved 记录（带极大 resolvedAt），不得压制后续同字段新冲突
    const forgedUnknownResolved: VaultBackupPayload = {
      ...jsonRoundTrip(basePayload),
      bookmarks: [],
      snapshots: [],
      conflicts: [
        {
          id: `bookmark:${id}:note:forged0000000000@1-2`,
          entityType: 'bookmark',
          entityId: id,
          field: 'note',
          reason: 'concurrent-edit',
          status: 'resolved',
          resolution: 'keep',
          detectedAt: T_C,
          resolvedAt: T_C + 999_999,
          updatedAt: T_C + 999_999,
        },
      ],
    };
    await executeSyncRun({
      direction: 'merge',
      settings: DEFAULT_SETTINGS,
      adapter: {
        name: 'TamperedCloud',
        pull: async () => jsonRoundTrip(forgedUnknownResolved),
        push: async () => undefined,
      },
      db: dbA,
    });

    // 后续产生新一轮并发冲突（T_C+1000 vs T_C+2000，早于伪造的 resolvedAt），仍必须正常记录新候选
    const dbC = await clonePayloadToCleanDb(
      'ext_res_c',
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    vi.setSystemTime(T_C + 1000);
    await updateBookmarkNote(id, '第二轮本地批注', dbA);
    vi.setSystemTime(T_C + 2000);
    await updateBookmarkNote(id, '第二轮远端批注', dbC);
    const payloadC = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbC, includeSnapshots: true, includeTrashed: true }),
    );
    await mergeBackupPayload(payloadC, dbA);

    const openAfterRound2 = await listMergeConflicts({ status: 'open', entityId: id }, dbA);
    expect(openAfterRound2.some((c) => c.discardedValue === '第二轮本地批注')).toBe(true);
  });

  it('反例 1b：resolveMergeConflict 必须校验当前目标版本，自动保存推进后过期操作须保留新主值与原候选', async () => {
    const seedDb = openTempDb('seed_stale_resolve');
    const id = await seedBaselineBookmark(seedDb, { note: '基线批注' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('stale_res_a', basePayload);
    const dbB = await clonePayloadToCleanDb('stale_res_b', basePayload);
    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, '旧候选 A', dbA);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, '合并主值 B', dbB);

    await mergeBackupPayload(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: dbB,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
      dbA,
    );
    const open = await listMergeConflicts({ status: 'open', entityId: id }, dbA);
    expect(open).toHaveLength(1);
    const oldConflictId = open[0]!.id;

    // 之后本地自动保存为 C
    vi.setSystemTime(T_C);
    await updateBookmarkNote(id, '自动保存后的新主值 C', dbA);

    // 调用过期旧冲突 ID 执行 restore（未确认新版本 C）：必须拒绝覆盖 C 且完整保留候选 A
    const staleResult = await resolveMergeConflict(oldConflictId, 'restore', dbA);
    expect(staleResult).toBeNull();
    expect((await dbA.bookmarks.get(id))?.note).toBe('自动保存后的新主值 C');
    const stillOpen = await listMergeConflicts({ status: 'open', entityId: id }, dbA);
    expect(stillOpen).toHaveLength(1);
    expect(stillOpen[0]?.discardedValue).toBe('旧候选 A');
  });

  it('反例 2a：远端永删后重建新代到达本地旧代（直接收新代 & 先隔离再收新代，含无快照与完整备份）：清理旧快照/AI队列/旧冲突并保留本地独有内容可恢复且不回推', async () => {
    const seedDb = openTempDb('seed_new_incarn');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 8001,
      postNumber: 1,
      note: '同源基线批注',
      snapshotMarkdown: '旧代同源正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    // 构造 A：T_A 永删，T_C 重新收藏同 ID（新代无批注、新正文）
    const dbA = await clonePayloadToCleanDb('incarn_a', basePayload);
    vi.setSystemTime(T_A);
    await deleteBookmark(id, dbA);
    const tombOnlyPayloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: false, includeTrashed: true }),
    );
    vi.setSystemTime(T_C);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8001/1',
        title: '新代标题 8001#1',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['new-gen'],
        snapshotMarkdown: 'A新代离线正文',
      },
      dbA,
    );
    const newIncarnNoSnapA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: false, includeTrashed: true }),
    );
    const newIncarnWithSnapA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );

    // 场景 1：B 直接接收 A 的无快照新代包（B 含有旧正文且 capturedAt 较晚、独立批注、旧 AI 队列任务、旧未决冲突）
    const dbB1 = await clonePayloadToCleanDb('incarn_b1', basePayload);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, 'B独有批注不应无提示消失', dbB1);
    await dbB1.snapshots.update(id, { capturedAt: T_C + 5000 });
    await dbB1.aiQueue.add({
      bookmarkId: id,
      mode: 'auto',
      status: 'queued',
      attempts: 0,
      createdAt: T_B,
      updatedAt: T_B,
    });
    await dbB1.mergeConflicts.put({
      id: `bookmark:${id}:note:oldincarn00000000@${T_BASE}-${T_B}`,
      entityType: 'bookmark',
      entityId: id,
      field: 'note',
      reason: 'concurrent-edit',
      status: 'open',
      keptValue: 'B独有批注不应无提示消失',
      discardedValue: '旧代旧冲突候选',
      keptUpdatedAt: T_B,
      discardedUpdatedAt: T_BASE,
      detectedAt: T_B,
      updatedAt: T_B,
    });

    const resDirectNoSnap = await mergeBackupPayload(jsonRoundTrip(newIncarnNoSnapA), dbB1);
    const recB1 = await dbB1.bookmarks.get(id);
    expect(recB1?.title).toBe('新代标题 8001#1');
    expect(recB1?.hasSnapshot).toBe(false);
    expect(recB1?.snapshotSizeBytes).toBe(0);
    expect(await dbB1.snapshots.get(id)).toBeUndefined();
    expect(await dbB1.aiQueue.where('bookmarkId').equals(id).count()).toBe(0);
    // 旧代 note 冲突已清除，改为本地可恢复的 lifecycle 隔离冲突保留 B 独有批注且不回推
    expect(resDirectNoSnap.conflictCount).toBeGreaterThanOrEqual(1);
    const localConflictsB1 = await listMergeConflicts({ status: 'open', entityId: id }, dbB1);
    expect(localConflictsB1.some((c) => c.field === 'note')).toBe(false);
    expect(JSON.stringify(localConflictsB1)).toContain('B独有批注不应无提示消失');

    const pushBackB1 = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbB1,
        includeSnapshots: false,
        includeTrashed: true,
      }),
    );
    expect(JSON.stringify(pushBackB1)).not.toContain('B独有批注不应无提示消失');
    expect(JSON.stringify(pushBackB1)).not.toContain('旧代旧冲突候选');

    // 再拉取 A 的完整快照包：旧代较晚 capturedAt 已清理，不得阻挡 A 新代正文写入
    await mergeBackupPayload(jsonRoundTrip(newIncarnWithSnapA), dbB1);
    expect(await getSnapshotMarkdown(id, dbB1)).toBe('A新代离线正文');

    // 场景 2：B 先收到 A 的永删墓碑进入隔离，再收到 A 的新代完整包
    const dbB2 = await clonePayloadToCleanDb('incarn_b2', basePayload);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, 'B先隔离再收新代的批注', dbB2);
    await dbB2.snapshots.update(id, { capturedAt: T_C + 5000 });
    await mergeBackupPayload(jsonRoundTrip(tombOnlyPayloadA), dbB2);
    expect(Boolean((await dbB2.bookmarks.get(id))?.quarantinedByTombstoneAt)).toBe(true);

    await mergeBackupPayload(jsonRoundTrip(newIncarnWithSnapA), dbB2);
    const recB2 = await dbB2.bookmarks.get(id);
    expect(recB2?.deletedAt).toBeUndefined();
    expect(recB2?.quarantinedByTombstoneAt).toBeUndefined();
    expect(recB2?.title).toBe('新代标题 8001#1');
    expect(await getSnapshotMarkdown(id, dbB2)).toBe('A新代离线正文');
    const localConflictsB2 = await listMergeConflicts({ status: 'open', entityId: id }, dbB2);
    expect(JSON.stringify(localConflictsB2)).toContain('B先隔离再收新代的批注');
    const pushBackB2 = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbB2,
        includeSnapshots: false,
        includeTrashed: true,
      }),
    );
    expect(JSON.stringify(pushBackB2)).not.toContain('B先隔离再收新代的批注');
  });

  it('反例 2b：仅知第一次删除的重建包(recreatedAt > T2 但 purgedBefore < T2)不得自动激活或清除第二次删除墓碑', async () => {
    const T_DEL1 = T_BASE + 1000;
    const T_DEL2 = T_BASE + 3000;
    const T_RECREATE_ONLY_KNEW_DEL1 = T_BASE + 4000;

    const seedDb = openTempDb('seed_double_del');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 8002,
      postNumber: 1,
      snapshotMarkdown: '原正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    // 设备 X 仅经历第一次删除(T_DEL1) 后于 T_RECREATE_ONLY_KNEW_DEL1 重建（purgedBefore = T_DEL1）
    const dbX = await clonePayloadToCleanDb('dd_x', basePayload);
    vi.setSystemTime(T_DEL1);
    await deleteBookmark(id, dbX);
    vi.setSystemTime(T_RECREATE_ONLY_KNEW_DEL1);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8002,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8002/1',
        title: '仅知第一次删除的重建版',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '仅知第一次删除的重建正文',
      },
      dbX,
    );
    const payloadX = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbX, includeSnapshots: true, includeTrashed: true }),
    );

    // 设备 Y 在更晚时刻 T_DEL2 执行第二次永久删除（墓碑 deletedAt = T_DEL2 > T_DEL1）
    const dbY = await clonePayloadToCleanDb('dd_y', basePayload);
    vi.setSystemTime(T_DEL2);
    await deleteBookmark(id, dbY);

    const res = await mergeBackupPayload(payloadX, dbY);
    expect(await dbY.bookmarks.get(id)).toBeUndefined();
    expect(await dbY.snapshots.get(id)).toBeUndefined();
    expect((await dbY.tombstones.get(`bookmark:${id}`))?.deletedAt).toBe(T_DEL2);
    expect(res.conflictCount).toBe(1);
    const open = await listMergeConflicts({ status: 'open', entityId: id }, dbY);
    expect(open[0]?.reason).toBe('tombstone-ambiguous-recreate');
  });

  it('反例 3a：同基线 A/B 在 T1 各自改批注后 B 于 T2 再改（B.prev === T1）：不得误判因果快进而静默丢失 A 批注', async () => {
    const seedDb = openTempDb('seed_false_ff');
    const id = await seedBaselineBookmark(seedDb, { topicId: 8003, postNumber: 1, note: '基线' });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const dbA = await clonePayloadToCleanDb('ff_a', basePayload);
    const dbB = await clonePayloadToCleanDb('ff_b', basePayload);

    vi.setSystemTime(T_A);
    await updateBookmarkNote(id, 'A在T1的独立批注', dbA);
    await updateBookmarkNote(id, 'B在T1的第一版批注', dbB);

    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, 'B在T2的第二版批注', dbB);

    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    const targetAB = await clonePayloadToCleanDb('ff_ab', payloadA);
    const resAB = await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    const targetBA = await clonePayloadToCleanDb('ff_ba', payloadB);
    const resBA = await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);

    expect(resAB.conflictCount).toBe(1);
    expect(resBA.conflictCount).toBe(1);
    const conflictsAB = await listMergeConflicts({ status: 'open', entityId: id }, targetAB);
    const conflictsBA = await listMergeConflicts({ status: 'open', entityId: id }, targetBA);
    expect(conflictsAB.map((c) => c.id)).toEqual(conflictsBA.map((c) => c.id));
    expect(conflictsAB[0]?.discardedValue).toBe('A在T1的独立批注');
    expect(conflictsBA[0]?.discardedValue).toBe('A在T1的独立批注');
  });

  it('反例 3b：纯旧版标签差异双向重复合并与第三库恢复：按单标签原子候选去重，重放不产生重复候选', async () => {
    const seedDb = openTempDb('seed_leg_tag_replay');
    const id = await seedBaselineBookmark(seedDb, { topicId: 8004, postNumber: 1, tags: ['共享'] });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    const legacyA = toPureLegacyV1Payload({
      ...basePayload,
      bookmarks: basePayload.bookmarks.map((b) => ({
        ...b,
        tags: ['共享', 'A'],
        updatedAt: T_A,
      })),
    });
    const legacyB = toPureLegacyV1Payload({
      ...basePayload,
      bookmarks: basePayload.bookmarks.map((b) => ({
        ...b,
        tags: ['共享', 'B'],
        updatedAt: T_B,
      })),
    });

    const legAB = await clonePayloadToCleanDb('ltag_rep_ab', legacyA);
    await mergeBackupPayload(jsonRoundTrip(legacyB), legAB);
    const openOnceAB = await listMergeConflicts({ status: 'open', entityId: id }, legAB);
    expect(openOnceAB).toHaveLength(2);

    // 重复导入 legacyB 与 legacyA 不得新增或改变任何候选
    await mergeBackupPayload(jsonRoundTrip(legacyB), legAB);
    await mergeBackupPayload(jsonRoundTrip(legacyA), legAB);
    const openTwiceAB = await listMergeConflicts({ status: 'open', entityId: id }, legAB);
    expect(openTwiceAB).toEqual(openOnceAB);

    // 反向 B←A + 重放收敛一致
    const legBA = await clonePayloadToCleanDb('ltag_rep_ba', legacyB);
    await mergeBackupPayload(jsonRoundTrip(legacyA), legBA);
    await mergeBackupPayload(jsonRoundTrip(legacyA), legBA);
    const openBA = await listMergeConflicts({ status: 'open', entityId: id }, legBA);
    expect(openBA.map((c) => c.id)).toEqual(openOnceAB.map((c) => c.id));

    // 第三库恢复并再次重放旧包 A / B，候选数量与内容保持完全稳定
    const exportAB = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: legAB,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    const dbC = openTempDb('ltag_rep_c');
    await mergeBackupPayload(exportAB, dbC);
    await mergeBackupPayload(jsonRoundTrip(legacyB), dbC);
    await mergeBackupPayload(jsonRoundTrip(legacyA), dbC);
    const openC = await listMergeConflicts({ status: 'open', entityId: id }, dbC);
    expect(openC.map((c) => c.id)).toEqual(openOnceAB.map((c) => c.id));
    expect((await dbC.bookmarks.get(id))?.tags).toEqual(['共享']);
  });

  it('反例 4a：纯 nativeIgnored 历史库（无墓碑无活项）：独立拦截缺 recreatedAt 的旧手工/原生包、返回原因与提示且重放幂等', async () => {
    const seedDb = openTempDb('seed_pure_ni');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 8005,
      postNumber: 1,
      source: 'inpage',
      snapshotMarkdown: '旧手工正文',
    });
    const legacyManualPayload = toPureLegacyV1Payload(
      await buildSanitizedBackupPayload({
        db: seedDb,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    // 仅种 nativeIgnored，不写入任何 bookmark 与 tombstone（纯 v1.3.0 升级库场景）
    const legacyDb = openTempDb('pure_ni_target');
    await legacyDb.nativeIgnored.put({ id });
    expect(await legacyDb.tombstones.count()).toBe(0);
    expect(await legacyDb.bookmarks.count()).toBe(0);

    const firstRes = await mergeBackupPayload(jsonRoundTrip(legacyManualPayload), legacyDb);
    expect(await legacyDb.bookmarks.get(id)).toBeUndefined();
    expect(await legacyDb.snapshots.get(id)).toBeUndefined();
    expect(firstRes.conflictCount).toBe(1);
    expect(formatMergeSafetyNotice(firstRes)).toContain('保留 1 条合并冲突');

    const openOnce = await listMergeConflicts({ status: 'open', entityId: id }, legacyDb);
    expect(openOnce).toHaveLength(1);
    expect(openOnce[0]?.reason).toBe('native-ignored-ambiguous');

    // 重放幂等：不新增重复冲突，仍保持拦截
    const secondRes = await mergeBackupPayload(jsonRoundTrip(legacyManualPayload), legacyDb);
    expect(secondRes.conflictCount).toBe(0);
    expect(await legacyDb.bookmarks.get(id)).toBeUndefined();
    expect(await listMergeConflicts({ status: 'open', entityId: id }, legacyDb)).toHaveLength(1);
  });

  it('反例 4b：含真实 aiQueue 数据的回滚比对 + 空库多后段（folders/bookmarks/tombstones/mergeConflicts/snapshots）失败原子回滚', async () => {
    const seedDb = openTempDb('seed_aiq_empty_rb');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 8006,
      postNumber: 1,
      note: '本地队列项批注',
      snapshotMarkdown: '本地队列项正文',
    });
    const extraId = await seedBaselineBookmark(seedDb, {
      topicId: 8007,
      postNumber: 1,
      note: '附加条目',
      snapshotMarkdown: '附加正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    // 1. 非空库预置真实 aiQueue 记录；远端墓碑触发 Phase 1 删除 aiQueue 后，在 snapshots.put 注入失败，验证 aiQueue 也完整回滚
    const dbLocal = await clonePayloadToCleanDb('aiq_rb_local', basePayload);
    await dbLocal.aiQueue.add({
      bookmarkId: id,
      mode: 'auto',
      status: 'queued',
      attempts: 1,
      createdAt: T_A,
      updatedAt: T_A,
    });
    const beforeLocal = await captureDbState(dbLocal);
    expect(beforeLocal.aiQueue).toHaveLength(1);

    const dbRemote = await clonePayloadToCleanDb('aiq_rb_remote', basePayload);
    vi.setSystemTime(T_B);
    await deleteBookmark(id, dbRemote);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 8007,
        postNumber: 1,
        url: 'https://linux.do/t/topic/8007/1',
        title: '附加条目新快照',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '触发 snapshots.put 的新正文',
      },
      dbRemote,
    );
    const remotePayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbRemote,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );

    const snapSpy = vi
      .spyOn(dbLocal.snapshots, 'put')
      .mockRejectedValueOnce(new Error('INJECTED_AIQ_SNAPSHOT_FAIL'));
    await expect(mergeBackupPayload(jsonRoundTrip(remotePayload), dbLocal)).rejects.toThrow(
      'INJECTED_AIQ_SNAPSHOT_FAIL',
    );
    snapSpy.mockRestore();
    const afterLocal = await captureDbState(dbLocal);
    expect(afterLocal).toEqual(beforeLocal);
    expect(afterLocal.aiQueue).toHaveLength(1);

    // 2. 空库多后段故障注入：构造同时触发 folders / tombstones / bookmarks / snapshots / mergeConflicts 写入的包
    const dbConflictA = await clonePayloadToCleanDb('empty_stage_a', basePayload);
    const dbConflictB = await clonePayloadToCleanDb('empty_stage_b', basePayload);
    vi.setSystemTime(T_A);
    await updateBookmarkNote(extraId, '空库冲突A', dbConflictA);
    vi.setSystemTime(T_B);
    await createFolder('空库测试分类', '说明', dbConflictB, 'zap');
    await updateBookmarkNote(extraId, '空库冲突B', dbConflictB);
    await deleteBookmark(id, dbConflictB);
    await mergeBackupPayload(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: dbConflictA,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
      dbConflictB,
    );
    const richPayload = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbConflictB,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    expect(richPayload.tombstones?.length).toBeGreaterThan(0);
    expect(richPayload.conflicts?.length).toBeGreaterThan(0);
    expect(richPayload.snapshots?.length).toBeGreaterThan(0);

    for (const tableName of [
      'folders',
      'tombstones',
      'bookmarks',
      'snapshots',
      'mergeConflicts',
    ] as const) {
      const emptyDb = openTempDb(`empty_stage_${tableName}`);
      const beforeEmpty = await captureDbState(emptyDb);
      const spy = vi
        .spyOn(emptyDb[tableName], 'put')
        .mockRejectedValueOnce(new Error(`EMPTY_STAGE_${tableName}_FAIL`));
      await expect(mergeBackupPayload(jsonRoundTrip(richPayload), emptyDb)).rejects.toThrow(
        `EMPTY_STAGE_${tableName}_FAIL`,
      );
      spy.mockRestore();
      expect(await captureDbState(emptyDb)).toEqual(beforeEmpty);
    }
  });

  it('第 3 轮反例 1：连续两次新代替换后，本机导出 JSON(SettingsCenter 路径) 可零开发工具取回全部旧代批注、明文快照与原未决候选，且云回推零泄露', async () => {
    const seedDb = openTempDb('seed_r3_displaced');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 9001,
      postNumber: 1,
      note: '同源基线批注',
      snapshotMarkdown: '第1代同源旧正文内容',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    // B 持第 1 代：含独立批注、第 1 代旧正文，以及一条第 1 代未决 note 冲突候选
    const dbB = await clonePayloadToCleanDb('r3_disp_b', basePayload);
    vi.setSystemTime(T_B);
    await updateBookmarkNote(id, 'B第1代独有批注', dbB);
    await dbB.mergeConflicts.put({
      id: `bookmark:${id}:note:gen1oldcand00000@${T_BASE}-${T_B}`,
      entityType: 'bookmark',
      entityId: id,
      field: 'note',
      reason: 'concurrent-edit',
      status: 'open',
      keptValue: 'B第1代独有批注',
      discardedValue: '第1代原未决冲突候选',
      keptUpdatedAt: T_B,
      discardedUpdatedAt: T_BASE,
      detectedAt: T_B,
      updatedAt: T_B,
    });

    // A 第 1 次永删(T_A) 后于 T_C 重建第 2 代
    const dbA = await clonePayloadToCleanDb('r3_disp_a', basePayload);
    vi.setSystemTime(T_A);
    await deleteBookmark(id, dbA);
    vi.setSystemTime(T_C);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 9001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9001/1',
        title: '第2代重建标题',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['gen2'],
        snapshotMarkdown: '第2代重建正文内容',
      },
      dbA,
    );
    const gen2PayloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );

    // B 接收第 2 代（触发第 1 次替换）
    await mergeBackupPayload(gen2PayloadA, dbB);
    // B 在第 2 代上写入本地独有批注
    vi.setSystemTime(T_C + 1000);
    await updateBookmarkNote(id, 'B第2代独有批注', dbB);

    // A 第 2 次永删(T_C + 2000) 后于 T_C + 3000 重建第 3 代（仅导出元数据，不含快照）
    vi.setSystemTime(T_C + 2000);
    await deleteBookmark(id, dbA);
    vi.setSystemTime(T_C + 3000);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 9001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9001/1',
        title: '第3代重建标题',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['gen3'],
        snapshotMarkdown: '第3代重建正文内容',
      },
      dbA,
    );
    const gen3NoSnapA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: false, includeTrashed: true }),
    );

    // B 接收第 3 代（连续第 2 次替换）
    await mergeBackupPayload(gen3NoSnapA, dbB);

    // 1. 轻量本机 JSON 导出（SettingsCenter.tsx includeSnapshots: false）：全 JSON 严禁包含旧快照正文或压缩字节
    const lightweightExport = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbB,
        settings: {
          ...DEFAULT_SETTINGS,
          llm: { ...DEFAULT_SETTINGS.llm, apiKey: 'sk-lightweight-secret' },
        },
        includeSnapshots: false,
        includeTrashed: false,
        includeLocalRecovery: true,
      }),
    );
    const lightweightStr = JSON.stringify(lightweightExport);
    expect(lightweightStr).not.toContain('sk-lightweight-secret');
    expect(lightweightStr).not.toContain('第1代同源旧正文内容');
    expect(lightweightStr).not.toContain('第2代重建正文内容');
    expect(lightweightStr).not.toContain('snapshotGzipBase64');
    expect(lightweightStr).not.toContain('snapshotMarkdown');

    // 2. 完整含快照本机 JSON 导出（SettingsCenter.tsx includeSnapshots: true, includeLocalRecovery: true）：
    // 零开发工具可取回连续两次被替换旧代的全部批注、明文快照与原未决候选，且强制脱敏密钥
    const fullLocalExport = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbB,
        settings: {
          ...DEFAULT_SETTINGS,
          llm: { ...DEFAULT_SETTINGS.llm, apiKey: 'sk-local-export-secret' },
        },
        includeSnapshots: true,
        includeTrashed: false,
        includeLocalRecovery: true,
      }),
    );
    const fullLocalExportStr = JSON.stringify(fullLocalExport);
    expect(fullLocalExportStr).not.toContain('sk-local-export-secret');
    expect(fullLocalExportStr).toContain('B第1代独有批注');
    expect(fullLocalExportStr).toContain('第1代同源旧正文内容');
    expect(fullLocalExportStr).toContain('第1代原未决冲突候选');
    expect(fullLocalExportStr).toContain('B第2代独有批注');
    expect(fullLocalExportStr).toContain('第2代重建正文内容');

    // 3. 云端同步回推（handlers.ts 默认路径，不开启 includeLocalRecovery）严禁泄露任何旧代替换内容
    const cloudPush = jsonRoundTrip(
      await buildSanitizedBackupPayload({
        db: dbB,
        includeSnapshots: false,
        includeTrashed: true,
      }),
    );
    const cloudPushStr = JSON.stringify(cloudPush);
    expect(cloudPushStr).not.toContain('B第1代独有批注');
    expect(cloudPushStr).not.toContain('第1代同源旧正文内容');
    expect(cloudPushStr).not.toContain('第1代原未决冲突候选');
    expect(cloudPushStr).not.toContain('B第2代独有批注');
    expect(cloudPushStr).not.toContain('第2代重建正文内容');

    // 4. 第三库导入完整本机 JSON：仅恢复干净第 3 代，不引入 displaced-old-incarnation 或旧快照
    const dbC = openTempDb('r3_disp_c');
    await mergeBackupPayload(jsonRoundTrip(fullLocalExport), dbC);
    expect((await dbC.bookmarks.get(id))?.title).toBe('第3代重建标题');
    expect((await dbC.bookmarks.get(id))?.hasSnapshot).toBe(false);
    expect(await dbC.snapshots.get(id)).toBeUndefined();
    expect(await listMergeConflicts({ status: 'open', entityId: id }, dbC)).toHaveLength(0);

    // 5. 新代本身保持干净（无旧快照挂接）
    const recB = await dbB.bookmarks.get(id);
    expect(recB?.title).toBe('第3代重建标题');
    expect(recB?.hasSnapshot).toBe(false);
    expect(await dbB.snapshots.get(id)).toBeUndefined();
  });

  it('第 4 轮反例 2：单条恢复、批量恢复与重收当前隔离项不得清除历次 displaced-old-incarnation 档案，且拒绝不安全的旧代 restore/append 写回', async () => {
    const seedDb = openTempDb('seed_r4_quarantine_preserve');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 9010,
      postNumber: 1,
      note: '同源基线',
      snapshotMarkdown: '第1代原始正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    async function buildQuarantinedWithTwoDisplaced(label: string): Promise<{
      dbB: VaultDatabase;
      tDel3: number;
    }> {
      const dbB = await clonePayloadToCleanDb(`${label}_b`, basePayload);
      vi.setSystemTime(T_B);
      await updateBookmarkNote(id, '第1代本地独有批注', dbB);
      await dbB.mergeConflicts.put({
        id: `bookmark:${id}:note:r4gen1cand000000@${T_BASE}-${T_B}`,
        entityType: 'bookmark',
        entityId: id,
        field: 'note',
        reason: 'concurrent-edit',
        status: 'open',
        keptValue: '第1代本地独有批注',
        discardedValue: '第1代原未决候选',
        keptUpdatedAt: T_B,
        discardedUpdatedAt: T_BASE,
        detectedAt: T_B,
        updatedAt: T_B,
      });

      const dbA = await clonePayloadToCleanDb(`${label}_a`, basePayload);
      vi.setSystemTime(T_A);
      await deleteBookmark(id, dbA);
      vi.setSystemTime(T_C);
      await upsertBookmarkWithSnapshot(
        {
          topicId: 9010,
          postNumber: 1,
          url: 'https://linux.do/t/topic/9010/1',
          title: '第2代重建标题',
          author: 'synthetic_author',
          discourseCategory: '开发调优',
          discourseTags: ['gen2'],
          snapshotMarkdown: '第2代重建正文',
        },
        dbA,
      );
      await mergeBackupPayload(
        jsonRoundTrip(
          await buildSanitizedBackupPayload({
            db: dbA,
            includeSnapshots: true,
            includeTrashed: true,
          }),
        ),
        dbB,
      );

      vi.setSystemTime(T_C + 1000);
      await updateBookmarkNote(id, '第2代本地独有批注', dbB);

      vi.setSystemTime(T_C + 2000);
      await deleteBookmark(id, dbA);
      vi.setSystemTime(T_C + 3000);
      await upsertBookmarkWithSnapshot(
        {
          topicId: 9010,
          postNumber: 1,
          url: 'https://linux.do/t/topic/9010/1',
          title: '第3代重建标题',
          author: 'synthetic_author',
          discourseCategory: '开发调优',
          discourseTags: ['gen3'],
          snapshotMarkdown: '第3代重建正文',
        },
        dbA,
      );
      await mergeBackupPayload(
        jsonRoundTrip(
          await buildSanitizedBackupPayload({
            db: dbA,
            includeSnapshots: true,
            includeTrashed: true,
          }),
        ),
        dbB,
      );

      // A 永删第 3 代，B 导入新墓碑进入回收站隔离
      const tDel3 = T_C + 4000;
      vi.setSystemTime(tDel3);
      await deleteBookmark(id, dbA);
      await mergeBackupPayload(
        jsonRoundTrip(
          await buildSanitizedBackupPayload({
            db: dbA,
            includeSnapshots: false,
            includeTrashed: true,
          }),
        ),
        dbB,
      );
      expect(Boolean((await dbB.bookmarks.get(id))?.quarantinedByTombstoneAt)).toBe(true);
      return { dbB, tDel3 };
    }

    const modes = ['single', 'batch', 'rebookmark'] as const;
    for (const mode of modes) {
      const { dbB, tDel3 } = await buildQuarantinedWithTwoDisplaced(`r4_${mode}`);
      vi.setSystemTime(tDel3 + 1000);
      if (mode === 'single') {
        expect(await restoreBookmark(id, dbB)).toBe(true);
      } else if (mode === 'batch') {
        expect(await restoreBookmarksBatch([id], dbB)).toBe(1);
      } else {
        await upsertBookmarkWithSnapshot(
          {
            topicId: 9010,
            postNumber: 1,
            url: 'https://linux.do/t/topic/9010/1',
            title: '第3代重收标题',
            author: 'synthetic_author',
            discourseCategory: '开发调优',
            discourseTags: ['rebookmarked'],
          },
          dbB,
        );
      }

      // 当前隔离冲突已解决，但历次 displaced-old-incarnation 档案必须完整保留
      const openConflicts = await listMergeConflicts({ status: 'open', entityId: id }, dbB);
      expect(
        openConflicts.filter((c) => c.reason === 'remote-tombstone-vs-local-live'),
      ).toHaveLength(0);
      const displaced = openConflicts.filter((c) => c.reason === 'displaced-old-incarnation');
      expect(displaced).toHaveLength(2);

      // 完整含快照本机导出仍能取回第 1、2 代批注、明文正文与原未决候选
      const fullExportStr = JSON.stringify(
        jsonRoundTrip(
          await buildSanitizedBackupPayload({
            db: dbB,
            includeSnapshots: true,
            includeTrashed: false,
            includeLocalRecovery: true,
          }),
        ),
      );
      expect(fullExportStr).toContain('第1代本地独有批注');
      expect(fullExportStr).toContain('第1代原始正文');
      expect(fullExportStr).toContain('第1代原未决候选');
      expect(fullExportStr).toContain('第2代本地独有批注');
      expect(fullExportStr).toContain('第2代重建正文');

      // 云端同步回推仍绝不泄露历次旧代恢复档案
      const cloudPushStr = JSON.stringify(
        jsonRoundTrip(
          await buildSanitizedBackupPayload({
            db: dbB,
            includeSnapshots: false,
            includeTrashed: true,
          }),
        ),
      );
      expect(cloudPushStr).not.toContain('第1代本地独有批注');
      expect(cloudPushStr).not.toContain('第1代原始正文');
      expect(cloudPushStr).not.toContain('第1代原未决候选');
      expect(cloudPushStr).not.toContain('第2代本地独有批注');
      expect(cloudPushStr).not.toContain('第2代重建正文');

      // 自动保存新主值 C 后，对 displaced-old-incarnation 调用 restore / append 必须被拒绝，不覆盖 C 也不剥离整份档案
      if (mode === 'single') {
        vi.setSystemTime(tDel3 + 2000);
        await updateBookmarkNote(id, '自动保存新主值 C', dbB);
        const targetArchiveId = displaced[0]!.id;
        expect(await resolveMergeConflict(targetArchiveId, 'restore', dbB)).toBeNull();
        expect(await resolveMergeConflict(targetArchiveId, 'append', dbB)).toBeNull();
        expect((await dbB.bookmarks.get(id))?.note).toBe('自动保存新主值 C');
        const stillOpenDisplaced = (
          await listMergeConflicts({ status: 'open', entityId: id }, dbB)
        ).filter((c) => c.reason === 'displaced-old-incarnation');
        expect(stillOpenDisplaced).toHaveLength(2);
      }
    }
  });

  it('第 3 轮反例 2：离线旧代在 T4(>T3) 新检测到的旧代 open 冲突不得绕过 purgedBefore 串入新代或被云回推，同时真正新代冲突须正常保留', async () => {
    const T_DEL = T_BASE + 2000;
    const T_REC = T_BASE + 3000;
    const T_LATE_DETECT = T_BASE + 4000;

    const seedDb = openTempDb('seed_r3_stale_conflict');
    const id = await seedBaselineBookmark(seedDb, {
      topicId: 9002,
      postNumber: 1,
      note: '旧代基线批注',
      snapshotMarkdown: '旧代正文',
    });
    const basePayload = await buildSanitizedBackupPayload({
      db: seedDb,
      includeSnapshots: true,
      includeTrashed: true,
    });

    // A 在 T_DEL 永删，T_REC 重建新代
    const dbA = await clonePayloadToCleanDb('r3_sc_a', basePayload);
    vi.setSystemTime(T_DEL);
    await deleteBookmark(id, dbA);
    vi.setSystemTime(T_REC);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 9002,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9002/1',
        title: '新代标题 9002#1',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: ['new'],
        note: '新代初始批注',
        snapshotMarkdown: '新代正文',
      },
      dbA,
    );

    // 离线 B 与离线 B2 持有同 ID 旧代，分别于 T_BASE+500 和 T_BASE+800 改批注，并在更晚的 T_LATE_DETECT(T4 > T3) 才合并旧分支产生 open note 冲突
    const dbB = await clonePayloadToCleanDb('r3_sc_b', basePayload);
    const dbB2 = await clonePayloadToCleanDb('r3_sc_b2', basePayload);
    vi.setSystemTime(T_BASE + 500);
    await updateBookmarkNote(id, '旧代离线分支B1批注', dbB);
    vi.setSystemTime(T_BASE + 800);
    await updateBookmarkNote(id, '旧代离线分支B2批注', dbB2);

    vi.setSystemTime(T_LATE_DETECT);
    await mergeBackupPayload(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: dbB2,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
      dbB,
    );
    const oldIncarnConflictPayloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );
    expect(oldIncarnConflictPayloadB.conflicts?.length).toBeGreaterThan(0);

    // A 导入 B 包（以及重复导入）：旧代冲突即使 detectedAt=T4 > T_DEL，也严禁串入新代、云回推或第三库
    await mergeBackupPayload(jsonRoundTrip(oldIncarnConflictPayloadB), dbA);
    await mergeBackupPayload(jsonRoundTrip(oldIncarnConflictPayloadB), dbA);
    expect(await listMergeConflicts({ status: 'open', entityId: id }, dbA)).toHaveLength(0);

    const cloudPushA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: false, includeTrashed: true }),
    );
    expect(JSON.stringify(cloudPushA)).not.toContain('旧代离线分支B1批注');
    expect(JSON.stringify(cloudPushA)).not.toContain('旧代离线分支B2批注');

    const dbC = openTempDb('r3_sc_c');
    await mergeBackupPayload(cloudPushA, dbC);
    expect(await listMergeConflicts({ status: 'open', entityId: id }, dbC)).toHaveLength(0);

    // 同时验证：真正属于新代的并发冲突（双方基于 T_REC 新代再各自修改）须正常保留并同步到第三库
    const dbNewPeer = await clonePayloadToCleanDb(
      'r3_sc_new_peer',
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    vi.setSystemTime(T_LATE_DETECT + 1000);
    await updateBookmarkNote(id, '新代A端批注', dbA);
    vi.setSystemTime(T_LATE_DETECT + 2000);
    await updateBookmarkNote(id, '新代对端批注', dbNewPeer);

    await mergeBackupPayload(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: dbNewPeer,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
      dbA,
    );
    const genuineNewConflicts = await listMergeConflicts({ status: 'open', entityId: id }, dbA);
    expect(genuineNewConflicts).toHaveLength(1);
    expect(genuineNewConflicts[0]?.discardedValue).toBe('新代A端批注');

    const dbC2 = openTempDb('r3_sc_c2');
    await mergeBackupPayload(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: dbA,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
      dbC2,
    );
    const c2Conflicts = await listMergeConflicts({ status: 'open', entityId: id }, dbC2);
    expect(c2Conflicts).toHaveLength(1);
    expect(c2Conflicts[0]?.discardedValue).toBe('新代A端批注');
  });

  it('第 3 轮反例 3：两空库分别于 T1/T2 首次收藏同楼层并填不同初始批注（无前驱）：双向、重放与第三库均保留双值可恢复，且已证实因果快进不增误报', async () => {
    const dbA = openTempDb('r3_indep_a');
    const dbB = openTempDb('r3_indep_b');

    vi.setSystemTime(T_A);
    const { bookmark: bmA } = await upsertBookmarkWithSnapshot(
      {
        topicId: 9003,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9003/1',
        title: '双空库独立首创帖',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: [],
        note: 'A空库首次收藏批注',
        snapshotMarkdown: 'A首次正文',
      },
      dbA,
    );

    vi.setSystemTime(T_B);
    await upsertBookmarkWithSnapshot(
      {
        topicId: 9003,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9003/1',
        title: '双空库独立首创帖',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: [],
        note: 'B空库首次收藏批注',
        snapshotMarkdown: 'B首次正文',
      },
      dbB,
    );

    const id = bmA.id;
    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    // 双向合并 A←B 与 B←A
    const targetAB = await clonePayloadToCleanDb('r3_indep_ab', payloadA);
    const resAB = await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    const targetBA = await clonePayloadToCleanDb('r3_indep_ba', payloadB);
    const resBA = await mergeBackupPayload(jsonRoundTrip(payloadA), targetBA);

    expect((await targetAB.bookmarks.get(id))?.note).toBe('B空库首次收藏批注');
    expect((await targetBA.bookmarks.get(id))?.note).toBe('B空库首次收藏批注');
    expect(resAB.conflictCount).toBe(1);
    expect(resBA.conflictCount).toBe(1);

    const openAB = await listMergeConflicts({ status: 'open', entityId: id }, targetAB);
    const openBA = await listMergeConflicts({ status: 'open', entityId: id }, targetBA);
    expect(openAB.map((c) => c.id)).toEqual(openBA.map((c) => c.id));
    expect(openAB[0]?.discardedValue).toBe('A空库首次收藏批注');

    // 重放幂等 + 第三库恢复仍保留双方可恢复信息
    await mergeBackupPayload(jsonRoundTrip(payloadB), targetAB);
    await mergeBackupPayload(jsonRoundTrip(payloadA), targetAB);
    expect(await listMergeConflicts({ status: 'open', entityId: id }, targetAB)).toHaveLength(1);

    const dbC = openTempDb('r3_indep_c');
    await mergeBackupPayload(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: targetAB,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
      dbC,
    );
    expect((await dbC.bookmarks.get(id))?.note).toBe('B空库首次收藏批注');
    const openC = await listMergeConflicts({ status: 'open', entityId: id }, dbC);
    expect(openC).toHaveLength(1);
    expect(openC[0]?.discardedValue).toBe('A空库首次收藏批注');

    // 对照验证：已证实的因果顺序快进（同步后再改）不得产生误报冲突
    const dbSeqA = openTempDb('r3_seq_a');
    vi.setSystemTime(T_BASE);
    const seqId = await seedBaselineBookmark(dbSeqA, {
      topicId: 9004,
      postNumber: 1,
      note: '因果起点批注',
    });
    const dbSeqB = await clonePayloadToCleanDb(
      'r3_seq_b',
      await buildSanitizedBackupPayload({
        db: dbSeqA,
        includeSnapshots: true,
        includeTrashed: true,
      }),
    );
    vi.setSystemTime(T_A);
    await updateBookmarkNote(seqId, '因果快进第二版', dbSeqB);
    const seqRes = await mergeBackupPayload(
      jsonRoundTrip(
        await buildSanitizedBackupPayload({
          db: dbSeqB,
          includeSnapshots: true,
          includeTrashed: true,
        }),
      ),
      dbSeqA,
    );
    expect(seqRes.conflictCount).toBe(0);
    expect((await dbSeqA.bookmarks.get(seqId))?.note).toBe('因果快进第二版');
    expect(await listMergeConflicts({ status: 'open', entityId: seqId }, dbSeqA)).toHaveLength(0);
  });

  it('导入时间 importedAt 与来源 source 在 JSON 往返与双向合并中保持最早有效记录、不清空且不补造旧数据（CSV 表头不变）', async () => {
    const dbA = openTempDb('prov_a');
    const dbB = openTempDb('prov_b');
    const dbEmpty = openTempDb('prov_empty');

    const T_ORIG_CREATE = Date.parse('2024-02-01T00:00:00.000Z');
    const T_IMPORT_EARLY = Date.parse('2026-12-20T08:00:00.000Z');
    const T_IMPORT_LATE = Date.parse('2026-12-25T08:00:00.000Z');
    const T_META_NEW = Date.parse('2026-12-29T12:00:00.000Z');

    // 1. A 侧首次原站历史导入记录 importedAt，B 侧较晚通过增量同步拉入并补抓更新了 meta
    vi.setSystemTime(T_IMPORT_EARLY);
    const nativeRes = await importNativeBookmarkRecord(
      {
        topicId: 9501,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9501',
        title: '历史导入来源测试',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['linux'],
        excerpt: '原站摘录',
        readStatus: 'read',
        source: 'native-import',
        aiStatus: 'skipped',
        createdAt: T_ORIG_CREATE,
      },
      dbA,
    );
    expect(nativeRes.bookmark?.importedAt).toBe(T_IMPORT_EARLY);
    expect(nativeRes.bookmark?.createdAt).toBe(T_ORIG_CREATE);

    vi.setSystemTime(T_IMPORT_LATE);
    await importNativeBookmarkRecord(
      {
        topicId: 9501,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9501',
        title: '历史导入来源测试',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['linux'],
        excerpt: '原站摘录',
        readStatus: 'unread',
        source: 'native-sync',
        aiStatus: 'skipped',
        createdAt: T_ORIG_CREATE,
      },
      dbB,
    );
    vi.setSystemTime(T_META_NEW);
    await saveBackfilledSnapshot('9501:1', '# B 侧后补抓的正文', undefined, dbB);

    // 2. 旧版无 source / 无 importedAt 记录：往返与合并后绝不补造
    const baseLegacy = {
      id: '9502:1',
      topicId: 9502,
      postNumber: 1,
      url: 'https://linux.do/t/topic/9502',
      title: '旧版无来源证据书签',
      author: 'legacy',
      discourseCategory: '',
      discourseTags: [],
      folderId: 'inbox',
      tags: [],
      summary: '',
      contentType: 'other' as const,
      timeliness: 'evergreen' as const,
      extractedLinks: [],
      aiStatus: 'skipped' as const,
      readStatus: 'unread' as const,
      aliveStatus: 'alive' as const,
      hasSnapshot: false,
      snapshotSizeBytes: 0,
      createdAt: T_ORIG_CREATE,
      updatedAt: T_ORIG_CREATE,
    };
    await dbA.bookmarks.put(baseLegacy);
    await dbB.bookmarks.put({ ...baseLegacy, updatedAt: T_META_NEW });

    // 3. 有明确原生导入时间的记录 vs 无 importedAt 的插件收藏：优先保留有效导入时间与对应来源，绝不清空 importedAt
    const rec9501A = (await dbA.bookmarks.get('9501:1'))!;
    await dbA.bookmarks.put({
      ...rec9501A,
      id: '9503:1',
      topicId: 9503,
      source: 'native-sync',
      importedAt: T_IMPORT_EARLY,
      updatedAt: T_IMPORT_EARLY,
    });
    await dbB.bookmarks.put({
      ...rec9501A,
      id: '9503:1',
      topicId: 9503,
      source: 'inpage',
      importedAt: undefined,
      updatedAt: T_META_NEW,
    });

    // 4. 相同 importedAt 时间戳的不同原生来源：稳定裁决（native-import 优先于 native-sync）
    await dbA.bookmarks.put({
      ...rec9501A,
      id: '9504:1',
      topicId: 9504,
      source: 'native-sync',
      importedAt: T_IMPORT_EARLY,
      updatedAt: T_IMPORT_EARLY,
    });
    await dbB.bookmarks.put({
      ...rec9501A,
      id: '9504:1',
      topicId: 9504,
      source: 'native-import',
      importedAt: T_IMPORT_EARLY,
      updatedAt: T_IMPORT_EARLY,
    });

    // 5. 纯旧记录无 importedAt：已知来源（如 inpage / native-import）与无来源旧备份合并时保留已有来源
    await dbA.bookmarks.put({
      ...baseLegacy,
      id: '9505:1',
      topicId: 9505,
      source: 'inpage',
      importedAt: undefined,
    });
    await dbB.bookmarks.put({
      ...baseLegacy,
      id: '9505:1',
      topicId: 9505,
      source: undefined,
      importedAt: 0, // 非法时间 0 按未知处理
      updatedAt: T_META_NEW,
    });

    // 6. 非法导入时间（负值 / 超出 JS Date 范围）合并时清洗为 undefined，不覆盖合法值
    await dbA.bookmarks.put({
      ...rec9501A,
      id: '9506:1',
      topicId: 9506,
      source: 'native-import',
      importedAt: -100,
    });
    await dbB.bookmarks.put({
      ...rec9501A,
      id: '9506:1',
      topicId: 9506,
      source: 'native-import',
      importedAt: 9e15,
    });

    // JSON 导出并导入空库：往返精确保留 source 与 importedAt，旧数据保持 undefined，非法时间按未知清洗
    const payloadA = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbA, includeSnapshots: true, includeTrashed: true }),
    );
    const payloadB = jsonRoundTrip(
      await buildSanitizedBackupPayload({ db: dbB, includeSnapshots: true, includeTrashed: true }),
    );

    await mergeBackupPayload(jsonRoundTrip(payloadA), dbEmpty);
    expect(await dbEmpty.bookmarks.get('9501:1')).toMatchObject({
      source: 'native-import',
      importedAt: T_IMPORT_EARLY,
      createdAt: T_ORIG_CREATE,
    });
    const legacyRoundTrip = await dbEmpty.bookmarks.get('9502:1');
    expect(legacyRoundTrip?.source).toBeUndefined();
    expect(legacyRoundTrip?.importedAt).toBeUndefined();
    expect((await dbEmpty.bookmarks.get('9506:1'))?.importedAt).toBeUndefined();

    // CSV 表头及列顺序保持不变
    const csv = exportBookmarksToCsv(
      await dbEmpty.bookmarks.toArray(),
      await dbEmpty.folders.toArray(),
    );
    expect(csv.split('\n')[0]).toBe(
      '\uFEFF标题,链接,分类,星标,标签,AI 摘要,个人批注,类型,时效性,作者,原板块,状态,发帖时间,收藏时间,原站摘录,旧版摘要（来源未确认）',
    );

    // 双向合并：A←B 与 B←A 结果一致
    const mergedAB = await clonePayloadToCleanDb('prov_ab', payloadA);
    await mergeBackupPayload(jsonRoundTrip(payloadB), mergedAB);
    const mergedBA = await clonePayloadToCleanDb('prov_ba', payloadB);
    await mergeBackupPayload(jsonRoundTrip(payloadA), mergedBA);

    for (const db of [mergedAB, mergedBA]) {
      expect(await db.bookmarks.get('9501:1')).toMatchObject({
        source: 'native-import',
        importedAt: T_IMPORT_EARLY,
        hasSnapshot: true,
      });
      const legacyRow = await db.bookmarks.get('9502:1');
      expect(legacyRow?.source).toBeUndefined();
      expect(legacyRow?.importedAt).toBeUndefined();
      expect(await db.bookmarks.get('9503:1')).toMatchObject({
        source: 'native-sync',
        importedAt: T_IMPORT_EARLY,
      });
      expect(await db.bookmarks.get('9504:1')).toMatchObject({
        source: 'native-import',
        importedAt: T_IMPORT_EARLY,
      });
      const row9505 = await db.bookmarks.get('9505:1');
      expect(row9505?.source).toBe('inpage');
      expect(row9505?.importedAt).toBeUndefined();
      expect((await db.bookmarks.get('9506:1'))?.importedAt).toBeUndefined();
    }
  });
});
