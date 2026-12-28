import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Command as CommandIcon,
  Copy,
  ExternalLink,
  FileSearch,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  ImageOff,
  Inbox,
  Link2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { vaultDb } from '@/core/db';
import {
  applyAiSuggestionToBookmark,
  createFolder,
  deleteBookmark,
  deleteFolder,
  getSnapshotMarkdown,
  toggleBookmarkStar,
  updateBookmarkReadStatus,
} from '@/core/db/repository';
import { sendMessage } from '@/core/messaging/protocol';
import { BookmarkSearchEngine } from '@/core/search/engine';
import { patchSettings } from '@/core/settings/store';
import type { BookmarkRecord } from '@/types';
import { CommandSearch } from '@/ui/components/CommandSearch';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import type { SettingsTabKey } from '@/ui/components/SettingsCenter';
import { SettingsModal } from '@/ui/components/SettingsModal';
import { Badge, Button, Input } from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import {
  useAppSettings,
  useVaultBookmarks,
  useVaultFolders,
  useVaultStats,
} from '@/ui/hooks/useVaultData';
import { CONTENT_TYPE_LABELS, cn, formatBytes, formatRelativeTime } from '@/ui/lib/utils';

type SmartView = 'all' | 'starred' | 'unread' | 'review' | 'broken';

function readHashParam(key: string): string | null {
  const hash = window.location.hash || '';
  const match = hash.match(new RegExp(`(?:^#|&)${key}=([^&]+)`));
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  const params = new URLSearchParams(window.location.search);
  return params.get(key);
}

function readInitialSmartView(): SmartView {
  const v = readHashParam('view');
  if (v === 'starred' || v === 'unread' || v === 'review' || v === 'broken') {
    return v;
  }
  return 'all';
}

function readInitialSettingsTab(): SettingsTabKey | null {
  const tab = readHashParam('settings');
  if (tab === 'review' || tab === 'llm' || tab === 'rules' || tab === 'import' || tab === 'sync') {
    return tab;
  }
  return null;
}

function getExtensionVersion(): string {
  try {
    const manifest = (
      globalThis as unknown as {
        chrome?: { runtime?: { getManifest?: () => { version?: string } } };
      }
    ).chrome?.runtime?.getManifest?.();
    return manifest?.version ?? '0.6.1';
  } catch {
    return '0.6.1';
  }
}

export function VaultFullPageApp() {
  const bookmarks = useVaultBookmarks();
  const folders = useVaultFolders();
  const stats = useVaultStats();
  const { settings, setSettings } = useAppSettings();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [smartView, setSmartView] = useState<SmartView>(() => readInitialSmartView());
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [fullTextSearch, setFullTextSearch] = useState(false);
  const [sortBy, setSortBy] = useState<'createdAt' | 'updatedAt'>('createdAt');
  const [selectedId, setSelectedId] = useState<string | null>(() => readHashParam('id'));
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(() => readInitialSettingsTab() !== null);
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>(
    () => readInitialSettingsTab() ?? 'llm',
  );
  const appVersion = useMemo(() => getExtensionVersion(), []);

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newTagText, setNewTagText] = useState('');
  const [addingTag, setAddingTag] = useState(false);

  const [snapshotMd, setSnapshotMd] = useState<string>('');
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [snapshotsTextMap, setSnapshotsTextMap] = useState<Map<string, string> | undefined>();

  const listParentRef = useRef<HTMLDivElement>(null);

  // 监听 URL Hash 跳转（从侧边栏或 Toast 跳转到指定帖子、星标页或直接弹出设置弹窗）
  useEffect(() => {
    const syncHash = () => {
      const targetId = readHashParam('id');
      const targetView = readHashParam('view');
      const targetSettings = readInitialSettingsTab();
      if (
        targetView === 'starred' ||
        targetView === 'unread' ||
        targetView === 'review' ||
        targetView === 'broken' ||
        targetView === 'all'
      ) {
        setSmartView(targetView);
        setSelectedFolderId(null);
        setSelectedTag(null);
      }
      if (targetId) {
        setSelectedId(targetId);
        if (!targetView) setSmartView('all');
        setSelectedFolderId(null);
        setSelectedTag(null);
      }
      if (targetSettings) {
        setSettingsTab(targetSettings);
        setSettingsOpen(true);
      }
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  // 按需解压快照参与全文检索
  useEffect(() => {
    if (!fullTextSearch) {
      setSnapshotsTextMap(undefined);
      return;
    }
    let active = true;
    void (async () => {
      const map = new Map<string, string>();
      for (const b of bookmarks) {
        if (!b.hasSnapshot) continue;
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

  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bookmarks) {
      map.set(b.folderId, (map.get(b.folderId) ?? 0) + 1);
    }
    return map;
  }, [bookmarks]);

  const topTags = useMemo(() => {
    const freq = new Map<string, number>();
    for (const b of bookmarks) {
      for (const t of b.tags) {
        freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20);
  }, [bookmarks]);

  const unreadCount = useMemo(
    () => bookmarks.filter((b) => b.readStatus === 'unread').length,
    [bookmarks],
  );
  const brokenCount = useMemo(
    () =>
      bookmarks.filter((b) => b.aliveStatus === 'deleted' || b.aliveStatus === 'forbidden').length,
    [bookmarks],
  );

  const filteredBookmarks = useMemo(() => {
    let base = bookmarks;
    if (searchQuery.trim()) {
      const matched = new Set(searchEngine.searchIds(searchQuery));
      base = base.filter((b) => matched.has(b.id));
    }

    const filtered = base.filter((b) => {
      if (selectedFolderId) {
        if (b.folderId !== selectedFolderId) return false;
      } else if (smartView === 'starred') {
        if (!b.starred) return false;
      } else if (smartView === 'unread') {
        if (b.readStatus !== 'unread') return false;
      } else if (smartView === 'review') {
        if (b.aiStatus !== 'review') return false;
      } else if (smartView === 'broken') {
        if (b.aliveStatus !== 'deleted' && b.aliveStatus !== 'forbidden') return false;
      }

      if (selectedTag && !b.tags.includes(selectedTag) && !b.discourseTags.includes(selectedTag)) {
        return false;
      }
      return true;
    });

    if (!selectedFolderId && smartView === 'starred' && sortBy === 'createdAt') {
      return [...filtered].sort(
        (a, b) => (b.starredAt ?? b.updatedAt) - (a.starredAt ?? a.updatedAt),
      );
    }

    return [...filtered].sort((a, b) => b[sortBy] - a[sortBy]);
  }, [bookmarks, searchQuery, searchEngine, selectedFolderId, smartView, selectedTag, sortBy]);

  // 自动选中当前列表第一篇（若尚未选择或当前选择不在当前过滤视图中）
  const activeBookmark = useMemo(() => {
    if (selectedId) {
      const inFiltered = filteredBookmarks.find((b) => b.id === selectedId);
      if (inFiltered) return inFiltered;
      if (smartView === 'all' && !selectedFolderId && !selectedTag) {
        const exact = bookmarks.find((b) => b.id === selectedId);
        if (exact) return exact;
      }
    }
    return filteredBookmarks[0] ?? null;
  }, [selectedId, bookmarks, filteredBookmarks, smartView, selectedFolderId, selectedTag]);

  // 按需解压当前正在精读帖子的离线快照
  useEffect(() => {
    if (!activeBookmark) {
      setSnapshotMd('');
      return;
    }
    if (!activeBookmark.hasSnapshot) {
      setSnapshotMd('');
      return;
    }
    let active = true;
    setSnapshotLoading(true);
    void getSnapshotMarkdown(activeBookmark.id)
      .then((md) => {
        if (active) setSnapshotMd(md ?? '');
      })
      .finally(() => {
        if (active) setSnapshotLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeBookmark]);

  const virtualizer = useVirtualizer({
    count: filteredBookmarks.length,
    getScrollElement: () => listParentRef.current,
    estimateSize: () => 112,
    overscan: 8,
  });

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 2600);
  };

  const openSettingsModal = (tab: SettingsTabKey = 'llm') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const closeSettingsModal = () => {
    setSettingsOpen(false);
    // 清理 hash 中的 settings=...，保证下次从侧边栏再点设置时能再次触发 hashchange
    if (window.location.hash.includes('settings=')) {
      const rest = window.location.hash
        .replace(/^#/, '')
        .split('&')
        .filter((part) => part && !part.startsWith('settings='));
      const nextUrl =
        rest.length > 0
          ? `${window.location.pathname}#${rest.join('&')}`
          : window.location.pathname;
      window.history.replaceState(null, '', nextUrl);
    }
  };

  const toggleTheme = async () => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    const next = await patchSettings({ theme: nextTheme });
    setSettings(next);
  };

  const toggleShowImages = async () => {
    const next = await patchSettings({ showSnapshotImages: !settings.showSnapshotImages });
    setSettings(next);
    flash(next.showSnapshotImages ? '已开启在线图片渲染' : '已切换为无图极速模式');
  };

  const handleCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const created = await createFolder(trimmed);
    setNewFolderName('');
    setCreatingFolder(false);
    setSelectedFolderId(created.id);
    flash(`已创建分类「${created.name}」`);
  };

  const handleDeleteFolder = async (folderId: string, name: string) => {
    await deleteFolder(folderId);
    if (selectedFolderId === folderId) setSelectedFolderId(null);
    flash(`已删除分类「${name}」，其下收藏已移回待整理`);
  };

  const handleChangeFolder = async (bookmark: BookmarkRecord, folderId: string) => {
    await vaultDb.bookmarks.update(bookmark.id, { folderId, updatedAt: Date.now() });
    flash('已更新分类');
  };

  const handleAddTag = async (bookmark: BookmarkRecord) => {
    const trimmed = newTagText.trim();
    if (!trimmed) return;
    const nextTags = Array.from(new Set([...bookmark.tags, trimmed])).slice(0, 8);
    await vaultDb.bookmarks.update(bookmark.id, { tags: nextTags, updatedAt: Date.now() });
    setNewTagText('');
    setAddingTag(false);
  };

  const handleRemoveTag = async (bookmark: BookmarkRecord, tagToRemove: string) => {
    const nextTags = bookmark.tags.filter((t) => t !== tagToRemove);
    await vaultDb.bookmarks.update(bookmark.id, { tags: nextTags, updatedAt: Date.now() });
  };

  const handleToggleRead = async (bookmark: BookmarkRecord) => {
    const next = bookmark.readStatus === 'read' ? 'unread' : 'read';
    await updateBookmarkReadStatus(bookmark.id, next);
  };

  const handleToggleStar = async (bookmark: BookmarkRecord) => {
    const next = await toggleBookmarkStar(bookmark.id);
    flash(next ? '已加入星标精选' : '已取消星标');
  };

  const handleReclassify = async (bookmarkId: string) => {
    await sendMessage('enqueueAiClassify', { bookmarkIds: [bookmarkId], mode: 'auto' });
    flash('已加入 AI 分类队列');
  };

  const handleApproveInlineSuggestion = async (bookmark: BookmarkRecord) => {
    if (!bookmark.aiSuggestion) return;
    await applyAiSuggestionToBookmark(bookmark.id, bookmark.aiSuggestion, {
      allowCreateFolder: true,
    });
    flash('已采纳 AI 分类建议');
  };

  const handleDeleteBookmark = async (bookmarkId: string) => {
    await deleteBookmark(bookmarkId);
    if (selectedId === bookmarkId) setSelectedId(null);
    flash('已删除收藏与离线快照');
  };

  const handleCopyMarkdown = async () => {
    if (!snapshotMd) return;
    try {
      await navigator.clipboard.writeText(snapshotMd);
      setCopiedMd(true);
      setTimeout(() => setCopiedMd(false), 1800);
    } catch {
      // 忽略剪贴板权限限制
    }
  };

  const estimatedMinutes = Math.max(1, Math.round(snapshotMd.length / 450));

  return (
    <div
      data-testid="vault-fullpage"
      className="flex h-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* 1. 左侧目录导航栏 */}
      {sidebarOpen && (
        <aside className="flex w-56 shrink-0 flex-col border-r border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-950">
          <div className="flex items-center justify-between border-b border-slate-200/70 px-3.5 py-3 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <VaultLogo className="h-7 w-7" />
              <div>
                <div className="text-xs font-bold leading-tight">DoKeep</div>
                <div className="text-[10px] text-slate-400">独立大屏阅读库 · v{appVersion}</div>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="收起左侧栏"
              onClick={() => setSidebarOpen(false)}
            >
              <PanelLeftClose className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-2.5 py-3 text-xs">
            {/* 智能视图 */}
            <div className="space-y-0.5">
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                视图
              </div>
              {[
                { key: 'all' as const, label: '全部收藏', count: bookmarks.length, icon: Inbox },
                {
                  key: 'starred' as const,
                  label: '星标精选',
                  count: stats.starredCount,
                  icon: Star,
                },
                { key: 'unread' as const, label: '未读待看', count: unreadCount, icon: Circle },
                {
                  key: 'review' as const,
                  label: 'AI 待审核',
                  count: stats.reviewAiCount,
                  icon: Sparkles,
                },
                {
                  key: 'broken' as const,
                  label: '失效 / 无权限',
                  count: brokenCount,
                  icon: AlertTriangle,
                },
              ].map((item) => {
                const Icon = item.icon;
                const active = !selectedFolderId && smartView === item.key;
                const isStarNav = item.key === 'starred';
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={`nav-${item.key}`}
                    onClick={() => {
                      setSelectedFolderId(null);
                      setSmartView(item.key);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 font-medium transition cursor-pointer',
                      active
                        ? isStarNav
                          ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300'
                          : 'bg-teal-50 text-teal-800 dark:bg-teal-500/15 dark:text-teal-300'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-900',
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Icon
                        className={cn('h-3.5 w-3.5', isStarNav && 'fill-amber-400 text-amber-500')}
                      />
                      {item.label}
                    </span>
                    <span className="text-[11px] text-slate-400">{item.count}</span>
                  </button>
                );
              })}
            </div>

            {/* 自定义分类目录 */}
            <div className="space-y-0.5">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  分类目录
                </span>
                <button
                  type="button"
                  aria-label="新建分类"
                  onClick={() => setCreatingFolder((v) => !v)}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-teal-700 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
              </div>

              {creatingFolder && (
                <div className="mb-1.5 flex items-center gap-1 px-1">
                  <Input
                    autoFocus
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleCreateFolder();
                      if (e.key === 'Escape') setCreatingFolder(false);
                    }}
                    placeholder="新分类名…"
                    className="h-7 text-[11px]"
                  />
                  <Button variant="primary" size="xs" onClick={() => void handleCreateFolder()}>
                    加
                  </Button>
                </div>
              )}

              {folders.map((folder) => {
                const active = selectedFolderId === folder.id;
                const count = folderCounts.get(folder.id) ?? 0;
                return (
                  <div
                    key={folder.id}
                    className={cn(
                      'group flex items-center justify-between rounded-lg px-2.5 py-1.5 font-medium transition',
                      active
                        ? 'bg-teal-50 text-teal-800 dark:bg-teal-500/15 dark:text-teal-300'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-900',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedFolderId(folder.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{folder.name}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <span className="text-[11px] text-slate-400">{count}</span>
                      {!folder.isSystem && (
                        <button
                          type="button"
                          aria-label={`删除分类 ${folder.name}`}
                          onClick={() => void handleDeleteFolder(folder.id, folder.name)}
                          className="hidden rounded p-0.5 text-slate-400 hover:text-rose-600 group-hover:inline-flex cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 高频标签 */}
            {topTags.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    热门标签
                  </span>
                  {selectedTag && (
                    <button
                      type="button"
                      onClick={() => setSelectedTag(null)}
                      className="text-[10px] text-teal-600 hover:underline cursor-pointer"
                    >
                      清除
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1 px-1.5">
                  {topTags.map(([tag, count]) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition cursor-pointer',
                        selectedTag === tag
                          ? 'bg-teal-700 text-white dark:bg-teal-500 dark:text-slate-950'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300',
                      )}
                    >
                      <span>#{tag}</span>
                      <span className="opacity-65">{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-slate-200/70 p-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <div className="px-1">
              快照 {stats.snapshotCount} 份 · {formatBytes(stats.snapshotCompressedBytes)}
            </div>
            <div className="flex items-center gap-1">
              <Button
                data-testid="vault-open-settings-btn"
                variant="outline"
                size="xs"
                className="flex-1"
                onClick={() => openSettingsModal(stats.reviewAiCount > 0 ? 'review' : 'llm')}
              >
                <Settings className="h-3.5 w-3.5" />
                管理与设置
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label="切换明暗主题"
                onClick={() => void toggleTheme()}
              >
                {settings.theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5" />
                ) : (
                  <Moon className="h-3.5 w-3.5" />
                )}
              </Button>
            </div>
          </div>
        </aside>
      )}

      {/* 2. 中间收藏列表栏 */}
      <section className="flex w-[320px] shrink-0 flex-col border-r border-slate-200/80 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/60 lg:w-[370px]">
        <div className="space-y-2 border-b border-slate-200/80 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex items-center gap-1.5">
            {!sidebarOpen && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="展开左侧栏"
                onClick={() => setSidebarOpen(true)}
              >
                <PanelLeftOpen className="h-4 w-4" />
              </Button>
            )}
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <Input
                aria-label="搜索收藏"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜标题、摘要、标签…"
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
              title="按需解压快照参与全文检索"
              onClick={() => setFullTextSearch((v) => !v)}
            >
              <FileSearch className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              aria-label="全局命令搜索"
              title="命令面板 (Alt+K)"
              onClick={() => setCommandOpen(true)}
            >
              <CommandIcon className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span className="flex items-center gap-1.5">
              {!selectedFolderId && smartView === 'starred' && (
                <span
                  data-testid="starred-page-badge"
                  className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400"
                >
                  <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                  星标精选
                </span>
              )}
              <span>共 {filteredBookmarks.length} 篇</span>
            </span>
            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'createdAt' | 'updatedAt')}
              className="rounded border border-slate-200 bg-transparent px-1.5 py-0.5 text-[11px] dark:border-slate-700"
            >
              <option value="createdAt">按收藏时间</option>
              <option value="updatedAt">按最近更新</option>
            </select>
          </div>
        </div>

        {/* 虚拟滚动列表 */}
        <div ref={listParentRef} className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
          {filteredBookmarks.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center text-xs text-slate-400">
              {!selectedFolderId && smartView === 'starred' ? (
                <>
                  <Star className="mb-2 h-7 w-7 text-amber-300 dark:text-amber-500/50" />
                  <p className="font-medium text-slate-600 dark:text-slate-300">
                    还没有星标精选帖子
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    在任意收藏卡片或精读页点击星标图标，即可将高价值干货收入这里
                  </p>
                </>
              ) : (
                <span>当前筛选条件下暂无收藏</span>
              )}
            </div>
          ) : (
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((row) => {
                const item = filteredBookmarks[row.index];
                if (!item) return null;
                const isSelected = activeBookmark?.id === item.id;
                const folder = foldersMap.get(item.folderId);

                return (
                  <div
                    key={item.id}
                    data-index={row.index}
                    ref={virtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${row.start}px)`,
                    }}
                    className="pb-2"
                  >
                    <div
                      data-testid="vault-list-item"
                      className={cn(
                        'group relative rounded-xl border transition',
                        isSelected
                          ? 'border-teal-600 bg-white shadow-sm ring-1 ring-teal-500/20 dark:border-teal-500 dark:bg-slate-900'
                          : 'border-slate-200/80 bg-white/80 hover:border-slate-300 hover:bg-white dark:border-slate-800 dark:bg-slate-900/60 dark:hover:bg-slate-900',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className="w-full p-3 pr-9 text-left cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={cn(
                              'line-clamp-2 text-xs font-semibold leading-snug',
                              item.readStatus === 'read'
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-slate-900 dark:text-slate-100',
                            )}
                          >
                            {item.title}
                          </span>
                          {item.postNumber > 1 && <Badge tone="indigo">#{item.postNumber}</Badge>}
                        </div>

                        {item.summary && (
                          <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                            {item.summary}
                          </p>
                        )}

                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-400">
                          <div className="flex items-center gap-1">
                            <Badge tone="teal">{folder?.name ?? '待整理'}</Badge>
                            {item.aiStatus === 'review' && <Badge tone="amber">待审核</Badge>}
                            {item.aliveStatus === 'deleted' && <Badge tone="rose">404</Badge>}
                          </div>
                          <span>{formatRelativeTime(item.createdAt)}</span>
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="vault-item-star-btn"
                        data-starred={item.starred ? 'true' : 'false'}
                        aria-label={item.starred ? '取消星标' : '加星标'}
                        title={item.starred ? '取消星标' : '加入星标精选'}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleStar(item);
                        }}
                        className={cn(
                          'absolute top-2.5 right-2 rounded-md p-1 transition cursor-pointer',
                          item.starred
                            ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-500/15'
                            : 'text-slate-300 opacity-70 hover:bg-slate-100 hover:text-amber-500 hover:opacity-100 group-hover:opacity-100 dark:text-slate-600 dark:hover:bg-slate-800',
                        )}
                      >
                        <Star
                          className={cn(
                            'h-3.5 w-3.5',
                            item.starred && 'fill-amber-400 text-amber-500',
                          )}
                        />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 3. 右侧宽屏精读主区 */}
      <main className="flex min-w-0 flex-1 flex-col bg-white dark:bg-slate-950">
        {notice && (
          <div className="border-b border-teal-500/20 bg-teal-50 px-6 py-1.5 text-xs text-teal-800 dark:bg-teal-500/15 dark:text-teal-200">
            {notice}
          </div>
        )}

        {!activeBookmark ? (
          <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300">
              <BookOpen className="h-7 w-7" />
            </div>
            <h2 className="mt-4 text-base font-semibold">选择左侧任意收藏开始精读</h2>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              在 Linux.do 帖子任意楼层点击「☆ 收藏」即可自动保存离线 Markdown 快照与 AI
              摘要，在这里享受宽屏沉浸式阅读。
            </p>
            <Button
              variant="primary"
              size="md"
              className="mt-5"
              onClick={() => openSettingsModal('llm')}
            >
              前往设置模型 / 导入历史书签
            </Button>
          </div>
        ) : (
          <>
            {/* 顶部精读工具栏 */}
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 px-6 py-2.5 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <select
                  aria-label="修改当前帖子所属分类"
                  value={activeBookmark.folderId}
                  onChange={(e) => void handleChangeFolder(activeBookmark, e.target.value)}
                  className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      分类：{f.name}
                    </option>
                  ))}
                </select>

                <Button
                  data-testid="reader-star-btn"
                  data-starred={activeBookmark.starred ? 'true' : 'false'}
                  variant="outline"
                  size="sm"
                  onClick={() => void handleToggleStar(activeBookmark)}
                  className={cn(
                    activeBookmark.starred &&
                      'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300',
                  )}
                >
                  <Star
                    className={cn(
                      'h-3.5 w-3.5',
                      activeBookmark.starred && 'fill-amber-400 text-amber-500',
                    )}
                  />
                  {activeBookmark.starred ? '已星标' : '加星标'}
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleToggleRead(activeBookmark)}
                >
                  {activeBookmark.readStatus === 'read' ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      已读
                    </>
                  ) : (
                    <>
                      <Circle className="h-3.5 w-3.5" />
                      标记已读
                    </>
                  )}
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleReclassify(activeBookmark.id)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重新 AI 分类
                </Button>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  data-testid="toggle-images-btn"
                  variant="outline"
                  size="sm"
                  onClick={() => void toggleShowImages()}
                  title={
                    settings.showSnapshotImages ? '点击切换为无图极速模式' : '点击开启图片显示'
                  }
                >
                  {settings.showSnapshotImages ? (
                    <>
                      <ImageIcon className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                      显图
                    </>
                  ) : (
                    <>
                      <ImageOff className="h-3.5 w-3.5 text-slate-400" />
                      无图
                    </>
                  )}
                </Button>

                {snapshotMd && (
                  <Button variant="outline" size="sm" onClick={() => void handleCopyMarkdown()}>
                    {copiedMd ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedMd ? '已复制 MD' : '复制 Markdown'}
                  </Button>
                )}

                <a
                  href={activeBookmark.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-teal-700 px-3 text-xs font-medium text-white hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 dark:hover:bg-teal-400"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  打开原帖
                </a>

                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="删除当前收藏"
                  className="hover:text-rose-600"
                  onClick={() => void handleDeleteBookmark(activeBookmark.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </header>

            {/* 宽屏居中正文阅读容器 */}
            <div data-testid="vault-reader-pane" className="min-h-0 flex-1 overflow-y-auto">
              <article className="mx-auto max-w-3xl px-8 py-7">
                {/* 标题与元信息 */}
                <div className="space-y-3 border-b border-slate-200/80 pb-5 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-2">
                    {activeBookmark.postNumber > 1 && (
                      <Badge tone="indigo">第 #{activeBookmark.postNumber} 楼回复</Badge>
                    )}
                    {activeBookmark.contentType !== 'other' && (
                      <Badge tone="neutral">
                        {CONTENT_TYPE_LABELS[activeBookmark.contentType]}
                      </Badge>
                    )}
                    {activeBookmark.timeliness === 'time-sensitive' && (
                      <Badge tone="amber">
                        <Clock className="h-3 w-3" />
                        限时内容
                      </Badge>
                    )}
                    {activeBookmark.aliveStatus === 'deleted' && (
                      <Badge tone="rose">
                        <AlertTriangle className="h-3 w-3" />
                        原帖已 404（离线快照保护中）
                      </Badge>
                    )}
                    {activeBookmark.aliveStatus === 'forbidden' && (
                      <Badge tone="amber">原帖无权限访问</Badge>
                    )}
                  </div>

                  <h1 className="text-2xl font-bold leading-snug tracking-tight text-slate-950 dark:text-white">
                    {activeBookmark.title}
                  </h1>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                    <span>作者：@{activeBookmark.author}</span>
                    {activeBookmark.discourseCategory && (
                      <span>原板块：{activeBookmark.discourseCategory}</span>
                    )}
                    <span>收藏于 {new Date(activeBookmark.createdAt).toLocaleString('zh-CN')}</span>
                    {activeBookmark.hasSnapshot && (
                      <span>
                        快照 {formatBytes(activeBookmark.snapshotSizeBytes)} · 约 {estimatedMinutes}{' '}
                        分钟阅读
                      </span>
                    )}
                  </div>
                </div>

                {/* AI 摘要、待审核提示、外链与标签编辑卡片 */}
                <div className="my-5 space-y-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/70">
                  {activeBookmark.aiStatus === 'review' && activeBookmark.aiSuggestion && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/15 dark:text-amber-200">
                      <span>
                        AI 建议归入「{activeBookmark.aiSuggestion.folderName}」
                        {activeBookmark.aiSuggestion.isNewFolder ? '（新分类）' : ''} · 置信度{' '}
                        {Math.round(activeBookmark.aiSuggestion.confidence * 100)}%
                      </span>
                      <Button
                        variant="primary"
                        size="xs"
                        onClick={() => void handleApproveInlineSuggestion(activeBookmark)}
                      >
                        直接采纳建议
                      </Button>
                    </div>
                  )}

                  {activeBookmark.summary && (
                    <div className="flex items-start gap-2">
                      <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
                      <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                        {activeBookmark.summary}
                      </p>
                    </div>
                  )}

                  {/* 标签管理 */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag className="h-3.5 w-3.5 text-slate-400" />
                    {activeBookmark.tags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 text-xs text-slate-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
                      >
                        #{tag}
                        <button
                          type="button"
                          aria-label={`移除标签 ${tag}`}
                          onClick={() => void handleRemoveTag(activeBookmark, tag)}
                          className="text-slate-400 hover:text-rose-500 cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}

                    {addingTag ? (
                      <div className="inline-flex items-center gap-1">
                        <Input
                          autoFocus
                          value={newTagText}
                          onChange={(e) => setNewTagText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleAddTag(activeBookmark);
                            if (e.key === 'Escape') setAddingTag(false);
                          }}
                          placeholder="输入标签回车"
                          className="h-6 w-28 text-xs"
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setAddingTag(true)}
                        className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-slate-300 px-2 py-0.5 text-[11px] text-slate-500 hover:border-teal-600 hover:text-teal-700 dark:border-slate-700 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        加标签
                      </button>
                    )}
                  </div>

                  {/* 提取的高价值外链 */}
                  {activeBookmark.extractedLinks.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {activeBookmark.extractedLinks.map((link) => (
                        <a
                          key={link.url}
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-teal-700 hover:border-teal-500 dark:border-slate-700 dark:bg-slate-900 dark:text-teal-400"
                        >
                          <Link2 className="h-3.5 w-3.5" />
                          <span>{link.label}</span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>

                {/* 离线正文快照主体 */}
                <section className="pt-2">
                  {snapshotLoading ? (
                    <p className="py-12 text-center text-sm text-slate-400">
                      正在解压离线正文快照…
                    </p>
                  ) : snapshotMd ? (
                    <MarkdownRenderer
                      markdown={snapshotMd}
                      hideImages={!settings.showSnapshotImages}
                    />
                  ) : (
                    <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500 dark:border-slate-800">
                      该收藏暂无离线正文快照（可能是批量导入的摘要条目，重新在原帖点击一次收藏即可补抓完整正文快照）。
                    </div>
                  )}
                </section>
              </article>
            </div>
          </>
        )}
      </main>

      {/* 全局命令搜索面板 */}
      <CommandSearch
        open={commandOpen}
        onOpenChange={setCommandOpen}
        bookmarks={bookmarks}
        folders={folders}
        onSelectBookmark={(b) => setSelectedId(b.id)}
        onSelectFolder={(folderId) => setSelectedFolderId(folderId)}
        onOpenStarredView={() => {
          setSelectedFolderId(null);
          setSmartView('starred');
        }}
        onOpenOptions={() => openSettingsModal('llm')}
      />

      {/* 页面内设置与管理弹窗（无需跳转离开全屏阅读页） */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={closeSettingsModal}
        onSettingsSaved={(next) => setSettings(next)}
      />
    </div>
  );
}
