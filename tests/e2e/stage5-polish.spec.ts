import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const EVIDENCE_DIR = path.resolve(import.meta.dirname, '../../test-results/stage5-polish-evidence');

async function seedPolishReviewDb(page: Page, theme: 'dark' | 'light' = 'dark') {
  const pack = (md: string) => ({
    compressed: Array.from(gzipSync(md)),
    rawLen: md.length,
  });
  const snap = pack('## 审核精修测试正文\n\n用于验证置信度筛选、左上固定按钮与中性炭灰主题。');

  await page.evaluate(
    async ({ snap, theme }) => {
      const extChrome = (
        globalThis as unknown as {
          chrome: { storage: { local: { set: (data: Record<string, unknown>) => Promise<void> } } };
        }
      ).chrome;
      await extChrome.storage.local.set({
        dokeep_settings_v1: {
          theme,
          autoClassifyOnSave: false,
          autoCaptureSnapshot: true,
          showSnapshotImages: true,
          autoMarkReadOnOpen: true,
          showSidebarNavEntry: true,
          groupByTopic: true,
          trashRetentionDays: 30,
          allowedDomains: ['linux.do'],
          llm: {
            providerName: 'Placeholder',
            baseUrl: 'http://127.0.0.1:11434/v1',
            apiKey: 'sk-polish-placeholder',
            model: 'mock-model',
            timeoutMs: 45_000,
            maxInputChars: 1400,
            temperature: 0.2,
            confidenceThreshold: 0.7,
            aiTagMode: 'open',
            disableThinking: true,
            concurrency: 3,
          },
          privacy: {
            privateCategories: ['深海', '内板'],
            strategy: 'title-only',
            localBaseUrl: 'http://localhost:11434/v1',
            localModel: 'qwen2.5:7b',
          },
          sync: {
            provider: 'none',
            webdavUrl: '',
            webdavUsername: '',
            webdavPassword: '',
            webdavPath: '/dokeep/backup.json',
            gistToken: '',
            gistId: '',
          },
          nativeSync: {
            baseOrigin: 'https://linux.do',
            username: 'demo_polish',
            autoSyncEnabled: false,
            cooldownHours: 24,
            fetchFullSnapshots: true,
            maxSnapshotsPerRun: 25,
            importAsRead: true,
            triggerAiOnSync: false,
            ignoredBookmarkIds: [],
          },
          rules: [],
          reader: {
            fontFamily: 'sans',
            fontSize: 17,
            lineHeight: 1.78,
            paragraphGap: 12,
            contentWidth: 720,
            readingTheme: 'follow',
            expandAiSummary: true,
            autoShowOutline: true,
            rememberReadingPosition: true,
          },
        },
      });

      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
      tx.objectStore('bookmarks').clear();
      tx.objectStore('snapshots').clear();

      const now = Date.now();
      const items: Array<{
        id: string;
        topicId: number;
        postNumber: number;
        title: string;
        folderName: string;
        isNewFolder: boolean;
        tags: string[];
        confidence: number | undefined;
      }> = [
        {
          id: '101:1',
          topicId: 101,
          postNumber: 1,
          title: 'A 92% 容器部署指南',
          folderName: '教程攻略',
          isNewFolder: false,
          tags: ['Docker', '运维'],
          confidence: 0.92,
        },
        {
          id: '101:3',
          topicId: 101,
          postNumber: 3,
          title: 'B 90% 边界镜像优化',
          folderName: '教程攻略',
          isNewFolder: false,
          tags: ['Docker', '优化'],
          confidence: 0.9,
        },
        {
          id: '102:1',
          topicId: 102,
          postNumber: 1,
          title: 'C 78% 命令行工具清单',
          folderName: '开源工具',
          isNewFolder: false,
          tags: ['CLI'],
          confidence: 0.78,
        },
        {
          id: '103:1',
          topicId: 103,
          postNumber: 1,
          title: 'D 80% 边界模型微调',
          folderName: 'AI 与模型',
          isNewFolder: false,
          tags: ['LLM'],
          confidence: 0.8,
        },
        {
          id: '104:1',
          topicId: 104,
          postNumber: 1,
          title: 'E 64% 随笔与键盘手感',
          folderName: '随笔故事',
          isNewFolder: true,
          tags: ['随笔'],
          confidence: 0.64,
        },
        {
          id: '105:1',
          topicId: 105,
          postNumber: 1,
          title: 'F 89% 前端性能汇总',
          folderName: '资料资源',
          isNewFolder: false,
          tags: ['性能'],
          confidence: 0.89,
        },
        {
          id: '106:1',
          topicId: 106,
          postNumber: 1,
          title: 'U 未知置信度旧建议',
          folderName: '资料资源',
          isNewFolder: false,
          tags: ['旧建议'],
          confidence: undefined,
        },
      ];

      items.forEach((it, idx) => {
        const aiSuggestion: Record<string, unknown> = {
          folderName: it.folderName,
          isNewFolder: it.isNewFolder,
          tags: it.tags,
          summary: `${it.title} 的建议摘要。`,
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [],
        };
        if (typeof it.confidence === 'number') {
          aiSuggestion.confidence = it.confidence;
        }
        tx.objectStore('bookmarks').put({
          id: it.id,
          topicId: it.topicId,
          postNumber: it.postNumber,
          url: `https://linux.do/t/topic/${it.topicId}/${it.postNumber}`,
          title: it.title,
          author: `author_${idx}`,
          discourseCategory: '开发调优',
          discourseTags: ['审核样本'],
          excerpt: `${it.title} 摘录`,
          folderId: 'inbox',
          tags: [],
          summary: '',
          note: '',
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'review',
          aiSuggestion,
          readStatus: 'unread',
          aliveStatus: 'alive',
          starred: false,
          hasSnapshot: true,
          snapshotSizeBytes: snap.compressed.length,
          createdAt: now - (10 - idx) * 1000,
          updatedAt: now - (10 - idx) * 1000,
          source: 'inpage',
        });
        tx.objectStore('snapshots').put({
          bookmarkId: it.id,
          format: 'md-gzip',
          compressed: new Uint8Array(snap.compressed),
          rawCharCount: snap.rawLen,
          capturedAt: now - 1000,
        });
      });

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { snap, theme },
  );
}

async function readReviewStatuses(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('dokeep_db');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['bookmarks'], 'readonly');
    const all = await new Promise<Array<{ id: string; aiStatus: string }>>((resolve) => {
      const r = tx.objectStore('bookmarks').getAll();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    const out: Record<string, string> = {};
    for (const b of all) out[b.id] = b.aiStatus;
    return out;
  });
}

test.describe('总验收精修：真实置信度筛选、左上固定单篇操作与中性炭灰主题', () => {
  test.beforeAll(() => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  });

  test('真实置信度筛选（80%/90%边界与未知）、按置信度排序（未知置末）与筛选后批量范围', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/vault.html#view=review`);
    await seedPolishReviewDb(page, 'dark');
    await page.reload();

    await expect(page.getByTestId('review-queue-count')).toHaveText('待审核 7');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(7);

    // 排序：按置信度降序 & 升序，未知始终在最后
    await page.getByTestId('vault-sort-select').selectOption('confidence');
    const descTitles = await page.getByTestId('vault-list-item').allInnerTexts();
    expect(descTitles[0]).toContain('A 92%');
    expect(descTitles[1]).toContain('B 90%');
    expect(descTitles[6]).toContain('U 未知置信度');

    await page.getByTestId('vault-sort-order-btn').click();
    const ascTitles = await page.getByTestId('vault-list-item').allInnerTexts();
    expect(ascTitles[0]).toContain('E 64%');
    expect(ascTitles[1]).toContain('C 78%');
    expect(ascTitles[6]).toContain('U 未知置信度');

    // <80% 筛选：仅 C(78%)、E(64%)，不含 D(80%) 和 U(未知)
    await page.getByTestId('review-filter-low').click();
    await expect(page.getByTestId('review-queue-count')).toHaveText('待审核 2 / 7');
    const lowTexts = (await page.getByTestId('vault-list-item').allInnerTexts()).join('\n');
    expect(lowTexts).toContain('C 78%');
    expect(lowTexts).toContain('E 64%');
    expect(lowTexts).not.toContain('D 80%');
    expect(lowTexts).not.toContain('U 未知置信度');

    // ≥90% 筛选：仅 A(92%)、B(90%)，不含 F(89%) 和 U(未知)
    await page.getByTestId('review-filter-high').click();
    await expect(page.getByTestId('review-queue-count')).toHaveText('待审核 2 / 7');
    const highTexts = (await page.getByTestId('vault-list-item').allInnerTexts()).join('\n');
    expect(highTexts).toContain('A 92%');
    expect(highTexts).toContain('B 90%');
    expect(highTexts).not.toContain('F 89%');
    expect(highTexts).not.toContain('U 未知置信度');

    // 切回全部，编辑草稿后切筛选须触发防丢稿拦截
    await page.getByTestId('review-filter-all').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(7);
    await page.getByTestId('review-summary-input').fill('keep my draft');
    await page.getByTestId('review-filter-low').click();
    await expect(page.getByTestId('review-dirty-guard')).toBeVisible();
    await page.getByTestId('review-dirty-cancel-btn').click();
    await expect(page.getByTestId('review-summary-input')).toHaveValue('keep my draft');

    // 放弃草稿后切 <80% 并执行批量采纳 → 仅 C、E 落库为 done，其余保持 review
    await page.getByTestId('review-filter-low').click();
    await page.getByTestId('review-dirty-discard-btn').click();
    await expect(page.getByTestId('vault-review-approve-all')).toContainText('采纳筛选结果 · 2 条');
    await page.getByTestId('vault-review-approve-all').click();
    await expect.poll(async () => (await readReviewStatuses(page))['102:1']).toBe('done');
    const statuses = await readReviewStatuses(page);
    expect(statuses['102:1']).toBe('done');
    expect(statuses['104:1']).toBe('done');
    expect(statuses['101:1']).toBe('review');
    expect(statuses['101:3']).toBe('review');
    expect(statuses['103:1']).toBe('review');
    expect(statuses['105:1']).toBe('review');
    expect(statuses['106:1']).toBe('review');

    // 空态清除筛选按钮能恢复到全部剩余待审（5 条）
    await expect(page.getByTestId('review-workspace-empty')).toBeVisible();
    await page.getByTestId('review-clear-filter-btn').click();
    await expect(page.getByTestId('review-queue-count')).toHaveText('待审核 5');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(5);

    await page.close();
  });

  test('左上单篇主操作同位置连续点击两次、坐标不漂移，且截取脱敏验收图', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/vault.html#view=review`);
    await seedPolishReviewDb(page, 'dark');
    await page.reload();
    await expect(page.getByTestId('review-workspace')).toBeVisible();

    // 截宽屏深色 1440×900
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'review-wide-1440-dark.png') });

    // 验证主按钮锚定在详情栏左侧，且连续点击两次位置不漂移
    const approveBtn = page.getByTestId('review-approve-btn');
    await expect(approveBtn).toHaveText('采纳并下一条');
    const wsBox = await page.getByTestId('review-workspace').boundingBox();
    const box1 = await approveBtn.boundingBox();
    expect(wsBox).not.toBeNull();
    expect(box1).not.toBeNull();
    expect(box1!.x - wsBox!.x).toBeLessThan(80);

    await approveBtn.click();
    await expect(page.getByTestId('review-queue-count')).toHaveText('待审核 6');
    const box2 = await approveBtn.boundingBox();
    expect(box2).not.toBeNull();
    expect(Math.abs(box2!.x - box1!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(box2!.y - box1!.y)).toBeLessThanOrEqual(2);

    await approveBtn.click();
    await expect(page.getByTestId('review-queue-count')).toHaveText('待审核 5');

    // 窄屏 720px / 360px 截图并验证无溢出
    await page.setViewportSize({ width: 720, height: 768 });
    await page.waitForTimeout(150);
    await page.getByTestId('vault-list-item').first().click();
    await expect(page.getByTestId('review-back-to-list-btn')).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'review-narrow-720-dark.png') });

    await page.setViewportSize({ width: 360, height: 768 });
    await page.waitForTimeout(150);
    const narrowOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(narrowOverflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'review-narrow-360-dark.png') });

    // 旧审核表、标签管理、分类管理中性炭灰截图
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/options.html#review`);
    await expect(page.getByTestId('ai-review-table')).toBeVisible();
    await expect(page.getByRole('button', { name: '一键全部采纳' })).toBeVisible();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'legacy-review-table-dark.png') });

    await page.getByTestId('tab-tags').click();
    await expect(page.getByTestId('tag-manager-panel')).toBeVisible();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'tag-manager-dark.png') });

    await page.getByTestId('tab-folders').click();
    await expect(page.getByTestId('folder-manager-panel')).toBeVisible();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'folder-manager-dark.png') });

    await page.close();
  });
});
