import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useRef } from 'react';
import type { BookmarkRecord, BookmarkSortBy, FolderRecord } from '@/types';
import { BookmarkCard, EmptyBookmarksState } from './BookmarkCard';
import { PendingDeleteCard } from './PendingDeleteCard';

export interface VirtualBookmarkListProps {
  bookmarks: BookmarkRecord[];
  foldersMap: Map<string, FolderRecord>;
  sortBy?: BookmarkSortBy;
  pendingDeleteIds?: Set<string>;
  deleteDelayMs?: number;
  onOpenSnapshot: (bookmarkId: string) => void;
  onToggleRead: (bookmark: BookmarkRecord) => void;
  onToggleStar: (bookmark: BookmarkRecord) => void;
  onOpenExternal?: (bookmark: BookmarkRecord) => void;
  onReclassify: (bookmarkId: string) => void;
  onDelete: (bookmarkId: string) => void;
  onUndoDelete?: (bookmarkId: string) => void;
  onCommitDeleteNow?: (bookmarkId: string) => void;
  onTagClick: (tag: string) => void;
  onOpenOptions: () => void;
}

export function VirtualBookmarkList({
  bookmarks,
  foldersMap,
  sortBy = 'createdAt',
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
}: VirtualBookmarkListProps) {
  const parentRef = useRef<HTMLDivElement>(null);

  const getItemKey = useCallback(
    (index: number) => {
      const item = bookmarks[index];
      if (!item) return index;
      return pendingDeleteIds?.has(item.id) ? `pending:${item.id}` : item.id;
    },
    [bookmarks, pendingDeleteIds],
  );

  const estimateItemSize = useCallback(
    (index: number) => {
      const item = bookmarks[index];
      if (item && pendingDeleteIds?.has(item.id)) return 72;
      return 152;
    },
    [bookmarks, pendingDeleteIds],
  );

  const virtualizer = useVirtualizer({
    count: bookmarks.length,
    getScrollElement: () => parentRef.current,
    getItemKey,
    estimateSize: estimateItemSize,
    overscan: 6,
  });

  if (bookmarks.length === 0) {
    return (
      <div className="p-3">
        <EmptyBookmarksState onOpenOptions={onOpenOptions} />
      </div>
    );
  }

  return (
    <div
      ref={parentRef}
      data-testid="virtual-bookmark-list"
      className="h-full overflow-y-auto px-3 py-2"
    >
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const item = bookmarks[virtualRow.index];
          if (!item) return null;
          const isPendingDelete = Boolean(pendingDeleteIds?.has(item.id));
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
              className="pb-2.5"
            >
              {isPendingDelete ? (
                <PendingDeleteCard
                  title={item.title}
                  durationMs={deleteDelayMs}
                  onUndo={() => onUndoDelete?.(item.id)}
                  onCommitNow={() => onCommitDeleteNow?.(item.id)}
                />
              ) : (
                <BookmarkCard
                  bookmark={item}
                  folder={foldersMap.get(item.folderId)}
                  sortBy={sortBy}
                  onOpenSnapshot={onOpenSnapshot}
                  onToggleRead={onToggleRead}
                  onToggleStar={onToggleStar}
                  onOpenExternal={onOpenExternal}
                  onReclassify={onReclassify}
                  onDelete={onDelete}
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
