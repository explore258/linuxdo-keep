// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  checkBookmarkAlive,
  cleanBookmarkExcerpt,
  detectCurrentDiscourseUser,
  fetchAllNativeBookmarks,
  fetchCategoryMap,
  fetchNativeBookmarksPaged,
  fetchPostCookedHtml,
} from '@/core/discourse/api';
import {
  CloudflareChallengeError,
  DiscourseRateLimiter,
  RateLimitPauseError,
} from '@/core/discourse/rate-limiter';
import bookmarksFixtures from '../fixtures/bookmarks-api.json';

let page1Attempts = 0;

const server = setupServer(
  http.get('https://mock-linux.do/u/tester/bookmarks.json', ({ request }) => {
    const url = new URL(request.url);
    const page = url.searchParams.get('page');
    if (page === '1') {
      page1Attempts++;
      if (page1Attempts === 1) {
        return new HttpResponse('Rate limited', {
          status: 429,
          headers: { 'Retry-After': '0' },
        });
      }
      return HttpResponse.json(bookmarksFixtures.page1);
    }
    return HttpResponse.json(bookmarksFixtures.page0);
  }),
  http.get('https://mock-linux.do/t/200.json', () => HttpResponse.json({ id: 200 })),
  http.get('https://mock-linux.do/t/404.json', () => new HttpResponse(null, { status: 404 })),
  http.get('https://mock-linux.do/t/403.json', () => new HttpResponse(null, { status: 403 })),
  http.get('https://mock-linux.do/session/current.json', () =>
    HttpResponse.json({ current_user: { username: 'edge_user' } }),
  ),
  http.get('https://mock-linux.do/site.json', () =>
    HttpResponse.json({
      categories: [
        { id: 4, name: '开发调优' },
        { id: 99, name: '深海' },
      ],
    }),
  ),
  http.get('https://mock-linux.do/posts/9001.json', () =>
    HttpResponse.json({
      id: 9001,
      topic_id: 3001,
      post_number: 5,
      created_at: '2025-04-18T12:34:56.000Z',
      cooked: '<p>精准第 5 楼完整正文</p><pre><code>echo ok</code></pre>',
    }),
  ),
  http.get('https://mock-linux.do/posts/9404.json', () => new HttpResponse(null, { status: 404 })),
  http.get('https://mock-linux.do/posts/9403.json', () =>
    HttpResponse.json({ errors: ['无权查看此话题'] }, { status: 403 }),
  ),
  http.get(
    'https://mock-linux.do/posts/9503.json',
    () =>
      new HttpResponse('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'Content-Type': 'text/html' },
      }),
  ),
  http.get('https://mock-linux.do/t/3002/14.json', () =>
    HttpResponse.json({
      id: 3002,
      post_stream: {
        // 故意仅包含 1 楼（模拟第 14 楼已被删），验证绝不拿主楼顶替
        posts: [{ id: 100, post_number: 1, cooked: '<p>主楼内容</p>' }],
      },
    }),
  ),
);

describe('Discourse 原生书签分页导入与存活巡检 (discourse-import)', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  afterEach(() => {
    page1Attempts = 0;
    server.resetHandlers();
  });

  it('跨页拉取书签并在中途遭遇 429 时自动退避重试且完整返回全部条目', async () => {
    const limiter = new DiscourseRateLimiter({
      minIntervalMs: 0,
      maxRetries: 2,
      sleepFn: async () => undefined,
    });

    const items = await fetchAllNativeBookmarks({
      baseOrigin: 'https://mock-linux.do',
      username: 'tester',
      limiter,
    });

    expect(page1Attempts).toBe(2);
    expect(items).toHaveLength(3);
    expect(items[0]?.topicId).toBe(200101);
    expect(items[1]?.postNumber).toBe(14);
    expect(items[1]?.url).toBe('https://mock-linux.do/t/free-gpu-deals/200102/14');
    expect(items[2]?.topicId).toBe(200103);
  });

  it('失效巡检遇到站点验证时返回未知，不将收藏标为无权限', async () => {
    const status = await checkBookmarkAlive({
      url: 'https://mock-linux.do/t/topic/900',
      topicId: 900,
      fetchImpl: async () =>
        new Response('verify', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
    });
    expect(status).toBe('unknown');
  });

  it('存活巡检准确区分 200(alive)、404(deleted)、403(forbidden)', async () => {
    const limiter = new DiscourseRateLimiter({
      minIntervalMs: 0,
      sleepFn: async () => undefined,
    });

    expect(
      await checkBookmarkAlive({ url: 'https://mock-linux.do/t/topic/200', topicId: 200, limiter }),
    ).toBe('alive');
    expect(
      await checkBookmarkAlive({ url: 'https://mock-linux.do/t/topic/404', topicId: 404, limiter }),
    ).toBe('deleted');
    expect(
      await checkBookmarkAlive({ url: 'https://mock-linux.do/t/topic/403', topicId: 403, limiter }),
    ).toBe('forbidden');
  });

  it('自动识别账号、板块名映射、跳过非帖子书签、置顶安全增量早停与 HTML 摘要清洗', async () => {
    let page1Requested = false;
    server.use(
      http.get('https://mock-linux.do/u/edge_user/bookmarks.json', ({ request }) => {
        const page = new URL(request.url).searchParams.get('page');
        if (page === '1') {
          page1Requested = true;
          return HttpResponse.json({ user_bookmark_list: { bookmarks: [] } });
        }
        return HttpResponse.json({
          user_bookmark_list: {
            more_bookmarks_url: '/u/edge_user/bookmarks.json?page=1',
            bookmarks: [
              // 置顶老书签不计入早停计数
              {
                id: 1,
                topic_id: 500,
                bookmarkable_type: 'Post',
                bookmarkable_id: 5001,
                linked_post_number: 1,
                title: '置顶老帖',
                pinned: true,
                category_id: 4,
              },
              // 聊天消息书签应被跳过
              {
                id: 2,
                bookmarkable_type: 'ChatMessage',
                bookmarkable_id: 8888,
                title: '群聊消息',
              },
              // 真正的新增手机书签（带备注、私信标识与 HTML 摘要）
              {
                id: 3,
                topic_id: 501,
                bookmarkable_type: 'Post',
                bookmarkable_id: 5010,
                linked_post_number: 3,
                title: '手机端新增收藏',
                name: '回去电脑配环境',
                category_id: 99,
                archetype: 'private_message',
                excerpt: '<p>Hello &amp; <b>world</b>&hellip;</p>',
                tags: ['docker'],
                user: { username: 'alice' },
              },
              // 到达上次成功同步的非置顶边界 → 本页结束后停止，不再拉取 page=1
              { id: 4, topic_id: 502, linked_post_number: 1, title: '老帖 A', category_id: 4 },
              { id: 5, topic_id: 503, linked_post_number: 1, title: '老帖 B', category_id: 4 },
              { id: 6, topic_id: 504, linked_post_number: 1, title: '老帖 C', category_id: 4 },
            ],
          },
        });
      }),
    );

    const limiter = new DiscourseRateLimiter({ minIntervalMs: 0, sleepFn: async () => undefined });
    const detected = await detectCurrentDiscourseUser({ baseOrigin: 'https://mock-linux.do' });
    expect(detected.username).toBe('edge_user');

    const catMap = await fetchCategoryMap({ baseOrigin: 'https://mock-linux.do', limiter });
    expect(catMap.get(4)).toBe('开发调优');
    expect(catMap.get(99)).toBe('深海');

    const res = await fetchNativeBookmarksPaged({
      baseOrigin: 'https://mock-linux.do',
      username: 'edge_user',
      mode: 'incremental',
      categoryMap: catMap,
      stopAtNativeId: 6,
      limiter,
    });

    expect(res.hitEarlyStop).toBe(true);
    expect(page1Requested).toBe(false);
    expect(res.skippedNonPostCount).toBe(1);
    const fresh = res.items.find((i) => i.topicId === 501);
    expect(fresh?.postId).toBe(5010);
    expect(fresh?.discourseCategory).toBe('深海');
    expect(fresh?.note).toBe('回去电脑配环境');
    expect(fresh?.isPrivateMessage).toBe(true);
    expect(fresh?.excerpt).toBe('Hello & world…');
    expect(cleanBookmarkExcerpt('A<br>B &lt;tag&gt;')).toBe('A B <tag>');
  });

  it('正文补抓精准区分 200 正文、404 删帖、楼层缺失、JSON 403 无权限、Cloudflare HTML 403 与连续 429 熔断', async () => {
    const limiter = new DiscourseRateLimiter({
      minIntervalMs: 0,
      maxConsecutiveRateLimits: 2,
      sleepFn: async () => undefined,
    });

    const ok = await fetchPostCookedHtml({
      baseOrigin: 'https://mock-linux.do',
      topicId: 3001,
      postNumber: 5,
      postId: 9001,
      limiter,
    });
    expect(ok.status).toBe('ok');
    if (ok.status === 'ok') {
      expect(ok.cookedHtml).toContain('精准第 5 楼完整正文');
      expect(ok.postCreatedAt).toBe(Date.parse('2025-04-18T12:34:56.000Z'));
    }

    expect(
      (
        await fetchPostCookedHtml({
          baseOrigin: 'https://mock-linux.do',
          topicId: 3001,
          postNumber: 1,
          postId: 9404,
          limiter,
        })
      ).status,
    ).toBe('deleted');

    // 第 14 楼缺失但话题返回 HTTP 200：返回可重试的 missing-floor，绝不误判为已删除或拿主楼顶替
    expect(
      (
        await fetchPostCookedHtml({
          baseOrigin: 'https://mock-linux.do',
          topicId: 3002,
          postNumber: 14,
          limiter,
        })
      ).status,
    ).toBe('missing-floor');

    // Discourse JSON 403：返回单帖 forbidden，不抛风控异常
    expect(
      (
        await fetchPostCookedHtml({
          baseOrigin: 'https://mock-linux.do',
          topicId: 3001,
          postNumber: 1,
          postId: 9403,
          limiter,
        })
      ).status,
    ).toBe('forbidden');

    // Cloudflare HTML 403：直接抛出 CloudflareChallengeError 触发硬熔断
    await expect(
      fetchPostCookedHtml({
        baseOrigin: 'https://mock-linux.do',
        topicId: 3001,
        postNumber: 1,
        postId: 9503,
        limiter,
      }),
    ).rejects.toBeInstanceOf(CloudflareChallengeError);

    // 连续 2 次 429 触发 RateLimitPauseError 安全暂停
    server.use(
      http.get(
        'https://mock-linux.do/posts/9429.json',
        () =>
          new HttpResponse('Too Many Requests', { status: 429, headers: { 'Retry-After': '0' } }),
      ),
    );
    await expect(
      fetchPostCookedHtml({
        baseOrigin: 'https://mock-linux.do',
        topicId: 3001,
        postNumber: 1,
        postId: 9429,
        limiter,
      }),
    ).rejects.toBeInstanceOf(RateLimitPauseError);
  });
});
