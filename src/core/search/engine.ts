import MiniSearch from 'minisearch';
import {
  hasActiveStatusFilters,
  type ParsedSearchQuery,
  parseSearchQuery,
  type SearchFieldScope,
} from '@/core/search/query-parser';
import type { BookmarkRecord } from '@/types';

export type SearchMatchedField =
  'title' | 'tags' | 'note' | 'summary' | 'body' | 'url' | 'author' | 'filter';

export interface SearchHit {
  id: string;
  score: number;
  matchedField: SearchMatchedField;
  snippet?: string;
}

export const SEARCH_MATCH_FIELD_LABELS: Record<SearchMatchedField, string> = {
  title: '标题命中',
  tags: '标签命中',
  note: '批注命中',
  summary: '摘要命中',
  body: '正文命中',
  url: '链接命中',
  author: '作者命中',
  filter: '筛选命中',
};

interface IndexedBookmarkDoc {
  id: string;
  title: string;
  summary: string;
  excerpt: string;
  note: string;
  tagsText: string;
  discourseCategory: string;
  author: string;
  urlText: string;
  snapshotText: string;
}

interface BookmarkFieldTexts {
  title: string;
  tags: string;
  note: string;
  summary: string;
  discourseCategory: string;
  url: string;
  author: string;
  body: string;
}

const MINI_FIELD_SCOPE_MAP: Record<SearchFieldScope, string[]> = {
  title: ['title'],
  note: ['note'],
  summary: ['summary', 'excerpt'],
  body: ['snapshotText'],
};

const FIELD_PRIORITY_WEIGHTS: Record<Exclude<SearchMatchedField, 'filter'>, number> = {
  title: 4.0,
  tags: 3.0,
  note: 2.5,
  summary: 2.2,
  url: 1.8,
  author: 1.5,
  body: 1.0,
};

function buildUrlText(b: BookmarkRecord): string {
  const parts: string[] = [];
  if (b.url) parts.push(b.url);
  if (b.extractedLinks?.length) {
    for (const link of b.extractedLinks) {
      if (link.label) parts.push(link.label);
      if (link.url) parts.push(link.url);
    }
  }
  return parts.join('\n');
}

function getBookmarkFieldTexts(b: BookmarkRecord, bodyText: string): BookmarkFieldTexts {
  return {
    title: b.title ?? '',
    tags: [...b.tags, ...b.discourseTags].join('\n'),
    note: b.note ?? '',
    summary: [b.summary, b.excerpt, b.legacySummary].filter(Boolean).join('\n'),
    discourseCategory: b.discourseCategory ?? '',
    url: buildUrlText(b),
    author: b.author ?? '',
    body: bodyText,
  };
}

/**
 * 兼顾中英文及 URL/仓库名的轻量分词器：
 * - 英文/数字按单词切分并转小写，遇到 `.`/`_`/`-`/`+` 复合词（如域名、仓库名）同时拆出子段
 * - 中文 CJK 连续串输出双字 bigram + 单字 unigram，零外部词典依赖即可精准命中中文短语
 */
export function tokenizeBilingual(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();

  // 1. 英文单词、数字与域名/仓库复合段
  const latinMatches = lower.match(/[a-z0-9][a-z0-9._+-]*/g);
  if (latinMatches) {
    for (const match of latinMatches) {
      tokens.push(match);
      if (/[._+-]/.test(match)) {
        const subParts = match.split(/[._+-]+/);
        if (subParts.length > 1) {
          for (const part of subParts) {
            if (part && part !== match) {
              tokens.push(part);
            }
          }
        }
      }
    }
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

/** 折叠多余换行与常见 Markdown 语法噪音，便于单行/双行摘录展示 */
function cleanTextForSnippet(raw: string, preserveUrl = false): string {
  if (!raw) return '';
  if (preserveUrl) {
    return raw.replace(/\s+/g, ' ').trim();
  }
  return raw
    .replace(/```[a-zA-Z0-9_-]*\s*/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, ' $1 ')
    .replace(/^[\t ]{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/gm, ' ')
    .replace(/(\*\*|__|~~|`+)/g, '')
    .replace(/\|/g, ' ')
    .replace(/(?:^|\s)-{3,}(?=\s|$)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findFirstMatchSpan(
  cleanedLower: string,
  terms: string[],
): { index: number; length: number } | null {
  const candidates = terms
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  for (const term of candidates) {
    const idx = cleanedLower.indexOf(term);
    if (idx !== -1) {
      return { index: idx, length: term.length };
    }
  }

  // 回退按双语词项定位首次命中位置（适配前缀/分词召回）
  const fallbackTokens = tokenizeBilingual(candidates.join(' '))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const tok of fallbackTokens) {
    const idx = cleanedLower.indexOf(tok);
    if (idx !== -1) {
      return { index: idx, length: tok.length };
    }
  }
  return null;
}

/**
 * 提取命中关键词前后约 24–40 字的干净上下文摘录（自动清理 Markdown 噪音并补齐 `…`）。
 */
export function extractMatchSnippet(
  rawText: string,
  terms: string[],
  options?: { beforeChars?: number; afterChars?: number; preserveUrl?: boolean },
): string | undefined {
  const cleaned = cleanTextForSnippet(rawText, options?.preserveUrl ?? false);
  if (!cleaned) return undefined;

  const beforeChars = options?.beforeChars ?? 28;
  const afterChars = options?.afterChars ?? 36;
  const maxUnclipped = beforeChars + afterChars + 20;

  const span = findFirstMatchSpan(cleaned.toLowerCase(), terms);
  if (!span) {
    if (cleaned.length <= maxUnclipped) return cleaned;
    return `${cleaned.slice(0, beforeChars + afterChars).trimEnd()}…`;
  }

  if (cleaned.length <= maxUnclipped) {
    return cleaned;
  }

  let start = Math.max(0, span.index - beforeChars);
  let end = Math.min(cleaned.length, span.index + span.length + afterChars);

  // 避免把英文单词从中间硬截断
  if (start > 0 && /[a-z0-9]/i.test(cleaned[start - 1]!) && /[a-z0-9]/i.test(cleaned[start]!)) {
    const nextSpace = cleaned.indexOf(' ', start);
    if (nextSpace !== -1 && nextSpace < span.index && nextSpace - start <= 10) {
      start = nextSpace + 1;
    }
  }
  if (
    end < cleaned.length &&
    /[a-z0-9]/i.test(cleaned[end - 1]!) &&
    /[a-z0-9]/i.test(cleaned[end]!)
  ) {
    const prevSpace = cleaned.lastIndexOf(' ', end);
    if (prevSpace > span.index + span.length && end - prevSpace <= 10) {
      end = prevSpace;
    }
  }

  const prefix = start > 0 ? '…' : '';
  const suffix = end < cleaned.length ? '…' : '';
  return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
}

function extractUrlSnippet(bookmark: BookmarkRecord, terms: string[]): string | undefined {
  const lowerTerms = terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const candidates: string[] = [];

  if (bookmark.extractedLinks?.length) {
    for (const link of bookmark.extractedLinks) {
      const combined = link.label ? `${link.label} · ${link.url}` : link.url;
      if (combined.trim()) candidates.push(combined);
    }
  }
  if (bookmark.url) {
    candidates.push(bookmark.url);
  }

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    if (lowerTerms.some((t) => lower.includes(t))) {
      return extractMatchSnippet(candidate, terms, { preserveUrl: true });
    }
  }

  const first = candidates[0];
  return first ? extractMatchSnippet(first, terms, { preserveUrl: true }) : undefined;
}

function matchesHardFilters(
  b: BookmarkRecord,
  fields: BookmarkFieldTexts,
  parsed: ParsedSearchQuery,
): boolean {
  const { statusFilters, tags, authors, excludeTerms } = parsed;

  if (statusFilters.unread && b.readStatus !== 'unread') return false;
  if (statusFilters.read && b.readStatus !== 'read') return false;
  if (statusFilters.starred && !b.starred) return false;
  if (statusFilters.deleted404 && b.aliveStatus !== 'deleted') return false;
  if (statusFilters.forbidden && b.aliveStatus !== 'forbidden') return false;
  if (statusFilters.hasNote && !b.note?.trim()) return false;
  if (statusFilters.hasSnapshot && !b.hasSnapshot && !fields.body.trim()) return false;
  if (statusFilters.hasLinks && !(b.extractedLinks?.length > 0)) return false;

  if (tags.length > 0) {
    const recordTagsLower = new Set(
      [...b.tags, ...b.discourseTags].map((t) => t.trim().toLowerCase()).filter(Boolean),
    );
    for (const wantedTag of tags) {
      if (!recordTagsLower.has(wantedTag.toLowerCase())) {
        return false;
      }
    }
  }

  if (authors.length > 0) {
    const authorLower = fields.author.toLowerCase();
    for (const wantedAuthor of authors) {
      if (!authorLower.includes(wantedAuthor.toLowerCase())) {
        return false;
      }
    }
  }

  if (excludeTerms.length > 0) {
    const excludeHaystack =
      `${fields.title}\n${fields.summary}\n${fields.note}\n${fields.tags}\n${fields.body}`.toLowerCase();
    for (const excluded of excludeTerms) {
      if (excludeHaystack.includes(excluded.toLowerCase())) {
        return false;
      }
    }
  }

  return true;
}

function getScopedTextEntries(
  fields: BookmarkFieldTexts,
  fieldScope: SearchFieldScope[],
): Array<{ field: Exclude<SearchMatchedField, 'filter'>; text: string }> {
  if (fieldScope.length > 0) {
    return fieldScope.map((scope) => ({
      field: scope,
      text: fields[scope],
    }));
  }

  return [
    { field: 'title', text: fields.title },
    { field: 'tags', text: [fields.tags, fields.discourseCategory].filter(Boolean).join('\n') },
    { field: 'note', text: fields.note },
    { field: 'summary', text: fields.summary },
    { field: 'url', text: fields.url },
    { field: 'author', text: fields.author },
    { field: 'body', text: fields.body },
  ];
}

function termMatchesText(textLower: string, termLower: string): number {
  if (!textLower || !termLower) return 0;
  if (textLower.includes(termLower)) return 1;
  // 英文/URL 前缀或中文双字切分匹配兜底
  const queryTokens = tokenizeBilingual(termLower);
  if (queryTokens.length === 0) return 0;
  const textTokens = tokenizeBilingual(textLower);
  if (textTokens.length === 0) return 0;

  let hits = 0;
  for (const qTok of queryTokens) {
    if (textTokens.some((t) => t === qTok || (qTok.length >= 2 && t.startsWith(qTok)))) {
      hits++;
    }
  }
  return hits === queryTokens.length ? 0.65 : 0;
}

function evaluateMatchedField(
  b: BookmarkRecord,
  fields: BookmarkFieldTexts,
  parsed: ParsedSearchQuery,
): {
  matchedField: SearchMatchedField;
  fieldBonus: number;
  snippet?: string;
} {
  const textTerms = [...parsed.exactPhrases, ...parsed.freeTerms];
  if (textTerms.length === 0) {
    if (
      parsed.tags.length > 0 &&
      parsed.authors.length === 0 &&
      !hasActiveStatusFilters(parsed.statusFilters)
    ) {
      return { matchedField: 'tags', fieldBonus: 1 };
    }
    if (
      parsed.authors.length > 0 &&
      parsed.tags.length === 0 &&
      !hasActiveStatusFilters(parsed.statusFilters)
    ) {
      return { matchedField: 'author', fieldBonus: 1 };
    }
    return { matchedField: 'filter', fieldBonus: 1 };
  }

  const entries = getScopedTextEntries(fields, parsed.fieldScope);
  const lowerTerms = textTerms.map((t) => t.toLowerCase());
  const lowerPhrases = parsed.exactPhrases.map((p) => p.toLowerCase());

  let bestField: Exclude<SearchMatchedField, 'filter'> = entries[0]?.field ?? 'title';
  let bestScore = -1;

  for (const entry of entries) {
    const textLower = entry.text.toLowerCase();
    if (!textLower) continue;

    let hitSum = 0;
    let exactPhraseHits = 0;
    for (const phrase of lowerPhrases) {
      if (textLower.includes(phrase)) {
        exactPhraseHits++;
        hitSum += 1.2;
      }
    }
    for (const term of parsed.freeTerms) {
      hitSum += termMatchesText(textLower, term.toLowerCase());
    }

    if (hitSum <= 0) continue;

    const coverage = hitSum / Math.max(1, lowerTerms.length);
    const weight = FIELD_PRIORITY_WEIGHTS[entry.field];
    const phraseBonus = lowerPhrases.length > 0 && exactPhraseHits === lowerPhrases.length ? 2 : 0;
    const candidateScore = coverage * weight + phraseBonus;

    if (candidateScore > bestScore) {
      bestScore = candidateScore;
      bestField = entry.field;
    }
  }

  let snippet: string | undefined;
  if (bestField === 'note') {
    snippet = extractMatchSnippet(fields.note, textTerms);
  } else if (bestField === 'body') {
    snippet = extractMatchSnippet(fields.body, textTerms);
  } else if (bestField === 'url') {
    snippet = extractUrlSnippet(b, textTerms);
  }

  return {
    matchedField: bestField,
    fieldBonus: Math.max(0, bestScore),
    snippet,
  };
}

function hasAnySearchCriterion(parsed: ParsedSearchQuery): boolean {
  return Boolean(
    parsed.freeTerms.length > 0 ||
      parsed.exactPhrases.length > 0 ||
      parsed.tags.length > 0 ||
      parsed.authors.length > 0 ||
      parsed.excludeTerms.length > 0 ||
      hasActiveStatusFilters(parsed.statusFilters),
  );
}

function computeFilterOnlyScore(b: BookmarkRecord): number {
  const ts = Math.max(b.updatedAt || 0, b.createdAt || 0);
  // 归一化到 [1, 2) 区间，保持新鲜记录靠前
  return 1 + ts / 1e15;
}

function runDetailedSearchPipeline(
  parsed: ParsedSearchQuery,
  records: BookmarkRecord[],
  getBodyText: (id: string) => string,
  queryMiniSearch?: (
    freeQuery: string,
    combineWith: 'AND' | 'OR',
    fields?: string[],
  ) => Map<string, number>,
): SearchHit[] {
  if (!hasAnySearchCriterion(parsed)) return [];

  const hasTextCriteria = parsed.freeTerms.length > 0 || parsed.exactPhrases.length > 0;
  const scopedMiniFields =
    parsed.fieldScope.length > 0
      ? parsed.fieldScope.flatMap((scope) => MINI_FIELD_SCOPE_MAP[scope])
      : undefined;

  // 第一阶段：结构化硬过滤 + 精确短语检查
  const eligible: Array<{ bookmark: BookmarkRecord; fields: BookmarkFieldTexts }> = [];
  const lowerPhrases = parsed.exactPhrases.map((p) => p.toLowerCase());

  for (const bookmark of records) {
    const bodyText = getBodyText(bookmark.id);
    const fields = getBookmarkFieldTexts(bookmark, bodyText);
    if (!matchesHardFilters(bookmark, fields, parsed)) continue;

    if (lowerPhrases.length > 0) {
      const scopedTexts = getScopedTextEntries(fields, parsed.fieldScope).map((e) =>
        e.text.toLowerCase(),
      );
      const allPhrasesMatched = lowerPhrases.every((phrase) =>
        scopedTexts.some((t) => t.includes(phrase)),
      );
      if (!allPhrasesMatched) continue;
    }

    eligible.push({ bookmark, fields });
  }

  if (eligible.length === 0) return [];

  // 纯筛选模式（无自由词、无精确短语）
  if (!hasTextCriteria) {
    const hits: SearchHit[] = eligible.map(({ bookmark, fields }) => {
      const { matchedField } = evaluateMatchedField(bookmark, fields, parsed);
      return {
        id: bookmark.id,
        score: computeFilterOnlyScore(bookmark),
        matchedField,
      };
    });
    hits.sort((a, b) => b.score - a.score);
    return hits;
  }

  // 仅精确短语（无自由词）
  if (parsed.freeTerms.length === 0) {
    const hits: SearchHit[] = eligible.map(({ bookmark, fields }) => {
      const { matchedField, fieldBonus, snippet } = evaluateMatchedField(bookmark, fields, parsed);
      return {
        id: bookmark.id,
        score: 10 + fieldBonus + computeFilterOnlyScore(bookmark) * 0.01,
        matchedField,
        snippet,
      };
    });
    hits.sort((a, b) => b.score - a.score);
    return hits;
  }

  // 含自由词：先严格 AND（MiniSearch + 作用域字面兜底），若无命中则降级 OR
  const freeQuery = parsed.freeTerms.join(' ');
  const strictMiniScores = queryMiniSearch
    ? queryMiniSearch(freeQuery, 'AND', scopedMiniFields)
    : new Map<string, number>();

  const lowerFreeTerms = parsed.freeTerms.map((t) => t.toLowerCase());

  const collectHits = (
    miniScores: Map<string, number>,
    requireAllLiteral: boolean,
  ): SearchHit[] => {
    const out: SearchHit[] = [];
    for (const { bookmark, fields } of eligible) {
      const msScore = miniScores.get(bookmark.id);
      const scopedCombined = getScopedTextEntries(fields, parsed.fieldScope)
        .map((e) => e.text.toLowerCase())
        .join('\n');

      const literalMatched = requireAllLiteral
        ? lowerFreeTerms.every((term) => termMatchesText(scopedCombined, term) > 0)
        : lowerFreeTerms.some((term) => termMatchesText(scopedCombined, term) > 0);

      // 严格模式允许 MiniSearch 模糊/前缀得分召回；降级 OR 模式要求至少完整命中一个词项，避免中文单字误召回
      if (requireAllLiteral) {
        if (msScore === undefined && !literalMatched) continue;
      } else if (!literalMatched) {
        continue;
      }

      const { matchedField, fieldBonus, snippet } = evaluateMatchedField(bookmark, fields, parsed);
      const baseScore = msScore !== undefined ? msScore : fieldBonus * 2.5;
      const phraseBoost = parsed.exactPhrases.length > 0 ? 4 : 0;
      out.push({
        id: bookmark.id,
        score: baseScore + fieldBonus + phraseBoost,
        matchedField,
        snippet,
      });
    }
    return out;
  };

  let hits = collectHits(strictMiniScores, true);

  if (hits.length === 0 && parsed.fieldScope.length === 0 && parsed.freeTerms.length > 1) {
    const relaxedMiniScores = queryMiniSearch
      ? queryMiniSearch(freeQuery, 'OR', scopedMiniFields)
      : new Map<string, number>();
    hits = collectHits(relaxedMiniScores, false);
  }

  hits.sort((a, b) => b.score - a.score);
  return hits;
}

/**
 * 零索引兜底检索（供首屏建索引期间或离线测试直接调用）：
 * 完整支持 `parseSearchQuery` 全部高级语法、相关度排序与上下文摘录。
 */
export function searchBookmarksFallback(
  query: string,
  records: BookmarkRecord[],
  snapshotsMap?: Map<string, string>,
): SearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const parsed = parseSearchQuery(trimmed);
  return runDetailedSearchPipeline(parsed, records, (id) => snapshotsMap?.get(id) ?? '');
}

export class BookmarkSearchEngine {
  private miniSearch: MiniSearch<IndexedBookmarkDoc>;

  constructor() {
    this.miniSearch = new MiniSearch<IndexedBookmarkDoc>({
      fields: [
        'title',
        'tagsText',
        'summary',
        'excerpt',
        'note',
        'discourseCategory',
        'author',
        'urlText',
        'snapshotText',
      ],
      storeFields: ['id'],
      tokenize: tokenizeBilingual,
      searchOptions: {
        boost: {
          title: 4,
          tagsText: 3,
          summary: 2.5,
          excerpt: 1.5,
          note: 2.2,
          discourseCategory: 2,
          author: 1.5,
          urlText: 1.8,
          snapshotText: 1,
        },
        prefix: true,
        fuzzy: 0.15,
        combineWith: 'AND',
      },
    });
  }

  private readonly documents = new Map<string, IndexedBookmarkDoc>();
  private readonly records = new Map<string, BookmarkRecord>();

  clear() {
    this.miniSearch.removeAll();
    this.documents.clear();
    this.records.clear();
  }

  // 保存实际入索引的字段，移除时用原文档，忽略星标、阅读状态等无关变动。
  *updateSteps(bookmarks: BookmarkRecord[], snapshotsMap?: Map<string, string>) {
    const remaining = new Set(this.documents.keys());
    let changed = 0;
    for (const b of bookmarks) {
      remaining.delete(b.id);
      this.records.set(b.id, b);
      const previous = this.documents.get(b.id);
      const doc: IndexedBookmarkDoc = {
        id: b.id,
        title: b.title,
        summary: b.summary,
        excerpt: [b.excerpt, b.legacySummary].filter(Boolean).join(' '),
        note: b.note ?? '',
        tagsText: [...b.tags, ...b.discourseTags].join(' '),
        discourseCategory: b.discourseCategory,
        author: b.author,
        urlText: buildUrlText(b),
        snapshotText: snapshotsMap?.get(b.id) ?? '',
      };
      if (
        previous &&
        previous.title === doc.title &&
        previous.summary === doc.summary &&
        previous.excerpt === doc.excerpt &&
        previous.note === doc.note &&
        previous.tagsText === doc.tagsText &&
        previous.discourseCategory === doc.discourseCategory &&
        previous.author === doc.author &&
        previous.urlText === doc.urlText &&
        previous.snapshotText === doc.snapshotText
      )
        continue;
      if (previous) this.miniSearch.remove(previous);
      this.miniSearch.add(doc);
      this.documents.set(doc.id, doc);
      changed++;
      if (changed % 64 === 0) yield;
    }
    for (const id of remaining) {
      this.miniSearch.remove(this.documents.get(id)!);
      this.documents.delete(id);
      this.records.delete(id);
      changed++;
      if (changed % 64 === 0) yield;
    }
    return changed;
  }

  sync(bookmarks: BookmarkRecord[], snapshotsMap?: Map<string, string>): number {
    const steps = this.updateSteps(bookmarks, snapshotsMap);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  rebuild(bookmarks: BookmarkRecord[], snapshotsMap?: Map<string, string>): void {
    this.clear();
    this.sync(bookmarks, snapshotsMap);
  }

  searchIds(query: string): string[] {
    const q = query.trim();
    if (!q) return [];
    const parsed = parseSearchQuery(q);
    if (parsed.hasOperators && this.records.size > 0) {
      return this.searchDetailed(q, Array.from(this.records.values())).map((hit) => hit.id);
    }
    const strict = this.miniSearch.search(q);
    if (strict.length > 0) {
      return strict.map((hit) => String(hit.id));
    }
    // 严格 AND 未命中时，降级为 OR 模糊召回
    const relaxed = this.miniSearch.search(q, { combineWith: 'OR' });
    return relaxed.map((hit) => String(hit.id));
  }

  searchDetailed(
    query: string,
    records: BookmarkRecord[],
    snapshotsMap?: Map<string, string>,
  ): SearchHit[] {
    const q = query.trim();
    if (!q) return [];
    const parsed = parseSearchQuery(q);
    const getBodyText = (id: string) =>
      snapshotsMap !== undefined
        ? (snapshotsMap.get(id) ?? '')
        : (this.documents.get(id)?.snapshotText ?? '');

    const snapshotsMatchIndex =
      snapshotsMap === undefined ||
      records.every(
        (r) => (snapshotsMap.get(r.id) ?? '') === (this.documents.get(r.id)?.snapshotText ?? ''),
      );

    return runDetailedSearchPipeline(
      parsed,
      records,
      getBodyText,
      (freeQuery, combineWith, fields) => {
        // 若外部传入了与当前索引不一致的 snapshotsMap，排除旧索引里的 snapshotText，交由实时正文兜底匹配
        let effectiveFields = fields;
        if (!snapshotsMatchIndex) {
          const allNonBodyFields = [
            'title',
            'tagsText',
            'summary',
            'excerpt',
            'note',
            'discourseCategory',
            'author',
            'urlText',
          ];
          effectiveFields = fields ? fields.filter((f) => f !== 'snapshotText') : allNonBodyFields;
          if (effectiveFields.length === 0) {
            return new Map<string, number>();
          }
        }
        const results = this.miniSearch.search(freeQuery, {
          combineWith,
          ...(effectiveFields ? { fields: effectiveFields } : {}),
        });
        const scoreMap = new Map<string, number>();
        for (const hit of results) {
          scoreMap.set(String(hit.id), hit.score);
        }
        return scoreMap;
      },
    );
  }
}
