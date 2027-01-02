import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';

test.describe('DoKeep 真实 Chrome 扩展端到端验收', () => {
  test('产物门禁：Content Script 零膨胀检验（未打包 React，体积 < 30 KB）', async () => {
    const contentJsPath = path.resolve(
      import.meta.dirname,
      '../../.output/chrome-mv3/content-scripts/content.js',
    );
    const stat = fs.statSync(contentJsPath);
    expect(stat.size).toBeLessThan(30 * 1024);
  });

  test('完整闭环：SPA 注入与双粒度收藏 → SidePanel 检索与快照阅读 → Options 配置/导入/审核/脱敏导出', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    // ========== 1. 帖子页 Content Script 注入、单楼层收藏与 SPA 切帖 ==========
    const topicPage = await context.newPage();
    await topicPage.goto(`${mockServer.origin}/t/topic/123456`);

    const post1Btn = topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]');
    const post2Btn = topicPage.locator('#post_2 button[data-dokeep-save-btn="1"]');

    await expect(post1Btn).toBeVisible();
    await expect(post1Btn).toHaveText('收藏');
    await expect(post2Btn).toBeVisible();
    await expect(post2Btn).toHaveText('收藏');
    await expect(post2Btn).toHaveAccessibleName('收藏第 2 楼到 DoKeep');
    await expect(post2Btn).toHaveAttribute('aria-pressed', 'false');

    // Match Discourse's action-button cascade, including its desktop focus styles.
    await topicPage.addStyleTag({
      content: [
        ':root { --d-post-control-text-color: #b7b7b7; }',
        'nav.post-controls .actions button { color: var(--d-post-control-text-color); }',
        '.discourse-no-touch nav.post-controls .actions button:focus-visible { outline: none; }',
      ].join(' '),
    });
    await topicPage.locator('html').evaluate((root) => root.classList.add('discourse-no-touch'));
    await topicPage.emulateMedia({ colorScheme: 'dark' });
    await topicPage
      .locator('html')
      .evaluate((root) => root.style.setProperty('--scheme-type', 'light'));
    await expect(post1Btn).toHaveCSS('color', 'rgb(102, 102, 102)');
    await expect(post1Btn).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(post1Btn).toHaveCSS('border-radius', '7px');
    await post1Btn.hover();
    await expect(post1Btn).toHaveCSS('color', 'rgb(50, 129, 107)');
    await expect(post1Btn).toHaveCSS('background-color', 'rgb(227, 240, 234)');
    await topicPage.mouse.move(0, 0);

    await topicPage.emulateMedia({ colorScheme: 'light' });
    await topicPage
      .locator('html')
      .evaluate((root) => root.style.setProperty('--scheme-type', 'dark'));
    await expect(post1Btn).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(post1Btn).toHaveCSS('color', 'rgb(170, 170, 170)');
    const post1Svg = post1Btn.locator('svg');
    await expect(post1Svg).toHaveCSS('stroke', 'rgb(170, 170, 170)');
    await expect(post1Svg).toHaveCSS('fill', 'none');
    await post1Btn.focus();
    await expect(post1Btn).toHaveCSS('outline-width', '2px');
    const post2UnsavedWidth = (await post2Btn.boundingBox())!.width;

    // 确认按钮幂等不重复注入
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveCount(1);

    // 收藏主楼 → 再点一次取消收藏（移入回收站）→ 点击 Toast 撤销恢复
    await post1Btn.click();
    await expect(post1Btn).toHaveAttribute('data-saved', 'true');
    await expect(post1Btn).toHaveText('已收藏');
    await expect(topicPage.locator('#dokeep-toast')).toContainText('已收藏到 DoKeep');

    await post1Btn.click();
    await expect(post1Btn).toHaveAttribute('data-saved', 'false');
    await expect(post1Btn).toHaveText('收藏');
    await expect(topicPage.locator('#dokeep-toast')).toContainText('已取消收藏');
    await topicPage.locator('#dokeep-toast button', { hasText: '撤销' }).click();
    await expect(post1Btn).toHaveAttribute('data-saved', 'true');
    await expect(post1Btn).toHaveText('已收藏');

    await post2Btn.press('Enter');
    await expect(post2Btn).toHaveAttribute('data-saved', 'true');
    await expect(post2Btn).toHaveAttribute('aria-pressed', 'true');
    await expect(post2Btn).toHaveText('已收藏');
    await expect(post2Btn).toHaveCSS('color', 'rgb(138, 199, 174)');
    await expect(post2Btn.locator('svg')).toHaveCSS('fill', 'rgb(138, 199, 174)');
    const post2SavedWidth = (await post2Btn.boundingBox())!.width;
    expect(Math.abs(post2SavedWidth - post2UnsavedWidth)).toBeLessThanOrEqual(0.5);

    // 模拟无限滚动动态追加 #3 楼
    await topicPage.evaluate(() => {
      (
        window as unknown as {
          __mockAppendPost: (t: number, p: number, a: string, txt: string) => void;
        }
      ).__mockAppendPost(123456, 3, 'charlie', '三楼动态加载的干货补充');
    });
    const post3Btn = topicPage.locator('#post_3 button[data-dokeep-save-btn="1"]');
    await expect(post3Btn).toBeVisible();

    // 模拟 Ember SPA 无刷新切帖
    await topicPage.evaluate(() => {
      (
        window as unknown as {
          __mockNavigateTopic: (t: number, title: string, cat: string) => void;
        }
      ).__mockNavigateTopic(999999, 'DeepSeek 与 Ollama 本地部署实践', '前沿快讯');
    });
    const newTopicBtn = topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]');
    await expect(newTopicBtn).toBeVisible();
    await newTopicBtn.click();
    await expect(newTopicBtn).toHaveAttribute('data-saved', 'true');

    // ========== 2. Side Panel 侧边栏验证、实时检索、离线快照与 Alt+K 命令面板 ==========
    const sidePanel = await context.newPage();
    await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

    const cards = sidePanel.locator('[data-testid="bookmark-card"]');
    // 默认开启按原帖合并：123456 (#1 + #2) 合并为 1 张 2楼 卡片 + 999999 = 共 2 张卡片
    await expect(cards).toHaveCount(2);
    await expect(sidePanel.getByTestId('card-group-floor-badge')).toHaveText('2楼');
    // 一键切回按楼层平铺：恢复展示 3 张独立卡片并显示 #2楼
    await sidePanel.getByTestId('sidepanel-group-toggle').click();
    await expect(cards).toHaveCount(3);
    await expect(sidePanel.getByText('#2楼')).toBeVisible();

    // 实时搜索过滤
    await sidePanel.getByLabel('搜索收藏').fill('图床');
    await expect(cards).toHaveCount(2);

    // 打开离线 Markdown 快照阅读器
    await cards.first().getByTitle('查看离线快照').click();
    const viewer = sidePanel.getByTestId('snapshot-viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer).toContainText('离线快照');
    await viewer.getByLabel('关闭快照阅读器').click();
    await expect(viewer).toBeHidden();

    // 清空搜索、测试星标筛选，并验证 Alt+K 唤起全局命令面板
    await sidePanel.getByLabel('清空搜索').click();
    await expect(cards).toHaveCount(3);
    await cards.first().hover();
    await cards.first().getByTestId('card-star-btn').click();
    await expect(cards.first().getByTestId('card-star-btn')).toHaveAttribute(
      'data-starred',
      'true',
    );
    await sidePanel.getByTestId('sidepanel-starred-filter').click();
    await expect(cards).toHaveCount(1);
    await sidePanel.getByTestId('sidepanel-starred-filter').click();
    await expect(cards).toHaveCount(3);

    await sidePanel.keyboard.press('Alt+k');
    await expect(sidePanel.getByTestId('command-search-dialog')).toBeVisible();
    await sidePanel.keyboard.press('Escape');
    await expect(sidePanel.getByTestId('command-search-dialog')).toBeHidden();

    // ========== 3. Options 管理中心：大模型连通 + 书签导入 + AI 审核台 + 脱敏导出 ==========
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);

    // 3.1 配置 Mock LLM 并测试连通
    await optionsPage.getByTestId('tab-llm').click();
    await optionsPage.getByTestId('llm-base-url').fill(`${mockServer.origin}/v1`);
    await optionsPage.getByTestId('llm-model').fill('mock-gpt');
    await optionsPage.getByTestId('llm-api-key').fill('sk-e2e-secret-key-never-export');
    await optionsPage.getByRole('button', { name: '保存模型与隐私设置' }).click();
    await expect(optionsPage.getByTestId('options-notice')).toContainText('配置已安全保存');

    await optionsPage.getByRole('button', { name: '测试连通性' }).click();
    await expect(optionsPage.getByTestId('options-notice')).toContainText('模型连通成功');

    // 3.2 导入 Mock Discourse 跨页原生书签并排队 AI 审核
    await optionsPage.getByTestId('tab-import').click();
    const originInput = optionsPage.locator('input[placeholder="https://linux.do"]');
    await originInput.fill(mockServer.origin);
    await optionsPage.getByTestId('import-username').fill('tester');
    const modelCalls = mockServer.llmRequests.length;
    await optionsPage.getByRole('button', { name: '扫描并预览' }).click();
    await optionsPage.getByRole('button', { name: '确认导入' }).click();
    await expect(optionsPage.getByTestId('native-import-progress')).toContainText(
      '全量导入核对完成，新增 3 篇',
    );
    expect(mockServer.llmRequests.length).toBe(modelCalls);
    await optionsPage.getByLabel('AI 整理范围').selectOption('all');
    await optionsPage.getByRole('button', { name: '提交 3 篇审核' }).click();

    // 3.3 切到 AI 审核台等待全部 3 条导入书签完成 Mock LLM 分类后一键全部采纳
    await optionsPage.getByTestId('tab-review').click();
    await expect(optionsPage.getByTestId('ai-review-row')).toHaveCount(3, { timeout: 15_000 });
    await optionsPage.getByRole('button', { name: '一键全部采纳' }).click();
    await expect(optionsPage.getByTestId('ai-review-row')).toHaveCount(0);

    // 3.4 导出 JSON 备份并强断言不含明文 API Key
    await optionsPage.getByTestId('tab-sync').click();
    const downloadPromise = optionsPage.waitForEvent('download');
    await optionsPage.getByTestId('export-json-btn').click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();

    const exportedJson = fs.readFileSync(downloadPath!, 'utf-8');
    expect(exportedJson).toContain('零成本搭建 Cloudflare Workers 图床完整指南');
    expect(exportedJson).not.toContain('sk-e2e-secret-key-never-export');
  });

  test('真实 Glimmer 结构注入收藏 + 独立大屏精读页 (vault.html) 全流程', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    // 1. 打开模拟真实 Linux.do Glimmer Post Stream 的帖子页（无 data-topic-id/data-post-number）
    const glimmerPage = await context.newPage();
    await glimmerPage.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`);

    const opBtn = glimmerPage.locator('#post_1 button[data-dokeep-save-btn="1"]');
    const floor14Btn = glimmerPage.locator('#post_14 button[data-dokeep-save-btn="1"]');

    await expect(opBtn).toBeVisible();
    await expect(floor14Btn).toBeVisible();
    await expect(glimmerPage.locator('button[data-dokeep-save-btn="1"]')).toHaveCount(2);

    // 验证第三方自定义暗色主题（未改 --scheme-type 且残留 data-color-scheme="light"）下，
    // 收藏按钮自动对齐同级“回复”按钮暖金色，并在点击已收藏后自动使用暗底清晰青绿色
    await glimmerPage
      .locator('html')
      .evaluate((root) => root.setAttribute('data-color-scheme', 'light'));
    await glimmerPage.addStyleTag({
      content: [
        'body, .topic-post, article { background: #23211b; }',
        '.post-controls .actions button.reply { color: #b5a87a; }',
      ].join(' '),
    });
    await expect(opBtn).toHaveAttribute('data-dk-dark', '1');
    await expect(opBtn).toHaveCSS('color', 'rgb(181, 168, 122)');
    await expect(opBtn.locator('svg')).toHaveCSS('stroke', 'rgb(181, 168, 122)');

    await opBtn.click();
    await expect(opBtn).toHaveAttribute('data-saved', 'true');
    await expect(opBtn).toHaveCSS('color', 'rgb(138, 199, 174)');
    await expect(glimmerPage.locator('#dokeep-toast')).toContainText('大屏阅读');

    await floor14Btn.click();
    await expect(floor14Btn).toHaveAttribute('data-saved', 'true');

    // 1.5 验证 Discourse 左侧导航栏「我的消息」紧下方自动注入极简「DoKeep 收藏」入口，且可实时开关控制
    const sidebarNavItem = glimmerPage.locator('li[data-dokeep-nav="1"]');
    await expect(sidebarNavItem).toHaveCount(1);
    await expect(sidebarNavItem).toContainText('DoKeep 收藏');
    const prevItemName = await sidebarNavItem.evaluate((el) =>
      el.previousElementSibling?.getAttribute('data-list-item-name'),
    );
    expect(prevItemName).toBe('my-messages');

    // 点击左侧栏「DoKeep 收藏」直接打开独立大屏页面
    const navOpenPagePromise = context.waitForEvent('page');
    await glimmerPage.locator('a[data-dokeep-nav-link="1"]').click();
    const navOpenedVault = await navOpenPagePromise;
    await navOpenedVault.waitForLoadState();
    expect(navOpenedVault.url()).toContain(`chrome-extension://${extensionId}/vault.html`);

    // 在设置「通用设置」中关闭「左侧栏显示 DoKeep 快捷入口」，已打开的论坛标签页实时移除入口；重新开启实时恢复
    await navOpenedVault.getByTestId('vault-open-settings-btn').click();
    await expect(navOpenedVault.getByTestId('settings-page-general')).toBeVisible();
    await navOpenedVault.getByTestId('setting-show-sidebar-nav').uncheck();
    await expect(sidebarNavItem).toHaveCount(0);
    await navOpenedVault.getByTestId('setting-show-sidebar-nav').check();
    await expect(sidebarNavItem).toHaveCount(1);
    await navOpenedVault.close();

    // 2. 打开独立全屏阅读页 vault.html 并定位到 #post_1（默认按原帖合并为 1 张 2楼 卡片并连读两楼）
    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=556677:1`);

    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(vaultPage.getByTestId('vault-group-floor-badge')).toHaveText('2楼');
    // 切换为按楼层平铺模式以分别验证单楼精读与星标精选页
    await vaultPage.getByTestId('vault-group-toggle').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);

    const reader = vaultPage.getByTestId('vault-reader-pane');
    await expect(reader).toContainText('真实 Glimmer 结构：Linux.do 帖子收藏验证');
    await expect(reader).toContainText("console.log('hello linux.do vault');");
    // 强断言：快照正文纯净，不含点赞图标、回复按钮、收藏按钮或签名小尾巴
    await expect(reader).not.toContainText('论坛签名小尾巴');
    await expect(reader).not.toContainText('☆ 收藏');
    await expect(reader.locator('img[src*="heart.png"]')).toHaveCount(0);
    await expect(reader.locator('img[src*="thumbsup.png"]')).toHaveCount(0);
    await expect(reader.locator('img[src*="user_avatar"]')).toHaveCount(0);

    // 验证 Discourse Lightbox 高清原图真实渲染成功、可点击灯箱放大且支持无图模式切换
    const snapImg = reader.getByTestId('snapshot-image');
    await expect(snapImg).toHaveCount(1);
    await expect(snapImg).toHaveAttribute('src', /\/uploads\/default\/original\/demo-chart\.png$/);
    await expect
      .poll(() => snapImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    await snapImg.click();
    await expect(vaultPage.getByTestId('image-lightbox')).toBeVisible();
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('image-lightbox')).toBeHidden();

    // 通过精读顶栏「⋯ 更多」菜单切换无图极速模式再切回显图
    await vaultPage.getByTestId('reader-more-btn').click();
    await vaultPage.getByTestId('toggle-images-btn').click();
    await expect(reader.getByTestId('hidden-image-placeholder')).toBeVisible();
    await expect(reader.getByTestId('snapshot-image')).toHaveCount(0);
    await vaultPage.getByTestId('reader-more-btn').click();
    await vaultPage.getByTestId('toggle-images-btn').click();
    await expect(reader.getByTestId('snapshot-image')).toHaveCount(1);

    // 3. 大屏内联修改分类（左下锚定菜单）与添加自定义标签
    await vaultPage.getByTestId('reader-category-btn').click();
    await vaultPage.getByTestId('reader-category-option-tools').click();
    await vaultPage.getByRole('button', { name: '加标签' }).click();
    const tagInput = vaultPage.getByPlaceholder('输入标签回车');
    await tagInput.fill('精读实测');
    await tagInput.press('Enter');
    await expect(reader).toContainText('#精读实测');

    // 4. 切换到 #14 楼精读并加星标，验证专属「星标精选」页面
    await vaultPage.getByTestId('vault-list-item').filter({ hasText: '#14' }).click();
    await expect(reader).toContainText('第 #14 楼回复');
    await expect(reader).toContainText('第 14 楼大佬补充的完整避坑指南');

    const readerStarBtn = vaultPage.getByTestId('reader-star-btn');
    await readerStarBtn.click();
    await expect(readerStarBtn).toHaveAttribute('data-starred', 'true');

    await vaultPage.getByTestId('nav-starred').click();
    await expect(vaultPage.getByTestId('starred-page-badge')).toBeVisible();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(vaultPage.getByTestId('vault-list-item').first()).toContainText('#14');

    // 取消星标后，星标精选页自动清空并显示星标空状态引导
    await readerStarBtn.click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(0);
    await expect(vaultPage.getByText('还没有星标精选帖子')).toBeVisible();

    // 切回全部收藏继续后续测试
    await vaultPage.getByTestId('nav-all').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);

    // 5. 验证在全屏页点击“管理与设置”直接以页内弹窗打开，默认落到「通用设置」，且不跳转新标签页
    const pageCountBefore = context.pages().length;
    await vaultPage.getByTestId('vault-open-settings-btn').click();
    const modal = vaultPage.getByTestId('settings-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('settings-page-general')).toBeVisible();
    expect(context.pages().length).toBe(pageCountBefore);

    await modal.getByTestId('tab-sync').click();
    await expect(modal).toContainText('本地冷热存储占用统计');
    await vaultPage.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    // 6. 验证从侧边栏点击设置按钮，直接复用/跳转独立大屏页并自动打开页内设置弹窗（不跳 options.html）
    const sp = await context.newPage();
    await sp.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await sp.getByLabel('打开设置与审核台').click();
    await expect(vaultPage.getByTestId('settings-page-general')).toBeVisible();
    expect(vaultPage.url()).toContain('/vault.html');
    expect(context.pages().some((p) => p.url().includes('/options.html'))).toBe(false);
  });

  test('v0.7.0 新特性闭环：自动已读防跳动、原帖标签转个人与治理、大屏批量 AI 整理与采纳', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    // 1. 收藏两篇带原帖标签（discourse / 插件）的 Glimmer 帖子
    const topicPage = await context.newPage();
    await topicPage.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    // 2. 进入大屏「未读待看」视图：切平铺模式验证原帖兜底标签展示 + 3 秒精读自动已读防跳动 + 全部标为已读
    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#view=unread`);
    await vaultPage.getByTestId('vault-group-toggle').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);
    await expect(vaultPage.getByTestId('vault-discourse-fallback-tag').first()).toBeVisible();
    await expect(vaultPage.getByTestId('nav-unread')).toContainText('2');

    // 停留 3 秒后当前正在精读的帖子自动已读：未读计数减为 1，但列表仍保留 2 项防止阅读中途跳走
    await expect(vaultPage.getByTestId('nav-unread')).toContainText('1', { timeout: 8_000 });
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);

    // 一键全部标为已读
    await vaultPage.getByTestId('vault-mark-all-read').click();
    await expect(vaultPage.getByTestId('nav-unread')).toContainText('0');
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(0);

    // 3. 切回全部收藏：原帖标签一键转个人标签 + 大小写自动归一化 + 标签管理面板治理
    await vaultPage.getByTestId('nav-all').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);

    const reader = vaultPage.getByTestId('vault-reader-pane');
    // 阅读区信息卡默认折叠原帖标签/外链/批注，点击展开后可一键转为个人标签
    await expect(reader.getByTestId('reader-discourse-tags')).toHaveCount(0);
    await reader.getByTestId('reader-meta-toggle').click();
    await expect(reader.getByTestId('reader-discourse-tags')).toBeVisible();
    await reader.getByTestId('promote-discourse-tag').filter({ hasText: '#discourse' }).click();
    await expect(reader).toContainText('#discourse');
    await expect(
      reader.getByTestId('promote-discourse-tag').filter({ hasText: '#discourse' }),
    ).toHaveCount(0);

    // 输入大写同义标签 `DISCOURSE` 自动对齐已有 `#discourse` 不产生重复，再新增两个待治理标签
    for (const tag of ['DISCOURSE', '临时标签', '杂项标签']) {
      await vaultPage.getByRole('button', { name: '加标签' }).click();
      const input = vaultPage.getByPlaceholder('输入标签回车');
      await input.fill(tag);
      await input.press('Enter');
    }

    // 通过左侧栏「管理」入口直达页内设置弹窗「标签管理」Tab
    await vaultPage.getByTestId('sidebar-manage-tags-btn').click();
    const tagPanel = vaultPage.getByTestId('tag-manager-panel');
    await expect(tagPanel).toBeVisible();
    await expect(tagPanel.getByTestId('tag-manager-row')).toHaveCount(3);

    // 重命名 `临时标签` -> `精选归档`
    await tagPanel.getByLabel('重命名 临时标签').click();
    const renameInput = tagPanel.getByLabel('重命名标签 临时标签');
    await renameInput.fill('精选归档');
    await renameInput.press('Enter');
    await expect(tagPanel.locator('[data-tag-name="精选归档"]')).toBeVisible();

    // 合并 `杂项标签` -> `精选归档`
    await tagPanel.getByLabel('合并 杂项标签').click();
    await tagPanel.getByLabel('选择将 杂项标签 合并到的目标标签').selectOption('精选归档');
    await tagPanel.getByRole('button', { name: '确认合并' }).click();
    await expect(tagPanel.getByTestId('tag-manager-row')).toHaveCount(2);

    // 清理全部低频标签（仅 1 篇引用）
    await tagPanel.getByTestId('cleanup-low-freq-tags-btn').click();
    await tagPanel.getByTestId('confirm-cleanup-low-freq-btn').click();
    await expect(tagPanel.getByTestId('tag-manager-row')).toHaveCount(0);

    // 4. 在同一弹窗配置 Mock LLM，验证大屏「待整理」一键 AI 整理 → 「AI 待审核」顶部一键全部采纳
    await vaultPage.getByTestId('tab-llm').click();
    await vaultPage.getByTestId('llm-base-url').fill(`${mockServer.origin}/v1`);
    await vaultPage.getByTestId('llm-model').fill('mock-gpt');
    await vaultPage.getByTestId('llm-api-key').fill('sk-v070-test');
    await vaultPage.getByRole('button', { name: '保存模型与隐私设置' }).click();
    await expect(vaultPage.getByTestId('options-notice')).toContainText('配置已安全保存');
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('settings-modal')).toBeHidden();

    // 切到「待整理」分类并点击顶部「一键 AI 整理」
    await vaultPage.locator('aside').getByRole('button', { name: '待整理' }).click();
    await expect(vaultPage.getByTestId('inbox-batch-ai-bar')).toBeVisible();
    await vaultPage.getByTestId('vault-inbox-batch-ai').click();

    // 切到「AI 待审核」等待 2 条建议返回后直接在大屏顶部「一键全部采纳」
    await vaultPage.getByTestId('nav-review').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2, { timeout: 15_000 });
    await expect(vaultPage.getByTestId('review-batch-bar')).toBeVisible();
    await vaultPage.getByTestId('vault-review-approve-all').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(0);
    await expect(vaultPage.getByTestId('nav-review')).toContainText('0');
  });

  test('v0.8.0 新特性闭环：窄屏侧边栏快照顶栏不挤压 + 帖子快捷删除不重叠、撤销、回收站定时配置与一键清空', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    // 1. 收藏 3 篇帖子（用于覆盖删除首条后剩余 2 条卡片不重叠的虚拟列表回归检验）
    const topicPage = await context.newPage();
    await topicPage.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await topicPage.goto(`${mockServer.origin}/t/topic/123456`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    const expectNoVerticalOverlap = async (
      locator: ReturnType<typeof topicPage.locator>,
      expectedCount: number,
    ) => {
      await expect(locator).toHaveCount(expectedCount);
      await expect
        .poll(async () => {
          const boxes = await locator.evaluateAll((els) =>
            els
              .map((el) => {
                const r = el.getBoundingClientRect();
                return { top: r.top, bottom: r.bottom, height: r.height };
              })
              .sort((a, b) => a.top - b.top),
          );
          if (boxes.length !== expectedCount) return false;
          for (let i = 0; i < boxes.length; i++) {
            if (boxes[i]!.height <= 0) return false;
            if (i > 0 && boxes[i]!.top < boxes[i - 1]!.bottom - 1) return false;
          }
          return true;
        })
        .toBe(true);
    };

    // 2. 在真实窄侧边栏宽度（360px）切平铺模式验证 3 张卡片不重叠及快照阅读器顶栏不挤压
    const sidePanel = await context.newPage();
    await sidePanel.setViewportSize({ width: 360, height: 760 });
    await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await sidePanel.getByTestId('sidepanel-group-toggle').click();
    const cards = sidePanel.locator('[data-testid="bookmark-card"]');
    await expectNoVerticalOverlap(cards, 3);

    await cards.first().getByTitle('查看离线快照').click();
    const viewer = sidePanel.getByTestId('snapshot-viewer');
    await expect(viewer).toBeVisible();

    const titleBox = await viewer.locator('header h2').boundingBox();
    const metaBox = await viewer.locator('header').getByText('离线快照').boundingBox();
    const fullPageBtnBox = await viewer.getByRole('button', { name: '大屏读' }).boundingBox();
    expect(titleBox).not.toBeNull();
    expect(metaBox).not.toBeNull();
    expect(fullPageBtnBox).not.toBeNull();
    // 标题宽裕（大于 220px）且元信息徽标不与「大屏读」按钮发生重叠
    expect(titleBox!.width).toBeGreaterThan(220);
    const overlaps =
      metaBox!.x < fullPageBtnBox!.x + fullPageBtnBox!.width &&
      metaBox!.x + metaBox!.width > fullPageBtnBox!.x &&
      metaBox!.y < fullPageBtnBox!.y + fullPageBtnBox!.height &&
      metaBox!.y + metaBox!.height > fullPageBtnBox!.y;
    expect(overlaps).toBe(false);
    await viewer.getByLabel('关闭快照阅读器').click();

    // 3. 大屏中间列表卡片右上角点击删除 → 原卡片原地变成 3 秒进度条撤销卡片 → 点「撤销」原地恢复
    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    const vaultItems = vaultPage.getByTestId('vault-list-item');
    await expectNoVerticalOverlap(vaultItems, 3);
    await expect(vaultPage.getByTestId('nav-trash')).toHaveAttribute('title', '回收站 · 0');

    await vaultItems.first().hover();
    await vaultItems.first().getByTestId('vault-item-delete-btn').click();
    await expect(vaultPage.getByTestId('pending-delete-card')).toHaveCount(1);
    await expect(vaultPage.getByTestId('pending-delete-progress')).toBeVisible();
    // 撤销前尚未真正落入回收站，卡片留在原位不抖动且剩余卡片绝不重叠
    await expect(vaultPage.getByTestId('nav-trash')).toHaveAttribute('title', '回收站 · 0');
    await expectNoVerticalOverlap(
      vaultPage.locator('[data-testid="pending-delete-card"], [data-testid="vault-list-item"]'),
      3,
    );

    await vaultPage.getByTestId('inline-undo-delete-btn').click();
    await expect(vaultPage.getByTestId('pending-delete-card')).toHaveCount(0);
    await expectNoVerticalOverlap(vaultItems, 3);

    // 4. 第 1 张卡片等待 3 秒倒计时自动移入回收站后，剩余 2 张卡片绝不发生虚拟列表高度错位重叠
    await vaultItems.first().hover();
    await vaultItems.first().getByTestId('vault-item-delete-btn').click();
    await expect(vaultPage.getByTestId('pending-delete-card')).toHaveCount(1);
    await expect(vaultPage.getByTestId('nav-trash')).toContainText('1', { timeout: 6_000 });
    await expectNoVerticalOverlap(vaultItems, 2);
    // 同步确认侧边栏剩余 2 张卡片也不重叠
    await expectNoVerticalOverlap(cards, 2);

    // 再点第 2 张与第 3 张卡片「立即移入」快速进回收站
    await vaultItems.first().hover();
    await vaultItems.first().getByTestId('vault-item-delete-btn').click();
    await vaultPage.getByTestId('inline-commit-delete-btn').click();
    await expect(vaultItems).toHaveCount(1);
    await expect(vaultPage.getByTestId('nav-trash')).toContainText('2');

    await vaultItems.first().hover();
    await vaultItems.first().getByTestId('vault-item-delete-btn').click();
    await vaultPage.getByTestId('inline-commit-delete-btn').click();
    await expect(vaultItems).toHaveCount(0);
    await expect(vaultPage.getByTestId('nav-trash')).toContainText('3');

    await vaultPage.getByTestId('nav-trash').click();
    await expect(vaultPage.getByTestId('trash-page-badge')).toBeVisible();
    await expectNoVerticalOverlap(vaultItems, 3);

    // 切换自动清除周期为 7 天
    await vaultPage.getByTestId('trash-retention-select').selectOption('7');
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('7 天后自动清除');

    // 恢复其中 2 条并切回全部收藏验证恢复后也绝不重叠
    await vaultItems.first().hover();
    await vaultItems.first().getByTestId('vault-item-restore-btn').click();
    await expect(vaultItems).toHaveCount(2);
    await vaultItems.first().hover();
    await vaultItems.first().getByTestId('vault-item-restore-btn').click();
    await expect(vaultItems).toHaveCount(1);
    await expect(vaultPage.getByTestId('nav-all')).toContainText('2');

    // 一键清空剩余回收站条目
    await vaultPage.getByTestId('vault-trash-empty-btn').click();
    await expect(vaultPage.getByTestId('vault-trash-empty-confirm')).toBeVisible();
    await vaultPage.getByTestId('vault-trash-confirm-empty').click();
    await expect(vaultItems).toHaveCount(0);
    await expect(vaultPage.getByTestId('nav-trash')).toHaveAttribute('title', '回收站 · 0');
    await expect(vaultPage.getByText('回收站是空的')).toBeVisible();

    await vaultPage.getByTestId('nav-all').click();
    await expectNoVerticalOverlap(vaultItems, 2);
  });

  test('v0.9.0 新特性闭环：中间栏显隐多选模式、批量标签/分类/星标/导出、批量软删撤销与回收站多选清理', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    // 1. 收藏两篇帖子
    const topicPage = await context.newPage();
    await topicPage.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    // 切换为平铺模式验证单楼粒度的全套批量多选流程（同帖合并态批量去重由独立用例覆盖）
    await vaultPage.getByTestId('vault-group-toggle').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);
    // 默认无复选框干扰
    await expect(vaultPage.getByTestId('vault-item-checkbox')).toHaveCount(0);

    // 2. 点击「多选」并「全选」，两排吸底批量操作栏浮现（第一排醒目后台打开原帖，第二排 4 等宽）
    await vaultPage.getByTestId('vault-bulk-toggle').click();
    await expect(vaultPage.getByTestId('vault-bulk-header')).toBeVisible();
    await expect(vaultPage.getByTestId('vault-item-checkbox')).toHaveCount(2);
    await vaultPage.getByTestId('vault-bulk-select-all').click();
    await expect(vaultPage.getByTestId('bulk-action-bar')).toBeVisible();
    await expect(vaultPage.getByTestId('bulk-open-btn')).toContainText('后台打开 2 篇原帖');
    await expect(vaultPage.getByTestId('bulk-star-btn')).toHaveText('加星标');
    await expect(vaultPage.getByTestId('bulk-delete-btn')).toHaveText('删除');
    const openBox = await vaultPage.getByTestId('bulk-open-btn').boundingBox();
    const starBox = await vaultPage.getByTestId('bulk-star-btn').boundingBox();
    const deleteBox = await vaultPage.getByTestId('bulk-delete-btn').boundingBox();
    expect(openBox).not.toBeNull();
    expect(starBox).not.toBeNull();
    expect(deleteBox).not.toBeNull();
    expect(openBox!.width).toBeGreaterThan(starBox!.width * 3);
    expect(Math.abs(starBox!.width - deleteBox!.width)).toBeLessThan(2);

    // 2.5 第一排「后台打开 2 篇原帖」真实开启 2 个后台标签页并自动标为已读
    const pagesBeforeOpen = context.pages().length;
    await vaultPage.getByTestId('bulk-open-btn').click();
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('已在后台打开 2 篇原帖');
    await expect.poll(() => context.pages().length).toBe(pagesBeforeOpen + 2);
    await expect(vaultPage.getByTestId('nav-unread')).toContainText('0');

    // 3. 第二排外置智能星标：一键全部加星标后自动切换为「取消星标」
    await vaultPage.getByTestId('bulk-star-btn').click();
    await expect(vaultPage.getByTestId('nav-starred')).toContainText('2');
    await expect(vaultPage.getByTestId('bulk-star-btn')).toHaveText('取消星标');

    // 4. 更多菜单 → 批量加标签 & 移标签
    await vaultPage.getByTestId('bulk-more-btn').click();
    await vaultPage.getByTestId('bulk-tags-btn').click();
    await vaultPage.getByTestId('bulk-add-tag-input').fill('精选专题, 临时标');
    await vaultPage.getByTestId('bulk-add-tag-submit').click();
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('已为 2 篇收藏添加标签');

    await vaultPage.getByTestId('bulk-tags-tab-remove').click();
    await vaultPage.getByTestId('bulk-remove-tag-chip').filter({ hasText: '#临时标' }).click();
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('已从 2 篇收藏移除标签');

    // 5. 更多菜单 → 导出所选为 Obsidian Markdown
    await vaultPage.getByLabel('返回更多菜单').click();
    const mdDownloadPromise = vaultPage.waitForEvent('download');
    await vaultPage.getByTestId('bulk-export-md-btn').click();
    const mdDownload = await mdDownloadPromise;
    const mdPath = await mdDownload.path();
    expect(mdPath).toBeTruthy();
    const exportedMd = fs.readFileSync(mdPath!, 'utf-8');
    expect(exportedMd).toContain('真实 Glimmer 结构：Linux.do 帖子收藏验证');
    expect(exportedMd).toContain('#精选专题');

    // 6. 更多菜单 → 批量移动到「开源工具」目录（执行后自动退出多选）
    await vaultPage.getByTestId('bulk-more-btn').click();
    await vaultPage.getByTestId('bulk-move-btn').click();
    await vaultPage.getByTestId('bulk-move-to-tools').click();
    await expect(vaultPage.getByTestId('vault-bulk-header')).toBeHidden();
    await expect(vaultPage.locator('aside').getByText('开源工具')).toBeVisible();
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('移动到「开源工具」');

    // 6. Shift + 点击区间连选进入多选 → 批量软删除移入回收站 → 点「撤销」全恢复
    await vaultPage.getByTestId('vault-list-item').first().click();
    await vaultPage
      .getByTestId('vault-list-item')
      .nth(1)
      .click({ modifiers: ['Shift'] });
    await expect(vaultPage.getByTestId('vault-bulk-header')).toContainText('已选 2 / 2');

    await vaultPage.getByTestId('bulk-delete-btn').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(0);
    await expect(vaultPage.getByTestId('nav-trash')).toContainText('2');
    await vaultPage.getByTestId('vault-undo-bulk-delete').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);
    await expect(vaultPage.getByTestId('nav-trash')).toHaveAttribute('title', '回收站 · 0');

    // 7. 再次批量移入回收站，在回收站内多选恢复 1 篇、永久删除另 1 篇
    await vaultPage.getByTestId('vault-bulk-toggle').click();
    await vaultPage.getByTestId('vault-bulk-select-all').click();
    await vaultPage.getByTestId('bulk-delete-btn').click();
    await expect(vaultPage.getByTestId('nav-trash')).toContainText('2');

    await vaultPage.getByTestId('nav-trash').click();
    await vaultPage.getByTestId('vault-bulk-toggle').click();
    await vaultPage.getByTestId('vault-list-item').first().click();
    await vaultPage.getByTestId('bulk-restore-btn').click();
    await expect(vaultPage.getByTestId('nav-all')).toContainText('1');
    await expect(vaultPage.getByTestId('nav-trash')).toContainText('1');

    await vaultPage.getByTestId('vault-bulk-toggle').click();
    await vaultPage.getByTestId('vault-bulk-select-all').click();
    await vaultPage.getByTestId('bulk-perm-delete-btn').click();
    await vaultPage.getByTestId('bulk-confirm-perm-delete-btn').click();
    await expect(vaultPage.getByTestId('nav-trash')).toHaveAttribute('title', '回收站 · 0');
    await expect(vaultPage.getByText('回收站是空的')).toBeVisible();
  });

  test('分类管理闭环：大屏左侧「管理」直达、自定义图标与说明新建、行内重命名、排序实时生效与合并迁移', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    const topicPage = await context.newPage();
    await topicPage.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(1);

    // 1. 点击左侧栏「分类目录」旁「管理」直达分类管理 Tab
    await vaultPage.getByTestId('sidebar-manage-folders-btn').click();
    const panel = vaultPage.getByTestId('folder-manager-panel');
    await expect(panel).toBeVisible();

    // 2. 新建带 wallet 图标与 AI 归类说明的自定义分类「美卡基建」
    await panel.getByTestId('new-folder-icon-btn').click();
    await panel.getByTestId('icon-option-wallet').click();
    await panel.getByTestId('new-folder-name-input').fill('美卡基建');
    await panel.getByTestId('new-folder-desc-input').fill('海外银行卡、ITIN 与邮箱配置');
    await panel.getByTestId('create-folder-submit-btn').click();

    const customRow = panel.locator('[data-folder-name="美卡基建"]');
    await expect(customRow).toBeVisible();
    await expect(customRow).toHaveAttribute('data-folder-icon', 'wallet');
    const customId = await customRow.getAttribute('data-folder-id');
    expect(customId).toBeTruthy();

    // 3. 重命名为「海外基建」并更换为 globe 图标
    await panel.getByTestId(`edit-folder-btn-${customId}`).click();
    await panel.getByTestId(`edit-folder-name-${customId}`).fill('海外基建');
    await panel.getByTestId(`save-folder-edit-${customId}`).click();
    await expect(panel.locator(`[data-folder-id="${customId}"]`)).toHaveAttribute(
      'data-folder-name',
      '海外基建',
    );

    await panel.getByTestId(`folder-icon-btn-${customId}`).click();
    await panel.getByTestId('icon-option-globe').click();
    await expect(panel.locator(`[data-folder-id="${customId}"]`)).toHaveAttribute(
      'data-folder-icon',
      'globe',
    );

    // 4. 上移「开源工具」排到「教程攻略」之前，关闭弹窗后验证大屏左侧栏顺序实时同步
    await panel.getByTestId('move-folder-up-tools').click();
    await expect
      .poll(async () =>
        panel
          .getByTestId('folder-manager-row')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-folder-id')).slice(0, 3)),
      )
      .toEqual(['inbox', 'tools', 'guides']);

    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('settings-modal')).toBeHidden();

    // 把帖子归入「海外基建」，确认卡片分类胶囊实时显示
    await vaultPage.getByTestId('reader-category-btn').click();
    await vaultPage.getByTestId(`reader-category-option-${customId!}`).click();
    await expect(vaultPage.getByTestId('vault-list-item').first()).toContainText('海外基建');

    // 5. 再次打开分类管理，将「海外基建」合并到「开源工具」，验证帖子自动迁入「开源工具」且旧分类消失
    await vaultPage.getByTestId('sidebar-manage-folders-btn').click();
    await panel.getByTestId(`merge-folder-btn-${customId}`).click();
    await panel.getByTestId(`folder-migrate-target-${customId}`).selectOption('tools');
    await panel.getByTestId(`confirm-folder-action-${customId}`).click();
    await expect(panel.locator(`[data-folder-id="${customId}"]`)).toHaveCount(0);

    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('vault-list-item').first()).toContainText('开源工具');
  });

  test('v1.0.0 第二阶段与使用帮助闭环：专注模式/键盘流、个人批注持久化与搜索、长文目录、使用帮助页', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    const topicPage = await context.newPage();
    await topicPage.goto(`${mockServer.origin}/t/topic/123456`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await topicPage.locator('#post_2 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_2 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    // 同帖 #1 与 #2 默认合并为 1 张 2楼 聚合卡片
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(vaultPage.getByTestId('vault-list-item').first()).toHaveAttribute(
      'data-floor-count',
      '2',
    );

    // 1. 展开信息卡添加个人批注，验证折叠态显示批注预览且刷新后持久化 + 列表与 Alt+K 均可搜到批注内容
    await expect(vaultPage.getByTestId('reader-meta-details')).toHaveCount(0);
    await vaultPage.getByTestId('reader-note-toggle').click();
    const noteInput = vaultPage.getByTestId('reader-note-input');
    await noteInput.fill('上线前记得修改反代端口 8443');
    await noteInput.blur();
    await expect(vaultPage.getByText('已保存')).toBeVisible();

    await vaultPage.reload();
    // 刷新后默认折叠，但折叠条上会直接透出个人批注预览；点击展开可编辑全文
    await expect(vaultPage.getByTestId('reader-note-toggle')).toHaveAttribute(
      'data-has-note',
      'true',
    );
    await expect(vaultPage.getByTestId('reader-note-input')).toHaveCount(0);
    await expect(vaultPage.getByTestId('reader-note-preview')).toContainText(
      '上线前记得修改反代端口 8443',
    );
    await vaultPage.getByTestId('reader-note-preview').click();
    await expect(vaultPage.getByTestId('reader-note-input')).toHaveValue(
      '上线前记得修改反代端口 8443',
    );

    // 1.5 验证暗色模式下刷新零白屏闪烁：显式选择新版炭灰后同步写入 localStorage，重载在 domcontentloaded 首帧即挂上 .dark 与炭灰背景
    await vaultPage.evaluate(async () => {
      const storage = (
        globalThis as unknown as {
          chrome: {
            storage: {
              local: {
                get: (k: string) => Promise<Record<string, Record<string, unknown>>>;
                set: (v: Record<string, unknown>) => Promise<void>;
              };
            };
          };
        }
      ).chrome.storage.local;
      const cur = (await storage.get('dokeep_settings_v1')).dokeep_settings_v1 ?? {};
      await storage.set({ dokeep_settings_v1: { ...cur, theme: 'charcoal' } });
    });
    await expect
      .poll(() => vaultPage.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(true);
    await expect
      .poll(() => vaultPage.evaluate(() => window.localStorage.getItem('dokeep_theme_v1')))
      .toBe('charcoal');
    await vaultPage.reload({ waitUntil: 'domcontentloaded' });
    const firstPaintDark = await vaultPage.evaluate(() => ({
      hasDarkClass: document.documentElement.classList.contains('dark'),
      bg: document.documentElement.style.backgroundColor,
      colorScheme: document.documentElement.style.colorScheme,
    }));
    expect(firstPaintDark).toEqual({
      hasDarkClass: true,
      bg: 'rgb(28, 30, 32)',
      colorScheme: 'dark',
    });

    // 通过 Alt+K 搜索批注关键词直达该帖
    await vaultPage.keyboard.press('Alt+k');
    const cmdDialog = vaultPage.getByTestId('command-search-dialog');
    await expect(cmdDialog).toBeVisible();
    await cmdDialog.locator('input').fill('8443');
    await expect(cmdDialog).toContainText('批注：上线前记得修改反代端口 8443');
    await vaultPage.keyboard.press('Escape');
    await expect(cmdDialog).toBeHidden();

    // 2. 专注模式（F 进入、Esc 退出）与键盘流（S 星标、R 已读）
    await vaultPage.keyboard.press('f');
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-focus-mode',
      'true',
    );
    await expect(vaultPage.getByTestId('reader-exit-focus-btn')).toBeVisible();
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('vault-fullpage')).toHaveAttribute(
      'data-focus-mode',
      'false',
    );

    await vaultPage.keyboard.press('s');
    await expect(vaultPage.getByTestId('reader-star-btn')).toHaveAttribute('data-starred', 'true');
    await vaultPage.keyboard.press('r');
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('已标记为已读');

    // 3. 左下角「使用帮助」按钮直达使用帮助 Tab，展示快捷键与 FAQ，并可一键跳转到分类管理
    await vaultPage.getByTestId('vault-open-help-btn').click();
    const helpPanel = vaultPage.getByTestId('help-center-panel');
    await expect(helpPanel).toBeVisible();
    await expect(helpPanel).toContainText('3 步快速上手 DoKeep');
    await expect(helpPanel).toContainText('Alt + Shift + V');
    await helpPanel.getByRole('button', { name: /去管理分类与图标/ }).click();
    await expect(vaultPage.getByTestId('folder-manager-panel')).toBeVisible();
  });

  test('v1.1.0 原生书签导入与单向增量同步闭环：自动识别账号、板块映射、分批补抓正文、404 兜底、删后防复活与顺风车自动同步', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    await vaultPage.getByTestId('vault-open-settings-btn').click();
    // 本用例聚焦导入/增量同步/顺风车未读计数与防复活，先通过设置页关闭与本用例无关的「3 秒停留自动已读」，避免时序竞态
    await vaultPage.getByTestId('tab-reading').click();
    await vaultPage.getByTestId('setting-auto-mark-read').uncheck();
    await expect(vaultPage.getByTestId('setting-auto-mark-read')).not.toBeChecked();
    await vaultPage.getByTestId('tab-import').click();

    // 1. 填入本地 mockServer 地址并点击「自动识别账号」
    await vaultPage.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
    await vaultPage.getByTestId('detect-discourse-user-btn').click();
    await expect(vaultPage.getByTestId('import-username')).toHaveValue('tester');

    // 2. 切换为 mobile_user，先关闭自动补抓验证「快速元数据导入 + 后续分批补抓完整快照」
    await vaultPage.getByTestId('import-username').fill('mobile_user');
    await vaultPage.getByTestId('native-fetch-snapshots-toggle').uncheck();
    await vaultPage.getByTestId('import-native-full-btn').click();
    await expect(vaultPage.getByTestId('native-report')).toContainText('待确认');
    await expect(vaultPage.getByTestId('backfill-snapshots-card')).toBeHidden();
    await vaultPage.getByTestId('import-native-full-btn').click();

    await expect(vaultPage.getByTestId('native-import-progress')).toContainText('新增 2 篇');
    await expect(vaultPage.getByTestId('native-import-progress')).toContainText('跳过非帖子 1 条');
    await expect(vaultPage.getByTestId('backfill-snapshots-card')).toContainText('2 篇有效收藏');

    // 3. 点击「慢速补抓下一批」：存活帖抓回完整正文快照，404 帖保留元数据并标记失效不丢记录
    await vaultPage.getByTestId('backfill-snapshots-btn').click();
    await expect(vaultPage.getByTestId('native-import-progress')).toContainText('成功 1 份');
    await expect(vaultPage.getByTestId('native-import-progress')).toContainText('失效/无权限 1 篇');
    await expect(vaultPage.getByTestId('backfill-snapshots-card')).toBeHidden();

    // 4. 关闭弹窗检查导入完整性：真实板块名「开发调优」、手机备注转「个人批注」、历史全量导入默认已读、完整正文快照
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);
    await expect(vaultPage.getByTestId('nav-unread')).toContainText('0');
    await expect(vaultPage.getByTestId('nav-broken')).toContainText('1');

    const reader = vaultPage.getByTestId('vault-reader-pane');
    await expect(reader).toContainText('开发调优');
    await expect(reader).toContainText('补抓完整离线正文 #910001');
    await expect(reader).not.toContainText('使用 Caddy 自动签发');
    await expect(reader).not.toContainText('AI 摘要');
    await expect(vaultPage.getByTestId('vault-list-item').first()).toContainText(
      '使用 Caddy 自动签发',
    );
    await expect(vaultPage.getByTestId('reader-note-preview')).toContainText('回家电脑照着改端口');

    await vaultPage.getByTestId('vault-list-item').last().click();
    await expect(reader.getByTestId('reader-excerpt')).toContainText('原站摘录');
    await expect(reader.getByTestId('reader-excerpt')).toContainText('虽然原帖已删');

    // 5. 将已失效帖移入回收站并永久删除（进入防复活忽略名单）
    await vaultPage.getByTestId('nav-broken').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(1);
    await vaultPage.getByTestId('vault-list-item').first().hover();
    await vaultPage
      .getByTestId('vault-list-item')
      .first()
      .getByTestId('vault-item-delete-btn')
      .click();
    await vaultPage.getByTestId('inline-commit-delete-btn').click();
    await vaultPage.getByTestId('nav-trash').click();
    await vaultPage.getByTestId('vault-list-item').first().hover();
    await vaultPage
      .getByTestId('vault-list-item')
      .first()
      .getByTestId('vault-item-perm-delete-btn')
      .click();
    await expect(vaultPage.getByTestId('nav-trash')).toHaveAttribute('title', '回收站 · 0');

    // 6. 模拟手机端新收藏 1 篇帖子，回大屏开启正文补抓并点「同步原站」：新增贴进「未读待看」且已删帖绝不复活
    mockServer.mobileBookmarks.unshift({
      id: 7004,
      topic_id: 901003,
      bookmarkable_type: 'Post',
      bookmarkable_id: 910003,
      linked_post_number: 1,
      title: '手机端刚收藏的 Docker 网络调优',
      slug: 'mobile-new-docker',
      name: '周末实操',
      category_id: 4,
      tags: ['docker'],
      excerpt: '手机新书签摘要',
      user: { username: 'mobile_fan' },
      created_at: '2026-12-29T10:00:00.000Z',
    });

    await vaultPage.getByTestId('vault-open-settings-btn').click();
    await vaultPage.getByTestId('tab-import').click();
    await vaultPage.getByTestId('native-fetch-snapshots-toggle').check();
    await expect(vaultPage.getByTestId('reset-ignored-native-btn')).toContainText('已忽略 1 条');
    await vaultPage.getByTestId('sync-native-incremental-btn').click();
    await expect(vaultPage.getByTestId('native-import-progress')).toContainText('新增 1 篇');
    await expect(vaultPage.getByTestId('native-import-progress')).toContainText(
      '补抓完整快照 1 份',
    );

    // 开启顺风车自动同步并将 lastSyncedAt 回调到 25 小时前，准备验收页面访问自动静默同步
    await vaultPage.getByTestId('native-autosync-toggle').check();
    await vaultPage.keyboard.press('Escape');

    await vaultPage.getByTestId('nav-all').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);
    await expect(vaultPage.getByTestId('nav-unread')).toContainText('1');

    // 7. 模拟手机端再次新收藏 1 篇帖子 + 冷却到期 → 仅打开一下帖子页，顺风车静默自动拉取入库！
    mockServer.mobileBookmarks.unshift({
      id: 7005,
      topic_id: 901004,
      bookmarkable_type: 'Post',
      bookmarkable_id: 910004,
      linked_post_number: 1,
      title: '顺风车静默自动同步的新书签',
      slug: 'piggyback-auto-post',
      category_id: 4,
      tags: ['auto'],
      excerpt: '顺风车摘要',
      user: { username: 'mobile_fan' },
      created_at: '2026-12-29T11:00:00.000Z',
    });

    await vaultPage.evaluate(async () => {
      const chromeStorage = (
        globalThis as unknown as {
          chrome: {
            storage: {
              local: {
                get: (
                  key: string,
                  cb: (res: Record<string, Record<string, unknown>>) => void,
                ) => void;
                set: (items: Record<string, unknown>, cb: () => void) => void;
              };
            };
          };
        }
      ).chrome.storage.local;
      await new Promise<void>((resolve) => {
        chromeStorage.get('dokeep_settings_v1', (res) => {
          const cur = res.dokeep_settings_v1 || {};
          const prevNative = (cur.nativeSync as Record<string, unknown> | undefined) || {};
          chromeStorage.set(
            {
              dokeep_settings_v1: {
                ...cur,
                nativeSync: {
                  ...prevNative,
                  lastSyncedAt: Date.now() - 25 * 3600 * 1000,
                },
              },
              dokeep_piggyback_lock_v1: 0,
            },
            () => resolve(),
          );
        });
      });
    });

    const forumPage = await context.newPage();
    await forumPage.goto(`${mockServer.origin}/t/topic/123456`);
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(3, { timeout: 10_000 });
    await expect(vaultPage.getByTestId('nav-unread')).toContainText('2');

    // 8. 验证排序方式与升降序切换：按收藏时间（默认降序/升序）vs 按发帖时间（postCreatedAt）+ 阅读区展示发帖日期
    const listItems = vaultPage.getByTestId('vault-list-item');
    await expect(listItems.nth(0)).toContainText('顺风车静默自动同步的新书签');
    await expect(listItems.nth(2)).toContainText('手机 App 收藏的 Caddy 反代实战');

    // 切升序（最早收藏在前）
    await vaultPage.getByTestId('vault-sort-order-btn').click();
    await expect(vaultPage.getByTestId('vault-sort-order-btn')).toHaveAttribute(
      'data-sort-order',
      'asc',
    );
    await expect(listItems.nth(0)).toContainText('手机 App 收藏的 Caddy 反代实战');

    // 切回降序并切换为「按发帖时间」：910001 (2026-12-18) > 910004 (2026-06-15) > 910003 (2025-05-01)
    await vaultPage.getByTestId('vault-sort-order-btn').click();
    await vaultPage.getByTestId('vault-sort-select').selectOption('postCreatedAt');
    await expect(listItems.nth(0)).toContainText('手机 App 收藏的 Caddy 反代实战');
    await expect(listItems.nth(1)).toContainText('顺风车静默自动同步的新书签');
    await expect(listItems.nth(2)).toContainText('手机端刚收藏的 Docker 网络调优');

    await listItems.nth(0).click();
    await expect(vaultPage.getByTestId('reader-post-created-at')).toContainText('发于 12-18');
    await vaultPage.getByTestId('reader-meta-toggle').click();
    await expect(vaultPage.getByTestId('reader-source')).toContainText('来源：原站历史导入');
    await expect(vaultPage.getByTestId('reader-imported-at')).toContainText('导入于 ');

    // 验证「按导入时间」排序（最近导入 / 最早导入）与「按最近修改」选项文案
    await expect(
      vaultPage.getByTestId('vault-sort-select').locator('option[value="updatedAt"]'),
    ).toHaveText('按最近修改');
    await vaultPage.getByTestId('vault-sort-select').selectOption('importedAt');
    await expect(listItems.nth(0)).toContainText('顺风车静默自动同步的新书签');
    await expect(listItems.nth(0).getByTestId('vault-item-source')).toHaveCount(0);
    await expect(listItems.nth(2)).toContainText('手机 App 收藏的 Caddy 反代实战');
    await expect(listItems.nth(2).getByTestId('vault-item-source')).toHaveCount(0);

    // 切换升序（最早导入在前）
    await vaultPage.getByTestId('vault-sort-order-btn').click();
    await expect(listItems.nth(0)).toContainText('手机 App 收藏的 Caddy 反代实战');
    await expect(listItems.nth(2)).toContainText('顺风车静默自动同步的新书签');
  });

  test('同帖多楼层聚合闭环：默认按帖合并、大屏纵向连读与单楼操作、新楼自动继承分类、跨分类一键统一与批量打开去重', async ({
    context,
    extensionId,
    mockServer,
  }) => {
    // 1. 先收藏主楼 #1，在大屏将其归类到「开源工具」
    const topicPage = await context.newPage();
    await topicPage.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(1);
    await vaultPage.getByTestId('reader-category-btn').click();
    await vaultPage.getByTestId('reader-category-option-tools').click();
    await expect(vaultPage.getByTestId('vault-list-item').first()).toContainText('开源工具');

    // 2. 回到原帖再点击收藏 #14 楼 → 自动直接继承归入「开源工具」，并在大屏合并为 1 张 2楼 卡片
    await topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_14 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(1);
    await expect(vaultPage.getByTestId('vault-group-floor-badge')).toHaveText('2楼');
    await expect(vaultPage.getByTestId('vault-group-floor-badge')).toHaveAttribute(
      'title',
      /主楼 · #14/,
    );
    // 确认 #14 未掉入「待整理」，「开源工具」数量为 2
    await expect(
      vaultPage.locator('aside').getByRole('button', { name: '待整理' }).locator('..'),
    ).toContainText('0');
    await expect(
      vaultPage.locator('aside').getByRole('button', { name: '开源工具' }).locator('..'),
    ).toContainText('2');

    // 3. 验证大屏楼层目录、连读正文、单楼星标与批注持久化
    const reader = vaultPage.getByTestId('vault-reader-pane');
    await expect(reader.getByTestId('reader-floor-toc-btn')).toContainText('楼层目录（2）');
    await expect(reader.getByTestId('reader-floor-section')).toHaveCount(2);
    await expect(reader).toContainText("console.log('hello linux.do vault');");
    await expect(reader).toContainText('第 14 楼大佬补充的完整避坑指南');

    const floor14Section = reader.locator(
      '[data-testid="reader-floor-section"][data-post-number="14"]',
    );
    await floor14Section.getByTestId('floor-more-btn').click();
    await vaultPage.getByTestId('floor-star-btn').click();
    await expect(floor14Section.getByLabel('已加星标')).toBeVisible();
    await expect(vaultPage.getByTestId('nav-starred')).toContainText('1');

    await floor14Section.getByTestId('floor-more-btn').click();
    await vaultPage.getByTestId('floor-note-btn').click();
    const floor14Note = floor14Section.getByTestId('floor-note-input');
    await floor14Note.fill('14楼命令实测有效');
    await floor14Note.blur();
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('已保存楼层批注');

    await vaultPage.reload();
    await expect(floor14Section.getByTestId('floor-note-preview')).toContainText(
      '14楼命令实测有效',
    );

    // 4. 仅移出单楼层 #14 → 主楼保留在列表且变回单楼；点击 Toast 撤销瞬间恢复连读 2 楼
    await floor14Section.getByTestId('floor-more-btn').click();
    await vaultPage.getByTestId('floor-delete-btn').click();
    await expect(vaultPage.getByTestId('vault-group-floor-badge')).toHaveCount(0);
    await expect(vaultPage.getByTestId('nav-trash')).toContainText('1');
    await vaultPage.getByTestId('vault-undo-bulk-delete').click();
    await expect(vaultPage.getByTestId('vault-group-floor-badge')).toHaveText('2楼');
    await expect(vaultPage.getByTestId('nav-trash')).toHaveAttribute('title', '回收站 · 0');

    // 5. 再收藏另一篇 123456 主楼，验证多选后台打开自动按 topicId 去重（2 帖 3 条 → 仅开 2 个新标签页）
    await topicPage.goto(`${mockServer.origin}/t/topic/123456`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );

    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(2);
    await vaultPage.getByTestId('vault-bulk-toggle').click();
    await vaultPage.getByTestId('vault-bulk-select-all').click();
    await expect(vaultPage.getByTestId('vault-bulk-header')).toContainText('已选 2 / 2 帖（3 条）');
    await expect(vaultPage.getByTestId('bulk-open-btn')).toHaveText('后台打开 2 篇原帖');

    const pagesBefore = context.pages().length;
    await vaultPage.getByTestId('bulk-open-btn').click();
    await expect(vaultPage.getByTestId('vault-notice')).toContainText('已在后台打开 2 篇原帖');
    await expect.poll(() => context.pages().length).toBe(pagesBefore + 2);
    await vaultPage.getByTestId('vault-bulk-exit').click();

    // 6. 聚合卡片整帖 3 秒延迟删除与撤销，以及侧边栏多楼快照连读同步
    const groupedCard = vaultPage.locator('[data-testid="vault-list-item"][data-floor-count="2"]');
    await groupedCard.hover();
    await groupedCard.getByTestId('vault-item-delete-btn').click();
    await expect(vaultPage.getByTestId('pending-delete-card')).toContainText(
      '即将移入回收站（共 2 个楼层）',
    );
    await vaultPage.getByTestId('inline-undo-delete-btn').click();
    await expect(groupedCard).toBeVisible();

    const sidePanel = await context.newPage();
    await sidePanel.setViewportSize({ width: 380, height: 760 });
    await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(sidePanel.locator('[data-testid="bookmark-card"]')).toHaveCount(2);
    const spGroupedCard = sidePanel
      .locator('[data-testid="bookmark-card"]')
      .filter({ has: sidePanel.getByTestId('card-group-floor-badge') });
    await spGroupedCard.getByTitle('查看离线快照').click();
    await expect(sidePanel.getByTestId('snapshot-viewer-floor-section')).toHaveCount(2);
    await sidePanel.getByLabel('关闭快照阅读器').click();

    // 7. 切平铺将 #14 单独移至「资料资源」模拟历史跨分类 → 切回按帖合并后点进「开源工具」一键统一归入
    await vaultPage.getByTestId('vault-group-toggle').click();
    await expect(vaultPage.getByTestId('vault-list-item')).toHaveCount(3);
    await vaultPage.getByTestId('vault-list-item').filter({ hasText: '#14' }).click();
    await vaultPage.getByTestId('reader-category-btn').click();
    await vaultPage.getByTestId('reader-category-option-resources').click();

    await vaultPage.getByTestId('vault-group-toggle').click();
    await vaultPage.locator('aside').getByRole('button', { name: '开源工具' }).click();
    await expect(vaultPage.getByTestId('reader-cross-folder-banner')).toContainText(
      '该帖另有 1 个收藏楼层位于其他分类',
    );
    await vaultPage.getByTestId('unify-topic-folder-btn').click();
    await expect(vaultPage.getByTestId('reader-cross-folder-banner')).toHaveCount(0);
    await expect(vaultPage.getByTestId('vault-group-floor-badge')).toHaveText('2楼');
  });
});

test('贴内收藏私信后，后台保存私信标记', async ({ context, extensionId, mockServer }) => {
  const topic = await context.newPage();
  await topic.goto(`${mockServer.origin}/t/glimmer-real-topic/556677`);
  await topic.evaluate(() => document.body.classList.add('archetype-private_message'));
  const save = topic.locator('#post_14 button[data-dokeep-save-btn="1"]');
  await save.click();
  await expect(save).toHaveAttribute('data-saved', 'true');
  const vault = await context.newPage();
  await vault.goto(`chrome-extension://${extensionId}/vault.html`);
  const privateFlag = await vault.evaluate(
    () =>
      new Promise<boolean>((resolve, reject) => {
        const request = indexedDB.open('dokeep_db');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const record = db.transaction('bookmarks').objectStore('bookmarks').get('556677:14');
          record.onsuccess = () => resolve(record.result?.isPrivateMessage);
          record.onerror = () => reject(record.error);
          db.close();
        };
      }),
  );
  expect(privateFlag).toBe(true);
});

test('收藏库与侧边栏来源展示、导入时间排序（缺失始终排后）与未知旧数据兼容', async ({
  context,
  extensionId,
}) => {
  const vaultPage = await context.newPage();
  await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
  await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();

  await vaultPage.evaluate(async () => {
    const now = Date.now();
    const records = [
      {
        id: '88001:1',
        topicId: 88001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/88001',
        title: '较早导入的历史帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        readStatus: 'read',
        aliveStatus: 'alive',
        hasSnapshot: false,
        snapshotSizeBytes: 0,
        source: 'native-import',
        createdAt: Date.parse('2024-01-10T00:00:00.000Z'),
        importedAt: now - 3 * 86_400_000,
        updatedAt: now - 3 * 86_400_000,
      },
      {
        id: '88002:1',
        topicId: 88002,
        postNumber: 1,
        url: 'https://linux.do/t/topic/88002',
        title: '最近增量同步的旧帖',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        readStatus: 'unread',
        aliveStatus: 'alive',
        hasSnapshot: false,
        snapshotSizeBytes: 0,
        source: 'native-sync',
        createdAt: Date.parse('2023-05-01T00:00:00.000Z'),
        importedAt: now - 60_000,
        updatedAt: now - 60_000,
      },
      {
        id: '88003:1',
        topicId: 88003,
        postNumber: 1,
        url: 'https://linux.do/t/topic/88003',
        title: '插件直接收藏的新帖',
        author: 'carol',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        readStatus: 'unread',
        aliveStatus: 'alive',
        hasSnapshot: false,
        snapshotSizeBytes: 0,
        source: 'inpage',
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
      },
      {
        id: '88004:1',
        topicId: 88004,
        postNumber: 1,
        url: 'https://linux.do/t/topic/88004',
        title: '旧版无证据历史记录',
        author: 'legacy',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'inbox',
        tags: [],
        summary: '',
        contentType: 'other',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'skipped',
        readStatus: 'read',
        aliveStatus: 'alive',
        hasSnapshot: false,
        snapshotSizeBytes: 0,
        createdAt: Date.parse('2025-02-01T00:00:00.000Z'),
        updatedAt: Date.parse('2025-02-01T00:00:00.000Z'),
      },
    ];
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('dokeep_db');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('bookmarks', 'readwrite');
        const store = tx.objectStore('bookmarks');
        for (const r of records) store.put(r);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  });

  await vaultPage.reload();
  const items = vaultPage.getByTestId('vault-list-item');
  await expect(items).toHaveCount(4);

  // 默认按收藏时间倒序：插件新帖(88003) -> 旧版无证据(88004, 2025) -> 历史导入(88001, 2024) -> 增量同步旧帖(88002, 2023)
  await expect(items.nth(0)).toContainText('插件直接收藏的新帖');
  await expect(items.nth(0).getByTestId('vault-item-source')).toHaveCount(0);
  await expect(items.nth(1)).toContainText('旧版无证据历史记录');
  await expect(items.nth(1).getByTestId('vault-item-source')).toHaveCount(0);

  // 选中旧版无证据记录：阅读区显示「来源：未知」，不补造导入时间
  await items.nth(1).click();
  await vaultPage.getByTestId('reader-meta-toggle').click();
  await expect(vaultPage.getByTestId('reader-source')).toHaveText('来源：未知');
  await expect(vaultPage.getByTestId('reader-imported-at')).toHaveCount(0);

  // 切换「按导入时间」（默认降序 = 最近导入在前）：88002 -> 88001 -> 缺失两项排后 (88003 -> 88004)
  await vaultPage.getByTestId('vault-sort-select').selectOption('importedAt');
  await expect(items.nth(0)).toContainText('最近增量同步的旧帖');
  await expect(items.nth(0).getByTestId('vault-item-time')).toContainText('导于');
  await expect(items.nth(1)).toContainText('较早导入的历史帖');
  await expect(items.nth(2)).toContainText('插件直接收藏的新帖');
  await expect(items.nth(2).getByTestId('vault-item-time')).toHaveText('无导入时间');
  await expect(items.nth(3)).toContainText('旧版无证据历史记录');
  await expect(items.nth(3).getByTestId('vault-item-time')).toHaveText('无导入时间');

  // 切为升序（最早导入在前）：88001 -> 88002 -> 缺失两项依然排后 (88003 -> 88004)
  await vaultPage.getByTestId('vault-sort-order-btn').click();
  await expect(items.nth(0)).toContainText('较早导入的历史帖');
  await expect(items.nth(1)).toContainText('最近增量同步的旧帖');
  await expect(items.nth(2)).toContainText('插件直接收藏的新帖');
  await expect(items.nth(3)).toContainText('旧版无证据历史记录');

  // 侧边栏同样支持按导入时间排序与「按修改」文案
  const sidePanel = await context.newPage();
  await sidePanel.setViewportSize({ width: 380, height: 760 });
  await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(
    sidePanel.getByTestId('sidepanel-sort-select').locator('option[value="updatedAt"]'),
  ).toHaveText('按修改');
  await sidePanel.getByTestId('sidepanel-sort-select').selectOption('importedAt');
  const cards = sidePanel.getByTestId('bookmark-card');
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(0)).toContainText('最近增量同步的旧帖');
  await expect(cards.nth(0).getByTestId('card-source')).toHaveCount(0);
  await expect(cards.nth(2)).toContainText('插件直接收藏的新帖');
  await expect(cards.nth(2).getByTestId('card-time')).toHaveText('无导入时间');
});
