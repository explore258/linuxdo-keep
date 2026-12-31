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

export function ReadingFallback({
  bookmark,
  onOpenRecovery,
}: {
  bookmark: BookmarkRecord;
  onOpenRecovery?: () => void;
}) {
  const unavailable =
    bookmark.snapshotBackfillFailed || ['deleted', 'forbidden'].includes(bookmark.aliveStatus);
  return (
    <div
      data-testid="reading-fallback"
      className="rounded-xl border border-dashed border-[var(--border-strong)] p-4 text-xs text-[var(--text-muted)]"
    >
      {bookmark.excerpt && (
        <div className="mb-3" data-testid="reader-excerpt">
          <strong className="whitespace-nowrap font-semibold text-[var(--text-primary)]">
            原站摘录
          </strong>
          <p className="mt-1 break-words text-sm leading-relaxed text-[var(--text-secondary)]">
            {bookmark.excerpt}
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {unavailable
            ? '暂无离线正文快照，原帖可能已失效或无访问权限。'
            : '暂无离线正文快照，可在「原站同步」补抓正文。'}
        </span>
        {onOpenRecovery && !unavailable && (
          <button
            type="button"
            data-testid="reading-fallback-recovery-btn"
            onClick={onOpenRecovery}
            className="shrink-0 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            前往补抓正文
          </button>
        )}
      </div>
    </div>
  );
}
