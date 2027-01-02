import { vaultDb } from '@/core/db';
import { type ArchiveMediaResult, archiveBookmarkMedia } from '@/core/media/archiver';
import { getSettings } from '@/core/settings/store';
import type { BookmarkRecord, MediaArchiveConfig } from '@/types';

const inFlightByBookmarkId = new Map<string, Promise<ArchiveMediaResult>>();

/** 判断指定书签是否命中当前自动留档策略 */
export function matchesMediaAutoPolicy(
  bookmark: Pick<BookmarkRecord, 'starred' | 'folderId'>,
  mediaConfig: MediaArchiveConfig,
): boolean {
  switch (mediaConfig.autoMode) {
    case 'off':
      return false;
    case 'starred':
      return Boolean(bookmark.starred);
    case 'folders':
      return mediaConfig.autoFolderIds.includes(bookmark.folderId);
    case 'starred-and-folders':
      return Boolean(bookmark.starred) || mediaConfig.autoFolderIds.includes(bookmark.folderId);
  }
}

/** 调度单帖图片留档（同书签并发请求自动复用 Promise，避免重复抓图） */
export async function scheduleArchiveBookmarkMedia(params: {
  bookmarkId: string;
  urls?: string[];
  trigger: 'manual' | 'auto';
  forceRetry?: boolean;
}): Promise<ArchiveMediaResult> {
  // 单图手动留存不与整帖互斥阻塞太久，仅针对整帖并发去重
  const isSingleManual = params.trigger === 'manual' && Boolean(params.urls?.length === 1);
  if (!isSingleManual) {
    const existing = inFlightByBookmarkId.get(params.bookmarkId);
    if (existing) {
      return existing;
    }
  }

  const run = async (): Promise<ArchiveMediaResult> => {
    const settings = await getSettings();
    return archiveBookmarkMedia({
      bookmarkId: params.bookmarkId,
      urls: params.urls,
      trigger: params.trigger,
      forceRetry: params.forceRetry,
      settings,
      db: vaultDb,
    });
  };

  if (isSingleManual) {
    return run();
  }

  const promise = run().finally(() => {
    if (inFlightByBookmarkId.get(params.bookmarkId) === promise) {
      inFlightByBookmarkId.delete(params.bookmarkId);
    }
  });
  inFlightByBookmarkId.set(params.bookmarkId, promise);
  return promise;
}

/**
 * 非阻塞检查并触发自动留档：
 * - 离线时静默跳过
 * - 无图模式（showSnapshotImages === false）下绝不后台偷抓图片
 * - 仅在命中 autoMode 策略时执行
 */
export async function maybeAutoArchiveBookmarkMedia(bookmarkId: string): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    const settings = await getSettings();
    if (!settings.showSnapshotImages) {
      return;
    }
    if (settings.media.autoMode === 'off') {
      return;
    }
    const bookmark = await vaultDb.bookmarks.get(bookmarkId);
    if (!bookmark || bookmark.deletedAt || !bookmark.hasSnapshot) {
      return;
    }
    if (!matchesMediaAutoPolicy(bookmark, settings.media)) {
      return;
    }
    await scheduleArchiveBookmarkMedia({
      bookmarkId,
      trigger: 'auto',
    });
  } catch {
    // 自动留档为后台尽力而为，绝不阻断收藏主流程
  }
}
