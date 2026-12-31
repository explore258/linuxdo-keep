import {
  AlertTriangle,
  ChevronDown,
  ExternalLink,
  Layers,
  ListTree,
  MoreHorizontal,
  RefreshCw,
  Sparkles,
  Star,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StructuredBlock } from '@/core/discourse/content-model';
import type { BookmarkRecord } from '@/types';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import { LegacySummary, ReadingFallback } from '@/ui/components/ReadingFallback';
import { AnchoredMenu } from '@/ui/components/ui/AnchoredMenu';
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

export interface FloorTocMenuProps {
  items: BookmarkRecord[];
  matchedIds?: Set<string>;
  onJumpFloor: (floorId: string) => void;
}

/** 紧凑「楼层目录（N）」菜单按钮，可放在阅读器标题元信息区或独立连读组件内复用 */
export function FloorTocMenu({ items, matchedIds, onJumpFloor }: FloorTocMenuProps) {
  const [tocOpen, setTocOpen] = useState(false);
  const tocBtnRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      <button
        ref={tocBtnRef}
        type="button"
        data-testid="reader-floor-toc-btn"
        aria-haspopup="menu"
        aria-expanded={tocOpen}
        onClick={() => setTocOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors duration-120 hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
      >
        <ListTree className="h-3.5 w-3.5 text-[var(--accent-text)]" />
        <span>楼层目录（{items.length}）</span>
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-120',
            tocOpen && 'rotate-180',
          )}
        />
      </button>

      <AnchoredMenu
        open={tocOpen}
        anchorRef={tocBtnRef}
        align="start"
        offset={6}
        closeOnScroll={false}
        testId="reader-floor-toc-menu"
        ariaLabel="楼层目录"
        onClose={() => setTocOpen(false)}
        className="max-h-72 w-56 overflow-y-auto p-1"
      >
        {items.map((floor) => {
          const isMatched = Boolean(matchedIds?.has(floor.id));
          return (
            <button
              key={floor.id}
              type="button"
              role="menuitem"
              data-testid="reader-floor-jump-btn"
              data-floor-id={floor.id}
              onClick={() => {
                setTocOpen(false);
                tocBtnRef.current?.focus({ preventScroll: true });
                onJumpFloor(floor.id);
              }}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors duration-120 cursor-pointer',
                isMatched
                  ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]',
              )}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 tabular-nums">
                  {formatSectionFloorTitle(floor.postNumber)}
                </span>
                <span className="truncate text-[11px] text-[var(--text-muted)]">
                  @{floor.author}
                </span>
              </span>
              {floor.starred && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" />}
            </button>
          );
        })}
      </AnchoredMenu>
    </>
  );
}

export interface MultiFloorReaderProps {
  items: BookmarkRecord[];
  primaryId: string;
  primarySummary?: string;
  snapshotsById: Record<string, string>;
  structuresById?: Record<string, StructuredBlock[]>;
  degradedById?: Record<string, string>;
  loading: boolean;
  hideImages: boolean;
  isTrashView: boolean;
  hideTocButton?: boolean;
  matchedIds?: Set<string>;
  onToggleFloorStar: (floor: BookmarkRecord) => Promise<void>;
  onDeleteFloor: (floor: BookmarkRecord) => Promise<void>;
  onApproveFloorSuggestion: (floor: BookmarkRecord) => Promise<void>;
  onReclassifyFloor: (floorId: string) => Promise<void>;
  onUpdateFloorSnapshot?: (floor: BookmarkRecord) => void;
  onSaveFloorNote: (floorId: string, note: string) => Promise<void>;
  onOpenFloorOriginal: (floor: BookmarkRecord) => void;
  onJumpFloor: (floorId: string) => void;
  onOpenRecovery?: () => void;
}

function formatSectionFloorTitle(postNumber: number): string {
  return postNumber <= 1 ? '主楼' : `#${postNumber}`;
}

/** 大屏阅读区同帖多楼层纵向连读组件（紧凑楼层目录菜单 + 文章小节式楼层头 + 单楼低频动作收纳） */
export function MultiFloorReader({
  items,
  primaryId,
  primarySummary,
  snapshotsById,
  structuresById,
  degradedById,
  loading,
  hideImages,
  isTrashView,
  hideTocButton = false,
  matchedIds,
  onToggleFloorStar,
  onDeleteFloor,
  onApproveFloorSuggestion,
  onReclassifyFloor,
  onUpdateFloorSnapshot,
  onSaveFloorNote,
  onOpenFloorOriginal,
  onJumpFloor,
  onOpenRecovery,
}: MultiFloorReaderProps) {
  const [openMoreFloorId, setOpenMoreFloorId] = useState<string | null>(null);
  const moreBtnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const activeMoreAnchorRef = useRef<HTMLElement | null>(null);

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
      {/* 仅在未外置目录入口时渲染内置紧凑「楼层目录」 */}
      {!hideTocButton && (
        <div className="flex items-center justify-end">
          <FloorTocMenu items={items} matchedIds={matchedIds} onJumpFloor={onJumpFloor} />
        </div>
      )}

      {/* 纵向连读各收藏楼层区块（文章小节风格，正文不套卡片） */}
      {loading ? (
        <SnapshotSkeleton />
      ) : (
        <div className="space-y-9">
          {items.map((floor, index) => {
            const isPrimary = floor.id === primaryId;
            const floorMd = snapshotsById[floor.id] ?? '';
            const isMatched = Boolean(matchedIds?.has(floor.id));
            const showFloorSummary =
              !isPrimary && Boolean(floor.summary) && floor.summary !== primarySummary;
            const hasSavedNote = Boolean(floor.note?.trim());
            const noteOpen = !isPrimary && expandedNotes.has(floor.id);
            const floorLabel = buildFloorLabel(floor.postNumber);
            const floorMoreOpen = openMoreFloorId === floor.id;

            return (
              <section
                key={floor.id}
                id={`dokeep-floor-${floor.id}`}
                data-testid="reader-floor-section"
                data-floor-id={floor.id}
                data-post-number={floor.postNumber}
                className={cn('dokeep-floor-section scroll-mt-14 space-y-4', index > 0 && 'pt-4')}
              >
                {/* 推荐版楼层条：柔和深底细描边 + 轻微青绿渐变 + 主/回楼层标记 + 清晰高对比标题 + 弱化元信息 + 显式更新快照与更多菜单 */}
                <header
                  data-testid="floor-bar"
                  className={cn('dokeep-floor-bar', floor.postNumber > 1 && 'is-reply')}
                >
                  <div className="dokeep-floor-mark" aria-hidden="true">
                    <Layers className="h-[23px] w-[23px]" strokeWidth={1.55} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        data-testid="floor-section-title"
                        className="m-0 text-[17px] font-semibold leading-6 tracking-[0.02em] text-[var(--text-primary)] tabular-nums"
                      >
                        {formatSectionFloorTitle(floor.postNumber)}
                      </h3>
                      {floor.starred && (
                        <Star
                          aria-label="已加星标"
                          className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400"
                        />
                      )}
                      <span className="dokeep-floor-author text-[13px] text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                        @{floor.author}
                      </span>
                      {isMatched && <Badge tone="teal">命中搜索</Badge>}
                      {floor.aliveStatus === 'deleted' && (
                        <Badge tone="rose">
                          <AlertTriangle className="h-3 w-3" />
                          404
                        </Badge>
                      )}
                    </div>
                    <div className="dokeep-floor-meta mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] leading-normal text-[var(--text-muted)]">
                      <span>
                        {floor.postCreatedAt
                          ? `发于 ${formatShortDate(floor.postCreatedAt)}`
                          : `藏于 ${formatRelativeTime(floor.createdAt)}`}
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-[3px] w-[3px] rounded-full bg-current opacity-60"
                      />
                      <span data-testid="floor-source">{formatBookmarkSource(floor.source)}</span>
                      {(() => {
                        const floorImportedAt = validImportTimestamp(floor.importedAt);
                        if (floorImportedAt !== undefined) {
                          return (
                            <>
                              <span
                                aria-hidden="true"
                                className="h-[3px] w-[3px] rounded-full bg-current opacity-60"
                              />
                              <span
                                data-testid="floor-imported-at"
                                title={`导入于 ${new Date(floorImportedAt).toLocaleString('zh-CN')}`}
                              >
                                导于 {formatShortDate(floorImportedAt)}
                              </span>
                            </>
                          );
                        }
                        if (hasNativeSource(floor.source)) {
                          return (
                            <>
                              <span
                                aria-hidden="true"
                                className="h-[3px] w-[3px] rounded-full bg-current opacity-60"
                              />
                              <span data-testid="floor-imported-at">导入时间：未知</span>
                            </>
                          );
                        }
                        return null;
                      })()}
                    </div>
                  </div>

                  {!isTrashView && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {onUpdateFloorSnapshot && (
                        <button
                          type="button"
                          data-testid="floor-update-snapshot-btn"
                          data-floor-id={floor.id}
                          aria-label={`更新 ${floorLabel} 快照`}
                          title="检查并预览该楼层最新正文"
                          onClick={() => onUpdateFloorSnapshot(floor)}
                          className="dokeep-floor-refresh inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-120 cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                          <span className="dokeep-floor-refresh-label">更新快照</span>
                        </button>
                      )}

                      <button
                        ref={(el) => {
                          moreBtnRefs.current.set(floor.id, el);
                        }}
                        type="button"
                        data-testid="floor-more-btn"
                        aria-label={`${floorLabel} 更多操作`}
                        aria-haspopup="menu"
                        aria-expanded={floorMoreOpen}
                        title="更多楼层操作（星标、原楼、批注、AI 重分类、移出）"
                        onClick={() => {
                          activeMoreAnchorRef.current = moreBtnRefs.current.get(floor.id) ?? null;
                          setOpenMoreFloorId((cur) => (cur === floor.id ? null : floor.id));
                        }}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <MoreHorizontal className="h-5 w-5" />
                      </button>

                      <AnchoredMenu
                        open={floorMoreOpen}
                        anchorRef={activeMoreAnchorRef}
                        align="end"
                        offset={6}
                        closeOnScroll={false}
                        testId="floor-more-menu"
                        ariaLabel={`${floorLabel} 更多操作`}
                        onClose={() => setOpenMoreFloorId(null)}
                        className="w-44 p-1"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="floor-star-btn"
                          data-starred={floor.starred ? 'true' : 'false'}
                          onClick={() => {
                            setOpenMoreFloorId(null);
                            void onToggleFloorStar(floor);
                            moreBtnRefs.current.get(floor.id)?.focus();
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                        >
                          <Star
                            className={cn(
                              'h-3.5 w-3.5 shrink-0',
                              floor.starred
                                ? 'fill-amber-400 text-amber-500'
                                : 'text-[var(--text-muted)]',
                            )}
                          />
                          <span>{floor.starred ? '取消本楼星标' : '给本楼加星标'}</span>
                        </button>

                        <a
                          href={floor.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          role="menuitem"
                          data-testid="floor-open-original"
                          onClick={() => {
                            setOpenMoreFloorId(null);
                            onOpenFloorOriginal(floor);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          <span>打开原楼</span>
                        </a>

                        {!isPrimary && (
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="floor-note-btn"
                            onClick={() => {
                              setOpenMoreFloorId(null);
                              toggleNoteOpen(floor);
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                          >
                            <StickyNote className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                            <span>{hasSavedNote ? '编辑本楼批注' : '添加本楼批注'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          role="menuitem"
                          aria-label={`重新 AI 分类 ${floorLabel}`}
                          onClick={() => {
                            setOpenMoreFloorId(null);
                            void onReclassifyFloor(floor.id);
                            moreBtnRefs.current.get(floor.id)?.focus();
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                        >
                          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          <span>重新 AI 分类</span>
                        </button>

                        <hr className="my-1 border-0 border-t border-[var(--border-subtle)]" />

                        <button
                          type="button"
                          role="menuitem"
                          data-testid="floor-delete-btn"
                          onClick={() => {
                            setOpenMoreFloorId(null);
                            void onDeleteFloor(floor);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--danger-text)] hover:bg-[var(--danger-soft)] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5 shrink-0" />
                          <span>仅移出本楼</span>
                        </button>
                      </AnchoredMenu>
                    </div>
                  )}
                </header>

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

                {/* 非主代表楼层的独立 AI 摘要要点 */}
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

                {/* 非主代表楼层的单楼批注（默认折叠，有内容时展示一行轻量预览） */}
                {!isPrimary && !noteOpen && hasSavedNote && (
                  <button
                    type="button"
                    data-testid="floor-note-preview"
                    onClick={() => toggleNoteOpen(floor)}
                    className="flex w-full items-center gap-2 rounded-md border-l-2 border-[var(--accent)]/60 bg-[var(--bg-control)] px-2.5 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                  >
                    <StickyNote className="h-3 w-3 shrink-0 text-[var(--accent-text)]" />
                    <span className="min-w-0 flex-1 truncate">{floor.note}</span>
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">编辑</span>
                  </button>
                )}

                {noteOpen && (
                  <div className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-control)] p-2.5">
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)]">
                        <StickyNote className="h-3 w-3 text-[var(--accent-text)]" />
                        {floorLabel} 批注
                      </span>
                      <div className="flex items-center gap-2">
                        {savingNoteId === floor.id && <span>保存中…</span>}
                        <button
                          type="button"
                          onClick={() => toggleNoteOpen(floor)}
                          className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          收起
                        </button>
                      </div>
                    </div>
                    <textarea
                      data-testid="floor-note-input"
                      aria-label={`${floorLabel} 个人批注`}
                      rows={2}
                      value={noteDrafts[floor.id] ?? floor.note ?? ''}
                      onChange={(e) => handleFloorNoteChange(floor, e.target.value)}
                      onBlur={() => void commitFloorNote(floor)}
                      placeholder="记录该楼层的关键点或实操备忘…"
                      className="w-full resize-y rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                )}

                {/* 该楼层离线正文快照（按楼层隔离标题 ID 前缀与附加结构） */}
                {degradedById?.[floor.id] && (
                  <div
                    data-testid="snapshot-structure-degraded"
                    className="mb-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
                  >
                    {degradedById[floor.id]}
                  </div>
                )}
                {floorMd ? (
                  <MarkdownRenderer
                    markdown={floorMd}
                    structuredBlocks={structuresById?.[floor.id]}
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
