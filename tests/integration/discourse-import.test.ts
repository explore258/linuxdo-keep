// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkBookmarkAlive, fetchAllNativeBookmarks } from '@/core/discourse/api';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';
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
});
