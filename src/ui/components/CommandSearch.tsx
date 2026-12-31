import { Command } from 'cmdk';
import {
  Circle,
  FileText,
  FolderCog,
  HelpCircle,
  Search,
  Settings,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BookmarkRecord, FolderRecord } from '@/types';
import { FolderIcon } from '@/ui/components/ui/primitives';
import { useBookmarkIndex } from '@/ui/hooks/useBookmarkIndex';

export interface CommandSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookmarks: BookmarkRecord[];
  folders: FolderRecord[];
  onSelectBookmark: (bookmark: BookmarkRecord) => void;
  onSelectFolder: (folderId: string) => void;
  onOpenStarredView?: () => void;
  onOpenUnreadView?: () => void;
  onOpenTrashView?: () => void;
  onOpenFolderManager?: () => void;
  onOpenTagManager?: () => void;
  onOpenHelp?: () => void;
  onOpenOptions: () => void;
}

const MAX_IDLE_BOOKMARKS = 20;
const MAX_SEARCH_BOOKMARKS = 30;

export function CommandSearch({
  open,
  onOpenChange,
  bookmarks,
  folders,
  onSelectBookmark,
  onSelectFolder,
  onOpenStarredView,
  onOpenUnreadView,
  onOpenTrashView,
  onOpenFolderManager,
  onOpenTagManager,
  onOpenHelp,
  onOpenOptions,
}: CommandSearchProps) {
  const [query, setQuery] = useState('');
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  // 在 React 提交 autoFocus 前先记录触发元素，关闭时准确归还焦点
  if (open && !wasOpenRef.current && typeof document !== 'undefined') {
    prevFocusRef.current = document.activeElement as HTMLElement | null;
  }

  useEffect(() => {
    if (!open && wasOpenRef.current) {
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev?.isConnected) {
        prev.focus();
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey || e.altKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        e.stopPropagation();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const searchEngine = useBookmarkIndex(bookmarks, false, open);
  const bookmarkMap = useMemo(
    () => (open ? new Map(bookmarks.map((b) => [b.id, b])) : undefined),
    [open, bookmarks],
  );

  const { matchedBookmarks, totalMatchedCount } = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return {
        matchedBookmarks: bookmarks.slice(0, MAX_IDLE_BOOKMARKS),
        totalMatchedCount: bookmarks.length,
      };
    }

    const hitIds = searchEngine?.searchIds(trimmed) ?? [];
    const hits: BookmarkRecord[] = [];
    const seen = new Set<string>();
    for (const id of hitIds) {
      const record = bookmarkMap?.get(id);
      if (record && !seen.has(id)) {
        hits.push(record);
        seen.add(id);
      }
    }

    // 兜底子串匹配（确保极短字符、符号或批注片段也能精确命中）
    if (hits.length < MAX_SEARCH_BOOKMARKS) {
      const lower = trimmed.toLowerCase();
      for (const b of bookmarks) {
        if (seen.has(b.id)) continue;
        const haystack =
          `${b.title} ${b.summary} ${b.excerpt ?? ''} ${b.legacySummary ?? ''} ${b.note ?? ''} ${b.tags.join(' ')} ${b.discourseTags.join(' ')} ${b.author}`.toLowerCase();
        if (haystack.includes(lower)) {
          hits.push(b);
          seen.add(b.id);
        }
      }
    }

    return {
      matchedBookmarks: hits.slice(0, MAX_SEARCH_BOOKMARKS),
      totalMatchedCount: hits.length,
    };
  }, [query, bookmarks, searchEngine, bookmarkMap]);

  const matchedFolders = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return folders;
    return folders.filter(
      (f) =>
        f.name.toLowerCase().includes(trimmed) ||
        (f.description ?? '').toLowerCase().includes(trimmed) ||
        '分类'.includes(trimmed),
    );
  }, [query, folders]);

  const quickActions = useMemo(() => {
    const actions: Array<{
      id: string;
      label: string;
      keywords: string;
      icon: 'star' | 'unread' | 'trash' | 'folders' | 'tags' | 'help' | 'settings';
      onSelect: () => void;
    }> = [];

    if (onOpenStarredView) {
      actions.push({
        id: 'starred',
        label: '查看星标精选页面',
        keywords: '星标 精选 收藏 starred',
        icon: 'star',
        onSelect: onOpenStarredView,
      });
    }
    if (onOpenUnreadView) {
      actions.push({
        id: 'unread',
        label: '查看未读待看',
        keywords: '未读 待看 unread',
        icon: 'unread',
        onSelect: onOpenUnreadView,
      });
    }
    if (onOpenTrashView) {
      actions.push({
        id: 'trash',
        label: '打开回收站',
        keywords: '回收站 删除 恢复 trash',
        icon: 'trash',
        onSelect: onOpenTrashView,
      });
    }
    if (onOpenFolderManager) {
      actions.push({
        id: 'folders',
        label: '打开分类管理（重命名 / 排序 / 图标）',
        keywords: '分类 管理 图标 排序 合并 folder',
        icon: 'folders',
        onSelect: onOpenFolderManager,
      });
    }
    if (onOpenTagManager) {
      actions.push({
        id: 'tags',
        label: '打开标签管理',
        keywords: '标签 管理 合并 清理 tag',
        icon: 'tags',
        onSelect: onOpenTagManager,
      });
    }
    if (onOpenHelp) {
      actions.push({
        id: 'help',
        label: '查看使用帮助与快捷键',
        keywords: '帮助 文档 快捷键 说明 faq help',
        icon: 'help',
        onSelect: onOpenHelp,
      });
    }
    actions.push({
      id: 'settings',
      label: '打开设置与批量 AI 审核台',
      keywords: '设置 大模型 审核台 同步 导出 settings',
      icon: 'settings',
      onSelect: onOpenOptions,
    });

    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return actions;
    return actions.filter(
      (item) =>
        item.label.toLowerCase().includes(trimmed) || item.keywords.toLowerCase().includes(trimmed),
    );
  }, [
    query,
    onOpenStarredView,
    onOpenUnreadView,
    onOpenTrashView,
    onOpenFolderManager,
    onOpenTagManager,
    onOpenHelp,
    onOpenOptions,
  ]);

  if (!open) return null;

  const hasAnyResult =
    matchedBookmarks.length > 0 || matchedFolders.length > 0 || quickActions.length > 0;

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
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
      />
      <div className="relative z-10 w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl">
        <Command label="全局快速检索" shouldFilter={false} className="flex flex-col">
          <div className="flex items-center border-b border-[var(--border-subtle)] px-3">
            <Search className="h-4 w-4 text-[var(--text-muted)]" />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="搜索全库帖子标题、摘要、个人批注、标签或切换分类…"
              className="h-10 flex-1 bg-transparent px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="清空检索词"
                onClick={() => setQuery('')}
                className="mr-1 rounded-md p-1 text-[var(--text-muted)] hover:bg-slate-200/60 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              aria-label="关闭搜索面板"
              onClick={() => onOpenChange(false)}
              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-slate-200/60 dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <Command.List className="max-h-88 overflow-y-auto p-2 text-xs">
            {!hasAnyResult && (
              <div className="py-6 text-center text-[var(--text-muted)]">
                未找到匹配的收藏、分类或快捷操作
              </div>
            )}

            {matchedBookmarks.length > 0 && (
              <Command.Group
                heading={
                  query.trim()
                    ? `收藏帖子（全库命中 ${totalMatchedCount} 篇${totalMatchedCount > MAX_SEARCH_BOOKMARKS ? `，显示前 ${MAX_SEARCH_BOOKMARKS} 篇` : ''}）`
                    : `最近收藏（共 ${bookmarks.length} 篇，输入关键词可搜全库）`
                }
                className="text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1"
              >
                {matchedBookmarks.map((b) => (
                  <Command.Item
                    key={b.id}
                    value={b.id}
                    onSelect={() => {
                      onSelectBookmark(b);
                      onOpenChange(false);
                    }}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-[var(--text-primary)] aria-selected:bg-[var(--accent-soft)] aria-selected:text-[var(--accent-text)]"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 truncate font-medium">
                        {b.starred && (
                          <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" />
                        )}
                        <span className="truncate">{b.title}</span>
                      </div>
                      {(b.note || b.summary || b.excerpt || b.legacySummary) && (
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                          {b.note ? `批注：${b.note}` : b.summary || b.excerpt || b.legacySummary}
                        </div>
                      )}
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {matchedFolders.length > 0 && (
              <Command.Group
                heading="切换分类"
                className="mt-1 text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1"
              >
                {matchedFolders.map((f) => (
                  <Command.Item
                    key={f.id}
                    value={`folder:${f.id}`}
                    onSelect={() => {
                      onSelectFolder(f.id);
                      onOpenChange(false);
                    }}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[var(--text-secondary)] aria-selected:bg-[var(--accent-soft)] aria-selected:text-[var(--accent-text)]"
                  >
                    <FolderIcon
                      folderId={f.id}
                      icon={f.icon}
                      className="h-3.5 w-3.5 text-[var(--text-muted)]"
                    />
                    <span>{f.name}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {quickActions.length > 0 && (
              <Command.Group
                heading="快捷操作"
                className="mt-1 text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1"
              >
                {quickActions.map((action) => (
                  <Command.Item
                    key={action.id}
                    value={`action:${action.id}`}
                    onSelect={() => {
                      action.onSelect();
                      onOpenChange(false);
                    }}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[var(--text-secondary)] aria-selected:bg-[var(--accent-soft)] aria-selected:text-[var(--accent-text)]"
                  >
                    {action.icon === 'star' && (
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                    )}
                    {action.icon === 'unread' && (
                      <Circle className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                    {action.icon === 'trash' && (
                      <Trash2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                    {action.icon === 'folders' && (
                      <FolderCog className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                    {action.icon === 'tags' && (
                      <Tag className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                    {action.icon === 'help' && (
                      <HelpCircle className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                    {action.icon === 'settings' && (
                      <Settings className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                    <span>{action.label}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
