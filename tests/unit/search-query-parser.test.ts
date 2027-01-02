import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSearchHistory,
  getSearchHistory,
  MAX_SEARCH_HISTORY,
  pushSearchHistory,
  removeSearchHistory,
  SEARCH_HISTORY_STORAGE_KEY,
} from '@/core/search/history';
import { hasActiveStatusFilters, parseSearchQuery } from '@/core/search/query-parser';

describe('高级查询语法解析器 (parseSearchQuery)', () => {
  it('空查询与纯空白返回空结果', () => {
    const parsed = parseSearchQuery('   \t  ');
    expect(parsed.freeTerms).toEqual([]);
    expect(parsed.exactPhrases).toEqual([]);
    expect(parsed.excludeTerms).toEqual([]);
    expect(parsed.tags).toEqual([]);
    expect(parsed.authors).toEqual([]);
    expect(parsed.fieldScope).toEqual([]);
    expect(parsed.highlightTerms).toEqual([]);
    expect(parsed.needsFullText).toBe(false);
    expect(parsed.hasOperators).toBe(false);
    expect(hasActiveStatusFilters(parsed.statusFilters)).toBe(false);
  });

  it('完全兼容普通中英文自由词、含连字符词、邮箱与完整 URL', () => {
    const parsed = parseSearchQuery(
      'Cloudflare 图床 gpt-4o user@example.com https://github.com/explore258/linuxdo-keep',
    );
    expect(parsed.freeTerms).toEqual([
      'Cloudflare',
      '图床',
      'gpt-4o',
      'user@example.com',
      'https://github.com/explore258/linuxdo-keep',
    ]);
    expect(parsed.tags).toEqual([]);
    expect(parsed.authors).toEqual([]);
    expect(parsed.excludeTerms).toEqual([]);
    expect(parsed.hasOperators).toBe(false);
    expect(parsed.needsFullText).toBe(false);
    expect(parsed.highlightTerms).toEqual(parsed.freeTerms);
  });

  it('正确解析 #标签 / tag:标签 与 @作者 / author:作者（支持引号与去重）', () => {
    const parsed = parseSearchQuery(
      '#Cloudflare tag:cloudflare tag:"AI 模型" @alice author:ALICE author:"deal hunter"',
    );
    expect(parsed.tags).toEqual(['Cloudflare', 'AI 模型']);
    expect(parsed.authors).toEqual(['alice', 'deal hunter']);
    expect(parsed.freeTerms).toEqual([]);
    expect(parsed.hasOperators).toBe(true);
  });

  it('正确解析 in:title / in:note / in:body / in:summary，含 in:body 时置 needsFullText=true', () => {
    const onlyTitle = parseSearchQuery('in:title in:note in:summary 索引');
    expect(onlyTitle.fieldScope).toEqual(['title', 'note', 'summary']);
    expect(onlyTitle.needsFullText).toBe(false);
    expect(onlyTitle.freeTerms).toEqual(['索引']);
    expect(onlyTitle.hasOperators).toBe(true);

    const withBody = parseSearchQuery('IN:BODY 覆盖索引');
    expect(withBody.fieldScope).toEqual(['body']);
    expect(withBody.needsFullText).toBe(true);
    expect(withBody.freeTerms).toEqual(['覆盖索引']);
  });

  it('正确解析 is:* 与 has:* 状态筛选符，未识别操作符安全回退为自由词', () => {
    const parsed = parseSearchQuery(
      'is:unread is:read is:starred is:404 is:forbidden has:note has:snapshot has:links is:unknown has:other in:unknown',
    );
    expect(parsed.statusFilters).toEqual({
      unread: true,
      read: true,
      starred: true,
      deleted404: true,
      forbidden: true,
      hasNote: true,
      hasSnapshot: true,
      hasLinks: true,
    });
    expect(hasActiveStatusFilters(parsed.statusFilters)).toBe(true);
    expect(parsed.freeTerms).toEqual(['is:unknown', 'has:other', 'in:unknown']);
    expect(parsed.hasOperators).toBe(true);
  });

  it('正确解析 -排除词、-"排除短语" 与 "精确短语"（含未闭合引号容错）', () => {
    const parsed = parseSearchQuery('"Cloudflare R2" -广告 -"推广 软文" workers');
    expect(parsed.exactPhrases).toEqual(['Cloudflare R2']);
    expect(parsed.excludeTerms).toEqual(['广告', '推广 软文']);
    expect(parsed.freeTerms).toEqual(['workers']);
    expect(parsed.highlightTerms).toEqual(['Cloudflare R2', 'workers']);
    expect(parsed.hasOperators).toBe(true);

    const unclosed = parseSearchQuery('"未闭合短语 测试');
    expect(unclosed.exactPhrases).toEqual(['未闭合短语 测试']);
    expect(unclosed.hasOperators).toBe(true);
  });

  it('单独的符号 # / @ / - 不误判为操作符', () => {
    const parsed = parseSearchQuery('# @ -');
    expect(parsed.tags).toEqual([]);
    expect(parsed.authors).toEqual([]);
    expect(parsed.excludeTerms).toEqual([]);
    expect(parsed.freeTerms).toEqual(['#', '@', '-']);
    expect(parsed.hasOperators).toBe(false);
  });
});

describe('搜索历史工具 (history.ts)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('支持写入、自动去重置顶、最多保留 8 条、单条删除与清空', () => {
    expect(getSearchHistory()).toEqual([]);

    // 空串不写入
    expect(pushSearchHistory('   ')).toEqual([]);

    for (let i = 1; i <= 10; i++) {
      pushSearchHistory(`词条${i}`);
    }
    const list = getSearchHistory();
    expect(list).toHaveLength(MAX_SEARCH_HISTORY);
    expect(list[0]).toBe('词条10');
    expect(list[7]).toBe('词条3');

    // 去重置顶（大小写不敏感）
    pushSearchHistory('Cloudflare');
    pushSearchHistory('Rust');
    pushSearchHistory('cloudflare');
    const deduped = getSearchHistory();
    expect(deduped[0]).toBe('cloudflare');
    expect(deduped.filter((item) => item.toLowerCase() === 'cloudflare')).toHaveLength(1);

    // 单条删除
    const afterRemove = removeSearchHistory('Rust');
    expect(afterRemove).not.toContain('Rust');

    // 清空
    clearSearchHistory();
    expect(getSearchHistory()).toEqual([]);
  });

  it('损坏 JSON 或隐私模式抛出存储异常时优雅降级不崩溃', () => {
    localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, '{broken json');
    expect(getSearchHistory()).toEqual([]);

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => pushSearchHistory('测试容错')).not.toThrow();
    setItemSpy.mockRestore();
  });
});
