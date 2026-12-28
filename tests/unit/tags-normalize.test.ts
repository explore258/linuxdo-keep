import { describe, expect, it } from 'vitest';
import {
  cleanTagText,
  computeTagStats,
  getPromotableDiscourseTags,
  normalizeTags,
} from '@/core/tags/normalize';

describe('标签清洗、大小写归一化与统计引擎 (tags-normalize)', () => {
  it('cleanTagText 正确去除首尾空白、前导 # 号并截断超长标签', () => {
    expect(cleanTagText('  ##Telegram  ')).toBe('Telegram');
    expect(cleanTagText('   ###   ')).toBe('');
    expect(cleanTagText('a'.repeat(40), 24)).toHaveLength(24);
  });

  it('normalizeTags 自动按已有标签库执行大小写对齐并去重', () => {
    const existing = ['Telegram', 'Cloudflare', 'Docker'];
    const result = normalizeTags(
      ['telegram', '#CLOUDFLARE', 'cloudflare', '新标签', '新标签', '  '],
      existing,
    );
    expect(result).toEqual(['Telegram', 'Cloudflare', '新标签']);
  });

  it('normalizeTags 限制最多保留 maxCount 个标签', () => {
    const result = normalizeTags(['t1', 't2', 't3', 't4', 't5'], [], 3);
    expect(result).toEqual(['t1', 't2', 't3']);
  });

  it('computeTagStats 按出现频次降序、同频按字典序排列', () => {
    const stats = computeTagStats([
      { tags: ['Docker', 'Linux'] },
      { tags: ['Docker', 'AI'] },
      { tags: ['AI', 'Cloudflare'] },
    ]);
    expect(stats).toEqual([
      { tag: 'AI', count: 2 },
      { tag: 'Docker', count: 2 },
      { tag: 'Cloudflare', count: 1 },
      { tag: 'Linux', count: 1 },
    ]);
  });

  it('getPromotableDiscourseTags 排除已被个人标签收录（含不同大小写）的原帖标签', () => {
    const promotable = getPromotableDiscourseTags({
      tags: ['Telegram', '教程'],
      discourseTags: ['telegram', '开源', '工具', '开源'],
    });
    expect(promotable).toEqual(['开源', '工具']);
  });
});
