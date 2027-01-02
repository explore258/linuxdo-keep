import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useMemo, useRef } from 'react';
import type { BookmarkRecord, BookmarkSortBy, FolderRecord, SortOrder } from '@/types';
import { groupBookmarksByTopic, type TopicBookmarkGroup } from '@/ui/lib/topic-grouping';
import { BookmarkCard, EmptyBookmarksState } from './BookmarkCard';
import { PendingDeleteCard } from './PendingDeleteCard';

export interface SearchMatchDisplayInfo {
  fieldLabel?: string;
  snippet?: string;
}

export interface VirtualBookmarkListProps {
  bookmarks: BookmarkRecord[];
  /** 可选：已按原帖聚合好的列表；不传时按 bookmarks 单条平铺渲染 */
  groups?: TopicBookmarkGroup[];
  foldersMap: Map<string, FolderRecord>;
  selectedId?: string | null;
  sortBy?: BookmarkSortBy;
  sortOrder?: SortOrder;
  /** 搜索命中的高亮关键词列表，透传给 BookmarkCard */
  searchHighlightTerms?: string[];
  /** 按 bookmarkId 索引的命中来源标签与摘录，透传给 BookmarkCard */
  matchInfoById?: Map<string, SearchMatchDisplayInfo>;
  pendingDeleteKeys?: Set<string>;
  /** 兼容旧调用方的单条挂起集合 */
  pendingDeleteIds?: Set<string>;
  deleteDelayMs?: number;
  onOpenSnapshot: (bookmarkId: string) => void;
  onToggleRead: (bookmark: BookmarkRecord, group?: TopicBookmarkGroup) => void;
  onToggleStar: (bookmark: BookmarkRecord, group?: TopicBookmarkGroup) => void;
  onOpenExternal?: (bookmark: BookmarkRecord, group?: TopicBookmarkGroup) => void;
  onReclassify: (bookmarkId: string, group?: TopicBookmarkGroup) => void;
  onDelete: (keyOrBookmarkId: string, group?: TopicBookmarkGroup) => void;
  onUndoDelete?: (keyOrBookmarkId: string) => void;
  onCommitDeleteNow?: (keyOrBookmarkId: string) => void;
  onTagClick: (tag: string) => void;
  onOpenOptions: () => void;
  onOpenOnboarding?: () => void;
  hasActiveFilter?: boolean;
}

export function VirtualBookmarkList({
  bookmarks,
  groups,
  foldersMap,
  selectedId,
  sortBy = 'createdAt',
  sortOrder = 'desc',
  searchHighlightTerms,
  matchInfoById,
  pendingDeleteKeys,
  pendingDeleteIds,
  deleteDelayMs = 3000,
  onOpenSnapshot,
  onToggleRead,
  onToggleStar,
  onOpenExternal,
  onReclassify,
  onDelete,
  onUndoDelete,
  onCommitDeleteNow,
  onTagClick,
  onOpenOptions,
  onOpenOnboarding,
  hasActiveFilter = false,
}: VirtualBookmarkListProps) {
  const parentRef = useRef<HTMLDivElement>(null);

  const effectiveGroups = useMemo(
    () =>
      groups ??
      groupBookmarksByTopic(bookmarks, {
        groupByTopic: false,
        sortBy,
        sortOrder,
      }),
    [groups, bookmarks, sortBy, sortOrder],
  );

  const isRowPending = useCallback(
    (group: TopicBookmarkGroup) =>
      Boolean(pendingDeleteKeys?.has(group.key) || pendingDeleteIds?.has(group.primary.id)),
    [pendingDeleteKeys, pendingDeleteIds],
  );

  const getItemKey = useCallback(
    (index: number) => {
      const group = effectiveGroups[index];
      if (!group) return index;
      return isRowPending(group) ? `pending:${group.key}` : group.key;
    },
    [effectiveGroups, isRowPending],
  );

  const resolveGroupMatchInfo = useCallback(
    (group: TopicBookmarkGroup): SearchMatchDisplayInfo | undefined => {
      if (!matchInfoById) return undefined;
      const direct = matchInfoById.get(group.primary.id);
      if (direct) return direct;
      for (const item of group.items) {
        const found = matchInfoById.get(item.id);
        if (found) return found;
      }
      return undefined;
    },
    [matchInfoById],
  );

  const estimateItemSize = useCallback(
    (index: number) => {
      const group = effectiveGroups[index];
      if (!group) return 105;
      if (isRowPending(group)) return 72;
      if (resolveGroupMatchInfo(group)?.snippet) return 126;
      return 105;
    },
    [effectiveGroups, isRowPending, resolveGroupMatchInfo],
  );

  const virtualizer = useVirtualizer({
    count: effectiveGroups.length,
    getScrollElement: () => parentRef.current,
    getItemKey,
    estimateSize: estimateItemSize,
    overscan: 6,
  });

  if (effectiveGroups.length === 0) {
    return (
      <div className="p-3">
        <EmptyBookmarksState
          onOpenOptions={onOpenOptions}
          onOpenOnboarding={onOpenOnboarding}
          hasActiveFilter={hasActiveFilter}
        />
      </div>
    );
  }

  return (
    <div
      ref={parentRef}
      data-testid="virtual-bookmark-list"
      className="h-full overflow-y-auto px-2 py-1"
    >
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const group = effectiveGroups[virtualRow.index];
          if (!group) return null;
          const item = group.primary;
          const isPendingDelete = isRowPending(group);
          const pendingKey = pendingDeleteKeys?.has(group.key) ? group.key : item.id;
          const matchInfo = isPendingDelete ? undefined : resolveGroupMatchInfo(group);

          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start}px)`,
              }}
              className="pb-1"
            >
              {isPendingDelete ? (
                <PendingDeleteCard
                  title={item.title}
                  count={group.items.length}
                  durationMs={deleteDelayMs}
                  onUndo={() => onUndoDelete?.(pendingKey)}
                  onCommitNow={() => onCommitDeleteNow?.(pendingKey)}
                />
              ) : (
                <BookmarkCard
                  bookmark={item}
                  group={group}
                  folder={foldersMap.get(item.folderId)}
                  selected={Boolean(selectedId && group.items.some((b) => b.id === selectedId))}
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  highlightTerms={searchHighlightTerms}
                  matchSnippet={matchInfo?.snippet}
                  matchFieldLabel={matchInfo?.fieldLabel}
                  onOpenSnapshot={onOpenSnapshot}
                  onToggleRead={(b) => onToggleRead(b, group)}
                  onToggleStar={(b) => onToggleStar(b, group)}
                  onOpenExternal={(b) => onOpenExternal?.(b, group)}
                  onReclassify={(id) => onReclassify(id, group)}
                  onDelete={(id) => onDelete(id, group)}
                  onTagClick={onTagClick}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
