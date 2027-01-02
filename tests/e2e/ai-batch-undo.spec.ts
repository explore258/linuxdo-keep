import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

async function seedReviewUndoDb(page: Page) {
  const pack = (md: string) => ({
    compressed: Array.from(gzipSync(md)),
    rawLen: md.length,
  });

  const snaps = {
    a: pack('## 帖子 A\n\n待审核测试正文 A。'),
    b: pack('## 帖子 B\n\n待审核测试正文 B。'),
    c: pack('## 帖子 C\n\n待审核测试正文 C（建议新建目录）。'),
  };

  await page.evaluate(
    async ({ snaps }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(
        ['bookmarks', 'snapshots', 'folders', 'aiReviewBatches'],
        'readwrite',
      );
      tx.objectStore('bookmarks').clear();
      tx.objectStore('snapshots').clear();
      tx.objectStore('aiReviewBatches').clear();

      const now = Date.now() - 10_000;
      const defs = [
        {
          id: '910:1',
          topicId: 910,
          postNumber: 1,
          title: 'A：批量撤销测试主楼（后续将手工改分类与批注）',
          folderName: '教程攻略',
          isNewFolder: false,
          tags: ['AI标签A'],
          existingTags: ['旧标签A'],
          snap: snaps.a,
        },
        {
          id: '911:1',
          topicId: 911,
          postNumber: 1,
          title: 'B：批量撤销测试未改动条目',
          folderName: '开源工具',
          isNewFolder: false,
          tags: ['AI标签B'],
          existingTags: ['旧标签B'],
          snap: snaps.b,
        },
        {
          id: '912:1',
          topicId: 912,
          postNumber: 1,
          title: 'C：建议新建专属目录条目',
          folderName: 'AI新建测试目录',
          isNewFolder: true,
          tags: ['AI标签C'],
          existingTags: ['旧标签C'],
          snap: snaps.c,
        },
      ];

      for (const [idx, item] of defs.entries()) {
        const ts = now + idx * 100;
        tx.objectStore('bookmarks').put({
          id: item.id,
          topicId: item.topicId,
          postNumber: item.postNumber,
          url: `https://linux.do/t/topic/${item.topicId}/${item.postNumber}`,
          title: item.title,
          author: `author_${idx}`,
          discourseCategory: '开发调优',
          discourseTags: ['linuxdo'],
          folderId: 'inbox',
          tags: item.existingTags,
          summary: '',
          note: '',
          contentType: 'other',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'review',
          aiSuggestion: {
            folderName: item.folderName,
            isNewFolder: item.isNewFolder,
            tags: item.tags,
            summary: `AI 摘要：${item.title}`,
            contentType: 'guide',
            timeliness: 'evergreen',
            extractedLinks: [],
            confidence: 0.9,
          },
          readStatus: 'unread',
          aliveStatus: 'alive',
          hasSnapshot: true,
          snapshotSizeBytes: item.snap.compressed.length,
          createdAt: ts,
          updatedAt: ts,
          fieldTimestamps: {
            folderId: ts,
            tags: ts,
            ai: ts,
            note: ts,
          },
        });
        tx.objectStore('snapshots').put({
          bookmarkId: item.id,
          format: 'md-gzip',
          compressed: new Uint8Array(item.snap.compressed),
          rawCharCount: item.snap.rawLen,
          capturedAt: ts,
        });
      }

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { snaps },
  );
}

test('三栏待审核批量采纳（含新建分类）-> 手工修改 1 条分类与批注 -> 撤销本批精准回退并清理空新目录', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`chrome-extension://${extensionId}/vault.html`);
  await expect(page.getByTestId('nav-review')).toBeVisible();

  await seedReviewUndoDb(page);
  await page.reload();
  await page.getByTestId('nav-review').click();
  await expect(page.getByTestId('review-batch-bar')).toBeVisible();
  await expect(page.getByTestId('review-new-folders-preview')).toContainText('AI新建测试目录');

  // 1. 一键全部采纳 3 条（含新建分类 AI新建测试目录）
  await page.getByTestId('vault-review-approve-all').click();
  await expect(page.getByTestId('review-workspace-complete')).toBeVisible();
  await expect(page.getByTestId('ai-review-undo-bar').first()).toBeVisible();
  await expect(page.getByTestId('ai-review-undo-bar').first()).toContainText('最近批量采纳 3 条');

  // 2. 验证新目录已创建，并手工修改 910:1 的分类（改到 resources）与个人批注
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('dokeep_db');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['bookmarks'], 'readwrite');
    const store = tx.objectStore('bookmarks');
    const rec = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const req = store.get('910:1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const nextTs = Math.max(Date.now() + 20, Number(rec.updatedAt ?? 0) + 20);
    const ft = { ...(rec.fieldTimestamps as Record<string, number> | undefined) };
    ft.folderId = nextTs;
    ft.note = nextTs;
    store.put({
      ...rec,
      folderId: 'resources',
      note: 'E2E 手工编辑批注',
      updatedAt: nextTs,
      fieldTimestamps: ft,
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });

  // 3. 在待审核视图点击「撤销本批」-> 二次确认 -> 执行精准撤销
  const undoBar = page.getByTestId('ai-review-undo-bar').first();
  await undoBar.getByTestId('ai-review-undo-trigger').click();
  await expect(undoBar.getByTestId('ai-review-undo-confirm-panel')).toBeVisible();
  await undoBar.getByTestId('ai-review-undo-confirm').click();

  // 4. 验证撤销结果提示与数据库精确状态
  await expect(page.getByTestId('ai-review-undo-result').first()).toContainText('已撤销本批 3 条');
  await expect(page.getByTestId('ai-review-undo-result').first()).toContainText(
    '清理空新建目录 1 个',
  );

  const snapshot = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('dokeep_db');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['bookmarks', 'folders'], 'readonly');
    const getAll = <T>(storeName: string) =>
      new Promise<T[]>((resolve, reject) => {
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result as T[]);
        req.onerror = () => reject(req.error);
      });
    const [bookmarks, folders] = await Promise.all([
      getAll<Record<string, unknown>>('bookmarks'),
      getAll<Record<string, unknown>>('folders'),
    ]);
    db.close();
    return { bookmarks, folders };
  });

  const byId = new Map(snapshot.bookmarks.map((b) => [String(b.id), b]));
  const bA = byId.get('910:1')!;
  const bB = byId.get('911:1')!;
  const bC = byId.get('912:1')!;

  // A：手工修改的分类与批注完好保留，未修改的标签与 AI 状态回退
  expect(bA.folderId).toBe('resources');
  expect(bA.note).toBe('E2E 手工编辑批注');
  expect(bA.tags).toEqual(['旧标签A']);
  expect(bA.aiStatus).toBe('review');

  // B 与 C：未修改，完整回到待审核并恢复原分类与原标签
  expect(bB.folderId).toBe('inbox');
  expect(bB.tags).toEqual(['旧标签B']);
  expect(bB.aiStatus).toBe('review');

  expect(bC.folderId).toBe('inbox');
  expect(bC.tags).toEqual(['旧标签C']);
  expect(bC.aiStatus).toBe('review');

  // 已空且未改动的新建分类已被安全清理
  expect(snapshot.folders.some((f) => f.name === 'AI新建测试目录')).toBe(false);
});
