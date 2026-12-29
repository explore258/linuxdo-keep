import { expect, test } from './fixtures';

test('论坛页显示本人时，识别和预览无需访问被拒绝的账号接口', async ({
  mockServer,
  context,
  extensionId,
}) => {
  mockServer.account.status = 403;
  mockServer.account.challenge = true;
  const forum = await context.newPage();
  await forum.goto(`${mockServer.origin}/t/topic/123456`);
  await forum.evaluate(() => {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<header class="d-header"><li class="current-user"><button id="current-user"><img class="avatar" src="/user_avatar/127.0.0.1/mobile_user/48/123.png"></button></li></header>',
    );
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.getByTestId('tab-import').click();
  await page.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
  const detect = page.getByTestId('detect-discourse-user-btn');
  await detect.click();
  await expect(page.getByTestId('import-username')).toHaveValue('mobile_user');
  await expect(page.getByTestId('account-diagnostic')).toContainText('论坛页面');
  expect(mockServer.account.requests).toBe(0);
  await page.getByTestId('import-native-full-btn').click();
  await expect(page.getByTestId('native-report')).toContainText('待确认');
  expect(mockServer.account.requests).toBe(0);
  const other = await context.newPage();
  await other.goto(`${mockServer.origin}/t/topic/123456`);
  await other.evaluate(() =>
    document.head.insertAdjacentHTML(
      'beforeend',
      '<meta name="current-username" content="other_account">',
    ),
  );
  await detect.click();
  await expect(page.getByTestId('account-diagnostic')).toContainText('不一致');
  await expect(page.getByTestId('import-username')).toHaveValue('mobile_user');
  expect(mockServer.account.requests).toBe(0);
});

test('账号接口拒绝、论坛验证和服务不可用分别提示且不重试', async ({
  context,
  extensionId,
  mockServer,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.getByTestId('tab-import').click();
  await page.getByLabel('Linux.do 站点地址').fill(mockServer.origin);
  const detect = page.getByTestId('detect-discourse-user-btn');
  const diagnostic = page.getByTestId('account-diagnostic');
  mockServer.account.status = 403;
  await detect.click();
  await expect(diagnostic).toContainText('论坛拒绝访问');
  await expect(diagnostic).toContainText('HTTP 403');
  mockServer.account.status = 503;
  await detect.click();
  await expect(diagnostic).toContainText('暂时不可用');
  await expect(diagnostic).toContainText('HTTP 503');
  mockServer.account.challenge = true;
  await detect.click();
  await expect(diagnostic).toContainText('要求验证');
  expect(mockServer.account.requests).toBe(3);
  await expect(page.getByTestId('import-username')).toHaveValue('');
});
