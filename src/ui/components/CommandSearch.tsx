import { Command } from 'cmdk';
import { FileText, Search, Settings, Star, X } from 'lucide-react';
import { useEffect } from 'react';
import type { BookmarkRecord, FolderRecord } from '@/types';
import { FolderIcon } from '@/ui/components/ui/primitives';

export interface CommandSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookmarks: BookmarkRecord[];
  folders: FolderRecord[];
  onSelectBookmark: (bookmark: BookmarkRecord) => void;
  onSelectFolder: (folderId: string) => void;
  onOpenStarredView?: () => void;
  onOpenOptions: () => void;
}

export function CommandSearch({
  open,
  onOpenChange,
  bookmarks,
  folders,
  onSelectBookmark,
  onSelectFolder,
  onOpenStarredView,
  onOpenOptions,
}: CommandSearchProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey || e.altKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  return (
    <div
      data-testid="command-search-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="全局快速检索"
      className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-12"
    >
      <button
        type="button"
        aria-label="关闭搜索遮罩"
        onClick={() => onOpenChange(false)}
        className="fixed inset-0 bg-slate-950/45 backdrop-blur-[1px]"
      />
      <div className="relative z-10 w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <Command label="全局快速检索" className="flex flex-col">
          <div className="flex items-center border-b border-slate-200 px-3 dark:border-slate-800">
            <Search className="h-4 w-4 text-slate-400" />
            <Command.Input
              autoFocus
              placeholder="搜索帖子标题、摘要、标签或切换分类…"
              className="h-10 flex-1 bg-transparent px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100"
            />
            <button
              type="button"
              aria-label="关闭搜索面板"
              onClick={() => onOpenChange(false)}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <Command.List className="max-h-80 overflow-y-auto p-2 text-xs">
            <Command.Empty className="py-6 text-center text-slate-400">
              未找到匹配的收藏或分类
            </Command.Empty>

            <Command.Group
              heading="收藏帖子"
              className="text-[11px] font-medium text-slate-400 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1"
            >
              {bookmarks.slice(0, 50).map((b) => (
                <Command.Item
                  key={b.id}
                  value={`${b.title} ${b.summary} ${b.tags.join(' ')} ${b.author}`}
                  onSelect={() => {
                    onSelectBookmark(b);
                    onOpenChange(false);
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-slate-800 aria-selected:bg-teal-50 aria-selected:text-teal-900 dark:text-slate-200 dark:aria-selected:bg-teal-500/15 dark:aria-selected:text-teal-200"
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 truncate font-medium">
                      {b.starred && (
                        <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" />
                      )}
                      <span className="truncate">{b.title}</span>
                    </div>
                    {b.summary && (
                      <div className="truncate text-[11px] text-slate-400">{b.summary}</div>
                    )}
                  </div>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Group
              heading="切换分类"
              className="mt-1 text-[11px] font-medium text-slate-400 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1"
            >
              {folders.map((f) => (
                <Command.Item
                  key={f.id}
                  value={`分类 ${f.name}`}
                  onSelect={() => {
                    onSelectFolder(f.id);
                    onOpenChange(false);
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-slate-700 aria-selected:bg-slate-100 dark:text-slate-300 dark:aria-selected:bg-slate-800"
                >
                  <FolderIcon
                    folderId={f.id}
                    icon={f.icon}
                    className="h-3.5 w-3.5 text-slate-400"
                  />
                  <span>{f.name}</span>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Group
              heading="快捷操作"
              className="mt-1 text-[11px] font-medium text-slate-400 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1"
            >
              {onOpenStarredView && (
                <Command.Item
                  value="星标 精选 收藏 starred"
                  onSelect={() => {
                    onOpenStarredView();
                    onOpenChange(false);
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-slate-700 aria-selected:bg-amber-50 dark:text-slate-300 dark:aria-selected:bg-amber-500/15"
                >
                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                  <span>查看星标精选页面</span>
                </Command.Item>
              )}
              <Command.Item
                value="设置 大模型 审核台 同步 导出"
                onSelect={() => {
                  onOpenOptions();
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-slate-700 aria-selected:bg-slate-100 dark:text-slate-300 dark:aria-selected:bg-slate-800"
              >
                <Settings className="h-3.5 w-3.5 text-slate-400" />
                <span>打开设置与批量 AI 审核台</span>
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
