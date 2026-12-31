import {
  AlertTriangle,
  ExternalLink,
  Layers,
  RefreshCw,
  Sparkles,
  Star,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BookmarkRecord } from '@/types';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import { LegacySummary, ReadingFallback } from '@/ui/components/ReadingFallback';
import { Badge, Button, SnapshotSkeleton } from '@/ui/components/ui/primitives';
import { buildFloorLabel } from '@/ui/lib/topic-grouping';
import {
  cn,
  formatBookmarkSource,
  formatRelativeTime,
  formatShortDate,
  hasNativeSource,
  validImportTimestamp,
} from '@/ui/lib/utils';

export interface MultiFloorReaderProps {
  items: BookmarkRecord[];
  primaryId: string;
  primarySummary?: string;
  snapshotsById: Record<string, string>;
  loading: boolean;
  hideImages: boolean;
  isTrashView: boolean;
  matchedIds?: Set<string>;
  onToggleFloorStar: (floor: BookmarkRecord) => Promise<void>;
  onDeleteFloor: (floor: BookmarkRecord) => Promise<void>;
  onApproveFloorSuggestion: (floor: BookmarkRecord) => Promise<void>;
  onReclassifyFloor: (floorId: string) => Promise<void>;
  onSaveFloorNote: (floorId: string, note: string) => Promise<void>;
  onOpenFloorOriginal: (floor: BookmarkRecord) => void;
  onJumpFloor: (floorId: string) => void;
  onOpenRecovery?: () => void;
}

/** 大屏阅读区同帖多楼层纵向连读组件（含吸顶楼层锚点导航、单楼独立星标/批注/移除） */
export function MultiFloorReader({
  items,
  primaryId,
  primarySummary,
  snapshotsById,
  loading,
  hideImages,
  isTrashView,
  matchedIds,
  onToggleFloorStar,
  onDeleteFloor,
  onApproveFloorSuggestion,
  onReclassifyFloor,
  onSaveFloorNote,
  onOpenFloorOriginal,
  onJumpFloor,
  onOpenRecovery,
}: MultiFloorReaderProps) {
  const [expandedNotes, setExpandedNotes] = useState<Set<string>>(() => new Set());
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
  const dirtyNoteIdsRef = useRef<Set<string>>(new Set());
  const noteDraftsRef = useRef<Record<string, string>>({});
  const noteTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const onSaveFloorNoteRef = useRef(onSaveFloorNote);
  onSaveFloorNoteRef.current = onSaveFloorNote;

  // 同步外部数据库更新的楼层批注（不覆盖正在编辑的草稿）
  useEffect(() => {
    setNoteDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const item of items) {
        if (item.id === primaryId) continue;
        next[item.id] = dirtyNoteIdsRef.current.has(item.id)
          ? (prev[item.id] ?? item.note ?? '')
          : (item.note ?? '');
      }
      noteDraftsRef.current = next;
      return next;
    });
  }, [items, primaryId]);

  const flushFloorNote = useCallback(async (floorId: string, value: string) => {
    const existingTimer = noteTimersRef.current.get(floorId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      noteTimersRef.current.delete(floorId);
    }
    dirtyNoteIdsRef.current.delete(floorId);
    setSavingNoteId(floorId);
    try {
      await onSaveFloorNoteRef.current(floorId, value);
    } finally {
      setSavingNoteId((curr) => (curr === floorId ? null : curr));
    }
  }, []);

  // 组件卸载前刷盘全部未落盘楼层批注，防切帖/跳转丢稿
  useEffect(() => {
    return () => {
      for (const timer of noteTimersRef.current.values()) {
        clearTimeout(timer);
      }
      noteTimersRef.current.clear();
      for (const floorId of dirtyNoteIdsRef.current) {
        const draft = noteDraftsRef.current[floorId];
        if (draft !== undefined) {
          void onSaveFloorNoteRef.current(floorId, draft);
        }
      }
      dirtyNoteIdsRef.current.clear();
    };
  }, []);

  const toggleNoteOpen = (floor: BookmarkRecord) => {
    setExpandedNotes((prev) => {
      const next = new Set(prev);
      if (next.has(floor.id)) {
        next.delete(floor.id);
      } else {
        next.add(floor.id);
        setNoteDrafts((d) => {
          const updated = { ...d, [floor.id]: d[floor.id] ?? floor.note ?? '' };
          noteDraftsRef.current = updated;
          return updated;
        });
      }
      return next;
    });
  };

  const handleFloorNoteChange = (floor: BookmarkRecord, value: string) => {
    dirtyNoteIdsRef.current.add(floor.id);
    setNoteDrafts((prev) => {
      const next = { ...prev, [floor.id]: value };
      noteDraftsRef.current = next;
      return next;
    });
    const prevTimer = noteTimersRef.current.get(floor.id);
    if (prevTimer) clearTimeout(prevTimer);
    noteTimersRef.current.set(
      floor.id,
      setTimeout(() => {
        noteTimersRef.current.delete(floor.id);
        void flushFloorNote(floor.id, value);
      }, 500),
    );
  };

  const commitFloorNote = async (floor: BookmarkRecord) => {
    const val = noteDraftsRef.current[floor.id] ?? noteDrafts[floor.id] ?? '';
    if (!dirtyNoteIdsRef.current.has(floor.id) && val.trim() === (floor.note ?? '').trim()) return;
    await flushFloorNote(floor.id, val);
  };

  return (
    <div data-testid="multi-floor-reader" className="space-y-6">
      {/* 吸顶楼层快速锚点导航条 */}
      <nav
        data-testid="reader-floor-nav"
        aria-label="同帖收藏楼层导航"
        className="sticky top-0 z-10 -mx-8 flex items-center gap-2 border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-8 py-2 backdrop-blur"
      >
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
          <Layers className="h-3.5 w-3.5 text-[var(--accent-text)]" />
          连读 {items.length} 楼
        </span>
        <div
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
          className="dokeep-no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
        >
          {items.map((floor) => {
            const isMatched = Boolean(matchedIds?.has(floor.id));
            return (
              <button
                key={floor.id}
                type="button"
                data-testid="reader-floor-jump-btn"
                data-floor-id={floor.id}
                onClick={() => onJumpFloor(floor.id)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors duration-120 cursor-pointer',
                  isMatched
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]',
                )}
              >
                <span>{buildFloorLabel(floor.postNumber)}</span>
                <span className="max-w-[84px] truncate opacity-65">@{floor.author}</span>
                {floor.starred && (
                  <Star className="h-2.5 w-2.5 shrink-0 fill-amber-400 text-amber-500" />
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* 纵向连读各收藏楼层区块 */}
      {loading ? (
        <SnapshotSkeleton />
      ) : (
        <div className="space-y-8">
          {items.map((floor, index) => {
            const isPrimary = floor.id === primaryId;
            const floorMd = snapshotsById[floor.id] ?? '';
            const isMatched = Boolean(matchedIds?.has(floor.id));
            const showFloorSummary =
              !isPrimary && Boolean(floor.summary) && floor.summary !== primarySummary;
            const hasSavedNote = Boolean(floor.note?.trim());
            const noteOpen = !isPrimary && (expandedNotes.has(floor.id) || hasSavedNote);

            return (
              <section
                key={floor.id}
                id={`dokeep-floor-${floor.id}`}
                data-testid="reader-floor-section"
                data-floor-id={floor.id}
                data-post-number={floor.postNumber}
                className={cn(
                  'scroll-mt-14 space-y-3',
                  index > 0 && 'border-t border-[var(--border-subtle)] pt-6',
                )}
              >
                {/* 楼层头栏与单楼级操作 */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge tone={floor.postNumber <= 1 ? 'teal' : 'indigo'}>
                      {floor.postNumber <= 1 ? '主楼 #1' : `第 #${floor.postNumber} 楼`}
                    </Badge>
                    <span className="font-medium text-[var(--text-primary)]">@{floor.author}</span>
                    <Badge tone="neutral" data-testid="floor-source">
                      {formatBookmarkSource(floor.source)}
                    </Badge>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {floor.postCreatedAt
                        ? `发于 ${formatShortDate(floor.postCreatedAt)}`
                        : `藏于 ${formatRelativeTime(floor.createdAt)}`}
                    </span>
                    {(() => {
                      const floorImportedAt = validImportTimestamp(floor.importedAt);
                      if (floorImportedAt !== undefined) {
                        return (
                          <span
                            data-testid="floor-imported-at"
                            title={`导入于 ${new Date(floorImportedAt).toLocaleString('zh-CN')}`}
                            className="text-[11px] text-[var(--text-muted)]"
                          >
                            导于 {formatShortDate(floorImportedAt)}
                          </span>
                        );
                      }
                      if (hasNativeSource(floor.source)) {
                        return (
                          <span
                            data-testid="floor-imported-at"
                            className="text-[11px] text-[var(--text-muted)]"
                          >
                            导入时间：未知
                          </span>
                        );
                      }
                      return null;
                    })()}
                    {isMatched && <Badge tone="teal">命中搜索</Badge>}
                    {floor.aliveStatus === 'deleted' && (
                      <Badge tone="rose">
                        <AlertTriangle className="h-3 w-3" />
                        404
                      </Badge>
                    )}
                  </div>

                  {!isTrashView && (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        data-testid="floor-star-btn"
                        data-starred={floor.starred ? 'true' : 'false'}
                        aria-label={
                          floor.starred
                            ? `取消 ${buildFloorLabel(floor.postNumber)} 星标`
                            : `给 ${buildFloorLabel(floor.postNumber)} 加星标`
                        }
                        title={floor.starred ? '取消本楼星标' : '给本楼单独加星标'}
                        onClick={() => void onToggleFloorStar(floor)}
                        className={cn(
                          'rounded-md p-1 transition-colors duration-120 cursor-pointer',
                          floor.starred
                            ? 'text-amber-500 hover:bg-amber-500/12'
                            : 'text-[var(--text-muted)] hover:bg-slate-200/60 hover:text-amber-500 dark:hover:bg-white/[0.06]',
                        )}
                      >
                        <Star
                          className={cn(
                            'h-3.5 w-3.5',
                            floor.starred && 'fill-amber-400 text-amber-500',
                          )}
                        />
                      </button>

                      {!isPrimary && (
                        <button
                          type="button"
                          data-testid="floor-note-btn"
                          aria-label={`编辑 ${buildFloorLabel(floor.postNumber)} 批注`}
                          title="本楼单独批注"
                          onClick={() => toggleNoteOpen(floor)}
                          className={cn(
                            'rounded-md p-1 transition-colors duration-120 cursor-pointer',
                            hasSavedNote || noteOpen
                              ? 'text-[var(--accent-text)] hover:bg-[var(--accent-soft)]'
                              : 'text-[var(--text-muted)] hover:bg-slate-200/60 hover:text-[var(--text-primary)] dark:hover:bg-white/[0.06]',
                          )}
                        >
                          <StickyNote className="h-3.5 w-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        aria-label={`重新 AI 分类 ${buildFloorLabel(floor.postNumber)}`}
                        title="重新提炼本楼 AI 摘要与标签"
                        onClick={() => void onReclassifyFloor(floor.id)}
                        className="rounded-md p-1 text-[var(--text-muted)] transition-colors duration-120 hover:bg-slate-200/60 hover:text-[var(--text-primary)] dark:hover:bg-white/[0.06] cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>

                      <a
                        href={floor.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="floor-open-original"
                        aria-label={`打开 ${buildFloorLabel(floor.postNumber)} 原楼链接`}
                        title="打开该楼层原帖位置"
                        onClick={() => onOpenFloorOriginal(floor)}
                        className="rounded-md p-1 text-[var(--text-muted)] transition-colors duration-120 hover:bg-slate-200/60 hover:text-[var(--accent-text)] dark:hover:bg-white/[0.06]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>

                      <button
                        type="button"
                        data-testid="floor-delete-btn"
                        aria-label={`仅移出 ${buildFloorLabel(floor.postNumber)}`}
                        title="仅将此楼层移入回收站（保留本帖其他收藏楼层）"
                        onClick={() => void onDeleteFloor(floor)}
                        className="rounded-md p-1 text-[var(--text-muted)] transition-colors duration-120 hover:bg-rose-500/12 hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* 非主代表楼层的待审核建议 */}
                {!isPrimary && floor.aiStatus === 'review' && floor.aiSuggestion && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:bg-amber-500/15 dark:text-amber-200">
                    <span>
                      AI 建议归入「{floor.aiSuggestion.folderName}」· 置信度{' '}
                      {Math.round(floor.aiSuggestion.confidence * 100)}%
                      {floor.aiSuggestion.summary &&
                        floor.aiSuggestion.summary !== floor.summary && (
                          <span className="mt-1 block">
                            待审核摘要 · {floor.aiSuggestion.summary}
                          </span>
                        )}
                    </span>
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => void onApproveFloorSuggestion(floor)}
                    >
                      采纳建议
                    </Button>
                  </div>
                )}

                {/* 非主代表楼层的独立 AI 摘要要点（摘要标题禁止折成竖排） */}
                {showFloorSummary && (
                  <div className="flex items-start gap-2 rounded-lg border-l-2 border-[var(--accent)] bg-[var(--bg-control)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <strong className="shrink-0 whitespace-nowrap font-semibold text-[var(--accent-text)]">
                      AI 摘要
                    </strong>
                    <span className="min-w-0 flex-1 break-words leading-relaxed">
                      {floor.summary}
                    </span>
                  </div>
                )}

                {!isPrimary && <LegacySummary bookmark={floor} />}

                {/* 非主代表楼层的单楼批注编辑器 */}
                {noteOpen && (
                  <div className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-control)] p-2.5">
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)]">
                        <StickyNote className="h-3 w-3 text-[var(--accent-text)]" />
                        {buildFloorLabel(floor.postNumber)} 批注
                      </span>
                      {savingNoteId === floor.id && <span>保存中…</span>}
                    </div>
                    <textarea
                      data-testid="floor-note-input"
                      aria-label={`${buildFloorLabel(floor.postNumber)} 个人批注`}
                      rows={2}
                      value={noteDrafts[floor.id] ?? floor.note ?? ''}
                      onChange={(e) => handleFloorNoteChange(floor, e.target.value)}
                      onBlur={() => void commitFloorNote(floor)}
                      placeholder="记录该楼层的关键点或实操备忘…"
                      className="w-full resize-y rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                )}

                {/* 该楼层离线正文快照（按楼层隔离标题 ID 前缀） */}
                {floorMd ? (
                  <MarkdownRenderer
                    markdown={floorMd}
                    hideImages={hideImages}
                    idPrefix={`floor-${floor.id}`}
                  />
                ) : (
                  <ReadingFallback bookmark={floor} onOpenRecovery={onOpenRecovery} />
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
