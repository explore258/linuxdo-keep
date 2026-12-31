import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from './fixtures';

function startStage4MockServer() {
  let postCooked = '<p>初始版本正文：阶段 4 旧词ALPHA</p>';
  const topicPage = (body: string) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>阶段4更新合成主题</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">阶段 4 单楼层更新测试</h1></div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="97001" data-post-number="11" data-post-id="97011">
      <div class="topic-meta-data"><span class="username">demo_writer</span></div>
      <div class="cooked">${body}</div>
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
    if (reqUrl.pathname === '/posts/97011.json' || reqUrl.pathname === '/t/97001/11.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (reqUrl.pathname === '/posts/97011.json') {
        res.end(
          JSON.stringify({
            id: 97011,
            topic_id: 97001,
            post_number: 11,
            updated_at: '2026-10-01T12:00:00.000Z',
            cooked: postCooked,
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            id: 97001,
            post_stream: {
              posts: [
                {
                  id: 97011,
                  topic_id: 97001,
                  post_number: 11,
                  updated_at: '2026-10-01T12:00:00.000Z',
                  cooked: postCooked,
                },
              ],
            },
          }),
        );
      }
      return;
    }
    if (reqUrl.pathname.startsWith('/t/synth-s4/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(topicPage(postCooked));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  return new Promise<{
    origin: string;
    setCooked: (html: string) => void;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        setCooked: (html: string) => {
          postCooked = html;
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

test('A12–A17：阅读器更新预览/取消保留旧版、采用新版、跨重启恢复上一版及 390px 可达', async ({
  context,
  extensionId,
}, testInfo) => {
  const srv = await startStage4MockServer();
  try {
    // 1. 站内保存初始版本 #11
    const topicPage = await context.newPage();
    await topicPage.goto(`${srv.origin}/t/synth-s4/97001`);
    const saveBtn = topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]');
    await expect(saveBtn).toBeVisible();
    await saveBtn.click();
    await expect(saveBtn).toHaveAttribute('data-saved', 'true');

    // 2. 模拟原帖更新
    srv.setCooked('<p>新版编辑正文：阶段 4 新词OMEGA</p>');

    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1440, height: 900 });
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=97001:11`);
    const article = vaultPage.getByTestId('reader-article');
    await expect(article).toContainText('旧词ALPHA');

    // 3. 打开更新对话框 → 检查并预览 → 保留旧版不改写正文
    const updateBtn = vaultPage.getByTestId('reader-update-snapshot-btn');
    await updateBtn.click();
    const dialog = vaultPage.getByTestId('snapshot-update-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('#11 楼');
    // 验证弹窗使用实色背景而非透明背景
    const dialogBg = await dialog.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(dialogBg).not.toBe('rgba(0, 0, 0, 0)');
    expect(dialogBg).not.toBe('transparent');

    await vaultPage.getByTestId('snapshot-update-check-btn').click();
    await expect(vaultPage.getByTestId('snapshot-update-result')).toContainText('新词OMEGA');
    await vaultPage.getByTestId('snapshot-update-keep-btn').click();
    await expect(dialog).toHaveCount(0);
    await expect(article).toContainText('旧词ALPHA');
    await expect(article).not.toContainText('新词OMEGA');

    // 4. 再次检查 → 采用新版 → 刷新确认持久化
    await updateBtn.click();
    await vaultPage.getByTestId('snapshot-update-check-btn').click();
    await expect(vaultPage.getByTestId('snapshot-update-apply-btn')).toBeVisible();
    await vaultPage.screenshot({ path: testInfo.outputPath('stage4-update-diff-1440.png') });
    await vaultPage.getByTestId('snapshot-update-apply-btn').click();
    await expect(dialog).toHaveCount(0);
    await expect(article).toContainText('新词OMEGA');

    await vaultPage.reload();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('新词OMEGA');

    // 5. 390px 窄屏验证「更多 → 更新离线快照 / 恢复上一版快照」可达且无水平溢出
    await vaultPage.setViewportSize({ width: 390, height: 844 });
    await vaultPage.getByTestId('reader-more-btn').click();
    await expect(vaultPage.getByTestId('reader-more-update-snapshot-btn')).toBeVisible();
    const restoreItem = vaultPage.getByTestId('reader-more-restore-snapshot-btn');
    await expect(restoreItem).toBeVisible();
    await restoreItem.click();

    const restoreDialog = vaultPage.getByTestId('snapshot-restore-dialog');
    await expect(restoreDialog).toBeVisible();
    await expect(vaultPage.getByTestId('snapshot-restore-preview')).toContainText('旧词ALPHA');
    const restoreBg = await restoreDialog.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(restoreBg).not.toBe('rgba(0, 0, 0, 0)');
    await vaultPage.screenshot({ path: testInfo.outputPath('stage4-restore-390.png') });
    await vaultPage.getByTestId('snapshot-restore-confirm-btn').click();
    await expect(restoreDialog).toHaveCount(0);
    await expect(vaultPage.getByTestId('reader-article')).toContainText('旧词ALPHA');

    // 刷新确认恢复持久化
    await vaultPage.reload();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('旧词ALPHA');

    await topicPage.close();
    await vaultPage.close();
  } finally {
    await srv.close();
  }
});

test('A12/A17：同帖慢响应切楼不串楼显示候选，且 A14 HTTP 404/403 明确提示并保留旧版', async ({
  context,
  extensionId,
}) => {
  let delayFloor11: (() => void) | null = null;
  let force404 = false;
  let force403 = false;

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
    if (reqUrl.pathname === '/posts/98011.json' || reqUrl.pathname === '/t/98001/11.json') {
      if (force404) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      if (force403) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errors: ['forbidden'] }));
        return;
      }
      const isTopicUrl = reqUrl.pathname === '/t/98001/11.json';
      const send = () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            isTopicUrl
              ? {
                  id: 98001,
                  post_stream: {
                    posts: [
                      {
                        id: 98011,
                        topic_id: 98001,
                        post_number: 11,
                        cooked: '<p>延迟返回的11楼候选内容</p>',
                      },
                    ],
                  },
                }
              : {
                  id: 98011,
                  topic_id: 98001,
                  post_number: 11,
                  cooked: '<p>延迟返回的11楼候选内容</p>',
                },
          ),
        );
      };
      if (delayFloor11 === null) {
        delayFloor11 = send;
        return;
      }
      send();
      return;
    }
    if (reqUrl.pathname.startsWith('/t/synth-race/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>竞态与失败测试</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">阶段 4 同帖错楼竞态测试</h1></div>
  <div class="topic-post">
    <article id="post_1" data-topic-id="98001" data-post-number="1" data-post-id="98001">
      <div class="topic-meta-data"><span class="username">demo_a</span></div>
      <div class="cooked"><p>主楼1初始正文</p></div>
      <div class="post-controls"><div class="actions"></div></div>
    </article>
  </div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="98001" data-post-number="11" data-post-id="98011">
      <div class="topic-meta-data"><span class="username">demo_b</span></div>
      <div class="cooked"><p>11楼初始正文</p></div>
      <div class="post-controls"><div class="actions"></div></div>
    </article>
  </div>
</body></html>`);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const topicPage = await context.newPage();
    await topicPage.goto(`${origin}/t/synth-race/98001`);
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

    const vaultPage = await context.newPage();
    await vaultPage.setViewportSize({ width: 1440, height: 900 });
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=98001:1`);
    await vaultPage.getByTestId('reader-update-snapshot-btn').click();

    const select = vaultPage.getByTestId('snapshot-update-floor-select');
    await expect(select).toBeVisible();
    await select.selectOption('98001:11');
    await vaultPage.getByTestId('snapshot-update-check-btn').click();
    await expect.poll(() => delayFloor11 !== null).toBe(true);

    // 在 #11 慢响应尚未到达前切换回 #1，然后释放 #11 响应
    await select.selectOption('98001:1');
    delayFloor11!();

    const dialog = vaultPage.getByTestId('snapshot-update-dialog');
    await expect(dialog).toContainText('主楼 (#1)');
    await expect(dialog).not.toContainText('延迟返回的11楼候选内容');
    await expect(vaultPage.getByTestId('snapshot-update-apply-btn')).toHaveCount(0);

    // A14：模拟 404 与 403，明确提示并保留旧版
    await select.selectOption('98001:11');
    force404 = true;
    await vaultPage.getByTestId('snapshot-update-check-btn').click();
    await expect(vaultPage.getByTestId('snapshot-update-error')).toContainText('404');

    force404 = false;
    force403 = true;
    await vaultPage.getByTestId('snapshot-update-check-btn').click();
    await expect(vaultPage.getByTestId('snapshot-update-error')).toContainText('403');

    await vaultPage.getByTestId('snapshot-update-keep-btn').click();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('11楼初始正文');

    await topicPage.close();
    await vaultPage.close();
  } finally {
    await new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  }
});

test('A14 反向禁止：nativeSync.username 与 /session/current.json 不一致时不发正文请求且不生成候选', async ({
  context,
  extensionId,
}) => {
  let accountReqCount = 0;
  let postReqCount = 0;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (reqUrl.pathname === '/session/current.json') {
      accountReqCount++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ current_user: { username: 'other_demo' } }));
      return;
    }
    if (reqUrl.pathname === '/posts/99111.json' || reqUrl.pathname === '/t/99100/11.json') {
      postReqCount++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 99111,
          topic_id: 99100,
          post_number: 11,
          cooked: '<p>不应被抓取的越权候选</p>',
        }),
      );
      return;
    }
    if (reqUrl.pathname.startsWith('/t/synth-acct/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>账号不匹配测试</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">账号绑定校验测试</h1></div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="99100" data-post-number="11" data-post-id="99111">
      <div class="topic-meta-data"><span class="username">demo_author</span></div>
      <div class="cooked"><p>初始已保存正文</p></div>
      <div class="post-controls"><div class="actions"></div></div>
    </article>
  </div>
</body></html>`);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const topicPage = await context.newPage();
    await topicPage.goto(`${origin}/t/synth-acct/99100`);
    const saveBtn = topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]');
    await saveBtn.click();
    await expect(saveBtn).toHaveAttribute('data-saved', 'true');
    // 关闭论坛页，确保 resolveForumAccount 走 /session/current.json API 探测
    await topicPage.close();

    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    await vaultPage.evaluate(async (o) => {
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
          nativeSync: {
            baseOrigin: o,
            username: 'expected_demo',
            autoSyncEnabled: false,
            cooldownHours: 24,
            fetchFullSnapshots: false,
            maxSnapshotsPerRun: 25,
            importAsRead: false,
            triggerAiOnSync: false,
            ignoredBookmarkIds: [],
          },
        },
      });
    }, origin);

    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=99100:11`);
    await vaultPage.getByTestId('reader-update-snapshot-btn').click();
    await vaultPage.getByTestId('snapshot-update-check-btn').click();

    await expect(vaultPage.getByTestId('snapshot-update-error')).toContainText('other_demo');
    await expect(vaultPage.getByTestId('snapshot-update-error')).toContainText('expected_demo');
    await expect(vaultPage.getByTestId('snapshot-update-apply-btn')).toHaveCount(0);
    expect(accountReqCount).toBeGreaterThanOrEqual(1);
    expect(postReqCount).toBe(0);

    await vaultPage.close();
  } finally {
    await new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  }
});

test('A14 反向禁止（配置不变仅切换论坛登录账号）：采用前重新核实实际登录并拒绝写入', async ({
  context,
  extensionId,
}) => {
  let accountReqCount = 0;
  let currentSessionUser = 'expected_demo';
  let postReqCount = 0;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (reqUrl.pathname === '/session/current.json') {
      accountReqCount++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ current_user: { username: currentSessionUser } }));
      return;
    }
    if (reqUrl.pathname === '/posts/99211.json' || reqUrl.pathname === '/t/99200/11.json') {
      postReqCount++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          reqUrl.pathname === '/t/99200/11.json'
            ? {
                id: 99200,
                post_stream: {
                  posts: [
                    {
                      id: 99211,
                      topic_id: 99200,
                      post_number: 11,
                      cooked: '<p>切换账号后不应落盘的新正文</p>',
                    },
                  ],
                },
              }
            : {
                id: 99211,
                topic_id: 99200,
                post_number: 11,
                cooked: '<p>切换账号后不应落盘的新正文</p>',
              },
        ),
      );
      return;
    }
    if (reqUrl.pathname.startsWith('/t/synth-acct-switch/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>采用前账号切换测试</title></head>
<body>
  <div id="topic-title"><h1 class="fancy-title">采用前实际账号切换校验</h1></div>
  <div class="topic-post">
    <article id="post_11" data-topic-id="99200" data-post-number="11" data-post-id="99211">
      <div class="topic-meta-data"><span class="username">demo_author</span></div>
      <div class="cooked"><p>初始已保存稳定正文</p></div>
      <div class="post-controls"><div class="actions"></div></div>
    </article>
  </div>
</body></html>`);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const topicPage = await context.newPage();
    await topicPage.goto(`${origin}/t/synth-acct-switch/99200`);
    const saveBtn = topicPage.locator('#post_11 button[data-dokeep-save-btn="1"]');
    await saveBtn.click();
    await expect(saveBtn).toHaveAttribute('data-saved', 'true');
    await topicPage.close();

    const vaultPage = await context.newPage();
    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html`);
    await vaultPage.evaluate(async (o) => {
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
          nativeSync: {
            baseOrigin: o,
            username: 'expected_demo',
            autoSyncEnabled: false,
            cooldownHours: 24,
            fetchFullSnapshots: false,
            maxSnapshotsPerRun: 25,
            importAsRead: false,
            triggerAiOnSync: false,
            ignoredBookmarkIds: [],
          },
        },
      });
    }, origin);

    await vaultPage.goto(`chrome-extension://${extensionId}/vault.html#id=99200:11`);
    await vaultPage.getByTestId('reader-update-snapshot-btn').click();
    await vaultPage.getByTestId('snapshot-update-check-btn').click();
    await expect(vaultPage.getByTestId('snapshot-update-apply-btn')).toBeVisible();
    expect(accountReqCount).toBe(1);
    expect(postReqCount).toBe(1);

    // 保持扩展配置完全不变，仅把模拟论坛的实际登录切换为 other_demo，再点击「采用新版」
    currentSessionUser = 'other_demo';
    await vaultPage.getByTestId('snapshot-update-apply-btn').click();

    await expect(vaultPage.getByTestId('snapshot-update-error')).toContainText('other_demo');
    await expect(vaultPage.getByTestId('snapshot-update-error')).toContainText('expected_demo');
    await expect(vaultPage.getByTestId('snapshot-update-dialog')).toBeVisible();
    expect(accountReqCount).toBeGreaterThanOrEqual(2);
    expect(postReqCount).toBe(1);

    // 刷新后仍为初始稳定正文，未被越权候选覆盖
    await vaultPage.reload();
    await expect(vaultPage.getByTestId('reader-article')).toContainText('初始已保存稳定正文');
    await expect(vaultPage.getByTestId('reader-article')).not.toContainText(
      '切换账号后不应落盘的新正文',
    );

    await vaultPage.close();
  } finally {
    await new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  }
});
