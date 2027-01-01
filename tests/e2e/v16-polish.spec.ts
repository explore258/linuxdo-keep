import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from './fixtures';

function startPolishMockServer() {
  let post11Cooked = '<p>第 11 楼初始正文：用于直达更新与批注折叠测试。</p>';
  const topicPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>体验优化合成主题</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">体验升级：五套全局主题、直达更新与社论楼层头</h1></div>
  <div class="topic-post">
    <article id="post_1" data-topic-id="95001" data-post-number="1" data-post-id="95001">
      <div class="topic-meta-data"><span class="username">demo_host</span></div>
      <div class="cooked">
        <p>这是主楼 #1 的完整离线正文，用于核对宽屏铺满、阅读版心以及主题协调效果。</p>
        <table>
          <thead><tr><th>主题</th><th>定位</th><th>特征</th></tr></thead>
          <tbody>
            <tr><td>炭灰</td><td>新版默认</td><td>低眩光中性灰与青绿</td></tr>
            <tr><td>经典深色</td><td>v1.5.0 经典</td><td>深蓝灰夜间层级</td></tr>
            <tr><td>暖夜 / 暖纸</td><td>护眼暖色</td><td>低蓝光舒适长文</td></tr>
          </tbody>
        </table>
      </div>
      <div class="post-controls"><div class="actions"></div></div>
    </article>
  </div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="95001" data-post-number="11" data-post-id="95011">
      <div class="topic-meta-data"><span class="username">demo_reply</span></div>
      <div class="cooked">${post11Cooked}</div>
      <div class="post-controls"><div class="actions"></div></div>
    </article>
  </div>
</body></html>`;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (reqUrl.pathname === '/session/current.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ current_user: { username: 'demo_reader' } }));
      return;
    }
    if (reqUrl.pathname === '/site.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ categories: [{ id: 1, name: '示例板块' }] }));
      return;
    }
    if (reqUrl.pathname === '/posts/95011.json' || reqUrl.pathname === '/t/95001/11.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          reqUrl.pathname === '/t/95001/11.json'
            ? {
                id: 95001,
                post_stream: {
                  posts: [
                    {
                      id: 95011,
                      topic_id: 95001,
                      post_number: 11,
                      cooked: post11Cooked,
                    },
                  ],
                },
              }
            : {
                id: 95011,
                topic_id: 95001,
                post_number: 11,
                cooked: post11Cooked,
              },
        ),
      );
      return;
    }
    if (reqUrl.pathname.startsWith('/t/synth-polish/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(topicPage);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  return new Promise<{
    origin: string;
    setPost11Cooked: (html: string) => void;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        setPost11Cooked: (html: string) => {
          post11Cooked = html;
        },
        close: () =>
          new Promise<void>((done, fail) => {
            server.closeAllConnections();
            server.close((err) => (err ? fail(err) : done()));
          }),
      });
    });
  });
}

test('体验升级：五套全局主题协调、1920/2560 铺满、直达更新 #11 与批注默认折叠', async ({
  context,
  extensionId,
}, testInfo) => {
  const srv = await startPolishMockServer();
  try {
    // 1. 保存同帖 #1 与 #11
    const topicPage = await context.newPage();
    await topicPage.goto(`${srv.origin}/t/synth-polish/95001`);
    await topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_1 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]').click();
    await expect(topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await topicPage.close();

    // 2. 1920×1080 新版炭灰默认主题 + 阅读跟随 + 无右侧空白
    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1920, height: 1080 });
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=95001:1`);
    const article = vaultPage.getByTestId('reader-article');
    await expect(article).toBeVisible();
    await expect(vaultPage.locator('html')).toHaveAttribute('data-app-theme', 'charcoal');

    const rootWidth1920 = await vaultPage.evaluate(
      () => document.documentElement.getBoundingClientRect().width,
    );
    expect(rootWidth1920).toBeGreaterThanOrEqual(1900);

    // 确认 2560×1440 同样铺满无空白带
    await vaultPage.setViewportSize({ width: 2560, height: 1440 });
    const rootWidth2560 = await vaultPage.evaluate(
      () => document.documentElement.getBoundingClientRect().width,
    );
    expect(rootWidth2560).toBeGreaterThanOrEqual(2540);
    await vaultPage.setViewportSize({ width: 1920, height: 1080 });

    // 验证已移除旧版吸顶胶囊横条及重复「已合并」徽章，标题区仅保留一处紧凑「楼层目录（2）」入口
    await expect(vaultPage.getByTestId('reader-floor-nav')).toHaveCount(0);
    await expect(vaultPage.getByTestId('reader-article')).not.toContainText('已合并 2 个收藏楼层');
    await expect(vaultPage.getByTestId('reader-floor-toc-btn')).toHaveCount(1);
    await expect(vaultPage.getByTestId('reader-floor-toc-btn')).toContainText('楼层目录（2）');
    const floor1Title = vaultPage
      .locator('[data-testid="reader-floor-section"][data-floor-id="95001:1"]')
      .getByTestId('floor-section-title');
    await expect(floor1Title).toHaveText('主楼');
    const titleStyle = await floor1Title.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { fontSize: cs.fontSize, fontWeight: cs.fontWeight, fontFamily: cs.fontFamily };
    });
    expect(titleStyle.fontSize).toBe('11px');
    expect(titleStyle.fontWeight).toBe('600');
    expect(titleStyle.fontFamily.toLowerCase()).not.toContain('mono');

    // 验证楼层目录展开、跳转、Esc 焦点归还
    await vaultPage.getByTestId('reader-floor-toc-btn').click();
    await expect(vaultPage.getByTestId('reader-floor-toc-menu')).toBeVisible();
    await vaultPage.keyboard.press('Escape');
    await expect(vaultPage.getByTestId('reader-floor-toc-menu')).toHaveCount(0);

    // 通过 #11 更多菜单添加批注并确认默认折叠语义
    await vaultPage
      .locator('[data-testid="reader-floor-section"][data-floor-id="95001:11"]')
      .getByTestId('floor-more-btn')
      .click();
    await vaultPage.getByTestId('floor-note-btn').click();
    const noteInput = vaultPage.getByTestId('floor-note-input');
    await expect(noteInput).toBeVisible();
    await noteInput.fill('这是一条默认折叠的楼层批注');
    await noteInput.blur();
    await vaultPage.reload();
    await expect(vaultPage.getByTestId('floor-note-input')).toHaveCount(0);
    await expect(vaultPage.getByTestId('floor-note-preview')).toContainText(
      '这是一条默认折叠的楼层批注',
    );

    await vaultPage.screenshot({
      path: testInfo.outputPath('polish-charcoal-1920.png'),
      animations: 'disabled',
    });

    // 验证设置外观自选「暖纸」为白天主题、「经典深色」为夜间主题后，快捷按钮只在两套间往返
    await vaultPage.goto(`chrome-extension://${extensionId}/options.html#general`);
    await vaultPage.getByTestId('setting-day-theme-paper').click();
    await vaultPage.getByTestId('setting-night-theme-classic-dark').click();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=95001:1`);
    await expect(vaultPage.locator('html')).toHaveAttribute('data-app-theme', 'classic-dark');
    await vaultPage.getByRole('button', { name: '切换为白天模式（暖纸）' }).click();
    await expect(vaultPage.locator('html')).toHaveAttribute('data-app-theme', 'paper');
    await vaultPage.getByRole('button', { name: '切换为夜间模式（经典深色）' }).click();
    await expect(vaultPage.locator('html')).toHaveAttribute('data-app-theme', 'classic-dark');
    // 切回炭灰用于后续截图对比
    await vaultPage.goto(`chrome-extension://${extensionId}/options.html#general`);
    await vaultPage.getByTestId('setting-night-theme-charcoal').click();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=95001:1`);

    // 3. 验证单楼直达「更新快照」直接选中 #11，无需再下拉切换，更新后主楼不变
    srv.setPost11Cooked('<p>第 11 楼直达更新后的新版正文</p>');
    await vaultPage
      .locator('[data-testid="floor-update-snapshot-btn"][data-floor-id="95001:11"]')
      .click();
    const dialog = vaultPage.getByTestId('snapshot-update-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('#11 楼');
    await vaultPage.getByTestId('snapshot-update-check-btn').click();
    await expect(vaultPage.getByTestId('snapshot-update-result')).toContainText(
      '直达更新后的新版正文',
    );
    await vaultPage.getByTestId('snapshot-update-apply-btn').click();
    await expect(dialog).toHaveCount(0);
    await expect(
      vaultPage.locator('[data-testid="reader-floor-section"][data-floor-id="95001:11"]'),
    ).toContainText('直达更新后的新版正文');
    await expect(
      vaultPage.locator('[data-testid="reader-floor-section"][data-floor-id="95001:1"]'),
    ).toContainText('这是主楼 #1 的完整离线正文');

    // 4. 切换全局主题为经典深色 / 暖夜 / 暖纸，核对阅读区背景同步跟随且经典深色与炭灰明显不同
    await vaultPage.setViewportSize({ width: 1440, height: 900 });
    const setTheme = async (theme: string) => {
      await vaultPage.evaluate(async (t) => {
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
        await storage.set({ dokeep_settings_v1: { ...cur, theme: t } });
      }, theme);
      await expect(vaultPage.locator('html')).toHaveAttribute('data-app-theme', theme);
    };

    await setTheme('classic-dark');
    await expect
      .poll(() => vaultPage.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(16, 22, 30)'); // #10161e
    await vaultPage.screenshot({
      path: testInfo.outputPath('polish-classic-dark-1440.png'),
      animations: 'disabled',
    });

    await setTheme('warm-night');
    await expect
      .poll(() => vaultPage.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(34, 31, 26)'); // #221f1a
    await vaultPage.screenshot({
      path: testInfo.outputPath('polish-warm-night-1440.png'),
      animations: 'disabled',
    });

    await setTheme('paper');
    await expect
      .poll(() => vaultPage.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(233, 223, 202)'); // #e9dfca
    await vaultPage.screenshot({
      path: testInfo.outputPath('polish-paper-1440.png'),
      animations: 'disabled',
    });

    // 5. 390px 窄屏无横向溢出
    await vaultPage.setViewportSize({ width: 390, height: 844 });
    const overflow390 = await vaultPage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow390).toBeLessThanOrEqual(1);
    await vaultPage.screenshot({ path: testInfo.outputPath('polish-narrow-390.png') });

    await vaultPage.close();
  } finally {
    await srv.close();
  }
});
