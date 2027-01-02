import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { expect, test } from './fixtures';

interface MockWebDavServer {
  baseUrl: string;
  files: Map<string, { body: string; etag: string }>;
  dirs: Set<string>;
  getStats: () => { puts: number; snapPuts: number; mkcols: number; retried412: number };
  triggerNext412Once: () => void;
  close: () => Promise<void>;
}

async function startLocalWebDavServer(): Promise<MockWebDavServer> {
  const files = new Map<string, { body: string; etag: string }>();
  const dirs = new Set<string>(['/dav']);
  let etagSeq = 0;
  let puts = 0;
  let snapPuts = 0;
  let mkcols = 0;
  let retried412 = 0;
  let forceNext412 = false;

  const server = http.createServer((req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

    if (method === 'MKCOL') {
      mkcols += 1;
      dirs.add(pathname.replace(/\/+$/, ''));
      res.writeHead(201);
      res.end();
      return;
    }

    if (method === 'GET') {
      const entry = files.get(pathname);
      if (!entry) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        ETag: entry.etag,
      });
      res.end(entry.body);
      return;
    }

    if (method === 'HEAD') {
      const entry = files.get(pathname);
      if (!entry) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { ETag: entry.etag });
      res.end();
      return;
    }

    if (method === 'PUT') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const parentDir = pathname.slice(0, pathname.lastIndexOf('/'));
        if (parentDir && !dirs.has(parentDir)) {
          res.writeHead(409);
          res.end('Parent Missing');
          return;
        }
        const existing = files.get(pathname);
        const ifMatch = req.headers['if-match'];
        if (
          !pathname.endsWith('.snapshots.json') &&
          (forceNext412 || (typeof ifMatch === 'string' && existing && ifMatch !== existing.etag))
        ) {
          forceNext412 = false;
          retried412 += 1;
          res.writeHead(412, existing ? { ETag: existing.etag } : undefined);
          res.end('Precondition Failed');
          return;
        }
        etagSeq += 1;
        const nextEtag = `"etag-${etagSeq}"`;
        const body = Buffer.concat(chunks).toString('utf-8');
        files.set(pathname, { body, etag: nextEtag });
        if (pathname.endsWith('.snapshots.json')) {
          snapPuts += 1;
        } else {
          puts += 1;
        }
        res.writeHead(204, { ETag: nextEtag });
        res.end();
      });
      return;
    }

    res.writeHead(405);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}/dav`,
    files,
    dirs,
    getStats: () => ({ puts, snapPuts, mkcols, retried412 }),
    triggerNext412Once: () => {
      forceNext412 = true;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('阶段二端到端：WebDAV 预设、连接诊断、自动 MKCOL、伴生快照漫游、412 乐观锁重试与状态胶囊联动', async ({
  context,
  extensionId,
}) => {
  const dav = await startLocalWebDavServer();
  try {
    const optionsPage = await context.newPage();
    await optionsPage.setViewportSize({ width: 1280, height: 800 });
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html#sync`);
    await expect(optionsPage.getByTestId('settings-page-sync')).toBeVisible();

    // 1. 注入 1 条带离线快照的本地收藏（含 404 已删状态）
    const localMd = '# 本地 404 离线正文\n\n这条正文会随 WebDAV 伴生快照同步到云端。';
    const localGzip = Array.from(gzipSync(localMd));
    await optionsPage.evaluate(
      async ({ gzipBytes, rawLen }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('dokeep_db');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
        tx.objectStore('bookmarks').clear();
        tx.objectStore('snapshots').clear();
        const now = Date.now() - 5000;
        tx.objectStore('bookmarks').put({
          id: '77001:1',
          topicId: 77001,
          postNumber: 1,
          url: 'https://linux.do/t/stage2-local/77001',
          title: '本地端 404 珍藏教程',
          author: 'alice',
          discourseCategory: '开发调优',
          discourseTags: [],
          folderId: 'guides',
          tags: ['云同步'],
          summary: '用于验证 WebDAV 伴生快照上传与多端漫游。',
          note: '本地端原始批注',
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'done',
          readStatus: 'read',
          aliveStatus: 'deleted',
          starred: true,
          hasSnapshot: true,
          snapshotSizeBytes: gzipBytes.length,
          createdAt: now,
          updatedAt: now,
        });
        tx.objectStore('snapshots').put({
          bookmarkId: '77001:1',
          format: 'md-gzip',
          compressed: new Uint8Array(gzipBytes),
          rawCharCount: rawLen,
          capturedAt: now,
          revision: 1,
        });
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      },
      { gzipBytes: localGzip, rawLen: localMd.length },
    );

    // 2. 选择 WebDAV -> 点坚果云预设 -> 改为本地模拟地址 -> 开启自动同步与伴生快照 -> 测试连接 -> 保存
    await optionsPage.getByTestId('sync-provider-select').selectOption('webdav');
    await optionsPage.getByTestId('sync-preset-jianguoyun').click();
    await expect(optionsPage.getByTestId('sync-webdav-url')).toHaveValue(
      'https://dav.jianguoyun.com/dav',
    );
    await expect(optionsPage.getByTestId('sync-webdav-path')).toHaveValue('/dokeep/backup.json');

    await optionsPage.getByTestId('sync-webdav-url').fill(dav.baseUrl);
    await optionsPage.getByTestId('sync-webdav-username').fill('demo');
    await optionsPage.getByTestId('sync-webdav-password').fill('secret');
    await optionsPage.getByTestId('sync-auto-enabled-toggle').check();
    await optionsPage.getByTestId('sync-auto-interval-select').selectOption('15');
    await optionsPage.getByTestId('sync-webdav-snapshots-toggle').check();

    await optionsPage.getByTestId('sync-test-btn').click();
    await expect(optionsPage.getByTestId('sync-test-result')).toBeVisible();
    await expect(optionsPage.getByTestId('sync-test-result')).toContainText('连接');

    await optionsPage.getByRole('button', { name: '保存同步配置' }).click();
    await expect(optionsPage.getByTestId('options-notice')).toContainText('保存');

    // 3. 执行首次双向合并同步：验证自动 MKCOL、主 JSON 与 .snapshots.json 均上传成功
    await optionsPage.getByRole('button', { name: '双向合并同步' }).click();
    await expect(optionsPage.getByTestId('options-notice')).toContainText('同步完成');
    const statsAfterFirst = dav.getStats();
    expect(statsAfterFirst.mkcols).toBeGreaterThanOrEqual(1);
    expect(statsAfterFirst.puts).toBe(1);
    expect(statsAfterFirst.snapPuts).toBe(1);
    expect(dav.files.has('/dav/dokeep/backup.json')).toBe(true);
    expect(dav.files.has('/dav/dokeep/backup.snapshots.json')).toBe(true);

    // 4. 在远端模拟第二台浏览器（设备 B）新增一条 404 收藏并推送其伴生快照，同时制造下一次推送 412 冲突
    const remoteMd = '# 设备 B 的离线正文\n\n来自第二台浏览器的跨端漫游离线快照内容。';
    const remoteGzipB64 = gzipSync(remoteMd).toString('base64');
    const remoteBackup = JSON.parse(dav.files.get('/dav/dokeep/backup.json')!.body);
    const remoteSnaps = JSON.parse(dav.files.get('/dav/dokeep/backup.snapshots.json')!.body);
    const tRemote = Date.now();
    remoteBackup.syncRevision = (remoteBackup.syncRevision ?? 1) + 1;
    remoteBackup.snapshotBundleDigest = 'remote-snap-digest-v2';
    remoteBackup.bookmarks.push({
      id: '77002:1',
      topicId: 77002,
      postNumber: 1,
      url: 'https://linux.do/t/stage2-remote/77002',
      title: '来自设备 B 的漫游书签',
      author: 'bob',
      discourseCategory: '资源荟萃',
      discourseTags: [],
      folderId: 'tools',
      tags: ['跨端'],
      summary: '在第二台浏览器收藏并自动漫游过来。',
      note: '设备 B 笔记',
      contentType: 'tool',
      timeliness: 'evergreen',
      extractedLinks: [],
      aiStatus: 'done',
      readStatus: 'unread',
      aliveStatus: 'deleted',
      starred: false,
      hasSnapshot: true,
      snapshotSizeBytes: gzipSync(remoteMd).length,
      createdAt: tRemote,
      updatedAt: tRemote,
    });
    remoteSnaps.digest = 'remote-snap-digest-v2';
    remoteSnaps.snapshots.push({
      bookmarkId: '77002:1',
      gzipBase64: remoteGzipB64,
      rawCharCount: remoteMd.length,
      capturedAt: tRemote,
      revision: 1,
    });
    dav.files.set('/dav/dokeep/backup.json', {
      body: JSON.stringify(remoteBackup),
      etag: '"etag-remote-b"',
    });
    dav.files.set('/dav/dokeep/backup.snapshots.json', {
      body: JSON.stringify(remoteSnaps),
      etag: '"etag-snap-b"',
    });
    dav.triggerNext412Once();

    // 5. 打开大屏 vault.html：验证左下角出现 SyncStatusPill，点击触发同步自动拉取设备 B 书签与离线正文
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1280, height: 800 });
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);

    const pill = vaultPage.getByTestId('sync-status-pill');
    await expect(pill).toBeVisible();
    await pill.click();

    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2, { timeout: 10_000 });
    await vaultPage
      .getByTestId('vault-list-item')
      .filter({ hasText: '来自设备 B 的漫游书签' })
      .click();
    await expect(vaultPage.getByTestId('reader-article')).toContainText(
      '来自第二台浏览器的跨端漫游离线快照内容',
    );
    await expect(vaultPage.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'synced',
    );

    // 6. 切回纯本地（provider = none）后，大屏与侧边栏均零干扰隐藏状态胶囊
    await optionsPage.getByTestId('sync-provider-select').selectOption('none');
    await optionsPage.getByRole('button', { name: '保存同步配置' }).click();
    await expect(vaultPage.getByTestId('sync-status-pill')).toHaveCount(0);

    await vaultPage.close();
    await optionsPage.close();
  } finally {
    await dav.close();
  }
});
