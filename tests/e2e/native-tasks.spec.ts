import { expect, test } from './fixtures';

test('收藏库里继续首次导入、补抓、分批审核并拉取手机新增', async ({
  context,
  extensionId,
  mockServer,
}, info) => {
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extensionId}/vault.html`);
  const panel = p.getByTestId('vault-native-tasks');
  const sync = panel.getByTestId('vault-quick-native-sync-btn');
  await expect(sync).toHaveText('首次导入');
  await sync.click();
  await p.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
  await p.getByTestId('import-username').fill('mobile_user');
  await p.getByTestId('import-native-full-btn').click();
  await expect(p.getByTestId('native-report')).toContainText('待确认');
  await p.keyboard.press('Escape');
  await expect(sync).toHaveText('继续导入');
  await sync.click();
  await p.getByTestId('import-native-full-btn').click();
  await expect(p.getByTestId('native-import-progress')).toContainText('全量导入核对完成');
  await p.keyboard.press('Escape');
  await expect(panel.locator('time')).toBeVisible();
  await expect(panel).toContainText('待补抓 2');
  await expect(p.getByTestId('reader-excerpt')).toContainText('使用 Caddy');
  await panel.getByTestId('vault-task-backfill').click();
  await expect(panel).toContainText('失效或无权限 1');
  await expect(panel).toContainText('待整理 1');
  await expect(p.getByTestId('reader-excerpt')).toHaveCount(0);
  await panel.getByText('失效或无权限 1').click();
  await expect(p.getByText('失效或无权限 · 1 篇，可单独重试')).toBeVisible();
  await p.keyboard.press('Escape');
  const ai = panel.getByTestId('vault-task-ai');
  await expect(ai).toHaveText('配置 AI');
  await ai.click();
  await p.getByTestId('llm-base-url').fill(`${mockServer.origin}/v1`);
  await p.getByTestId('llm-model').fill('mock-gpt');
  await p.getByTestId('llm-api-key').fill('mock-key');
  await p.getByRole('button', { name: '保存模型与隐私设置' }).click();
  await expect(p.getByTestId('options-notice')).toContainText('配置已安全保存');
  await p.keyboard.press('Escape');
  await expect(ai).toHaveText('AI 整理');
  await ai.click();
  await expect(panel).toContainText('可能计费');
  await panel.screenshot({ path: info.outputPath('tasks.png') });
  expect(mockServer.llmRequests).toHaveLength(0);
  await panel.getByTestId('vault-task-ai-confirm').click();
  const reader = p.getByTestId('vault-reader-pane');
  await expect(reader).toContainText('待审核摘要');
  await expect(reader).not.toContainText('AI 摘要');
  await reader.getByText('直接采纳建议').click();
  await expect(reader).toContainText('AI 摘要');
  await expect(reader).not.toContainText('使用 Caddy');
  await expect(ai).toHaveCount(0);
  mockServer.mobileBookmarks.unshift({
    id: 7004,
    topic_id: 901004,
    bookmarkable_type: 'Post',
    bookmarkable_id: 910004,
    title: '手机端新增条目',
    category_id: 4,
  });
  await sync.click();
  await expect(p.getByTestId('vault-list-item').filter({ hasText: '手机端新增条目' })).toHaveCount(
    1,
  );
  await expect(ai).toBeEnabled();
  await sync.click();
  await expect(sync).toBeEnabled();
  await expect(p.getByTestId('vault-list-item')).toHaveCount(3);
  expect(mockServer.llmRequests).toHaveLength(1);
});

test('跨窗口显示补抓进度，安全停止后可继续补抓', async ({ context, extensionId, mockServer }) => {
  mockServer.mobileBookmarks.splice(
    0,
    mockServer.mobileBookmarks.length,
    ...Array.from({ length: 80 }, (_, i) => ({
      id: i + 1,
      topic_id: 5000 + i,
      title: `批次 ${i}`,
      category_id: 4,
      bookmarkable_type: 'Post',
      bookmarkable_id: 4000 + i,
    })),
  );
  const p = await context.newPage();
  await p.goto(`chrome-extension://${extensionId}/vault.html`);
  const panel = p.getByTestId('vault-native-tasks');
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.getByTestId('tab-import').click();
  await options.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
  await options.getByTestId('import-username').fill('mobile_user');
  await options.getByTestId('import-native-full-btn').click();
  await expect(options.getByTestId('native-report')).toContainText('待确认');
  await options.getByTestId('import-native-full-btn').click();
  await expect(options.getByTestId('native-import-progress')).toContainText('全量导入核对完成');
  await options.getByTestId('backfill-all').click();
  await expect(panel.getByRole('progressbar')).toBeVisible();
  await expect(panel.getByTestId('vault-quick-native-sync-btn')).toBeDisabled();
  await panel.getByTestId('task-pause-btn').click();
  await expect(options.getByTestId('native-import-progress')).toContainText('正文补抓已暂停');
  await panel.getByTestId('vault-task-backfill').click();
  await expect(options.getByTestId('native-import-progress')).toContainText('成功 25 份');
  await expect(panel.getByTestId('vault-quick-native-sync-btn')).toBeEnabled();
  expect(mockServer.llmRequests).toHaveLength(0);
});
