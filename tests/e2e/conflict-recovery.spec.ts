import fs from 'node:fs/promises';
import { stableHash, stableStringify } from '../../src/core/db/merge-meta';
import type { VaultBackupPayload } from '../../src/core/sync/exporter';
import { expect, test } from './fixtures';

function makeBackupFile(payload: VaultBackupPayload, name: string) {
  return {
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(payload, null, 2), 'utf-8'),
  };
}

test('可视化恢复备份冲突：导入冲突 -> 双栏对比 -> 追加/恢复/保留 -> 过期保护 -> 明暗主题与导出兼容', async ({
  context,
  extensionId,
}) => {
  const t0 = 1_760_000_000_000;
  const tA = t0 + 20_000;
  const tB = t0 + 10_000;

  const baseBookmark = {
    id: '96001:1',
    topicId: 96001,
    postNumber: 1,
    url: 'https://linux.do/t/conflict-recovery-demo/96001',
    title: '多端同步冲突可视化恢复实战',
    author: 'sync_tester',
    discourseCategory: '开发调优',
    discourseTags: ['backup'],
    folderId: 'guides',
    tags: ['指南'],
    summary: '用于端到端验证备份合并冲突恢复流程。',
    note: '初始共同批注',
    contentType: 'guide' as const,
    timeliness: 'evergreen' as const,
    extractedLinks: [],
    aiStatus: 'done' as const,
    readStatus: 'unread' as const,
    aliveStatus: 'alive' as const,
    starred: false,
    hasSnapshot: false,
    snapshotSizeBytes: 0,
    createdAt: t0,
    updatedAt: t0,
    fieldTimestamps: {
      note: t0,
      readStatus: t0,
      folderId: t0,
      tags: t0,
      starred: t0,
      deletedAt: t0,
      ai: t0,
      aliveStatus: t0,
      meta: t0,
      remindAt: t0,
    },
    tagMeta: {
      指南: { tag: '指南', addedAt: t0 },
    },
  };

  const deviceABookmark = {
    ...baseBookmark,
    folderId: 'tools',
    readStatus: 'read' as const,
    note: '设备 A 的详细批注',
    tags: ['指南'],
    updatedAt: tA,
    fieldTimestamps: {
      ...baseBookmark.fieldTimestamps,
      note: tA,
      readStatus: tA,
      folderId: tA,
      tags: tA,
    },
    fieldPrevTimestamps: {
      note: t0,
      readStatus: t0,
      folderId: t0,
      tags: t0,
    },
    fieldPrevHashes: {
      note: stableHash(stableStringify(baseBookmark.note)),
      readStatus: stableHash(stableStringify(baseBookmark.readStatus)),
      folderId: stableHash(stableStringify(baseBookmark.folderId)),
      tags: stableHash(stableStringify(baseBookmark.tags)),
    },
    tagMeta: {
      指南: { tag: '指南', addedAt: t0 },
      并发标签: { tag: '并发标签', addedAt: t0, removedAt: tA },
    },
  };

  const deviceBBookmark = {
    ...baseBookmark,
    folderId: 'ai',
    readStatus: 'archived' as const,
    note: '设备 B 的补充批注',
    tags: ['指南', '并发标签'],
    updatedAt: tA,
    fieldTimestamps: {
      ...baseBookmark.fieldTimestamps,
      note: tB,
      readStatus: tB,
      folderId: tB,
      tags: tA,
    },
    fieldPrevTimestamps: {
      note: t0,
      readStatus: t0,
      folderId: t0,
      tags: t0,
    },
    fieldPrevHashes: {
      note: stableHash(stableStringify(baseBookmark.note)),
      readStatus: stableHash(stableStringify(baseBookmark.readStatus)),
      folderId: stableHash(stableStringify(baseBookmark.folderId)),
      tags: stableHash(stableStringify(baseBookmark.tags)),
    },
    tagMeta: {
      指南: { tag: '指南', addedAt: t0 },
      并发标签: { tag: '并发标签', addedAt: tA },
    },
  };

  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`chrome-extension://${extensionId}/options.html#sync`);
  await expect(page.getByTestId('merge-conflict-panel')).toBeVisible();
  await expect(page.getByText('暂无待处理合并冲突')).toBeVisible();

  // 1. 导入设备 A 备份建立本机基线，再导入设备 B 备份制造真实并发冲突
  const fileInput = page.getByTestId('import-json-input');
  await fileInput.setInputFiles(
    makeBackupFile(
      { version: 1, exportedAt: tA, folders: [], bookmarks: [deviceABookmark] },
      'device-a.json',
    ),
  );
  await expect(page.getByText('收藏 1', { exact: true })).toBeVisible();

  await fileInput.setInputFiles(
    makeBackupFile(
      { version: 1, exportedAt: tA + 1000, folders: [], bookmarks: [deviceBBookmark] },
      'device-b.json',
    ),
  );

  // 2. 校验导入冲突提示条、侧栏数字徽标与实体分组卡片
  await expect(page.getByTestId('import-conflict-banner')).toBeVisible();
  await expect(page.getByTestId('tab-badge-sync')).toHaveText('4');
  await page.getByTestId('jump-to-conflicts-btn').click();

  const groupCard = page.getByTestId('conflict-group-bookmark-96001:1');
  await expect(groupCard).toBeVisible();
  await expect(groupCard).toContainText('多端同步冲突可视化恢复实战');
  await expect(groupCard).toContainText('开源工具');
  await expect(groupCard).toContainText('AI 与模型');
  await expect(groupCard).toContainText('已读');
  await expect(groupCard).toContainText('已归档');
  await expect(groupCard).toContainText('设备 A 的详细批注');
  await expect(groupCard).toContainText('设备 B 的补充批注');
  await expect(groupCard).toContainText('+并发标签');

  // 3. 暗色炭灰主题布局无水平溢出
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'charcoal');
  const overflowDark = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflowDark).toBeLessThanOrEqual(2);

  // 4. 逐项处理：标签合并追加、分类恢复为 AI 与模型、阅读状态保留当前
  const tagCard = groupCard.locator('[data-testid^="conflict-item-"]', { hasText: '个人标签' });
  await tagCard.locator('[data-testid^="conflict-append-"]').click();
  await expect(page.getByTestId('tab-badge-sync')).toHaveText('3');

  const folderCard = groupCard.locator('[data-testid^="conflict-item-"]', { hasText: '所属分类' });
  await folderCard.locator('[data-testid^="conflict-restore-"]').click();
  await expect(page.getByTestId('tab-badge-sync')).toHaveText('2');

  const readCard = groupCard.locator('[data-testid^="conflict-item-"]', { hasText: '阅读状态' });
  await readCard.locator('[data-testid^="conflict-keep-"]').click();
  await expect(page.getByTestId('tab-badge-sync')).toHaveText('1');

  // 5. 在大屏收藏库中普通编辑批注，验证过期冲突保护与安全追加
  const vaultPage = await context.newPage();
  await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=96001:1`);
  await expect(vaultPage.getByTestId('reader-article')).toBeVisible();
  await vaultPage.getByTestId('reader-note-toggle').click();
  const noteTextarea = vaultPage.getByTestId('reader-note-input');
  await expect(noteTextarea).toBeVisible();
  await noteTextarea.fill('本机最新手写批注');
  await noteTextarea.blur();
  await vaultPage.waitForTimeout(300);
  await vaultPage.close();

  await page.reload();
  await expect(page.getByTestId('merge-conflict-panel')).toBeVisible();
  const noteCard = page
    .getByTestId('conflict-group-bookmark-96001:1')
    .locator('[data-testid^="conflict-item-"]', { hasText: '个人批注' });
  await expect(noteCard.locator('[data-testid^="conflict-stale-badge-"]')).toBeVisible();
  await expect(noteCard).toContainText('本机最新手写批注');
  await expect(noteCard.locator('[data-testid^="conflict-append-"]')).toBeDisabled();

  // 勾选二次确认后以候选追加，完成最后一条冲突
  await noteCard.locator('[data-testid^="stale-override-confirm-"]').check();
  await expect(noteCard.locator('[data-testid^="conflict-append-"]')).toBeEnabled();
  await noteCard.locator('[data-testid^="conflict-append-"]').click();

  await expect(page.getByTestId('tab-badge-sync')).toHaveCount(0);
  await expect(page.getByText('暂无待处理合并冲突')).toBeVisible();

  // 切换到「已处理」筛选核对 4 条历史
  await page.getByTestId('conflict-filter-status-resolved').click();
  await expect(page.getByTestId('conflict-group-bookmark-96001:1')).toContainText('4 项已处理');

  // 6. 验证浅色主题下布局整洁无溢出
  await page.getByTestId('tab-general').click();
  await page.getByTestId('setting-theme-mode-day').click();
  await page.getByTestId('setting-day-theme-light').click();
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'light');
  await page.getByTestId('tab-sync').click();
  await expect(page.getByTestId('merge-conflict-panel')).toBeVisible();
  const overflowLight = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflowLight).toBeLessThanOrEqual(2);

  // 7. 验证既有 JSON 导出路径完好，且导出数据准确反映全部恢复结果
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('export-json-btn').click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const exported = JSON.parse(await fs.readFile(downloadPath!, 'utf-8')) as VaultBackupPayload;
  const exportedBookmark = exported.bookmarks.find((b) => b.id === '96001:1');
  expect(exportedBookmark).toBeTruthy();
  expect(exportedBookmark!.folderId).toBe('ai');
  expect(exportedBookmark!.readStatus).toBe('read');
  expect(exportedBookmark!.tags).toContain('并发标签');
  expect(exportedBookmark!.note).toContain('本机最新手写批注');
  expect(exportedBookmark!.note).toContain('设备 B 的补充批注');
});
