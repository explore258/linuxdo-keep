import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const EVIDENCE_DIR =
  process.env.DOKEEP_STAGE2_EVIDENCE_DIR ||
  path.resolve(import.meta.dirname, '../../test-results/stage2-evidence');

async function setTheme(page: Page, target: 'dark' | 'light') {
  const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  if ((target === 'dark' && !isDark) || (target === 'light' && isDark)) {
    await page.getByRole('button', { name: /^切换为(?:白天|夜间)模式/ }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(target === 'dark');
  }
}

test('首行缩进即时切换、跨阅读器保留并可重置', async ({ context, extensionId }) => {
  const origin = `chrome-extension://${extensionId}`;
  const page = await context.newPage();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`${origin}/vault.html`);
  await expect(page.getByTestId('vault-fullpage')).toBeVisible();
  await seedStage2SyntheticLibrary(page);
  await page.reload();

  const long = page.locator('p[data-md-indent="long"]').first();
  const mediumLong = page.getByText(
    '四十五字中文长段测试：在常规阅读版心下已经折行成两行，因此开启仅长段模式时应当自动触发首行缩进。',
    { exact: true },
  );
  const softLead = page.locator('.dokeep-para-line', { hasText: '软换行多段导语：' });
  const softLong1 = page.locator('.dokeep-para-line', {
    hasText:
      '第一条软换行长正文：论坛单回车换行后依然属于同一段落，但视觉上是独立自然段，应当自动缩进。',
  });
  const softLong2 = page.locator('.dokeep-para-line', {
    hasText:
      '第二条软换行长正文：紧跟在上一条长正文后的第二个换行段落同样应当独立缩进，不再贴边对齐。',
  });
  const detailsBox = page.locator('[data-testid="md-details"]').first();
  await detailsBox.locator('summary').click();
  const detailsLong = detailsBox.locator('p[data-md-indent="long"]').first();
  const standaloneLink = page.locator('p', { hasText: '独立参考链接' }).first();
  const quotePara = page.locator('blockquote p').first();
  const listItem = page.locator('ul > li').first();
  const short = page.getByText('主楼先完成基础环境检查与目录初始化。', { exact: true });

  await expect(long).toHaveCSS('text-indent', '0px');
  await expect(mediumLong).toHaveCSS('text-indent', '0px');
  await expect(softLong1).toHaveCSS('text-indent', '0px');
  await expect(softLong2).toHaveCSS('text-indent', '0px');
  await expect(detailsLong).toHaveCSS('text-indent', '0px');

  await page.getByTestId('reader-typography-btn').click();
  await page.getByRole('button', { name: '仅长段' }).press('Enter');
  const indent = await long.evaluate(
    (p) => `${String(2 * parseFloat(getComputedStyle(p).fontSize))}px`,
  );
  await expect(long).toHaveCSS('text-indent', indent);
  await expect(mediumLong).toHaveCSS('text-indent', indent);
  await expect(softLong1).toHaveCSS('text-indent', indent);
  await expect(softLong2).toHaveCSS('text-indent', indent);
  await expect(detailsLong).toHaveCSS('text-indent', indent);
  await expect(short).toHaveCSS('text-indent', '0px');
  await expect(softLead).toHaveCSS('text-indent', '0px');
  await expect(standaloneLink).toHaveCSS('text-indent', '0px');
  await expect(quotePara).toHaveCSS('text-indent', '0px');
  await expect(listItem).toHaveCSS('text-indent', '0px');

  await page.reload();
  await expect(long).toHaveCSS('text-indent', indent);
  await expect(mediumLong).toHaveCSS('text-indent', indent);
  await expect(softLong1).toHaveCSS('text-indent', indent);
  await expect(softLong2).toHaveCSS('text-indent', indent);
  const side = await context.newPage();
  await side.setViewportSize({ width: 380, height: 720 });
  await side.goto(`${origin}/sidepanel.html`);
  await side.getByTestId('bookmark-card').filter({ hasText: '多楼连读长文' }).first().click();
  const floors = side.getByTestId('snapshot-viewer-floor-section');
  await expect(floors).toHaveCount(2);
  await expect(floors.first().locator('p[data-md-indent="long"]').first()).toHaveCSS(
    'text-indent',
    indent,
  );
  await expect(
    floors.first().locator('.dokeep-para-line[data-md-indent="long"]').first(),
  ).toHaveCSS('text-indent', indent);
  await expect(floors.last().locator('p[data-md-indent="long"]').first()).toHaveCSS(
    'text-indent',
    indent,
  );

  await page.getByTestId('reader-typography-btn').click();
  await expect(page.getByRole('button', { name: '仅长段' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: '所有正文段落' }).click();
  await expect(short).toHaveCSS('text-indent', indent);
  await expect(softLead).toHaveCSS('text-indent', indent);
  await expect(standaloneLink).toHaveCSS('text-indent', '0px');
  await expect(quotePara).toHaveCSS('text-indent', '0px');
  await expect(listItem).toHaveCSS('text-indent', '0px');
  await page.getByTestId('reader-typo-reset-btn').click();
  await expect(long).toHaveCSS('text-indent', '0px');
  await expect(mediumLong).toHaveCSS('text-indent', '0px');
  await expect(softLong1).toHaveCSS('text-indent', '0px');
  await expect(short).toHaveCSS('text-indent', '0px');
});

async function seedStage2SyntheticLibrary(page: Page) {
  const filler = (label: string, count: number) =>
    Array.from(
      { length: count },
      (_, idx) =>
        `${label} 第 ${idx + 1} 段：用于构造足够滚动高度的合成精读段落，确保切换排版、进入专注模式或返回原阅读视图时能够精确校验锚点保持。`,
    ).join('\n\n');

  const multiFloorMainMd = [
    '## 安装步骤',
    '',
    '主楼先完成基础环境检查与目录初始化。',
    '',
    '四十五字中文长段测试：在常规阅读版心下已经折行成两行，因此开启仅长段模式时应当自动触发首行缩进。',
    '',
    [
      '软换行多段导语：',
      '第一条软换行长正文：论坛单回车换行后依然属于同一段落，但视觉上是独立自然段，应当自动缩进。',
      '第二条软换行长正文：紧跟在上一条长正文后的第二个换行段落同样应当独立缩进，不再贴边对齐。',
    ].join('\n'),
    '',
    '[独立参考链接](https://example.com/indent-ref)',
    '',
    '> 引用块内的长正文内容虽然字数超过门槛，但在任何缩进模式下都应当保持左侧对齐不额外缩进。',
    '',
    '- 列表项内的长正文内容虽然字数超过门槛，但在任何缩进模式下都应当保持自然列表缩进不额外叠加。',
    '',
    ':::details 折叠块内长段验证',
    '折叠块内的长正文内容在展开阅读时属于完整自然段，因此开启仅长段模式后同样应当自动首行缩进。',
    ':::',
    '',
    filler('主楼前置说明', 4),
    '',
    '### 依赖版本核对',
    '',
    '确认 Node 20+ 与 Docker Compose v2 已就绪。',
    '',
    '## 核心配置',
    '',
    '主楼配置项说明与默认安全边界。',
    '',
    filler('主楼配置细节', 4),
  ].join('\n');

  const multiFloorReplyMd = [
    '## 安装步骤',
    '',
    '这是第 #3 楼补充的实操安装步骤，用于验证多楼重名标题在大纲中分别精准定位到对应楼层。',
    '',
    filler('三楼实操补充', 5),
    '',
    '### 三楼性能调优',
    '',
    '在三楼记录最终生效的并发参数与缓存策略。',
    '',
    '#### 监控指标检查',
    '',
    '确认 P99 延迟与内存占用均处于安全水位。',
    '',
    filler('三楼收尾说明', 10),
  ].join('\n');

  const tutorialMd = [
    '## [#p-10-env](#p-10-env) 环境准备',
    '',
    '请先阅读 [【教程】[2026] Docker 部署指南](https://example.com/docker-2026) 并核对本机内核版本。',
    '',
    '### [](https://linux.do/t/96101#step-1) 容器编排与嵌套引用',
    '',
    '> 一级引用：建议先在隔离目录验证 compose 配置。',
    '> > 二级嵌套引用：切勿直接在生产卷上覆盖旧数据库文件。',
    '',
    '1. 拉取基础镜像并核对校验和',
    '2. 生成只读挂载目录与环境变量文件',
    '3. 执行健康检查确认服务端口可用',
    '',
    '- 配套检查：日志轮转开启',
    '- 配套检查：仅监听回环地址',
    '',
    '## 常用命令与长行代码',
    '',
    '```bash',
    'docker compose --project-name dokeep-isolated-stack --env-file ./.env.staging up -d --build --remove-orphans --wait --wait-timeout 120 && docker compose ps --format table',
    '```',
    '',
    '## 参数对照表',
    '',
    '| 参数名 | 默认值 | 推荐生产值 | 影响范围 | 变更生效方式 | 备注说明 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| MAX_WORKERS | 2 | 8 | 任务调度线程池 | 重启生效 | 建议不超过 CPU 物理核心数 |',
    '| CACHE_TTL_SECONDS | 60 | 300 | 查询结果缓存 | 热重载生效 | 长文快照建议适当放宽 |',
    '| SNAPSHOT_COMPRESSION | gzip | gzip | 离线快照存储 | 下次写入生效 | 保持向后兼容旧版索引 |',
    '',
    '## 示意图与无图降级验证',
    '',
    '![](https://img.example.invalid/tutorial-cover.png)',
    '',
    '图片下方补充说明文字，开启无图模式后不应发出外链图片请求。',
  ].join('\n');

  const checklistMd = [
    '## 核心工具清单',
    '',
    '这里整理一批日常高频使用的轻量工具，短行推荐保持自然段落与清晰间距。',
    '',
    '推荐入口：[[置顶] 免费工具合集](https://example.com/tools-index)',
    '终端效率：Ghostty + Starship + zoxide，冷启动几乎零等待。',
    '离线阅读：DoKeep 本地快照 + 全文检索，原帖失效也能随时复查。',
    '网络抓包：Proxyman / Charles 按需按域过滤，减少噪音干扰。',
    '',
    '## 分场景选型速查',
    '',
    '| 场景 | 首选方案 | 备选方案 | 离线可用 | 特点 |',
    '| --- | --- | --- | --- | --- |',
    '| 文档检索 | Ripgrep | ugrep | 是 | 毫秒级正则全文扫描 |',
    '| 终端复用 | tmux | Zellij | 是 | 会话持久化稳定 |',
    '| 笔记归档 | Obsidian | Logseq | 是 | 纯 Markdown 资产可控 |',
    '',
    '## 快速安装片段',
    '',
    '```bash',
    'winget install BurntSushi.ripgrep.MSVC',
    '```',
  ].join('\n');

  const deletedAliveMd = [
    '## 离线快照保护验证',
    '',
    '该帖子原链接已返回 404，但本地离线快照依旧完整可读。',
    '',
    '- 离线正文完整保留',
    '- 顶部显示 404 保护状态标识',
  ].join('\n');

  const pack = (md: string) => ({
    compressed: Array.from(gzipSync(md)),
    rawLen: md.length,
  });

  await page.evaluate(
    async ({ snaps }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
      tx.objectStore('bookmarks').clear();
      tx.objectStore('snapshots').clear();

      const now = Date.now();
      const records = [
        {
          id: '96001:1',
          topicId: 96001,
          postNumber: 1,
          title: '多楼连读长文：容器化部署与三楼实操调优全记录',
          author: 'ops_master',
          discourseCategory: '开发调优',
          discourseTags: ['docker', 'deploy'],
          folderId: 'guides',
          tags: ['教程', '容器'],
          summary:
            '主楼给出标准部署流程与目录结构，三楼补充生产环境的重名安装步骤与性能参数调优清单。',
          note: '',
          url: 'https://linux.do/t/topic/96001/1',
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [{ label: '官方 Compose 文档', url: 'https://example.com/compose' }],
          aiStatus: 'done',
          aliveStatus: 'alive',
          readStatus: 'read',
          starred: true,
          source: 'inpage',
          createdAt: now - 10_000,
          postCreatedAt: now - 86_400_000 * 3,
          updatedAt: now - 5_000,
          hasSnapshot: true,
          snapshotSizeBytes: snaps.multiMain.compressed.length,
        },
        {
          id: '96001:3',
          topicId: 96001,
          postNumber: 3,
          title: '多楼连读长文：容器化部署与三楼实操调优全记录',
          author: 'perf_helper',
          discourseCategory: '开发调优',
          discourseTags: ['docker', 'perf'],
          folderId: 'guides',
          tags: ['调优'],
          summary:
            '这是一段较长的三楼 AI 摘要，用来验证在多楼层精读卡片中「AI 摘要」标题标签始终横向展示，绝不会被右侧长文本挤压成竖排单字折行。',
          note: '',
          url: 'https://linux.do/t/topic/96001/3',
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'done',
          aliveStatus: 'alive',
          readStatus: 'read',
          starred: false,
          source: 'native-import',
          createdAt: now - 20_000,
          importedAt: now - 18_000,
          postCreatedAt: now - 86_400_000 * 2,
          updatedAt: now - 4_000,
          hasSnapshot: true,
          snapshotSizeBytes: snaps.multiReply.compressed.length,
        },
        {
          id: '96101:1',
          topicId: 96101,
          postNumber: 1,
          title: '【教程】[2026] Docker 离线环境部署与旧快照渲染验收样本',
          author: 'doc_author',
          discourseCategory: '开发调优',
          discourseTags: ['docker', 'tutorial'],
          folderId: 'guides',
          tags: ['教程', 'Docker'],
          summary:
            '覆盖嵌套方括号链接、旧快照锚点清理、嵌套引用、有序无序列表、宽表格、长代码与无图模式。',
          note: '',
          url: 'https://linux.do/t/topic/96101/1',
          contentType: 'guide',
          timeliness: 'evergreen',
          extractedLinks: [{ label: 'Docker 部署指南', url: 'https://example.com/docker-2026' }],
          aiStatus: 'done',
          aliveStatus: 'alive',
          readStatus: 'read',
          starred: false,
          source: 'native-import',
          createdAt: now - 30_000,
          importedAt: now - 25_000,
          postCreatedAt: now - 86_400_000 * 5,
          updatedAt: now - 20_000,
          hasSnapshot: true,
          snapshotSizeBytes: snaps.tutorial.compressed.length,
        },
        {
          id: '96102:1',
          topicId: 96102,
          postNumber: 1,
          title: '2026 开发者高效软件与离线工具精选清单',
          author: 'tool_curator',
          discourseCategory: '搞七捻三',
          discourseTags: ['tools', 'checklist'],
          folderId: 'tools',
          tags: ['清单', '工具'],
          summary: '连续短行软件推荐段落与分场景对比速查表，用于对比教程与软件清单的版式表现。',
          note: '',
          url: 'https://linux.do/t/topic/96102/1',
          contentType: 'tool',
          timeliness: 'evergreen',
          extractedLinks: [{ label: '工具合集索引', url: 'https://example.com/tools-index' }],
          aiStatus: 'done',
          aliveStatus: 'alive',
          readStatus: 'read',
          starred: false,
          source: 'inpage',
          createdAt: now - 40_000,
          postCreatedAt: now - 86_400_000 * 4,
          updatedAt: now - 35_000,
          hasSnapshot: true,
          snapshotSizeBytes: snaps.checklist.compressed.length,
        },
        {
          id: '96103:1',
          topicId: 96103,
          postNumber: 1,
          title: '暂无正文快照样本：仅保留原帖摘要与恢复入口',
          author: 'fallback_user',
          discourseCategory: '资源荟萃',
          discourseTags: ['snapshot'],
          folderId: 'resources',
          tags: ['降级'],
          summary: '',
          excerpt: '这是导入时仅保留的简要摘要文本，用于验证无快照时的降级提示与补抓入口。',
          note: '',
          url: 'https://linux.do/t/topic/96103/1',
          contentType: 'resource',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'done',
          aliveStatus: 'alive',
          readStatus: 'read',
          starred: false,
          source: 'native-import',
          createdAt: now - 50_000,
          importedAt: now - 45_000,
          updatedAt: now - 45_000,
          hasSnapshot: false,
          snapshotSizeBytes: 0,
        },
        {
          id: '96104:1',
          topicId: 96104,
          postNumber: 1,
          title: '原帖已 404 但保留完整离线快照的存档帖子',
          author: 'archive_user',
          discourseCategory: '前沿快讯',
          discourseTags: ['archive'],
          folderId: 'resources',
          tags: ['离线保护'],
          summary: '原帖删除后仍可通过离线快照完整精读。',
          note: '',
          url: 'https://linux.do/t/topic/96104/1',
          contentType: 'news',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'done',
          aliveStatus: 'deleted',
          readStatus: 'read',
          starred: false,
          source: 'inpage',
          createdAt: now - 60_000,
          postCreatedAt: now - 86_400_000 * 10,
          updatedAt: now - 55_000,
          hasSnapshot: true,
          snapshotSizeBytes: snaps.deletedAlive.compressed.length,
        },
        {
          id: '96005:1',
          topicId: 96005,
          postNumber: 1,
          title: '待审核队列样本：用于验证切视图后返回上次阅读',
          author: 'review_user',
          discourseCategory: '前沿快讯',
          discourseTags: ['ai'],
          folderId: 'inbox',
          tags: [],
          summary: '',
          note: '',
          url: 'https://linux.do/t/topic/96005/1',
          contentType: 'news',
          timeliness: 'evergreen',
          extractedLinks: [],
          aiStatus: 'review',
          aiSuggestion: {
            folderName: '开源工具',
            isNewFolder: false,
            tags: ['工具'],
            summary: '待审核建议摘要',
            contentType: 'tool',
            timeliness: 'evergreen',
            confidence: 0.88,
          },
          aliveStatus: 'alive',
          readStatus: 'unread',
          starred: false,
          source: 'inpage',
          createdAt: now - 70_000,
          updatedAt: now - 65_000,
          hasSnapshot: false,
          snapshotSizeBytes: 0,
        },
      ];

      for (const rec of records) {
        tx.objectStore('bookmarks').put(rec);
      }

      const snapMap: Array<[string, { compressed: number[]; rawLen: number }]> = [
        ['96001:1', snaps.multiMain],
        ['96001:3', snaps.multiReply],
        ['96101:1', snaps.tutorial],
        ['96102:1', snaps.checklist],
        ['96104:1', snaps.deletedAlive],
      ];
      for (const [bookmarkId, snap] of snapMap) {
        tx.objectStore('snapshots').put({
          bookmarkId,
          compressed: new Uint8Array(snap.compressed),
          rawCharCount: snap.rawLen,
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
    {
      snaps: {
        multiMain: pack(multiFloorMainMd),
        multiReply: pack(multiFloorReplyMd),
        tutorial: pack(tutorialMd),
        checklist: pack(checklistMd),
        deletedAlive: pack(deletedAliveMd),
      },
    },
  );
}

test.describe('v1.5.0 阶段 2 阅读器实装验收（T03 / T04 / T09）', () => {
  test.beforeAll(() => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  });

  test('T03：多楼层精读、批注防丢、排版与暖纸作用域、停靠/覆盖大纲、专注与返回原阅读位置', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(90_000);
    const origin = `chrome-extension://${extensionId}`;
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1920, height: 1080 });
    await vaultPage.goto(`${origin}/vault.html`);
    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();

    await seedStage2SyntheticLibrary(vaultPage);
    await vaultPage.reload();
    await setTheme(vaultPage, 'dark');

    // 默认选中第一篇多楼连读长文（96001:1 + 96001:3）
    await expect(vaultPage.getByTestId('multi-floor-reader')).toBeVisible();

    // 1. 核对三楼 AI 摘要标题绝不竖排挤碎（宽度 > 高度）
    const floor3Section = vaultPage.locator(
      '[data-testid="reader-floor-section"][data-floor-id="96001:3"]',
    );
    const floor3SummaryLabel = floor3Section.locator('strong', { hasText: 'AI 摘要' });
    await expect(floor3SummaryLabel).toBeVisible();
    const labelBox = await floor3SummaryLabel.boundingBox();
    expect(labelBox).toBeTruthy();
    expect(labelBox!.width).toBeGreaterThan(labelBox!.height);

    // 2. 1920x1080 宽屏下停靠大纲自动打开，且关闭后归还宽度
    const tocPanel = vaultPage.getByTestId('reader-toc-panel');
    await expect(tocPanel).toBeVisible();
    await expect(tocPanel).toHaveAttribute('data-outline-mode', 'docked');
    const readerWidthWithDocked = await vaultPage
      .getByTestId('vault-reader-pane')
      .evaluate((el) => el.clientWidth);
    await vaultPage.getByTestId('outline-close-btn').click();
    await expect(tocPanel).toHaveCount(0);
    const readerWidthWithoutDocked = await vaultPage
      .getByTestId('vault-reader-pane')
      .evaluate((el) => el.clientWidth);
    expect(readerWidthWithoutDocked - readerWidthWithDocked).toBeGreaterThanOrEqual(200);

    // 重新打开停靠大纲并点击三楼重名标题「安装步骤」精确定位到 #3
    await vaultPage.getByTestId('reader-toc-btn').click();
    await expect(tocPanel).toBeVisible();
    const floor3OutlineBtn = tocPanel.locator(
      '[data-testid="outline-item-btn"][data-heading-id="floor-96001:3-md-heading-0"]',
    );
    await expect(floor3OutlineBtn).toBeVisible();
    await floor3OutlineBtn.click();

    await expect
      .poll(async () =>
        vaultPage.evaluate(() => {
          const pane = document.querySelector('[data-testid="vault-reader-pane"]');
          const heading = document.getElementById('floor-96001:3-md-heading-0');
          if (!pane || !heading) return 9999;
          return Math.abs(heading.getBoundingClientRect().top - pane.getBoundingClientRect().top);
        }),
      )
      .toBeLessThan(120);

    const scrollAtFloor3 = await vaultPage
      .getByTestId('vault-reader-pane')
      .evaluate((el) => el.scrollTop);
    expect(scrollAtFloor3).toBeGreaterThan(200);

    // 3. 在三楼写入批注后定位到三楼第 6 段（顶部距阅读视口约 80px），严格校验专注、Aa 调字号/版心与返回原位时同一段落相对偏移 < 32px
    await floor3Section.getByTestId('floor-more-btn').click();
    await vaultPage.getByTestId('floor-note-btn').click();
    const floor3NoteInput = floor3Section.getByTestId('floor-note-input');
    await floor3NoteInput.fill('三楼实操备忘：先检查并发阈值');
    await floor3NoteInput.blur();

    const anchorParagraph = floor3Section.locator('[data-md-anchor="paragraph"]').nth(5);
    const getParagraphRelTop = () =>
      anchorParagraph.evaluate((el) => {
        const pane = document.querySelector('[data-testid="vault-reader-pane"]');
        if (!pane) return Number.NaN;
        return el.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      });

    await anchorParagraph.evaluate((el) => {
      const pane = document.querySelector('[data-testid="vault-reader-pane"]');
      if (!pane) return;
      pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 80;
    });
    await expect.poll(async () => Math.abs((await getParagraphRelTop()) - 80)).toBeLessThan(12);
    const relTopBeforeFocus = await getParagraphRelTop();

    // 失焦后直接按 F 进入专注模式，校验同一段落相对偏移 < 32px
    await vaultPage.keyboard.press('f');
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-focus-mode',
      'true',
    );
    await expect
      .poll(async () => Math.abs((await getParagraphRelTop()) - relTopBeforeFocus))
      .toBeLessThan(32);

    // 1366 专注模式多楼截图留档
    await vaultPage.setViewportSize({ width: 1366, height: 768 });
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, '05-multifloor-focus-1366.png'),
    });
    await vaultPage.setViewportSize({ width: 1920, height: 1080 });

    // 按 Esc 退出专注模式，校验同一段落相对偏移 < 32px
    const relTopBeforeExitFocus = await getParagraphRelTop();
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-focus-mode',
      'false',
    );
    await expect
      .poll(async () => Math.abs((await getParagraphRelTop()) - relTopBeforeExitFocus))
      .toBeLessThan(32);

    // 4. 重新将目标段落停在阅读视口 ~80px 处，打开 Aa 从 17 改 21（含连点字体/版心/暖纸），严格验证同一段落相对偏移 < 32px
    await anchorParagraph.evaluate((el) => {
      const pane = document.querySelector('[data-testid="vault-reader-pane"]');
      if (!pane) return;
      pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 80;
    });
    await expect.poll(async () => Math.abs((await getParagraphRelTop()) - 80)).toBeLessThan(12);
    const relTopBeforeTypo = await getParagraphRelTop();

    await vaultPage.getByTestId('reader-typography-btn').click();
    await expect(vaultPage.getByTestId('reader-typography-menu')).toBeVisible();
    await vaultPage.getByTestId('reader-size-21').click();
    await expect
      .poll(async () => Math.abs((await getParagraphRelTop()) - relTopBeforeTypo))
      .toBeLessThan(32);

    const relTopBeforeBurst = await getParagraphRelTop();
    await vaultPage.getByTestId('reader-font-serif').click();
    await vaultPage.getByTestId('reader-size-19').click();
    await vaultPage.getByTestId('reader-width-860').click();
    await vaultPage.getByTestId('reader-theme-paper').click();

    await expect(vaultPage.getByTestId('reader-font-serif')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(vaultPage.getByTestId('reader-size-19')).toHaveAttribute('aria-pressed', 'true');
    await expect(vaultPage.getByTestId('reader-width-860')).toHaveAttribute('aria-pressed', 'true');
    await expect(vaultPage.getByTestId('reader-theme-paper')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect
      .poll(async () =>
        vaultPage.evaluate(async () => {
          const storage = (
            globalThis as unknown as {
              chrome: {
                storage: { local: { get: (k: string) => Promise<Record<string, unknown>> } };
              };
            }
          ).chrome.storage.local;
          const bag = (await storage.get('dokeep_settings_v1')) as {
            dokeep_settings_v1?: {
              reader?: {
                fontFamily?: string;
                fontSize?: number;
                contentWidth?: number | string;
                readingTheme?: string;
              };
            };
          };
          const r = bag.dokeep_settings_v1?.reader;
          return `${r?.fontFamily}-${r?.fontSize}-${r?.contentWidth}-${r?.readingTheme}`;
        }),
      )
      .toBe('serif-19-860-paper');

    await expect
      .poll(async () => Math.abs((await getParagraphRelTop()) - relTopBeforeBurst))
      .toBeLessThan(32);

    const themeScope = await vaultPage.evaluate(() => {
      const main = document.querySelector('main');
      const aside = document.querySelector('aside');
      const list = document.querySelector('[data-testid="vault-list-pane"]');
      const article = document.querySelector(
        '[data-testid="reader-article"]',
      ) as HTMLElement | null;
      return {
        mainBg: main ? getComputedStyle(main).backgroundColor : '',
        asideBg: aside ? getComputedStyle(aside).backgroundColor : '',
        listBg: list ? getComputedStyle(list).backgroundColor : '',
        fontSizeVar: article?.style.getPropertyValue('--reader-font-size') ?? '',
        maxWidth: article?.style.maxWidth ?? '',
      };
    });
    expect(themeScope.mainBg).toBe('rgb(241, 234, 217)');
    expect(themeScope.asideBg).not.toBe('rgb(241, 234, 217)');
    expect(themeScope.listBg).not.toBe('rgb(241, 234, 217)');
    expect(themeScope.fontSizeVar).toBe('19px');
    expect(themeScope.maxWidth).toBe('924px');

    // 等待暖纸主题色过渡稳定后再留档截图，并校验最终按钮高亮与颜色
    await expect
      .poll(() =>
        vaultPage.evaluate(() => {
          const catBtn = document.querySelector('[data-testid="reader-category-btn"]');
          return catBtn ? getComputedStyle(catBtn).color : '';
        }),
      )
      .toBe('rgb(48, 41, 29)');

    // 暖纸 + Aa 排版弹层打开截图
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, '04-warm-paper-typography-menu.png'),
    });
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('reader-typography-menu')).toHaveCount(0);

    // 5. 切到 AI 待审核视图，再点击「返回上次阅读」回到多楼层原段落（相对偏移 < 32px）且三楼批注已持久化
    const relTopBeforeLeave = await getParagraphRelTop();
    await vaultPage.getByTestId('nav-review').click();
    await expect(vaultPage.getByTestId('reader-return-bar')).toBeVisible();
    await vaultPage.getByTestId('reader-return-btn').click();
    await expect(vaultPage.getByTestId('multi-floor-reader')).toBeVisible();

    await expect
      .poll(async () => Math.abs((await getParagraphRelTop()) - relTopBeforeLeave))
      .toBeLessThan(32);

    // 校验三楼批注默认折叠但保留预览，展开后确认已落盘，且未串到主楼
    const floor1Section = vaultPage.locator(
      '[data-testid="reader-floor-section"][data-floor-id="96001:1"]',
    );
    await expect(floor3Section.getByTestId('floor-note-input')).toHaveCount(0);
    await expect(floor3Section.getByTestId('floor-note-preview')).toContainText(
      '三楼实操备忘：先检查并发阈值',
    );
    await floor3Section.getByTestId('floor-note-preview').click();
    await expect(floor3Section.getByTestId('floor-note-input')).toHaveValue(
      '三楼实操备忘：先检查并发阈值',
    );
    await expect(floor1Section.getByTestId('floor-note-input')).toHaveCount(0);

    // 6. 核对时间与快照详情展开 + AI 摘要折叠/展开
    await vaultPage.getByTestId('reader-meta-toggle').click();
    await expect(vaultPage.getByTestId('reader-time-details')).toBeVisible();
    await expect(vaultPage.getByTestId('reader-time-details')).toContainText('离线快照');

    const aiSummaryBox = vaultPage.getByTestId('reader-ai-summary');
    await expect(aiSummaryBox).toHaveAttribute('data-open', 'true');
    await vaultPage.getByTestId('reader-ai-summary-toggle').click();
    await expect(aiSummaryBox).toHaveAttribute('data-open', 'false');
    await vaultPage.getByTestId('reader-ai-summary-toggle').click();
    await expect(aiSummaryBox).toHaveAttribute('data-open', 'true');

    // 7. 缩窄至 1024x768（阅读区 < 960px），大纲自动切换为覆盖抽屉，Esc 归还焦点到目录按钮
    await vaultPage.setViewportSize({ width: 1024, height: 768 });
    await expect(vaultPage.getByTestId('reader-toc-btn')).toBeVisible();
    // 若当前停靠关闭/自动收起，点击打开覆盖大纲
    if ((await vaultPage.getByTestId('reader-toc-panel').count()) === 0) {
      await vaultPage.getByTestId('reader-toc-btn').click();
    }
    await expect(vaultPage.getByTestId('reader-toc-panel')).toHaveAttribute(
      'data-outline-mode',
      'overlay',
    );
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, '06-overlay-outline-1024.png'),
    });
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('reader-toc-panel')).toHaveCount(0);
    await expect
      .poll(() => vaultPage.evaluate(() => document.activeElement?.getAttribute('data-testid')))
      .toBe('reader-toc-btn');

    // 缩放后分类与更多菜单仍锚定在视口内并支持 Esc 归还焦点
    await vaultPage.getByTestId('reader-category-btn').click();
    const catBox = await vaultPage.getByTestId('reader-category-menu').boundingBox();
    expect(catBox).toBeTruthy();
    expect(catBox!.x).toBeGreaterThanOrEqual(0);
    expect(catBox!.x + catBox!.width).toBeLessThanOrEqual(1024);
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('reader-category-menu')).toHaveCount(0);

    await vaultPage.getByTestId('reader-more-btn').click();
    const moreBox = await vaultPage.getByTestId('reader-more-menu').boundingBox();
    expect(moreBox).toBeTruthy();
    expect(moreBox!.x + moreBox!.width).toBeLessThanOrEqual(1024);
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('reader-more-menu')).toHaveCount(0);

    await vaultPage.close();
  });

  test('T04：教程与软件清单实装渲染对比、代码复制与局部滚动、无图零外链请求、快照缺失与 404 可读', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(90_000);
    const origin = `chrome-extension://${extensionId}`;
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1920, height: 1080 });
    await vaultPage.goto(`${origin}/vault.html`);
    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();

    await seedStage2SyntheticLibrary(vaultPage);
    await vaultPage.reload();
    await setTheme(vaultPage, 'dark');

    // 先切换到教程样本（96101:1）
    await vaultPage
      .getByTestId('vault-list-item')
      .filter({ hasText: 'Docker 离线环境部署与旧快照渲染验收样本' })
      .first()
      .click();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('环境准备');

    // 校验教程渲染细节
    const tutorialChecks = await vaultPage.evaluate(() => {
      const article = document.querySelector('[data-testid="reader-article"]')!;
      const links = Array.from(article.querySelectorAll('a')).map((a) => ({
        text: a.textContent ?? '',
        href: a.getAttribute('href') ?? '',
      }));
      const headings = Array.from(article.querySelectorAll('h2, h3')).map(
        (h) => h.textContent ?? '',
      );
      const nestedQuotes = article.querySelectorAll('blockquote blockquote').length;
      const olCount = article.querySelectorAll('ol').length;
      const ulCount = article.querySelectorAll('ul').length;
      const codePre = article.querySelector('[data-testid="md-code-block"] pre');
      const tableWrap = article.querySelector('[data-testid="md-table-wrapper"]');
      const img = article.querySelector('img');
      return {
        links,
        headings,
        nestedQuotes,
        olCount,
        ulCount,
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
        codeLocalScroll: codePre ? codePre.scrollWidth > codePre.clientWidth : false,
        tableExists: Boolean(tableWrap),
        imgAlt: img?.getAttribute('alt') ?? '',
      };
    });

    expect(tutorialChecks.links.some((l) => l.text === '【教程】[2026] Docker 部署指南')).toBe(
      true,
    );
    expect(tutorialChecks.headings).toContain('环境准备');
    expect(tutorialChecks.headings).toContain('容器编排与嵌套引用');
    expect(tutorialChecks.headings.join('|')).not.toContain('#p-10-env');
    expect(tutorialChecks.nestedQuotes).toBeGreaterThanOrEqual(1);
    expect(tutorialChecks.olCount).toBe(1);
    expect(tutorialChecks.ulCount).toBe(1);
    expect(tutorialChecks.pageOverflow).toBe(false);
    expect(tutorialChecks.codeLocalScroll).toBe(true);
    expect(tutorialChecks.tableExists).toBe(true);
    expect(tutorialChecks.imgAlt).toBe('图片');

    // 代码一键复制验证
    await vaultPage.evaluate(() => {
      (window as unknown as { __copiedText?: string }).__copiedText = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            (window as unknown as { __copiedText?: string }).__copiedText = text;
          },
        },
      });
    });
    await vaultPage.getByTestId('md-code-copy-btn').first().click();
    await expect(vaultPage.getByTestId('md-code-copy-btn').first()).toContainText('已复制');
    const copied = await vaultPage.evaluate(
      () => (window as unknown as { __copiedText?: string }).__copiedText ?? '',
    );
    expect(copied).toContain('docker compose --project-name dokeep-isolated-stack');

    // 教程 1920 与 1366 截图（用于与清单样本对比）
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, '01-tutorial-dark-docked-1920.png'),
    });
    await vaultPage.setViewportSize({ width: 1366, height: 768 });
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, '02-tutorial-1366.png'),
    });
    await vaultPage.setViewportSize({ width: 1920, height: 1080 });

    // 切换到无图极速模式并验证不发出任何外链图片网络请求
    const imageRequests: string[] = [];
    vaultPage.on('request', (req) => {
      if (req.url().includes('img.example.invalid')) {
        imageRequests.push(req.url());
      }
    });
    await vaultPage.getByTestId('reader-more-btn').click();
    await vaultPage.getByTestId('toggle-images-btn').click();
    await expect(vaultPage.locator('[data-testid="reader-article"] img')).toHaveCount(0);

    // 切到其他帖子再切回教程，确保无图模式下零外链图片请求
    await vaultPage
      .getByTestId('vault-list-item')
      .filter({ hasText: '2026 开发者高效软件与离线工具精选清单' })
      .first()
      .click();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('核心工具清单');

    // 校验软件清单短行保持自然段落换行（whitespace-pre-wrap），绝不自动转列表
    const checklistChecks = await vaultPage.evaluate(() => {
      const article = document.querySelector('[data-testid="reader-article"]')!;
      const mdRoot = article.querySelector('.dokeep-prose-full')!;
      const paragraphs = Array.from(mdRoot.querySelectorAll('p'));
      const shortLinesPara = paragraphs.find((p) => p.textContent?.includes('终端效率：'));
      return {
        ulCount: mdRoot.querySelectorAll('ul').length,
        pCount: paragraphs.length,
        shortLineBreaks: (shortLinesPara?.textContent?.match(/\n/g) ?? []).length,
        shortLineWhiteSpace: shortLinesPara ? getComputedStyle(shortLinesPara).whiteSpace : '',
        nestedLink: Array.from(mdRoot.querySelectorAll('a')).some(
          (a) => a.textContent === '[置顶] 免费工具合集',
        ),
        tableCount: mdRoot.querySelectorAll('[data-testid="md-table-wrapper"] table').length,
      };
    });
    expect(checklistChecks.ulCount).toBe(0);
    expect(checklistChecks.pCount).toBeGreaterThanOrEqual(2);
    expect(checklistChecks.shortLineBreaks).toBeGreaterThanOrEqual(3);
    expect(checklistChecks.shortLineWhiteSpace).toBe('pre-wrap');
    expect(checklistChecks.nestedLink).toBe(true);
    expect(checklistChecks.tableCount).toBe(1);

    // 软件清单 1920 对比截图
    await vaultPage.screenshot({
      path: path.join(EVIDENCE_DIR, '03-checklist-dark-1920.png'),
    });

    // 切回教程核实无图模式下依然 0 图片 DOM 且 0 外链图片请求
    await vaultPage
      .getByTestId('vault-list-item')
      .filter({ hasText: 'Docker 离线环境部署与旧快照渲染验收样本' })
      .first()
      .click();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('环境准备');
    await expect(vaultPage.locator('[data-testid="reader-article"] img')).toHaveCount(0);
    expect(imageRequests).toHaveLength(0);

    // 切到快照缺失样本：展示降级卡片与「前往补抓正文」恢复入口
    await vaultPage
      .getByTestId('vault-list-item')
      .filter({ hasText: '暂无正文快照样本' })
      .first()
      .click();
    await expect(vaultPage.getByTestId('reading-fallback')).toBeVisible();
    await expect(vaultPage.getByTestId('reader-excerpt')).toContainText('导入时仅保留的简要摘要');
    await vaultPage.getByTestId('reading-fallback-recovery-btn').click();
    await expect(vaultPage.getByTestId('settings-modal')).toBeVisible();
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('settings-modal')).toHaveCount(0);

    // 切到原帖 404 但有快照样本：仍完整离线可读
    await vaultPage
      .getByTestId('vault-list-item')
      .filter({ hasText: '原帖已 404 但保留完整离线快照' })
      .first()
      .click();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('原帖已 404');
    await expect(vaultPage.getByTestId('reader-article')).toContainText(
      '该帖子原链接已返回 404，但本地离线快照依旧完整可读',
    );

    await vaultPage.close();
  });

  test('T09（阶段 2 路径）：旧 v1.4.0 无 reader 字段设置自动回退默认值，Aa 排版持久化且不破坏旧配置', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(60_000);
    const origin = `chrome-extension://${extensionId}`;
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1440, height: 900 });
    await vaultPage.goto(`${origin}/vault.html`);
    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();

    await seedStage2SyntheticLibrary(vaultPage);

    // 写入不含 reader 字段的 v1.4.0 风格旧设置
    await vaultPage.evaluate(async () => {
      const storage = (
        globalThis as unknown as {
          chrome: {
            storage: { local: { set: (items: Record<string, unknown>) => Promise<void> } };
          };
        }
      ).chrome.storage.local;
      await storage.set({
        dokeep_settings_v1: {
          theme: 'dark',
          autoMarkReadOnOpen: false,
          autoAiClassify: true,
          aiTagMode: 'strict',
          showSnapshotImages: true,
          groupByTopic: true,
          trashRetentionDays: 14,
          ignoredNativeBookmarkIds: ['99001:1'],
          llm: {
            provider: 'openai-compatible',
            baseUrl: 'https://api.example.invalid/v1',
            apiKey: 'sk-stage2-keep',
            model: 'gpt-4o-mini',
            maxInputChars: 2200,
            timeoutMs: 30000,
          },
        },
      });
    });

    await vaultPage.reload();
    await expect(vaultPage.getByTestId('reader-article')).toBeVisible();

    // 旧配置不含 reader 时自动应用默认值（17px / 720 / follow）
    const initialPrefs = await vaultPage.evaluate(() => {
      const article = document.querySelector(
        '[data-testid="reader-article"]',
      ) as HTMLElement | null;
      const main = document.querySelector('main');
      return {
        fontSize: article?.style.getPropertyValue('--reader-font-size'),
        width: article?.getAttribute('data-reader-width'),
        theme: main?.getAttribute('data-reader-theme'),
      };
    });
    expect(initialPrefs).toEqual({ fontSize: '17px', width: '820', theme: 'classic-dark' });

    // 通过 Aa 弹层修改排版偏好并关闭默认展开 AI 摘要
    await vaultPage.getByTestId('reader-typography-btn').click();
    await vaultPage.getByTestId('reader-size-19').click();
    await vaultPage.getByTestId('reader-lh-2').click();
    await vaultPage.getByTestId('reader-gap-19').click();
    await vaultPage.getByTestId('reader-width-860').click();
    await vaultPage.getByTestId('reader-theme-paper').click();
    await vaultPage.getByTestId('reader-pref-expand-summary').click();

    // 确认已落盘后再整页刷新验证往返持久化与旧配置完整保留
    await expect
      .poll(async () =>
        vaultPage.evaluate(async () => {
          const storage = (
            globalThis as unknown as {
              chrome: {
                storage: {
                  local: { get: (key: string) => Promise<Record<string, unknown>> };
                };
              };
            }
          ).chrome.storage.local;
          const bag = (await storage.get('dokeep_settings_v1')) as {
            dokeep_settings_v1?: { reader?: { expandAiSummary?: boolean } };
          };
          return bag.dokeep_settings_v1?.reader?.expandAiSummary;
        }),
      )
      .toBe(false);

    await vaultPage.reload();
    await expect(vaultPage.getByTestId('reader-article')).toBeVisible();

    const persisted = await vaultPage.evaluate(async () => {
      const storage = (
        globalThis as unknown as {
          chrome: {
            storage: {
              local: { get: (key: string) => Promise<Record<string, unknown>> };
            };
          };
        }
      ).chrome.storage.local;
      const bag = (await storage.get('dokeep_settings_v1')) as {
        dokeep_settings_v1: {
          autoMarkReadOnOpen: boolean;
          aiTagMode: string;
          trashRetentionDays: number;
          ignoredNativeBookmarkIds: string[];
          llm: { apiKey: string; maxInputChars: number; timeoutMs: number };
        };
      };
      const article = document.querySelector(
        '[data-testid="reader-article"]',
      ) as HTMLElement | null;
      const main = document.querySelector('main');
      const summaryOpen =
        document.querySelector('[data-testid="reader-ai-summary"]')?.getAttribute('data-open') ===
        'true';
      return {
        stored: bag.dokeep_settings_v1,
        fontSize: article?.style.getPropertyValue('--reader-font-size'),
        lineHeight: article?.style.getPropertyValue('--reader-line-height'),
        paraGap: article?.style.getPropertyValue('--reader-para-gap'),
        width: article?.getAttribute('data-reader-width'),
        theme: main?.getAttribute('data-reader-theme'),
        summaryOpen,
      };
    });

    expect(persisted.fontSize).toBe('19px');
    expect(persisted.lineHeight).toBe('2');
    expect(persisted.paraGap).toBe('19px');
    expect(persisted.width).toBe('860');
    expect(persisted.theme).toBe('paper');
    expect(persisted.summaryOpen).toBe(false);

    // 旧配置字段完好无损
    expect(persisted.stored.autoMarkReadOnOpen).toBe(false);
    expect(persisted.stored.aiTagMode).toBe('strict');
    expect(persisted.stored.trashRetentionDays).toBe(14);
    expect(persisted.stored.ignoredNativeBookmarkIds).toEqual(['99001:1']);
    expect(persisted.stored.llm.apiKey).toBe('sk-stage2-keep');
    expect(persisted.stored.llm.maxInputChars).toBe(2200);
    expect(persisted.stored.llm.timeoutMs).toBe(30000);

    await vaultPage.close();
  });
});
