import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

async function seedStage1Bookmarks(page: Page) {
  const longArticle = [
    '# 深度网络与容器排错指南',
    '',
    ...Array.from(
      { length: 28 },
      (_, idx) =>
        `## 第 ${idx + 1} 节：详细步骤说明\n\n这是用于制造真实滚动距离的长篇技术正文段落，包含反向代理调优、连接池复用以及系统指标采集细节（序号 ${idx + 1}）。`,
    ),
    '',
    '这里隐藏一个仅在正文里出现的独一无二正文密码词，用来验证全文高亮和摘录定位能力。',
  ].join('\n');

  const pack = (md: string) => ({
    compressed: Array.from(gzipSync(md)),
    rawLen: md.length,
  });

  const snapLong = pack(longArticle);
  const snapShort = pack('## 短篇工具笔记\n\n支持反向代理与内网穿透的轻量级工具说明。');

  await page.evaluate(
    async ({ snapLong, snapShort }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
      tx.objectStore('bookmarks').clear();
      tx.objectStore('snapshots').clear();

      const now = Date.now();
      tx.objectStore('bookmarks').put({
        id: '98001:1',
        topicId: 98001,
        postNumber: 1,
        url: 'https://linux.do/t/stage1-long-guide/98001',
        title: 'Docker 反代与容器网络排错实战',
        author: 'alice_ops',
        discourseCategory: '开发调优',
        discourseTags: ['docker'],
        folderId: 'guides',
        tags: ['docker', 'network'],
        summary: '系统梳理反向代理、容器网桥与超时排查方案。',
        note: '我的独家批注：重点排查 nginx 反代排错超时配置',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'done',
        readStatus: 'unread',
        aliveStatus: 'alive',
        starred: true,
        hasSnapshot: true,
        snapshotSizeBytes: snapLong.compressed.length,
        createdAt: now - 3000,
        updatedAt: now - 3000,
      });

      tx.objectStore('bookmarks').put({
        id: '98002:1',
        topicId: 98002,
        postNumber: 1,
        url: 'https://linux.do/t/stage1-repo-share/98002',
        title: '轻量级开源同步工具推荐',
        author: 'bob_dev',
        discourseCategory: '资源荟萃',
        discourseTags: ['sync'],
        folderId: 'tools',
        tags: ['工具'],
        summary: '分享一个好用的跨平台开源同步工具。',
        note: '',
        contentType: 'tool',
        timeliness: 'evergreen',
        extractedLinks: [
          {
            label: 'Super Repo 仓库',
            url: 'https://github.com/example/super-sync-repo',
          },
        ],
        aiStatus: 'done',
        readStatus: 'read',
        aliveStatus: 'deleted',
        starred: false,
        hasSnapshot: true,
        snapshotSizeBytes: snapShort.compressed.length,
        createdAt: now - 1000,
        updatedAt: now - 1000,
      });

      tx.objectStore('snapshots').put({
        bookmarkId: '98001:1',
        format: 'md-gzip',
        compressed: new Uint8Array(snapLong.compressed),
        rawCharCount: snapLong.rawLen,
        capturedAt: now - 3000,
      });

      tx.objectStore('snapshots').put({
        bookmarkId: '98002:1',
        format: 'md-gzip',
        compressed: new Uint8Array(snapShort.compressed),
        rawCharCount: snapShort.rawLen,
        capturedAt: now - 1000,
      });

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { snapLong, snapShort },
  );
}

test.describe('阶段一体验、主题与搜索全面升级 E2E 验收', () => {
  test('30 秒开箱轻引导（空库内联展示、即时换肤、关闭持久化）+ 帮助页重播入口', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/vault.html`);

    // 空库且未关闭引导时，右侧非阻塞展示 30 秒开箱引导卡
    const guide = page.getByTestId('onboarding-guide');
    await expect(guide).toBeVisible();
    // 左侧导航与中间搜索栏不被遮挡
    await expect(page.getByTestId('vault-search-input')).toBeVisible();

    // 在引导卡中直接切换极夜冰蓝主题
    await page.getByTestId('onboarding-theme-nord').click();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'nord');

    // 点击完成引导并刷新，确认不再重复展示
    await page.getByTestId('onboarding-finish-btn').click();
    await expect(guide).not.toBeVisible();

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'nord');
    await expect(page.getByTestId('onboarding-guide')).toHaveCount(0);

    // 从帮助与关于页重播新手引导
    await page.goto(`chrome-extension://${extensionId}/vault.html#settings=help`);
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await page.getByTestId('help-replay-onboarding-btn').click();
    await expect(page.getByTestId('onboarding-modal')).toBeVisible();
    await page.getByTestId('onboarding-skip-btn').click();
    await expect(page.getByTestId('onboarding-modal')).toHaveCount(0);

    await page.close();
  });

  test('设置中心紧凑主题色卡（首屏可见下方行为卡片）与双端阅读进度条位于顶栏正下方', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/vault.html`);
    await seedStage1Bookmarks(page);
    await page.reload();

    // 1. 验证大屏阅读进度条位于 <header> 正下方，且滚动后推进
    await expect(page.getByTestId('vault-list-item')).toHaveCount(2);
    await page.getByTestId('vault-list-item').filter({ hasText: 'Docker 反代' }).click();
    await expect(page.getByTestId('reader-article')).toContainText('第 28 节');

    const progressBar = page.getByTestId('reader-progress-bar');
    const readerHeader = page.locator('main header').first();
    const headerBox = await readerHeader.boundingBox();
    const barBox = await progressBar.boundingBox();
    expect(headerBox).not.toBeNull();
    expect(barBox).not.toBeNull();
    expect(barBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 2);

    // 滚动阅读区，验证进度条 scaleX > 0
    await page.getByTestId('vault-reader-pane').evaluate((el) => {
      el.scrollTop = 600;
      el.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(async () =>
        progressBar.evaluate((el) => {
          const inline = (el as HTMLElement).style.transform;
          const m = inline.match(/scaleX\(([^)]+)\)/);
          return m ? Number(m[1]) : 0;
        }),
      )
      .toBeGreaterThan(0.05);

    // 2. 验证设置中心「通用设置」紧凑主题色卡：首屏内同时看到第 8 格当前生效摘要与下方「界面与浏览行为」
    await page.goto(`chrome-extension://${extensionId}/options.html#general`);
    await expect(page.getByTestId('settings-page-general')).toBeVisible();
    await expect(page.getByTestId('setting-active-theme-summary')).toBeVisible();
    const sidebarNavToggle = page.getByTestId('setting-show-sidebar-nav');
    const toggleBox = await sidebarNavToggle.boundingBox();
    expect(toggleBox).not.toBeNull();
    // 1280x800 视口内，「界面与浏览行为」的第一项即在首屏可见区域内
    expect(toggleBox!.y).toBeLessThan(800);

    // 3. 验证侧边栏快照阅读器：顶栏下方进度条 + 鼠标后退侧键返回列表
    const sp = await context.newPage();
    await sp.setViewportSize({ width: 400, height: 760 });
    await sp.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(sp.getByTestId('bookmark-card')).toHaveCount(2);
    await sp
      .getByTestId('bookmark-card')
      .filter({ hasText: 'Docker 反代' })
      .locator('button')
      .first()
      .click();
    await expect(sp.getByTestId('snapshot-viewer')).toBeVisible();

    const spHeaderBox = await sp.getByTestId('snapshot-viewer-header').boundingBox();
    const spBarBox = await sp.getByTestId('snapshot-viewer-progress-bar').boundingBox();
    expect(spHeaderBox).not.toBeNull();
    expect(spBarBox).not.toBeNull();
    expect(spBarBox!.y).toBeGreaterThanOrEqual(spHeaderBox!.y + spHeaderBox!.height - 2);

    // 触发鼠标后退侧键（button === 3）返回侧边栏列表，不离开 sidepanel.html
    await sp.evaluate(() => {
      window.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }),
      );
    });
    await expect(sp.getByTestId('snapshot-viewer')).toHaveCount(0);
    await expect(sp.getByTestId('bookmark-card')).toHaveCount(2);
    expect(sp.url()).toContain('sidepanel.html');

    // 4. 验证大屏窄屏（640px）鼠标后退侧键也能从阅读区返回列表
    await page.setViewportSize({ width: 640, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/vault.html`);
    await expect(page.getByTestId('vault-list-item')).toHaveCount(2);
    await page.getByTestId('vault-list-item').first().click();
    await expect(page.getByTestId('vault-reader-pane')).toBeVisible();
    await page.evaluate(() => {
      window.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }),
      );
    });
    await expect(page.getByTestId('vault-list-item')).toHaveCount(2);

    await sp.close();
    await page.close();
  });

  test('搜索全面升级：筛选芯片、高级语法、URL 检索、高亮与正文摘录、命令面板全文开关', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/vault.html`);
    await seedStage1Bookmarks(page);
    await page.reload();

    const searchInput = page.getByTestId('vault-search-input');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(2);

    // 1. 聚焦搜索框弹出快捷筛选芯片条，点击「404 已删」精准过滤
    await searchInput.focus();
    await expect(page.getByTestId('search-assist-bar')).toBeVisible();
    await page.getByTestId('search-assist-chip-is-404').click();
    await expect(searchInput).toHaveValue('is:404');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(page.getByTestId('vault-list-item').first()).toContainText(
      '轻量级开源同步工具推荐',
    );

    // 2. 通过外链/URL 关键词直接命中
    await searchInput.fill('super-sync-repo');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(page.getByTestId('vault-list-item').first()).toContainText(
      '轻量级开源同步工具推荐',
    );

    // 3. 输入 in:body 自动启用全文检索并展示高亮上下文摘录
    await searchInput.fill('in:body 独一无二正文密码词');
    await expect(page.getByTestId('vault-list-item')).toHaveCount(1);
    const snippet = page.getByTestId('card-search-snippet');
    await expect(snippet).toBeVisible();
    await expect(snippet).toContainText('正文命中');
    await expect(snippet.locator('mark.dokeep-search-mark')).toContainText('独一无二正文密码词');

    // 回车记录搜索历史，清空后再次聚焦可见最近搜索
    await searchInput.press('Enter');
    await searchInput.fill('');
    await searchInput.focus();
    await expect(page.getByTestId('search-assist-history')).toContainText(
      'in:body 独一无二正文密码词',
    );

    // 4. 命令面板 Alt+K：开启「搜正文」开关，检索正文并展示命中微标与摘录
    await searchInput.press('Escape');
    await page.keyboard.press('Alt+k');
    const dialog = page.getByTestId('command-search-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('command-search-fulltext-toggle').click();
    await dialog.locator('input').fill('独一无二正文密码词');
    await expect(dialog.getByTestId('command-search-match-badge').first()).toBeVisible();
    await expect(dialog.getByTestId('command-search-snippet').first()).toContainText(
      '独一无二正文密码词',
    );

    await page.close();
  });
});
