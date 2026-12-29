import type { AliveStatus } from '@/types';
import {
  AbortOperationError,
  CloudflareChallengeError,
  DiscourseRateLimiter,
  parseRetryAfterMs,
  RateLimitPauseError,
  type RetryableHttpError,
  UnauthorizedDiscourseError,
} from './rate-limiter';

export interface NativeDiscourseBookmark {
  topicId: number;
  postNumber: number;
  postId?: number;
  url: string;
  title: string;
  author: string;
  categoryId?: number;
  discourseCategory: string;
  discourseTags: string[];
  excerpt: string;
  note?: string;
  pinned?: boolean;
  isPrivateMessage?: boolean;
  postCreatedAt?: number;
  createdAt: number;
}

interface RawBookmarkItem {
  id?: number;
  topic_id?: number;
  bookmarkable_id?: number;
  bookmarkable_type?: string;
  linked_post_number?: number;
  title?: string;
  slug?: string;
  name?: string | null;
  category_id?: number;
  category_name?: string;
  tags?: string[];
  excerpt?: string;
  pinned?: boolean;
  archetype?: string;
  user?: { username?: string };
  created_at?: string;
  post_created_at?: string;
  topic_created_at?: string;
}

interface RawBookmarksResponse {
  user_bookmark_list?: {
    more_bookmarks_url?: string;
    bookmarks?: RawBookmarkItem[];
  };
}

interface RawCategoryItem {
  id?: number;
  name?: string;
}

interface RawPostJson {
  id?: number;
  topic_id?: number;
  post_number?: number;
  created_at?: string;
  cooked?: string;
}

interface RawTopicJson {
  id?: number;
  created_at?: string;
  category_id?: number;
  tags?: string[];
  post_stream?: {
    posts?: RawPostJson[];
  };
}

function parseIsoTimestamp(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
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

/** 精准区分 Cloudflare HTML 挑战页与 Discourse 正常 JSON 403（如单帖权限不足） */
export async function inspectResponseForCloudflareOrAuth(res: Response): Promise<string | null> {
  const cfMitigated = res.headers.get('cf-mitigated');
  if (cfMitigated?.toLowerCase().includes('challenge')) {
    throw new CloudflareChallengeError();
  }

  if (res.status === 401) {
    throw new UnauthorizedDiscourseError();
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    const text = await res.text().catch(() => '');
    const lower = text.toLowerCase();
    if (
      res.status === 403 ||
      res.status === 503 ||
      lower.includes('just a moment') ||
      lower.includes('cf-challenge') ||
      lower.includes('_cf_chl_opt') ||
      lower.includes('attention required! | cloudflare')
    ) {
      throw new CloudflareChallengeError();
    }
    return text;
  }

  return null;
}

/** 将 Discourse bookmarks.json 返回的含 HTML 标签/实体的 excerpt 清洗为干净纯文本摘要 */
export function cleanBookmarkExcerpt(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/<img[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&hellip;/g, '…')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 通过 /session/current.json 自动探测当前浏览器在目标 Discourse 站点的登录用户名 */
export async function detectCurrentDiscourseUser(params: {
  baseOrigin: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ username: string | null }> {
  const origin = params.baseOrigin.replace(/\/+$/, '');
  const fetchFn = params.fetchImpl ?? fetch;
  if (params.signal?.aborted) throw new AbortOperationError();

  const res = await fetchFn(`${origin}/session/current.json`, {
    credentials: 'include',
    signal: params.signal,
    headers: {
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
  });

  if (res.status === 404) {
    return { username: null };
  }
  await inspectResponseForCloudflareOrAuth(res);

  if (!res.ok) {
    if (res.status === 403) return { username: null };
    throw makeHttpError(`检测登录账号失败 (HTTP ${res.status})`, res.status);
  }

  const data = (await res.json().catch(() => null)) as {
    current_user?: { username?: string };
  } | null;
  const username = data?.current_user?.username?.trim() || null;
  return { username };
}

/** 拉取一次 /site.json（兜底 /categories.json）建立 category_id → 真实板块名映射 */
export async function fetchCategoryMap(params: {
  baseOrigin: string;
  limiter?: DiscourseRateLimiter;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<Map<number, string>> {
  const origin = params.baseOrigin.replace(/\/+$/, '');
  const fetchFn = params.fetchImpl ?? fetch;
  const map = new Map<number, string>();

  const runFetch = async (path: string): Promise<RawCategoryItem[]> => {
    const res = await fetchFn(`${origin}${path}`, {
      credentials: 'include',
      signal: params.signal,
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    await inspectResponseForCloudflareOrAuth(res);
    if (!res.ok) {
      throw makeHttpError(
        `拉取板块目录失败 (HTTP ${res.status})`,
        res.status,
        res.headers.get('Retry-After'),
      );
    }
    const json = (await res.json().catch(() => ({}))) as {
      categories?: RawCategoryItem[];
      category_list?: { categories?: RawCategoryItem[] };
    };
    return json.categories ?? json.category_list?.categories ?? [];
  };

  try {
    const list = params.limiter
      ? await params.limiter.schedule(() => runFetch('/site.json'), params.signal)
      : await runFetch('/site.json');
    for (const c of list) {
      if (typeof c.id === 'number' && c.name?.trim()) {
        map.set(c.id, c.name.trim());
      }
    }
  } catch (err) {
    if (
      err instanceof CloudflareChallengeError ||
      err instanceof UnauthorizedDiscourseError ||
      err instanceof RateLimitPauseError ||
      err instanceof AbortOperationError
    ) {
      throw err;
    }
    // 板块映射失败不阻断书签主流程，静默降级
  }

  return map;
}

export interface FetchNativeBookmarksResult {
  items: NativeDiscourseBookmark[];
  pagesFetched: number;
  skippedNonPostCount: number;
  hitEarlyStop: boolean;
  reachedMaxPages: boolean;
}

/** 分页拉取 Discourse 原生书签：支持全量导入、置顶安全增量早停、过滤非帖子类型与板块名映射 */
export async function fetchNativeBookmarksPaged(params: {
  baseOrigin: string;
  username: string;
  mode?: 'full' | 'incremental';
  maxPages?: number;
  categoryMap?: Map<number, string>;
  existingIds?: Set<string>;
  consecutiveHitStopCount?: number;
  limiter?: DiscourseRateLimiter;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onPage?: (
    pageItems: NativeDiscourseBookmark[],
    meta: { pageNumber: number; skippedNonPostInPage: number },
  ) => Promise<void> | void;
}): Promise<FetchNativeBookmarksResult> {
  const origin = params.baseOrigin.replace(/\/+$/, '');
  const username = encodeURIComponent(params.username.trim());
  const mode = params.mode ?? 'full';
  const maxPages = params.maxPages ?? (mode === 'incremental' ? 10 : 50);
  const stopThreshold = params.consecutiveHitStopCount ?? 3;
  const limiter = params.limiter ?? new DiscourseRateLimiter();
  const fetchFn = params.fetchImpl ?? fetch;

  const collected: NativeDiscourseBookmark[] = [];
  let nextPath: string | null = `/u/${username}/bookmarks.json`;
  let pageCount = 0;
  let skippedNonPostCount = 0;
  let consecutiveExistingHits = 0;
  let hitEarlyStop = false;

  while (nextPath && pageCount < maxPages) {
    if (params.signal?.aborted) throw new AbortOperationError();
    const currentPath: string = nextPath;
    const requestUrl: string = currentPath.startsWith('http')
      ? currentPath
      : `${origin}${currentPath}`;

    const pageData: RawBookmarksResponse = await limiter.schedule<RawBookmarksResponse>(
      async () => {
        const res = await fetchFn(requestUrl, {
          credentials: 'include',
          signal: params.signal,
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        await inspectResponseForCloudflareOrAuth(res);
        if (!res.ok) {
          throw makeHttpError(
            `拉取书签失败 (HTTP ${res.status})`,
            res.status,
            res.headers.get('Retry-After'),
          );
        }
        return (await res.json()) as RawBookmarksResponse;
      },
      params.signal,
    );

    const list = pageData.user_bookmark_list;
    const rawItems = list?.bookmarks ?? [];
    const pageCollected: NativeDiscourseBookmark[] = [];
    let skippedNonPostInPage = 0;

    for (const item of rawItems) {
      // 跳过非帖子类型（如 Discourse ChatMessage 等无 topic_id 的书签），不污染知识库
      const rawType = item.bookmarkable_type;
      if (rawType && rawType !== 'Post' && rawType !== 'Topic') {
        skippedNonPostCount++;
        skippedNonPostInPage++;
        continue;
      }

      const topicId = item.topic_id ?? (rawType === 'Topic' ? item.bookmarkable_id : undefined);
      if (!topicId) {
        skippedNonPostCount++;
        skippedNonPostInPage++;
        continue;
      }

      const postNumber = item.linked_post_number ?? 1;
      const postId =
        rawType === 'Post'
          ? item.bookmarkable_id
          : !rawType && item.bookmarkable_id && item.bookmarkable_id !== topicId
            ? item.bookmarkable_id
            : undefined;
      const slug = item.slug || 'topic';
      const url = `${origin}/t/${slug}/${topicId}${postNumber > 1 ? `/${postNumber}` : ''}`;

      const resolvedCategory =
        item.category_name?.trim() ||
        (typeof item.category_id === 'number'
          ? params.categoryMap?.get(item.category_id)
          : undefined) ||
        '';

      const parsed: NativeDiscourseBookmark = {
        topicId,
        postNumber,
        postId,
        url,
        title: item.title || `帖子 #${topicId}`,
        author: item.user?.username || '未知作者',
        categoryId: item.category_id,
        discourseCategory: resolvedCategory,
        discourseTags: Array.isArray(item.tags) ? item.tags : [],
        excerpt: cleanBookmarkExcerpt(item.excerpt),
        note: item.name?.trim() || undefined,
        pinned: Boolean(item.pinned),
        isPrivateMessage: item.archetype === 'private_message',
        postCreatedAt: parseIsoTimestamp(item.post_created_at ?? item.topic_created_at),
        createdAt: parseIsoTimestamp(item.created_at) ?? Date.now(),
      };

      const bookmarkId = `${topicId}:${postNumber}`;
      const alreadyExists = Boolean(params.existingIds?.has(bookmarkId));

      collected.push(parsed);
      pageCollected.push(parsed);

      // 增量早停：跳过置顶书签（pinned 始终排最前），仅对非置顶老书签连续命中达阈值后立刻停翻页
      if (mode === 'incremental' && params.existingIds && !parsed.pinned) {
        if (alreadyExists) {
          consecutiveExistingHits++;
          if (consecutiveExistingHits >= stopThreshold) {
            hitEarlyStop = true;
            break;
          }
        } else {
          consecutiveExistingHits = 0;
        }
      }
    }

    pageCount++;
    if (params.onPage) {
      await params.onPage(pageCollected, { pageNumber: pageCount, skippedNonPostInPage });
    }

    if (hitEarlyStop) {
      break;
    }

    const more = list?.more_bookmarks_url;
    if (!more || rawItems.length === 0) {
      nextPath = null;
    } else {
      nextPath = more.includes('.json') ? more : more.replace('/bookmarks', '/bookmarks.json');
    }
  }

  return {
    items: collected,
    pagesFetched: pageCount,
    skippedNonPostCount,
    hitEarlyStop,
    reachedMaxPages: Boolean(nextPath && pageCount >= maxPages && !hitEarlyStop),
  };
}

/** 向后兼容包装：拉取全部原生书签 */
export async function fetchAllNativeBookmarks(params: {
  baseOrigin: string;
  username: string;
  maxPages?: number;
  limiter?: DiscourseRateLimiter;
  fetchImpl?: typeof fetch;
}): Promise<NativeDiscourseBookmark[]> {
  const result = await fetchNativeBookmarksPaged({
    ...params,
    mode: 'full',
  });
  return result.items;
}

export type FetchPostCookedResult =
  | {
      status: 'ok';
      cookedHtml: string;
      postId?: number;
      postCreatedAt?: number;
      categoryId?: number;
      tags?: string[];
    }
  | { status: 'deleted' }
  | { status: 'forbidden' };

/** 精准拉取指定帖子（或指定楼层）的完整 cooked HTML，区分 404/403 权限不足与 Cloudflare 拦截 */
export async function fetchPostCookedHtml(params: {
  baseOrigin: string;
  topicId: number;
  postNumber: number;
  postId?: number;
  limiter?: DiscourseRateLimiter;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<FetchPostCookedResult> {
  const origin = params.baseOrigin.replace(/\/+$/, '');
  const limiter = params.limiter ?? new DiscourseRateLimiter();
  const fetchFn = params.fetchImpl ?? fetch;

  const requestJson = async (url: string) =>
    limiter.schedule(async () => {
      const res = await fetchFn(url, {
        credentials: 'include',
        signal: params.signal,
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      await inspectResponseForCloudflareOrAuth(res);

      if (res.status === 404 || res.status === 410) {
        return { kind: 'deleted' as const };
      }
      if (res.status === 403) {
        return { kind: 'forbidden' as const };
      }
      if (!res.ok) {
        throw makeHttpError(
          `拉取正文失败 (HTTP ${res.status})`,
          res.status,
          res.headers.get('Retry-After'),
        );
      }
      const data = (await res.json()) as unknown;
      return { kind: 'ok' as const, data };
    }, params.signal);

  // 1. 已知精确 post_id：直接拉取单楼层 JSON（最省流量、最准确）
  if (params.postId) {
    const res = await requestJson(`${origin}/posts/${params.postId}.json`);
    if (res.kind === 'deleted') return { status: 'deleted' };
    if (res.kind === 'forbidden') return { status: 'forbidden' };
    const post = res.data as RawPostJson;
    if (typeof post.cooked === 'string' && post.cooked.trim()) {
      return {
        status: 'ok',
        cookedHtml: post.cooked,
        postId: post.id ?? params.postId,
        postCreatedAt: parseIsoTimestamp(post.created_at),
      };
    }
    return { status: 'deleted' };
  }

  // 2. 兜底按 topicId + postNumber 拉取话题切片，严格匹配对应楼层（绝不拿主楼顶替已删楼层）
  const topicUrl =
    params.postNumber > 1
      ? `${origin}/t/${params.topicId}/${params.postNumber}.json`
      : `${origin}/t/${params.topicId}.json`;
  const res = await requestJson(topicUrl);
  if (res.kind === 'deleted') return { status: 'deleted' };
  if (res.kind === 'forbidden') return { status: 'forbidden' };

  const topic = res.data as RawTopicJson;
  const posts = topic.post_stream?.posts ?? [];
  const exactPost = posts.find((p) => p.post_number === params.postNumber);
  if (!exactPost?.cooked?.trim()) {
    return { status: 'deleted' };
  }

  return {
    status: 'ok',
    cookedHtml: exactPost.cooked,
    postId: exactPost.id,
    postCreatedAt: parseIsoTimestamp(
      exactPost.created_at ?? (params.postNumber === 1 ? topic.created_at : undefined),
    ),
    categoryId: topic.category_id,
    tags: Array.isArray(topic.tags) ? topic.tags : undefined,
  };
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
