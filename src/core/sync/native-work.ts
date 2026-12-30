import { resolvePrivacyDecision } from '@/core/ai/privacy';
import type { AppSettings, BookmarkRecord } from '@/types';

export function needsSnapshot(b: BookmarkRecord) {
  return (
    !b.deletedAt &&
    !b.hasSnapshot &&
    !b.snapshotBackfillFailed &&
    b.aliveStatus !== 'deleted' &&
    b.aliveStatus !== 'forbidden'
  );
}

export function atOrigin(b: BookmarkRecord, origin: string) {
  try {
    return b.url.startsWith(`${origin}/`) || new URL(b.url).origin === origin;
  } catch {
    return false;
  }
}

// 收藏库与设置页共用筛选条件。失败的 AI 任务排在新任务后面，避免连续重试阻塞后续批次。
export function nativeWork(
  bookmarks: BookmarkRecord[],
  settings: AppSettings,
  site: string,
  includeMissing = false,
) {
  const failures: BookmarkRecord[] = [];
  const fresh: BookmarkRecord[] = [];
  const retry: BookmarkRecord[] = [];
  let missingSnapshotCount = 0;
  let origin: string;
  try {
    origin = new URL(site).origin;
  } catch {
    return { missingSnapshotCount, failures, eligible: fresh };
  }
  for (const b of bookmarks) {
    if (b.deletedAt || !atOrigin(b, origin)) continue;
    if (needsSnapshot(b)) missingSnapshotCount++;
    if (b.snapshotBackfillFailed && !b.hasSnapshot) failures.push(b);
    if (
      (b.source !== 'native-import' && b.source !== 'native-sync') ||
      b.snapshotBackfillFailed ||
      (!includeMissing && !b.hasSnapshot) ||
      (b.aiStatus !== 'skipped' && b.aiStatus !== 'failed') ||
      b.aiDismissed ||
      b.summary ||
      b.legacySummary ||
      resolvePrivacyDecision(b.discourseCategory ?? '', settings, Boolean(b.isPrivateMessage))
        .action === 'skip'
    )
      continue;
    (b.aiStatus === 'failed' ? retry : fresh).push(b);
  }
  return { missingSnapshotCount, failures, eligible: fresh.concat(retry) };
}
