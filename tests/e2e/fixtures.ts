import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, test as base, chromium } from '@playwright/test';

const EXTENSION_PATH = path.resolve(import.meta.dirname, '../../.output/chrome-mv3');
const TOPIC_HTML = fs.readFileSync(
  path.resolve(import.meta.dirname, '../fixtures/discourse-topic.html'),
  'utf-8',
);
const GLIMMER_TOPIC_HTML = fs.readFileSync(
  path.resolve(import.meta.dirname, '../fixtures/discourse-glimmer-topic.html'),
  'utf-8',
);
const DEMO_PNG_BYTES = fs.readFileSync(
  path.resolve(import.meta.dirname, '../../public/icon/48.png'),
);
const BOOKMARKS_FIXTURES = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/bookmarks-api.json'), 'utf-8'),
) as { page0: unknown; page1: unknown };
const LLM_FIXTURES = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/llm-responses.json'), 'utf-8'),
) as { valid: unknown; newFolderLowConfidence: unknown };

export interface MockMobileBookmark {
  updated_at?: string;
  reminder_at?: string | null;
  hidden?: boolean;
  deleted?: boolean;
  archetype?: string;
  id: number;
  topic_id?: number;
  bookmarkable_type?: string;
  bookmarkable_id?: number;
  linked_post_number?: number;
  title?: string;
  slug?: string;
  name?: string | null;
  category_id?: number;
  tags?: unknown[];
  excerpt?: string;
  pinned?: boolean;
  user?: { username?: string };
  created_at?: string;
}

export interface MockServerHandle {
  cancellationRequests: number[];
  origin: string;
  llmRequests: Array<{ body: string; auth: string | undefined }>;
  account: { status: number; challenge: boolean; requests: number };
  mobileBookmarks: MockMobileBookmark[];
  pagination: { pageSize: number };
  close: () => Promise<void>;
}

async function startMockServer(): Promise<MockServerHandle> {
  const cancellationRequests: number[] = [];
  let mobileAccount = false;
  const llmRequests: Array<{ body: string; auth: string | undefined }> = [];
  const account = { status: 200, challenge: false, requests: 0 };
  const pagination = { pageSize: 100 };
  const mobileBookmarks: MockMobileBookmark[] = [
    {
      id: 7001,
      topic_id: 901001,
      bookmarkable_type: 'Post',
      bookmarkable_id: 910001,
      linked_post_number: 1,
      title: '手机 App 收藏的 Caddy 反代实战',
      slug: 'caddy-mobile-guide',
      name: '回家电脑照着改端口',
      category_id: 4,
      tags: ['caddy', 'nginx'],
      excerpt: '手机端摘要：使用 Caddy 自动签发 HTTPS 证书&hellip;',
      user: { username: 'net_pro' },
      created_at: '2026-12-20T09:00:00.000Z',
    },
    {
      id: 7002,
      topic_id: 901002,
      bookmarkable_type: 'Post',
      bookmarkable_id: 910404,
      linked_post_number: 1,
      title: '已失效的旧活动贴（测试 404 兜底）',
      slug: 'expired-404-post',
      category_id: 11,
      tags: ['羊毛'],
      excerpt: '虽然原帖已删，但摘要依然保留。',
      user: { username: 'old_author' },
      created_at: '2026-12-19T08:00:00.000Z',
    },
    {
      id: 7003,
      bookmarkable_type: 'ChatMessage',
      bookmarkable_id: 999999,
      title: '非帖子聊天消息书签',
    },
  ];

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    // CORS 兜底（允许扩展页面测试请求）
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (reqUrl.pathname.startsWith('/uploads/default/')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(DEMO_PNG_BYTES);
      return;
    }

    if (reqUrl.pathname.startsWith('/t/glimmer-real-topic/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(GLIMMER_TOPIC_HTML);
      return;
    }

    if (reqUrl.pathname.startsWith('/t/topic/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(TOPIC_HTML);
      return;
    }

    if (reqUrl.pathname === '/t/mobile/123') {
      mobileAccount = true;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<html><head><meta name="current-username" content="mobile_user"></head><body>Forum</body></html>',
      );
      return;
    }
    if (reqUrl.pathname === '/session/csrf' && mobileAccount) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ csrf: 'mock-only-0123456789' }));
      return;
    }
    if (req.method === 'DELETE') {
      const id = Number(reqUrl.pathname.match(/^\/bookmarks\/(\d+)\.json$/)?.[1]);
      cancellationRequests.push(id);
      const index = mobileBookmarks.findIndex((item) => item.id === id);
      if (!mobileAccount || index < 0 || req.headers['x-csrf-token'] !== 'mock-only-0123456789') {
        res.writeHead(403);
        res.end();
        return;
      }
      mobileBookmarks.splice(index, 1);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: 'OK' }));
      return;
    }
    if (reqUrl.pathname === '/session/current.json') {
      account.requests++;
      if (account.status !== 200) {
        res.writeHead(account.status, {
          'Content-Type': 'text/html',
          ...(account.challenge ? { 'cf-mitigated': 'challenge' } : {}),
        });
        res.end('<html>unavailable</html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({ current_user: { username: mobileAccount ? 'mobile_user' : 'tester' } }),
      );
      return;
    }

    if (reqUrl.pathname === '/site.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          categories: [
            { id: 4, name: '开发调优' },
            { id: 11, name: '羊毛福利' },
            { id: 99, name: '深海' },
          ],
        }),
      );
      return;
    }

    if (reqUrl.pathname === '/u/tester/bookmarks.json') {
      const page = reqUrl.searchParams.get('page');
      const payload = page === '1' ? BOOKMARKS_FIXTURES.page1 : BOOKMARKS_FIXTURES.page0;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      return;
    }

    if (reqUrl.pathname === '/u/mobile_user/bookmarks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      const { pageSize } = pagination;
      const start = Number(reqUrl.searchParams.get('page') ?? 0) * pageSize;
      res.end(
        JSON.stringify({
          user_bookmark_list: {
            bookmarks: mobileBookmarks.slice(start, start + pageSize),
            more_bookmarks_url:
              start + pageSize < mobileBookmarks.length
                ? `/u/mobile_user/bookmarks?page=${(start + pageSize) / pageSize}`
                : undefined,
          },
        }),
      );
      return;
    }

    if (reqUrl.pathname === '/posts/910404.json') {
      res.writeHead(404);
      res.end();
      return;
    }

    if (/^\/posts\/\d+\.json$/.test(reqUrl.pathname)) {
      const postId = Number(reqUrl.pathname.match(/\/posts\/(\d+)\.json/)?.[1] ?? 1);
      const createdAtByPostId: Record<number, string> = {
        910001: '2026-12-18T10:00:00.000Z',
        910003: '2025-05-01T10:00:00.000Z',
        910004: '2026-06-15T10:00:00.000Z',
      };
      const matchedBookmark = mobileBookmarks.find((b) => b.bookmarkable_id === postId);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          id: postId,
          ...(matchedBookmark?.topic_id ? { topic_id: matchedBookmark.topic_id } : {}),
          post_number: matchedBookmark?.linked_post_number ?? 1,
          created_at: createdAtByPostId[postId] ?? '2026-01-01T00:00:00.000Z',
          cooked: `<h2>补抓完整离线正文 #${postId}</h2><p>这是通过 /posts/${postId}.json 精准抓回的完整正文内容。</p><pre><code class="lang-bash">caddy reload --config Caddyfile</code></pre>`,
        }),
      );
      return;
    }

    if (reqUrl.pathname === '/t/200102.json') {
      res.writeHead(404);
      res.end();
      return;
    }

    if (/^\/t\/(\d+)(?:\/(\d+))?\.json$/.test(reqUrl.pathname)) {
      const m = reqUrl.pathname.match(/^\/t\/(\d+)(?:\/(\d+))?\.json$/);
      const topicId = Number(m?.[1] ?? 1);
      const postNumber = Number(m?.[2] ?? 1);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          id: topicId,
          post_stream: {
            posts: [
              {
                id: topicId * 10 + postNumber,
                post_number: postNumber,
                cooked: `<p>话题 #${topicId} 第 #${postNumber} 楼完整正文快照内容。</p>`,
              },
            ],
          },
        }),
      );
      return;
    }

    if (reqUrl.pathname === '/v1/chat/completions' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', async () => {
        llmRequests.push({ body, auth: req.headers.authorization });
        if (body.includes('restart-test')) await new Promise((resolve) => setTimeout(resolve, 500));
        const isPing = body.includes('"ping"');
        const responseData = isPing
          ? { choices: [{ message: { content: 'OK' } }] }
          : body.includes('免费 GPU')
            ? LLM_FIXTURES.newFolderLowConfidence
            : LLM_FIXTURES.valid;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(responseData));
      });
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    origin: `http://127.0.0.1:${address.port}`,
    llmRequests,
    account,
    mobileBookmarks,
    pagination,
    cancellationRequests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

export function launchExtension(userDataDir: string) {
  return chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-sandbox',
    ],
  });
}

export const test = base.extend<{
  mockServer: MockServerHandle;
  context: BrowserContext;
  extensionId: string;
}>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature requires object destructuring
  mockServer: async ({}, use) => {
    const srv = await startMockServer();
    await use(srv);
    await srv.close();
  },

  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature requires object destructuring
  context: async ({}, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dokeep-e2e-'));
    const context = await launchExtension(userDataDir);
    await use(context);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  },

  extensionId: async ({ context }, use) => {
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    const id = serviceWorker.url().split('/')[2];
    if (!id) throw new Error('无法获取已加载扩展的 Extension ID');
    await use(id);
  },
});

export { expect } from '@playwright/test';
