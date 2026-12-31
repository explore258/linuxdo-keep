import { expect, it } from 'vitest';
import { fetchNativeBookmarksPaged, fetchPostCookedHtml } from '@/core/discourse/api';
import { readTagNames } from '@/core/tags/normalize';

it('保留完整标签，不截断长名称或限制论坛标签数量', () => {
  const valid = Array.from({ length: 15 }, (_, i) => `较长的标签名称 ${i} ${'x'.repeat(25)}`);
  expect(readTagNames(valid)).toBe(valid);
  expect(readTagNames([null, '', {}, ...valid.map((name) => ({ name }))])).toEqual(valid);
  expect(readTagNames(null)).toEqual([]);
  expect(readTagNames('not-an-array')).toEqual([]);
});
it('原生列表和主题正文能识别混合标签格式', async () => {
  const tags = [
    { name: ' Docker ', slug: 'docker' },
    'NAS',
    { slug: 'self-hosted' },
    null,
    {},
    135,
  ];
  const baseOrigin = 'https://linux.do';
  const list = await fetchNativeBookmarksPaged({
    baseOrigin,
    username: 'example',
    fetchImpl: async () =>
      Response.json({ user_bookmark_list: { bookmarks: [{ topic_id: 5, tags }] } }),
  });
  const expected = ['Docker', 'NAS', 'self-hosted'];
  expect(list.items[0]?.discourseTags).toEqual(expected);
  const result = await fetchPostCookedHtml({
    baseOrigin,
    topicId: 5,
    postNumber: 1,
    fetchImpl: async () =>
      Response.json({
        id: 5,
        tags,
        post_stream: {
          posts: [{ id: 501, topic_id: 5, post_number: 1, cooked: '<p>正文</p>' }],
        },
      }),
  });
  expect(result).toMatchObject({ status: 'ok', tags: expected });
});
