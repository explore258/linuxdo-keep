import {
  CheckCircle2,
  Circle,
  Download,
  FolderInput,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Sparkles,
  Star,
  StarOff,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { computeTagStats } from '@/core/tags/normalize';
import type { BookmarkRecord, FolderRecord, ReadStatus } from '@/types';
import { Button, FolderIcon, Input } from '@/ui/components/ui/primitives';
import { cn } from '@/ui/lib/utils';

type BulkPanel = 'none' | 'folder' | 'tags' | 'more' | 'confirmPermDelete';

export interface BulkActionBarProps {
  mode: 'normal' | 'trash';
  selectedBookmarks: BookmarkRecord[];
  folders: FolderRecord[];
  topTags: string[];
  busy?: boolean;
  onMoveFolder: (folderId: string) => Promise<void>;
  onAddTags: (tags: string[]) => Promise<void>;
  onRemoveTags: (tags: string[]) => Promise<void>;
  onSetReadStatus: (readStatus: ReadStatus) => Promise<void>;
  onSetStarred: (starred: boolean) => Promise<void>;
  onAiClassify: () => Promise<void>;
  onExportMarkdown: () => Promise<void>;
  onSoftDelete: () => Promise<void>;
  onRestore: () => Promise<void>;
  onPermanentDelete: () => Promise<void>;
}

export function BulkActionBar({
  mode,
  selectedBookmarks,
  folders,
  topTags,
  busy = false,
  onMoveFolder,
  onAddTags,
  onRemoveTags,
  onSetReadStatus,
  onSetStarred,
  onAiClassify,
  onExportMarkdown,
  onSoftDelete,
  onRestore,
  onPermanentDelete,
}: BulkActionBarProps) {
  const [panel, setPanel] = useState<BulkPanel>('none');
  const [tagSubMode, setTagSubMode] = useState<'add' | 'remove'>('add');
  const [tagInput, setTagInput] = useState('');

  const count = selectedBookmarks.length;
  const selectedTagStats = useMemo(() => computeTagStats(selectedBookmarks), [selectedBookmarks]);

  if (count === 0) return null;

  const togglePanel = (target: BulkPanel) => {
    setPanel((prev) => (prev === target ? 'none' : target));
  };

  const handleCommitAddTags = async () => {
    const parsed = tagInput
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length === 0) return;
    await onAddTags(parsed);
    setTagInput('');
  };

  return (
    <div
      data-testid="bulk-action-bar"
      className="shrink-0 border-t border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 backdrop-blur"
    >
      {/* 向上展开的上下文子面板 */}
      {mode === 'normal' && panel === 'folder' && (
        <div
          data-testid="bulk-folder-panel"
          className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-600 dark:text-slate-300">
            <span>将已选 {count} 篇移动到分类</span>
            <button
              type="button"
              aria-label="关闭分类选择"
              onClick={() => setPanel('none')}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                data-testid={`bulk-move-to-${folder.id}`}
                disabled={busy}
                onClick={async () => {
                  await onMoveFolder(folder.id);
                  setPanel('none');
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:border-teal-500 hover:bg-teal-50 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-teal-500 dark:hover:bg-teal-500/15 dark:hover:text-teal-300 cursor-pointer"
              >
                <FolderIcon
                  folderId={folder.id}
                  icon={folder.icon}
                  className="h-3 w-3 shrink-0 opacity-80"
                />
                <span>{folder.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {mode === 'normal' && panel === 'tags' && (
        <div
          data-testid="bulk-tags-panel"
          className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                data-testid="bulk-tags-tab-add"
                onClick={() => setTagSubMode('add')}
                className={cn(
                  'rounded-md px-2 py-0.5 font-medium transition cursor-pointer',
                  tagSubMode === 'add'
                    ? 'bg-teal-700 text-white dark:bg-teal-500 dark:text-slate-950'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400',
                )}
              >
                批量加标签
              </button>
              <button
                type="button"
                data-testid="bulk-tags-tab-remove"
                onClick={() => setTagSubMode('remove')}
                className={cn(
                  'rounded-md px-2 py-0.5 font-medium transition cursor-pointer',
                  tagSubMode === 'remove'
                    ? 'bg-rose-600 text-white dark:bg-rose-500'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400',
                )}
              >
                批量移标签 ({selectedTagStats.length})
              </button>
            </div>
            <button
              type="button"
              aria-label="关闭标签面板"
              onClick={() => setPanel('none')}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {tagSubMode === 'add' ? (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <Input
                  autoFocus
                  data-testid="bulk-add-tag-input"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCommitAddTags();
                    if (e.key === 'Escape') setPanel('none');
                  }}
                  placeholder="输入标签（逗号或空格分隔）回车"
                  className="h-7 text-[11px]"
                />
                <Button
                  data-testid="bulk-add-tag-submit"
                  variant="primary"
                  size="xs"
                  disabled={busy || !tagInput.trim()}
                  onClick={() => void handleCommitAddTags()}
                  className="shrink-0"
                >
                  添加
                </Button>
              </div>
              {topTags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {topTags.slice(0, 10).map((tag) => (
                    <button
                      key={`quick-add-${tag}`}
                      type="button"
                      disabled={busy}
                      onClick={() => void onAddTags([tag])}
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600 transition hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:border-teal-500 dark:hover:text-teal-300 cursor-pointer"
                    >
                      <Plus className="h-2.5 w-2.5" />#{tag}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : selectedTagStats.length === 0 ? (
            <p className="py-1 text-[11px] text-slate-400">当前选中的收藏暂无个人标签可移除</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {selectedTagStats.map(({ tag, count: tagCount }) => (
                <button
                  key={`rm-${tag}`}
                  type="button"
                  data-testid="bulk-remove-tag-chip"
                  data-tag-name={tag}
                  disabled={busy}
                  title={`从所选收藏中批量移除 #${tag}`}
                  onClick={() => void onRemoveTags([tag])}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-700 transition hover:border-rose-500 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-500/30 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-rose-500/15 dark:hover:text-rose-300 cursor-pointer"
                >
                  <span>#{tag}</span>
                  <span className="text-[10px] opacity-60">({tagCount})</span>
                  <X className="h-2.5 w-2.5" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {mode === 'normal' && panel === 'more' && (
        <div
          data-testid="bulk-more-panel"
          className="space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs"
        >
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              data-testid="bulk-mark-read-btn"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={async () => {
                await onSetReadStatus('read');
                setPanel('none');
              }}
              className="justify-start"
            >
              <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              全部标为已读
            </Button>
            <Button
              data-testid="bulk-mark-unread-btn"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={async () => {
                await onSetReadStatus('unread');
                setPanel('none');
              }}
              className="justify-start"
            >
              <Circle className="h-3 w-3 text-slate-500" />
              全部标为未读
            </Button>
            <Button
              data-testid="bulk-star-btn"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={async () => {
                await onSetStarred(true);
                setPanel('none');
              }}
              className="justify-start"
            >
              <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
              全部加星标
            </Button>
            <Button
              data-testid="bulk-unstar-btn"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={async () => {
                await onSetStarred(false);
                setPanel('none');
              }}
              className="justify-start"
            >
              <StarOff className="h-3 w-3 text-slate-500" />
              全部取消星标
            </Button>
          </div>
          <Button
            data-testid="bulk-export-md-btn"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={async () => {
              await onExportMarkdown();
              setPanel('none');
            }}
            className="w-full justify-center"
          >
            <Download className="h-3 w-3 text-teal-600 dark:text-teal-400" />
            导出所选 {count} 篇为 Obsidian Markdown
          </Button>
        </div>
      )}

      {mode === 'trash' && panel === 'confirmPermDelete' && (
        <div
          data-testid="bulk-perm-delete-confirm"
          className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200"
        >
          <span>永久删除所选 {count} 篇与快照，不可恢复</span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              data-testid="bulk-confirm-perm-delete-btn"
              variant="danger"
              size="xs"
              disabled={busy}
              onClick={async () => {
                await onPermanentDelete();
                setPanel('none');
              }}
            >
              确认删除
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setPanel('none')}>
              取消
            </Button>
          </div>
        </div>
      )}

      {/* 吸底主操作按钮行（等宽网格布局，确保 320~370px 窄栏下比例协调、文案完整） */}
      <div className="px-2.5 py-2">
        {mode === 'trash' ? (
          <div className="grid grid-cols-2 gap-2">
            <Button
              data-testid="bulk-restore-btn"
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => void onRestore()}
              className="w-full"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复所选 ({count})
            </Button>
            <Button
              data-testid="bulk-perm-delete-btn"
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => togglePanel('confirmPermDelete')}
              className="w-full"
            >
              <Trash2 className="h-3.5 w-3.5" />
              永久删除 ({count})
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-5 gap-1.5">
            <Button
              data-testid="bulk-move-btn"
              variant={panel === 'folder' ? 'primary' : 'outline'}
              size="sm"
              disabled={busy}
              onClick={() => togglePanel('folder')}
              title="批量移动到指定分类"
              className="w-full gap-1 px-1 text-[11px] whitespace-nowrap"
            >
              <FolderInput className="h-3 w-3 shrink-0" />
              分类
            </Button>
            <Button
              data-testid="bulk-tags-btn"
              variant={panel === 'tags' ? 'primary' : 'outline'}
              size="sm"
              disabled={busy}
              onClick={() => togglePanel('tags')}
              title="批量加标签或移除标签"
              className="w-full gap-1 px-1 text-[11px] whitespace-nowrap"
            >
              <Tag className="h-3 w-3 shrink-0" />
              标签
            </Button>
            <Button
              data-testid="bulk-ai-btn"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setPanel('none');
                void onAiClassify();
              }}
              title="将所选帖子加入 AI 审核队列"
              className="w-full gap-1 px-1 text-[11px] whitespace-nowrap"
            >
              <Sparkles className="h-3 w-3 shrink-0 text-teal-600 dark:text-teal-400" />
              AI
            </Button>
            <Button
              data-testid="bulk-more-btn"
              variant={panel === 'more' ? 'primary' : 'outline'}
              size="sm"
              disabled={busy}
              onClick={() => togglePanel('more')}
              title="批量已读/星标与导出 Markdown"
              className="w-full gap-1 px-1 text-[11px] whitespace-nowrap"
            >
              <MoreHorizontal className="h-3 w-3 shrink-0" />
              更多
            </Button>
            <Button
              data-testid="bulk-delete-btn"
              variant="outline"
              size="sm"
              disabled={busy}
              aria-label="批量移入回收站"
              title={`将所选 ${count} 篇移入回收站`}
              onClick={() => {
                setPanel('none');
                void onSoftDelete();
              }}
              className="w-full gap-1 border-rose-200 bg-rose-50/90 px-1 text-[11px] whitespace-nowrap text-rose-600 hover:border-rose-500 hover:bg-rose-600 hover:text-white dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-400 dark:hover:border-rose-500 dark:hover:bg-rose-500 dark:hover:text-white"
            >
              <Trash2 className="h-3 w-3 shrink-0" />
              删除
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
