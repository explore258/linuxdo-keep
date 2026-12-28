import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ContentType } from '@/types';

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
