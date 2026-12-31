import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const EVIDENCE_DIR = path.resolve(import.meta.dirname, '../../test-results/stage1-evidence');

async function seedSyntheticLibrary(page: Page, count = 24) {
  const sampleMd = [
    '## 一、架构与设计目标',
    '',
    '用于阶段 1 合成数据浏览器验收的离线正文快照，覆盖深浅主题、宽窄自适应、三栏框架与锚定菜单。',
    '',
    '```bash',
    'pnpm typecheck && pnpm test',
    '```',
    '',
    '## 二、常用排查步骤',
    '',
    '- 核对视口容器宽度与正文可用宽度（不低于 520px）',
    '- 检查分类菜单对齐触发器左下角，更多菜单对齐触发器右下角',
    '- 按 Esc 逐层关闭浮层并归还键盘焦点',
    '',
    '## 三、验证结论',
    '',
    '> 仅代码与表格允许局部横向滚动，整页严禁横向溢出。',
  ].join('\n');
  const compressed = Array.from(gzipSync(sampleMd));

  await page.evaluate(
    async ({ count, compressed, rawLen }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
      const now = Date.now();
      const folderIds = ['guides', 'tools', 'ai', 'resources', 'inbox'];
      const sources = ['inpage', 'native-import', 'native-sync'] as const;

      for (let i = 0; i < count; i++) {
        const topicId = 95000 + i;
        const id = `${topicId}:1`;
        const folderId = folderIds[i % folderIds.length]!;
        const source = sources[i % sources.length]!;
        tx.objectStore('bookmarks').put({
          id,
          topicId,
          postNumber: 1,
          title:
            i === 0
              ? 'DoKeep 合成验收：本地优先离线留档与三栏阅读布局实测'
              : `合成收藏帖子 #${i + 1}：容器查询与虚拟滚动列表体验观察`,
          author: `synth_user_${(i % 5) + 1}`,
          discourseCategory: i % 2 === 0 ? '开发调优' : '前沿快讯',
          discourseTags: ['linuxdo', 'ui'],
          folderId,
          tags: i % 2 === 0 ? ['布局', '离线快照'] : ['工具', '效率'],
          summary: `第 ${i + 1} 条合成摘要，用于验证 15px 标题、13px 两行摘要与 12px 元信息层次及深浅对比度。`,
          note: i === 0 ? '阶段 1 验收批注样例' : '',
          url: `https://linux.do/t/topic/${topicId}/1`,
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [{ label: '示例文档', url: 'https://example.com/docs' }],
          aiStatus: i === 2 ? 'review' : 'done',
          aiSuggestion:
            i === 2
              ? {
                  folderName: '开源工具',
                  isNewFolder: false,
                  tags: ['工具'],
                  summary: '合成审核建议摘要',
                  contentType: 'tool',
                  timeliness: 'evergreen',
                  confidence: 0.91,
                }
              : undefined,
          aliveStatus: 'alive',
          readStatus: i < 5 ? 'unread' : 'read',
          starred: i === 0 || i === 1,
          source,
          createdAt: now - i * 3_600_000,
          importedAt: source === 'inpage' ? undefined : now - (i + 1) * 1_800_000,
          postCreatedAt: now - (i + 2) * 86_400_000,
          updatedAt: now - i * 1_200_000,
          hasSnapshot: true,
          snapshotSizeBytes: compressed.length,
        });
        tx.objectStore('snapshots').put({
          bookmarkId: id,
          compressed: new Uint8Array(compressed),
          rawCharCount: rawLen,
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
    { count, compressed, rawLen: sampleMd.length },
  );
}

async function setTheme(page: Page, target: 'dark' | 'light') {
  const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  if ((target === 'dark' && !isDark) || (target === 'light' && isDark)) {
    await page.getByRole('button', { name: /^切换为(?:白天|夜间)模式/ }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(target === 'dark');
  }
}

test.describe('v1.5.0 阶段 1 基础布局、宽窄自适应、锚定菜单与键盘焦点验收', () => {
  test.beforeAll(() => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  });

  test('宽/中/窄视口与深浅主题、125%缩放、360px侧栏、锚定菜单定位与键盘焦点闭环', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(90_000);
    const origin = `chrome-extension://${extensionId}`;
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1920, height: 1080 });
    await vaultPage.goto(`${origin}/vault.html`);
    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();

    await seedSyntheticLibrary(vaultPage, 24);
    await vaultPage.reload();
    await expect(vaultPage.getByTestId('vault-list-item').first()).toBeVisible();

    // ========== 1. 1920x1080 深色 & 浅色：完整三栏尺寸约束、无横向溢出 ==========
    await setTheme(vaultPage, 'dark');
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-layout-mode',
      'wide',
    );
    const wideMetrics = await vaultPage.evaluate(() => {
      const aside = document.querySelector('aside')?.getBoundingClientRect();
      const list = document
        .querySelector('[data-testid="vault-list-pane"]')
        ?.getBoundingClientRect();
      const main = document.querySelector('main')?.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        asideW: aside?.width ?? 0,
        listW: list?.width ?? 0,
        mainW: main?.width ?? 0,
      };
    });
    expect(wideMetrics.scrollWidth).toBeLessThanOrEqual(wideMetrics.innerWidth);
    expect(wideMetrics.asideW).toBeGreaterThanOrEqual(188);
    expect(wideMetrics.asideW).toBeLessThanOrEqual(244);
    expect(wideMetrics.listW).toBeGreaterThanOrEqual(298);
    expect(wideMetrics.listW).toBeLessThanOrEqual(412);
    expect(wideMetrics.mainW).toBeGreaterThanOrEqual(520);

    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1920x1080-dark-24items.png'),
    });

    await setTheme(vaultPage, 'light');
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1920x1080-light-24items.png'),
    });

    // ========== 2. 1366x768 深色 & 浅色：三栏正文优先、锚定菜单与键盘焦点实测 ==========
    await vaultPage.setViewportSize({ width: 1366, height: 768 });
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-layout-mode',
      'wide',
    );
    await setTheme(vaultPage, 'dark');
    const laptopMetrics = await vaultPage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      mainW: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
    }));
    expect(laptopMetrics.scrollWidth).toBeLessThanOrEqual(laptopMetrics.innerWidth);
    expect(laptopMetrics.mainW).toBeGreaterThanOrEqual(520);
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1366x768-dark-24items.png'),
    });

    // 2.1 分类菜单：左下锚定、方向键 + 回车切换分类、Esc 归还焦点
    const catBtn = vaultPage.getByTestId('reader-category-btn');
    await catBtn.click();
    const catMenu = vaultPage.getByTestId('reader-category-menu');
    await expect(catMenu).toBeVisible();
    const catRects = await vaultPage.evaluate(() => ({
      btn: document.querySelector('[data-testid="reader-category-btn"]')?.getBoundingClientRect(),
      menu: document.querySelector('[data-testid="reader-category-menu"]')?.getBoundingClientRect(),
    }));
    expect(catRects.btn).toBeTruthy();
    expect(catRects.menu).toBeTruthy();
    expect(Math.abs(catRects.menu!.left - catRects.btn!.left)).toBeLessThanOrEqual(2);
    expect(catRects.menu!.top - catRects.btn!.bottom).toBeGreaterThanOrEqual(6);
    expect(catRects.menu!.top - catRects.btn!.bottom).toBeLessThanOrEqual(10);

    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1366x768-dark-category-menu.png'),
    });

    // Esc 关闭分类菜单并归还焦点到分类按钮
    await vaultPage.keyboard.press('Escape');
    await expect(catMenu).toBeHidden();
    await expect
      .poll(() =>
        vaultPage.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''),
      )
      .toBe('reader-category-btn');

    // 重新打开并用 ArrowDown + Enter 切换分类
    await vaultPage.keyboard.press('Enter');
    await expect(catMenu).toBeVisible();
    await vaultPage.keyboard.press('ArrowDown');
    await vaultPage.keyboard.press('Enter');
    await expect(catMenu).toBeHidden();
    await expect
      .poll(() =>
        vaultPage.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''),
      )
      .toBe('reader-category-btn');

    // 2.2 更多菜单：右下锚定、收起左侧栏后重算位置不漂移、Esc 关闭归还焦点
    const moreBtn = vaultPage.getByTestId('reader-more-btn');
    await moreBtn.click();
    const moreMenu = vaultPage.getByTestId('reader-more-menu');
    await expect(moreMenu).toBeVisible();
    const moreRects = await vaultPage.evaluate(() => ({
      btn: document.querySelector('[data-testid="reader-more-btn"]')?.getBoundingClientRect(),
      menu: document.querySelector('[data-testid="reader-more-menu"]')?.getBoundingClientRect(),
      vw: window.innerWidth,
    }));
    expect(Math.abs(moreRects.menu!.right - moreRects.btn!.right)).toBeLessThanOrEqual(2);
    expect(moreRects.menu!.top - moreRects.btn!.bottom).toBeGreaterThanOrEqual(6);
    expect(moreRects.menu!.top - moreRects.btn!.bottom).toBeLessThanOrEqual(10);
    expect(moreRects.menu!.right).toBeLessThanOrEqual(moreRects.vw - 6);

    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1366x768-dark-more-menu.png'),
    });

    await vaultPage.keyboard.press('Escape');
    await expect(moreMenu).toBeHidden();
    await expect
      .poll(() =>
        vaultPage.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''),
      )
      .toBe('reader-more-btn');

    // 2.3 键盘路径：/ 聚焦搜索、Esc 失焦、J/K 切换条目、F 专注模式、Esc 退出、Alt+K 命令面板
    await vaultPage.keyboard.press('/');
    await expect
      .poll(() =>
        vaultPage.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''),
      )
      .toBe('vault-search-input');
    await vaultPage.keyboard.press('Escape');
    await expect
      .poll(() =>
        vaultPage.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''),
      )
      .not.toBe('vault-search-input');

    await vaultPage.keyboard.press('j');
    await expect(vaultPage.getByTestId('vault-list-item').nth(1)).toHaveAttribute(
      'data-selected',
      'true',
    );
    await vaultPage.keyboard.press('k');
    await expect(vaultPage.getByTestId('vault-list-item').nth(0)).toHaveAttribute(
      'data-selected',
      'true',
    );

    await vaultPage.keyboard.press('f');
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-focus-mode',
      'true',
    );
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-focus-mode',
      'false',
    );

    await vaultPage.keyboard.press('Alt+k');
    await expect(vaultPage.getByTestId('command-search-dialog')).toBeVisible();
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('command-search-dialog')).toBeHidden();

    // 1366x768 浅色截图
    await setTheme(vaultPage, 'light');
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1366x768-light-24items.png'),
    });

    // ========== 3. 1024x768 中屏：左栏自动收起、正文 ≥520px、抽屉导航可开可 Esc 关闭归还焦点 ==========
    await setTheme(vaultPage, 'dark');
    await vaultPage.setViewportSize({ width: 1024, height: 768 });
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-layout-mode',
      'medium',
    );
    const mediumMetrics = await vaultPage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      mainW: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
    }));
    expect(mediumMetrics.scrollWidth).toBeLessThanOrEqual(mediumMetrics.innerWidth);
    expect(mediumMetrics.mainW).toBeGreaterThanOrEqual(520);
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1024x768-dark-medium.png'),
    });

    await vaultPage.getByTestId('vault-expand-sidebar-btn').click();
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeVisible();
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeHidden();
    await expect
      .poll(() =>
        vaultPage.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''),
      )
      .toBe('vault-expand-sidebar-btn');

    // ========== 4. 1366x768 @ 125% 缩放（等效 1093x614 CSS 视口） ==========
    await vaultPage.setViewportSize({ width: 1093, height: 614 });
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-layout-mode',
      'wide',
    );
    const zoom125Metrics = await vaultPage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      mainW: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
    }));
    expect(zoom125Metrics.scrollWidth).toBeLessThanOrEqual(zoom125Metrics.innerWidth);
    expect(zoom125Metrics.mainW).toBeGreaterThanOrEqual(520);
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-1366x768-125pct-dark.png'),
    });

    // ========== 5. 窄屏（720x768）：列表与详情切换，返回保留选中与滚动位置 ==========
    await vaultPage.setViewportSize({ width: 720, height: 768 });
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-layout-mode',
      'narrow',
    );
    await expect(vaultPage.getByTestId('vault-list-pane')).toBeVisible();

    // 在列表中向下滚动一段距离后点击可见条目进入详情
    const scrolledBefore = await vaultPage.evaluate(() => {
      const listPane = document.querySelector('[data-testid="vault-list-pane"]');
      const scroller = listPane?.querySelector('.overflow-y-auto') as HTMLElement | null;
      if (!scroller) return 0;
      scroller.scrollTop = 360;
      return scroller.scrollTop;
    });
    expect(scrolledBefore).toBeGreaterThan(200);
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-720x768-narrow-list-dark.png'),
    });

    const targetCard = vaultPage.locator('[data-testid="vault-list-item"][data-topic-id="95004"]');
    const targetTopicId = '95004';
    await expect(targetCard).toBeVisible();
    await targetCard.click();

    await expect(vaultPage.getByTestId('vault-mobile-back-btn')).toBeVisible();
    await expect(vaultPage.getByTestId('vault-reader-pane')).toBeVisible();
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, 'vault-720x768-narrow-reader-dark.png'),
    });

    // 点击返回列表，确认保留选中项与滚动位置
    await vaultPage.getByTestId('vault-mobile-back-btn').click();
    await expect(vaultPage.getByTestId('vault-list-pane')).toBeVisible();
    await expect
      .poll(() =>
        vaultPage.evaluate(() => {
          const listPane = document.querySelector('[data-testid="vault-list-pane"]');
          const scroller = listPane?.querySelector('.overflow-y-auto') as HTMLElement | null;
          return scroller?.scrollTop ?? 0;
        }),
      )
      .toBeGreaterThan(200);
    await expect(
      vaultPage.locator(`[data-testid="vault-list-item"][data-topic-id="${targetTopicId}"]`),
    ).toHaveAttribute('data-selected', 'true');

    // ========== 6. 360px 侧栏深浅主题无横向溢出 ==========
    const sidePanel = await context.newPage();
    await sidePanel.setViewportSize({ width: 360, height: 760 });
    await sidePanel.goto(`${origin}/sidepanel.html`);
    await expect(sidePanel.getByTestId('bookmark-card').first()).toBeVisible();

    await setTheme(sidePanel, 'dark');
    expect(
      await sidePanel.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
    await sidePanel.screenshot({
      path: path.join(EVIDENCE_DIR, 'sidepanel-360x760-dark-24items.png'),
    });

    await setTheme(sidePanel, 'light');
    expect(
      await sidePanel.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
    await sidePanel.screenshot({
      path: path.join(EVIDENCE_DIR, 'sidepanel-360x760-light-24items.png'),
    });
  });

  test('回归：窄屏未打开正文不误标已读，回列表或缩窄隐藏详情立刻取消，重新打开满 3 秒才标已读', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(60_000);
    const origin = `chrome-extension://${extensionId}`;
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 720, height: 768 });
    await vaultPage.goto(`${origin}/vault.html`);
    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();

    await seedSyntheticLibrary(vaultPage, 3);
    await vaultPage.reload();
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-layout-mode',
      'narrow',
    );
    await expect(vaultPage.getByTestId('vault-list-pane')).toBeVisible();
    await expect(vaultPage.locator('main')).toHaveCount(0);

    const readStatusOf = (id: string) =>
      vaultPage.evaluate(
        (targetId) =>
          new Promise<string | undefined>((resolve, reject) => {
            const req = indexedDB.open('dokeep_db');
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const db = req.result;
              const getReq = db.transaction('bookmarks').objectStore('bookmarks').get(targetId);
              getReq.onsuccess = () => {
                db.close();
                resolve(getReq.result?.readStatus);
              };
              getReq.onerror = () => {
                db.close();
                reject(getReq.error);
              };
            };
          }),
        id,
      );

    // 1. 窄屏列表态未打开正文，停留 3.5 秒后第一条仍保持 unread
    expect(await readStatusOf('95000:1')).toBe('unread');
    await vaultPage.waitForTimeout(3500);
    expect(await readStatusOf('95000:1')).toBe('unread');

    // 2. 打开详情 1.4 秒后返回列表，再等 2.2 秒，计时器已取消仍保持 unread
    await vaultPage.getByTestId('vault-list-item').first().click();
    await expect(vaultPage.getByTestId('vault-reader-pane')).toBeVisible();
    await vaultPage.waitForTimeout(1400);
    await vaultPage.getByTestId('vault-mobile-back-btn').click();
    await expect(vaultPage.locator('main')).toHaveCount(0);
    await vaultPage.waitForTimeout(2200);
    expect(await readStatusOf('95000:1')).toBe('unread');

    // 3. 扩到宽屏显示正文 1.4 秒后缩窄回 720（隐藏详情），再等 2.2 秒仍保持 unread
    await vaultPage.setViewportSize({ width: 1366, height: 768 });
    await expect(vaultPage.getByTestId('vault-reader-pane')).toBeVisible();
    await vaultPage.waitForTimeout(1400);
    await vaultPage.setViewportSize({ width: 720, height: 768 });
    await expect(vaultPage.locator('main')).toHaveCount(0);
    await vaultPage.waitForTimeout(2200);
    expect(await readStatusOf('95000:1')).toBe('unread');

    // 4. 重新打开详情并停留满 3 秒，才标记为 read
    await vaultPage.getByTestId('vault-list-item').first().click();
    await expect(vaultPage.getByTestId('vault-reader-pane')).toBeVisible();
    await expect.poll(() => readStatusOf('95000:1'), { timeout: 6000 }).toBe('read');

    // 5. 返回列表后打开未读视图，确认防跳动与打开原帖立即已读均保留
    await vaultPage.getByTestId('vault-mobile-back-btn').click();
    await vaultPage.getByTestId('vault-expand-sidebar-btn').click();
    await vaultPage.getByTestId('nav-unread').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);

    // 打开第二条详情并停留 3 秒标记已读，返回未读列表时该条仍在（会话内防跳动）
    await vaultPage.getByTestId('vault-list-item').first().click();
    await expect(vaultPage.getByTestId('vault-reader-pane')).toBeVisible();
    await expect.poll(() => readStatusOf('95001:1'), { timeout: 6000 }).toBe('read');
    await vaultPage.getByTestId('vault-mobile-back-btn').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);

    // 打开第三条详情后立即点击「打开原帖」（拦截新标签打开，仅验证点击立即已读）
    await vaultPage.getByTestId('vault-list-item').nth(1).click();
    await expect(vaultPage.getByTestId('vault-reader-pane')).toBeVisible();
    const originalLink = vaultPage.locator('main header a', { hasText: '打开原帖' });
    await originalLink.evaluate((el) =>
      el.addEventListener('click', (e) => e.preventDefault(), { once: true }),
    );
    await originalLink.click();
    await expect.poll(() => readStatusOf('95002:1'), { timeout: 3000 }).toBe('read');
  });

  test('回归：aria-modal 导航抽屉打开移焦、Tab/Shift+Tab 焦点闭环、背景隔离、Esc 与选导航/缩屏关闭焦点有效', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(60_000);
    const origin = `chrome-extension://${extensionId}`;
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 720, height: 768 });
    await vaultPage.goto(`${origin}/vault.html`);
    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();

    await seedSyntheticLibrary(vaultPage, 6);
    await vaultPage.reload();
    await expect(vaultPage.getByTestId('vault-list-item').first()).toBeVisible();

    const activeFocusInfo = () =>
      vaultPage.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const drawer = document.querySelector('[data-testid="vault-sidebar-drawer"] aside');
        const inlineAside = document.querySelector('aside[aria-label="主导航"]');
        const listPane = document.querySelector('[data-testid="vault-list-pane"]');
        return {
          tag: el?.tagName ?? '',
          testId: el?.getAttribute('data-testid') ?? '',
          ariaLabel: el?.getAttribute('aria-label') ?? '',
          inDrawer: Boolean(el && drawer?.contains(el)),
          inInlineAside: Boolean(el && inlineAside?.contains(el)),
          inListPane: Boolean(el && listPane?.contains(el)),
          isConnected: Boolean(el?.isConnected),
        };
      });

    // 1. 点击展开导航按钮，焦点立即进入抽屉内部，且背景列表区 inert
    await vaultPage.getByTestId('vault-expand-sidebar-btn').click();
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeVisible();
    await expect.poll(() => activeFocusInfo().then((i) => i.inDrawer)).toBe(true);
    expect(
      await vaultPage.evaluate(
        () =>
          (document.querySelector('[data-testid="vault-list-pane"]') as HTMLElement | null)
            ?.inert ?? false,
      ),
    ).toBe(true);

    // 2. 连续按 Tab 与 Shift+Tab，焦点始终闭环留在抽屉内部，绝不穿透到背景搜索框
    for (let i = 0; i < 25; i++) {
      await vaultPage.keyboard.press('Tab');
      const info = await activeFocusInfo();
      expect(info.inDrawer).toBe(true);
      expect(info.testId).not.toBe('vault-search-input');
    }
    for (let i = 0; i < 6; i++) {
      await vaultPage.keyboard.press('Shift+Tab');
      const info = await activeFocusInfo();
      expect(info.inDrawer).toBe(true);
      expect(info.testId).not.toBe('vault-search-input');
    }

    // 3. 抽屉开启期间按背景快捷键（/、j、f）不误触发背景行为
    await vaultPage.keyboard.press('/');
    await vaultPage.keyboard.press('j');
    await vaultPage.keyboard.press('f');
    expect((await activeFocusInfo()).inDrawer).toBe(true);
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-focus-mode',
      'false',
    );
    await expect(vaultPage.getByTestId('vault-list-item').first()).toHaveAttribute(
      'data-selected',
      'true',
    );

    // 4. Esc 关闭抽屉并将焦点归还触发器 vault-expand-sidebar-btn
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeHidden();
    await expect
      .poll(() => activeFocusInfo().then((i) => i.testId))
      .toBe('vault-expand-sidebar-btn');

    // 5. 选择抽屉内导航项关闭后，焦点落在可见列表区的有效元素（非 BODY）
    await vaultPage.getByTestId('vault-expand-sidebar-btn').click();
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeVisible();
    await vaultPage.getByTestId('nav-starred').click();
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeHidden();
    await expect
      .poll(() => activeFocusInfo())
      .toMatchObject({ inListPane: true, isConnected: true });
    expect((await activeFocusInfo()).tag).not.toBe('BODY');

    // 6. 抽屉打开时拉宽视口触发自动关闭，焦点转移到可见的宽屏内联侧栏有效控件（非 BODY）
    await vaultPage.getByTestId('vault-expand-sidebar-btn').click();
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeVisible();
    await vaultPage.setViewportSize({ width: 1366, height: 768 });
    await expect(vaultPage.getByTestId('vault-sidebar-drawer')).toBeHidden();
    await expect
      .poll(() => activeFocusInfo())
      .toMatchObject({ inInlineAside: true, isConnected: true });
    expect((await activeFocusInfo()).tag).not.toBe('BODY');
  });
});
