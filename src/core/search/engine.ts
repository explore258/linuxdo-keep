import MiniSearch from 'minisearch';
import type { BookmarkRecord } from '@/types';

interface IndexedBookmarkDoc {
  id: string;
  title: string;
  summary: string;
  note: string;
  tagsText: string;
  discourseCategory: string;
  author: string;
  snapshotText: string;
}

/**
 * 兼顾中英文的轻量分词器：
 * - 英文/数字按单词切分并转小写
 * - 中文 CJK 连续串输出双字 bigram + 单字 unigram，零外部词典依赖即可精准命中中文短语
 */
export function tokenizeBilingual(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();

  // 1. 英文单词与数字
  const latinMatches = lower.match(/[a-z0-9][a-z0-9._+-]*/g);
  if (latinMatches) {
    tokens.push(...latinMatches);
  }

  // 2. 中文字符序列
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        tokens.push(run);
        continue;
      }
      for (let i = 0; i < run.length; i++) {
        const ch = run[i];
        if (ch) tokens.push(ch);
        if (i < run.length - 1) {
          tokens.push(run.slice(i, i + 2));
        }
      }
    }
  }

  return tokens;
}

export class BookmarkSearchEngine {
  private miniSearch: MiniSearch<IndexedBookmarkDoc>;

  constructor() {
    this.miniSearch = new MiniSearch<IndexedBookmarkDoc>({
      fields: [
        'title',
        'tagsText',
        'summary',
        'note',
        'discourseCategory',
        'author',
        'snapshotText',
      ],
      storeFields: ['id'],
      tokenize: tokenizeBilingual,
      searchOptions: {
        boost: {
          title: 4,
          tagsText: 3,
          summary: 2.5,
          note: 2.2,
          discourseCategory: 2,
          author: 1.5,
          snapshotText: 1,
        },
        prefix: true,
        fuzzy: 0.15,
        combineWith: 'AND',
      },
    });
  }

  rebuild(bookmarks: BookmarkRecord[], snapshotsMap?: Map<string, string>): void {
    this.miniSearch.removeAll();
    const docs: IndexedBookmarkDoc[] = bookmarks.map((b) => ({
      id: b.id,
      title: b.title,
      summary: b.summary,
      note: b.note ?? '',
      tagsText: [...b.tags, ...b.discourseTags].join(' '),
      discourseCategory: b.discourseCategory,
      author: b.author,
      snapshotText: snapshotsMap?.get(b.id) ?? '',
    }));
    this.miniSearch.addAll(docs);
  }

  searchIds(query: string): string[] {
    const q = query.trim();
    if (!q) return [];
    const strict = this.miniSearch.search(q);
    if (strict.length > 0) {
      return strict.map((hit) => String(hit.id));
    }
    // 严格 AND 未命中时，降级为 OR 模糊召回
    const relaxed = this.miniSearch.search(q, { combineWith: 'OR' });
    return relaxed.map((hit) => String(hit.id));
  }
}
