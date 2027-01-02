import { browser } from 'wxt/browser';
import { detectCurrentDiscourseUser } from '@/core/discourse/api';
import {
  AbortOperationError,
  CloudflareChallengeError,
  ForumAccessError,
  UnauthorizedDiscourseError,
} from '@/core/discourse/rate-limiter';
import { sendMessage } from '@/core/messaging/protocol';

const TAB_PROBE_TIMEOUT_MS = 4_000;
const TAB_REQUEST_TIMEOUT_MS = 25_000;

export function raceWithTimeoutAndSignal<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
  onTimeout?: () => Error,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new AbortOperationError());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', handleAbort);
    };
    const handleAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new AbortOperationError());
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        onTimeout
          ? onTimeout()
          : new ForumAccessError('论坛标签页响应超时，请刷新原站页面后重试。'),
      );
    }, timeoutMs);

    signal?.addEventListener('abort', handleAbort, { once: true });

    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
}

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

// 只询问同站点已加载的顶层页面，避免把个人资料页或楼层作者当作本人；
// 对每个标签页施加独立超时，防止 Edge 休眠标签页或冻结页面让 Promise.all 永久挂起。
async function accountFromTabs(origin: string, forSnapshot = false, signal?: AbortSignal) {
  if (signal?.aborted) throw new AbortOperationError();
  const site = new URL(origin);
  const tabs = await browser.tabs.query({ url: `${site.protocol}//${site.hostname}/*` });
  const pages = tabs.filter((tab) => {
    const frozen = (tab as { frozen?: boolean }).frozen;
    return (
      tab.id !== undefined &&
      !tab.discarded &&
      !frozen &&
      tab.url &&
      new URL(tab.url).origin === origin
    );
  });
  const results = await Promise.all(
    pages.map(async (tab) => {
      try {
        if (tab.id === undefined) return null;
        const result = await raceWithTimeoutAndSignal(
          sendMessage('readForumAccount', { origin }, { tabId: tab.id, frameId: 0 }),
          TAB_PROBE_TIMEOUT_MS,
          signal,
        );
        return { ...result, tabId: tab.id, active: tab.active };
      } catch (err) {
        if (err instanceof AbortOperationError) throw err;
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
    throw new ForumAccessError('多个论坛标签页的账号状态不一致。请保留当前账号的页面再识别。');
  if (forSnapshot && results.some((r) => r?.state === 'challenge'))
    throw new CloudflareChallengeError('论坛页面正在验证，请在原站完成验证后继续。');
  if (users.size === 1) {
    const matches = results.filter((r) => r?.state === 'found' && r.username && r.documentSession);
    return { username: [...users.values()][0]!, matches };
  }
  if (results.some((r) => r?.state === 'challenge'))
    throw new CloudflareChallengeError('论坛页面正在验证，请先在原站完成验证。');
  if (results.some((r) => r?.state === 'signed-out')) throw new UnauthorizedDiscourseError();
  return null;
}

export async function resolveForumAccount(input: string, signal?: AbortSignal) {
  const baseOrigin = forumOrigin(input);
  const account = await accountFromTabs(baseOrigin, false, signal);
  if (account) return { username: account.username, source: 'page' as const };
  const result = await detectCurrentDiscourseUser({ baseOrigin, signal });
  return { ...result, source: 'api' as const };
}

// 保留 Discourse API 原有的 Response 处理流程，分页链接只允许访问本源的只读接口。
export function pageFetcher(
  tabId: number,
  session: string,
  origin: string,
  username?: string,
): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      url.origin !== origin ||
      (init?.method ?? 'GET') !== 'GET' ||
      !/^\/(?:session\/current|site|u\/[^/]+\/bookmarks|posts\/\d+|t\/\d+(?:\/\d+)?)\.json$/.test(
        url.pathname,
      )
    ) {
      throw new Error('非法的同步地址');
    }
    if (init?.signal?.aborted) throw new AbortOperationError();
    const result = await raceWithTimeoutAndSignal(
      sendMessage('readPiggybackJson', { session, url: url.href, username }, { tabId, frameId: 0 }),
      TAB_REQUEST_TIMEOUT_MS,
      init?.signal ?? undefined,
      () =>
        new ForumAccessError(
          '论坛页面响应超时（可能已休眠或切换页面）。请保持同账号论坛页活跃后重试。',
        ),
    ).catch((err) => {
      if (err instanceof AbortOperationError || err instanceof ForumAccessError) throw err;
      throw new ForumAccessError(
        '论坛页面或账号已变化，或网络连接中断。请保持同账号论坛页打开后继续。',
      );
    });
    if (init?.signal?.aborted) throw new AbortOperationError();
    const headers = new Headers();
    if (result.contentType) headers.set('content-type', result.contentType);
    if (result.retryAfter) headers.set('retry-after', result.retryAfter);
    if (result.cfMitigated) headers.set('cf-mitigated', result.cfMitigated);
    return new Response(result.body || null, { status: result.status, headers });
  };
}

// 在第一条请求之前选定页面，绑定当前文档和本人账号。验证或断开后不换页、不重发。
export async function snapshotReader(
  origin: string,
  expected: string,
  floor?: { topicId: number; postNumber: number },
  signal?: AbortSignal,
) {
  const account = await accountFromTabs(origin, true, signal);
  if (account && expected && account.username.toLowerCase() !== expected.trim().toLowerCase())
    throw new ForumAccessError('论坛当前账号与同步账号不一致，请先核对账号。');
  const pages = account?.matches ?? [];
  if (floor) {
    for (const page of pages) {
      if (!page?.documentSession || !page.username) continue;
      const post = await sendMessage(
        'readOpenFloor',
        { ...floor, documentSession: page.documentSession, username: page.username },
        { tabId: page.tabId, frameId: 0 },
      ).catch(() => null);
      if (
        post &&
        post.topicId === floor.topicId &&
        post.postNumber === floor.postNumber &&
        new URL(post.url).origin === origin
      )
        return { post };
    }
    throw new ForumAccessError(
      '未找到已加载的目标楼层。请确认已登录同一账号，打开原帖并滚动到该楼层，再回来保存。',
    );
  }
  const page = pages.find((p) => p?.active) ?? pages[0];
  return {
    page: page?.documentSession ? { tabId: page.tabId, session: page.documentSession } : undefined,
    fetchImpl: page?.documentSession
      ? pageFetcher(page.tabId, page.documentSession, origin, page.username)
      : undefined,
  };
}
