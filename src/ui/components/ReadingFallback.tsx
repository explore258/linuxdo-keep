import type { BookmarkRecord } from '@/types';

export function LegacySummary({ bookmark }: { bookmark: BookmarkRecord }) {
  if (!bookmark.legacySummary) return null;
  return (
    <details key={bookmark.id} className="my-2 text-xs leading-relaxed text-[var(--text-muted)]">
      <summary className="cursor-pointer">旧版摘要（来源未确认）</summary>
      <p className="mt-1 break-words">{bookmark.legacySummary}</p>
    </details>
  );
}

export function ReadingFallback({ bookmark }: { bookmark: BookmarkRecord }) {
  const unavailable =
    bookmark.snapshotBackfillFailed || ['deleted', 'forbidden'].includes(bookmark.aliveStatus);
  return (
    <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-4 text-xs text-[var(--text-muted)]">
      {bookmark.excerpt && (
        <div className="mb-3" data-testid="reader-excerpt">
          <strong>原站摘录</strong>
          <p className="mt-1 break-words text-sm leading-relaxed text-[var(--text-secondary)]">
            {bookmark.excerpt}
          </p>
        </div>
      )}
      {unavailable
        ? '暂无离线正文快照，原帖可能已失效或无访问权限。'
        : '暂无离线正文快照，可在「导入与巡检」补抓正文。'}
    </div>
  );
}
