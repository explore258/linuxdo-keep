import type { NativeCleanupTarget } from '@/core/sync/native-cleanup-state';
import { readTagNames } from '@/core/tags/normalize';
import type { AliveStatus } from '@/types';
import {
  AbortOperationError,
  CloudflareChallengeError,
  DiscourseRateLimiter,
  ForumAccessError,
  parseRetryAfterMs,
  RateLimitPauseError,
  type RetryableHttpError,
  UnauthorizedDiscourseError,
} from './rate-limiter';

export interface NativeDiscourseBookmark {
  nativeId?: number;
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
  cleanupTarget?: NativeCleanupTarget;
}

export interface RawBookmarkItem {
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
  tags?: unknown;
  excerpt?: string;
  pinned?: boolean | null;
  archetype?: string;
  user?: { username?: string };
  created_at?: string;
  reminder_at?: unknown;
  notes?: unknown;
  note?: unknown;
  updated_at?: unknown;
  deleted?: unknown;
  hidden?: unknown;
  reminder_at_ics_start?: unknown;
  reminder_at_ics_end?: unknown;
  post_created_at?: string;
  topic_created_at?: string;
}

export function readNativeCleanupTarget(item: RawBookmarkItem): NativeCleanupTarget | undefined {
  const { id, topic_id, bookmarkable_id, bookmarkable_type, linked_post_number, created_at } = item;
  if (
    !positiveId(id) ||
    !positiveId(topic_id) ||
    !positiveId(bookmarkable_id) ||
    (bookmarkable_type !== 'Post' && bookmarkable_type !== 'Topic') ||
    !positiveId(linked_post_number) ||
    (bookmarkable_type === 'Topic' && (bookmarkable_id !== topic_id || linked_post_number !== 1)) ||
    // Discourse PostgreSQL bookmarks.pinned 默认列值为 NULL（仅 true 表示置顶）
    (item.pinned !== false && item.pinned !== null) ||
    item.deleted !== false ||
    item.hidden !== false ||
    item.archetype !== 'regular' ||
    (item.name !== null && item.name !== '') ||
    item.reminder_at !== null ||
    item.reminder_at_ics_start != null ||
    item.reminder_at_ics_end != null ||
    (item.notes != null && item.notes !== '') ||
    (item.note != null && item.note !== '')
  )
    return undefined;
  const createdAt = readBookmarkTimestamp(created_at);
  const updatedAt = readBookmarkTimestamp(item.updated_at);
  if (createdAt === undefined || updatedAt === undefined || updatedAt < createdAt) return undefined;
  return {
    nativeId: id,
    topicId: topic_id,
    postNumber: linked_post_number,
    type: bookmarkable_type,
    targetId: bookmarkable_id,
    createdAt,
    updatedAt,
  };
}

function readBookmarkTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const m = value.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|([+-])(\d{2}):(\d{2}))$/,
  );
  if (!m) return undefined;
  const iso = `${m[1]}.${(m[2] ?? '').slice(0, 3).padEnd(3, '0')}Z`;
  const utc = Date.parse(iso);
  if (!Number.isFinite(utc) || new Date(utc).toISOString() !== iso) return undefined;
  const oh = m[3] ? Number(m[4]) : 0;
  const om = m[3] ? Number(m[5]) : 0;
  if (oh > 23 || om > 59) return undefined;
  const stamp = utc - (m[3] === '+' ? 1 : -1) * (oh * 60 + om) * 60_000;
  return stamp > 0 ? stamp : undefined;
}

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

interface RawBookmarksResponse {
  bookmarks?: unknown;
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
  updated_at?: string;
  version?: number;
  cooked?: string;
}

interface RawTopicJson {
  id?: number;
  created_at?: string;
  category_id?: number;
  tags?: unknown;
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

// 只有明确的验证标记才提示人机验证。HTML 错误页不能当成楼层永久失效。
export async function inspectResponseForCloudflareOrAuth(res: Response, stage = '论坛') {
  const label = `${stage}（HTTP ${res.status}）`;
  const html = res.headers.get('content-type')?.toLowerCase().includes('text/html');
  const challenge = res.headers.get('cf-mitigated')?.toLowerCase().includes('challenge');
  if (challenge)
    throw new CloudflareChallengeError(`${label}：站点要求验证，请先在论坛完成验证，任务已停止。`);
  if (res.status === 401)
    throw new UnauthorizedDiscourseError(`${label}：登录已失效，请在当前浏览器登录 Linux.do。`);
  if (html) {
    const text = await res.text().catch(() => '');
    if (
      /<title[^>]*>\s*just a moment|cf-challenge|_cf_chl_opt|id=["']challenge-(?:form|stage|running)["']/i.test(
        text,
      )
    ) {
      throw new CloudflareChallengeError(
        `${label}：站点要求验证，请先在论坛完成验证，任务已停止。`,
      );
    }
    if (res.status === 403 || /attention required! \| cloudflare/i.test(text)) {
      throw new ForumAccessError(`${label}：论坛拒绝访问，已停止请求。请稍后再试。`);
    }
    if (res.ok)
      throw new ForumAccessError(`${label}：返回了网页，未获得接口数据。请确认论坛登录状态。`);
  }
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
const DISCOURSE_REQUEST_TIMEOUT_MS = 25_000;

function withRequestTimeoutSignal(
  signal?: AbortSignal,
  timeoutMs = DISCOURSE_REQUEST_TIMEOUT_MS,
): AbortSignal | undefined {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
    return signal;
  }
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeoutSignal]);
  }
  return signal;
}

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
    signal: withRequestTimeoutSignal(params.signal),
    headers: {
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
  });

  await inspectResponseForCloudflareOrAuth(res, '账号识别');
  if (res.status === 403)
    throw new ForumAccessError('账号识别（HTTP 403）：论坛拒绝访问，已停止请求。');
  if (res.status === 429)
    throw new RateLimitPauseError('账号识别（HTTP 429）：请求过于频繁，请稍后再试。');
  if (res.status >= 500)
    throw new Error(`账号识别（HTTP ${res.status}）：论坛服务暂时不可用，请稍后再试。`);
  if (!res.ok) throw new Error(`账号识别失败（HTTP ${res.status}）`);
  const data = (await res.json().catch(() => null)) as {
    current_user?: { username?: string } | null;
  } | null;
  if (!data || typeof data !== 'object' || !('current_user' in data))
    throw new Error('账号识别返回格式异常，无法确认登录状态。');
  const raw = data.current_user?.username;
  return { username: typeof raw === 'string' ? raw.trim() || null : null };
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
      signal: withRequestTimeoutSignal(params.signal),
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    await inspectResponseForCloudflareOrAuth(res, '板块目录');
    if (res.status === 403)
      throw new ForumAccessError('板块目录（HTTP 403）：论坛拒绝访问，已停止请求。');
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
      err instanceof ForumAccessError ||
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
  nextPath?: string;
}

/** 分页拉取 Discourse 原生书签：支持全量导入、置顶安全增量早停、过滤非帖子类型与板块名映射 */
export async function fetchNativeBookmarksPaged(params: {
  baseOrigin: string;
  username: string;
  mode?: 'full' | 'incremental';
  maxPages?: number;
  categoryMap?: Map<number, string>;
  startPath?: string;
  stopAtNativeId?: number;
  seenPaths?: string[];
  limiter?: DiscourseRateLimiter;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onPage?: (
    pageItems: NativeDiscourseBookmark[],
    meta: {
      pageNumber: number;
      skippedNonPostInPage: number;
      nextPath?: string;
      currentPath: string;
    },
  ) => Promise<void> | void;
}): Promise<FetchNativeBookmarksResult> {
  const origin = params.baseOrigin.replace(/\/+$/, '');
  const username = encodeURIComponent(params.username.trim());
  const mode = params.mode ?? 'full';
  const maxPages = params.maxPages ?? (mode === 'incremental' ? 10 : 50);
  const firstPath = `/u/${username}/bookmarks.json`;
  const seen = new Set(params.seenPaths);
  function normalize(path: string) {
    const u = new URL(path, origin);
    const pathname = u.pathname.replace(/\/bookmarks$/, '/bookmarks.json');
    if (
      u.origin !== origin ||
      decodeURIComponent(pathname).toLowerCase() !== decodeURIComponent(firstPath).toLowerCase()
    )
      throw new Error('书签分页地址与当前账号不匹配');
    const value = pathname + u.search;
    if (seen.has(value)) throw new Error('书签接口返回重复分页，请稍后重新核对');
    return value;
  }
  const limiter = params.limiter ?? new DiscourseRateLimiter();
  const fetchFn = params.fetchImpl ?? fetch;

  const collected: NativeDiscourseBookmark[] = [];
  let nextPath: string | undefined = normalize(params.startPath ?? firstPath);
  let pageCount = 0;
  let skippedNonPostCount = 0;
  let hitEarlyStop = false;

  while (nextPath && pageCount < maxPages) {
    if (params.signal?.aborted) throw new AbortOperationError();
    const currentPath: string = nextPath;
    seen.add(currentPath);
    const requestUrl = origin + currentPath;

    const pageData: RawBookmarksResponse = await limiter.schedule<RawBookmarksResponse>(
      async () => {
        const res = await fetchFn(requestUrl, {
          credentials: 'include',
          signal: withRequestTimeoutSignal(params.signal),
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        await inspectResponseForCloudflareOrAuth(res, '书签列表');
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

    const list = pageData && typeof pageData === 'object' ? pageData.user_bookmark_list : undefined;
    const emptyTopLevel =
      pageData != null &&
      typeof pageData === 'object' &&
      list === undefined &&
      Array.isArray(pageData.bookmarks) &&
      pageData.bookmarks.length === 0;
    if (!emptyTopLevel && !Array.isArray(list?.bookmarks))
      throw new Error('书签接口缺少列表，已停止，未标记完成');
    const rawItems = emptyTopLevel ? [] : (list?.bookmarks ?? []);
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
      if (!topicId || !Number.isSafeInteger(topicId) || topicId < 1)
        throw new Error('书签缺少有效主题编号，请重试当前页');

      const postNumber = item.linked_post_number ?? 1;
      if (!Number.isSafeInteger(postNumber) || postNumber < 1)
        throw new Error('书签楼层无效，请重试当前页');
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
        nativeId: item.id,
        topicId,
        postNumber,
        postId,
        url,
        title: item.title || `帖子 #${topicId}`,
        author: item.user?.username || '未知作者',
        categoryId: item.category_id,
        discourseCategory: resolvedCategory,
        discourseTags: readTagNames(item.tags),
        excerpt: cleanBookmarkExcerpt(item.excerpt),
        note: item.name?.trim() || undefined,
        pinned: Boolean(item.pinned),
        isPrivateMessage: item.archetype === 'private_message',
        postCreatedAt: parseIsoTimestamp(item.post_created_at ?? item.topic_created_at),
        createdAt: parseIsoTimestamp(item.created_at) ?? Date.now(),
        cleanupTarget: readNativeCleanupTarget(item),
      };

      collected.push(parsed);
      pageCollected.push(parsed);
      // 只信任已完成轮次的原站边界，始终解析完整一页。
      if (
        mode === 'incremental' &&
        !parsed.pinned &&
        params.stopAtNativeId &&
        parsed.nativeId === params.stopAtNativeId
      )
        hitEarlyStop = true;
    }
    pageCount++;
    const more = emptyTopLevel ? undefined : list?.more_bookmarks_url;
    if (more != null && typeof more !== 'string') throw new Error('无效的书签分页地址');
    if (more && !rawItems.length) throw new Error('空页仍有下一页，请重新核对');
    nextPath = more && !hitEarlyStop ? normalize(more) : undefined;
    await params.onPage?.(pageCollected, {
      pageNumber: pageCount,
      skippedNonPostInPage,
      nextPath,
      currentPath,
    });
  }

  return {
    items: collected,
    nextPath,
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
  if (result.reachedMaxPages) throw new Error('书签仍有下一页，请分批继续导入');
  return result.items;
}

export type FetchPostCookedResult =
  | {
      status: 'ok';
      cookedHtml: string;
      postId?: number;
      topicId?: number;
      postNumber?: number;
      postCreatedAt?: number;
      editedAt?: number;
      categoryId?: number;
      tags?: string[];
    }
  | { status: 'deleted' }
  | { status: 'forbidden' }
  | { status: 'empty' }
  | { status: 'missing-floor' }
  | {
      status: 'mismatch';
      reason:
        | 'missing-identity'
        | 'post-id-mismatch'
        | 'topic-id-mismatch'
        | 'post-number-mismatch';
    };

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function resolveEditedAt(post: RawPostJson): number | undefined {
  const updated = parseIsoTimestamp(post.updated_at);
  if (updated === undefined) return undefined;
  const created = parseIsoTimestamp(post.created_at);
  if (typeof post.version === 'number' && post.version > 1) return updated;
  if (created !== undefined && updated > created) return updated;
  return undefined;
}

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
        signal: withRequestTimeoutSignal(params.signal),
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      await inspectResponseForCloudflareOrAuth(res, '正文补抓');

      if (res.status === 404 || res.status === 410) {
        return { kind: 'deleted' as const };
      }
      if (res.status === 403) {
        // 只有论坛返回明确的单帖权限错误才计入「无权限」，网关拒绝应保留待补抓状态。
        const body = (await res.json().catch(() => null)) as {
          error_type?: string;
          errors?: unknown;
        } | null;
        if (
          body?.error_type === 'invalid_access' ||
          body?.error_type === 'forbidden' ||
          (Array.isArray(body?.errors) &&
            body.errors.some(
              (e) =>
                typeof e === 'string' &&
                /无权|没有权限|无权限|not permitted|not allowed|don't have permission/i.test(e),
            ))
        ) {
          return { kind: 'forbidden' as const };
        }
        throw new ForumAccessError(
          '正文补抓（HTTP 403）：访问被拒绝，未确认帖子失效。请稍后查看原帖。',
        );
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

  // 1. 已知精确 post_id：正向核对响应自带的 id / topic_id / post_number，绝不以请求参数回填观察身份
  if (params.postId) {
    const res = await requestJson(`${origin}/posts/${params.postId}.json`);
    if (res.kind === 'deleted') return { status: 'deleted' };
    if (res.kind === 'forbidden') return { status: 'forbidden' };
    const post = res.data as RawPostJson;
    if (!post || typeof post !== 'object') {
      return { status: 'mismatch', reason: 'missing-identity' };
    }
    if (
      !isPositiveInt(post.id) ||
      !isPositiveInt(post.topic_id) ||
      !isPositiveInt(post.post_number)
    ) {
      return { status: 'mismatch', reason: 'missing-identity' };
    }
    if (post.id !== params.postId) {
      return { status: 'mismatch', reason: 'post-id-mismatch' };
    }
    if (post.topic_id !== params.topicId) {
      return { status: 'mismatch', reason: 'topic-id-mismatch' };
    }
    if (post.post_number !== params.postNumber) {
      return { status: 'mismatch', reason: 'post-number-mismatch' };
    }
    if (typeof post.cooked === 'string' && post.cooked.trim()) {
      return {
        status: 'ok',
        cookedHtml: post.cooked,
        postId: post.id,
        topicId: post.topic_id,
        postNumber: post.post_number,
        postCreatedAt: parseIsoTimestamp(post.created_at),
        editedAt: resolveEditedAt(post),
      };
    }
    return { status: 'empty' };
  }

  // 2. 兜底按 topicId + postNumber 拉取话题切片：HTTP 200 缺失目标楼层仅返回 missing-floor（保留重试），明确 404/410 才返回 deleted
  const topicUrl =
    params.postNumber > 1
      ? `${origin}/t/${params.topicId}/${params.postNumber}.json`
      : `${origin}/t/${params.topicId}.json`;
  const res = await requestJson(topicUrl);
  if (res.kind === 'deleted') return { status: 'deleted' };
  if (res.kind === 'forbidden') return { status: 'forbidden' };

  const topic = res.data as RawTopicJson;
  if (!topic || typeof topic !== 'object' || !isPositiveInt(topic.id)) {
    return { status: 'mismatch', reason: 'missing-identity' };
  }
  if (topic.id !== params.topicId) {
    return { status: 'mismatch', reason: 'topic-id-mismatch' };
  }
  const posts = Array.isArray(topic.post_stream?.posts) ? topic.post_stream.posts : [];
  const exactPost = posts.find((p) => p.post_number === params.postNumber);
  if (!exactPost) {
    return { status: 'missing-floor' };
  }
  if (!isPositiveInt(exactPost.id) || !isPositiveInt(exactPost.post_number)) {
    return { status: 'mismatch', reason: 'missing-identity' };
  }
  if (exactPost.topic_id !== undefined && exactPost.topic_id !== params.topicId) {
    return { status: 'mismatch', reason: 'topic-id-mismatch' };
  }
  if (!exactPost.cooked?.trim()) {
    return { status: 'empty' };
  }

  return {
    status: 'ok',
    cookedHtml: exactPost.cooked,
    postId: exactPost.id,
    topicId: exactPost.topic_id ?? topic.id,
    postNumber: exactPost.post_number,
    postCreatedAt: parseIsoTimestamp(
      exactPost.created_at ?? (params.postNumber === 1 ? topic.created_at : undefined),
    ),
    editedAt: resolveEditedAt(exactPost),
    categoryId: topic.category_id,
    tags: Array.isArray(topic.tags) ? readTagNames(topic.tags) : undefined,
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
        signal: withRequestTimeoutSignal(undefined),
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      await inspectResponseForCloudflareOrAuth(res, '失效巡检');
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
