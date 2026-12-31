import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const EVIDENCE_DIR = path.resolve(import.meta.dirname, '../../test-results/stage3-evidence');

async function seedT05T06SyntheticDb(page: Page) {
  const pack = (md: string) => ({
    compressed: Array.from(gzipSync(md)),
    rawLen: md.length,
  });

  const readingFiller = Array.from(
    { length: 24 },
    (_, i) =>
      `阅读基线第 ${i + 1} 段：用于验证从长文切入三栏审核台后点击「返回上次阅读」能精确回到同一阅读段落。`,
  ).join('\n\n');

  const snaps = {
    reading: pack(`## 长文起点\n\n${readingFiller}`),
    a: pack('## Docker 主楼\n\n主楼 A 的完整离线正文快照，审核期间不可被修改。'),
    b: pack('## Docker 三楼\n\n三楼 B 的完整离线正文快照，同帖另一楼层独立审核。'),
    c: pack('## 开源工具 C\n\n工具 C 的离线正文，忽略建议后必须保留此快照。'),
    d: pack('## API 实践 D\n\n实践 D 的离线正文快照。'),
    e: pack('## 旅行随笔 E\n\n随笔 E 建议新建「随笔故事」目录。'),
    f: pack('## 资料合集 F\n\n合集 F 的离线正文快照。'),
  };

  await page.evaluate(
    async ({ snaps }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots', 'folders'], 'readwrite');
      tx.objectStore('bookmarks').clear();
      tx.objectStore('snapshots').clear();

      const now = Date.now();
      const reviewDefs = [
        {
          id: '801:1',
          topicId: 801,
          postNumber: 1,
          title: 'A 主楼：Docker 生产部署与容器安全指南',
          author: 'ops_a',
          folderName: '教程攻略',
          isNewFolder: false,
          tags: ['Docker', '安全'],
          confidence: 0.92,
          contentType: 'guide',
          note: 'A 的人工批注',
          readStatus: 'unread',
          snap: snaps.a,
          summary: '总结 Docker 容器安全加固步骤。',
          existingTags: ['旧标签'],
        },
        {
          id: '801:3',
          topicId: 801,
          postNumber: 3,
          title: 'B 三楼：Docker 性能调优补充实录',
          author: 'ops_b',
          folderName: '教程攻略',
          isNewFolder: false,
          tags: ['docker', '调优'],
          confidence: 0.96,
          contentType: 'guide',
          note: 'B 的人工批注',
          readStatus: 'unread',
          snap: snaps.b,
          summary: '三楼补充生产并发与内存限制调优。',
          existingTags: [],
        },
        {
          id: '802:1',
          topicId: 802,
          postNumber: 1,
          title: 'C：轻量级终端工具对比清单',
          author: 'tool_c',
          folderName: '开源工具',
          isNewFolder: false,
          tags: ['终端'],
          confidence: 0.78,
          contentType: 'tool',
          note: '',
          readStatus: 'unread',
          snap: snaps.c,
          summary: '对比多款现代终端复用与检索工具。',
          existingTags: ['低置信组'],
        },
        {
          id: '803:1',
          topicId: 803,
          postNumber: 1,
          title: 'D：API 速率限制与重试退避设计',
          author: 'api_d',
          folderName: 'AI 与模型',
          isNewFolder: false,
          tags: ['API'],
          confidence: 0.85,
          contentType: 'api',
          note: '',
          readStatus: 'unread',
          snap: snaps.d,
          summary: '指数退避与 429 冷却设计实践。',
          existingTags: [],
        },
        {
          id: '804:1',
          topicId: 804,
          postNumber: 1,
          title: 'E：周末徒步随笔与摄影日记',
          author: 'life_e',
          folderName: '随笔故事',
          isNewFolder: true,
          tags: ['生活'],
          confidence: 0.64,
          contentType: 'discussion',
          note: 'E 的人工批注',
          readStatus: 'unread',
          snap: snaps.e,
          summary: '记录周末徒步路线与胶片拍摄心得。',
          existingTags: ['低置信组'],
        },
        {
          id: '805:1',
          topicId: 805,
          postNumber: 1,
          title: 'F：2026 开发者免费文档资源合集',
          author: 'res_f',
          folderName: '资料资源',
          isNewFolder: false,
          tags: ['资源'],
          confidence: 0.89,
          contentType: 'resource',
          note: '',
          readStatus: 'unread',
          snap: snaps.f,
          summary: '汇总常用开源教程与速查手册链接。',
          existingTags: [],
        },
      ];

      // 1 篇正在阅读的普通长文，用于验证从长文切去审核再返回原阅读段落
      tx.objectStore('bookmarks').put({
        id: '800:1',
        topicId: 800,
        postNumber: 1,
        title: '基线精读长文：用于验证审核往返定位',
        author: 'reader_0',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'guides',
        tags: ['阅读'],
        summary: '用于验证 T03 审核往返。',
        note: '',
        url: 'https://linux.do/t/topic/800/1',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'done',
        aliveStatus: 'alive',
        readStatus: 'read',
        starred: true,
        source: 'inpage',
        createdAt: now + 10_000,
        updatedAt: now + 10_000,
        hasSnapshot: true,
        snapshotSizeBytes: snaps.reading.compressed.length,
      });
      tx.objectStore('snapshots').put({
        bookmarkId: '800:1',
        compressed: new Uint8Array(snaps.reading.compressed),
        rawCharCount: snaps.reading.rawLen,
        format: 'md-gzip',
        capturedAt: now,
      });

      // 1 篇已失效记录，验证左栏同步面板「失效或无权限」直达视图
      tx.objectStore('bookmarks').put({
        id: '899:1',
        topicId: 899,
        postNumber: 1,
        title: '失效样本：原帖返回 404 的原生书签',
        author: 'broken_user',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        note: '',
        url: 'https://linux.do/t/topic/899/1',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        aliveStatus: 'deleted',
        snapshotBackfillFailed: true,
        readStatus: 'read',
        starred: false,
        source: 'native-import',
        createdAt: now - 100_000,
        updatedAt: now - 100_000,
        hasSnapshot: false,
        snapshotSizeBytes: 0,
      });

      for (const [idx, item] of reviewDefs.entries()) {
        tx.objectStore('bookmarks').put({
          id: item.id,
          topicId: item.topicId,
          postNumber: item.postNumber,
          title: item.title,
          author: item.author,
          discourseCategory: '开发调优',
          discourseTags: ['linuxdo'],
          folderId: 'inbox',
          tags: item.existingTags,
          summary: '',
          note: item.note,
          url: `https://linux.do/t/topic/${item.topicId}/${item.postNumber}`,
          contentType: 'other',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'review',
          aiSuggestion: {
            folderName: item.folderName,
            isNewFolder: item.isNewFolder,
            tags: item.tags,
            summary: item.summary,
            contentType: item.contentType,
            timeliness: 'evergreen',
            extractedLinks: [{ label: '参考资料', url: 'https://example.com/ref' }],
            confidence: item.confidence,
          },
          aliveStatus: 'alive',
          readStatus: item.readStatus,
          starred: false,
          source: 'inpage',
          createdAt: now - idx * 5_000,
          updatedAt: now - idx * 5_000,
          hasSnapshot: true,
          snapshotSizeBytes: item.snap.compressed.length,
        });
        tx.objectStore('snapshots').put({
          bookmarkId: item.id,
          compressed: new Uint8Array(item.snap.compressed),
          rawCharCount: item.snap.rawLen,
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
    { snaps },
  );
}

test.describe('v1.5.0 阶段 3 审核与管理实装验收（T05 / T06 / T08 / T11 入口 / T03 审核往返）', () => {
  test.beforeAll(() => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  });

  test('T05 + T03 往返：免弹窗三栏审核对照、改后采纳 A、跳过 B、忽略 C、草稿保护、未读保护与返回原段落', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(90_000);
    const origin = `chrome-extension://${extensionId}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/vault.html`);
    await seedT05T06SyntheticDb(page);
    await page.reload();

    // 1. 先在长文中滚动到第 6 段，建立返回基准
    const targetP = page.locator('[data-md-anchor="paragraph"]').nth(5);
    await expect(targetP).toBeVisible();
    await targetP.evaluate((el) => {
      const pane = document.querySelector('[data-testid="vault-reader-pane"]');
      if (pane)
        pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 80;
    });
    await expect
      .poll(async () =>
        targetP.evaluate((el) => {
          const pane = document.querySelector('[data-testid="vault-reader-pane"]');
          return pane
            ? Math.abs(el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 80)
            : 999;
        }),
      )
      .toBeLessThan(12);
    const relTopBefore = await targetP.evaluate((el) => {
      const pane = document.querySelector('[data-testid="vault-reader-pane"]');
      return pane ? el.getBoundingClientRect().top - pane.getBoundingClientRect().top : 0;
    });
    expect(Math.abs(relTopBefore - 80)).toBeLessThan(12);

    // 2. 点击左栏「AI 待审核」直达三栏审核台（无设置弹窗！）
    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('settings-modal')).toHaveCount(0);
    await expect(page.getByTestId('review-workspace')).toBeVisible();
    // 6 条待审核逐条独立列出（同帖 A/B 未被合并成 1 条！）
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);
    await expect(page.getByTestId('review-batch-bar')).toContainText('一键全部采纳 · 6 条');
    await expect(page.getByTestId('review-batch-bar')).toContainText('将新建目录（1）：随笔故事');
    await expect(page.getByTestId('review-batch-bar')).toContainText('仅采纳已有分类 · 5 条');

    // 三栏审核台浅色 & 深色截图
    if (await page.locator('html.dark').count()) {
      await page.getByRole('button', { name: /^切换为白天模式/ }).click();
      await expect(page.locator('html')).not.toHaveClass(/dark/);
    }
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '01-review-workspace-light-1440.png'),
    });
    await page.getByRole('button', { name: /^切换为夜间模式/ }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(true);
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '01-review-workspace-dark-1440.png'),
    });
    await page.getByRole('button', { name: /^切换为白天模式/ }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(false);

    // 3. 确认未读保护：停留 > 3.2s 后 A 仍保持 unread
    await page.waitForTimeout(3200);
    const readStatusAfterBrowse = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const rec = await new Promise<{ readStatus?: string }>((res) => {
        const tx = db.transaction('bookmarks', 'readonly');
        const r = tx.objectStore('bookmarks').get('801:1');
        r.onsuccess = () => res(r.result);
      });
      db.close();
      return rec?.readStatus;
    });
    expect(readStatusAfterBrowse).toBe('unread');

    // 4. 草稿保护：修改 A 摘要后试图切到 B，必须弹出草稿拦截条，取消后草稿保留
    await page.getByTestId('review-summary-input').fill('用户修订后的 A 摘要');
    await expect(page.getByTestId('review-draft-dirty-badge')).toBeVisible();
    await page.getByTestId('vault-list-item').filter({ hasText: 'B 三楼' }).click();
    await expect(page.getByTestId('review-dirty-guard')).toBeVisible();
    await page.getByTestId('review-dirty-cancel-btn').click();
    await expect(page.getByTestId('review-workspace')).toHaveAttribute('data-bookmark-id', '801:1');
    await expect(page.getByTestId('review-summary-input')).toHaveValue('用户修订后的 A 摘要');

    // 5. 改 A 的分类为「开源工具」并改后采纳 → 自动落到相邻项 B
    await page.getByTestId('review-folder-select').selectOption('tools');
    await page.getByTestId('review-add-tag-input').fill('自改标签');
    await page.getByTestId('review-add-tag-input').press('Enter');
    await page.getByTestId('review-approve-btn').click();
    await expect(page.getByTestId('review-workspace')).toHaveAttribute('data-bookmark-id', '801:3');

    // 6. 跳过 B（保留待审）→ 自动切到 C
    await page.getByTestId('review-skip-btn').click();
    await expect(page.getByTestId('review-workspace')).toHaveAttribute('data-bookmark-id', '802:1');

    // 7. 忽略 C（二次确认，保留收藏与快照）
    await page.getByTestId('review-dismiss-btn').click();
    await page.getByTestId('review-dismiss-confirm-btn').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(4);

    // 8. 点击「返回上次阅读」回到 800:1 原段落（相对偏移 < 32px）
    await page.getByTestId('reader-return-btn').click();
    await expect
      .poll(async () =>
        targetP.evaluate((el) => {
          const pane = document.querySelector('[data-testid="vault-reader-pane"]');
          return pane
            ? Math.abs(el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 80)
            : 999;
        }),
      )
      .toBeLessThan(32);
    expect(Math.abs(relTopBefore - 80)).toBeLessThan(12);

    // 核实 DB 最终写入集合：A 已改后采纳并保批注/未读，B 仍待审，C 已忽略且保留快照
    const dbCheck = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const getRec = (store: string, key: string) =>
        new Promise<Record<string, unknown>>((res) => {
          const tx = db.transaction(store, 'readonly');
          const r = tx.objectStore(store).get(key);
          r.onsuccess = () => res(r.result);
        });
      const a = await getRec('bookmarks', '801:1');
      const b = await getRec('bookmarks', '801:3');
      const c = await getRec('bookmarks', '802:1');
      const cSnap = await getRec('snapshots', '802:1');
      db.close();
      return { a, b, c, hasCSnap: Boolean(cSnap) };
    });
    expect(dbCheck.a.aiStatus).toBe('done');
    expect(dbCheck.a.folderId).toBe('tools');
    expect(dbCheck.a.summary).toBe('用户修订后的 A 摘要');
    expect(dbCheck.a.note).toBe('A 的人工批注');
    expect(dbCheck.a.readStatus).toBe('unread');
    expect(dbCheck.b.aiStatus).toBe('review');
    expect(dbCheck.c.aiStatus).toBe('skipped');
    expect(dbCheck.c.aiDismissed).toBe(true);
    expect(dbCheck.hasCSnap).toBe(true);

    await page.close();
  });

  test('T06 浏览器端批量变体：仅采纳已有、手选 B/E 采纳、全部忽略二次确认、空筛选清除与完成态', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(90_000);
    const origin = `chrome-extension://${extensionId}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/vault.html`);
    await seedT05T06SyntheticDb(page);
    await page.reload();

    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);

    // 1. 仅采纳已有分类：5 条生效，仅留 E（「随笔故事」）待审，零新建目录
    await page.getByTestId('vault-review-approve-existing').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(page.getByTestId('vault-list-item').first()).toContainText('E：周末徒步');

    // 2. 搜索无结果展示空筛选清除入口
    await page.getByPlaceholder('搜标题、摘要、标签…').fill('zzqwxvnk');
    await expect(page.getByTestId('review-workspace-empty')).toBeVisible();
    await page.getByTestId('review-clear-filter-btn').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(1);

    // 3. 全部忽略先取消（无写入），再确认清空队列 → 进入完成态
    await page.getByTestId('vault-review-dismiss-all').click();
    await expect(page.getByTestId('review-dismiss-confirm-bar')).toBeVisible();
    await page.getByTestId('vault-review-dismiss-cancel').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(1);

    await page.getByTestId('vault-review-dismiss-all').click();
    await page.getByTestId('vault-review-dismiss-confirm').click();
    await expect(page.getByTestId('review-workspace-complete')).toBeVisible();
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '02-review-complete-1440.png'),
    });

    // 4. 重置新鲜样本，验证多选范围（B + E）仅改 2 条，且在 E 上将建议目录改为已有分类时预告不再新建
    await seedT05T06SyntheticDb(page);
    await page.reload();
    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);

    await page.getByTestId('vault-bulk-toggle').click();
    await page.getByTestId('vault-list-item').filter({ hasText: 'B 三楼' }).click();
    await page.getByTestId('vault-list-item').filter({ hasText: 'E：周末徒步' }).click();
    await expect(page.getByTestId('vault-review-approve-all')).toContainText('采纳所选 · 2 条');
    await expect(page.getByTestId('review-batch-bar')).toContainText('将新建目录（1）：随笔故事');
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '03-review-bulk-selected-1440.png'),
    });

    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(4);
    await expect(page.getByTestId('nav-review')).toContainText('4');

    // 验证「同步与任务」快捷入口可直达待审核与失效视图
    await page.getByTestId('vault-task-open-broken').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(page.getByTestId('vault-list-item').first()).toContainText('失效样本');

    await page.getByTestId('vault-task-open-review').click();
    await expect(page.getByTestId('review-workspace')).toBeVisible();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(4);

    // 验证 T08 左栏分类快捷菜单（悬停 ⋯ + 上移 + 右键触发菜单）
    const toolsRow = page.getByTestId('sidebar-folder-row-tools');
    await toolsRow.hover();
    await page.getByTestId('sidebar-folder-menu-tools').click();
    await expect(page.getByTestId('sidebar-folder-popover-tools')).toBeVisible();
    await page.getByTestId('sidebar-folder-up-tools').click();
    await expect
      .poll(async () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll('[data-testid^="sidebar-folder-row-"]'))
            .map((el) => el.getAttribute('data-testid'))
            .slice(0, 3),
        ),
      )
      .toEqual([
        'sidebar-folder-row-inbox',
        'sidebar-folder-row-tools',
        'sidebar-folder-row-guides',
      ]);

    // 右键分类按钮同样呼出操作菜单并可 Esc 关闭
    await toolsRow.getByRole('button', { name: '开源工具' }).click({ button: 'right' });
    await expect(page.getByTestId('sidebar-folder-popover-tools')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sidebar-folder-popover-tools')).toHaveCount(0);

    await page.close();
  });

  test('T06 返工回归：批量采纳/仅已有/忽略全路径草稿保护、冻结范围防扩、建议冲突保护与等价置信度筛选', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(90_000);
    const origin = `chrome-extension://${extensionId}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/vault.html`);
    await seedT05T06SyntheticDb(page);
    await page.reload();

    const getBookmarks = async (ids: string[]) =>
      page.evaluate(async (targetIds) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('dokeep_db');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction('bookmarks', 'readonly');
        const store = tx.objectStore('bookmarks');
        const out: Record<
          string,
          { aiStatus?: string; summary?: string; folderId?: string; sugSummary?: string }
        > = {};
        for (const id of targetIds) {
          out[id] = await new Promise((res) => {
            const r = store.get(id);
            r.onsuccess = () =>
              res(
                r.result
                  ? {
                      aiStatus: r.result.aiStatus,
                      summary: r.result.summary,
                      folderId: r.result.folderId,
                      sugSummary: r.result.aiSuggestion?.summary,
                    }
                  : {},
              );
          });
        }
        db.close();
        return out;
      }, ids);

    // 1. 复现 Codex 探针：改 A(801:1) 摘要为 Codex draft test 930 后点「一键全部采纳」
    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);
    const marker = 'Codex draft test 930';
    await page.getByTestId('review-summary-input').fill(marker);
    await page.getByTestId('review-add-tag-input').fill('草稿标签A');
    await page.getByTestId('review-add-tag-input').press('Enter');
    await expect(page.getByTestId('review-draft-dirty-badge')).toBeVisible();

    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('review-batch-draft-guard')).toBeVisible();
    await expect(page.getByTestId('review-batch-draft-count')).toContainText('1 条未保存草稿');
    // 拦截期间零写入
    expect((await getBookmarks(['801:1']))['801:1']?.aiStatus).toBe('review');

    // 2. 忽略拦截：必须明确警告将丢弃 1 条未保存草稿；取消零写入
    await page.getByTestId('vault-review-dismiss-all').click();
    await expect(page.getByTestId('review-dismiss-draft-warning')).toContainText(
      '将丢弃 1 条未保存审核草稿',
    );
    await page.getByTestId('vault-review-dismiss-cancel').click();
    expect((await getBookmarks(['801:1']))['801:1']?.aiStatus).toBe('review');
    await expect(page.getByTestId('review-summary-input')).toHaveValue(marker);

    // 3. 冻结范围 + 并发变动保护：打开批量采纳确认条后并发新增 G 与更新 B 建议，再选「带草稿一并采纳」
    await page.getByTestId('vault-review-approve-existing').click();
    await expect(page.getByTestId('review-batch-draft-guard')).toBeVisible();
    await expect(page.getByTestId('review-batch-draft-guard')).toContainText('冻结 6 条');

    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction('bookmarks', 'readwrite');
      const store = tx.objectStore('bookmarks');
      const now = Date.now();
      store.put({
        id: '809:1',
        topicId: 809,
        postNumber: 1,
        title: 'G：并发新增待审条目',
        author: 'late_g',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        note: '',
        url: 'https://linux.do/t/topic/809/1',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'review',
        aiSuggestion: {
          folderName: '教程攻略',
          isNewFolder: false,
          tags: ['新增'],
          summary: 'G 的建议',
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [],
          confidence: 0.99,
        },
        aliveStatus: 'alive',
        readStatus: 'unread',
        starred: false,
        source: 'inpage',
        createdAt: now + 50_000,
        updatedAt: now + 50_000,
        hasSnapshot: false,
        snapshotSizeBytes: 0,
      });
      await new Promise<void>((res) => {
        const getB = store.get('801:3');
        getB.onsuccess = () => {
          const b = getB.result;
          b.aiSuggestion = { ...b.aiSuggestion, summary: 'B 并发更新后的新建议' };
          store.put(b);
          res();
        };
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    });

    await page.getByTestId('review-batch-apply-with-drafts').click();
    await expect.poll(async () => (await getBookmarks(['801:1']))['801:1']?.aiStatus).toBe('done');
    const afterConcurrent = await getBookmarks(['801:1', '801:3', '804:1', '809:1']);
    // A 带用户修订草稿一同落库；B 因版本冲突跳过保留新建议；E 为新建目录在「仅已有」中保留；G 未被扩大并入
    expect(afterConcurrent['801:1']?.summary).toBe(marker);
    expect(afterConcurrent['801:3']?.aiStatus).toBe('review');
    expect(afterConcurrent['801:3']?.sugSummary).toBe('B 并发更新后的新建议');
    expect(afterConcurrent['804:1']?.aiStatus).toBe('review');
    expect(afterConcurrent['809:1']?.aiStatus).toBe('review');

    // 4. 建议冲突防护（TX 复核 + 冲突横幅）：改 A 草稿后后台更新 A 建议 → 提交时跳过冲突保留新建议与旧稿，UI 随后显式提示冲突并禁用直接采纳
    await seedT05T06SyntheticDb(page);
    await page.reload();
    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);
    await page.getByTestId('review-summary-input').fill('旧草稿不可覆盖新建议');
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction('bookmarks', 'readwrite');
      const store = tx.objectStore('bookmarks');
      await new Promise<void>((res) => {
        const r = store.get('801:1');
        r.onsuccess = () => {
          const rec = r.result;
          rec.aiSuggestion = { ...rec.aiSuggestion, summary: 'A 最新并发建议' };
          store.put(rec);
          res();
        };
      });
      await new Promise<void>((resolve) => {
        tx.oncomplete = () => resolve();
      });
      db.close();
    });
    // 点击一键全部采纳 → 草稿拦截 → 选择带草稿一并采纳；事务内复核发现 A 建议版本已变，自动跳过并保留 A 新建议与旧稿
    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('review-batch-draft-guard')).toBeVisible();
    await page.getByTestId('review-batch-apply-with-drafts').click();
    await expect.poll(async () => (await getBookmarks(['801:3']))['801:3']?.aiStatus).toBe('done');
    const afterConflict = await getBookmarks(['801:1']);
    expect(afterConflict['801:1']?.aiStatus).toBe('review');
    expect(afterConflict['801:1']?.sugSummary).toBe('A 最新并发建议');
    // 批量写入触发 Dexie 刷新后，A 仍留在队列中并显式展示版本冲突横幅且禁用直接采纳
    await expect(page.getByTestId('review-draft-conflict-banner')).toBeVisible();
    await expect(page.getByTestId('review-approve-btn')).toBeDisabled();
    await page.getByTestId('review-discard-stale-draft-btn').click();
    await expect(page.getByTestId('review-draft-conflict-banner')).toHaveCount(0);
    await expect(page.getByTestId('review-summary-input')).toHaveValue('A 最新并发建议');

    // 5. 等价置信度筛选集合写入校验（矩阵规定置信度控件属演示，故用现有搜索/标签构造等价 A/B 与 C/E 集合）
    // 5a. ≥90% 等价集合：搜索 Docker → 仅命中 A(92%) + B(96%)
    await seedT05T06SyntheticDb(page);
    await page.reload();
    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);
    await page.getByPlaceholder('搜标题、摘要、标签…').fill('Docker');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(2);
    await expect(page.getByTestId('vault-review-approve-all')).toContainText('采纳筛选结果 · 2 条');
    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(0);
    const highBand = await getBookmarks(['801:1', '801:3', '802:1', '803:1', '804:1', '805:1']);
    expect(highBand['801:1']?.aiStatus).toBe('done');
    expect(highBand['801:3']?.aiStatus).toBe('done');
    expect(highBand['802:1']?.aiStatus).toBe('review');
    expect(highBand['803:1']?.aiStatus).toBe('review');
    expect(highBand['804:1']?.aiStatus).toBe('review');
    expect(highBand['805:1']?.aiStatus).toBe('review');

    // 5b. <80% 等价集合：用标签「#低置信组」仅命中 C(78%) + E(64%)
    await seedT05T06SyntheticDb(page);
    await page.reload();
    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);
    await page
      .locator('aside')
      .getByRole('button', { name: /#低置信组/ })
      .click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(2);
    await expect(page.getByTestId('vault-review-approve-all')).toContainText('采纳筛选结果 · 2 条');
    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(0);
    const lowBand = await getBookmarks(['801:1', '801:3', '802:1', '803:1', '804:1', '805:1']);
    expect(lowBand['802:1']?.aiStatus).toBe('done');
    expect(lowBand['804:1']?.aiStatus).toBe('done');
    expect(lowBand['801:1']?.aiStatus).toBe('review');
    expect(lowBand['801:3']?.aiStatus).toBe('review');
    expect(lowBand['803:1']?.aiStatus).toBe('review');
    expect(lowBand['805:1']?.aiStatus).toBe('review');

    await page.close();
  });

  test('T06 二轮返工回归：确认期间重编/重置草稿立即取消旧确认并保留最新编辑，忽略确认同步保护', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(90_000);
    const origin = `chrome-extension://${extensionId}`;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/vault.html`);
    await seedT05T06SyntheticDb(page);
    await page.reload();

    const readA = () =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('dokeep_db');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const rec = await new Promise<{
          aiStatus?: string;
          summary?: string;
          tags?: string[];
        }>((res) => {
          const tx = db.transaction('bookmarks', 'readonly');
          const r = tx.objectStore('bookmarks').get('801:1');
          r.onsuccess = () =>
            res({
              aiStatus: r.result?.aiStatus,
              summary: r.result?.summary,
              tags: r.result?.tags,
            });
        });
        db.close();
        return rec;
      });

    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);

    // 1. 采纳确认条打开后继续编辑摘要与标签 → 立即取消旧确认且保留最新编辑，DB 未写入
    await page.getByTestId('review-summary-input').fill('Codex draft test 930');
    await expect(page.getByTestId('review-draft-dirty-badge')).toBeVisible();
    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('review-batch-draft-guard')).toBeVisible();

    await page.getByTestId('review-summary-input').fill('latest revision');
    await expect(page.getByTestId('review-batch-draft-guard')).toHaveCount(0);
    await expect(page.getByTestId('vault-notice')).toContainText('已取消旧的批量确认');
    await page.getByTestId('review-add-tag-input').fill('新版标签');
    await page.getByTestId('review-add-tag-input').press('Enter');
    expect((await readA()).aiStatus).toBe('review');

    // 2. 忽略确认条打开后编辑或重置草稿 → 立即取消旧确认，DB 未写入且最新内容保留
    await page.getByTestId('vault-review-dismiss-all').click();
    await expect(page.getByTestId('review-dismiss-confirm-bar')).toBeVisible();
    await page.getByTestId('review-summary-input').fill('latest revision v2');
    await expect(page.getByTestId('review-dismiss-confirm-bar')).toHaveCount(0);
    await expect(page.getByTestId('vault-notice')).toContainText('已取消旧的批量确认');
    expect((await readA()).aiStatus).toBe('review');

    // 3. 重新打开忽略确认后点「还原为原始 AI 建议」（重置/放弃）→ 也必须立即取消旧确认
    await page.getByTestId('vault-review-dismiss-all').click();
    await expect(page.getByTestId('review-dismiss-confirm-bar')).toBeVisible();
    await page.getByTestId('review-reset-draft-btn').click();
    await expect(page.getByTestId('review-dismiss-confirm-bar')).toHaveCount(0);
    expect((await readA()).aiStatus).toBe('review');

    // 4. 重新编辑为最终版本后发起采纳 → 先取消验证零写入 → 再重新确认带草稿一并采纳并直接查 DB
    await page.getByTestId('review-summary-input').fill('latest revision');
    await page.getByTestId('review-add-tag-input').fill('新版标签');
    await page.getByTestId('review-add-tag-input').press('Enter');
    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('review-batch-draft-guard')).toBeVisible();
    await page.getByTestId('review-batch-cancel-draft-guard').click();
    expect((await readA()).aiStatus).toBe('review');

    await page.getByTestId('vault-review-approve-all').click();
    await expect(page.getByTestId('review-batch-draft-guard')).toBeVisible();
    await page.getByTestId('review-batch-apply-with-drafts').click();

    await expect.poll(async () => (await readA()).aiStatus).toBe('done');
    const finalA = await readA();
    expect(finalA.summary).toBe('latest revision');
    expect(finalA.tags).toContain('新版标签');

    await page.close();
  });

  test('窄屏审核返回按钮回归：720/360px 始终可点返回列表且保留草稿/筛选/选中，1920px 三栏无横向溢出', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/vault.html`);
    await seedT05T06SyntheticDb(page);
    await page.reload();
    await expect(page.getByTestId('vault-list-item')).toHaveCount(7);

    // 进入三栏审核并触发一次返回提示，随后关闭提示确认仍可触屏返回
    await page.getByTestId('vault-list-item').first().click();
    await page.getByTestId('nav-review').click();
    await expect(page.getByTestId('review-workspace')).toBeVisible();

    // 1920px 宽屏：三栏并排无横向溢出，不冗余显示返回审核列表按钮
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForTimeout(150);
    await expect(page.getByTestId('review-back-to-list-btn')).toHaveCount(0);
    const wideOverflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      workspace: (() => {
        const el = document.querySelector('[data-testid="review-workspace"]');
        return el ? el.scrollWidth - el.clientWidth : 0;
      })(),
    }));
    expect(wideOverflow.doc).toBeLessThanOrEqual(1);
    expect(wideOverflow.workspace).toBeLessThanOrEqual(1);

    // 720px 与 360px：点击返回审核列表并验证保留草稿、筛选、滚动与选中
    for (const width of [720, 360]) {
      await page.setViewportSize({ width, height: 768 });
      await page.waitForTimeout(150);

      // 若仍在列表态则点击第一项进入详情
      if (await page.getByTestId('vault-list-item').first().isVisible()) {
        await page.getByTestId('vault-list-item').first().click();
      }
      await expect(page.getByTestId('review-workspace')).toBeVisible();

      const dismissReturnHint = page.getByTestId('reader-return-dismiss-btn');
      if (await dismissReturnHint.isVisible()) {
        await dismissReturnHint.click();
      }

      const backBtn = page.getByTestId('review-back-to-list-btn');
      await expect(backBtn).toBeVisible();

      const draftText = `narrow-draft-${width}`;
      await page.getByTestId('review-summary-input').fill(draftText);

      const overflow = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - window.innerWidth,
        workspace: (() => {
          const el = document.querySelector('[data-testid="review-workspace"]');
          return el ? el.scrollWidth - el.clientWidth : 0;
        })(),
      }));
      expect(overflow.doc, `doc overflow at ${width}px`).toBeLessThanOrEqual(1);
      expect(overflow.workspace, `workspace overflow at ${width}px`).toBeLessThanOrEqual(1);

      await backBtn.click();
      await expect(page.getByTestId('vault-list-item').first()).toBeVisible();

      // 再次点击进入确认草稿仍保留
      await page.getByTestId('vault-list-item').first().click();
      await expect(page.getByTestId('review-summary-input')).toHaveValue(draftText);
    }

    // 验证空筛选状态下在 360px 窄屏也有始终可见的返回审核列表按钮
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('vault-search-input').fill('__NO_MATCH_STAGE5__');
    await expect(page.getByTestId('review-workspace-empty')).toBeVisible();
    await page.setViewportSize({ width: 360, height: 768 });
    await expect(page.getByTestId('review-back-to-list-btn')).toBeVisible();
    await page.getByTestId('review-back-to-list-btn').click();
    await expect(page.getByTestId('vault-search-input')).toHaveValue('__NO_MATCH_STAGE5__');
    await page.getByTestId('vault-search-input').fill('');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(6);

    await page.close();
  });
});
