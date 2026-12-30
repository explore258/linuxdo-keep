import { cleanTagText } from '@/core/tags/normalize';
import type {
  BookmarkFieldGroup,
  BookmarkFieldHashes,
  BookmarkFieldTimestamps,
  BookmarkRecord,
  FolderFieldGroup,
  FolderFieldHashes,
  FolderFieldTimestamps,
  FolderRecord,
  MergeConflictEntityType,
  TagMetaEntry,
} from '@/types';

const ALL_BOOKMARK_FIELD_GROUPS: readonly BookmarkFieldGroup[] = [
  'note',
  'readStatus',
  'folderId',
  'tags',
  'starred',
  'deletedAt',
  'ai',
  'aliveStatus',
  'meta',
  'remindAt',
];

const ALL_FOLDER_FIELD_GROUPS: readonly FolderFieldGroup[] = [
  'name',
  'description',
  'icon',
  'color',
  'order',
];

export function initBookmarkFieldTimestamps(ts: number): BookmarkFieldTimestamps {
  const result: BookmarkFieldTimestamps = {};
  for (const field of ALL_BOOKMARK_FIELD_GROUPS) {
    result[field] = ts;
  }
  return result;
}

export function initFolderFieldTimestamps(ts: number): FolderFieldTimestamps {
  const result: FolderFieldTimestamps = {};
  for (const field of ALL_FOLDER_FIELD_GROUPS) {
    result[field] = ts;
  }
  return result;
}

/** 方向无关的规范序列化（键排序，跳过 undefined 对象属性） */
export function stableStringify(value: unknown): string {
  if (value === undefined) return '__undefined__';
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isNaN(value) ? 'NaN' : String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

/** 双通道 32-bit FNV-1a 确定性十六进制指纹（同步无外部依赖） */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${hex1}${hex2}`;
}

/** 提取书签字段组的规范值（写入口计算前驱哈希与合并比对严格复用同一投影） */
export function getBookmarkFieldGroupValue(
  record: BookmarkRecord,
  field: BookmarkFieldGroup,
): unknown {
  switch (field) {
    case 'note':
      return record.note;
    case 'readStatus':
      return record.readStatus;
    case 'folderId':
      return record.folderId;
    case 'tags':
      return record.tags;
    case 'starred':
      return Boolean(record.starred);
    case 'deletedAt':
      return record.deletedAt;
    case 'remindAt':
      return record.remindAt;
    case 'ai':
      return {
        summary: record.summary,
        contentType: record.contentType,
        timeliness: record.timeliness,
        extractedLinks: record.extractedLinks,
        aiStatus: record.aiStatus,
        aiSuggestion: record.aiSuggestion,
        aiError: record.aiError,
        aiDismissed: record.aiDismissed,
      };
    case 'aliveStatus':
      return {
        aliveStatus: record.aliveStatus,
        lastCheckedAt: record.lastCheckedAt,
        snapshotBackfillFailed: record.snapshotBackfillFailed,
      };
    case 'meta':
      return {
        title: record.title,
        url: record.url,
        author: record.author,
        discourseCategory: record.discourseCategory,
        discourseTags: record.discourseTags,
        excerpt: record.excerpt,
        legacySummary: record.legacySummary,
        postCreatedAt: record.postCreatedAt,
        discoursePostId: record.discoursePostId,
        source: record.source,
      };
  }
}

/** 提取分类字段组的规范值 */
export function getFolderFieldGroupValue(record: FolderRecord, field: FolderFieldGroup): unknown {
  return record[field];
}

export function stampFieldClocks<K extends string>(
  existing: Partial<Record<K, number>> | undefined,
  existingPrev: Partial<Record<K, number>> | undefined,
  existingPrevHashes: Partial<Record<K, string>> | undefined,
  fields: readonly K[],
  ts: number,
  fallbackBaseTs?: number,
  prevValueLookup?: (field: K) => unknown,
): {
  fieldTimestamps: Partial<Record<K, number>>;
  fieldPrevTimestamps?: Partial<Record<K, number>>;
  fieldPrevHashes?: Partial<Record<K, string>>;
} {
  const next: Partial<Record<K, number>> = existing ? { ...existing } : {};
  let nextPrev: Partial<Record<K, number>> | undefined = existingPrev
    ? { ...existingPrev }
    : undefined;
  let nextPrevHashes: Partial<Record<K, string>> | undefined = existingPrevHashes
    ? { ...existingPrevHashes }
    : undefined;

  for (const field of fields) {
    const prevTs = next[field] ?? fallbackBaseTs;
    if (typeof prevTs === 'number' && prevTs !== ts) {
      if (!nextPrev) nextPrev = {};
      nextPrev[field] = prevTs;
      if (prevValueLookup) {
        if (!nextPrevHashes) nextPrevHashes = {};
        nextPrevHashes[field] = stableHash(stableStringify(prevValueLookup(field)));
      }
    }
    next[field] = ts;
  }

  return {
    fieldTimestamps: next,
    ...(nextPrev ? { fieldPrevTimestamps: nextPrev } : {}),
    ...(nextPrevHashes ? { fieldPrevHashes: nextPrevHashes } : {}),
  };
}

export function stampBookmarkFieldsFromRecord(
  record: BookmarkRecord,
  fields: readonly BookmarkFieldGroup[],
  ts: number,
): {
  fieldTimestamps: BookmarkFieldTimestamps;
  fieldPrevTimestamps?: BookmarkFieldTimestamps;
  fieldPrevHashes?: BookmarkFieldHashes;
} {
  return stampFieldClocks(
    record.fieldTimestamps,
    record.fieldPrevTimestamps,
    record.fieldPrevHashes,
    fields,
    ts,
    record.updatedAt,
    (field) => getBookmarkFieldGroupValue(record, field),
  );
}

export function stampFolderFieldsFromRecord(
  record: FolderRecord,
  fields: readonly FolderFieldGroup[],
  ts: number,
): {
  fieldTimestamps: FolderFieldTimestamps;
  fieldPrevTimestamps?: FolderFieldTimestamps;
  fieldPrevHashes?: FolderFieldHashes;
} {
  return stampFieldClocks(
    record.fieldTimestamps,
    record.fieldPrevTimestamps,
    record.fieldPrevHashes,
    fields,
    ts,
    record.updatedAt ?? record.createdAt,
    (field) => getFolderFieldGroupValue(record, field),
  );
}

export function maxFieldTimestamp<K extends string>(
  clocks: Partial<Record<K, number>> | undefined,
): number {
  if (!clocks) return 0;
  let max = 0;
  for (const value of Object.values(clocks)) {
    if (typeof value === 'number' && Number.isFinite(value) && value > max) {
      max = value;
    }
  }
  return max;
}

export function initTagMeta(tags: readonly string[], ts: number): Record<string, TagMetaEntry> {
  const meta: Record<string, TagMetaEntry> = {};
  for (const raw of tags) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!meta[key]) {
      meta[key] = { tag: cleaned, addedAt: ts };
    }
  }
  return meta;
}

/**
 * 按前后标签集合差分更新 tagMeta：
 * - 未变动标签保持原 addedAt（防止无关增删抬高未触碰标签的时钟）
 * - 新增或改写大小写的标签推进 addedAt = ts
 * - 被移除的标签推进 removedAt = ts
 */
export function diffTagMeta(
  prevTags: readonly string[],
  nextTags: readonly string[],
  existingMeta: Record<string, TagMetaEntry> | undefined,
  ts: number,
  fallbackPrevTs = 0,
): Record<string, TagMetaEntry> {
  const meta: Record<string, TagMetaEntry> = {};
  if (existingMeta) {
    for (const [key, entry] of Object.entries(existingMeta)) {
      meta[key] = { ...entry };
    }
  }

  const prevMap = new Map<string, string>();
  for (const raw of prevTags) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!prevMap.has(key)) {
      prevMap.set(key, cleaned);
      if (!meta[key]) {
        meta[key] = { tag: cleaned, addedAt: fallbackPrevTs };
      }
    }
  }

  const nextMap = new Map<string, string>();
  for (const raw of nextTags) {
    const cleaned = cleanTagText(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!nextMap.has(key)) {
      nextMap.set(key, cleaned);
    }
  }

  for (const [key, tag] of nextMap.entries()) {
    const prevTag = prevMap.get(key);
    const existing = meta[key];
    if (prevTag === undefined || prevTag !== tag || !existing?.addedAt) {
      meta[key] = {
        ...existing,
        tag,
        addedAt: ts,
      };
    }
  }

  for (const [key, tag] of prevMap.entries()) {
    if (!nextMap.has(key)) {
      const existing = meta[key];
      meta[key] = {
        ...existing,
        tag: existing?.tag ?? tag,
        removedAt: ts,
      };
    }
  }

  return meta;
}

/** 构造方向无关且携带因果版本边界的冲突主键 */
export function makeMergeConflictId(params: {
  entityType: MergeConflictEntityType;
  entityId: string;
  field: string;
  valueA: unknown;
  valueB: unknown;
  tsA: number;
  tsB: number;
}): string {
  const cA = stableStringify(params.valueA);
  const cB = stableStringify(params.valueB);
  const [v1, v2] = cA <= cB ? [cA, cB] : [cB, cA];
  const [t1, t2] = params.tsA <= params.tsB ? [params.tsA, params.tsB] : [params.tsB, params.tsA];
  const pairHash = stableHash(`${v1}\0${v2}`);
  return `${params.entityType}:${params.entityId}:${params.field}:${pairHash}@${t1}-${t2}`;
}

export function makeTombstoneId(kind: 'bookmark' | 'folder', targetId: string): string {
  return `${kind}:${targetId}`;
}

export function hasOwnKey(obj: object, key: string): boolean {
  return Object.hasOwn(obj, key);
}
