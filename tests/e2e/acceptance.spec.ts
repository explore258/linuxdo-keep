import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, launchExtension, test } from './fixtures';

async function seed(page: Page, count: number, floors = 0, baseOrigin = 'https://linux.do') {
  const text =
    '## 本地环境配置\n\n先检查服务端口，再根据日志排查启动失败的原因。\n\n' +
    '这是用于连续阅读测试的代码部署记录。'.repeat(90);
  const compressed = Array.from(gzipSync(text));
  await page.evaluate(
    async ({ count, floors, compressed, length, baseOrigin }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
      const now = Date.now();
      for (let i = 0; i < count; i++) {
        const multi = i < floors;
        const topicId = multi ? 71000 : 71000 + i;
        const postNumber = multi ? i + 2 : 1;
        const id = `${topicId}:${postNumber}`;
        const hasSnapshot = multi && postNumber !== 12;
        const title = multi
          ? 'Linux 服务部署与故障排查：从本地开发到生产环境的完整实践指南'
          : `开源工具使用笔记 ${topicId}`;
        tx.objectStore('bookmarks').put({
          id,
          topicId,
          postNumber,
          title,
          author: `dev${postNumber}`,
          discourseCategory: '开发调优',
          discourseTags: ['Linux'],
          folderId: i === count - 1 ? 'tools' : 'inbox',
          tags: ['Docker', 'Linux', '容器网络与基础设施自动化部署'],
          summary: '记录安装、配置与常见问题的解决方法。',
          note:
            i === (floors ? 35 : count - 1)
              ? 'uniqueneedle'
              : floors && i === floors
                ? 'isolatedarchive'
                : '',
          url: `${baseOrigin}/t/topic/${topicId}/${postNumber}`,
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'skipped',
          aliveStatus: 'alive',
          readStatus: 'read',
          createdAt: now - i,
          updatedAt: now - i,
          hasSnapshot,
          snapshotSizeBytes: hasSnapshot ? compressed.length : 0,
        });
        if (hasSnapshot)
          tx.objectStore('snapshots').put({
            bookmarkId: id,
            compressed: new Uint8Array(compressed),
            rawCharCount: length,
            format: 'md-gzip',
            capturedAt: now,
          });
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    },
    { count, floors, compressed, length: text.length, baseOrigin },
  );
}
test('无主楼的 50 楼连读、缺失快照、锚点、搜索、复制及跨页同步', async ({
  context,
  extensionId,
}, info) => {
  const page = await context.newPage();
  const origin = `chrome-extension://${extensionId}`;
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.goto(`${origin}/vault.html`);
  await expect(page.getByTestId('vault-group-toggle')).toBeVisible();
  await seed(page, 55, 50);
  const start = Date.now();
  await page.reload();
  const sections = page.getByTestId('reader-floor-section');
  await expect(sections).toHaveCount(50);
  await expect(sections.last()).toContainText('本地环境配置');
  console.log('50 floors reload ms', Date.now() - start);
  await expect(sections.first()).toHaveAttribute('data-post-number', '2');
  await expect(sections.nth(10)).toContainText('暂无离线正文');
  if (await page.locator('html.dark').count()) {
    await page.getByRole('button', { name: /^切换为白天模式/ }).click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  }
  await page.screenshot({ path: info.outputPath('light.png') });
  await page.getByRole('button', { name: /^切换为夜间模式/ }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByTestId('reader-floor-toc-btn').click();
  await page.locator('[data-testid="reader-floor-jump-btn"][data-floor-id="71000:37"]').click();
  await expect(sections.nth(35)).toBeInViewport();
  await page.screenshot({ path: info.outputPath('dark.png') });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value;
        },
      },
    });
  });
  await page.getByTestId('reader-more-btn').click();
  await page.getByTestId('reader-copy-md-btn').click();
  const md = await page.locator('body').getAttribute('data-copied');
  expect(md?.match(/原楼链接/g)).toHaveLength(50);
  expect(md).toContain('uniqueneedle');
  expect(md).toContain('暂无离线正文快照');
  const search = page.getByPlaceholder('搜标题、摘要、标签…');
  await search.fill('uniqueneedle');
  await expect(page.getByTestId('vault-list-item')).toHaveCount(1);
  await expect(page.getByTestId('vault-list-item')).toContainText('#37');
  await search.clear();
  await expect(sections).toHaveCount(50);
  const side = await context.newPage();
  await side.setViewportSize({ width: 320, height: 720 });
  await side.goto(`${origin}/sidepanel.html`);
  await expect(side.getByTestId('card-group-floor-badge')).toBeVisible();
  await side.screenshot({ path: info.outputPath('side.png') });
  expect(await side.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await side.getByTestId('sidepanel-group-toggle').click();
  await expect(sections).toHaveCount(0);
  await page.getByTestId('vault-group-toggle').click();
  await expect(side.getByTestId('card-group-floor-badge')).toBeVisible();
  const cards = page.getByTestId('vault-list-item');
  for (const i of [1, 0, 1, 0]) await cards.nth(i).click();
  await expect(sections.last()).toContainText('本地环境配置');
});
test('关闭大屏不打断任务，重启浏览器后恢复未完成队列', async ({ mockServer }, info) => {
  test.setTimeout(60000);
  const profile = info.outputPath('profile');
  let ctx = await launchExtension(profile);
  try {
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
    const url = new URL('/vault.html', sw.url()).href;
    const page = await ctx.newPage();
    await page.goto(url);
    await expect(page.getByTestId('vault-group-toggle')).toBeVisible();
    await seed(page, 11);
    await sw.evaluate(async (baseUrl) => {
      const storage = (
        globalThis as unknown as {
          chrome: { storage: { local: { set: (v: unknown) => Promise<void> } } };
        }
      ).chrome.storage.local;
      await storage.set({
        dokeep_settings_v1: { llm: { baseUrl, model: 'restart-test', apiKey: '', concurrency: 1 } },
      });
    }, `${mockServer.origin}/v1`);
    await page.reload();
    await page.locator('aside').getByRole('button', { name: '待整理' }).click();
    await page.getByTestId('vault-inbox-batch-ai').click();
    await expect(page.getByTestId('ai-queue-progress-bar')).toBeVisible();
    await expect(page.getByTestId('inbox-batch-ai-bar')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('progress.png') });
    await page.close();
    const count = mockServer.llmRequests.length;
    await expect.poll(() => mockServer.llmRequests.length).toBeGreaterThan(count);
    expect(mockServer.llmRequests.length).toBeLessThan(10);
    await ctx.close();
    ctx = await launchExtension(profile);
    const restored = await ctx.newPage();
    await restored.goto(url);
    await expect(restored.getByTestId('nav-review')).toContainText('10', { timeout: 25000 });
    await expect(restored.getByTestId('ai-queue-progress-bar')).toHaveCount(0);
    console.log('10 jobs, requests including interrupted request', mockServer.llmRequests.length);
  } finally {
    await ctx.close();
  }
});
test('全文索引覆盖第二批快照，开关与回收站不串结果', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/vault.html`);
  await expect(page.getByTestId('vault-group-toggle')).toBeVisible();
  await seed(page, 42, 40);
  await page.reload();
  const search = page.getByPlaceholder('搜标题、摘要、标签…');
  const toggle = page.getByTitle('按需解压快照参与全文检索');
  const cards = page.getByTestId('vault-list-item');
  await expect(cards).toHaveCount(3);
  await search.fill('连续阅读测试');
  await expect(cards).toHaveCount(0);
  await toggle.click();
  await expect(page.getByTestId('vault-group-floor-badge')).toHaveText('39楼');
  await toggle.click();
  await expect(cards).toHaveCount(0);
  await search.clear();
  await expect(cards).toHaveCount(3);
  await page.locator('[data-topic-id="71040"]').hover();
  await page.locator('[data-topic-id="71040"]').getByTestId('vault-item-delete-btn').click();
  await expect(page.getByTestId('nav-trash')).toContainText('1', { timeout: 8000 });
  await page.getByTestId('nav-trash').click();
  await search.fill('isolatedarchive');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('71040');
  await page.getByTestId('nav-all').click();
  await search.fill('isolatedarchive');
  await expect(cards).toHaveCount(0);
});

if (process.env.DOKEEP_BENCH === '1') {
  for (const size of [100, 1000, 5000, 10000]) {
    test(`收藏库基准 ${size}`, async ({ context, extensionId }) => {
      test.setTimeout(90000);
      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/vault.html`);
      await expect(page.getByTestId('vault-group-toggle')).toBeVisible();
      await seed(page, size);
      const session = await context.newCDPSession(page);
      const cards = page.getByTestId('vault-list-item');
      const last = String(71000 + size - 1);
      const start = Date.now();
      await page.reload();
      await expect(cards.first()).toHaveAttribute('data-topic-id', '71000', { timeout: 30000 });
      const reloadMs = Date.now() - start;
      const heap = await session.send('Runtime.getHeapUsage');
      const scroll = await cards.first().evaluate(async (el) => {
        let parent = el.parentElement;
        while (parent && !['auto', 'scroll'].includes(getComputedStyle(parent).overflowY))
          parent = parent.parentElement;
        if (!parent) throw Error('no scroller');
        const dt: number[] = [];
        let t = performance.now();
        for (let n = 0; n < 30; n++) {
          parent.scrollTop += 120;
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          dt.push(now - t);
          t = now;
        }
        parent.scrollTop = 0;
        return Math.round(dt.sort((a, b) => a - b)[28] ?? 0);
      });
      const search = page.getByPlaceholder('搜标题、摘要、标签…');
      const t = Date.now();
      await search.fill('uniqueneedle');
      await expect(cards.first()).toHaveAttribute('data-topic-id', last, { timeout: 20000 });
      const searchMs = Date.now() - t;
      await search.clear();
      await expect(cards.first()).toHaveAttribute('data-topic-id', '71000', { timeout: 20000 });
      const f = Date.now();
      await page.locator('aside').getByRole('button', { name: '开源工具' }).click();
      await expect(cards.first()).toHaveAttribute('data-topic-id', last, { timeout: 20000 });
      console.log(
        'BENCH',
        JSON.stringify({
          size,
          reloadMs,
          searchMs,
          folderMs: Date.now() - f,
          heapMiB: Math.round(heap.usedSize / 1048576),
          scrollFrameP95Ms: scroll,
        }),
      );
    });
  }
}

test('精简布局在笔记本与 380px 侧栏完整显示，并保持阅读标题齐平', async ({
  context,
  extensionId,
  mockServer,
}, info) => {
  const origin = `chrome-extension://${extensionId}`;
  const vault = await context.newPage();
  await vault.setViewportSize({ width: 1280, height: 720 });
  await vault.goto(`${origin}/vault.html`);
  await expect(vault.getByTestId('nav-all')).toBeVisible();
  await seed(vault, 10, 2, mockServer.origin);
  for (const name of ['生活日常', '数字基建与出海']) {
    await vault.getByRole('button', { name: '新建分类' }).click();
    const folderName = vault.getByPlaceholder('新分类名…');
    await folderName.fill(name);
    await folderName.press('Enter');
    await expect(folderName).toHaveCount(0);
  }
  await vault.reload();

  const folders = vault.getByTestId(/^sidebar-folder-row-/);
  await expect(folders).toHaveCount(8);
  for (const folder of await folders.all()) await expect(folder).toBeInViewport({ ratio: 1 });

  const title = vault.getByTestId('reader-article').getByRole('heading', { level: 1 });
  await expect(title).toContainText('Linux 服务部署');
  const noteButton = await vault.getByTestId('reader-note-toggle').boundingBox();
  const updateButton = await vault.getByTestId('reader-update-snapshot-btn').boundingBox();
  expect(noteButton!.x + noteButton!.width).toBeLessThan(updateButton!.x);
  const multiY = (await title.boundingBox())!.y;
  await vault.screenshot({ path: info.outputPath('vault-laptop.png'), animations: 'disabled' });
  await vault.getByTestId('vault-list-item').nth(1).getByRole('button').first().click();
  await expect(title).toContainText('开源工具使用笔记');
  expect((await title.boundingBox())!.y).toBe(multiY);

  const side = await context.newPage();
  await side.setViewportSize({ width: 380, height: 720 });
  await side.goto(`${origin}/sidepanel.html`);
  const rows = [
    side.getByTestId('sidepanel-search-row'),
    side.getByTestId('sidepanel-folder-strip'),
    side.getByTestId('sidepanel-filter-row'),
  ];
  let bottom = 0;
  for (const row of rows) {
    await expect(row).toBeInViewport({ ratio: 1 });
    const bounds = (await row.boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(bottom);
    bottom = bounds.y + bounds.height;
  }
  expect(bottom).toBeLessThanOrEqual(105);
  const cards = side.getByTestId('bookmark-card');
  await expect(cards.nth(4)).toBeInViewport({ ratio: 1 });
  const visibleCards = await cards.evaluateAll((items) =>
    items.slice(0, 5).map((item) => {
      const rect = item.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }),
  );
  for (const [i, rect] of visibleCards.entries()) {
    if (i > 0) expect(rect.top).toBeGreaterThanOrEqual(visibleCards[i - 1]!.bottom);
  }
  await side.screenshot({ path: info.outputPath('sidepanel-380.png'), animations: 'disabled' });
  const card = cards.first();
  const tagList = card.getByTestId('card-tag-list');
  await expect(tagList.getByText('#Docker', { exact: true })).toBeVisible();
  await expect(tagList.getByText('#Linux', { exact: true })).toBeVisible();
  await expect(tagList.getByText('+1', { exact: true })).toBeVisible();

  for (const [page, surfaceCards, timeId, actionId, floorId] of [
    [
      vault,
      vault.getByTestId('vault-list-item'),
      'vault-item-time',
      'vault-item-star-btn',
      'vault-group-floor-badge',
    ],
    [side, cards, 'card-time', 'card-star-btn', 'card-group-floor-badge'],
  ] as const) {
    const grouped = surfaceCards.first();
    const title = grouped.locator(
      '.dokeep-card-title.line-clamp-2, .dokeep-card-title .line-clamp-2',
    );
    const singleTitle = surfaceCards
      .nth(1)
      .locator('.dokeep-card-title.line-clamp-2, .dokeep-card-title .line-clamp-2');
    const time = grouped.getByTestId(timeId).locator('..');
    const actions = grouped.getByTestId(actionId).locator('..');
    const floor = grouped.getByTestId(floorId);
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(time).toHaveCSS('opacity', '1');
    await expect(actions).toHaveCSS('opacity', '0');
    const titleBox = (await title.boundingBox())!;
    const singleTitleBox = (await singleTitle.boundingBox())!;
    const cardBox = (await grouped.boundingBox())!;
    const tagBox = await grouped.getByTestId('card-tag-list').boundingBox();
    expect(titleBox.x).toBe(singleTitleBox.x);
    expect(titleBox.width).toBe(singleTitleBox.width);
    expect((await floor.boundingBox())!.y).toBeGreaterThan(titleBox.y + titleBox.height);
    await grouped.hover();
    await expect(time).toHaveCSS('opacity', '0');
    await expect(actions).toHaveCSS('opacity', '1');
    expect(await title.boundingBox()).toEqual(titleBox);
    expect(await grouped.boundingBox()).toEqual(cardBox);
    expect(await grouped.getByTestId('card-tag-list').boundingBox()).toEqual(tagBox);
    await page.mouse.move(0, 0);
    await expect(time).toHaveCSS('opacity', '1');
    await grouped.getByRole('button').first().focus();
    await expect(actions).toHaveCSS('opacity', '1');
    expect(await title.boundingBox()).toEqual(titleBox);
  }
  await card.click({ position: { x: 12, y: 42 } });
  const floors = side.getByTestId('snapshot-viewer-floor-section');
  await expect(floors).toHaveCount(2);
  await expect(side.getByTestId('snapshot-viewer-saved-at')).toHaveText(/^收藏于 /);
  await expect(floors.first().getByRole('link', { name: /打开原楼/ })).toHaveAttribute(
    'href',
    /71000\/2$/,
  );
  await floors
    .first()
    .getByRole('button', { name: /更新.*快照/ })
    .click();
  await expect(side.getByTestId('snapshot-update-dialog')).toBeVisible();
  await side.keyboard.press('Escape');
  await expect(side.getByTestId('snapshot-update-dialog')).toHaveCount(0);
});
