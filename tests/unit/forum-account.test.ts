import { afterEach, expect, it } from 'vitest';
import { detectCurrentDiscourseUser, fetchPostCookedHtml } from '@/core/discourse/api';
import { ForumAccessError } from '@/core/discourse/rate-limiter';
import { readForumAccount } from '@/entrypoints/content/forum-account';

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});
it('优先读取当前账号，排除楼层作者及普通个人资料链接', () => {
  document.body.innerHTML =
    '<article><a href="/u/not_me"><img class="avatar" src="/user_avatar/localhost/other/48/1.png"></a></article>';
  expect(readForumAccount(document).state).toBe('unknown');
  document.head.innerHTML = '<meta name="current-username" content="Alice_1">';
  expect(readForumAccount(document)).toEqual({ state: 'found', username: 'Alice_1' });
});
it('普通帖子标题不能触发验证提示，登录按钮和验证控件分别提示', () => {
  document.title = 'Just a moment - example topic';
  document.body.innerHTML = '<header class="d-header"><a class="login-button">登录</a></header>';
  expect(readForumAccount(document).state).toBe('signed-out');
  document.body.innerHTML = '<form id="challenge-form"></form>';
  expect(readForumAccount(document).state).toBe('challenge');
});
it('菜单链接必须来自当前站点', () => {
  document.body.innerHTML =
    '<header class="d-header"><a class="current-user" href="https://elsewhere.invalid/u/other"></a></header>';
  expect(readForumAccount(document).state).toBe('unknown');
  document.querySelector('a')?.setAttribute('href', '/u/Alice_1/activity');
  expect(readForumAccount(document)).toEqual({ state: 'found', username: 'Alice_1' });
});
it.each([
  [401, '登录已失效'],
  [403, '拒绝访问'],
  [429, '频繁'],
  [503, '暂时不可用'],
] as const)('账号接口 HTTP %i 对应提示', async (status, message) => {
  await expect(
    detectCurrentDiscourseUser({
      baseOrigin: 'https://example.invalid',
      fetchImpl: async () => Response.json({}, { status }),
    }),
  ).rejects.toThrow(message);
});
it('补抓遇到普通 HTML 403 停止，不能写成楼层无权限', async () => {
  await expect(
    fetchPostCookedHtml({
      baseOrigin: 'https://example.invalid',
      topicId: 1,
      postNumber: 1,
      fetchImpl: async () =>
        new Response('<html>Denied</html>', {
          status: 403,
          headers: { 'Content-Type': 'text/html' },
        }),
    }),
  ).rejects.toBeInstanceOf(ForumAccessError);
});
