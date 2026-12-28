import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractPostFromArticle,
  extractTopicIdFromUrl,
  findPostElements,
  isDiscourseTopicPage,
} from '@/entrypoints/content/extractor';

const glimmerHtml = fs.readFileSync(
  path.resolve(import.meta.dirname, '../fixtures/discourse-glimmer-topic.html'),
  'utf-8',
);

describe('真实 Linux.do Glimmer DOM 识别与元数据提取 (extractor)', () => {
  it('能从各种 Discourse 帖子路径准确解析 topicId', () => {
    expect(extractTopicIdFromUrl('/t/topic/123456')).toBe(123456);
    expect(extractTopicIdFromUrl('/t/glimmer-real-topic/556677')).toBe(556677);
    expect(extractTopicIdFromUrl('/t/glimmer-real-topic/556677/14')).toBe(556677);
    expect(extractTopicIdFromUrl('/latest')).toBeNull();
  });

  it('兼容无 data-topic-id 与无 data-post-number 的真实 Glimmer Post Stream 结构', () => {
    document.documentElement.innerHTML = glimmerHtml;
    const mockLoc = {
      origin: 'https://linux.do',
      pathname: '/t/glimmer-real-topic/556677',
    } as Location;

    expect(isDiscourseTopicPage(document, mockLoc)).toBe(true);

    const posts = findPostElements(document);
    expect(posts).toHaveLength(2);

    const first = extractPostFromArticle(posts[0]!, document, mockLoc);
    expect(first).not.toBeNull();
    expect(first?.topicId).toBe(556677);
    expect(first?.postNumber).toBe(1);
    expect(first?.author).toBe('real_op');
    expect(first?.discourseCategory).toBe('开发调优');
    expect(first?.discourseTags).toEqual(['discourse', '插件']);
    expect(first?.rawHtml).toContain('hello linux.do vault');
    // 强断言：严禁将点赞反应区、回复按钮、收藏按钮或签名小尾巴混入正文快照
    expect(first?.rawHtml).not.toContain('discourse-reactions');
    expect(first?.rawHtml).not.toContain('heart.png');
    expect(first?.rawHtml).not.toContain('回复');
    expect(first?.rawHtml).not.toContain('☆ 收藏');
    expect(first?.rawHtml).not.toContain('论坛签名小尾巴');

    const floor14 = extractPostFromArticle(posts[1]!, document, mockLoc);
    expect(floor14?.topicId).toBe(556677);
    expect(floor14?.postNumber).toBe(14);
    expect(floor14?.url).toBe('https://linux.do/t/topic/556677/14');
    expect(floor14?.author).toBe('floor14_pro');
  });
});
