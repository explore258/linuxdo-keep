import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  FileText,
  Folder,
  Link2,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type { BookmarkRecord, FolderRecord } from '@/types';
import { Badge, Button } from '@/ui/components/ui/primitives';
import { CONTENT_TYPE_LABELS, cn, formatBytes, formatRelativeTime } from '@/ui/lib/utils';

export interface BookmarkCardProps {
  bookmark: BookmarkRecord;
  folder?: FolderRecord;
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
  const fallbackDiscourseTags =
    bookmark.tags.length === 0 ? bookmark.discourseTags.slice(0, 3) : [];

  return (
    <article
      data-testid="bookmark-card"
      data-bookmark-id={bookmark.id}
      className={cn(
        'group rounded-xl border border-slate-200/80 bg-white p-3 transition-all hover:border-teal-500/40 hover:shadow-sm dark:border-slate-800 dark:bg-slate-900/90 dark:hover:border-teal-500/40',
        isRead && 'opacity-80',
      )}
    >
      {/* 顶栏：标题 + 楼层 + 外链 */}
      <div className="flex items-start justify-between gap-2">
        <a
          href={bookmark.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => onOpenExternal?.(bookmark)}
          className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-900 hover:text-teal-700 dark:text-slate-100 dark:hover:text-teal-400"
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
                'rounded-md p-1 transition cursor-pointer',
                isStarred
                  ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-500/15'
                  : 'text-slate-400 hover:bg-slate-100 hover:text-amber-500 dark:hover:bg-slate-800',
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
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* AI 一句话摘要 */}
      {bookmark.summary && (
        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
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

      {/* 分类 + 属性徽章 + 标签胶囊 */}
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <Badge tone="teal">
          <Folder className="h-3 w-3" />
          {folder?.name ?? '待整理'}
        </Badge>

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

        {bookmark.tags.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => onTagClick?.(tag)}
            className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 transition hover:bg-teal-50 hover:text-teal-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-teal-500/20 dark:hover:text-teal-300 cursor-pointer"
          >
            #{tag}
          </button>
        ))}

        {fallbackDiscourseTags.map((tag) => (
          <button
            key={`orig-${tag}`}
            type="button"
            data-testid="discourse-fallback-tag"
            title="原帖标签（尚未打个人标签时的辅助显示，点击筛选）"
            onClick={() => onTagClick?.(tag)}
            className="rounded-md border border-dashed border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-500 transition hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-400 dark:hover:border-teal-500 dark:hover:text-teal-300 cursor-pointer"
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
      <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-400 dark:border-slate-800/80">
        <div className="flex items-center gap-2 truncate">
          <span>@{bookmark.author}</span>
          {bookmark.discourseCategory && (
            <span className="truncate">{bookmark.discourseCategory}</span>
          )}
          <span>{formatRelativeTime(bookmark.createdAt)}</span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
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
            title="删除收藏与快照"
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
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 px-6 py-12 text-center dark:border-slate-800">
      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300">
        <BookOpen className="h-5 w-5" />
      </div>
      <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
        当前视图还没有收藏
      </h3>
      <p className="mt-1 max-w-[260px] text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        打开任意 Linux.do 帖子，点击楼层旁的「☆ 收藏」即可零延迟入库并自动保存离线快照。
      </p>
      <Button variant="primary" size="sm" className="mt-4" onClick={onOpenOptions}>
        去设置大模型 / 导入旧书签
      </Button>
    </div>
  );
}
