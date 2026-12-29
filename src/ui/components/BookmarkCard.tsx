import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  FileText,
  Link2,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type { BookmarkRecord, BookmarkSortBy, FolderRecord } from '@/types';
import { Badge, Button, EmptyState, FolderChip } from '@/ui/components/ui/primitives';
import { CONTENT_TYPE_LABELS, cn, formatBytes, formatRelativeTime } from '@/ui/lib/utils';

export interface BookmarkCardProps {
  bookmark: BookmarkRecord;
  folder?: FolderRecord;
  sortBy?: BookmarkSortBy;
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
  folder,
  sortBy = 'createdAt',
  onOpenSnapshot,
  onToggleRead,
  onToggleStar,
  onOpenExternal,
  onReclassify,
  onDelete,
  onTagClick,
}: BookmarkCardProps) {
  const isRead = bookmark.readStatus === 'read';
  const isStarred = Boolean(bookmark.starred);
  const visibleTags = bookmark.tags.slice(0, 3);
  const hiddenTagCount = Math.max(0, bookmark.tags.length - visibleTags.length);
  const fallbackDiscourseTags =
    bookmark.tags.length === 0 ? bookmark.discourseTags.slice(0, 3) : [];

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
          {bookmark.postNumber > 1 && <Badge tone="indigo">#{bookmark.postNumber}楼</Badge>}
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

      {/* AI 一句话摘要 */}
      {bookmark.summary && (
        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-muted)]">
          {bookmark.summary}
        </p>
      )}

      {/* AI 错误或待审核提示 */}
      {bookmark.aiStatus === 'review' && bookmark.aiSuggestion && (
        <div className="mt-2 flex items-center justify-between rounded-lg bg-amber-50/90 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          <span className="truncate">
            AI 建议归入「{bookmark.aiSuggestion.folderName}」
            {bookmark.aiSuggestion.isNewFolder ? '（新分类）' : ''} · 置信度{' '}
            {Math.round(bookmark.aiSuggestion.confidence * 100)}%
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

        {bookmark.aliveStatus === 'deleted' && (
          <Badge tone="rose">
            <AlertTriangle className="h-3 w-3" />
            404 已删
          </Badge>
        )}

        {bookmark.aliveStatus === 'forbidden' && (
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
            className="rounded-[6px] bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 transition-colors duration-120 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] dark:bg-white/[0.06] dark:text-slate-300 cursor-pointer"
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
      {bookmark.extractedLinks.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {bookmark.extractedLinks.slice(0, 3).map((link) => (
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
            title={
              sortBy === 'postCreatedAt'
                ? bookmark.postCreatedAt
                  ? `发帖于 ${new Date(bookmark.postCreatedAt).toLocaleString('zh-CN')}`
                  : '暂未获取原帖发帖时间，回退按收藏时间展示'
                : sortBy === 'updatedAt'
                  ? `更新于 ${new Date(bookmark.updatedAt).toLocaleString('zh-CN')}`
                  : `收藏于 ${new Date(bookmark.createdAt).toLocaleString('zh-CN')}`
            }
          >
            {sortBy === 'postCreatedAt'
              ? bookmark.postCreatedAt
                ? `发于 ${formatRelativeTime(bookmark.postCreatedAt)}`
                : `藏于 ${formatRelativeTime(bookmark.createdAt)}`
              : sortBy === 'updatedAt'
                ? `更于 ${formatRelativeTime(bookmark.updatedAt)}`
                : formatRelativeTime(bookmark.createdAt)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 opacity-65 transition-opacity duration-120 group-hover:opacity-100 group-focus-within:opacity-100">
          {bookmark.hasSnapshot && (
            <Button
              variant="ghost"
              size="xs"
              aria-label="查看离线快照"
              onClick={() => onOpenSnapshot(bookmark.id)}
              title={`离线 Markdown 快照 (${formatBytes(bookmark.snapshotSizeBytes)})`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>快照</span>
            </Button>
          )}

          <Button
            variant="ghost"
            size="icon"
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
            aria-label="重新 AI 分类"
            onClick={() => onReclassify(bookmark.id)}
            title="重新触发 AI 分类"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            aria-label="删除收藏"
            onClick={() => onDelete(bookmark.id)}
            title="移入回收站"
            className="hover:text-rose-600 dark:hover:text-rose-400"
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
