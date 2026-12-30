import type { BookmarkRecord, BookmarkSortBy, ExtractedLink, SortOrder } from '@/types';
import { sortBookmarks, validImportTimestamp } from './utils';

/** 列表聚合项：合并态代表同一 topicId 下的 1~N 个收藏楼层，平铺态代表单条楼层 */
export interface TopicBookmarkGroup {
  /** 列表唯一键：合并态 `topic:${topicId}`，平铺态 `item:${primary.id}` */
  key: string;
  topicId: number;
  /** 代表楼层（优先主楼 #1，否则取楼层号最小的收藏） */
  primary: BookmarkRecord;
  /** 组内可见楼层列表（按 postNumber 升序排列） */
  items: BookmarkRecord[];
  /** 是否包含同一帖的多个收藏楼层 */
  isMultiPost: boolean;
  /** 合并去重后的个人标签 */
  mergedTags: string[];
  /** 合并去重后的原帖标签 */
  mergedDiscourseTags: string[];
  /** 合并去重后的提取外链（按 URL 去重） */
  mergedExtractedLinks: ExtractedLink[];
  /** 聚合状态指标 */
  hasUnread: boolean;
  hasStarred: boolean;
  hasReview: boolean;
  hasDeletedAlive: boolean;
  hasForbiddenAlive: boolean;
  hasSnapshot: boolean;
  totalSnapshotBytes: number;
  /** 用于排序的聚合时间戳 */
  latestCreatedAt: number;
  latestUpdatedAt: number;
  latestImportedAt?: number;
  earliestImportedAt?: number;
  earliestPostCreatedAt?: number;
  latestStarredAt: number;
}

function mergeUniqueStrings(lists: string[][]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      if (typeof raw !== 'string' || !raw) continue;
      const key = raw.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(raw);
    }
  }
  return result;
}

function mergeUniqueLinks(lists: ExtractedLink[][]): ExtractedLink[] {
  const seen = new Set<string>();
  const result: ExtractedLink[] = [];
  for (const list of lists) {
    for (const link of list) {
      if (!link.url || seen.has(link.url)) continue;
      seen.add(link.url);
      result.push(link);
    }
  }
  return result;
}

function buildGroupFromItems(key: string, items: BookmarkRecord[]): TopicBookmarkGroup {
  const sortedFloors = [...items].sort((a, b) => a.postNumber - b.postNumber);
  const primary = sortedFloors[0]!;

  let hasUnread = false;
  let hasStarred = false;
  let hasReview = false;
  let hasDeletedAlive = false;
  let hasForbiddenAlive = false;
  let hasSnapshot = false;
  let totalSnapshotBytes = 0;
  let latestCreatedAt = primary.createdAt;
  let latestUpdatedAt = primary.updatedAt;
  let latestImportedAt: number | undefined;
  let earliestImportedAt: number | undefined;
  let latestStarredAt = primary.starred ? (primary.starredAt ?? primary.createdAt) : 0;
  let earliestPostCreatedAt: number | undefined;

  for (const item of sortedFloors) {
    if (item.readStatus === 'unread') hasUnread = true;
    if (item.starred) {
      hasStarred = true;
      const starTs = item.starredAt ?? item.createdAt;
      if (starTs > latestStarredAt) latestStarredAt = starTs;
    }
    if (item.aiStatus === 'review') hasReview = true;
    if (item.aliveStatus === 'deleted') hasDeletedAlive = true;
    if (item.aliveStatus === 'forbidden') hasForbiddenAlive = true;
    if (item.hasSnapshot) hasSnapshot = true;
    totalSnapshotBytes += item.snapshotSizeBytes;
    if (item.createdAt > latestCreatedAt) latestCreatedAt = item.createdAt;
    if (item.updatedAt > latestUpdatedAt) latestUpdatedAt = item.updatedAt;
    const itemImportedAt = validImportTimestamp(item.importedAt);
    if (itemImportedAt !== undefined) {
      if (latestImportedAt === undefined || itemImportedAt > latestImportedAt) {
        latestImportedAt = itemImportedAt;
      }
      if (earliestImportedAt === undefined || itemImportedAt < earliestImportedAt) {
        earliestImportedAt = itemImportedAt;
      }
    }
    if (typeof item.postCreatedAt === 'number') {
      if (earliestPostCreatedAt === undefined || item.postCreatedAt < earliestPostCreatedAt) {
        earliestPostCreatedAt = item.postCreatedAt;
      }
    }
  }

  // 主楼存在且自带发帖时间时优先用主楼发帖时间，否则取同帖最早发帖时间
  const resolvedPostCreatedAt =
    primary.postNumber === 1 && typeof primary.postCreatedAt === 'number'
      ? primary.postCreatedAt
      : earliestPostCreatedAt;

  return {
    key,
    topicId: primary.topicId,
    primary,
    items: sortedFloors,
    isMultiPost: sortedFloors.length > 1,
    mergedTags: mergeUniqueStrings(sortedFloors.map((b) => b.tags)),
    mergedDiscourseTags: mergeUniqueStrings(sortedFloors.map((b) => b.discourseTags)),
    mergedExtractedLinks: mergeUniqueLinks(sortedFloors.map((b) => b.extractedLinks)),
    hasUnread,
    hasStarred,
    hasReview,
    hasDeletedAlive,
    hasForbiddenAlive,
    hasSnapshot,
    totalSnapshotBytes,
    latestCreatedAt,
    latestUpdatedAt,
    latestImportedAt,
    earliestImportedAt,
    earliestPostCreatedAt: resolvedPostCreatedAt,
    latestStarredAt,
  };
}

function getGroupSortTimestamp(
  group: TopicBookmarkGroup,
  sortBy: BookmarkSortBy,
  useStarredAt: boolean,
): number {
  if (sortBy === 'postCreatedAt') {
    return group.earliestPostCreatedAt ?? group.latestCreatedAt;
  }
  if (sortBy === 'updatedAt') {
    return group.latestUpdatedAt;
  }
  if (useStarredAt) {
    return group.latestStarredAt || group.latestCreatedAt;
  }
  return group.latestCreatedAt;
}

/**
 * 将已筛选的收藏列表按需聚合成 TopicBookmarkGroup 列表：
 * - `groupByTopic = true`：同一 topicId 的多个收藏楼层合并为 1 组（组内按楼层升序，组间按统一排序规则排）
 * - `groupByTopic = false`：保持单楼层平铺顺序（与原有体验完全一致）
 */
export function groupBookmarksByTopic(
  bookmarks: BookmarkRecord[],
  options: {
    groupByTopic: boolean;
    sortBy?: BookmarkSortBy;
    sortOrder?: SortOrder;
    useStarredAt?: boolean;
  },
): TopicBookmarkGroup[] {
  const sortBy = options.sortBy ?? 'createdAt';
  const sortOrder = options.sortOrder ?? 'desc';
  const useStarredAt = Boolean(options.useStarredAt);

  if (!options.groupByTopic) {
    const sorted = sortBookmarks(bookmarks, sortBy, sortOrder, { useStarredAt });
    return sorted.map((item) => buildGroupFromItems(`item:${item.id}`, [item]));
  }

  const byTopic = new Map<number, BookmarkRecord[]>();
  for (const item of bookmarks) {
    const bucket = byTopic.get(item.topicId);
    if (bucket) {
      bucket.push(item);
    } else {
      byTopic.set(item.topicId, [item]);
    }
  }

  const groups: TopicBookmarkGroup[] = [];
  for (const [topicId, items] of byTopic) {
    groups.push(buildGroupFromItems(`topic:${topicId}`, items));
  }

  const dir = sortOrder === 'asc' ? 1 : -1;
  if (sortBy === 'importedAt') {
    return groups.sort((a, b) => {
      const tsA = validImportTimestamp(
        sortOrder === 'asc' ? a.earliestImportedAt : a.latestImportedAt,
      );
      const tsB = validImportTimestamp(
        sortOrder === 'asc' ? b.earliestImportedAt : b.latestImportedAt,
      );
      if (tsA === undefined && tsB === undefined) {
        const createdDiff = b.latestCreatedAt - a.latestCreatedAt;
        if (createdDiff !== 0) return createdDiff;
        return a.primary.id.localeCompare(b.primary.id);
      }
      if (tsA === undefined) return 1;
      if (tsB === undefined) return -1;
      const importDiff = (tsA - tsB) * dir;
      if (importDiff !== 0) return importDiff;
      const createdDiff = (a.latestCreatedAt - b.latestCreatedAt) * dir;
      if (createdDiff !== 0) return createdDiff;
      return a.primary.id.localeCompare(b.primary.id);
    });
  }

  return groups.sort((a, b) => {
    const diff =
      getGroupSortTimestamp(a, sortBy, useStarredAt) -
      getGroupSortTimestamp(b, sortBy, useStarredAt);
    if (diff !== 0) return diff * dir;
    return a.primary.id.localeCompare(b.primary.id);
  });
}

/** 简洁楼层标签：主楼显示「主楼」，回复显示「#14」 */
export function buildFloorLabel(postNumber: number): string {
  return postNumber <= 1 ? '主楼' : `#${postNumber}`;
}

/** 聚合卡片上的楼层概览文本，如 `主楼 · #15 · #42` 或 `#8 · #23 · #41 +2` */
export function formatGroupFloorsBrief(items: BookmarkRecord[], maxShow = 3): string {
  const visible = items.slice(0, maxShow).map((b) => buildFloorLabel(b.postNumber));
  const extra = items.length - visible.length;
  return extra > 0 ? `${visible.join(' · ')} +${extra}` : visible.join(' · ');
}

/** 批量打开原帖时按 topicId 智能去重（每帖优先保留主楼或最小楼层，保持原大致顺序） */
export function dedupeBookmarksByTopic(bookmarks: BookmarkRecord[]): BookmarkRecord[] {
  const bestByTopic = new Map<number, BookmarkRecord>();
  const topicOrder: number[] = [];

  for (const item of bookmarks) {
    const existing = bestByTopic.get(item.topicId);
    if (!existing) {
      bestByTopic.set(item.topicId, item);
      topicOrder.push(item.topicId);
    } else if (item.postNumber < existing.postNumber) {
      bestByTopic.set(item.topicId, item);
    }
  }

  return topicOrder
    .map((topicId) => bestByTopic.get(topicId))
    .filter((b): b is BookmarkRecord => Boolean(b));
}

/** 将同一帖的多个已收藏楼层拼装为适合复制/粘贴到 Obsidian 的连读 Markdown */
export function buildCombinedTopicMarkdown(
  items: BookmarkRecord[],
  snapshotsById: Record<string, string>,
): string {
  if (items.length === 0) return '';
  if (items.length === 1) {
    return snapshotsById[items[0]!.id] ?? '';
  }

  const sorted = [...items].sort((a, b) => a.postNumber - b.postNumber);
  const primary = sorted[0]!;
  const sections: string[] = [`# ${primary.title}`, ''];

  for (const item of sorted) {
    const floorHeading =
      item.postNumber <= 1
        ? `## 主楼（@${item.author}）`
        : `## 第 #${item.postNumber} 楼回复（@${item.author}）`;
    sections.push(floorHeading);
    sections.push(`> 原楼链接：${item.url}`);
    if (item.summary) {
      sections.push(`> 要点：${item.summary}`);
    }
    if (item.legacySummary) sections.push(`> 旧版摘要（来源未确认）：${item.legacySummary}`);
    if (item.note?.trim()) {
      sections.push(`> 个人批注：${item.note.trim().replace(/\n+/g, ' ')}`);
    }
    sections.push('');
    const body = snapshotsById[item.id]?.trim();
    sections.push(
      body || (item.excerpt ? `> 原站摘录：${item.excerpt}` : '（该楼层暂无离线正文快照）'),
    );
    sections.push('', '---', '');
  }

  return sections.join('\n').trim();
}
