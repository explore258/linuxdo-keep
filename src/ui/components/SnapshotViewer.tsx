import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  HardDrive,
  Layers,
  Maximize2,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getSnapshotContent } from '@/core/db/repository';
import type { StructuredBlock } from '@/core/discourse/content-model';
import { extractArchivableImageUrls, normalizeMediaUrl } from '@/core/media/url-extract';
import { sendMessage } from '@/core/messaging/protocol';
import { getReaderThemeClass } from '@/core/settings/store';
import type { BookmarkRecord, ReaderPrefs, ResolvedReaderTheme } from '@/types';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import { resolveReaderFontFamily } from '@/ui/components/ReaderTypographyMenu';
import { ReadingFallback } from '@/ui/components/ReadingFallback';
import { SnapshotUpdateModal } from '@/ui/components/SnapshotUpdateModal';
import { Badge, Button, SnapshotSkeleton } from '@/ui/components/ui/primitives';
import { useBookmarkMedia } from '@/ui/hooks/useBookmarkMedia';
import { useReaderBackNavigation } from '@/ui/lib/back-navigation';
import { buildCombinedTopicMarkdown, buildFloorLabel } from '@/ui/lib/topic-grouping';
import {
  cn,
  formatBookmarkSourcesSummary,
  formatBytes,
  formatShortDate,
  hasNativeSource,
  validImportTimestamp,
} from '@/ui/lib/utils';

export interface SnapshotViewerProps {
  bookmark: BookmarkRecord | null;
  /** 可选：同一帖的多个收藏楼层（>1 条时自动启用连读与楼层快速跳转） */
  groupItems?: BookmarkRecord[];
  hideImages?: boolean;
  readerPrefs?: ReaderPrefs;
  effectiveTheme?: ResolvedReaderTheme;
  onOpenExternal?: (bookmark: BookmarkRecord) => void;
  onDelete?: (bookmarkId: string) => void;
  onClose: () => void;
}

export function SnapshotViewer({
  bookmark,
  groupItems,
  hideImages = false,
  readerPrefs,
  effectiveTheme,
  onOpenExternal,
  onDelete,
  onClose,
}: SnapshotViewerProps) {
  const [snapshotsById, setSnapshotsById] = useState<Record<string, string>>({});
  const [structuresById, setStructuresById] = useState<Record<string, StructuredBlock[]>>({});
  const [degradedById, setDegradedById] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [readProgress, setReadProgress] = useState(0);
  const [updateFloorId, setUpdateFloorId] = useState<string | null>(null);
  const [mediaRevision, setMediaRevision] = useState(0);
  const [archivingPost, setArchivingPost] = useState(false);
  const [archivingUrls, setArchivingUrls] = useState<Set<string>>(() => new Set());
  const updateFocusRef = useRef<HTMLElement | null>(null);
  const closeUpdate = useCallback(() => setUpdateFloorId(null), []);
  const openUpdate = (floorId: string, trigger: HTMLElement) => {
    updateFocusRef.current = trigger;
    setUpdateFloorId(floorId);
  };
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeBookmarkId = bookmark?.id ?? null;

  useReaderBackNavigation({
    active: bookmark !== null,
    onBack: onClose,
    stateKey: 'dokeepSnapshotViewer',
  });
  useReaderBackNavigation({
    active: bookmark !== null && updateFloorId !== null,
    onBack: closeUpdate,
    stateKey: 'dokeepSnapshotUpdateModal',
  });

  useEffect(() => {
    setReadProgress(0);
    setUpdateFloorId(null);
    if (activeBookmarkId && scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [activeBookmarkId]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) {
      setReadProgress(0);
    } else {
      setReadProgress(Math.min(1, Math.max(0, el.scrollTop / maxScroll)));
    }
  }, []);

  const items = useMemo(() => {
    if (!bookmark) return [] as BookmarkRecord[];
    if (groupItems && groupItems.length > 0) {
      return [...groupItems].sort((a, b) => a.postNumber - b.postNumber);
    }
    return [bookmark];
  }, [bookmark, groupItems]);

  const isMultiPost = items.length > 1;
  const mediaBookmarkIds = useMemo(() => items.map((i) => i.id), [items]);
  const { mediaByUrl: localMediaMap, stats: localMediaStats } = useBookmarkMedia(
    mediaBookmarkIds,
    mediaRevision,
  );
  const updateFloor = items.find((item) => item.id === updateFloorId);
  const updateFloors = useMemo(() => (updateFloor ? [updateFloor] : []), [updateFloor]);
  const snapIdsSig = items
    .filter((i) => i.hasSnapshot)
    .map((i) => `${i.id}\u0001${i.updatedAt}`)
    .join('\u0002');

  useEffect(() => {
    if (!snapIdsSig) {
      setSnapshotsById({});
      setStructuresById({});
      setDegradedById({});
      setLoading(false);
      return;
    }
    const targetIds = snapIdsSig
      .split('\u0002')
      .map((entry) => entry.split('\u0001')[0])
      .filter((id): id is string => Boolean(id));
    if (targetIds.length === 0) {
      setSnapshotsById({});
      setStructuresById({});
      setDegradedById({});
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void Promise.all(
      targetIds.map(async (id) => {
        try {
          const content = await getSnapshotContent(id);
          return [id, content, null] as const;
        } catch (err) {
          return [id, null, (err as Error).message || '快照读取失败'] as const;
        }
      }),
    )
      .then((entries) => {
        if (!active) return;
        const next: Record<string, string> = {};
        const nextStructures: Record<string, StructuredBlock[]> = {};
        const nextDegraded: Record<string, string> = {};
        for (const [id, content, readErr] of entries) {
          next[id] = content?.markdown ?? '';
          if (content?.structuredBlocks) {
            nextStructures[id] = content.structuredBlocks;
          }
          if (readErr) {
            nextDegraded[id] = `快照读取失败（${readErr}）`;
          } else if (content?.structureDegraded) {
            nextDegraded[id] = content.degradeReason ?? '附加结构异常，已回退 Markdown 显示';
          }
        }
        setSnapshotsById(next);
        setStructuresById(nextStructures);
        setDegradedById(nextDegraded);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [snapIdsSig]);

  if (!bookmark) return null;

  const detectedCandidates = items.flatMap((item) => {
    const md = snapshotsById[item.id] ?? '';
    if (!md) return [];
    return extractArchivableImageUrls({
      markdown: md,
      structuredBlocks: structuresById[item.id],
    });
  });
  const totalImagesFound = detectedCandidates.length;
  const savedImagesCount = detectedCandidates.filter(
    (c) =>
      localMediaMap.has(c.normalizedUrl) ||
      (c.fallbackNormalizedUrl ? localMediaMap.has(c.fallbackNormalizedUrl) : false),
  ).length;

  const handleArchiveAllImages = async () => {
    if (archivingPost || items.length === 0) return;
    setArchivingPost(true);
    try {
      for (const item of items) {
        await sendMessage('archiveBookmarkImages', { bookmarkId: item.id, trigger: 'manual' });
      }
      setMediaRevision((r) => r + 1);
    } finally {
      setArchivingPost(false);
    }
  };

  const handleArchiveSingleImage = async (targetBookmarkId: string, url: string) => {
    const norm = normalizeMediaUrl(url) ?? url;
    setArchivingUrls((prev) => {
      const next = new Set(prev);
      next.add(norm);
      return next;
    });
    try {
      await sendMessage('archiveBookmarkImages', {
        bookmarkId: targetBookmarkId,
        urls: [url],
        trigger: 'manual',
        forceRetry: true,
      });
      setMediaRevision((r) => r + 1);
    } finally {
      setArchivingUrls((prev) => {
        const next = new Set(prev);
        next.delete(norm);
        return next;
      });
    }
  };

  const handleRemoveSingleImage = async (targetBookmarkId: string, normalizedUrl: string) => {
    await sendMessage('removeBookmarkMedia', { bookmarkId: targetBookmarkId, normalizedUrl });
    setMediaRevision((r) => r + 1);
  };

  const combinedMarkdown = isMultiPost
    ? buildCombinedTopicMarkdown(items, snapshotsById)
    : snapshotsById[bookmark.id] || '（该收藏暂无正文快照）';

  const totalBytes = items.reduce((sum, item) => sum + item.snapshotSizeBytes, 0);
  const totalChars = items.reduce((sum, item) => sum + (snapshotsById[item.id]?.length ?? 0), 0);
  const sourceLabel = formatBookmarkSourcesSummary(items);
  const latestImportedAt = items.reduce<number | undefined>((max, item) => {
    const ts = validImportTimestamp(item.importedAt);
    if (ts === undefined) return max;
    return max === undefined || ts > max ? ts : max;
  }, undefined);
  const hasNativeWithoutImportTime =
    latestImportedAt === undefined && items.some((item) => hasNativeSource(item.source));

  const handleCopyAll = async () => {
    try {
      await navigator.clipboard.writeText(combinedMarkdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // 忽略剪贴板权限限制
    }
  };

  const handleJumpFloor = (floorId: string) => {
    const container = scrollRef.current;
    const target = document.getElementById(`dokeep-sp-floor-${floorId}`);
    if (!container || !target) return;
    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    container.scrollTo({
      top: Math.max(0, container.scrollTop + (tRect.top - cRect.top) - 10),
      behavior: 'smooth',
    });
  };

  const resolvedTheme: ResolvedReaderTheme | undefined = effectiveTheme
    ? effectiveTheme
    : readerPrefs
      ? readerPrefs.readingTheme === 'follow'
        ? 'charcoal'
        : readerPrefs.readingTheme
      : undefined;
  const readerThemeClass = resolvedTheme ? getReaderThemeClass(resolvedTheme) : '';

  const bodyStyle: CSSProperties | undefined = readerPrefs
    ? ({
        '--reader-font-family': resolveReaderFontFamily(readerPrefs.fontFamily),
        '--reader-font-size': `${readerPrefs.fontSize}px`,
        '--reader-line-height': String(readerPrefs.lineHeight),
        '--reader-para-gap': `${readerPrefs.paragraphGap}px`,
      } as CSSProperties)
    : undefined;

  return (
    <div
      data-testid="snapshot-viewer"
      data-reader-theme={resolvedTheme}
      data-reader-theme-pref={readerPrefs?.readingTheme}
      data-reader-indent={readerPrefs?.paragraphIndent}
      className={cn(
        'dokeep-snapshot-drawer fixed inset-0 z-50 flex flex-col bg-[var(--bg-surface)] text-[var(--text-primary)]',
        readerThemeClass,
      )}
    >
      <header
        data-testid="snapshot-viewer-header"
        className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5"
      >
        {/* 第 1 行：宽屏标题 + 关闭按钮，彻底避免窄侧边栏标题被挤压 */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
            <h2
              title={bookmark.title}
              className="line-clamp-2 text-[13px] font-semibold leading-snug text-[var(--text-primary)]"
            >
              {bookmark.title}
            </h2>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭快照阅读器"
            onClick={onClose}
            className="-mt-0.5 -mr-1 shrink-0"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* 第 2 行：元信息（单行不折行）+ 紧凑工具按钮，超窄屏自动换行绝不重叠 */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <Badge tone="teal">
              {isMultiPost ? (
                <>
                  <Layers className="h-3 w-3" />
                  离线快照 · {items.length}楼
                </>
              ) : (
                '离线快照'
              )}
            </Badge>
            <span data-testid="snapshot-viewer-source">{sourceLabel}</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <time
              dateTime={new Date(bookmark.createdAt).toISOString()}
              data-testid="snapshot-viewer-saved-at"
            >
              收藏于 {new Date(bookmark.createdAt).toLocaleString('zh-CN')}
            </time>
            {latestImportedAt !== undefined ? (
              <>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span
                  data-testid="snapshot-viewer-imported-at"
                  title={`导入于 ${new Date(latestImportedAt).toLocaleString('zh-CN')}`}
                >
                  导于 {formatShortDate(latestImportedAt)}
                </span>
              </>
            ) : (
              hasNativeWithoutImportTime && (
                <>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <span data-testid="snapshot-viewer-imported-at">导入时间：未知</span>
                </>
              )
            )}
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>{formatBytes(totalBytes)}</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>
              约 {(isMultiPost ? totalChars : combinedMarkdown.length).toLocaleString()} 字
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {totalImagesFound > 0 && (
              <Button
                variant="outline"
                size="xs"
                data-testid="snapshot-viewer-archive-images-btn"
                disabled={archivingPost}
                onClick={() => void handleArchiveAllImages()}
                title={
                  savedImagesCount >= totalImagesFound
                    ? `已离线留档 ${savedImagesCount}/${totalImagesFound} 张（${formatBytes(localMediaStats.totalBytes)}）`
                    : '一键将正文图片离线留档到本地'
                }
              >
                {archivingPost ? (
                  <RefreshCw className="h-3 w-3 animate-spin" />
                ) : savedImagesCount >= totalImagesFound ? (
                  <HardDrive className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Download className="h-3 w-3" />
                )}
                {archivingPost
                  ? '留图中…'
                  : savedImagesCount >= totalImagesFound
                    ? `已留图(${savedImagesCount}/${totalImagesFound})`
                    : `留图(${savedImagesCount}/${totalImagesFound})`}
              </Button>
            )}
            <Button
              variant="outline"
              size="xs"
              onClick={() => void sendMessage('openFullPage', { bookmarkId: bookmark.id })}
              title="在独立宽屏标签页打开精读"
            >
              <Maximize2 className="h-3 w-3" />
              大屏读
            </Button>
            <Button variant="outline" size="xs" onClick={() => void handleCopyAll()}>
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied ? '已复制' : '复制'}
            </Button>
            <a
              href={bookmark.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => onOpenExternal?.(bookmark)}
              className="inline-flex h-6 items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
            >
              <ExternalLink className="h-3 w-3" />
              原帖
            </a>
            {onDelete && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="移入回收站"
                title={isMultiPost ? `将本帖 ${items.length} 个楼层移入回收站` : '移入回收站'}
                onClick={() => {
                  onDelete(bookmark.id);
                  onClose();
                }}
                className="h-6 w-6 hover:text-rose-600 dark:hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>

        {/* 多楼层快速锚点条 */}
        {isMultiPost && (
          <div
            data-testid="snapshot-viewer-floor-nav"
            className="dokeep-no-scrollbar flex items-center gap-1 overflow-x-auto pt-0.5"
          >
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleJumpFloor(item.id)}
                className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)] cursor-pointer"
              >
                {buildFloorLabel(item.postNumber)}
                <span className="ml-1 opacity-60">@{item.author}</span>
              </button>
            ))}
          </div>
        )}
      </header>

      <div className="h-[2.5px] w-full shrink-0 bg-transparent" aria-hidden="true">
        <div
          data-testid="snapshot-viewer-progress-bar"
          className="dokeep-reader-progress h-full w-full origin-left transition-transform duration-75 ease-out"
          style={{ transform: `scaleX(${readProgress})` }}
        />
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        style={bodyStyle}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
      >
        {loading ? (
          <SnapshotSkeleton compact />
        ) : isMultiPost ? (
          <div className="space-y-4">
            {items.map((item, idx) => {
              const md = snapshotsById[item.id];
              return (
                <section
                  key={item.id}
                  id={`dokeep-sp-floor-${item.id}`}
                  data-testid="snapshot-viewer-floor-section"
                  className={cn('dokeep-floor-section', idx > 0 && 'pt-2')}
                >
                  <div
                    className={cn(
                      'dokeep-floor-bar dokeep-floor-bar-compact mb-2',
                      item.postNumber > 1 && 'is-reply',
                    )}
                  >
                    <span className="dokeep-floor-badge">{buildFloorLabel(item.postNumber)}</span>
                    <span className="min-w-0 truncate">@{item.author}</span>
                    <span className="shrink-0 text-[var(--text-muted)]">
                      · {formatShortDate(item.postCreatedAt ?? item.createdAt).slice(5)}
                    </span>
                    <span className="dokeep-floor-hairline" aria-hidden="true" />
                    <div className="dokeep-floor-controls">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`打开原楼 ${buildFloorLabel(item.postNumber)}`}
                        onClick={() => onOpenExternal?.(item)}
                        className="dokeep-floor-action"
                      >
                        <ExternalLink className="size-3" />
                      </a>
                      <button
                        type="button"
                        aria-label={`更新 ${buildFloorLabel(item.postNumber)} 快照`}
                        onClick={(event) => openUpdate(item.id, event.currentTarget)}
                        className="dokeep-floor-action"
                      >
                        <RefreshCw className="size-3" />
                      </button>
                    </div>
                  </div>
                  {item.summary && (
                    <div className="dokeep-summary-quote mb-2 flex items-start gap-2">
                      <Sparkles
                        aria-label="AI 摘要"
                        className="mt-0.5 size-3.5 shrink-0 text-[var(--accent-text)]"
                      />
                      <p>{item.summary}</p>
                    </div>
                  )}
                  {degradedById[item.id] && (
                    <div
                      data-testid="snapshot-structure-degraded"
                      className="mb-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
                    >
                      {degradedById[item.id]}
                    </div>
                  )}
                  {md ? (
                    <MarkdownRenderer
                      markdown={md}
                      structuredBlocks={structuresById[item.id]}
                      compact
                      hideImages={hideImages}
                      localMediaMap={localMediaMap}
                      onArchiveImage={(url) => handleArchiveSingleImage(item.id, url)}
                      onRemoveArchivedImage={(normUrl) => handleRemoveSingleImage(item.id, normUrl)}
                      archivingUrls={archivingUrls}
                    />
                  ) : (
                    <ReadingFallback bookmark={item} />
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <>
            {bookmark.summary && (
              <div className="dokeep-summary-quote mb-2 flex items-start gap-2">
                <Sparkles
                  aria-label="AI 摘要"
                  className="mt-0.5 size-3.5 shrink-0 text-[var(--accent-text)]"
                />
                <p>{bookmark.summary}</p>
              </div>
            )}
            {degradedById[bookmark.id] && (
              <div
                data-testid="snapshot-structure-degraded"
                className="mb-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
              >
                {degradedById[bookmark.id]}
              </div>
            )}
            {snapshotsById[bookmark.id] ? (
              <MarkdownRenderer
                markdown={combinedMarkdown}
                structuredBlocks={structuresById[bookmark.id]}
                compact
                hideImages={hideImages}
                localMediaMap={localMediaMap}
                onArchiveImage={(url) => handleArchiveSingleImage(bookmark.id, url)}
                onRemoveArchivedImage={(normUrl) => handleRemoveSingleImage(bookmark.id, normUrl)}
                archivingUrls={archivingUrls}
              />
            ) : (
              <ReadingFallback bookmark={bookmark} />
            )}
          </>
        )}
      </div>
      <SnapshotUpdateModal
        open={Boolean(updateFloor)}
        floors={updateFloors}
        initialFloorId={updateFloor?.id ?? ''}
        hideImages={hideImages}
        returnFocusRef={updateFocusRef}
        onClose={closeUpdate}
        onApplied={closeUpdate}
      />
    </div>
  );
}
