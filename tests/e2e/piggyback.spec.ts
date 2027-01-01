import type { BrowserContext } from '@playwright/test';
import { expect, test } from './fixtures';

async function enableSync(context: BrowserContext, extensionId: string, origin: string) {
  const vault = await context.newPage();
  await vault.goto(`chrome-extension://${extensionId}/vault.html`);
  await expect(vault.getByTestId('vault-group-toggle')).toBeVisible();
  await vault.evaluate(async (baseOrigin) => {
    const storage = (
      globalThis as unknown as {
        chrome: { storage: { local: { set: (entry: unknown) => Promise<void> } } };
      }
    ).chrome.storage.local;
    await storage.set({
      dokeep_settings_v1: {
        nativeSync: { baseOrigin, username: 'mobile_user', autoSyncEnabled: true },
      },
    });
  }, origin);
  return vault;
}

test('顺风车仅由一个同源页面执行，429 重试后补抓正文并进入冷却', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const origin = mockServer.origin;
  const vault = await enableSync(context, extensionId, origin);
  const calls: string[] = [];
  const owners = new Set<string>();
  let limited = true;
  await context.route(`${origin}/**/*.json*`, async (route) => {
    const req = route.request();
    owners.add(req.frame().url());
    calls.push(`${req.method()} ${new URL(req.url()).pathname}`);
    if (limited && req.url().includes('bookmarks.json')) {
      limited = false;
      await route.fulfill({ status: 429, headers: { 'Retry-After': '0' }, json: {} });
    } else await route.continue();
  });
  const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all([a.goto(`${origin}/t/topic/123456?a`), b.goto(`${origin}/t/topic/123456?b`)]);
  await expect(vault.getByTestId('vault-list-item')).toHaveCount(2, { timeout: 10000 });
  await expect(vault.getByTestId('nav-broken')).toContainText('1');
  expect(owners.size).toBe(1);
  expect(calls).toEqual([
    'GET /site.json',
    'GET /u/mobile_user/bookmarks.json',
    'GET /u/mobile_user/bookmarks.json',
    'GET /posts/910001.json',
    'GET /posts/910404.json',
  ]);
  // 清除短锁，只保留成功同步后的长冷却。
  await vault.evaluate(async () => {
    const storage = (
      globalThis as unknown as {
        chrome: { storage: { local: { remove: (key: string) => Promise<void> } } };
      }
    ).chrome.storage.local;
    await storage.remove('dokeep_piggyback_lock_v1');
  });
  await a.reload();
  await a.waitForTimeout(750);
  expect(calls).toHaveLength(5);
});

test('同源页面离开后不借用新页面发起后续请求', async ({ context, extensionId, mockServer }) => {
  await enableSync(context, extensionId, mockServer.origin);
  const page = await context.newPage();
  const paths: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('.json')) paths.push(new URL(req.url()).pathname);
  });
  await page.route('**/site.json', async (route) => {
    await page.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`, {
      waitUntil: 'domcontentloaded',
    });
    await route.abort().catch(() => undefined);
  });
  await page.goto(`${mockServer.origin}/t/topic/123456`);
  await page.waitForURL('**/t/glimmer-real-topic/556677', {
    waitUntil: 'domcontentloaded',
    timeout: 5000,
  });
  await page.waitForTimeout(750);
  expect(paths).toEqual(['/site.json']);
});

for (const status of [429, 403]) {
  test(`板块接口 ${status} 触发暂停后不继续拉取书签`, async ({
    context,
    extensionId,
    mockServer,
  }) => {
    await enableSync(context, extensionId, mockServer.origin);
    const page = await context.newPage();
    const paths: string[] = [];
    await page.route('**/*.json*', async (route) => {
      paths.push(new URL(route.request().url()).pathname);
      await route.fulfill(
        status === 429
          ? { status, headers: { 'Retry-After': '0' }, json: {} }
          : { status, headers: { 'cf-mitigated': 'challenge' }, json: {} },
      );
    });
    await page.goto(`${mockServer.origin}/t/topic/123456`);
    const expected = status === 429 ? 2 : 1;
    await expect.poll(() => paths.length).toBeGreaterThanOrEqual(expected);
    await page.waitForTimeout(500);
    expect(paths).toEqual(Array(expected).fill('/site.json'));
  });
}

test('自动补抓遇限流时仍保留整页元数据', async ({ context, extensionId, mockServer }) => {
  const origin = mockServer.origin;
  const vault = await enableSync(context, extensionId, origin);
  const page = await context.newPage();
  let attempts = 0;
  await page.route('**/posts/*.json', async (route) => {
    attempts++;
    await route.fulfill({ status: 429, headers: { 'Retry-After': '0' }, json: {} });
  });
  await page.goto(`${origin}/t/topic/123456`);
  await expect.poll(() => attempts, { timeout: 10000 }).toBe(2);
  await expect(vault.getByTestId('vault-list-item')).toHaveCount(2);
  await vault.getByTestId('vault-open-settings-btn').click();
  await vault.getByTestId('tab-import').click();
  await expect(vault.getByTestId('native-import-progress')).toContainText('正文补抓中断');
  await expect(vault.getByTestId('backfill-snapshots-card')).toContainText('2 篇有效收藏');
});
