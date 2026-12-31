import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from './fixtures';

const EXACT_CODE_TEXT = '  first  \n\n\n  second\n';

const SYNTH_COOKED_BODY = `
  <p>导语一：本页面为阶段 2 合成 HTML 样本，正文里包含“回复”与“赞”等常见词汇。</p>
  <p>导语二：以下表格应完整保留三列与五行数据。</p>
  <table>
    <thead><tr><th>名称</th><th>优点</th><th>缺点</th></tr></thead>
    <tbody>
      <tr><td>工具甲</td><td>轻量清爽</td><td>扩展较少</td></tr>
      <tr><td>工具乙</td><td>功能齐全</td><td>占用偏高</td></tr>
      <tr><td>工具丙</td><td>离线稳定</td><td>文档较简</td></tr>
      <tr><td>工具丁</td><td>同步便捷</td><td>依赖组件</td></tr>
      <tr><td>工具戊</td><td>键盘高效</td><td>上手较慢</td></tr>
    </tbody>
  </table>
  <p><strong>二编</strong><br>第一行补充<br>第二行补充</p>
  <ol start="3">
    <li>主项三
      <ul><li>嵌套子项甲</li></ul>
    </li>
  </ol>
  <aside class="quote" data-username="demo_quoted">
    <div class="title"><img class="avatar" src="/user_avatar/demo/48/1.png" alt="avatar" />demo_quoted:</div>
    <blockquote><p>引用外层</p><blockquote><p>引用内层</p></blockquote></blockquote>
  </aside>
  <pre><code class="lang-txt">  first  \r\n\r\n\r\n  second\r\n</code></pre>
  <figure>
    <img src="https://thirdparty.invalid/tracker-blocked.png" alt="合成图替代文字" />
    <figcaption>图 1：合成图注文字</figcaption>
  </figure>
  <details><summary>展开补充说明</summary><p>折叠内容可见</p></details>
  <div class="discourse-reactions-actions"><button>赞</button><span>12</span></div>
  <nav class="post-controls"><button>回复</button></nav>
  <div class="user-signature"><p>尾部签名噪声</p></div>
  <script>window.__bad = true;</script>
  <a href="javascript:alert(1)" onclick="alert(2)">危险协议链接</a>
`;

const EXPECTED_TABLE_ROWS = [
  ['工具甲', '轻量清爽', '扩展较少'],
  ['工具乙', '功能齐全', '占用偏高'],
  ['工具丙', '离线稳定', '文档较简'],
  ['工具丁', '同步便捷', '依赖组件'],
  ['工具戊', '键盘高效', '上手较慢'],
];

function startStage2MockServer() {
  const topicPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>阶段2合成主题</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">阶段 2 合成排版与精准楼层测试</h1></div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="88001" data-post-number="11" data-post-id="88011">
      <div class="topic-meta-data"><span class="username">demo_writer</span></div>
      <div class="cooked">${SYNTH_COOKED_BODY}</div>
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
    if (reqUrl.pathname === '/u/demo_reader/bookmarks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          user_bookmark_list: {
            bookmarks: [
              {
                id: 1,
                topic_id: 88002,
                linked_post_number: 11,
                bookmarkable_type: 'Post',
                bookmarkable_id: 88021,
                category_id: 1,
                title: '后台补抓三列五行合成样本',
                created_at: '2026-08-02T10:00:00.000Z',
              },
            ],
            more_bookmarks_url: null,
          },
        }),
      );
      return;
    }
    if (reqUrl.pathname === '/posts/88021.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 88021,
          topic_id: 88002,
          post_number: 11,
          created_at: '2026-08-02T10:00:00.000Z',
          cooked: SYNTH_COOKED_BODY,
        }),
      );
      return;
    }
    if (reqUrl.pathname === '/site.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ categories: [{ id: 1, name: '示例板块' }] }));
      return;
    }
    if (reqUrl.pathname === '/t/88001/11.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 88001,
          post_stream: {
            posts: [
              { id: 88010, topic_id: 88001, post_number: 10, cooked: '<p>错误相邻楼层 #10</p>' },
              {
                id: 88011,
                topic_id: 88001,
                post_number: 11,
                created_at: '2026-08-01T10:00:00.000Z',
                cooked: SYNTH_COOKED_BODY,
              },
              { id: 88012, topic_id: 88001, post_number: 12, cooked: '<p>错误相邻楼层 #12</p>' },
            ],
          },
        }),
      );
      return;
    }
    if (reqUrl.pathname === '/t/88002/11.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 88002,
          post_stream: {
            posts: [
              { id: 88020, topic_id: 88002, post_number: 10, cooked: '<p>错误相邻楼层 #10</p>' },
              {
                id: 88021,
                topic_id: 88002,
                post_number: 11,
                created_at: '2026-08-02T10:00:00.000Z',
                cooked: SYNTH_COOKED_BODY,
              },
              { id: 88022, topic_id: 88002, post_number: 12, cooked: '<p>错误相邻楼层 #12</p>' },
            ],
          },
        }),
      );
      return;
    }
    if (reqUrl.pathname.startsWith('/t/synth-topic/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(topicPage);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  return new Promise<{ origin: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done, fail) => {
            server.closeAllConnections();
            server.close((err) => (err ? fail(err) : done()));
          }),
      });
    });
  });
}

async function assertStructuredArticle(
  article: ReturnType<import('@playwright/test').Page['getByTestId']>,
) {
  await expect(article).toBeVisible();
  await expect(article.locator('thead th')).toHaveCount(3);
  await expect(article.locator('thead th')).toHaveText(['名称', '优点', '缺点']);
  const rows = article.locator('tbody tr');
  await expect(rows).toHaveCount(5);
  for (let r = 0; r < EXPECTED_TABLE_ROWS.length; r++) {
    await expect(rows.nth(r).locator('td')).toHaveText(EXPECTED_TABLE_ROWS[r]!);
  }
  const brParagraph = article.locator('p', { hasText: '二编' });
  await expect(brParagraph).toBeVisible();
  await expect(brParagraph).toHaveText('二编\n第一行补充\n第二行补充');
  await expect(brParagraph).toHaveCSS('white-space', 'pre-wrap');
  await expect(article.locator('ol')).toHaveAttribute('start', '3');
  await expect(article.locator('ol ul li')).toHaveText('嵌套子项甲');
  await expect(article.locator('pre code')).toHaveText(EXACT_CODE_TEXT);
  await expect(article.locator('[data-testid="md-details"] summary')).toHaveText('展开补充说明');
  await expect(article.locator('[data-testid="hidden-image-placeholder"]')).toBeVisible();
  await expect(article).toContainText('回复');
  await expect(article).toContainText('赞');
  await expect(article).not.toContainText('尾部签名噪声');
  await expect(article).not.toContainText('javascript:');
  await expect(article.locator('script')).toHaveCount(0);
}

test.describe('v1.6.0 阶段 2 端到端合成验证（站内保存、后台补抓、代码精确复制、无图零外链）', () => {
  test('A04–A08：站内 #11 收藏经后台无 DOMParser 管线转换并在阅读器正确渲染（无第三方请求）', async ({
    context,
    extensionId,
  }, testInfo) => {
    const srv = await startStage2MockServer();
    const externalRequests: string[] = [];
    context.on('request', (req) => {
      const url = req.url();
      let frameUrl = '';
      try {
        frameUrl = req.frame()?.url() ?? '';
      } catch {
        frameUrl = '';
      }
      if (
        url.startsWith('http') &&
        !url.startsWith(srv.origin) &&
        (!frameUrl || frameUrl.startsWith('chrome-extension://'))
      ) {
        externalRequests.push(url);
      }
    });

    try {
      const vaultPage = await context.newPage();
      await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
      await vaultPage.evaluate(async () => {
        const storage = (
          globalThis as unknown as {
            chrome: { storage: { local: { set: (v: Record<string, unknown>) => Promise<void> } } };
          }
        ).chrome.storage.local;
        await storage.set({
          dokeep_settings_v1: {
            theme: 'dark',
            showSnapshotImages: false,
            autoCaptureSnapshot: true,
            autoClassifyOnSave: false,
            reader: {
              fontFamily: 'sans',
              fontSize: 17,
              lineHeight: 1.65,
              paragraphGap: 15,
              contentWidth: 820,
              readingTheme: 'charcoal',
              expandAiSummary: true,
              autoShowOutline: true,
              rememberReadingPosition: true,
            },
          },
        });
        window.localStorage.setItem('dokeep_theme_v1', 'dark');
      });

      const topicPage = await context.newPage();
      await topicPage.goto(`${srv.origin}/t/synth-topic/88001`);
      const saveBtn = topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]');
      await expect(saveBtn).toBeVisible();
      await saveBtn.click();
      await expect(saveBtn).toHaveAttribute('data-saved', 'true');

      await vaultPage.setViewportSize({ width: 1440, height: 900 });
      await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=88001:11`);
      const article = vaultPage.getByTestId('reader-article');
      await assertStructuredArticle(article);

      await vaultPage.screenshot({ path: testInfo.outputPath('stage2-reader-1440.png') });
      await vaultPage.setViewportSize({ width: 390, height: 844 });
      await expect(article).toBeVisible();
      await vaultPage.screenshot({ path: testInfo.outputPath('stage2-reader-390.png') });

      expect(externalRequests).toEqual([]);
      await topicPage.close();
      await vaultPage.close();
    } finally {
      await srv.close();
    }
  });

  test('A04 & A06：正常后台补抓入口还原三列五行、显式换行与精确代码空白', async ({
    context,
    extensionId,
  }, testInfo) => {
    const srv = await startStage2MockServer();
    try {
      const vaultPage = await context.newPage();
      await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
      await vaultPage.evaluate(async (origin) => {
        const storage = (
          globalThis as unknown as {
            chrome: { storage: { local: { set: (v: Record<string, unknown>) => Promise<void> } } };
          }
        ).chrome.storage.local;
        await storage.set({
          dokeep_settings_v1: {
            theme: 'dark',
            showSnapshotImages: false,
            autoCaptureSnapshot: true,
            autoClassifyOnSave: false,
            discourseBaseUrl: origin,
            reader: {
              fontFamily: 'sans',
              fontSize: 17,
              lineHeight: 1.65,
              paragraphGap: 15,
              contentWidth: 820,
              readingTheme: 'charcoal',
              expandAiSummary: true,
              autoShowOutline: true,
              rememberReadingPosition: true,
            },
          },
        });
        window.localStorage.setItem('dokeep_theme_v1', 'dark');
      }, srv.origin);

      // 通过正常原生书签导入 + 后台补抓入口触发 #11 补抓
      await vaultPage.getByTestId('vault-quick-native-sync-btn').click();
      await vaultPage.getByLabel('Linux.do 站点地址').fill(srv.origin);
      await vaultPage.getByTestId('import-username').fill('demo_reader');
      await vaultPage.getByTestId('import-native-full-btn').click();
      await expect(vaultPage.getByTestId('native-report')).toContainText('待确认');
      await vaultPage.getByTestId('import-native-full-btn').click();
      await expect(vaultPage.getByTestId('native-import-progress')).toContainText(
        '全量导入核对完成',
      );
      await vaultPage.keyboard.press('Escape');

      const forum = await context.newPage();
      await forum.goto(`${srv.origin}/t/synth-topic/88002`);
      await forum.evaluate(() =>
        document.head.insertAdjacentHTML(
          'beforeend',
          '<meta name="current-username" content="demo_reader">',
        ),
      );
      await expect(forum.locator('[data-dokeep-save-btn]').first()).toBeVisible();

      const panel = vaultPage.getByTestId('vault-native-tasks');
      const startBtn = panel.getByTestId('vault-task-backfill');
      await expect(panel).toContainText('待补抓 1');
      await startBtn.click();
      await expect(startBtn).toHaveCount(0, { timeout: 15000 });
      await forum.close();

      await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=88002:11`);
      const article = vaultPage.getByTestId('reader-article');
      await expect(article.locator('thead th')).toHaveCount(3, { timeout: 15000 });
      await assertStructuredArticle(article);

      // 校验点击复制按钮后精确写入代码原文（含行末空格、连续空行、前导缩进与末尾换行）
      const copiedText = await vaultPage.evaluate(async () => {
        let captured = '';
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text: string) => {
              captured = text;
            },
          },
          configurable: true,
        });
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-testid="reader-article"] pre button, [data-testid="reader-article"] button[aria-label="复制"], [data-testid="reader-article"] button[title*="复制"]',
        );
        const copyBtn =
          btn ??
          Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="reader-article"] button'),
          ).find((b) => b.textContent?.trim() === '复制');
        if (!copyBtn) throw new Error('Copy button not found');
        copyBtn.click();
        await Promise.resolve();
        return captured;
      });
      expect(copiedText).toBe(EXACT_CODE_TEXT);

      await vaultPage.screenshot({ path: testInfo.outputPath('stage2-backfill-1440.png') });
      await vaultPage.close();
    } finally {
      await srv.close();
    }
  });
});
