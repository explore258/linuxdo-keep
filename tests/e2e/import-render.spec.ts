import { expect, test } from './fixtures';

test('473 条书签中混有对象标签，确认导入、重开收藏库和侧栏均正常', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const errors: string[] = [];
  const open = async (view: string) => {
    const p = await context.newPage();
    p.on('pageerror', (err) => errors.push(`${view}: ${err.message}`));
    p.on('crash', () => errors.push(`${view}: renderer crash`));
    await p.goto(`chrome-extension://${extensionId}/${view}.html`);
    return p;
  };
  mockServer.pagination.pageSize = 20;
  mockServer.mobileBookmarks.splice(
    0,
    mockServer.mobileBookmarks.length,
    ...Array.from({ length: 473 }, (_, i) => ({
      id: i + 1,
      topic_id: 90000 + i,
      title: `导入 ${i}`,
      category_id: 4,
      tags: i === 0 ? [{ id: 78, name: 'Docker', slug: 'docker' }, 'Linux', null] : ['其他'],
      created_at: new Date(Date.UTC(2026, 11, 29) - 1000 * i).toISOString(),
    })),
  );
  const page = await open('vault');
  const sidebar = await open('sidepanel');
  await page.getByTestId('vault-open-settings-btn').click();
  await page.getByTestId('tab-import').click();
  await page.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
  await page.getByTestId('import-username').fill('mobile_user');
  await page.getByTestId('import-native-full-btn').click();
  await expect(page.getByTestId('native-report')).toContainText('待确认');
  await page.getByTestId('import-native-full-btn').click();
  const options = await open('options');
  await options.getByTestId('tab-import').click();
  await expect(options.getByTestId('native-import-progress')).toContainText(
    '全量导入核对完成，新增 473 篇',
    { timeout: 15000 },
  );
  await expect(options.getByTestId('native-report')).toContainText(/已写入核对\s*24\s*页/);
  await expect(options.getByTestId('backfill-snapshots-card')).toContainText(/473\s*篇有效收藏/);
  await expect
    .poll(
      async () =>
        errors.length > 0 || (await sidebar.getByTestId('bookmark-card').first().isVisible()),
    )
    .toBe(true);
  expect(errors).toEqual([]);
  await expect(page.getByTestId('native-import-progress')).toContainText('已完成');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('vault-list-item').first()).toContainText('导入 0');
  await expect(sidebar.getByTestId('bookmark-card').first()).toContainText('Docker');
  // 模拟升级前已经写入到 IndexedDB 的标签，验证不需要重导。
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('dokeep_db');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction('bookmarks', 'readwrite');
    const rows = tx.objectStore('bookmarks');
    const request = rows.get('90000:1');
    request.onsuccess = () =>
      rows.put({
        ...request.result,
        discourseTags: [{ name: '旧标签' }, null, { slug: 'old-slug' }],
        excerpt: undefined,
        summary: '旧版正文预览',
        note: '保留批注',
        starred: true,
      });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await sidebar.reload();
  await expect(page.getByTestId('vault-list-item').first()).toContainText('导入 0');
  await expect(sidebar.getByTestId('bookmark-card').first()).toContainText('旧标签');
  await expect(sidebar.getByTestId('bookmark-card').first()).toContainText('old-slug');
  await expect(page.getByTestId('reader-excerpt')).toContainText('旧版正文预览');
  await expect(page.getByTestId('reader-star-btn')).toHaveAttribute('data-starred', 'true');
  await expect(page.getByTestId('reader-meta-toggle')).toContainText('保留批注');
  await page.getByTestId('reader-meta-toggle').click();
  await expect(page.getByTestId('reader-note-preview')).toContainText('保留批注');
  await sidebar
    .getByTestId('bookmark-card')
    .first()
    .getByTestId('discourse-fallback-tag')
    .filter({ hasText: 'old-slug' })
    .click();
  await expect(sidebar.getByTestId('bookmark-card')).toHaveCount(1);
  await expect(sidebar.getByTestId('bookmark-card').first()).toContainText('导入 0');
  expect(errors).toEqual([]);
});
