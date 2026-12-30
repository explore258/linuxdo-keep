import { useState } from 'react';
import { sendMessage } from '@/core/messaging/protocol';
import type { BookmarkRecord, NativeImportProgress } from '@/types';
import { Button } from '@/ui/components/ui/primitives';

// v1.3 的暂停记录只在消息中保留了楼层 ID。只为仍缺正文的本地收藏恢复手动入口。
function findPausedFloor(progress: NativeImportProgress, bookmarks: BookmarkRecord[]) {
  if (progress.running || !['paused', 'error'].includes(progress.phase)) return;
  const floor = progress.blockedFloor;
  const id = floor
    ? `${floor.topicId}:${floor.postNumber}`
    : progress.mode === 'backfill'
      ? progress.message.match(/·\s*(\d+:\d+)\s*·\s*正文补抓（HTTP 403）/)?.[1]
      : undefined;
  if (!id) return;
  const row = bookmarks.find((b) => b.id === id && !b.deletedAt && !b.hasSnapshot);
  if (!row) return;
  try {
    const origin = new URL(row.url).origin;
    if (floor && origin !== floor.origin) return;
    return { origin, topicId: row.topicId, postNumber: row.postNumber };
  } catch {
    return;
  }
}

export function SnapshotRecovery({
  bookmarks,
  progress,
  disabled,
  flash,
}: {
  bookmarks: BookmarkRecord[];
  progress: NativeImportProgress;
  disabled: boolean;
  flash: (message: string) => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const floor = findPausedFloor(progress, bookmarks);
  const source = progress.snapshotSource;
  const label =
    source === 'page'
      ? '同账号论坛页'
      : source === 'background'
        ? '扩展后台'
        : source === 'open-floor'
          ? '已打开的原帖'
          : '';
  const canRecover =
    floor &&
    /^(?:https:\/\/linux\.do|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)$/.test(floor.origin) &&
    Number.isSafeInteger(floor.topicId) &&
    Number.isSafeInteger(floor.postNumber);

  async function retry(fromOpenPage: boolean) {
    if (!canRecover || submitting || disabled) return;
    setSubmitting(true);
    try {
      const res = await sendMessage('backfillMissingSnapshots', {
        baseOrigin: floor.origin,
        retryId: `${floor.topicId}:${floor.postNumber}`,
        fromOpenPage,
      });
      flash([res.summary, ...res.errors].join(' · '));
    } catch {
      flash('无法连接扩展后台，请重新打开收藏库。');
    } finally {
      setSubmitting(false);
    }
  }
  if (!label && !canRecover) return null;
  return (
    <div className="mt-1.5 space-y-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
      {label && (
        <p>
          正文来源 · {label}
          {progress.running && source === 'page' && '（请保持页面打开）'}
        </p>
      )}
      {canRecover && (
        <>
          <p>
            请用同一账号打开原帖，按站点提示完成验证。看到目标楼层后，保留页面并回来保存。若仍受限，请稍后再试。
          </p>
          <a
            className="block font-medium text-[var(--accent-text)] underline"
            href={`${floor.origin}/t/topic/${floor.topicId}${floor.postNumber > 1 ? `/${floor.postNumber}` : ''}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            打开原帖 {floor.topicId} · #{floor.postNumber} 楼 ↗
          </a>
          <div className="flex flex-wrap gap-1.5">
            <Button
              variant="outline"
              size="xs"
              disabled={disabled || submitting}
              onClick={() => void retry(true)}
            >
              保存已打开的楼层
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={disabled || submitting}
              onClick={() => void retry(false)}
            >
              仅重试这篇
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
