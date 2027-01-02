import { sendMessage } from '@/core/messaging/protocol';
import type { AppSettings, MediaArchiveConfig } from '@/types';

/** 判断星标切换是否应自动触发离线留图 */
export function shouldAutoArchiveOnStar(
  settings: Pick<AppSettings, 'showSnapshotImages' | 'media'>,
): boolean {
  if (!settings.showSnapshotImages) return false;
  return settings.media.autoMode === 'starred' || settings.media.autoMode === 'starred-and-folders';
}

/** 判断移入目标分类是否应自动触发离线留图 */
export function shouldAutoArchiveOnFolder(
  settings: Pick<AppSettings, 'showSnapshotImages' | 'media'>,
  folderId: string,
): boolean {
  if (!settings.showSnapshotImages) return false;
  const { autoMode, autoFolderIds }: MediaArchiveConfig = settings.media;
  if (autoMode !== 'folders' && autoMode !== 'starred-and-folders') return false;
  return autoFolderIds.includes(folderId);
}

/** 非阻塞触发指定书签的自动离线留图（单批上限保护，防大批量移动风控） */
export function triggerAutoArchiveMedia(
  bookmarkIds: string[],
  onCompleted?: () => void,
  maxBatch = 5,
): void {
  const targets = Array.from(new Set(bookmarkIds.filter(Boolean)));
  if (targets.length === 0 || targets.length > maxBatch) return;

  void (async () => {
    let changed = false;
    for (const bookmarkId of targets) {
      try {
        const res = await sendMessage('archiveBookmarkImages', {
          bookmarkId,
          trigger: 'auto',
        });
        if (res.saved > 0 || res.reused > 0) {
          changed = true;
        }
      } catch {
        // 后台自动留图尽力而为，不阻断主操作
      }
    }
    if (changed) {
      onCompleted?.();
    }
  })();
}
