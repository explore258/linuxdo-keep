import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  FileText,
  Layers,
  Link2,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type { BookmarkRecord, BookmarkSortBy, FolderRecord, SortOrder } from '@/types';
import { Badge, Button, EmptyState, FolderChip } from '@/ui/components/ui/primitives';
import { formatGroupFloorsBrief, type TopicBookmarkGroup } from '@/ui/lib/topic-grouping';
import {
  CONTENT_TYPE_LABELS,
  cn,
  formatBookmarkSource,
  formatBookmarkSourcesSummary,
  formatBytes,
  formatRelativeTime,
  validImportTimestamp,
} from '@/ui/lib/utils';

export interface BookmarkCardProps {
  bookmark: BookmarkRecord;
  /** 可选：同帖多楼层聚合信息（传入且 isMultiPost 为真时以合并卡片形态展示） */
  group?: TopicBookmarkGroup;
  folder?: FolderRecord;
  sortBy?: BookmarkSortBy;
  sortOrder?: SortOrder;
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
  sortBy = 'createdAt',
  sortOrder = 'desc',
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
  const effectiveLinks = group ? group.mergedExtractedLinks : bookmark.extractedLinks;
  const effectiveHasSnapshot = group ? group.hasSnapshot : bookmark.hasSnapshot;
  const effectiveSnapshotBytes = group ? group.totalSnapshotBytes : bookmark.snapshotSizeBytes;
  const effectiveCreatedAt = group ? group.latestCreatedAt : bookmark.createdAt;
  const effectiveUpdatedAt = group ? group.latestUpdatedAt : bookmark.updatedAt;
  const effectiveImportedAt = group
    ? sortBy === 'importedAt' && sortOrder === 'asc'
      ? group.earliestImportedAt
      : group.latestImportedAt
    : validImportTimestamp(bookmark.importedAt);
  const effectivePostCreatedAt = group ? group.earliestPostCreatedAt : bookmark.postCreatedAt;
  const sourceLabel = group
    ? formatBookmarkSourcesSummary(group.items)
    : formatBookmarkSource(bookmark.source);
  const hasReview = group ? group.hasReview : bookmark.aiStatus === 'review';
  const reviewItem = group
    ? group.items.find((i) => i.aiStatus === 'review' && i.aiSuggestion)
    : bookmark.aiStatus === 'review' && bookmark.aiSuggestion
      ? bookmark
      : undefined;
  const hasDeletedAlive = group ? group.hasDeletedAlive : bookmark.aliveStatus === 'deleted';
  const hasForbiddenAlive = group ? group.hasForbiddenAlive : bookmark.aliveStatus === 'forbidden';
  const visibleTags = effectiveTags.slice(0, 3);
  const hiddenTagCount = Math.max(0, effectiveTags.length - visibleTags.length);
  const fallbackDiscourseTags =
    effectiveTags.length === 0 ? effectiveDiscourseTags.slice(0, 3) : [];
  const floorsBrief = group && isMultiPost ? formatGroupFloorsBrief(group.items) : '';

  return (
    <article
      data-testid="bookmark-card"
      data-bookmark-id={bookmark.id}
      className={cn(
        'group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 transition-colors duration-120 ease-out hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
        isRead && 'opacity-75',
      )}
    >
      {/* 顶栏：标题 + 楼层 + 外链 */}
      <div className="flex items-start justify-between gap-2">
        <a
          href={bookmark.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => onOpenExternal?.(bookmark)}
          className={cn(
            'line-clamp-2 text-[13.5px] font-semibold leading-snug transition-colors duration-120 hover:text-[var(--accent-text)]',
            isRead ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]',
          )}
        >
          {bookmark.title}
        </a>
        <div className="flex shrink-0 items-center gap-0.5">
          {isMultiPost && group ? (
            <span
              data-testid="card-group-floor-badge"
              title={`已合并同帖 ${group.items.length} 个楼层：${floorsBrief}`}
              className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]"
            >
              <Layers className="h-3 w-3" />
              {group.items.length}楼
            </span>
          ) : (
            bookmark.postNumber > 1 && <Badge tone="indigo">#{bookmark.postNumber}楼</Badge>
          )}
          {onToggleStar && (
            <button
              type="button"
              data-testid="card-star-btn"
              data-starred={isStarred ? 'true' : 'false'}
              aria-label={isStarred ? '取消星标' : '加星标'}
              title={isStarred ? '取消星标' : '加入星标精选'}
              onClick={() => onToggleStar(bookmark)}
              className={cn(
                'rounded-lg p-1 transition-all duration-120 cursor-pointer',
                isStarred
                  ? 'text-amber-500 hover:bg-amber-500/10'
                  : 'text-[var(--text-muted)] opacity-0 hover:bg-white/[0.06] hover:text-amber-500 group-hover:opacity-100 group-focus-within:opacity-100',
              )}
            >
              <Star className={cn('h-3.5 w-3.5', isStarred && 'fill-amber-400 text-amber-500')} />
            </button>
          )}
          <a
            href={bookmark.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="打开原帖"
            onClick={() => onOpenExternal?.(bookmark)}
            className="rounded-lg p-1 text-[var(--text-muted)] opacity-60 transition-all duration-120 hover:bg-slate-100 hover:text-[var(--text-primary)] hover:opacity-100 dark:hover:bg-white/[0.06]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* 多楼层聚合概览条 */}
      {isMultiPost && floorsBrief && (
        <div
          data-testid="card-group-floors-brief"
          className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--accent-text)] opacity-85"
        >
          <span className="truncate">已收楼层：{floorsBrief}</span>
        </div>
      )}

      {/* 列表预览优先展示已采纳摘要 */}
      {(bookmark.summary || bookmark.excerpt || bookmark.legacySummary) && (
        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
          {bookmark.summary || bookmark.excerpt || bookmark.legacySummary}
        </p>
      )}

      {/* AI 错误或待审核提示 */}
      {hasReview && reviewItem?.aiSuggestion && (
        <div className="mt-2 flex items-center justify-between rounded-lg bg-amber-50/90 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          <span className="truncate">
            AI 建议归入「{reviewItem.aiSuggestion.folderName}」
            {reviewItem.aiSuggestion.isNewFolder ? '（新分类）' : ''} · 置信度{' '}
            {Math.round(reviewItem.aiSuggestion.confidence * 100)}%
          </span>
        </div>
      )}

      {bookmark.aiStatus === 'failed' && bookmark.aiError && (
        <div className="mt-2 rounded-lg bg-rose-50 px-2 py-1 text-[11px] text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
          AI 分类失败：{bookmark.aiError}
        </div>
      )}

      {/* 分类胶囊 + 属性徽章 + 标签胶囊 */}
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <FolderChip
          folderId={folder?.id ?? bookmark.folderId}
          icon={folder?.icon}
          name={folder?.name ?? '待整理'}
        />

        {bookmark.contentType !== 'other' && (
          <Badge tone="neutral">{CONTENT_TYPE_LABELS[bookmark.contentType]}</Badge>
        )}

        {bookmark.timeliness === 'time-sensitive' && (
          <Badge tone="amber">
            <Clock className="h-3 w-3" />
            限时
          </Badge>
        )}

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

        {visibleTags.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => onTagClick?.(tag)}
            className="rounded-[var(--radius-chip)] bg-[var(--bg-muted)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors duration-120 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] cursor-pointer"
          >
            #{tag}
          </button>
        ))}

        {hiddenTagCount > 0 && (
          <span className="rounded-[6px] px-1 py-0.5 text-[10px] text-[var(--text-muted)]">
            +{hiddenTagCount}
          </span>
        )}

        {fallbackDiscourseTags.map((tag) => (
          <button
            key={`orig-${tag}`}
            type="button"
            data-testid="discourse-fallback-tag"
            title="原帖标签（尚未打个人标签时的辅助显示，点击筛选）"
            onClick={() => onTagClick?.(tag)}
            className="rounded-[6px] border border-dashed border-[var(--border-strong)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] transition-colors duration-120 hover:border-[var(--accent)] hover:text-[var(--accent-text)] cursor-pointer"
          >
            #{tag}
          </button>
        ))}
      </div>

      {/* 提取的核心外链 */}
      {effectiveLinks.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {effectiveLinks.slice(0, 3).map((link) => (
            <a
              key={link.url}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-md border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300 dark:hover:text-teal-300"
            >
              <Link2 className="h-3 w-3 shrink-0" />
              <span className="truncate">{link.label}</span>
            </a>
          ))}
        </div>
      )}

      {/* 底栏：元信息 + 快捷操作 */}
      <div className="mt-2.5 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-muted)]">
        <div className="flex items-center gap-2 truncate">
          <span>@{bookmark.author}</span>
          {bookmark.discourseCategory && (
            <span className="truncate">{bookmark.discourseCategory}</span>
          )}
          <span
            data-testid="card-source"
            className="shrink-0 rounded-[5px] border border-[var(--border-subtle)] px-1 py-0.2 text-[10px]"
          >
            {sourceLabel}
          </span>
          <span
            data-testid="card-time"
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
        </div>

        <div className="flex shrink-0 items-center gap-0.5 opacity-65 transition-opacity duration-120 group-hover:opacity-100 group-focus-within:opacity-100">
          {effectiveHasSnapshot && (
            <Button
              variant="ghost"
              size="xs"
              aria-label="查看离线快照"
              onClick={() => onOpenSnapshot(bookmark.id)}
              title={
                isMultiPost && group
                  ? `连读本帖 ${group.items.length} 个楼层离线快照 (${formatBytes(effectiveSnapshotBytes)})`
                  : `离线 Markdown 快照 (${formatBytes(effectiveSnapshotBytes)})`
              }
            >
              <FileText className="h-3.5 w-3.5" />
              <span>{isMultiPost ? '连读' : '快照'}</span>
            </Button>
          )}

          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label={isRead ? '标记为未读' : '标记为已读'}
            onClick={() => onToggleRead(bookmark)}
            title={isRead ? '已读（点击切回未读）' : '标记已读'}
          >
            {isRead ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Circle className="h-3.5 w-3.5" />
            )}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label="重新 AI 分类"
            onClick={() => onReclassify(bookmark.id)}
            title="重新触发 AI 分类"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 hover:text-[var(--danger-text)]"
            aria-label="删除收藏"
            onClick={() => onDelete(bookmark.id)}
            title="移入回收站"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </article>
  );
}

export function EmptyBookmarksState({ onOpenOptions }: { onOpenOptions: () => void }) {
  return (
    <EmptyState
      compact
      className="rounded-xl border border-dashed border-[var(--border-strong)]"
      icon={<BookOpen className="h-5 w-5" />}
      title="当前视图还没有收藏"
      description="打开任意 Linux.do 帖子，点击楼层旁的「☆ 收藏」即可零延迟入库并自动保存离线快照。"
      action={
        <Button variant="primary" size="sm" onClick={onOpenOptions}>
          去设置大模型 / 导入旧书签
        </Button>
      }
    />
  );
}
