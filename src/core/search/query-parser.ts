export type SearchFieldScope = 'title' | 'note' | 'body' | 'summary';

export interface SearchStatusFilters {
  unread?: boolean;
  read?: boolean;
  starred?: boolean;
  deleted404?: boolean;
  forbidden?: boolean;
  hasNote?: boolean;
  hasSnapshot?: boolean;
  hasLinks?: boolean;
}

export interface ParsedSearchQuery {
  raw: string;
  freeTerms: string[];
  exactPhrases: string[];
  excludeTerms: string[];
  tags: string[];
  authors: string[];
  fieldScope: SearchFieldScope[];
  statusFilters: SearchStatusFilters;
  highlightTerms: string[];
  needsFullText: boolean;
  hasOperators: boolean;
}

interface RawToken {
  value: string;
  quoted: boolean;
  prefix: string;
}

const VALID_FIELD_SCOPES: Record<string, SearchFieldScope> = {
  title: 'title',
  note: 'note',
  body: 'body',
  summary: 'summary',
};

function pushUniqueCaseInsensitive(target: string[], item: string): void {
  const trimmed = item.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (!target.some((existing) => existing.toLowerCase() === lower)) {
    target.push(trimmed);
  }
}

/**
 * 零外部依赖词法扫描器：
 * - 支持双引号短语 `"exact phrase"`
 * - 支持操作符带引号参数，例如 `tag:"AI 模型"`、`author:"foo bar"`、`-"排除短语"`
 * - 对未闭合引号宽容处理，取到字符串末尾
 */
function tokenizeRawQuery(input: string): RawToken[] {
  const tokens: RawToken[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(input[i]!)) i++;
    if (i >= len) break;

    // 1. 直接以双引号开头："exact phrase"
    if (input[i] === '"') {
      i++;
      const start = i;
      while (i < len && input[i] !== '"') i++;
      const content = input.slice(start, i).trim();
      if (i < len && input[i] === '"') i++;
      if (content) {
        tokens.push({ value: content, quoted: true, prefix: '' });
      }
      continue;
    }

    // 2. 扫描普通 token 或 prefix:"quoted value"
    const tokenStart = i;
    while (i < len && !/\s/.test(input[i]!) && input[i] !== '"') {
      i++;
    }
    const head = input.slice(tokenStart, i);

    if (i < len && input[i] === '"') {
      // 检查是否为合法前缀紧跟引号：- / # / @ / tag: / author: / in: / is: / has:
      const lowerHead = head.toLowerCase();
      const isOperatorPrefix =
        head === '-' ||
        head === '#' ||
        head === '@' ||
        lowerHead === 'tag:' ||
        lowerHead === 'author:' ||
        lowerHead === 'in:' ||
        lowerHead === 'is:' ||
        lowerHead === 'has:';

      if (isOperatorPrefix) {
        i++; // skip opening "
        const quoteStart = i;
        while (i < len && input[i] !== '"') i++;
        const quotedContent = input.slice(quoteStart, i).trim();
        if (i < len && input[i] === '"') i++;
        if (quotedContent) {
          tokens.push({ value: quotedContent, quoted: true, prefix: head });
        }
        continue;
      }
    }

    if (head) {
      tokens.push({ value: head, quoted: false, prefix: '' });
    }
  }

  return tokens;
}

export function hasActiveStatusFilters(filters: SearchStatusFilters): boolean {
  return Boolean(
    filters.unread ||
      filters.read ||
      filters.starred ||
      filters.deleted404 ||
      filters.forbidden ||
      filters.hasNote ||
      filters.hasSnapshot ||
      filters.hasLinks,
  );
}

/**
 * 解析 DoKeep 搜索查询语法，完全向后兼容普通中英文自由词。
 *
 * 支持语法：
 * - `#标签` / `tag:标签`
 * - `@作者` / `author:作者`
 * - `in:title` / `in:note` / `in:body` / `in:summary`
 * - `is:unread` / `is:read` / `is:starred` / `is:404` / `is:forbidden`
 * - `has:note` / `has:snapshot` / `has:links`
 * - `-排除词` / `-"排除短语"`
 * - `"精确短语"`
 */
export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const freeTerms: string[] = [];
  const exactPhrases: string[] = [];
  const excludeTerms: string[] = [];
  const tags: string[] = [];
  const authors: string[] = [];
  const fieldScope: SearchFieldScope[] = [];
  const statusFilters: SearchStatusFilters = {};
  let hasOperators = false;

  const trimmedRaw = raw.trim();
  if (!trimmedRaw) {
    return {
      raw,
      freeTerms,
      exactPhrases,
      excludeTerms,
      tags,
      authors,
      fieldScope,
      statusFilters,
      highlightTerms: [],
      needsFullText: false,
      hasOperators: false,
    };
  }

  const tokens = tokenizeRawQuery(trimmedRaw);

  for (const token of tokens) {
    // 带引号且无操作符前缀 => 精确短语
    if (token.quoted && !token.prefix) {
      pushUniqueCaseInsensitive(exactPhrases, token.value);
      hasOperators = true;
      continue;
    }

    // 处理操作符前缀（来自 prefix:"..." 或普通 token 本身）
    const prefixLower = token.prefix.toLowerCase();
    const rawVal = token.prefix ? token.value : '';

    if (token.prefix === '-') {
      pushUniqueCaseInsensitive(excludeTerms, rawVal);
      hasOperators = true;
      continue;
    }
    if (token.prefix === '#' || prefixLower === 'tag:') {
      pushUniqueCaseInsensitive(tags, rawVal);
      hasOperators = true;
      continue;
    }
    if (token.prefix === '@' || prefixLower === 'author:') {
      pushUniqueCaseInsensitive(authors, rawVal);
      hasOperators = true;
      continue;
    }

    // 针对普通非引号 token（或 in:/is:/has: 带引号的写法统一处理）
    const effective = token.prefix ? `${token.prefix}${token.value}` : token.value;
    const effectiveLower = effective.toLowerCase();

    // 1. -排除词
    if (effective.startsWith('-') && effective.length > 1) {
      const excluded = effective.slice(1).trim();
      if (excluded && excluded !== '-') {
        pushUniqueCaseInsensitive(excludeTerms, excluded);
        hasOperators = true;
        continue;
      }
    }

    // 2. #标签
    if (effective.startsWith('#') && effective.length > 1) {
      const tag = effective.slice(1).trim();
      if (tag) {
        pushUniqueCaseInsensitive(tags, tag);
        hasOperators = true;
        continue;
      }
    }

    // 3. @作者
    if (effective.startsWith('@') && effective.length > 1) {
      const author = effective.slice(1).trim();
      if (author) {
        pushUniqueCaseInsensitive(authors, author);
        hasOperators = true;
        continue;
      }
    }

    // 4. key:value 操作符
    const colonIdx = effective.indexOf(':');
    if (colonIdx > 0 && colonIdx < effective.length - 1) {
      const key = effectiveLower.slice(0, colonIdx);
      const val = effective.slice(colonIdx + 1).trim();
      const valLower = val.toLowerCase();

      if (key === 'tag' && val) {
        pushUniqueCaseInsensitive(tags, val);
        hasOperators = true;
        continue;
      }

      if (key === 'author' && val) {
        pushUniqueCaseInsensitive(authors, val);
        hasOperators = true;
        continue;
      }

      if (key === 'in') {
        const mapped = VALID_FIELD_SCOPES[valLower];
        if (mapped) {
          if (!fieldScope.includes(mapped)) {
            fieldScope.push(mapped);
          }
          hasOperators = true;
          continue;
        }
      }

      if (key === 'is') {
        if (valLower === 'unread') {
          statusFilters.unread = true;
          hasOperators = true;
          continue;
        }
        if (valLower === 'read') {
          statusFilters.read = true;
          hasOperators = true;
          continue;
        }
        if (valLower === 'starred') {
          statusFilters.starred = true;
          hasOperators = true;
          continue;
        }
        if (valLower === '404' || valLower === 'deleted') {
          statusFilters.deleted404 = true;
          hasOperators = true;
          continue;
        }
        if (valLower === 'forbidden') {
          statusFilters.forbidden = true;
          hasOperators = true;
          continue;
        }
      }

      if (key === 'has') {
        if (valLower === 'note') {
          statusFilters.hasNote = true;
          hasOperators = true;
          continue;
        }
        if (valLower === 'snapshot') {
          statusFilters.hasSnapshot = true;
          hasOperators = true;
          continue;
        }
        if (valLower === 'links') {
          statusFilters.hasLinks = true;
          hasOperators = true;
          continue;
        }
      }
    }

    // 5. 未识别为操作符时，作为普通自由检索词保留
    pushUniqueCaseInsensitive(freeTerms, effective);
  }

  const highlightTerms: string[] = [];
  for (const phrase of exactPhrases) {
    pushUniqueCaseInsensitive(highlightTerms, phrase);
  }
  for (const term of freeTerms) {
    pushUniqueCaseInsensitive(highlightTerms, term);
  }

  return {
    raw,
    freeTerms,
    exactPhrases,
    excludeTerms,
    tags,
    authors,
    fieldScope,
    statusFilters,
    highlightTerms,
    needsFullText: fieldScope.includes('body'),
    hasOperators,
  };
}
