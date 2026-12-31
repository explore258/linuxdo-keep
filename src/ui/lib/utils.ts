import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { BookmarkRecord, BookmarkSortBy, ContentType, FolderRecord, SortOrder } from '@/types';

const DEFAULT_FOLDER_COLORS: Record<string, string> = {
  inbox: '#94a3b8',
  guides: '#14b8a6',
  tools: '#6366f1',
  ai: '#a855f7',
  deals: '#f59e0b',
  resources: '#10b981',
};

const CUSTOM_FOLDER_PALETTE = [
  '#38bdf8',
  '#34d399',
  '#a78bfa',
  '#fbbf24',
  '#fb7185',
  '#2dd4bf',
  '#818cf8',
  '#f472b6',
];

/** 为每个分类返回稳定的低饱和颜色点（内置目录兼容老数据，自定义目录按名称哈希取色） */
export function getFolderDotColor(
  folder?: Pick<FolderRecord, 'id' | 'name' | 'color'> | null,
): string {
  if (!folder) return '#94a3b8';
  if (folder.color) return folder.color;
  const builtin = DEFAULT_FOLDER_COLORS[folder.id];
  if (builtin) return builtin;
  let hash = 0;
  for (const ch of folder.name) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  }
  return CUSTOM_FOLDER_PALETTE[hash % CUSTOM_FOLDER_PALETTE.length] ?? '#14b8a6';
}

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(timestamp).toLocaleDateString('zh-CN');
}

export function formatShortDate(timestamp: number): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const MAX_VALID_TIMESTAMP_MS = 8_640_000_000_000_000;

/** 校验导入时间戳：仅接受正数且落在 JS Date 合法范围内的有限毫秒值，其余按未知处理 */
export function validImportTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_VALID_TIMESTAMP_MS
    ? value
    : undefined;
}

/** 统一收藏列表排序器：支持按收藏时间、导入时间（缺失始终排后）、原帖发帖时间（缺省时温和回退至收藏时间）与最近修改，及升/降序 */
export function sortBookmarks(
  items: BookmarkRecord[],
  sortBy: BookmarkSortBy,
  sortOrder: SortOrder = 'desc',
  options?: { useStarredAt?: boolean },
): BookmarkRecord[] {
  const dir = sortOrder === 'asc' ? 1 : -1;

  if (sortBy === 'importedAt') {
    return [...items].sort((a, b) => {
      const impA = validImportTimestamp(a.importedAt);
      const impB = validImportTimestamp(b.importedAt);
      if (impA !== undefined && impB === undefined) return -1;
      if (impA === undefined && impB !== undefined) return 1;
      if (impA === undefined && impB === undefined) {
        const createdDiff = b.createdAt - a.createdAt;
        if (createdDiff !== 0) return createdDiff;
        const topicDiff = b.topicId - a.topicId;
        if (topicDiff !== 0) return topicDiff;
        return b.postNumber - a.postNumber;
      }
      const importDiff = (impA! - impB!) * dir;
      if (importDiff !== 0) return importDiff;
      const createdDiff = (a.createdAt - b.createdAt) * dir;
      if (createdDiff !== 0) return createdDiff;
      const topicDiff = (a.topicId - b.topicId) * dir;
      if (topicDiff !== 0) return topicDiff;
      return (a.postNumber - b.postNumber) * dir;
    });
  }

  if (sortBy === 'confidence') {
    const readConfidence = (item: BookmarkRecord): number | undefined => {
      const value = item.aiSuggestion?.confidence;
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    };
    return [...items].sort((a, b) => {
      const confA = readConfidence(a);
      const confB = readConfidence(b);
      if (confA !== undefined && confB === undefined) return -1;
      if (confA === undefined && confB !== undefined) return 1;
      if (confA !== undefined && confB !== undefined) {
        const diff = (confA - confB) * dir;
        if (diff !== 0) return diff;
      }
      const createdDiff = b.createdAt - a.createdAt;
      if (createdDiff !== 0) return createdDiff;
      const topicDiff = b.topicId - a.topicId;
      if (topicDiff !== 0) return topicDiff;
      return b.postNumber - a.postNumber;
    });
  }

  const getPrimaryTs = (item: BookmarkRecord): number => {
    if (options?.useStarredAt && sortBy === 'createdAt') {
      return item.starredAt ?? item.updatedAt;
    }
    if (sortBy === 'postCreatedAt') {
      return item.postCreatedAt ?? item.createdAt;
    }
    if (sortBy === 'updatedAt') {
      return item.updatedAt;
    }
    return item.createdAt;
  };

  return [...items].sort((a, b) => {
    const primaryDiff = (getPrimaryTs(a) - getPrimaryTs(b)) * dir;
    if (primaryDiff !== 0) return primaryDiff;
    const topicDiff = (a.topicId - b.topicId) * dir;
    if (topicDiff !== 0) return topicDiff;
    return (a.postNumber - b.postNumber) * dir;
  });
}

export type BookmarkSource = NonNullable<BookmarkRecord['source']>;

export const BOOKMARK_SOURCE_LABELS: Record<BookmarkSource, string> = {
  inpage: '插件收藏',
  'native-import': '原站历史导入',
  'native-sync': '原站增量同步',
};

export function hasNativeSource(source?: BookmarkRecord['source']): boolean {
  return source === 'native-import' || source === 'native-sync';
}

export function formatBookmarkSource(source?: BookmarkRecord['source']): string {
  if (!source) return '未知';
  return BOOKMARK_SOURCE_LABELS[source] ?? '未知';
}

export function formatBookmarkSourcesSummary(
  items: readonly Pick<BookmarkRecord, 'source'>[],
): string {
  if (items.length === 0) return '未知';
  const labels: string[] = [];
  for (const item of items) {
    const label = formatBookmarkSource(item.source);
    if (!labels.includes(label)) labels.push(label);
  }
  return labels.join(' / ');
}

export const TRASH_RETENTION_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 7, label: '7 天后自动清除' },
  { value: 15, label: '15 天后自动清除' },
  { value: 30, label: '30 天后自动清除（推荐）' },
  { value: 90, label: '90 天后自动清除' },
  { value: 0, label: '永不自动清除（仅手动清空）' },
];

export function formatTrashRemaining(
  deletedAt: number,
  retentionDays: number,
  now = Date.now(),
): string {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return '不自动清除';
  }
  const expiresAt = deletedAt + retentionDays * 86_400_000;
  const remainingMs = expiresAt - now;
  if (remainingMs <= 0) return '即将自动清除';
  const remainingDays = Math.ceil(remainingMs / 86_400_000);
  return `${remainingDays} 天后清除`;
}

export const CONTENT_TYPE_LABELS: Record<ContentType, string> = {
  guide: '教程',
  tool: '工具',
  deal: '羊毛',
  api: 'API',
  discussion: '讨论',
  resource: '资源',
  other: '其他',
};
