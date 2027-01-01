import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, launchExtension, test } from './fixtures';

const TABLE_AND_ANCHOR_MD = [
  '这是一篇完全虚构的合成验收示例，用于检查三列表格窄屏自动换行、宽表局部横向滚动，以及多主题下的段落排版表现。',
  '',
  '| 名称 | 优点 | 缺点 |',
  '| --- | --- | --- |',
  '| 工具甲 Alpha | 界面清爽、启动较快、窄屏阅读友好 | 扩展插件较少、批量编排能力偏弱 |',
  '| 工具乙 Beta | 模块齐全、兼容性好 | 界面略显拥挤、内存占用偏高、工作区配置复杂 |',
  '| 工具丙 Gamma | 中文排版清晰、响应及时、离线稳定 | 社区文档还在补全、桌面端体积偏大 |',
  '| 工具丁 Delta | 移动端查阅便利、同步流程简单 | 依赖额外组件、长列表偶有卡顿 |',
  '| 工具戊 Epsilon | 轻量简洁、键盘操作效率高 | 入门门槛偏高、高级自定义选项较少 |',
  '',
  '## 宽表内滚样本',
  '',
  '| 方案代号 | 运行架构 | 内存预算 | 窄屏支持 | 同步策略 | 维护节奏与文档状态 |',
  '| --- | --- | --- | --- | --- | --- |',
  '| 样本 A | 本地桌面壳 | 约 420 MB | 完整响应式布局 | 增量备份 + 局域网导出 | 按周发布小版本，示例文档齐全 |',
  '| 样本 B | 轻量原生壳 | 约 120 MB | 基础只读与筛选 | 本地加密文件导入导出 | 双周维护，变更日志清晰 |',
  '',
  ...Array.from({ length: 12 }, (_, idx) => {
    const n = idx + 1;
    return [
      `### 第 ${n} 节：排版与主题锚点`,
      '',
      `第 ${n} 段虚构正文：用于校验切换炭灰、暖夜、暖纸、浅色主题以及字号、版心宽度和专注模式时的阅读位置稳定性，并附带 [虚构参考链接](https://example.invalid/doc-${n})。`,
      '',
    ].join('\n');
  }),
].join('\n');

async function seedSyntheticStage1(page: Page, customSettings?: Record<string, unknown>) {
  const compressed = Array.from(gzipSync(TABLE_AND_ANCHOR_MD));
  await page.evaluate(
    async ({ compressed, rawLen, customSettings }) => {
      if (customSettings) {
        const storage = (
          globalThis as unknown as {
            chrome: {
              storage: { local: { set: (data: Record<string, unknown>) => Promise<void> } };
            };
          }
        ).chrome.storage.local;
        await storage.set({ dokeep_settings_v1: customSettings });
        const mode = (customSettings.theme as string) || 'dark';
        window.localStorage.setItem('dokeep_theme_v1', mode);
      }

      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
      const now = Date.now();
      const rows = [
        {
          id: '2001:1',
          topicId: 2001,
          postNumber: 1,
          title: '虚构对比示例：五款桌面工具选型记录（含三列表格与宽表样本）',
          author: 'demo_alpha',
          folderId: 'ai',
          tags: ['示例标签', '选型记录', '用于测试窄屏换行的超长合成标签名称'],
          summary: '汇总工具甲到工具戊的优缺点与适用场景，仅供隔离浏览器验收使用。',
          readStatus: 'read',
          starred: true,
        },
        {
          id: '2002:1',
          topicId: 2002,
          postNumber: 1,
          title: '【未读长标题】虚构整理：轻量本地优先软件清单与日常工作流记录',
          author: 'demo_beta',
          folderId: 'tools',
          tags: ['效率', '清单'],
          summary: '记录几款虚构辅助工具的日常替代思路与迁移注意事项。',
          readStatus: 'unread',
          starred: false,
        },
        {
          id: '2003:1',
          topicId: 2003,
          postNumber: 1,
          title: '虚构教程：本地服务容器化部署与回滚检查清单',
          author: 'demo_gamma',
          folderId: 'guides',
          tags: ['容器', '运维'],
          summary: '整理从环境检查到回滚验证的虚构示例步骤，便于离线检索。',
          readStatus: 'read',
          starred: false,
        },
      ];

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]!;
        tx.objectStore('bookmarks').put({
          ...r,
          url: `https://example.invalid/topic/${r.topicId}/1`,
          discourseCategory: '示例板块',
          discourseTags: ['synthetic'],
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'done',
          aliveStatus: 'alive',
          source: 'inpage',
          createdAt: now - i * 3_600_000,
          updatedAt: now - i * 1_200_000,
          hasSnapshot: true,
          snapshotSizeBytes: compressed.length,
        });
        tx.objectStore('snapshots').put({
          bookmarkId: r.id,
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
    { compressed, rawLen: TABLE_AND_ANCHOR_MD.length, customSettings },
  );
}

function contrastRatio(fgRgb: string, bgRgb: string): number {
  const lum = (rgb: [number, number, number]) => {
    const ch = rgb.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  };
  const parse = (rgb: string): [number, number, number] => {
    const m = rgb.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    return [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0];
  };
  const l1 = lum(parse(fgRgb));
  const l2 = lum(parse(bgRgb));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test.describe('v1.6.0 阶段 1 验收（A01–A03 及复核修复项）', () => {
  test('A01：360/390 px 侧栏炭灰提亮、已读无衰减、对比度、横滚与键盘可操作', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await seedSyntheticStage1(page, {
      theme: 'charcoal',
      reader: {
        fontFamily: 'serif',
        fontSize: 21,
        lineHeight: 2,
        paragraphGap: 19,
        readingTheme: 'paper',
      },
    });
    await page.reload();

    const cards = page.getByTestId('bookmark-card');
    await expect(cards).toHaveCount(3);

    const visual = await page.evaluate(() => {
      const allCards = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="bookmark-card"]'),
      );
      const readCard = allCards.find((el) => el.dataset.readStatus === 'read')!;
      const unreadCard = allCards.find((el) => el.dataset.readStatus === 'unread')!;
      const readTitle = readCard.querySelector('.dokeep-card-title')!;
      const unreadTitle = unreadCard.querySelector('.dokeep-card-title')!;
      const readSummary = readCard.querySelector('p')!;
      const readBtn = readCard.querySelector<HTMLElement>('[data-testid="card-read-toggle-btn"]')!;
      const strip = document.querySelector<HTMLElement>('[data-testid="sidepanel-folder-strip"]')!;
      return {
        readOpacity: getComputedStyle(readCard).opacity,
        readBg: getComputedStyle(readCard).backgroundColor,
        canvasBg: getComputedStyle(readCard.closest('main')!.parentElement!).backgroundColor,
        readTitleColor: getComputedStyle(readTitle).color,
        unreadTitleColor: getComputedStyle(unreadTitle).color,
        readSummaryColor: getComputedStyle(readSummary).color,
        readActionsOpacity: getComputedStyle(readBtn.parentElement!).opacity,
        stripScrollable: strip.scrollWidth > strip.clientWidth,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        hasUnreadDot: Boolean(unreadCard.querySelector('[data-testid="card-unread-dot"]')),
      };
    });

    expect(visual.readOpacity).toBe('1');
    expect(visual.readBg).toBe('rgba(0, 0, 0, 0)');
    expect(visual.readTitleColor).toBe(visual.unreadTitleColor);
    expect(visual.readTitleColor).toBe('rgb(238, 240, 238)'); // #eef0ee
    expect(visual.readActionsOpacity).toBe('0');
    expect(visual.hasUnreadDot).toBe(true);
    expect(visual.stripScrollable).toBe(true);
    expect(visual.docOverflow).toBeLessThanOrEqual(1);
    expect(contrastRatio(visual.readTitleColor, visual.canvasBg)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(visual.readSummaryColor, visual.canvasBg)).toBeGreaterThanOrEqual(4.5);

    // 验证侧栏 SnapshotViewer 实际消费共享阅读偏好（等待异步快照正文渲染完成，不用固定 sleep）
    await cards.first().getByTitle('查看离线快照').click();
    const viewer = page.getByTestId('snapshot-viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer).toHaveAttribute('data-reader-theme', 'paper');
    const compactParagraph = viewer.locator('.dokeep-prose-compact > p').first();
    await expect(compactParagraph).toBeVisible();
    await expect(viewer).toHaveCSS('background-color', 'rgb(241, 234, 217)'); // #f1ead9
    await expect(compactParagraph).toHaveCSS('font-size', '21px');
    await expect(compactParagraph).toHaveCSS('line-height', '42px');
    await expect(compactParagraph).toHaveCSS('margin-bottom', '19px');
    await expect
      .poll(() => compactParagraph.evaluate((el) => getComputedStyle(el).fontFamily.toLowerCase()))
      .toContain('serif');
    await page.getByLabel('关闭快照阅读器').click();

    // 360px 窄屏仍无整页横向溢出，筛选/星标/排序均可点击与键盘聚焦
    await page.setViewportSize({ width: 360, height: 780 });
    const overflow360 = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow360).toBeLessThanOrEqual(1);

    await page.getByTestId('sidepanel-starred-filter').click();
    await expect(cards).toHaveCount(1);
    await page.getByTestId('sidepanel-starred-filter').click();
    await expect(cards).toHaveCount(3);

    const searchInput = page.getByLabel('搜索收藏');
    await searchInput.fill('容器');
    await expect(cards).toHaveCount(1);
    await searchInput.fill('');
    await expect(cards).toHaveCount(3);

    await page.getByTestId('sidepanel-sort-order-btn').focus();
    const outlineStyle = await page.getByTestId('sidepanel-sort-order-btn').evaluate((el) => ({
      width: getComputedStyle(el).outlineWidth,
      style: getComputedStyle(el).outlineStyle,
    }));
    expect(outlineStyle.style).not.toBe('none');
    expect(Number.parseFloat(outlineStyle.width)).toBeGreaterThanOrEqual(1.5);

    await page.close();
  });

  test('A02：390/720/1440 阅读器四主题独立作用域、三列表格同屏、宽表内滚与窄屏分类移动持久化', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/vault.html#id=2001:1`);
    await seedSyntheticStage1(page, {
      theme: 'charcoal',
      reader: { readingTheme: 'charcoal' },
    });
    await page.reload();
    await expect(page.getByTestId('reader-article')).toBeVisible();

    const expectedBgs: Record<string, string> = {
      charcoal: 'rgb(28, 30, 32)',
      'warm-night': 'rgb(41, 38, 33)',
      paper: 'rgb(241, 234, 217)',
      light: 'rgb(250, 250, 249)',
    };

    for (const [theme, bg] of Object.entries(expectedBgs)) {
      await page.getByTestId('reader-typography-btn').click();
      await page.getByTestId(`reader-theme-${theme}`).click();
      await page.keyboard.press('Escape');

      await expect(page.locator('main')).toHaveAttribute('data-reader-theme', theme);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const main = document.querySelector('main');
            const aside = document.querySelector('aside');
            return {
              mainBg: main ? getComputedStyle(main).backgroundColor : '',
              asideBg: aside ? getComputedStyle(aside).backgroundColor : '',
            };
          }),
        )
        .toEqual({ mainBg: bg, asideBg: 'rgb(23, 25, 27)' });
    }

    // 切回暖夜验证 1440/720/390/360 无整页与顶栏横向溢出，三列表格完整同屏，宽表仅内滚
    await page.getByTestId('reader-typography-btn').click();
    await page.getByTestId('reader-theme-warm-night').click();
    await page.keyboard.press('Escape');

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 720, height: 900 },
      { width: 390, height: 844 },
      { width: 360, height: 780 },
    ]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      const tableMetrics = await page.evaluate(() => {
        const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
        const wrappers = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid="md-table-wrapper"]'),
        );
        const compact = wrappers.find((w) => w.dataset.tableLayout === 'compact');
        const wide = wrappers.find((w) => w.dataset.tableLayout === 'scroll');
        const header = document.querySelector('main header');
        return {
          docOverflow,
          headerOverflow: header ? header.scrollWidth - header.clientWidth : 0,
          compactOverflow: compact ? compact.scrollWidth - compact.clientWidth : -1,
          compactCols: compact?.dataset.tableCols,
          wideOverflow: wide ? wide.scrollWidth - wide.clientWidth : -1,
          wideTag: wide?.tagName,
          wideAriaLabel: wide?.getAttribute('aria-label'),
          wideTabIndex: wide?.getAttribute('tabindex'),
        };
      });

      expect(tableMetrics.docOverflow, `vp ${vp.width} docOverflow`).toBeLessThanOrEqual(1);
      expect(tableMetrics.headerOverflow, `vp ${vp.width} headerOverflow`).toBeLessThanOrEqual(1);
      expect(tableMetrics.compactCols).toBe('3');
      expect(tableMetrics.compactOverflow, `vp ${vp.width} compact table`).toBeLessThanOrEqual(1);
      expect(tableMetrics.wideTag).toBe('SECTION');
      expect(tableMetrics.wideAriaLabel).toBe('数据表格，可横向滚动');
      expect(tableMetrics.wideTabIndex).toBe('0');
      if (vp.width <= 390) {
        expect(tableMetrics.wideOverflow, `vp ${vp.width} wide table scrolls`).toBeGreaterThan(20);
      }
    }

    // 窄屏 390px 与 360px 均可从更多菜单手动「移动到分类」，核对焦点归还、实际写入完成提示与刷新持久化
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('reader-more-btn').click();
    await page.getByTestId('reader-more-category-btn').click();
    await expect(page.getByTestId('reader-more-category-list')).toBeVisible();
    await page.getByTestId('reader-more-category-option-tools').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('reader-more-menu')).toBeHidden();
    await expect(page.getByTestId('reader-more-btn')).toBeFocused();
    await expect(page.getByTestId('vault-notice')).toContainText('已移至「开源工具」');
    await page.getByTestId('reader-more-btn').click();
    await expect(page.getByTestId('reader-more-category-btn')).toContainText('开源工具');
    await page.keyboard.press('Escape');

    await page.reload();
    await page.setViewportSize({ width: 360, height: 780 });
    await expect(page.getByTestId('reader-more-btn')).toBeVisible();
    await page.getByTestId('reader-more-btn').click();
    await expect(page.getByTestId('reader-more-category-btn')).toContainText('开源工具');
    await page.getByTestId('reader-more-category-btn').click();
    await page.getByTestId('reader-more-category-option-guides').click();
    await expect(page.getByTestId('reader-more-menu')).toBeHidden();
    await expect(page.getByTestId('reader-more-btn')).toBeFocused();
    await expect(page.getByTestId('vault-notice')).toContainText('已移至「教程攻略」');
    await page.getByTestId('reader-more-btn').click();
    await expect(page.getByTestId('reader-more-category-btn')).toContainText('教程攻略');
    await page.keyboard.press('Escape');

    await page.reload();
    await expect(page.getByTestId('reader-more-btn')).toBeVisible();
    await page.getByTestId('reader-more-btn').click();
    await expect(page.getByTestId('reader-more-category-btn')).toContainText('教程攻略');
    await page.keyboard.press('Escape');

    await page.close();
  });

  test('A03：旧夜间映射、旧 system+follow 跟随语义与独立性、位置保持、重启持久化与恢复默认', async ({
    extensionId,
  }) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dokeep-v16-a03-'));
    let ctx = await launchExtension(userDataDir);
    try {
      const page = await ctx.newPage();
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`chrome-extension://${extensionId}/vault.html#id=2001:1`);
      // 1) 验证旧版 theme: 'system' + readingTheme: 'follow' 在浅色系统下跟随为浅色，并保留全部排版字段
      await seedSyntheticStage1(page, {
        theme: 'system',
        reader: {
          fontFamily: 'serif',
          fontSize: 19,
          lineHeight: 1.78,
          paragraphGap: 12,
          contentWidth: 720,
          readingTheme: 'follow',
          expandAiSummary: true,
          autoShowOutline: true,
          rememberReadingPosition: true,
        },
      });
      await page.reload();
      await expect(page.locator('main')).toHaveAttribute('data-reader-theme', 'light');
      await expect(page.locator('main')).toHaveAttribute('data-reader-theme-pref', 'follow');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const main = document.querySelector('main');
            return main ? getComputedStyle(main).backgroundColor : '';
          }),
        )
        .toBe('rgb(250, 250, 249)');

      // 切换日/夜两档快捷按钮时旧版 follow 应动态跟随当前自选夜间色板（默认炭灰），且排版字段不被覆盖
      await page.getByRole('button', { name: /切换为夜间模式/ }).click();
      await expect(page.locator('main')).toHaveAttribute('data-reader-theme', 'charcoal');
      await expect(page.locator('main')).toHaveAttribute('data-reader-theme-pref', 'follow');
      await page.getByTestId('reader-typography-btn').click();
      await expect(page.getByTestId('reader-theme-follow-hint')).toBeVisible();
      await page.keyboard.press('Escape');

      // 2) 验证旧夜间值 'dark' 映射到 'classic-dark' 并保留全部排版参数
      await seedSyntheticStage1(page, {
        theme: 'dark',
        reader: {
          fontFamily: 'serif',
          fontSize: 19,
          lineHeight: 1.78,
          paragraphGap: 12,
          contentWidth: 720,
          readingTheme: 'dark', // 旧夜间值
          expandAiSummary: true,
          autoShowOutline: true,
          rememberReadingPosition: true,
        },
      });
      await page.reload();
      await expect(page.getByTestId('reader-article')).toBeVisible();
      await expect(page.locator('main')).toHaveAttribute('data-reader-theme', 'classic-dark');

      const initialVars = await page.evaluate(() => {
        const a = document.querySelector<HTMLElement>('[data-testid="reader-article"]');
        return {
          size: a?.style.getPropertyValue('--reader-font-size'),
          lh: a?.style.getPropertyValue('--reader-line-height'),
          gap: a?.style.getPropertyValue('--reader-para-gap'),
          maxWidth: a?.style.maxWidth,
          font: a?.style.getPropertyValue('--reader-font-family'),
        };
      });
      expect(initialVars.size).toBe('19px');
      expect(initialVars.lh).toBe('1.78');
      expect(initialVars.gap).toBe('12px');
      expect(initialVars.maxWidth).toBe('784px');
      expect(initialVars.font).toContain('serif');

      // 滚动到中段并验证切主题、字号、专注模式仍锚定在同一段附近 (<32px)
      const anchor = page.locator('[data-md-anchor="paragraph"]').nth(6);
      await anchor.evaluate((el) => {
        const pane = document.querySelector('[data-testid="vault-reader-pane"]');
        if (!pane) return;
        pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 80;
      });
      const getRelTop = () =>
        anchor.evaluate((el) => {
          const pane = document.querySelector('[data-testid="vault-reader-pane"]');
          if (!pane) return 0;
          return el.getBoundingClientRect().top - pane.getBoundingClientRect().top;
        });
      await expect.poll(async () => Math.abs((await getRelTop()) - 80)).toBeLessThan(12);
      const beforeSwitch = await getRelTop();

      await page.getByTestId('reader-typography-btn').click();
      await page.getByTestId('reader-theme-warm-night').click();
      await expect.poll(async () => Math.abs((await getRelTop()) - beforeSwitch)).toBeLessThan(32);

      await page.getByTestId('reader-size-21').click();
      await expect.poll(async () => Math.abs((await getRelTop()) - beforeSwitch)).toBeLessThan(32);
      await page.keyboard.press('Escape');

      await page.keyboard.press('f');
      await expect(page.getByTestId('vault-fullpage')).toHaveAttribute('data-focus-mode', 'true');
      await expect.poll(async () => Math.abs((await getRelTop()) - beforeSwitch)).toBeLessThan(32);
      await page.keyboard.press('Escape');

      // 显式选择 warm-night 后切换日/夜两档应保持阅读主题独立
      await page.getByRole('button', { name: /切换为白天模式/ }).click();
      await expect(page.locator('main')).toHaveAttribute('data-reader-theme', 'warm-night');

      // 设置中心同步校验
      await page.goto(`chrome-extension://${extensionId}/options.html#reading`);
      await expect(page.getByTestId('setting-reader-theme-warm-night')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByTestId('setting-reader-size-21')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByTestId('setting-reader-font-serif')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByTestId('setting-reader-lh-1_78')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByTestId('setting-reader-gap-12')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByTestId('setting-reader-width-720')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await ctx.close();

      // 真实重启浏览器上下文后验证偏好持久化
      ctx = await launchExtension(userDataDir);
      const restarted = await ctx.newPage();
      await restarted.setViewportSize({ width: 1440, height: 900 });
      await restarted.goto(`chrome-extension://${extensionId}/vault.html#id=2001:1`);
      await expect(restarted.locator('main')).toHaveAttribute('data-reader-theme', 'warm-night');
      await restarted.getByTestId('reader-typography-btn').click();
      await expect(restarted.getByTestId('reader-size-21')).toHaveAttribute('aria-pressed', 'true');

      // 用户主动恢复默认后应恢复为「跟随插件主题」并匹配当前全局白天主题（light）
      await restarted.getByTestId('reader-typo-reset-btn').click();
      await expect(restarted.locator('main')).toHaveAttribute('data-reader-theme-pref', 'follow');
      await expect(restarted.locator('main')).toHaveAttribute('data-reader-theme', 'light');
      await expect(restarted.getByTestId('reader-size-17')).toHaveAttribute('aria-pressed', 'true');
      await expect(restarted.getByTestId('reader-lh-1_65')).toHaveAttribute('aria-pressed', 'true');
      await expect(restarted.getByTestId('reader-gap-15')).toHaveAttribute('aria-pressed', 'true');
      await expect(restarted.getByTestId('reader-width-820')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await restarted.close();
    } finally {
      await ctx.close().catch(() => undefined);
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
