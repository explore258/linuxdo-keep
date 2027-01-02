import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { expect, test } from './fixtures';

// 生成指定宽高的合法 PNG（确保自动留档策略不会将其误判为 <=48x48 装饰图）
function createSolidPng(width: number, height: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ (buf[i] ?? 0)) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = 20;
      raw[row + 1 + x * 3 + 1] = 184;
      raw[row + 1 + x * 3 + 2] = 166;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const SAMPLE_PNG_BYTES = createSolidPng(64, 64);

function startLocalImageServer() {
  let serve404 = false;
  let requestCount = 0;
  const requestedPaths: string[] = [];

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    requestedPaths.push(reqUrl.pathname);
    requestCount += 1;

    if (serve404) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('gone');
      return;
    }

    if (reqUrl.pathname.endsWith('.png')) {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': String(SAMPLE_PNG_BYTES.byteLength),
        'Cache-Control': 'no-store',
      });
      res.end(SAMPLE_PNG_BYTES);
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  return {
    async start() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const { port } = server.address() as AddressInfo;
      return `http://127.0.0.1:${port}`;
    },
    setServe404(val: boolean) {
      serve404 = val;
    },
    getStats() {
      return { requestCount, requestedPaths: [...requestedPaths] };
    },
    resetStats() {
      requestCount = 0;
      requestedPaths.length = 0;
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function startMockWebdavServer() {
  const files = new Map<string, { body: Buffer; contentType: string; etag: string }>();
  const putPaths: string[] = [];
  const getPaths: string[] = [];
  const deletePaths: string[] = [];
  let rev = 1;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = reqUrl.pathname;

    if (req.method === 'MKCOL') {
      res.writeHead(201);
      res.end();
      return;
    }

    if (req.method === 'PROPFIND') {
      const normalizedDir = path.endsWith('/') ? path : `${path}/`;
      const items = [...files.keys()].filter(
        (key) => key.startsWith(normalizedDir) && key.length > normalizedDir.length,
      );
      const responses = items
        .map((key) => `<d:response><d:href>${key}</d:href></d:response>`)
        .join('');
      res.writeHead(207, { 'Content-Type': 'application/xml' });
      res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${responses}</d:multistatus>`);
      return;
    }

    if (req.method === 'DELETE') {
      deletePaths.push(path);
      if (!files.has(path)) {
        res.writeHead(404);
        res.end();
        return;
      }
      files.delete(path);
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'HEAD') {
      const hit = files.get(path);
      if (!hit) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': hit.contentType,
        'Content-Length': String(hit.body.byteLength),
        ETag: hit.etag,
      });
      res.end();
      return;
    }

    if (req.method === 'GET') {
      getPaths.push(path);
      const hit = files.get(path);
      if (!hit) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': hit.contentType,
        'Content-Length': String(hit.body.byteLength),
        ETag: hit.etag,
      });
      res.end(hit.body);
      return;
    }

    if (req.method === 'PUT') {
      putPaths.push(path);
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      const etag = `"rev-${rev++}"`;
      files.set(path, {
        body,
        contentType: String(req.headers['content-type'] ?? 'application/octet-stream'),
        etag,
      });
      res.writeHead(201, { ETag: etag });
      res.end();
      return;
    }

    res.writeHead(405);
    res.end();
  });

  return {
    async start() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const { port } = server.address() as AddressInfo;
      return `http://127.0.0.1:${port}/dav`;
    },
    getLogs() {
      return {
        putPaths: [...putPaths],
        getPaths: [...getPaths],
        deletePaths: [...deletePaths],
        fileKeys: [...files.keys()],
      };
    },
    seedFile(filePath: string, body: Buffer, contentType = 'image/webp') {
      files.set(filePath, { body, contentType, etag: `"seed-${rev++}"` });
    },
    resetLogs() {
      putPaths.length = 0;
      getPaths.length = 0;
      deletePaths.length = 0;
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test.describe('Stage 3 离线图片按需分级留档 E2E', () => {
  test('单帖留档 → 原图 404 后本地 Blob 渲染 → 无图模式零外联 → 星标自动留档 → 治理释放 → WebDAV 不可变同步', async ({
    context,
    extensionId,
  }) => {
    const imgServer = startLocalImageServer();
    const webdavServer = startMockWebdavServer();
    const imgOrigin = await imgServer.start();
    const webdavUrl = await webdavServer.start();

    try {
      const imgUrl1 = `${imgOrigin}/demo-manual.png`;
      const imgUrl2 = `${imgOrigin}/demo-unarchived.png`;
      const imgUrl3 = `${imgOrigin}/demo-star-auto.png`;

      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/vault.html`);
      await expect(page.getByTestId('vault-fullpage')).toBeVisible();

      // 注入 2 条带图片快照的收藏（绕过外部论坛依赖，直测 Vault/Background/IDB/WebDAV 真链路）
      await page.evaluate(
        async ({ u1, u2, u3 }) => {
          const gzipBytes = async (text: string) => {
            const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
            return new Uint8Array(await new Response(stream).arrayBuffer());
          };

          const req = indexedDB.open('dokeep_db');
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });

          const now = Date.now();
          const md1 = `这是一篇包含图片的教程帖。\n\n![留档测试图](${u1})\n\n![未留档对照图](${u2})`;
          const md2 = `这是一篇等待加星自动留图的帖子。\n\n![星标自动图](${u3})`;

          const gz1 = await gzipBytes(md1);
          const gz2 = await gzipBytes(md2);

          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
            tx.objectStore('bookmarks').put({
              id: '9001:1',
              topicId: 9001,
              postNumber: 1,
              url: 'https://linux.do/t/topic/9001',
              title: 'Stage3 图片留档主帖',
              author: 'alice',
              discourseCategory: '开发',
              discourseTags: [],
              folderId: 'inbox',
              tags: [],
              summary: '包含两张测试图片',
              contentType: 'guide',
              timeliness: 'evergreen',
              extractedLinks: [],
              aiStatus: 'done',
              readStatus: 'unread',
              aliveStatus: 'alive',
              starred: false,
              hasSnapshot: true,
              snapshotSizeBytes: gz1.byteLength,
              createdAt: now,
              updatedAt: now,
            });
            tx.objectStore('snapshots').put({
              bookmarkId: '9001:1',
              format: 'md-gzip',
              compressed: gz1,
              rawCharCount: md1.length,
              capturedAt: now,
            });
            tx.objectStore('bookmarks').put({
              id: '9002:1',
              topicId: 9002,
              postNumber: 1,
              url: 'https://linux.do/t/topic/9002',
              title: 'Stage3 星标自动留图帖',
              author: 'bob',
              discourseCategory: '开发',
              discourseTags: [],
              folderId: 'inbox',
              tags: [],
              summary: '用于验证加星自动留档',
              contentType: 'guide',
              timeliness: 'evergreen',
              extractedLinks: [],
              aiStatus: 'done',
              readStatus: 'unread',
              aliveStatus: 'alive',
              starred: false,
              hasSnapshot: true,
              snapshotSizeBytes: gz2.byteLength,
              createdAt: now - 1000,
              updatedAt: now - 1000,
            });
            tx.objectStore('snapshots').put({
              bookmarkId: '9002:1',
              format: 'md-gzip',
              compressed: gz2,
              rawCharCount: md2.length,
              capturedAt: now - 1000,
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
          db.close();
        },
        { u1: imgUrl1, u2: imgUrl2, u3: imgUrl3 },
      );

      await page.reload();
      await expect(page.locator('[data-testid="vault-list-item"]').first()).toBeVisible();

      // 选中主帖
      await page.locator('[data-testid="vault-list-item"][data-topic-id="9001"]').click();
      await expect(page.locator('[data-testid="reader-archive-images-btn"]')).toBeVisible();

      // 场景 1：仅留存第 1 张图（单图按钮）
      const imgs = page.locator('[data-testid="snapshot-image"]');
      await expect(imgs).toHaveCount(2);
      const firstArchiveBtn = page.locator('[data-testid="image-archive-btn"]').first();
      await firstArchiveBtn.click();

      await expect(page.locator('[data-testid="image-archived-badge"]')).toHaveCount(1, {
        timeout: 10_000,
      });

      // 场景 2：模拟原图返回 404，刷新页面后已留档图仍以 blob: 完整渲染（naturalWidth > 0）
      imgServer.setServe404(true);
      await page.reload();
      await page.locator('[data-testid="vault-list-item"][data-topic-id="9001"]').click();

      const archivedImg = page.locator('[data-testid="snapshot-image"][data-archived="true"]');
      await expect(archivedImg).toBeVisible({ timeout: 10_000 });
      const imgInfo = await archivedImg.evaluate((el) => {
        const img = el as HTMLImageElement;
        return { src: img.src, naturalWidth: img.naturalWidth };
      });
      expect(imgInfo.src.startsWith('blob:')).toBe(true);
      expect(imgInfo.naturalWidth).toBeGreaterThan(0);

      // 场景 3：无图模式零外联（未留档图不发请求；已留档图先显安全芯片，点击本地展开零外联）
      await page.locator('[data-testid="reader-more-btn"]').click();
      await page
        .locator('[data-testid="reader-more-menu"] button', { hasText: '无图极速' })
        .click();

      imgServer.resetStats();
      await expect(page.locator('[data-testid="hidden-local-image-chip"]')).toBeVisible();
      await expect(page.locator('[data-testid="hidden-image-placeholder"]')).toBeVisible();

      await page.locator('[data-testid="hidden-local-image-chip"]').click();
      const expandedLocal = page.locator('[data-testid="snapshot-image"][data-archived="true"]');
      await expect(expandedLocal).toBeVisible();
      const expandedSrc = await expandedLocal.getAttribute('src');
      expect(expandedSrc?.startsWith('blob:')).toBe(true);
      expect(imgServer.getStats().requestCount).toBe(0);

      // 恢复显图模式 & 恢复图床正常响应
      imgServer.setServe404(false);
      await page.locator('[data-testid="reader-more-btn"]').click();
      await page
        .locator('[data-testid="reader-more-menu"] button', { hasText: '恢复显示图片' })
        .click();

      // 场景 4：开启「加星标自动留图」，给 9002:1 点星标触发后台自动落盘
      await page.getByTestId('vault-open-settings-btn').click();
      await page.getByTestId('tab-reading').click();
      await page.getByTestId('media-auto-mode-starred').click();
      await page.getByRole('button', { name: '关闭设置弹窗', exact: true }).click();

      await page.locator('[data-testid="vault-list-item"][data-topic-id="9002"]').click();
      await page.getByTestId('reader-star-btn').click();

      // 等待后台自动抓图落盘后验证已留档角标
      await expect(page.locator('[data-testid="image-archived-badge"]')).toHaveCount(1, {
        timeout: 12_000,
      });

      // 场景 6：WebDAV 不可变增量同步（验证 PUT /dav/dokeep/media/<hash>.<ext> 且重复同步跳过上传）
      await page.getByTestId('vault-open-settings-btn').click();
      await page.getByTestId('tab-sync').click();

      await page.getByTestId('sync-provider-select').selectOption('webdav');
      await page.getByTestId('sync-webdav-url').fill(webdavUrl);
      await page.getByTestId('sync-webdav-username').fill('demo');
      await page.getByTestId('sync-webdav-password').fill('secret');
      await page.getByTestId('sync-webdav-path').fill('/dokeep/backup.json');

      // 展开自动化与增量策略面板勾选「同时增量同步离线留档图片」
      const mediaToggle = page.getByTestId('sync-webdav-media-toggle');
      if (!(await mediaToggle.isVisible())) {
        await page.getByTestId('sync-automation-toggle').click();
      }
      await mediaToggle.check();
      await page.getByRole('button', { name: '保存同步配置' }).click();
      await page.getByTestId('sync-run-merge-btn').click();

      await expect
        .poll(() => webdavServer.getLogs().putPaths.some((p) => p.includes('/dokeep/media/')), {
          timeout: 10_000,
        })
        .toBe(true);

      const firstLogs = webdavServer.getLogs();
      expect(firstLogs.putPaths.some((p) => p.endsWith('/dokeep/backup.media.json'))).toBe(true);
      const mediaPutCount1 = firstLogs.putPaths.filter((p) => p.includes('/dokeep/media/')).length;
      // 两个不同 URL 的图片字节完全一致，经 SHA-256 内容寻址去重后仅上传 1 份不可变资产
      expect(mediaPutCount1).toBe(1);

      // 重复同步：不可变哈希未变化，跳过媒体文件 PUT
      webdavServer.resetLogs();
      await page.getByTestId('sync-run-merge-btn').click();
      await page.waitForTimeout(600);
      const secondMediaPuts = webdavServer
        .getLogs()
        .putPaths.filter((p) => p.includes('/dokeep/media/')).length;
      expect(secondMediaPuts).toBe(0);

      // 场景 5：空间治理（新文案「扫描清理本地残留」、单帖释放同步不复活、云端未引用清理、同时清空本地+云端）
      await page.locator('[data-testid="settings-media-gov-toggle"]').click();
      await expect(page.getByTestId('settings-media-gc-btn')).toHaveText('扫描清理本地残留');
      await expect(page.locator('[data-testid="media-top-consumer-row"]')).toHaveCount(2);

      // 注入一个未被引用的冗余远端文件，验证「清理云端未引用图片」精准删除它而不误删活跃文件
      const orphanHash = 'e'.repeat(64);
      webdavServer.seedFile(`/dav/dokeep/media/${orphanHash}.webp`, SAMPLE_PNG_BYTES);
      await page.getByTestId('settings-media-prune-remote-btn').click();
      await expect
        .poll(() =>
          webdavServer
            .getLogs()
            .deletePaths.some((p) => p.endsWith(`/dokeep/media/${orphanHash}.webp`)),
        )
        .toBe(true);
      expect(
        webdavServer.getLogs().fileKeys.some((k) => k.endsWith(`/dokeep/media/${orphanHash}.webp`)),
      ).toBe(false);

      // 释放 9001:1 后双向同步，验证不会复活
      await page.locator('[data-testid="media-release-bookmark-9001:1"]').click();
      await expect(page.locator('[data-testid="media-top-consumer-row"]')).toHaveCount(1);
      await page.getByTestId('sync-run-merge-btn').click();
      await page.waitForTimeout(400);
      await expect(page.locator('[data-testid="media-top-consumer-row"]')).toHaveCount(1);

      // 仅清空本地后从 WebDAV 拉回并验证原图 404 下仍以 blob: 渲染
      await page.locator('[data-testid="settings-clear-media-btn"]').click();
      await page.locator('[data-testid="confirm-clear-media-btn"]').click();
      await expect(page.locator('[data-testid="stats-media-card"]')).toContainText('0 张独立图片');

      imgServer.setServe404(true);
      await page.getByTestId('sync-run-merge-btn').click();
      await expect(page.locator('[data-testid="stats-media-card"]')).toContainText('1 张独立图片', {
        timeout: 10_000,
      });

      // 验证勾选「同时清空 WebDAV 云端已同步图片」后本地与云端均清空且再次同步仍保持 0 张
      await page.locator('[data-testid="settings-clear-media-btn"]').click();
      await page.getByTestId('confirm-clear-media-remote-checkbox').check();
      await page.locator('[data-testid="confirm-clear-media-btn"]').click();
      await expect(page.locator('[data-testid="stats-media-card"]')).toContainText('0 张独立图片');
      expect(
        webdavServer.getLogs().fileKeys.filter((k) => k.includes('/dokeep/media/')),
      ).toHaveLength(0);
      expect(
        webdavServer.getLogs().fileKeys.some((k) => k.endsWith('/dokeep/backup.media.json')),
      ).toBe(false);

      // 再次同步仍保持 0 张独立图片
      await page.getByTestId('sync-run-merge-btn').click();
      await page.waitForTimeout(400);
      await expect(page.locator('[data-testid="stats-media-card"]')).toContainText('0 张独立图片');
    } finally {
      await imgServer.close();
      await webdavServer.close();
    }
  });
});
