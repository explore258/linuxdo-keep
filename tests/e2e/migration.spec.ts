import { expect, launchExtension, test } from './fixtures';

for (const count of process.env.DOKEEP_BENCH ? [100, 1000, 5000, 10000] : [100]) {
  test(`三阶段迁移 ${count} 条，确认前不写入、重启续扫、回查新增`, async ({ mockServer }, info) => {
    test.setTimeout(240000);
    mockServer.mobileBookmarks.splice(
      0,
      mockServer.mobileBookmarks.length,
      ...Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        topic_id: i + 11,
        title: `收藏 ${i}`,
        category_id: 4,
      })),
    );
    const profile = info.outputPath('profile');
    let ctx = await launchExtension(profile);
    const open = async () => {
      const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
      const page = await ctx.newPage();
      await page.goto(new URL('/vault.html', sw.url()).href);
      await page.getByTestId('vault-open-settings-btn').click();
      await page.getByTestId('tab-import').click();
      return page;
    };
    try {
      let page = await open();
      await page.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
      await page.getByTestId('import-username').fill('mobile_user');
      await page.getByTestId('import-native-full-btn').click();
      for (let idx = 5000; idx < count; idx += 5000) {
        await expect(page.getByTestId('native-import-progress')).toContainText('尚有下一页', {
          timeout: 30000,
        });
        await ctx.close();
        ctx = await launchExtension(profile);
        page = await open();
        await expect(page.getByTestId('import-native-full-btn')).toContainText('继续扫描');
        await page.getByTestId('import-native-full-btn').click();
      }
      await expect(page.getByTestId('native-report')).toContainText('待确认', { timeout: 30000 });
      await expect(page.getByTestId('native-report')).toContainText(String(count));
      await expect(page.getByTestId('backfill-snapshots-card')).toHaveCount(0);
      mockServer.mobileBookmarks.unshift({ id: 20000, topic_id: 20000, title: '扫描期间新增' });
      await page.getByTestId('import-native-full-btn').click();
      await expect(page.getByTestId('native-import-progress')).toContainText('全量导入核对完成', {
        timeout: 160000,
      });
      await expect(page.getByTestId('backfill-snapshots-card')).toContainText(
        `${count + 1} 篇有效收藏`,
      );
      await expect(page.getByTestId('nav-unread')).toContainText('1');
      expect(mockServer.llmRequests.length).toBe(0);
    } finally {
      await ctx.close();
    }
  });
}

test('连续补抓重启恢复，不自动送入模型', async ({ mockServer }, info) => {
  test.setTimeout(60000);
  mockServer.mobileBookmarks.splice(
    0,
    mockServer.mobileBookmarks.length,
    ...Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      topic_id: 8000 + i,
      title: `补抓 ${i}`,
      bookmarkable_type: 'Post',
      bookmarkable_id: i + 9000,
      category_id: 4,
    })),
  );
  const profile = info.outputPath('restore');
  let ctx = await launchExtension(profile);
  const open = async () => {
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
    const page = await ctx.newPage();
    await page.goto(new URL('/vault.html', sw.url()).href);
    await page.getByTestId('vault-open-settings-btn').click();
    await page.getByTestId('tab-import').click();
    return page;
  };
  try {
    const page = await open();
    await page.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
    await page.getByTestId('import-username').fill('mobile_user');
    await page.getByTestId('import-native-full-btn').click();
    await expect(page.getByTestId('native-report')).toContainText('待确认');
    await page.getByTestId('import-native-full-btn').click();
    await expect(page.getByTestId('native-import-progress')).toContainText('全量导入核对完成');
    await page.getByTestId('backfill-all').click();
    await expect(page.getByTestId('native-import-progress')).toContainText('正文补抓 ');
    await expect(page.getByTestId('backfill-snapshots-card')).toBeVisible();
    await ctx.close();
    ctx = await launchExtension(profile);
    const restored = await open();
    await expect(restored.getByTestId('native-import-progress')).toContainText('剩余 0 篇', {
      timeout: 20000,
    });
    await expect(restored.getByTestId('backfill-snapshots-card')).toHaveCount(0);
    await expect(restored.getByText('提交 10 篇审核')).toBeVisible();
    expect(mockServer.llmRequests).toHaveLength(0);
  } finally {
    await ctx.close();
  }
});
