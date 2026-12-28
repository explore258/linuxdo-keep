import type { AliveStatus } from '@/types';
import { DiscourseRateLimiter, parseRetryAfterMs, type RetryableHttpError } from './rate-limiter';

export interface NativeDiscourseBookmark {
  topicId: number;
  postNumber: number;
  url: string;
  title: string;
  author: string;
  discourseCategory: string;
  discourseTags: string[];
  excerpt: string;
  createdAt: number;
}

interface RawBookmarkItem {
  topic_id?: number;
  bookmarkable_id?: number;
  linked_post_number?: number;
  title?: string;
  slug?: string;
  tags?: string[];
  excerpt?: string;
  user?: { username?: string };
  created_at?: string;
  category_name?: string;
}

interface RawBookmarksResponse {
  user_bookmark_list?: {
    more_bookmarks_url?: string;
    bookmarks?: RawBookmarkItem[];
  };
}

function makeHttpError(
  message: string,
  status: number,
  retryAfter?: string | null,
): RetryableHttpError {
  const err = new Error(message) as RetryableHttpError;
  err.status = status;
  err.retryAfterMs = parseRetryAfterMs(retryAfter ?? null);
  return err;
}

export async function fetchAllNativeBookmarks(params: {
  baseOrigin: string;
  username: string;
  maxPages?: number;
  limiter?: DiscourseRateLimiter;
  fetchImpl?: typeof fetch;
}): Promise<NativeDiscourseBookmark[]> {
  const origin = params.baseOrigin.replace(/\/+$/, '');
  const username = encodeURIComponent(params.username.trim());
  const maxPages = params.maxPages ?? 30;
  const limiter = params.limiter ?? new DiscourseRateLimiter();
  const fetchFn = params.fetchImpl ?? fetch;

  const collected: NativeDiscourseBookmark[] = [];
  let nextPath: string | null = `/u/${username}/bookmarks.json`;
  let pageCount = 0;

  while (nextPath && pageCount < maxPages) {
    const currentPath: string = nextPath;
    const requestUrl: string = currentPath.startsWith('http')
      ? currentPath
      : `${origin}${currentPath}`;

    const pageData: RawBookmarksResponse = await limiter.schedule<RawBookmarksResponse>(
      async () => {
        const res = await fetchFn(requestUrl, {
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!res.ok) {
          throw makeHttpError(
            `拉取书签失败 (HTTP ${res.status})`,
            res.status,
            res.headers.get('Retry-After'),
          );
        }
        return (await res.json()) as RawBookmarksResponse;
      },
    );

    const list = pageData.user_bookmark_list;
    const items = list?.bookmarks ?? [];

    for (const item of items) {
      const topicId = item.topic_id ?? item.bookmarkable_id;
      if (!topicId) continue;
      const postNumber = item.linked_post_number ?? 1;
      const slug = item.slug || 'topic';
      const url = `${origin}/t/${slug}/${topicId}${postNumber > 1 ? `/${postNumber}` : ''}`;

      collected.push({
        topicId,
        postNumber,
        url,
        title: item.title || `帖子 #${topicId}`,
        author: item.user?.username || '未知作者',
        discourseCategory: item.category_name || '',
        discourseTags: Array.isArray(item.tags) ? item.tags : [],
        excerpt: item.excerpt || '',
        createdAt: item.created_at ? Date.parse(item.created_at) || Date.now() : Date.now(),
      });
    }

    pageCount++;
    const more = list?.more_bookmarks_url;
    if (!more || items.length === 0) {
      nextPath = null;
    } else {
      nextPath = more.includes('.json') ? more : more.replace('/bookmarks', '/bookmarks.json');
    }
  }

  return collected;
}

/** 低频检查单条收藏帖子的存活状态（404/410 → deleted，401/403 → forbidden） */
export async function checkBookmarkAlive(params: {
  url: string;
  topicId: number;
  limiter?: DiscourseRateLimiter;
  fetchImpl?: typeof fetch;
}): Promise<AliveStatus> {
  const limiter = params.limiter ?? new DiscourseRateLimiter();
  const fetchFn = params.fetchImpl ?? fetch;

  let origin: string;
  try {
    origin = new URL(params.url).origin;
  } catch {
    return 'unknown';
  }

  const target = `${origin}/t/${params.topicId}.json`;

  try {
    return await limiter.schedule(async () => {
      const res = await fetchFn(target, {
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      if (res.status === 429 || res.status >= 500) {
        throw makeHttpError(
          `巡检触发限流/服务端错误 (${res.status})`,
          res.status,
          res.headers.get('Retry-After'),
        );
      }
      if (res.status === 200) return 'alive';
      if (res.status === 404 || res.status === 410) return 'deleted';
      if (res.status === 401 || res.status === 403) return 'forbidden';
      return 'unknown';
    });
  } catch {
    return 'unknown';
  }
}
