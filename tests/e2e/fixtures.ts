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

export interface MockServerHandle {
  origin: string;
  llmRequests: Array<{ body: string; auth: string | undefined }>;
  close: () => Promise<void>;
}

async function startMockServer(): Promise<MockServerHandle> {
  const llmRequests: Array<{ body: string; auth: string | undefined }> = [];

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

    if (reqUrl.pathname === '/u/tester/bookmarks.json') {
      const page = reqUrl.searchParams.get('page');
      const payload = page === '1' ? BOOKMARKS_FIXTURES.page1 : BOOKMARKS_FIXTURES.page0;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      return;
    }

    if (reqUrl.pathname === '/t/200102.json') {
      res.writeHead(404);
      res.end();
      return;
    }

    if (/^\/t\/\d+\.json$/.test(reqUrl.pathname)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 1 }));
      return;
    }

    if (reqUrl.pathname === '/v1/chat/completions' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        llmRequests.push({ body, auth: req.headers.authorization });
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
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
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
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--no-sandbox',
      ],
    });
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
