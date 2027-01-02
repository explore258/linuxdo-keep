import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Circle,
  ExternalLink,
  Image as ImageIcon,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type { BookmarkRecord, BookmarkSortBy, FolderRecord, SortOrder } from '@/types';
import { CardTags } from '@/ui/components/CardTags';
import { HighlightText } from '@/ui/components/HighlightText';
import { Badge, Button, EmptyState } from '@/ui/components/ui/primitives';
import { formatGroupFloorsBrief, type TopicBookmarkGroup } from '@/ui/lib/topic-grouping';
import { cn, formatRelativeTime, validImportTimestamp } from '@/ui/lib/utils';

export interface BookmarkCardProps {
  bookmark: BookmarkRecord;
  /** 可选：同帖多楼层聚合信息（传入且 isMultiPost 为真时以合并卡片形态展示） */
  group?: TopicBookmarkGroup;
  folder?: FolderRecord;
  selected?: boolean;
  sortBy?: BookmarkSortBy;
  sortOrder?: SortOrder;
  /** 搜索命中的高亮关键词列表 */
  highlightTerms?: string[];
  /** 搜索命中的上下文摘录（如批注/正文/链接摘录） */
  matchSnippet?: string;
  /** 搜索命中来源标签（如「批注命中」「正文命中」） */
  matchFieldLabel?: string;
  onOpenSnapshot: (bookmarkId: string) => void;
  onToggleRead: (bookmark: BookmarkRecord) => void;
  onToggleStar?: (bookmark: BookmarkRecord) => void;
  onOpenExternal?: (bookmark: BookmarkRecord) => void;
  onReclassify: (bookmarkId: string) => void;
  onDelete: (bookmarkId: string) => void;
  onTagClick?: (tag: string) => void;
}

export function BookmarkCard({
  bookmark,
  group,
  folder,
  selected = false,
  sortBy = 'createdAt',
  sortOrder = 'desc',
  highlightTerms,
  matchSnippet,
  matchFieldLabel,
  onOpenSnapshot,
  onToggleRead,
  onToggleStar,
  onOpenExternal,
  onReclassify,
  onDelete,
  onTagClick,
}: BookmarkCardProps) {
  const isMultiPost = Boolean(group?.isMultiPost);
  const isRead = group ? !group.hasUnread : bookmark.readStatus === 'read';
  const isStarred = group ? group.hasStarred : Boolean(bookmark.starred);
  const effectiveTags = group ? group.mergedTags : bookmark.tags;
  const effectiveDiscourseTags = group ? group.mergedDiscourseTags : bookmark.discourseTags;
  const effectiveCreatedAt = group ? group.latestCreatedAt : bookmark.createdAt;
  const effectiveUpdatedAt = group ? group.latestUpdatedAt : bookmark.updatedAt;
  const effectiveImportedAt = group
    ? sortBy === 'importedAt' && sortOrder === 'asc'
      ? group.earliestImportedAt
      : group.latestImportedAt
    : validImportTimestamp(bookmark.importedAt);
  const effectivePostCreatedAt = group ? group.earliestPostCreatedAt : bookmark.postCreatedAt;
  const hasReview = group ? group.hasReview : bookmark.aiStatus === 'review';
  const reviewItem = group
    ? group.items.find((i) => i.aiStatus === 'review' && i.aiSuggestion)
    : bookmark.aiStatus === 'review' && bookmark.aiSuggestion
      ? bookmark
      : undefined;
  const hasDeletedAlive = group ? group.hasDeletedAlive : bookmark.aliveStatus === 'deleted';
  const hasForbiddenAlive = group ? group.hasForbiddenAlive : bookmark.aliveStatus === 'forbidden';
  const fallbackTags = effectiveTags.length === 0;
  const tags = fallbackTags ? effectiveDiscourseTags : effectiveTags;
  const floorsBrief = group && isMultiPost ? formatGroupFloorsBrief(group.items) : '';
  const previewSummary = bookmark.summary || bookmark.excerpt || bookmark.legacySummary;
  const hasHighlightTerms = Boolean(highlightTerms && highlightTerms.length > 0);

  return (
    <article
      data-testid="bookmark-card"
      data-bookmark-id={bookmark.id}
      data-read-status={isRead ? 'read' : 'unread'}
      data-selected={selected ? 'true' : 'false'}
      className="dokeep-list-card group px-2.5 py-2"
    >
      <button
        type="button"
        onClick={() => onOpenSnapshot(bookmark.id)}
        title="查看离线快照"
        aria-label={`查看离线快照：${bookmark.title}`}
        aria-current={selected ? 'true' : undefined}
        className="dokeep-card-title dokeep-card-gutter dokeep-card-open block w-full cursor-pointer text-left text-[14px] font-semibold leading-snug"
      >
        {!isRead && (
          <>
            <span aria-hidden="true" data-testid="card-unread-dot" className="dokeep-card-unread" />
            <span className="sr-only">未读：</span>
          </>
        )}
        <span className="line-clamp-2 wrap-anywhere">
          {hasHighlightTerms ? (
            <HighlightText text={bookmark.title} terms={highlightTerms} />
          ) : (
            bookmark.title
          )}
        </span>
      </button>

      {/* 列表预览优先展示已采纳摘要 */}
      {previewSummary && (
        <p className="dokeep-card-gutter mt-1 line-clamp-2 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
          {hasHighlightTerms ? (
            <HighlightText text={previewSummary} terms={highlightTerms} />
          ) : (
            previewSummary
          )}
        </p>
      )}

      {/* 搜索命中上下文摘录条（批注 / 正文 / 链接等） */}
      {matchSnippet && (
        <div
          data-testid="card-search-snippet"
          className="dokeep-card-gutter mt-1 flex items-baseline gap-1.5 text-[11px] leading-[1.4] text-[var(--text-muted)]"
        >
          {matchFieldLabel && (
            <span className="shrink-0 rounded-[4px] bg-[var(--accent-soft)] px-1 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-text)]">
              {matchFieldLabel}
            </span>
          )}
          <span className="min-w-0 truncate">
            {hasHighlightTerms ? (
              <HighlightText text={matchSnippet} terms={highlightTerms} />
            ) : (
              matchSnippet
            )}
          </span>
        </div>
      )}

      {/* AI 错误或待审核提示 */}
      {hasReview && reviewItem?.aiSuggestion && (
        <div className="mt-2 flex items-center justify-between rounded-lg bg-[var(--warning-soft)] px-2 py-1 text-[11px] text-[var(--warning-text)]">
          <span className="truncate">
            AI 建议归入「{reviewItem.aiSuggestion.folderName}」
            {reviewItem.aiSuggestion.isNewFolder ? '（新分类）' : ''} · 置信度{' '}
            {Math.round(reviewItem.aiSuggestion.confidence * 100)}%
          </span>
        </div>
      )}

      {bookmark.aiStatus === 'failed' && bookmark.aiError && (
        <div className="mt-2 rounded-lg bg-[var(--danger-soft)] px-2 py-1 text-[11px] text-[var(--danger-text)]">
          AI 分类失败：{bookmark.aiError}
        </div>
      )}

      {(bookmark.aiStatus === 'pending' ||
        bookmark.aiStatus === 'processing' ||
        hasDeletedAlive ||
        hasForbiddenAlive) && (
        <div className="mt-1 flex flex-wrap gap-1">
          {bookmark.aiStatus === 'pending' || bookmark.aiStatus === 'processing' ? (
            <Badge tone="indigo">
              <Sparkles className="h-3 w-3 animate-pulse" />
              AI 分类中
            </Badge>
          ) : null}

          {hasDeletedAlive && (
            <Badge tone="rose">
              <AlertTriangle className="h-3 w-3" />
              404 已删
            </Badge>
          )}

          {hasForbiddenAlive && (
            <Badge tone="amber">
              <AlertTriangle className="h-3 w-3" />
              无权限
            </Badge>
          )}
        </div>
      )}

      <div className="dokeep-card-gutter mt-1 flex min-w-0 items-center justify-between gap-1 text-[11px] text-[var(--text-muted)]">
        <div className="flex min-w-0 flex-1 items-center gap-1 whitespace-nowrap">
          {isMultiPost && group ? (
            <span
              data-testid="card-group-floor-badge"
              title={`已合并同帖 ${group.items.length} 个楼层：${floorsBrief}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]"
            >
              {group.items.length}楼
            </span>
          ) : (
            bookmark.postNumber > 1 && <Badge tone="indigo">#{bookmark.postNumber}楼</Badge>
          )}
          <span className="dokeep-card-category" title={folder?.name}>
            {folder?.name ?? '待整理'}
          </span>
          {(bookmark.archivedImageCount ?? 0) > 0 && (
            <span
              data-testid="card-archived-image-badge"
              title={`已离线留存 ${bookmark.archivedImageCount} 张图片`}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-[5px] bg-emerald-500/10 px-1 py-0.5 text-[10px] font-medium leading-none text-emerald-700 dark:text-emerald-300"
            >
              <ImageIcon className="h-2.5 w-2.5" />
              {bookmark.archivedImageCount}
            </span>
          )}
          <CardTags
            tags={tags}
            fallbackTestId={fallbackTags ? 'discourse-fallback-tag' : undefined}
            onTagClick={onTagClick}
          />
        </div>
        <div className="dokeep-card-end">
          <span className="dokeep-card-idle">
            {isStarred && (
              <Star
                aria-label="已加星标"
                className="size-3.5 shrink-0 fill-amber-400 text-[var(--warning-text)]"
              />
            )}
            <span
              data-testid="card-time"
              className="whitespace-nowrap tabular-nums"
              title={
                sortBy === 'importedAt'
                  ? effectiveImportedAt !== undefined
                    ? `导入于 ${new Date(effectiveImportedAt).toLocaleString('zh-CN')}`
                    : '暂无原生导入时间（插件收藏或旧版数据）'
                  : sortBy === 'postCreatedAt'
                    ? effectivePostCreatedAt
                      ? `发帖于 ${new Date(effectivePostCreatedAt).toLocaleString('zh-CN')}`
                      : '暂未获取原帖发帖时间，回退按收藏时间展示'
                    : sortBy === 'updatedAt'
                      ? `修改于 ${new Date(effectiveUpdatedAt).toLocaleString('zh-CN')}`
                      : effectiveImportedAt !== undefined
                        ? `收藏于 ${new Date(effectiveCreatedAt).toLocaleString('zh-CN')} · 导入于 ${new Date(effectiveImportedAt).toLocaleString('zh-CN')}`
                        : `收藏于 ${new Date(effectiveCreatedAt).toLocaleString('zh-CN')}`
              }
            >
              {sortBy === 'importedAt'
                ? effectiveImportedAt !== undefined
                  ? `导于 ${formatRelativeTime(effectiveImportedAt)}`
                  : '无导入时间'
                : sortBy === 'postCreatedAt'
                  ? effectivePostCreatedAt
                    ? `发于 ${formatRelativeTime(effectivePostCreatedAt)}`
                    : `藏于 ${formatRelativeTime(effectiveCreatedAt)}`
                  : sortBy === 'updatedAt'
                    ? `改于 ${formatRelativeTime(effectiveUpdatedAt)}`
                    : formatRelativeTime(effectiveCreatedAt)}
            </span>
          </span>
          <div className="dokeep-card-actions">
            {onToggleStar && (
              <button
                type="button"
                data-testid="card-star-btn"
                data-starred={isStarred ? 'true' : 'false'}
                aria-label={isStarred ? '取消星标' : '加星标'}
                title={isStarred ? '取消星标' : '加入星标精选'}
                onClick={() => onToggleStar(bookmark)}
                className={cn(
                  'rounded p-1 cursor-pointer',
                  isStarred
                    ? 'text-[var(--warning-text)] hover:bg-[var(--warning-soft)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--warning-text)]',
                )}
              >
                <Star
                  className={cn(
                    'h-3.5 w-3.5',
                    isStarred && 'fill-amber-400 text-[var(--warning-text)]',
                  )}
                />
              </button>
            )}
            <a
              href={bookmark.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="打开原帖"
              onClick={() => onOpenExternal?.(bookmark)}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--accent-text)]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>

            <Button
              variant="ghost"
              size="icon"
              data-testid="card-read-toggle-btn"
              data-read-status={isRead ? 'read' : 'unread'}
              className={cn('size-5', isRead && 'text-[var(--accent-text)]')}
              aria-label={isRead ? '标记为未读' : '标记为已读'}
              onClick={() => onToggleRead(bookmark)}
              title={isRead ? '已读（点击切回未读）' : '标记已读'}
            >
              {isRead ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              ) : (
                <Circle className="h-3.5 w-3.5" />
              )}
            </Button>

            <Button
              variant="ghost"
              size="icon"
              className="size-5"
              aria-label="重新 AI 分类"
              onClick={() => onReclassify(bookmark.id)}
              title="重新触发 AI 分类"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>

            <Button
              variant="ghost"
              size="icon"
              className="size-5 hover:text-[var(--danger-text)]"
              aria-label="删除收藏"
              onClick={() => onDelete(bookmark.id)}
              title="移入回收站"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </article>
  );
}

export function EmptyBookmarksState({
  onOpenOptions,
  onOpenOnboarding,
  hasActiveFilter = false,
}: {
  onOpenOptions: () => void;
  onOpenOnboarding?: () => void;
  hasActiveFilter?: boolean;
}) {
  if (hasActiveFilter) {
    return (
      <EmptyState
        compact
        className="rounded-xl border border-dashed border-[var(--border-strong)]"
        icon={<BookOpen className="h-5 w-5" />}
        title="当前筛选条件下没有匹配的收藏"
        description="试试切换关键词、清空筛选符，或开启「全文检索」搜索离线正文。"
      />
    );
  }
  return (
    <EmptyState
      compact
      className="rounded-xl border border-dashed border-[var(--border-strong)]"
      icon={<BookOpen className="h-5 w-5" />}
      title="开始使用 DoKeep"
      description="在 Linux.do 帖子旁点「☆ 收藏」即可自动留存防删帖快照；快捷键 Alt+K 侧栏 / Alt+Shift+V 大屏。"
      action={
        <div className="flex flex-wrap items-center justify-center gap-2">
          <a
            href="https://linux.do"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="empty-goto-linuxdo-link"
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />去 Linux.do 逛逛
          </a>
          <Button
            variant="primary"
            size="sm"
            data-testid="empty-open-onboarding-btn"
            onClick={onOpenOnboarding ?? onOpenOptions}
          >
            {onOpenOnboarding ? '30 秒引导 / 导入书签' : '去设置大模型 / 导入旧书签'}
          </Button>
        </div>
      }
    />
  );
}
