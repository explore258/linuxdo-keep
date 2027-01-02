import type { NativeCleanupTarget } from '@/core/sync/native-cleanup-state';
import { type RawBookmarkItem, readNativeCleanupTarget } from './api';
import { waitForForum } from './rate-limiter';

const MAX_RECHECK_PAGES = 5;
const REQUEST_TIMEOUT_MS = 20_000;

export type NativeCleanupForumResult =
  'cancelled' | 'retained' | 'pending' | 'stopped' | 'account-changed';

class CleanupAccountChangedError extends Error {}

function validForumOrigin(origin: string): boolean {
  return (
    origin === 'https://linux.do' || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)
  );
}

export function nativeCleanupForum(
  origin: string,
  username: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
) {
  if (
    !validForumOrigin(origin) ||
    !/^[\p{L}\p{M}\p{N}_.-]+$/u.test(username) ||
    username === '.' ||
    username === '..'
  ) {
    throw new Error('原站清理账号无效');
  }
  const listPath = `/u/${encodeURIComponent(username)}/bookmarks.json`;
  // 核查请求严格串行。写请求不能由通用限速器自动重放。
  let nextRequest = 0;
  async function request(path: string, csrf?: string, authorize?: () => Promise<boolean>) {
    const headers = new Headers({
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    });
    if (csrf) headers.set('X-CSRF-Token', csrf);
    const delay = nextRequest - Date.now();
    if (delay > 0) await waitForForum(delay, signal);
    signal?.throwIfAborted();
    if (authorize && !(await authorize())) return null;
    if (origin === 'https://linux.do') nextRequest = Date.now() + 1200;
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const res = await fetchImpl(`${origin}${path}`, {
      method: csrf ? 'DELETE' : 'GET',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'same-origin',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers,
    });
    if (
      !res.ok ||
      res.redirected ||
      (res.url && new URL(res.url).origin !== origin) ||
      !/^application\/json\b/i.test(res.headers.get('content-type') ?? '') ||
      res.headers.get('cf-mitigated')?.toLowerCase() === 'challenge'
    )
      throw new Error(`原站清理接口响应异常（HTTP ${res.status}）`);
    return res;
  }

  async function verifyAccount() {
    const res = (await request('/session/current.json'))!;
    const data = (await res.json()) as { current_user?: { username?: unknown } };
    const current = data?.current_user?.username;
    if (
      data?.current_user === null ||
      (typeof current === 'string' && current.toLowerCase() !== username.toLowerCase())
    )
      throw new CleanupAccountChangedError('原站当前账号与授权账号不一致');
    if (typeof current !== 'string' || !current) throw new Error('原站账号响应无效');
    return res;
  }

  async function sameSession() {
    try {
      await verifyAccount();
      return true;
    } catch (error) {
      if (error instanceof CleanupAccountChangedError) return false;
      throw error;
    }
  }

  return {
    async baseline() {
      const res = await verifyAccount();
      const date = res.headers.get('date')?.trim();
      const serverTime = date ? Date.parse(date) : NaN;
      if (!Number.isFinite(serverTime) || new Date(serverTime).toUTCString() !== date)
        throw new Error('无法确认论坛时间，清理开关保持关闭');
      // HTTP Date 精确到秒，整个边界秒都保留。
      return serverTime + 999;
    },
    async remove(
      target: NativeCleanupTarget,
      authorize: () => Promise<boolean>,
    ): Promise<NativeCleanupForumResult> {
      if (!Number.isSafeInteger(target.nativeId) || target.nativeId < 1) return 'retained';
      if (!(await sameSession())) return 'account-changed';
      const { csrf } = (await (await request('/session/csrf'))!.json()) as { csrf?: unknown };
      if (typeof csrf !== 'string' || !/^[A-Za-z0-9+/_=-]{16,512}$/.test(csrf))
        throw new Error('无法获取论坛防伪令牌');
      const seen = new Set<string>();
      let path = listPath;
      for (let page = 0; page < MAX_RECHECK_PAGES; page++) {
        if (seen.has(path)) throw new Error('原站书签核查遇到重复分页');
        seen.add(path);
        const data = (await (await request(path))!.json()) as {
          bookmarks?: unknown;
          user_bookmark_list?: { bookmarks?: RawBookmarkItem[]; more_bookmarks_url?: unknown };
        };
        const list = data?.user_bookmark_list;
        const empty =
          !!data &&
          typeof data === 'object' &&
          list === undefined &&
          Array.isArray(data.bookmarks) &&
          !data.bookmarks.length;
        if (!empty && !Array.isArray(list?.bookmarks)) throw new Error('原站书签核查未返回列表');
        const matches = (empty ? [] : list!.bookmarks!).filter(
          (item) => item?.id === target.nativeId,
        );
        if (matches.length) {
          const current = matches.length === 1 && readNativeCleanupTarget(matches[0]!);
          if (
            !current ||
            (['topicId', 'postNumber', 'type', 'targetId', 'createdAt', 'updatedAt'] as const).some(
              (k) => current[k] !== target[k],
            )
          )
            return 'retained';
          if (!(await sameSession())) return 'account-changed';
          const response = await request(`/bookmarks/${target.nativeId}.json`, csrf, authorize);
          if (!response) return 'stopped';
          const result = (await response.json()) as {
            success?: unknown;
          };
          if (result?.success !== 'OK') throw new Error('论坛未明确确认取消结果');
          return 'cancelled';
        }
        const more = empty ? undefined : list?.more_bookmarks_url;
        if (more == null || more === '') return 'retained';
        if (typeof more !== 'string') throw new Error('原站书签核查分页无效');
        const next = new URL(more, origin);
        if (
          next.origin !== origin ||
          next.username ||
          next.password ||
          next.hash ||
          decodeURIComponent(
            next.pathname.replace(/\/bookmarks$/, '/bookmarks.json'),
          ).toLowerCase() !== decodeURIComponent(listPath).toLowerCase() ||
          [...next.searchParams.keys()].some((key) => key !== 'page') ||
          !/^\d+$/.test(next.searchParams.get('page') ?? '')
        )
          throw new Error('原站书签核查分页无效');
        path = `${listPath}${next.search}`;
      }
      return 'pending';
    },
  };
}
