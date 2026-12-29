import type { BookmarkRecord } from '@/types';

/** 论坛标签可能是名称字符串或 {name, slug}。不截断原站标签，也不把对象转成 "[object Object]"。 */
export function readTagNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  if (value.every((t) => typeof t === 'string' && t.length > 0 && t.trim() === t)) return value;
  const result: string[] = [];
  for (const tag of value) {
    const name =
      typeof tag === 'string'
        ? tag.trim()
        : (typeof tag?.name === 'string' ? tag.name.trim() : '') ||
          (typeof tag?.slug === 'string' ? tag.slug.trim() : '');
    if (name) result.push(name);
  }
  return result;
}

/** 兼容旧版数据库与外部备份。只修正读出的异常字段，保留其余属性和修改时间。 */
export function withTagNames<T extends Pick<BookmarkRecord, 'tags' | 'discourseTags'>>(
  record: T,
): T {
  const tags = readTagNames(record.tags);
  const discourseTags = readTagNames(record.discourseTags);
  return tags === record.tags && discourseTags === record.discourseTags
    ? record
    : { ...record, tags, discourseTags };
}

export interface TagStat {
  tag: string;
  count: number;
}

/** 清洗单个标签：去首尾空格、去掉误输的前导 # 号并限制最大长度 */
export function cleanTagText(raw: string, maxLength = 24): string {
  const cleaned = raw.trim().replace(/^#+/, '').trim();
  if (!cleaned) return '';
  return cleaned.slice(0, maxLength);
}

/**
 * 构建大小写不敏感的规范标签映射表。
 * 调用方传入的 existingTags 若按频次降序排列，则高频写法自动成为规范大小写。
 */
export function buildCanonicalTagMap(existingTags?: Iterable<string>): Map<string, string> {
  const map = new Map<string, string>();
  if (!existingTags) return map;
  for (const raw of existingTags) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!map.has(key)) {
      map.set(key, cleaned);
    }
  }
  return map;
}

/**
 * 归一化标签列表：
 * - 清洗空白与前导 `#`
 * - 对照已有标签库执行大小写不敏感对齐（如已有 `Telegram`，则 `telegram` 自动复用 `Telegram`）
 * - 去重并限制最大数量
 */
export function normalizeTags(
  incoming: Iterable<string>,
  existingTags?: Iterable<string>,
  maxCount = 8,
): string[] {
  const canonicalMap = buildCanonicalTagMap(existingTags);
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of incoming) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(canonicalMap.get(key) ?? cleaned);
    if (result.length >= maxCount) break;
  }

  return result;
}

/** 线性单遍聚合全库个人标签统计，按使用次数降序、字典序升序排列 */
export function computeTagStats(bookmarks: Iterable<Pick<BookmarkRecord, 'tags'>>): TagStat[] {
  const freq = new Map<string, number>();
  for (const item of bookmarks) {
    for (const raw of item.tags) {
      const cleaned = cleanTagText(raw);
      if (!cleaned) continue;
      freq.set(cleaned, (freq.get(cleaned) ?? 0) + 1);
    }
  }
  return Array.from(freq.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
}

/** 提取原帖中尚未被个人标签收录（大小写不敏感）的标签，用于精读页一键转入 */
export function getPromotableDiscourseTags(
  bookmark: Pick<BookmarkRecord, 'tags' | 'discourseTags'>,
): string[] {
  if (!bookmark.discourseTags || bookmark.discourseTags.length === 0) return [];
  const owned = new Set(bookmark.tags.map((t) => cleanTagText(t).toLowerCase()).filter(Boolean));
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of bookmark.discourseTags) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (owned.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }

  return result;
}
