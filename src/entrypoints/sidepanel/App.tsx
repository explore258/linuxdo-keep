import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Command as CommandIcon,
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
  getSnapshotMarkdown,
  purgeExpiredTrash,
  softDeleteBookmarksBatch,
  toggleBookmarkStar,
  updateBookmarkReadStatus,
  updateBookmarksReadStatusBatch,
  updateBookmarksStarBatch,
} from '@/core/db/repository';
import { sendMessage } from '@/core/messaging/protocol';
import { BookmarkSearchEngine } from '@/core/search/engine';
import { patchSettings } from '@/core/settings/store';
import type { BookmarkRecord, BookmarkSortBy } from '@/types';
import { CommandSearch } from '@/ui/components/CommandSearch';
import { SnapshotViewer } from '@/ui/components/SnapshotViewer';
import { Badge, Button, FolderIcon, Input } from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import { VirtualBookmarkList } from '@/ui/components/VirtualBookmarkList';
import { usePendingDeletes } from '@/ui/hooks/usePendingDeletes';
import {
  useAppSettings,
  useVaultBookmarks,
  useVaultFolders,
  useVaultStats,
} from '@/ui/hooks/useVaultData';
import { groupBookmarksByTopic, type TopicBookmarkGroup } from '@/ui/lib/topic-grouping';
import { cn, formatBytes, sortBookmarks } from '@/ui/lib/utils';
import { useUiStore } from '@/ui/stores/ui-store';

export function SidePanelApp() {
  const bookmarks = useVaultBookmarks();
  const folders = useVaultFolders();
  const stats = useVaultStats();
  const { settings, setSettings, loaded: settingsLoaded } = useAppSettings();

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
  const [snapshotsTextMap, setSnapshotsTextMap] = useState<Map<string, string> | undefined>();
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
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

  // 按需解压冷表快照，仅在用户勾选“搜全文”时加载
  useEffect(() => {
    if (!fullTextSearch) {
      setSnapshotsTextMap(undefined);
      return;
    }
    let active = true;
    void (async () => {
      const map = new Map<string, string>();
      const withSnap = bookmarks.filter((b) => b.hasSnapshot);
      for (const b of withSnap) {
        const md = await getSnapshotMarkdown(b.id);
        if (md) map.set(b.id, md);
      }
      if (active) setSnapshotsTextMap(map);
    })();
    return () => {
      active = false;
    };
  }, [fullTextSearch, bookmarks]);

  const searchEngine = useMemo(() => {
    const engine = new BookmarkSearchEngine();
    engine.rebuild(bookmarks, snapshotsTextMap);
    return engine;
  }, [bookmarks, snapshotsTextMap]);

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

  const filteredBookmarks = useMemo(() => {
    let base = bookmarks;
    if (searchQuery.trim()) {
      const matchedIds = new Set(searchEngine.searchIds(searchQuery));
      base = base.filter((b) => matchedIds.has(b.id));
    }
    const selectedTagLower = selectedTag?.toLowerCase();
    const filtered = base.filter((b) => {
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
    return sortBookmarks(filtered, sortBy, sortOrder, { useStarredAt: starredOnly });
  }, [
    bookmarks,
    searchQuery,
    searchEngine,
    selectedFolderId,
    selectedTag,
    readFilter,
    aiFilter,
    starredOnly,
    sortBy,
    sortOrder,
  ]);

  const displayGroups = useMemo(
    () =>
      groupBookmarksByTopic(filteredBookmarks, {
        groupByTopic: settings.groupByTopic,
        sortBy,
        sortOrder,
        useStarredAt: starredOnly,
      }),
    [filteredBookmarks, settings.groupByTopic, sortBy, sortOrder, starredOnly],
  );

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
      settingsTab: 'review',
    });
  };

  const toggleTheme = async () => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    const next = await patchSettings({ theme: nextTheme });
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
        await toggleBookmarkStar(group.primary.id);
      }
      return;
    }
    await toggleBookmarkStar(bookmark.id);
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
    <div className="flex h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 顶栏 */}
      <header className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <VaultLogo className="h-6 w-6" />
          <span className="text-sm font-semibold tracking-tight">DoKeep</span>
          <Badge tone="neutral">{stats.bookmarkCount}</Badge>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="xs"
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
            aria-label="全局命令搜索"
            title="全局命令搜索 (Alt+K)"
            onClick={() => setCommandOpen(true)}
          >
            <CommandIcon className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="切换明暗主题"
            title="切换明暗主题"
            onClick={() => void toggleTheme()}
          >
            {settings.theme === 'dark' ? (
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
            className="relative"
            onClick={openFullPageSettings}
          >
            <Settings className="h-3.5 w-3.5" />
            {stats.reviewAiCount > 0 && (
              <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-amber-500" />
            )}
          </Button>
        </div>
      </header>

      {/* 搜索与快捷筛选区 */}
      <div className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <Input
              aria-label="搜索收藏"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜标题、AI 摘要、标签、作者…"
              className="pl-8 pr-7"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <Button
            variant={fullTextSearch ? 'primary' : 'outline'}
            size="sm"
            title="开启后按需解压离线快照参与全文检索"
            onClick={() => setFullTextSearch(!fullTextSearch)}
          >
            <FileSearch className="h-3.5 w-3.5" />
            全文
          </Button>
        </div>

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
                  ? 'bg-[var(--accent)] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.1]',
              )}
            >
              全部 ({bookmarks.length})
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
                      ? 'bg-[var(--accent)] text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.1]',
                  )}
                >
                  <FolderIcon
                    folderId={folder.id}
                    icon={folder.icon}
                    className={cn('h-3 w-3 shrink-0', !active && 'opacity-75')}
                  />
                  <span>{folder.name}</span>
                  <span className={cn('text-[10px]', count === 0 ? 'opacity-40' : 'opacity-75')}>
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
        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
          <div className="flex items-center gap-1">
            {(['all', 'unread', 'read'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setReadFilter(mode)}
                className={cn(
                  'rounded-md px-1.5 py-0.5 transition cursor-pointer',
                  readFilter === mode
                    ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900'
                    : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
                )}
              >
                {mode === 'all' ? '全部状态' : mode === 'unread' ? '未读' : '已读'}
              </button>
            ))}

            <button
              type="button"
              data-testid="sidepanel-starred-filter"
              onClick={() => setStarredOnly(!starredOnly)}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition cursor-pointer',
                starredOnly
                  ? 'bg-amber-500 text-white'
                  : 'bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300',
              )}
            >
              <Star className={cn('h-3 w-3', starredOnly ? 'fill-white' : 'fill-amber-400')} />
              星标 ({stats.starredCount})
            </button>

            {stats.reviewAiCount > 0 && (
              <button
                type="button"
                onClick={() => setAiFilter(aiFilter === 'review' ? 'all' : 'review')}
                className={cn(
                  'rounded-md px-1.5 py-0.5 font-medium transition cursor-pointer',
                  aiFilter === 'review'
                    ? 'bg-amber-500 text-white'
                    : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
                )}
              >
                待审核 ({stats.reviewAiCount})
              </button>
            )}

            {stats.trashCount > 0 && (
              <button
                type="button"
                data-testid="sidepanel-trash-link"
                onClick={() => void sendMessage('openFullPage', { view: 'trash' })}
                title="前往大屏回收站恢复或清理"
                className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 transition hover:bg-rose-50 hover:text-rose-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-rose-500/15 dark:hover:text-rose-300 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                回收站 ({stats.trashCount})
              </button>
            )}
          </div>

          <div className="flex items-center gap-1">
            {(selectedTag ||
              selectedFolderId !== 'all' ||
              readFilter !== 'all' ||
              aiFilter !== 'all' ||
              starredOnly) && (
              <button
                type="button"
                onClick={resetFilters}
                className="mr-1 text-teal-700 hover:underline dark:text-teal-400 cursor-pointer"
              >
                {selectedTag ? `清除 #${selectedTag}` : '重置'}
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
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-slate-200 text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300 dark:hover:border-teal-500 dark:hover:text-teal-300',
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
              className="rounded border border-slate-200 bg-transparent px-1 py-0.5 text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-300"
            >
              <option value="createdAt">按收藏</option>
              <option value="postCreatedAt">按发帖</option>
              <option value="updatedAt">按更新</option>
            </select>
            <button
              type="button"
              data-testid="sidepanel-sort-order-btn"
              data-sort-order={sortOrder}
              aria-label={
                sortOrder === 'desc'
                  ? '当前降序（最新在前），点击切为升序'
                  : '当前升序（最早在前），点击切为降序'
              }
              title={
                sortOrder === 'desc'
                  ? '降序：最新在前（点击切换为最早在前）'
                  : '升序：最早在前（点击切换为最新在前）'
              }
              onClick={toggleSortOrder}
              className="inline-flex h-[22px] w-[22px] items-center justify-center rounded border border-slate-200 text-slate-600 transition hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300 dark:hover:border-teal-500 dark:hover:text-teal-300 cursor-pointer"
            >
              {sortOrder === 'desc' ? (
                <ArrowDownWideNarrow className="h-3 w-3" />
              ) : (
                <ArrowUpNarrowWide className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>
      </div>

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
          sortBy={sortBy}
          pendingDeleteKeys={pendingDeleteKeys}
          deleteDelayMs={deleteDelayMs}
          onOpenSnapshot={(id) => setActiveSnapshotBookmarkId(id)}
          onToggleRead={(b, group) => void handleToggleRead(b, group)}
          onToggleStar={(b, group) => void handleToggleStar(b, group)}
          onOpenExternal={(b, group) => handleOpenExternal(b, group)}
          onReclassify={(id, group) => void handleReclassify(id, group)}
          onDelete={(id, group) => handleDelete(id, group)}
          onUndoDelete={(key) => handleCancelDelete(key)}
          onCommitDeleteNow={(key) => commitDelete(key)}
          onTagClick={(tag) => setSelectedTag(selectedTag === tag ? null : tag)}
          onOpenOptions={openFullPageSettings}
        />
      </main>

      {/* 底栏空间与批量整理 */}
      <footer className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
        <span className="truncate">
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
        <Button variant="ghost" size="xs" onClick={() => void handleBatchClassifyInbox()}>
          <Sparkles className="h-3 w-3 text-teal-600 dark:text-teal-400" />
          批量整理
        </Button>
      </footer>

      {/* 离线快照抽屉（支持同帖多楼层连读） */}
      <SnapshotViewer
        bookmark={activeSnapshotBookmark}
        groupItems={activeSnapshotGroup?.items}
        hideImages={!settings.showSnapshotImages}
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
        onOpenStarredView={() => setStarredOnly(true)}
        onOpenUnreadView={() => setReadFilter('unread')}
        onOpenTrashView={() => void sendMessage('openFullPage', { view: 'trash' })}
        onOpenFolderManager={() => void sendMessage('openFullPage', { settingsTab: 'folders' })}
        onOpenTagManager={() => void sendMessage('openFullPage', { settingsTab: 'tags' })}
        onOpenHelp={() => void sendMessage('openFullPage', { settingsTab: 'help' })}
        onOpenOptions={openFullPageSettings}
      />
    </div>
  );
}
