import { expect, test } from './fixtures';

test('只在确认后取消完整保存的普通原站书签，保留提醒和关闭后的新书签', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const forum = await context.newPage();
  await forum.goto(`${mockServer.origin}/t/mobile/123`);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/vault.html`);
  const byId = (id: string) => page.getByTestId(id);
  await byId('vault-open-settings-btn').click();
  await byId('tab-import').click();
  await page.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
  await byId('detect-discourse-user-btn').click();
  await expect(byId('import-username')).toHaveValue('mobile_user');
  const toggle = byId('native-cleanup-toggle');
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(byId('native-cleanup-confirmation')).toContainText('@mobile_user');
  await byId('native-cleanup-dismiss').click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await byId('native-cleanup-confirm').click();
  await expect(toggle).toBeChecked();
  await byId('import-native-full-btn').click();
  await expect(byId('native-report')).toContainText('待确认');
  await byId('import-native-full-btn').click();
  await expect(byId('native-import-progress')).toContainText('全量导入核对完成');
  expect(mockServer.cancellationRequests).toEqual([]);
  // HTTP Date 的精度是秒，跨过开启时所在的秒后再创建。
  await page.waitForTimeout(1100);
  const stamp = new Date().toISOString();
  const makeBookmark = (id: number) => ({
    id,
    topic_id: 900000 + id,
    bookmarkable_id: 910000 + id,
    bookmarkable_type: 'Post',
    linked_post_number: 2,
    title: `手机增量测试 ${id}`,
    created_at: stamp,
    updated_at: stamp,
    pinned: false,
    hidden: false,
    deleted: false,
    archetype: 'regular',
    name: null,
    reminder_at: null,
  });
  mockServer.mobileBookmarks.unshift(makeBookmark(8011), {
    ...makeBookmark(8012),
    reminder_at: '2099-01-01T00:00:00Z',
  });
  await byId('sync-native-incremental-btn').click();
  await expect(byId('native-import-progress')).toContainText('已取消 1 条', { timeout: 15000 });
  expect(mockServer.cancellationRequests).toEqual([8011]);
  expect(mockServer.mobileBookmarks.some((item) => item.id === 8012)).toBe(true);
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  mockServer.mobileBookmarks.unshift(makeBookmark(8013));
  await byId('sync-native-incremental-btn').click();
  await expect(byId('native-import-progress')).toContainText('新增 1 篇');
  expect(mockServer.cancellationRequests).toEqual([8011]);
});
