import { describe, expect, it } from 'vitest';
import {
  extractArchivableImageUrls,
  isNoiseForumImageUrl,
  looksLikeImageUrl,
  normalizeMediaUrl,
} from '@/core/media/url-extract';

describe('media url-extract', () => {
  it('normalizeMediaUrl 仅接受 http/https 并移除 fragment，保留查询签名参数', () => {
    expect(normalizeMediaUrl('https://CDN.Example.COM/a/b.png?sig=123&exp=456#top')).toBe(
      'https://cdn.example.com/a/b.png?sig=123&exp=456',
    );
    expect(normalizeMediaUrl('http://img.test/pic.webp#frag')).toBe('http://img.test/pic.webp');
    expect(normalizeMediaUrl('data:image/png;base64,aaaa')).toBeNull();
    expect(normalizeMediaUrl('blob:https://linux.do/123')).toBeNull();
    expect(normalizeMediaUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeMediaUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeMediaUrl('')).toBeNull();
  });

  it('isNoiseForumImageUrl 过滤 Discourse 头像、表情与 SVG 徽章', () => {
    expect(isNoiseForumImageUrl('https://linux.do/user_avatar/linux.do/foo/96/123.png')).toBe(true);
    expect(isNoiseForumImageUrl('https://linux.do/letter_avatar_proxy/v4/letter/a/123.png')).toBe(
      true,
    );
    expect(isNoiseForumImageUrl('https://linux.do/images/emoji/twemoji/smile.png')).toBe(true);
    expect(
      isNoiseForumImageUrl('https://linux.do/uploads/default/original/1X/custom_emoji.png'),
    ).toBe(true);
    expect(isNoiseForumImageUrl('https://img.shields.io/badge/v1-blue.svg')).toBe(true);
    expect(isNoiseForumImageUrl('https://cdn.example.com/ok.png', ':smile:')).toBe(true);
    expect(
      isNoiseForumImageUrl('https://linux.do/uploads/default/original/4X/a/b/c/photo.png', '截图'),
    ).toBe(false);
  });

  it('looksLikeImageUrl 识别扩展名与 Discourse uploads 路径', () => {
    expect(looksLikeImageUrl('https://img.test/a.jpeg?w=800')).toBe(true);
    expect(looksLikeImageUrl('https://linux.do/uploads/default/original/4X/abc')).toBe(true);
    expect(looksLikeImageUrl('https://linux.do/t/topic/12345')).toBe(false);
  });

  it('extractArchivableImageUrls 优先提取嵌套原图并保留缩略图别名，忽略代码块与噪声图', () => {
    const markdown = [
      '说明文字',
      '[![架构图](https://linux.do/uploads/default/optimized/4X/thumb.png)](https://linux.do/uploads/default/original/4X/full.png)',
      '![普通图](https://cdn.example.com/demo.webp?token=xyz#section)',
      '![重复图](https://cdn.example.com/demo.webp?token=xyz)',
      '![头像](https://linux.do/user_avatar/linux.do/user/48/1.png)',
      '![徽章](https://img.shields.io/badge/ok-green.svg)',
      '[![非图链接](https://cdn.example.com/card.png)](https://example.com/article)',
      '```md',
      '![代码块示例](https://cdn.example.com/ignore-me.png)',
      '```',
    ].join('\n');

    const extracted = extractArchivableImageUrls({ markdown });
    expect(extracted).toHaveLength(3);
    expect(extracted[0]).toEqual({
      url: 'https://linux.do/uploads/default/original/4X/full.png',
      normalizedUrl: 'https://linux.do/uploads/default/original/4X/full.png',
      alt: '架构图',
      fallbackNormalizedUrl: 'https://linux.do/uploads/default/optimized/4X/thumb.png',
    });
    expect(extracted[1]).toEqual({
      url: 'https://cdn.example.com/demo.webp?token=xyz',
      normalizedUrl: 'https://cdn.example.com/demo.webp?token=xyz',
      alt: '普通图',
    });
    expect(extracted[2]).toEqual({
      url: 'https://cdn.example.com/card.png',
      normalizedUrl: 'https://cdn.example.com/card.png',
      alt: '非图链接',
    });
  });

  it('extractArchivableImageUrls 支持从 structuredBlocks 递归提取图片', () => {
    const extracted = extractArchivableImageUrls({
      markdown: '',
      structuredBlocks: [
        {
          type: 'quote',
          blocks: [
            {
              type: 'image',
              src: 'https://cdn.example.com/thumb.jpg',
              origUrl: 'https://cdn.example.com/orig.jpg',
              alt: '引用图',
            },
          ],
        },
        {
          type: 'details',
          summary: '展开',
          blocks: [
            {
              type: 'image',
              src: 'https://cdn.example.com/detail.png',
              alt: '详情图',
            },
          ],
        },
      ],
    });
    expect(extracted.map((i) => i.url)).toEqual([
      'https://cdn.example.com/orig.jpg',
      'https://cdn.example.com/detail.png',
    ]);
    expect(extracted[0]?.fallbackNormalizedUrl).toBe('https://cdn.example.com/thumb.jpg');
  });
});
