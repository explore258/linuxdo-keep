import type { BrowserContext, Page } from '@playwright/test';
import { expect, type MockServerHandle, test } from './fixtures';

async function prepare(context: BrowserContext, extensionId: string, server: MockServerHandle) {
  server.mobileBookmarks.splice(
    0,
    server.mobileBookmarks.length,
    ...[2, 1].map((n) => ({
      id: n,
      topic_id: 123456,
      linked_post_number: n,
      bookmarkable_type: 'Post',
      bookmarkable_id: 910000 + n,
      category_id: 4,
      title: '补抓验证测试',
      created_at: `2026-12-0${n}T12:00:00.000Z`,
    })),
  );
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extensionId}/vault.html`);
  await p.getByTestId('vault-quick-native-sync-btn').click();
  await p.getByLabel('Linux.do 站点地址').fill(server.origin);
  await p.getByTestId('import-username').fill('mobile_user');
  await p.getByTestId('import-native-full-btn').click();
  await expect(p.getByTestId('native-report')).toContainText('待确认');
  await p.getByTestId('import-native-full-btn').click();
  await expect(p.getByTestId('native-import-progress')).toContainText('全量导入核对完成');
  await p.keyboard.press('Escape');
  const forum = await context.newPage();
  await forum.goto(`${server.origin}/t/topic/123456`);
  await signIn(forum);
  const panel = p.getByTestId('vault-native-tasks');
  const start = panel.getByTestId('vault-task-backfill');
  await expect(panel).toContainText('待补抓 2');
  return { p, forum, panel, start };
}

async function signIn(page: Page) {
  await page.evaluate(() =>
    document.head.insertAdjacentHTML(
      'beforeend',
      '<meta name="current-username" content="mobile_user">',
    ),
  );
  await expect(page.locator('[data-dokeep-save-btn]').first()).toBeVisible();
}

test('旧版 403 暂停记录可直接恢复，无需再发正文请求', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const { p, forum, panel } = await prepare(context, extensionId, mockServer);
  let calls = 0;
  forum.on('request', (req) => {
    if (req.url().includes('/posts/')) calls++;
  });
  await p.evaluate(async () => {
    const storage = (
      globalThis as unknown as {
        chrome: { storage: { local: { set: (entry: unknown) => Promise<void> } } };
      }
    ).chrome.storage.local;
    await storage.set({
      dokeep_native_import_progress_v1: {
        running: false,
        mode: 'backfill',
        phase: 'paused',
        message:
          '正文补抓已暂停，成功 0 份，失效/无权限 0 篇，剩余 309 篇 · 123456:2 · 正文补抓（HTTP 403）：站点要求验证，请先在论坛完成验证，任务已停止。',
      },
    });
  });
  await expect(panel.getByRole('link')).toHaveAttribute(
    'href',
    `${mockServer.origin}/t/topic/123456/2`,
  );
  await panel.getByText('保存已打开的楼层').click();
  await expect(panel).toContainText('待补抓 1');
  await expect(p.getByTestId('vault-reader-pane')).toContainText('补充一个避坑点');
  expect(calls).toBe(0);
});

test('验证页立即停手，打开原帖后可离线保存指定回复，随后仅补抓剩余主楼', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const { p, forum, panel, start } = await prepare(context, extensionId, mockServer);
  const paths: string[] = [];
  await context.route('**/posts/*.json', async (route) => {
    paths.push(new URL(route.request().url()).pathname);
    if (paths.length === 1)
      await route.fulfill({
        status: 403,
        contentType: 'text/html',
        headers: { 'cf-mitigated': 'challenge' },
        body: '<title>Just a moment...</title>',
      });
    else await route.continue();
  });
  await start.click();
  await expect(panel).toContainText('HTTP 403');
  await expect(panel).toContainText('同账号论坛页');
  await expect(panel).toContainText('待补抓 2');
  await expect(p.getByTestId('nav-broken')).toContainText('0');
  expect(paths).toEqual(['/posts/910002.json']);
  await forum.evaluate(() => document.getElementById('post_2')?.remove());
  await panel.getByText('保存已打开的楼层').click();
  await expect(panel).toContainText('未找到已加载的目标楼层');
  await expect(panel).toContainText('待补抓 2');
  const opened = context.waitForEvent('page');
  await panel.getByRole('link', { name: /打开原帖/ }).click();
  const topic = await opened;
  await topic.waitForURL('**/t/topic/123456/2');
  await signIn(topic);
  await panel.getByText('保存已打开的楼层').click();
  await expect(panel).toContainText('待补抓 1');
  await expect(p.getByTestId('vault-reader-pane')).toContainText('补充一个避坑点');
  expect(paths).toEqual(['/posts/910002.json']);
  await start.click();
  await expect(start).toHaveCount(0);
  await expect(p.getByTestId('vault-reader-pane')).toContainText('补抓完整离线正文 #910001');
  expect(paths).toEqual(['/posts/910002.json', '/posts/910001.json']);
  expect(mockServer.llmRequests).toHaveLength(0);
});

test('重试只请求一篇，账号变化时停止，保留尚未保存的书签', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const { p, forum, panel, start } = await prepare(context, extensionId, mockServer);
  let calls = 0;
  await forum.route('**/posts/*.json', async (route) => {
    calls++;
    if (calls === 1) await route.fulfill({ status: 403, body: 'Forbidden' });
    else await route.continue();
  });
  await start.click();
  await expect(panel).toContainText('访问被拒绝');
  await expect(panel).toContainText('待补抓 2');
  await panel.getByText('仅重试这篇').click();
  await expect(panel).toContainText('待补抓 1');
  await forum.evaluate(() =>
    document.querySelector('meta[name="current-username"]')?.setAttribute('content', 'other_user'),
  );
  await start.click();
  await expect(panel).toContainText('账号不一致');
  await expect(panel).toContainText('待补抓 1');
  await expect(p.getByTestId('nav-broken')).toContainText('0');
  expect(calls).toBe(2);
});

test('补抓途中刷新论坛页，不切换到新文档或后台重发', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const { forum, panel, start } = await prepare(context, extensionId, mockServer);
  let calls = 0;
  await forum.route('**/posts/*.json', async (route) => {
    calls++;
    await forum.reload();
    await route.abort().catch(() => undefined);
  });
  await start.click();
  await expect(panel).toContainText('页面或账号已变化');
  await forum.unrouteAll({ behavior: 'wait' });
  await expect(panel).toContainText('待补抓 2');
  expect(calls).toBe(1);
});
