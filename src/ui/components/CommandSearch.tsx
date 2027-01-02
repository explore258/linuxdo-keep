import { Command } from 'cmdk';
import {
  Circle,
  FileSearch,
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
import type { SearchHit, SearchMatchedField } from '@/core/search/engine';
import { pushSearchHistory } from '@/core/search/history';
import { parseSearchQuery } from '@/core/search/query-parser';
import type { BookmarkRecord, FolderRecord } from '@/types';
import { HighlightText, hasHighlightMatch } from '@/ui/components/HighlightText';
import { FolderIcon } from '@/ui/components/ui/primitives';
import { useBookmarkIndex } from '@/ui/hooks/useBookmarkIndex';
import { cn } from '@/ui/lib/utils';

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

const COMMAND_MATCH_BADGE_LABELS: Record<SearchMatchedField, string> = {
  title: '标题',
  tags: '标签',
  note: '批注',
  summary: '摘要',
  body: '正文',
  url: '链接',
  author: '作者',
  filter: '筛选',
};

interface MatchedBookmarkRow {
  bookmark: BookmarkRecord;
  hit?: SearchHit;
}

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
  const [fullText, setFullText] = useState(false);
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
    if (!open) {
      setQuery('');
      setFullText(false);
    }
  }, [open]);

  const parsedQuery = useMemo(() => parseSearchQuery(query), [query]);
  const effectiveFullText = fullText || parsedQuery.needsFullText;
  const searchEngine = useBookmarkIndex(bookmarks, effectiveFullText, open);
  const bookmarkMap = useMemo(
    () => (open ? new Map(bookmarks.map((b) => [b.id, b])) : undefined),
    [open, bookmarks],
  );

  const { matchedRows, totalMatchedCount } = useMemo<{
    matchedRows: MatchedBookmarkRow[];
    totalMatchedCount: number;
  }>(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return {
        matchedRows: bookmarks.slice(0, MAX_IDLE_BOOKMARKS).map((bookmark) => ({ bookmark })),
        totalMatchedCount: bookmarks.length,
      };
    }

    const detailedHits = searchEngine?.searchDetailed(trimmed) ?? [];
    const rows: MatchedBookmarkRow[] = [];
    const seen = new Set<string>();
    for (const hit of detailedHits) {
      const record = bookmarkMap?.get(hit.id);
      if (record && !seen.has(hit.id)) {
        rows.push({ bookmark: record, hit });
        seen.add(hit.id);
      }
    }

    return {
      matchedRows: rows.slice(0, MAX_SEARCH_BOOKMARKS),
      totalMatchedCount: rows.length,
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

  const hasQuery = Boolean(query.trim());
  const highlightTerms = parsedQuery.highlightTerms;
  const hasAnyResult =
    matchedRows.length > 0 || matchedFolders.length > 0 || quickActions.length > 0;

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
          <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-3">
            <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="搜索全库帖子标题、摘要、个人批注、标签或切换分类…"
              className="h-10 min-w-0 flex-1 bg-transparent px-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="清空检索词"
                onClick={() => setQuery('')}
                className="rounded-md p-1 text-[var(--text-muted)] hover:bg-slate-200/60 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              data-testid="command-search-fulltext-toggle"
              aria-pressed={effectiveFullText}
              title={
                parsedQuery.needsFullText && !fullText
                  ? '查询含 in:body，已自动启用离线正文检索'
                  : effectiveFullText
                    ? '已开启离线正文检索（点击关闭）'
                    : '开启后按需解压离线快照参与全文检索'
              }
              onClick={() => setFullText((v) => !v)}
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-chip)] border px-2 py-1 text-[11px] font-medium transition-colors duration-120 cursor-pointer',
                effectiveFullText
                  ? 'border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <FileSearch className="h-3 w-3 shrink-0" />
              <span>搜正文</span>
            </button>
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

            {matchedRows.length > 0 && (
              <Command.Group
                heading={
                  hasQuery
                    ? `收藏帖子（全库命中 ${totalMatchedCount} 篇${totalMatchedCount > MAX_SEARCH_BOOKMARKS ? `，显示前 ${MAX_SEARCH_BOOKMARKS} 篇` : ''}）`
                    : `最近收藏（共 ${bookmarks.length} 篇，输入关键词可搜全库）`
                }
                className="text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1"
              >
                {matchedRows.map(({ bookmark: b, hit }) => {
                  const titleHighlighted =
                    highlightTerms.length > 0 && hasHighlightMatch(b.title, highlightTerms);

                  const snippetPrefix =
                    hit?.matchedField === 'note'
                      ? '批注：'
                      : hit?.matchedField === 'body'
                        ? '正文：'
                        : hit?.matchedField === 'url'
                          ? '链接：'
                          : '';
                  const sublineText = hit?.snippet
                    ? hit.snippet
                    : b.note
                      ? b.note
                      : b.summary || b.excerpt || b.legacySummary || '';
                  const sublinePrefix = hit?.snippet ? snippetPrefix : b.note ? '批注：' : '';

                  return (
                    <Command.Item
                      key={b.id}
                      value={b.id}
                      onSelect={() => {
                        if (hasQuery) pushSearchHistory(query);
                        onSelectBookmark(b);
                        onOpenChange(false);
                      }}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-[var(--text-primary)] aria-selected:bg-[var(--accent-soft)] aria-selected:text-[var(--accent-text)]"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 font-medium">
                          {b.starred && (
                            <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" />
                          )}
                          {titleHighlighted ? (
                            <span className="min-w-0 truncate">
                              <span className="sr-only">{b.title}</span>
                              <span aria-hidden="true">
                                <HighlightText text={b.title} terms={highlightTerms} />
                              </span>
                            </span>
                          ) : (
                            <span className="min-w-0 truncate">{b.title}</span>
                          )}
                          {hasQuery && hit && (
                            <span
                              data-testid="command-search-match-badge"
                              data-match-field={hit.matchedField}
                              className="ml-auto shrink-0 rounded-[4px] bg-[var(--accent-soft)] px-1 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-text)]"
                            >
                              {COMMAND_MATCH_BADGE_LABELS[hit.matchedField]}
                            </span>
                          )}
                        </div>
                        {sublineText && (
                          <div
                            data-testid={hit?.snippet ? 'command-search-snippet' : undefined}
                            className="truncate text-[11px] text-[var(--text-muted)]"
                          >
                            {sublinePrefix}
                            {highlightTerms.length > 0 ? (
                              <HighlightText text={sublineText} terms={highlightTerms} />
                            ) : (
                              sublineText
                            )}
                          </div>
                        )}
                      </div>
                    </Command.Item>
                  );
                })}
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
