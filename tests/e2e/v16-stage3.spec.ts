import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from './fixtures';

const COMPLEX_COOKED_BODY = `
  <p>阶段 3 复杂表格持久化与备份往返合成样本。</p>
  <table>
    <caption>阶段3合成矩阵表</caption>
    <thead>
      <tr><th align="left">项目</th><th align="center">规则</th><th align="right">备注</th></tr>
    </thead>
    <tbody>
      <tr><td rowspan="2">合并分组</td><td colspan="2">跨两列内容</td></tr>
      <tr><td><p>格内第一段</p><p>格内第二段</p></td><td>对齐正常</td></tr>
    </tbody>
  </table>
  <script>window.__stage3_bad = true;</script>
`;

function startStage3MockServer() {
  const topicPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>阶段3合成主题</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">阶段 3 复杂结构与备份往返测试</h1></div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="99001" data-post-number="11" data-post-id="99011">
      <div class="topic-meta-data"><span class="username">demo_writer</span></div>
      <div class="cooked">${COMPLEX_COOKED_BODY}</div>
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
    if (reqUrl.pathname.startsWith('/t/synth-s3-oversized/')) {
      const oversizedCell = '超'.repeat(70_000);
      const oversizedPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>阶段3超限保护测试</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">阶段 3 站内超限保护测试</h1></div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="99002" data-post-number="11" data-post-id="99021">
      <div class="topic-meta-data"><span class="username">demo_writer</span></div>
      <div class="cooked"><table><tbody><tr><td colspan="2">${oversizedCell}</td></tr></tbody></table></div>
      <div class="post-controls"><div class="actions"></div></div>
    </article>
  </div>
</body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(oversizedPage);
      return;
    }
    if (reqUrl.pathname.startsWith('/t/synth-s3/')) {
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

test('A09 & A10：站内保存复杂表格经冷存储落盘后在阅读器直接还原 caption/rowspan/colspan', async ({
  context,
  extensionId,
}, testInfo) => {
  const srv = await startStage3MockServer();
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
    const topicPage = await context.newPage();
    await topicPage.goto(`${srv.origin}/t/synth-s3/99001`);
    const saveBtn = topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]');
    await expect(saveBtn).toBeVisible();
    await saveBtn.click();
    await expect(saveBtn).toHaveAttribute('data-saved', 'true');

    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1440, height: 900 });
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=99001:11`);

    const article = vaultPage.getByTestId('reader-article');
    await expect(article).toBeVisible();
    await expect(article.locator('caption')).toHaveText('阶段3合成矩阵表');
    await expect(article.locator('td[rowspan="2"]')).toHaveText('合并分组');
    await expect(article.locator('td[colspan="2"]')).toHaveText('跨两列内容');
    await expect(article.locator('script')).toHaveCount(0);

    await vaultPage.screenshot({ path: testInfo.outputPath('stage3-complex-table-1440.png') });
    expect(externalRequests).toEqual([]);

    await topicPage.close();
    await vaultPage.close();
  } finally {
    await srv.close();
  }
});

test('A11：站内按钮保存超限复杂结构时明确提示未保存正文且保留元数据', async ({
  context,
  extensionId,
}) => {
  const srv = await startStage3MockServer();
  try {
    const topicPage = await context.newPage();
    await topicPage.goto(`${srv.origin}/t/synth-s3-oversized/99002`);
    const saveBtn = topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]');
    await expect(saveBtn).toBeVisible();
    await saveBtn.click();
    await expect(saveBtn).toHaveAttribute('data-saved', 'true');

    const toast = topicPage.locator('#dokeep-toast');
    await expect(toast).toBeVisible();
    await expect(toast).toContainText('正文未保存');
    await expect(toast).toContainText('可在收藏库补抓');
    await expect(toast).not.toContainText('快照 0.0 KB');

    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=99002:11`);
    await expect(vaultPage.getByTestId('reader-article')).toBeVisible();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('阶段 3 站内超限保护测试');

    await topicPage.close();
    await vaultPage.close();
  } finally {
    await srv.close();
  }
});
