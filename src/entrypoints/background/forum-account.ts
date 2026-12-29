import { browser } from 'wxt/browser';
import { detectCurrentDiscourseUser } from '@/core/discourse/api';
import {
  CloudflareChallengeError,
  UnauthorizedDiscourseError,
} from '@/core/discourse/rate-limiter';
import { sendMessage } from '@/core/messaging/protocol';

export function forumOrigin(input: string) {
  const url = new URL(input.trim());
  if (
    url.username ||
    url.password ||
    !(
      url.origin === 'https://linux.do' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
    )
  )
    throw new Error('请使用 https://linux.do');
  return url.origin;
}

// 只询问同站点已加载的顶层页面，避免把个人资料页或楼层作者当作本人。
async function accountFromTabs(origin: string) {
  const site = new URL(origin);
  const tabs = await browser.tabs.query({ url: `${site.protocol}//${site.hostname}/*` });
  const pages = tabs.filter(
    (tab) =>
      tab.id !== undefined && !tab.discarded && tab.url && new URL(tab.url).origin === origin,
  );
  const results = await Promise.all(
    pages.map(async (tab) => {
      try {
        if (tab.id === undefined) return null;
        return await sendMessage('readForumAccount', { origin }, { tabId: tab.id, frameId: 0 });
      } catch {
        return null;
      }
    }),
  );
  const users = new Map<string, string>();
  for (const result of results) {
    if (result?.state === 'found' && result.username)
      users.set(result.username.toLowerCase(), result.username);
  }
  if (users.size > 1 || (users.size && results.some((r) => r?.state === 'signed-out')))
    throw new Error('多个论坛标签页的账号状态不一致。请保留当前账号的页面再识别。');
  if (users.size === 1) return [...users.values()][0];
  if (results.some((r) => r?.state === 'challenge'))
    throw new CloudflareChallengeError('论坛页面正在验证，请先在原站完成验证。');
  if (results.some((r) => r?.state === 'signed-out')) throw new UnauthorizedDiscourseError();
  return null;
}

export async function resolveForumAccount(input: string, signal?: AbortSignal) {
  const baseOrigin = forumOrigin(input);
  const username = await accountFromTabs(baseOrigin);
  if (username) return { username, source: 'page' as const };
  const result = await detectCurrentDiscourseUser({ baseOrigin, signal });
  return { ...result, source: 'api' as const };
}
