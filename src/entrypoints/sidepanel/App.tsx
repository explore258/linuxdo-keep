import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  FileSearch,
  FolderPlus,
  Layers,
  List,
  Maximize2,
  Moon,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isLlmConfigured } from '@/core/ai/client';
import { vaultDb } from '@/core/db';
import {
  createFolder,
  purgeExpiredTrash,
  softDeleteBookmarksBatch,
  toggleBookmarkStar,
  updateBookmarkReadStatus,
  updateBookmarksReadStatusBatch,
  updateBookmarksStarBatch,
} from '@/core/db/repository';
import { sendMessage } from '@/core/messaging/protocol';
import { SEARCH_MATCH_FIELD_LABELS } from '@/core/search/engine';
import {
  clearSearchHistory,
  getSearchHistory,
  pushSearchHistory,
  removeSearchHistory,
} from '@/core/search/history';
import { parseSearchQuery } from '@/core/search/query-parser';
import {
  getDayNightToggleTarget,
  patchSettings,
  resolveEffectiveReaderTheme,
} from '@/core/settings/store';
import type { BookmarkRecord, BookmarkSortBy } from '@/types';
import { CommandSearch } from '@/ui/components/CommandSearch';
import { appendSearchToken, SearchAssistBar } from '@/ui/components/SearchAssistBar';
import { SnapshotViewer } from '@/ui/components/SnapshotViewer';
import { SyncStatusPill } from '@/ui/components/SyncStatusPill';
import { Button, FolderIcon, Input } from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import {
  type SearchMatchDisplayInfo,
  VirtualBookmarkList,
} from '@/ui/components/VirtualBookmarkList';
import { useBookmarkIndex } from '@/ui/hooks/useBookmarkIndex';
import { usePendingDeletes } from '@/ui/hooks/usePendingDeletes';
import { useSyncRuntimeState } from '@/ui/hooks/useSyncRuntimeState';
import {
  useAppSettings,
  useSystemPrefersDark,
  useVaultFolders,
  useVaultLibrary,
} from '@/ui/hooks/useVaultData';
import { shouldAutoArchiveOnStar, triggerAutoArchiveMedia } from '@/ui/lib/media-auto-trigger';
import { groupBookmarksByTopic, type TopicBookmarkGroup } from '@/ui/lib/topic-grouping';
import { cn, formatBytes } from '@/ui/lib/utils';
import { useUiStore } from '@/ui/stores/ui-store';

export function SidePanelApp() {
  const { bookmarks, stats } = useVaultLibrary();
  const folders = useVaultFolders();
  const { settings, setSettings, loaded: settingsLoaded } = useAppSettings();
  const systemPrefersDark = useSystemPrefersDark();
  const syncRuntime = useSyncRuntimeState();
  const effectiveReaderTheme = resolveEffectiveReaderTheme(
    settings.reader.readingTheme,
    settings.theme,
    systemPrefersDark,
    settings.dayTheme,
    settings.nightTheme,
  );
  const themeToggleInfo = getDayNightToggleTarget(settings, systemPrefersDark);

  const {
    selectedFolderId,
    selectedTag,
    readFilter,
    aiFilter,
    starredOnly,
    sortBy,
    sortOrder,
    searchQuery,
    fullTextSearch,
    activeSnapshotBookmarkId,
    commandOpen,
    setSelectedFolderId,
    setSelectedTag,
    setReadFilter,
    setAiFilter,
    setStarredOnly,
    setSortBy,
    toggleSortOrder,
    setSearchQuery,
    setFullTextSearch,
    setActiveSnapshotBookmarkId,
    setCommandOpen,
    resetFilters,
  } = useUiStore();

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchHistory, setSearchHistory] = useState<string[]>(() => getSearchHistory());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingDeleteTargetsRef = useRef<Map<string, string[]>>(new Map());

  const {
    pendingIds: pendingDeleteKeys,
    delayMs: deleteDelayMs,
    scheduleDelete,
    cancelDelete,
    commitDelete,
  } = usePendingDeletes({
    delayMs: 3000,
    onCommit: async (pendingKey) => {
      const ids = pendingDeleteTargetsRef.current.get(pendingKey) ?? [pendingKey];
      pendingDeleteTargetsRef.current.delete(pendingKey);
      await softDeleteBookmarksBatch(ids);
    },
  });

  // 打开侧边栏时按配置天数静默清理过期回收站
  useEffect(() => {
    if (!settingsLoaded) return;
    void purgeExpiredTrash(settings.trashRetentionDays);
  }, [settingsLoaded, settings.trashRetentionDays]);

  // 若后台有因 MV3 Service Worker 休眠遗留的待处理 AI 任务，打开侧边栏时自动唤醒续跑一次
  const aiAutoWakeRef = useRef(false);
  useEffect(() => {
    if (!settingsLoaded || aiAutoWakeRef.current || stats.pendingAiCount <= 0) return;
    if (!isLlmConfigured(settings.llm)) return;
    aiAutoWakeRef.current = true;
    void sendMessage('processAiQueue', undefined).catch(() => undefined);
  }, [settingsLoaded, stats.pendingAiCount, settings.llm]);

  // 开启多端自动同步时，打开侧边栏静默检查远端更新
  const cloudAutoPullRef = useRef(false);
  useEffect(() => {
    if (!settingsLoaded || cloudAutoPullRef.current) return;
    if (settings.sync.provider === 'none' || !settings.sync.autoSyncEnabled) return;
    cloudAutoPullRef.current = true;
    void sendMessage('triggerCloudSyncIfStale', undefined).catch(() => undefined);
  }, [settingsLoaded, settings.sync.provider, settings.sync.autoSyncEnabled]);

  const parsedSearchQuery = useMemo(() => parseSearchQuery(searchQuery), [searchQuery]);
  const effectiveFullText = fullTextSearch || parsedSearchQuery.needsFullText;
  const searchEngine = useBookmarkIndex(bookmarks, effectiveFullText);
  const foldersMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  // 若当前选中的分类在分类管理中被删除或合并，自动回落到全部收藏
  useEffect(() => {
    if (selectedFolderId !== 'all' && folders.length > 0 && !foldersMap.has(selectedFolderId)) {
      setSelectedFolderId('all');
    }
  }, [selectedFolderId, folders.length, foldersMap, setSelectedFolderId]);

  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bookmarks) {
      map.set(b.folderId, (map.get(b.folderId) ?? 0) + 1);
    }
    return map;
  }, [bookmarks]);

  const { matches, matchInfoById, searchRankById } = useMemo(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      return {
        matches: undefined as Set<string> | undefined,
        matchInfoById: undefined as Map<string, SearchMatchDisplayInfo> | undefined,
        searchRankById: undefined as Map<string, number> | undefined,
      };
    }
    const hits = searchEngine?.searchDetailed(trimmed) ?? [];
    const idSet = new Set<string>();
    const infoMap = new Map<string, SearchMatchDisplayInfo>();
    const rankMap = new Map<string, number>();
    hits.forEach((hit, idx) => {
      idSet.add(hit.id);
      rankMap.set(hit.id, idx);
      if (hit.snippet) {
        infoMap.set(hit.id, {
          fieldLabel: SEARCH_MATCH_FIELD_LABELS[hit.matchedField],
          snippet: hit.snippet,
        });
      }
    });
    return { matches: idSet, matchInfoById: infoMap, searchRankById: rankMap };
  }, [searchQuery, searchEngine]);
  const filteredBookmarks = useMemo(() => {
    const selectedTagLower = selectedTag?.toLowerCase();
    const filtered = bookmarks.filter((b) => {
      if (matches && !matches.has(b.id)) return false;
      if (selectedFolderId !== 'all' && b.folderId !== selectedFolderId) return false;
      if (
        selectedTagLower &&
        !b.tags.some((t) => t.toLowerCase() === selectedTagLower) &&
        !b.discourseTags.some((t) => t.toLowerCase() === selectedTagLower)
      ) {
        return false;
      }
      if (readFilter !== 'all' && b.readStatus !== readFilter) return false;
      if (aiFilter !== 'all' && b.aiStatus !== aiFilter) return false;
      if (starredOnly && !b.starred) return false;
      return true;
    });
    return filtered;
  }, [bookmarks, matches, selectedFolderId, selectedTag, readFilter, aiFilter, starredOnly]);

  const displayGroups = useMemo(() => {
    const grouped = groupBookmarksByTopic(filteredBookmarks, {
      groupByTopic: settings.groupByTopic,
      sortBy,
      sortOrder,
      useStarredAt: starredOnly,
    });
    if (!searchRankById || searchRankById.size === 0) return grouped;
    return [...grouped].sort((a, b) => {
      const rankA = Math.min(
        ...a.items.map((item) => searchRankById.get(item.id) ?? Number.MAX_SAFE_INTEGER),
      );
      const rankB = Math.min(
        ...b.items.map((item) => searchRankById.get(item.id) ?? Number.MAX_SAFE_INTEGER),
      );
      return rankA - rankB;
    });
  }, [filteredBookmarks, settings.groupByTopic, sortBy, sortOrder, starredOnly, searchRankById]);

  const activeSnapshotGroup = useMemo(() => {
    if (!activeSnapshotBookmarkId) return null;
    const matchedGroup = displayGroups.find((g) =>
      g.items.some((item) => item.id === activeSnapshotBookmarkId),
    );
    if (matchedGroup) return matchedGroup;
    const exact = bookmarks.find((b) => b.id === activeSnapshotBookmarkId);
    if (!exact) return null;
    if (settings.groupByTopic) {
      const sameTopic = bookmarks
        .filter((b) => b.topicId === exact.topicId)
        .sort((a, b) => a.postNumber - b.postNumber);
      return groupBookmarksByTopic(sameTopic, { groupByTopic: true })[0] ?? null;
    }
    return groupBookmarksByTopic([exact], { groupByTopic: false })[0] ?? null;
  }, [activeSnapshotBookmarkId, displayGroups, bookmarks, settings.groupByTopic]);

  const activeSnapshotBookmark = activeSnapshotGroup?.primary ?? null;

  const openFullPageSettings = () => {
    void sendMessage('openFullPage', {
      settingsTab: 'general',
    });
  };

  const toggleTheme = async () => {
    const next = await patchSettings({ theme: themeToggleInfo.target });
    setSettings(next);
  };

  const toggleGroupByTopic = async () => {
    const next = await patchSettings({ groupByTopic: !settings.groupByTopic });
    setSettings(next);
  };

  const handleToggleRead = async (bookmark: BookmarkRecord, group?: TopicBookmarkGroup) => {
    if (group?.isMultiPost) {
      const next = group.hasUnread ? 'read' : 'unread';
      await updateBookmarksReadStatusBatch(
        group.items.map((b) => b.id),
        next,
      );
      return;
    }
    const next = bookmark.readStatus === 'read' ? 'unread' : 'read';
    await updateBookmarkReadStatus(bookmark.id, next);
  };

  const handleToggleStar = async (bookmark: BookmarkRecord, group?: TopicBookmarkGroup) => {
    if (group?.isMultiPost) {
      if (group.hasStarred) {
        const starredIds = group.items.filter((b) => b.starred).map((b) => b.id);
        await updateBookmarksStarBatch(starredIds, false);
      } else {
        const next = await toggleBookmarkStar(group.primary.id);
        if (next && shouldAutoArchiveOnStar(settings) && group.primary.hasSnapshot) {
          triggerAutoArchiveMedia([group.primary.id]);
        }
      }
      return;
    }
    const next = await toggleBookmarkStar(bookmark.id);
    if (next && shouldAutoArchiveOnStar(settings) && bookmark.hasSnapshot) {
      triggerAutoArchiveMedia([bookmark.id]);
    }
  };

  const handleOpenExternal = (bookmark: BookmarkRecord, group?: TopicBookmarkGroup) => {
    if (!settings.autoMarkReadOnOpen) return;
    if (group?.isMultiPost) {
      const unreadIds = group.items.filter((b) => b.readStatus === 'unread').map((b) => b.id);
      if (unreadIds.length > 0) {
        void updateBookmarksReadStatusBatch(unreadIds, 'read');
      }
      return;
    }
    if (bookmark.readStatus === 'unread') {
      void updateBookmarkReadStatus(bookmark.id, 'read');
    }
  };

  const handleReclassify = async (bookmarkId: string, group?: TopicBookmarkGroup) => {
    const ids = group?.isMultiPost ? group.items.map((b) => b.id) : [bookmarkId];
    const { queued } = await sendMessage('enqueueAiClassify', { bookmarkIds: ids, mode: 'auto' });
    setStatusBanner(queued ? `已将本帖 ${queued} 个楼层加入 AI 队列` : '已在 AI 队列中');
    setTimeout(() => setStatusBanner(null), 2200);
  };

  const handleDelete = (bookmarkId: string, group?: TopicBookmarkGroup) => {
    const key = group ? group.key : bookmarkId;
    const ids = group ? group.items.map((b) => b.id) : [bookmarkId];
    if (activeSnapshotBookmarkId && ids.includes(activeSnapshotBookmarkId)) {
      setActiveSnapshotBookmarkId(null);
    }
    pendingDeleteTargetsRef.current.set(key, ids);
    scheduleDelete(key);
  };

  const handleCancelDelete = (key: string) => {
    pendingDeleteTargetsRef.current.delete(key);
    cancelDelete(key);
  };

  const handleCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const created = await createFolder(trimmed);
    setNewFolderName('');
    setCreatingFolder(false);
    setSelectedFolderId(created.id);
  };

  const setStatusFilter = (status: 'all' | 'unread' | 'starred' | 'review') => {
    setReadFilter(status === 'unread' ? 'unread' : 'all');
    setStarredOnly(status === 'starred');
    setAiFilter(status === 'review' ? 'review' : 'all');
  };

  const handleBatchClassifyInbox = async () => {
    const targets = await vaultDb.bookmarks
      .filter(
        (b) =>
          !b.deletedAt &&
          (b.folderId === 'inbox' || b.aiStatus === 'failed' || b.aiStatus === 'skipped'),
      )
      .toArray();
    if (targets.length === 0) {
      setStatusBanner('当前没有需要分类的待整理收藏');
      setTimeout(() => setStatusBanner(null), 2200);
      return;
    }
    const { queued } = await sendMessage('enqueueAiClassify', {
      bookmarkIds: targets.map((t) => t.id),
      mode: 'review',
    });
    setStatusBanner(
      queued ? `已排队 ${queued} 条进入 AI 分类（可在审核台查看）` : '已在 AI 队列中',
    );
    setTimeout(() => setStatusBanner(null), 3000);
  };

  return (
    <div className="flex h-screen flex-col overflow-x-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-2">
        <div className="flex items-center gap-1" data-testid="sidepanel-search-row">
          <button
            type="button"
            aria-label="全局命令搜索"
            className="shrink-0 rounded-md hover:bg-[var(--bg-control-hover)]"
            title={`DoKeep · ${bookmarks.length} 条收藏`}
            onClick={() => setCommandOpen(true)}
          >
            <VaultLogo className="h-7 w-7" />
          </button>
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <Input
              ref={searchInputRef}
              aria-label="搜索收藏"
              value={searchQuery}
              onFocus={() => {
                if (searchBlurTimerRef.current) {
                  clearTimeout(searchBlurTimerRef.current);
                  searchBlurTimerRef.current = null;
                }
                setSearchHistory(getSearchHistory());
                setSearchFocused(true);
              }}
              onClick={() => {
                if (searchBlurTimerRef.current) {
                  clearTimeout(searchBlurTimerRef.current);
                  searchBlurTimerRef.current = null;
                }
                setSearchHistory(getSearchHistory());
                setSearchFocused(true);
              }}
              onBlur={() => {
                const pendingTerm = searchQuery.trim();
                if (searchBlurTimerRef.current) clearTimeout(searchBlurTimerRef.current);
                searchBlurTimerRef.current = setTimeout(() => {
                  searchBlurTimerRef.current = null;
                  if (pendingTerm) {
                    setSearchHistory(pushSearchHistory(pendingTerm));
                  }
                  setSearchFocused(false);
                }, 120);
              }}
              onChange={(e) => {
                const next = e.target.value;
                setSearchQuery(next);
                if (!next.trim()) {
                  setSearchHistory(getSearchHistory());
                  setSearchFocused(true);
                }
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && searchQuery.trim()) {
                  setSearchHistory(pushSearchHistory(searchQuery));
                  setSearchFocused(false);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setSearchFocused(false);
                  e.currentTarget.blur();
                }
              }}
              placeholder="搜索收藏"
              title="搜标题、摘要、标签，或使用 #标签、@作者、has:note、is:unread、in:body 等语法"
              className="h-8 pl-8 pr-12"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  setSearchQuery('');
                  setSearchFocused(false);
                }}
                className="absolute top-2 right-8 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              aria-label="全文检索"
              aria-pressed={effectiveFullText}
              title="开启后按需解压离线快照参与全文检索"
              onClick={() => setFullTextSearch(!fullTextSearch)}
              className={cn(
                'absolute top-1 right-1 grid size-6 place-items-center rounded hover:bg-[var(--bg-control-hover)]',
                effectiveFullText ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]',
              )}
            >
              <FileSearch className="size-3.5" />
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="xs"
              className="whitespace-nowrap"
              aria-label="在独立大屏页面打开"
              title="在独立标签页大屏精读 (Alt+Shift+V)"
              onClick={() =>
                void sendMessage('openFullPage', starredOnly ? { view: 'starred' } : undefined)
              }
            >
              <Maximize2 className="h-3 w-3" />
              大屏
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label={themeToggleInfo.label}
              title={themeToggleInfo.label}
              onClick={() => void toggleTheme()}
            >
              {themeToggleInfo.isDark ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="打开设置与审核台"
              title="在独立页面弹窗打开设置、批量审核与同步"
              className="relative h-7 w-7"
              onClick={openFullPageSettings}
            >
              <Settings className="h-3.5 w-3.5" />
              {stats.reviewAiCount > 0 && (
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-amber-500" />
              )}
            </Button>
          </div>
        </div>

        {searchFocused && (
          <SearchAssistBar
            compact
            query={searchQuery}
            history={searchHistory}
            onInsertToken={(token) => {
              if (searchBlurTimerRef.current) {
                clearTimeout(searchBlurTimerRef.current);
                searchBlurTimerRef.current = null;
              }
              const next = appendSearchToken(searchQuery, token);
              setSearchQuery(next);
              searchInputRef.current?.focus();
            }}
            onSelectHistory={(term) => {
              setSearchQuery(term);
              setSearchHistory(pushSearchHistory(term));
              setSearchFocused(false);
            }}
            onRemoveHistory={(term) => setSearchHistory(removeSearchHistory(term))}
            onClearHistory={() => {
              clearSearchHistory();
              setSearchHistory([]);
            }}
            className="border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-none"
          />
        )}

        {/* 文件夹胶囊横向滚动（隐藏丑滚动条 + 右端渐隐遮罩 + 滚轮横滚） */}
        <div className="relative">
          <div
            data-testid="sidepanel-folder-strip"
            onWheel={(e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.currentTarget.scrollLeft += e.deltaY;
              }
            }}
            className="dokeep-no-scrollbar flex items-center gap-1 overflow-x-auto pr-7 pb-0.5"
          >
            <button
              type="button"
              onClick={() => setSelectedFolderId('all')}
              className={cn(
                'shrink-0 rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors duration-120 cursor-pointer',
                selectedFolderId === 'all'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              全部 {bookmarks.length}
            </button>

            {folders.map((folder) => {
              const count = folderCounts.get(folder.id) ?? 0;
              const active = selectedFolderId === folder.id;
              return (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setSelectedFolderId(folder.id)}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors duration-120 cursor-pointer',
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <FolderIcon
                    folderId={folder.id}
                    icon={folder.icon}
                    className={cn('h-3 w-3 shrink-0', !active && 'opacity-75')}
                  />
                  <span>{folder.name}</span>
                  <span
                    className={cn(
                      'text-[10px] tabular-nums',
                      count === 0 ? 'opacity-50' : 'opacity-80',
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              aria-label="新建分类"
              onClick={() => setCreatingFolder((v) => !v)}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-[6px] border border-dashed border-[var(--border-strong)] px-2 py-1 text-[11px] text-[var(--text-muted)] transition-colors duration-120 hover:border-[var(--accent)] hover:text-[var(--accent-text)] cursor-pointer"
            >
              <FolderPlus className="h-3 w-3" />
              新建
            </button>
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 bottom-0.5 w-7 bg-gradient-to-l from-[var(--bg-base)] to-transparent"
          />
        </div>

        {creatingFolder && (
          <div className="flex items-center gap-1.5">
            <Input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateFolder();
                if (e.key === 'Escape') setCreatingFolder(false);
              }}
              placeholder="输入新分类名称后回车…"
            />
            <Button variant="primary" size="sm" onClick={() => void handleCreateFolder()}>
              创建
            </Button>
          </div>
        )}

        {/* 二级状态筛选与当前标签 */}
        <div
          className="flex items-center justify-between gap-1 text-[11px]"
          data-testid="sidepanel-filter-row"
        >
          <div className="dokeep-no-scrollbar flex min-w-0 items-center gap-0.5 overflow-x-auto">
            {(['all', 'unread'] as const).map((mode) => {
              const active = readFilter === mode && !starredOnly && aiFilter === 'all';
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(mode)}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-medium transition-colors cursor-pointer',
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {mode === 'all' ? '全部' : '未读'}
                </button>
              );
            })}

            <button
              type="button"
              data-testid="sidepanel-starred-filter"
              aria-label={`星标 ${stats.starredCount}`}
              aria-pressed={starredOnly}
              onClick={() => setStatusFilter(starredOnly ? 'all' : 'starred')}
              className={cn(
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 font-medium transition-colors cursor-pointer',
                starredOnly
                  ? 'bg-[var(--warning-soft)] text-[var(--warning-text)] ring-1 ring-inset ring-[var(--warning-text)]/40'
                  : 'bg-[var(--bg-control)] text-[var(--warning-text)] hover:bg-[var(--warning-soft)]',
              )}
            >
              <Star
                className={cn(
                  'h-3 w-3',
                  starredOnly
                    ? 'fill-amber-400 text-[var(--warning-text)]'
                    : 'text-[var(--warning-text)]',
                )}
              />
              {stats.starredCount}
            </button>

            {stats.reviewAiCount > 0 && (
              <button
                type="button"
                aria-pressed={aiFilter === 'review'}
                onClick={() => setStatusFilter(aiFilter === 'review' ? 'all' : 'review')}
                className={cn(
                  'shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-medium transition-colors cursor-pointer',
                  aiFilter === 'review'
                    ? 'bg-[var(--warning-soft)] text-[var(--warning-text)] ring-1 ring-inset ring-[var(--warning-text)]/40'
                    : 'bg-[var(--bg-control)] text-[var(--warning-text)] hover:bg-[var(--warning-soft)]',
                )}
              >
                待审核 ({stats.reviewAiCount})
              </button>
            )}

            {stats.trashCount > 0 && (
              <button
                type="button"
                data-testid="sidepanel-trash-link"
                aria-label={`回收站 ${stats.trashCount}`}
                onClick={() => void sendMessage('openFullPage', { view: 'trash' })}
                title="前往大屏回收站恢复或清理"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--bg-control)] px-1.5 py-0.5 font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger-text)] cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                {stats.trashCount}
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {(selectedTag ||
              selectedFolderId !== 'all' ||
              readFilter !== 'all' ||
              aiFilter !== 'all' ||
              starredOnly) && (
              <button
                type="button"
                onClick={resetFilters}
                title={selectedTag ? `清除 #${selectedTag}` : '重置筛选'}
                aria-label={selectedTag ? `清除 #${selectedTag}` : '重置筛选'}
                className="grid size-5 place-items-center rounded text-[var(--accent-text)] hover:bg-[var(--bg-control-hover)]"
              >
                <X className="size-3" />
              </button>
            )}
            <button
              type="button"
              data-testid="sidepanel-group-toggle"
              data-grouped={settings.groupByTopic ? 'true' : 'false'}
              aria-label={
                settings.groupByTopic
                  ? '当前按原帖合并同帖多楼层，点击切为按楼层平铺'
                  : '当前按单楼层平铺展示，点击切为按原帖合并'
              }
              title={
                settings.groupByTopic
                  ? '按原帖合并中（点击切为按楼层平铺）'
                  : '按楼层平铺中（点击切为按原帖合并）'
              }
              onClick={() => void toggleGroupByTopic()}
              className={cn(
                'inline-flex h-[22px] items-center gap-0.5 rounded border px-1 text-[11px] transition cursor-pointer',
                settings.groupByTopic
                  ? 'border-[var(--accent-text)]/50 bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-text)] hover:text-[var(--accent-text)]',
              )}
            >
              {settings.groupByTopic ? (
                <Layers className="h-3 w-3" />
              ) : (
                <List className="h-3 w-3" />
              )}
            </button>
            <select
              data-testid="sidepanel-sort-select"
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as BookmarkSortBy)}
              className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 py-0.5 text-[11px] text-[var(--text-secondary)]"
            >
              <option value="createdAt">按收藏</option>
              <option value="importedAt">按导入</option>
              <option value="postCreatedAt">按发帖</option>
              <option value="updatedAt">按修改</option>
            </select>
            <button
              type="button"
              data-testid="sidepanel-sort-order-btn"
              data-sort-order={sortOrder}
              aria-label={
                sortBy === 'importedAt'
                  ? sortOrder === 'desc'
                    ? '当前降序（最近导入在前），点击切为最早导入在前'
                    : '当前升序（最早导入在前），点击切为最近导入在前'
                  : sortOrder === 'desc'
                    ? '当前降序（最新在前），点击切为升序'
                    : '当前升序（最早在前），点击切为降序'
              }
              title={
                sortBy === 'importedAt'
                  ? sortOrder === 'desc'
                    ? '最近导入在前（点击切换为最早导入在前）'
                    : '最早导入在前（点击切换为最近导入在前）'
                  : sortOrder === 'desc'
                    ? '降序：最新在前（点击切换为最早在前）'
                    : '升序：最早在前（点击切换为最新在前）'
              }
              onClick={toggleSortOrder}
              className="inline-flex h-[22px] w-[22px] items-center justify-center rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)] cursor-pointer"
            >
              {sortOrder === 'desc' ? (
                <ArrowDownWideNarrow className="h-3 w-3" />
              ) : (
                <ArrowUpNarrowWide className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* 临时状态条 */}
      {statusBanner && (
        <div
          data-testid="sidepanel-status-banner"
          className="border-b border-teal-500/20 bg-teal-50 px-3 py-1.5 text-[11px] text-teal-800 dark:bg-teal-500/15 dark:text-teal-200"
        >
          {statusBanner}
        </div>
      )}

      {/* 虚拟滚动卡片区 */}
      <main className="min-h-0 flex-1">
        <VirtualBookmarkList
          bookmarks={filteredBookmarks}
          groups={displayGroups}
          foldersMap={foldersMap}
          selectedId={activeSnapshotBookmarkId}
          sortBy={sortBy}
          sortOrder={sortOrder}
          searchHighlightTerms={parsedSearchQuery.highlightTerms}
          matchInfoById={matchInfoById}
          pendingDeleteKeys={pendingDeleteKeys}
          deleteDelayMs={deleteDelayMs}
          onOpenSnapshot={(id) => {
            if (searchQuery.trim()) {
              setSearchHistory(pushSearchHistory(searchQuery));
            }
            setActiveSnapshotBookmarkId(id);
          }}
          onToggleRead={(b, group) => void handleToggleRead(b, group)}
          onToggleStar={(b, group) => void handleToggleStar(b, group)}
          onOpenExternal={(b, group) => handleOpenExternal(b, group)}
          onReclassify={(id, group) => void handleReclassify(id, group)}
          onDelete={(id, group) => handleDelete(id, group)}
          onUndoDelete={(key) => handleCancelDelete(key)}
          onCommitDeleteNow={(key) => commitDelete(key)}
          onTagClick={(tag) => setSelectedTag(selectedTag === tag ? null : tag)}
          onOpenOptions={openFullPageSettings}
          onOpenOnboarding={() => void sendMessage('openFullPage', { onboarding: true })}
          hasActiveFilter={Boolean(
            searchQuery.trim() ||
              selectedTag ||
              selectedFolderId !== 'all' ||
              readFilter !== 'all' ||
              aiFilter !== 'all' ||
              starredOnly,
          )}
        />
      </main>

      {/* 底栏空间与批量整理 */}
      <footer className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
        <span className="min-w-0 truncate">
          {stats.pendingAiCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300">
              <Sparkles className="h-3 w-3 animate-pulse" />
              AI 整理中（剩 {stats.pendingAiCount} 篇）
            </span>
          ) : (
            <>
              快照 {stats.snapshotCount} 份 · 压缩占用 {formatBytes(stats.snapshotCompressedBytes)}
            </>
          )}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {settingsLoaded && settings.sync.provider !== 'none' && (
            <SyncStatusPill
              compact
              provider={settings.sync.provider}
              autoSyncEnabled={settings.sync.autoSyncEnabled}
              status={syncRuntime.status}
              lastSuccessAt={syncRuntime.lastSuccessAt ?? settings.sync.lastSyncedAt}
              lastError={syncRuntime.lastError}
              openConflictCount={syncRuntime.openConflictCount}
              onTriggerSync={() => {
                void sendMessage('runSync', { direction: 'merge' })
                  .then((res) => {
                    if (!res.ok) setStatusBanner(res.message);
                  })
                  .catch(() => undefined);
              }}
              onOpenSyncSettings={() => void sendMessage('openFullPage', { settingsTab: 'sync' })}
              onOpenConflicts={() =>
                void sendMessage('openFullPage', {
                  settingsTab: 'sync',
                  settingsSection: 'conflicts',
                })
              }
            />
          )}
          <Button variant="ghost" size="xs" onClick={() => void handleBatchClassifyInbox()}>
            <Sparkles className="h-3 w-3 text-teal-600 dark:text-teal-400" />
            批量整理
          </Button>
        </div>
      </footer>

      {/* 离线快照抽屉（支持同帖多楼层连读） */}
      <SnapshotViewer
        bookmark={activeSnapshotBookmark}
        groupItems={activeSnapshotGroup?.items}
        hideImages={!settings.showSnapshotImages}
        readerPrefs={settings.reader}
        effectiveTheme={effectiveReaderTheme}
        onOpenExternal={(b) => handleOpenExternal(b, activeSnapshotGroup ?? undefined)}
        onDelete={(id) => handleDelete(id, activeSnapshotGroup ?? undefined)}
        onClose={() => setActiveSnapshotBookmarkId(null)}
      />

      {/* 全局命令面板 */}
      <CommandSearch
        open={commandOpen}
        onOpenChange={setCommandOpen}
        bookmarks={bookmarks}
        folders={folders}
        onSelectBookmark={(b) => {
          if (b.hasSnapshot) {
            setActiveSnapshotBookmarkId(b.id);
          } else {
            window.open(b.url, '_blank', 'noopener,noreferrer');
          }
        }}
        onSelectFolder={(folderId) => setSelectedFolderId(folderId)}
        onOpenStarredView={() => setStatusFilter('starred')}
        onOpenUnreadView={() => setStatusFilter('unread')}
        onOpenTrashView={() => void sendMessage('openFullPage', { view: 'trash' })}
        onOpenFolderManager={() => void sendMessage('openFullPage', { settingsTab: 'folders' })}
        onOpenTagManager={() => void sendMessage('openFullPage', { settingsTab: 'tags' })}
        onOpenHelp={() => void sendMessage('openFullPage', { settingsTab: 'help' })}
        onOpenOptions={openFullPageSettings}
      />
    </div>
  );
}
