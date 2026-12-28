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
    await expect(post1Btn).toHaveText('☆ 收藏');
    await expect(post2Btn).toBeVisible();
    await expect(post2Btn).toHaveText('☆ 收藏 #2');
    // 确认按钮幂等不重复注入
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveCount(1);

    // 收藏主楼与 #2 楼
    await post1Btn.click();
    await expect(post1Btn).toHaveAttribute('data-saved', 'true');
    await expect(post1Btn).toHaveText('★ 已收藏');
    await expect(topicPage.locator('#dokeep-toast')).toContainText('已收藏到 DoKeep');

    await post2Btn.click();
    await expect(post2Btn).toHaveAttribute('data-saved', 'true');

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
    await expect(cards).toHaveCount(3);
    await expect(sidePanel.getByText('#2楼')).toBeVisible();

    // 实时搜索过滤
    await sidePanel.getByLabel('搜索收藏').fill('图床');
    await expect(cards).toHaveCount(2);

    // 打开离线 Markdown 快照阅读器
    await cards.first().getByLabel('查看离线快照').click();
    const viewer = sidePanel.getByTestId('snapshot-viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer).toContainText('离线快照');
    await viewer.getByLabel('关闭快照阅读器').click();
    await expect(viewer).toBeHidden();

    // 清空搜索、测试星标筛选，并验证 Alt+K 唤起全局命令面板
    await sidePanel.getByLabel('清空搜索').click();
    await expect(cards).toHaveCount(3);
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
    await optionsPage.getByRole('button', { name: '开始导入原生书签' }).click();
    await expect(optionsPage.getByTestId('options-notice')).toContainText('新增 3 条');

    // 3.3 切到 AI 审核台等待全部 3 条导入书签完成 Mock LLM 分类后一键全部通过
    await optionsPage.getByTestId('tab-review').click();
    await expect(optionsPage.getByTestId('ai-review-row')).toHaveCount(3, { timeout: 15_000 });
    await optionsPage.getByRole('button', { name: '一键全部通过' }).click();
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

    await opBtn.click();
    await expect(opBtn).toHaveAttribute('data-saved', 'true');
    await expect(glimmerPage.locator('#dokeep-toast')).toContainText('大屏阅读');

    await floor14Btn.click();
    await expect(floor14Btn).toHaveAttribute('data-saved', 'true');

    // 2. 打开独立全屏阅读页 vault.html 并定位到 #post_1
    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=556677:1`);

    await expect(vaultPage.getByTestId('vault-fullpage')).toBeVisible();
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

    // 切换无图极速模式再切回显图
    await vaultPage.getByTestId('toggle-images-btn').click();
    await expect(reader.getByTestId('hidden-image-placeholder')).toBeVisible();
    await expect(reader.getByTestId('snapshot-image')).toHaveCount(0);
    await vaultPage.getByTestId('toggle-images-btn').click();
    await expect(reader.getByTestId('snapshot-image')).toHaveCount(1);

    // 3. 大屏内联修改分类与添加自定义标签
    await vaultPage.getByLabel('修改当前帖子所属分类').selectOption('tools');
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

    // 5. 验证在全屏页点击“管理与设置”直接以页内弹窗打开，不跳转新标签页
    const pageCountBefore = context.pages().length;
    await vaultPage.getByTestId('vault-open-settings-btn').click();
    const modal = vaultPage.getByTestId('settings-modal');
    await expect(modal).toBeVisible();
    expect(context.pages().length).toBe(pageCountBefore);

    await modal.getByTestId('tab-sync').click();
    await expect(modal).toContainText('本地冷热存储占用统计');
    await vaultPage.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    // 6. 验证从侧边栏点击设置按钮，直接复用/跳转独立大屏页并自动打开页内设置弹窗（不跳 options.html）
    const sp = await context.newPage();
    await sp.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await sp.getByLabel('打开设置与审核台').click();
    await expect(vaultPage.getByTestId('settings-modal')).toBeVisible();
    expect(vaultPage.url()).toContain('/vault.html');
    expect(context.pages().some((p) => p.url().includes('/options.html'))).toBe(false);
  });
});
