import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  BookOpen,
  Check,
  CheckCheck,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Circle,
  Clock,
  Command as CommandIcon,
  Copy,
  ExternalLink,
  FileSearch,
  FolderPlus,
  HelpCircle,
  Image as ImageIcon,
  ImageOff,
  Inbox,
  Layers,
  Link2,
  List,
  ListChecks,
  ListTree,
  Maximize2,
  Minimize2,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Square,
  Star,
  StickyNote,
  Sun,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isLlmConfigured } from '@/core/ai/client';
import {
  addTagToBookmark,
  applyAiSuggestionsBatch,
  applyAiSuggestionToBookmark,
  createFolder,
  deleteBookmark,
  deleteFolder,
  dismissAiSuggestionsBatch,
  emptyTrash,
  getSnapshotMarkdown,
  markAllBookmarksRead,
  moveBookmarksFolderBatch,
  permanentlyDeleteBookmarksBatch,
  purgeExpiredTrash,
  restoreBookmark,
  restoreBookmarksBatch,
  softDeleteBookmark,
  softDeleteBookmarksBatch,
  toggleBookmarkStar,
  unifyTopicBookmarksFolder,
  updateBookmarkNote,
  updateBookmarksReadStatusBatch,
  updateBookmarksStarBatch,
  updateBookmarksTagsBatch,
} from '@/core/db/repository';
import { sendMessage } from '@/core/messaging/protocol';
import { appendIgnoredNativeBookmarkIds, patchSettings } from '@/core/settings/store';
import { exportBookmarksToObsidianMarkdown } from '@/core/sync/exporter';
import { computeTagStats, getPromotableDiscourseTags } from '@/core/tags/normalize';
import type { BookmarkRecord, BookmarkSortBy, ReadStatus, SortOrder } from '@/types';
import { BulkActionBar } from '@/ui/components/BulkActionBar';
import { CommandSearch } from '@/ui/components/CommandSearch';
import { extractMarkdownHeadings, MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import { MultiFloorReader } from '@/ui/components/MultiFloorReader';
import { NativeTaskPanel } from '@/ui/components/NativeTaskPanel';
import { PendingDeleteCard } from '@/ui/components/PendingDeleteCard';
import { LegacySummary, ReadingFallback } from '@/ui/components/ReadingFallback';
import type { SettingsTabKey } from '@/ui/components/SettingsCenter';
import { SettingsModal } from '@/ui/components/SettingsModal';
import {
  Badge,
  Button,
  EmptyState,
  FloatingToast,
  FolderChip,
  FolderIcon,
  Input,
  SnapshotSkeleton,
} from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import { useBookmarkIndex } from '@/ui/hooks/useBookmarkIndex';
import { usePendingDeletes } from '@/ui/hooks/usePendingDeletes';
import { useAppSettings, useVaultFolders, useVaultLibrary } from '@/ui/hooks/useVaultData';
import {
  buildCombinedTopicMarkdown,
  buildFloorLabel,
  formatGroupFloorsBrief,
  groupBookmarksByTopic,
  type TopicBookmarkGroup,
} from '@/ui/lib/topic-grouping';
import {
  CONTENT_TYPE_LABELS,
  cn,
  formatBookmarkSourcesSummary,
  formatBytes,
  formatRelativeTime,
  formatShortDate,
  formatTrashRemaining,
  hasNativeSource,
  sortBookmarks,
  TRASH_RETENTION_OPTIONS,
  validImportTimestamp,
} from '@/ui/lib/utils';

type SmartView = 'all' | 'starred' | 'unread' | 'review' | 'broken' | 'trash';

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
  if (v === 'starred' || v === 'unread' || v === 'review' || v === 'broken' || v === 'trash') {
    return v;
  }
  return 'all';
}

function readInitialSettingsTab(): SettingsTabKey | null {
  const tab = readHashParam('settings');
  if (
    tab === 'review' ||
    tab === 'folders' ||
    tab === 'tags' ||
    tab === 'llm' ||
    tab === 'rules' ||
    tab === 'import' ||
    tab === 'sync' ||
    tab === 'help'
  ) {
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
    return manifest?.version ?? '1.4.0';
  } catch {
    return '1.4.0';
  }
}

export function VaultFullPageApp() {
  const { bookmarks, trashBookmarks, stats } = useVaultLibrary();
  const folders = useVaultFolders();
  const { settings, setSettings, loaded: settingsLoaded } = useAppSettings();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [smartView, setSmartView] = useState<SmartView>(() => readInitialSmartView());
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [fullTextSearch, setFullTextSearch] = useState(false);
  const [sortBy, setSortBy] = useState<BookmarkSortBy>('createdAt');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [selectedId, setSelectedId] = useState<string | null>(() => readHashParam('id'));
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(() => readInitialSettingsTab() !== null);
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>(
    () => readInitialSettingsTab() ?? 'review',
  );
  const appVersion = useMemo(() => getExtensionVersion(), []);

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newTagText, setNewTagText] = useState('');
  const [addingTag, setAddingTag] = useState(false);

  const [groupSnapshots, setGroupSnapshots] = useState<Record<string, string>>({});
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [readProgress, setReadProgress] = useState(0);
  const [tocOpen, setTocOpen] = useState(false);
  const [readerMoreOpen, setReaderMoreOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [metaDetailsExpanded, setMetaDetailsExpanded] = useState(false);
  const [noteSaveState, setNoteSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const readerScrollRef = useRef<HTMLDivElement>(null);
  const readerMoreRef = useRef<HTMLDivElement>(null);
  const noteDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteOwnerIdRef = useRef<string | null>(null);
  const noteDraftRef = useRef('');
  const noteDirtyRef = useRef(false);
  const [notice, setNotice] = useState<{ text: string; undoRestoreIds?: string[] } | null>(null);
  // 在「未读待看」视图下保留本会话刚标记为已读的条目，防止精读中途文章从列表跳走
  const [sessionReadIds, setSessionReadIds] = useState<Set<string>>(() => new Set());
  const [batchReviewBusy, setBatchReviewBusy] = useState(false);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [trashBusy, setTrashBusy] = useState(false);

  // 中间栏显隐式多选状态
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const lastClickedGroupKeyRef = useRef<string | null>(null);
  const pendingDeleteTargetsRef = useRef<Map<string, string[]>>(new Map());
  const pendingScrollFloorIdRef = useRef<string | null>(readHashParam('id'));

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
      setSelectedId((curr) => (curr && ids.includes(curr) ? null : curr));
    },
  });

  const listParentRef = useRef<HTMLDivElement>(null);
  const isTrashView = !selectedFolderId && smartView === 'trash';
  const isUnreadSmartViewRef = useRef(false);
  isUnreadSmartViewRef.current = !selectedFolderId && smartView === 'unread';

  // 打开大屏阅读库时按配置保留天数静默清理过期回收站
  useEffect(() => {
    if (!settingsLoaded) return;
    void purgeExpiredTrash(settings.trashRetentionDays);
  }, [settingsLoaded, settings.trashRetentionDays]);

  // 检测因 MV3 Service Worker 休眠遗留的待整理任务，打开大屏时自动静默唤醒续跑一次
  const aiAutoWakeRef = useRef(false);
  useEffect(() => {
    if (!settingsLoaded || aiAutoWakeRef.current || stats.pendingAiCount <= 0) return;
    if (!isLlmConfigured(settings.llm)) return;
    aiAutoWakeRef.current = true;
    void sendMessage('processAiQueue', undefined).catch(() => undefined);
  }, [settingsLoaded, stats.pendingAiCount, settings.llm]);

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
        targetView === 'trash' ||
        targetView === 'all'
      ) {
        setSmartView(targetView);
        setSelectedFolderId(null);
        setSelectedTag(null);
      }
      if (targetId) {
        setSelectedId(targetId);
        pendingScrollFloorIdRef.current = targetId;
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

  const searchEngine = useBookmarkIndex(isTrashView ? trashBookmarks : bookmarks, fullTextSearch);
  const foldersMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  // 若当前选中的分类在分类管理中被删除或合并，自动回落到全部收藏
  useEffect(() => {
    if (selectedFolderId && folders.length > 0 && !foldersMap.has(selectedFolderId)) {
      setSelectedFolderId(null);
    }
  }, [selectedFolderId, folders.length, foldersMap]);

  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bookmarks) {
      map.set(b.folderId, (map.get(b.folderId) ?? 0) + 1);
    }
    return map;
  }, [bookmarks]);

  const topTags = useMemo(
    () =>
      computeTagStats(bookmarks)
        .slice(0, 20)
        .map((item) => [item.tag, item.count] as const),
    [bookmarks],
  );

  const unreadCount = useMemo(
    () => bookmarks.filter((b) => b.readStatus === 'unread').length,
    [bookmarks],
  );
  const brokenCount = useMemo(
    () =>
      bookmarks.filter((b) => b.aliveStatus === 'deleted' || b.aliveStatus === 'forbidden').length,
    [bookmarks],
  );
  const aiProgressStats = useMemo(() => {
    let processing = 0;
    let queued = 0;
    for (const b of bookmarks) {
      if (b.aiStatus === 'processing') processing++;
      else if (b.aiStatus === 'pending') queued++;
    }
    return { processing, queued, total: processing + queued };
  }, [bookmarks]);

  const searchMatchedIds = useMemo(() => {
    if (!searchQuery.trim()) return undefined;
    return new Set(searchEngine?.searchIds(searchQuery));
  }, [searchQuery, searchEngine]);

  const filteredBookmarks = useMemo(() => {
    let base = isTrashView ? trashBookmarks : bookmarks;
    if (searchMatchedIds) {
      base = base.filter((b) => searchMatchedIds.has(b.id));
    }

    const selectedTagLower = selectedTag?.toLowerCase();
    const filtered = base.filter((b) => {
      if (isTrashView) {
        if (
          selectedTagLower &&
          !b.tags.some((t) => t.toLowerCase() === selectedTagLower) &&
          !b.discourseTags.some((t) => t.toLowerCase() === selectedTagLower)
        ) {
          return false;
        }
        return true;
      }

      if (selectedFolderId) {
        if (b.folderId !== selectedFolderId) return false;
      } else if (smartView === 'starred') {
        if (!b.starred) return false;
      } else if (smartView === 'unread') {
        if (b.readStatus !== 'unread' && !sessionReadIds.has(b.id)) return false;
      } else if (smartView === 'review') {
        if (b.aiStatus !== 'review') return false;
      } else if (smartView === 'broken') {
        if (b.aliveStatus !== 'deleted' && b.aliveStatus !== 'forbidden') return false;
      }

      if (
        selectedTagLower &&
        !b.tags.some((t) => t.toLowerCase() === selectedTagLower) &&
        !b.discourseTags.some((t) => t.toLowerCase() === selectedTagLower)
      ) {
        return false;
      }
      return true;
    });

    if (isTrashView) {
      return [...filtered].sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
    }

    return sortBookmarks(filtered, sortBy, sortOrder, {
      useStarredAt: !selectedFolderId && smartView === 'starred',
    });
  }, [
    isTrashView,
    trashBookmarks,
    bookmarks,
    searchMatchedIds,
    selectedFolderId,
    smartView,
    selectedTag,
    sortBy,
    sortOrder,
    sessionReadIds,
  ]);

  // 回收站始终单楼平铺，便于精确找回某条回复；普通视图按用户设置决定按帖合并或平铺
  const effectiveGroupByTopic = !isTrashView && settings.groupByTopic;

  const displayGroups = useMemo<TopicBookmarkGroup[]>(() => {
    if (isTrashView) {
      return filteredBookmarks.map((item) => ({
        key: `trash:${item.id}`,
        topicId: item.topicId,
        primary: item,
        items: [item],
        isMultiPost: false,
        mergedTags: item.tags,
        mergedDiscourseTags: item.discourseTags,
        mergedExtractedLinks: item.extractedLinks,
        hasUnread: item.readStatus === 'unread',
        hasStarred: Boolean(item.starred),
        hasReview: item.aiStatus === 'review',
        hasDeletedAlive: item.aliveStatus === 'deleted',
        hasForbiddenAlive: item.aliveStatus === 'forbidden',
        hasSnapshot: item.hasSnapshot,
        totalSnapshotBytes: item.snapshotSizeBytes,
        latestCreatedAt: item.createdAt,
        latestUpdatedAt: item.updatedAt,
        latestImportedAt: validImportTimestamp(item.importedAt),
        earliestImportedAt: validImportTimestamp(item.importedAt),
        earliestPostCreatedAt: item.postCreatedAt,
        latestStarredAt: item.starred ? (item.starredAt ?? item.createdAt) : 0,
      }));
    }
    return groupBookmarksByTopic(filteredBookmarks, {
      groupByTopic: effectiveGroupByTopic,
      sortBy,
      sortOrder,
      useStarredAt: !selectedFolderId && smartView === 'starred',
    });
  }, [
    isTrashView,
    filteredBookmarks,
    effectiveGroupByTopic,
    sortBy,
    sortOrder,
    selectedFolderId,
    smartView,
  ]);

  // 统计当前待审核列表的新建目录与已有目录条目，用于顶部一键批量栏
  const reviewBatchMeta = useMemo(() => {
    if (selectedFolderId || smartView !== 'review') {
      return {
        reviewIds: [] as string[],
        existingFolderCount: 0,
        newFolderNames: [] as string[],
      };
    }
    const existingLower = new Set(folders.map((f) => f.name.trim().toLowerCase()));
    const reviewIds: string[] = [];
    const newFolderSet = new Set<string>();
    let existingFolderCount = 0;

    for (const item of filteredBookmarks) {
      if (item.aiStatus !== 'review' || !item.aiSuggestion) continue;
      reviewIds.push(item.id);
      const name = item.aiSuggestion.folderName.trim();
      if (name && !existingLower.has(name.toLowerCase())) {
        newFolderSet.add(name);
      } else {
        existingFolderCount++;
      }
    }

    return {
      reviewIds,
      existingFolderCount,
      newFolderNames: Array.from(newFolderSet),
    };
  }, [selectedFolderId, smartView, filteredBookmarks, folders]);

  // 统计「待整理」目录中尚未进入 AI 排队/审核的条目
  const inboxClassifiableIds = useMemo(() => {
    if (selectedFolderId !== 'inbox') return [] as string[];
    return filteredBookmarks
      .filter(
        (b) => b.aiStatus !== 'pending' && b.aiStatus !== 'processing' && b.aiStatus !== 'review',
      )
      .map((b) => b.id);
  }, [selectedFolderId, filteredBookmarks]);

  // 自动选中当前列表第一组（支持 selectedId 命中同帖聚合组内任意楼层）
  const activeGroup = useMemo<TopicBookmarkGroup | null>(() => {
    if (selectedId) {
      const inGroups = displayGroups.find((g) => g.items.some((b) => b.id === selectedId));
      if (inGroups) return inGroups;
      if (!isTrashView && smartView === 'all' && !selectedFolderId && !selectedTag) {
        const exact = bookmarks.find((b) => b.id === selectedId);
        if (exact) {
          const sameTopic = effectiveGroupByTopic
            ? bookmarks.filter((b) => b.topicId === exact.topicId)
            : [exact];
          return (
            groupBookmarksByTopic(sameTopic, { groupByTopic: effectiveGroupByTopic })[0] ?? null
          );
        }
      }
    }
    return displayGroups[0] ?? null;
  }, [
    selectedId,
    displayGroups,
    isTrashView,
    smartView,
    selectedFolderId,
    selectedTag,
    bookmarks,
    effectiveGroupByTopic,
  ]);

  const activeBookmark = activeGroup?.primary ?? null;

  // 分类筛选模式下检查同帖是否还有其他楼层散落在别的分类（提供一键统一入口）
  const otherFolderSiblings = useMemo(() => {
    if (isTrashView || !selectedFolderId || !activeGroup) return [] as BookmarkRecord[];
    return bookmarks.filter(
      (b) => b.topicId === activeGroup.topicId && b.folderId !== selectedFolderId,
    );
  }, [isTrashView, selectedFolderId, activeGroup, bookmarks]);

  const activeGroupSnapSig = activeGroup
    ? activeGroup.items
        .filter((b) => b.hasSnapshot)
        .map((b) => `${b.id}\u0001${b.snapshotSizeBytes}\u0001${b.updatedAt}`)
        .join('\u0002')
    : '';

  // 按需并行解压当前精读帖子（及同帖连读楼层）的离线快照
  useEffect(() => {
    if (!activeGroupSnapSig) {
      setGroupSnapshots({});
      setSnapshotLoading(false);
      return;
    }
    const targetIds = activeGroupSnapSig
      .split('\u0002')
      .map((entry) => entry.split('\u0001')[0])
      .filter((id): id is string => Boolean(id));
    if (targetIds.length === 0) {
      setGroupSnapshots({});
      setSnapshotLoading(false);
      return;
    }
    let active = true;
    setSnapshotLoading(true);
    void Promise.all(
      targetIds.map(async (id) => {
        const md = await getSnapshotMarkdown(id);
        return [id, md ?? ''] as const;
      }),
    )
      .then((entries) => {
        if (!active) return;
        const map: Record<string, string> = {};
        for (const [id, md] of entries) {
          map[id] = md;
        }
        setGroupSnapshots(map);
      })
      .finally(() => {
        if (active) setSnapshotLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeGroupSnapSig]);

  const snapshotMd = useMemo(() => {
    if (!activeGroup) return '';
    return buildCombinedTopicMarkdown(activeGroup.items, groupSnapshots);
  }, [activeGroup, groupSnapshots]);

  // 精读停留 3 秒自动标记已读（连读模式同步标已读该帖展示的全部未读楼层）
  const activeBookmarkId = activeBookmark?.id ?? null;
  const activeGroupKey = activeGroup?.key ?? null;
  const activeGroupUnreadSig = activeGroup
    ? activeGroup.items
        .filter((b) => b.readStatus === 'unread')
        .map((b) => b.id)
        .join(',')
    : '';

  useEffect(() => {
    if (isTrashView || !settings.autoMarkReadOnOpen || !activeGroupKey || !activeGroupUnreadSig) {
      return;
    }

    const idsToMark = activeGroupUnreadSig.split(',').filter(Boolean);
    if (idsToMark.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = () => {
      clear();
      if (document.visibilityState === 'hidden') return;
      timer = setTimeout(() => {
        if (isUnreadSmartViewRef.current) {
          setSessionReadIds((prev) => {
            const next = new Set(prev);
            for (const id of idsToMark) next.add(id);
            return next;
          });
        }
        void updateBookmarksReadStatusBatch(idsToMark, 'read');
      }, 3000);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        schedule();
      } else {
        clear();
      }
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clear();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isTrashView, activeGroupKey, activeGroupUnreadSig, settings.autoMarkReadOnOpen]);

  const visibleSelectedBookmarks = useMemo(
    () => filteredBookmarks.filter((b) => bulkSelectedIds.has(b.id)),
    [filteredBookmarks, bulkSelectedIds],
  );
  const visibleSelectedIds = useMemo(
    () => visibleSelectedBookmarks.map((b) => b.id),
    [visibleSelectedBookmarks],
  );
  const visibleSelectedGroupCount = useMemo(
    () => displayGroups.filter((g) => g.items.every((b) => bulkSelectedIds.has(b.id))).length,
    [displayGroups, bulkSelectedIds],
  );
  const allVisibleSelected =
    filteredBookmarks.length > 0 && visibleSelectedBookmarks.length === filteredBookmarks.length;

  // 多选模式键盘快捷键：Esc 退出，Ctrl/Cmd+A 全选当前列表
  useEffect(() => {
    if (!bulkMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (commandOpen || settingsOpen) return;
      const tagName = (e.target as HTMLElement | null)?.tagName;
      const inInput = tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT';

      if (e.key === 'Escape' && !inInput) {
        e.preventDefault();
        setBulkMode(false);
        setBulkSelectedIds(new Set());
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !inInput) {
        e.preventDefault();
        setBulkSelectedIds(new Set(filteredBookmarks.map((b) => b.id)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bulkMode, commandOpen, settingsOpen, filteredBookmarks]);

  const getItemKey = useCallback(
    (index: number) => {
      const group = displayGroups[index];
      if (!group) return index;
      if (isTrashView) return group.key;
      return pendingDeleteKeys.has(group.key) ? `pending:${group.key}` : group.key;
    },
    [displayGroups, isTrashView, pendingDeleteKeys],
  );

  const estimateItemSize = useCallback(
    (index: number) => {
      const group = displayGroups[index];
      if (group && !isTrashView && pendingDeleteKeys.has(group.key)) return 72;
      if (group?.isMultiPost) return 144;
      return isTrashView ? 136 : 124;
    },
    [displayGroups, isTrashView, pendingDeleteKeys],
  );

  const virtualizer = useVirtualizer({
    count: displayGroups.length,
    getScrollElement: () => listParentRef.current,
    getItemKey,
    estimateSize: estimateItemSize,
    overscan: 8,
  });

  const flash = useCallback((msg: string, undoRestoreIds?: string[]) => {
    setNotice({ text: msg, undoRestoreIds });
    setTimeout(
      () => {
        setNotice((curr) => (curr?.text === msg ? null : curr));
      },
      undoRestoreIds ? 5000 : 2600,
    );
  }, []);

  const exitBulkMode = () => {
    setBulkMode(false);
    setBulkSelectedIds(new Set());
  };

  const handleToggleBulkSelectGroup = (group: TopicBookmarkGroup) => {
    const ids = group.items.map((b) => b.id);
    setBulkSelectedIds((prev) => {
      const next = new Set(prev);
      const allChecked = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allChecked) {
          next.delete(id);
        } else {
          next.add(id);
        }
      }
      return next;
    });
  };

  const handleCardSelectClick = (e: MouseEvent, group: TopicBookmarkGroup) => {
    const item = group.primary;
    if (e.shiftKey) {
      e.preventDefault();
      const anchorKey = lastClickedGroupKeyRef.current ?? activeGroup?.key ?? group.key;
      const anchorIdx = displayGroups.findIndex((g) => g.key === anchorKey);
      const currentIdx = displayGroups.findIndex((g) => g.key === group.key);
      setBulkMode(true);
      if (anchorIdx !== -1 && currentIdx !== -1) {
        const start = Math.min(anchorIdx, currentIdx);
        const end = Math.max(anchorIdx, currentIdx);
        setBulkSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = start; i <= end; i++) {
            const targetGroup = displayGroups[i];
            if (!targetGroup) continue;
            for (const b of targetGroup.items) next.add(b.id);
          }
          return next;
        });
      } else {
        handleToggleBulkSelectGroup(group);
      }
      lastClickedGroupKeyRef.current = group.key;
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setBulkMode(true);
      handleToggleBulkSelectGroup(group);
      lastClickedGroupKeyRef.current = group.key;
      return;
    }

    if (bulkMode) {
      handleToggleBulkSelectGroup(group);
      setSelectedId(item.id);
      lastClickedGroupKeyRef.current = group.key;
      return;
    }

    // 若当前有搜索词且只命中了该帖非主楼层，点开卡片时自动滚动到首个命中楼层
    if (group.isMultiPost && searchMatchedIds && !searchMatchedIds.has(item.id)) {
      const firstMatched = group.items.find((b) => searchMatchedIds.has(b.id));
      if (firstMatched) {
        pendingScrollFloorIdRef.current = firstMatched.id;
      }
    }
    setSelectedId(item.id);
    lastClickedGroupKeyRef.current = group.key;
  };

  const handleBulkSelectAllToggle = () => {
    if (allVisibleSelected) {
      setBulkSelectedIds(new Set());
    } else {
      setBulkSelectedIds(new Set(filteredBookmarks.map((b) => b.id)));
    }
  };

  const handleBulkInvertSelection = () => {
    setBulkSelectedIds((prev) => {
      const next = new Set<string>();
      for (const item of filteredBookmarks) {
        if (!prev.has(item.id)) next.add(item.id);
      }
      return next;
    });
  };

  const handleBulkMoveFolder = async (folderId: string) => {
    if (visibleSelectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const moved = await moveBookmarksFolderBatch(visibleSelectedIds, folderId);
      const folderName = foldersMap.get(folderId)?.name ?? folderId;
      exitBulkMode();
      flash(
        moved > 0
          ? `已将 ${moved} 篇收藏移动到「${folderName}」`
          : `所选收藏已在「${folderName}」中`,
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkOpenOriginals = async (targets: BookmarkRecord[]) => {
    if (targets.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await sendMessage('openBackgroundTabs', {
        urls: targets.map((b) => b.url),
      });
      let markedRead = 0;
      if (settings.autoMarkReadOnOpen) {
        const targetTopics = new Set(targets.map((b) => b.topicId));
        const unreadSource = effectiveGroupByTopic
          ? visibleSelectedBookmarks.filter((b) => targetTopics.has(b.topicId))
          : targets;
        const unreadIds = unreadSource.filter((b) => b.readStatus === 'unread').map((b) => b.id);
        if (unreadIds.length > 0) {
          markedRead = await updateBookmarksReadStatusBatch(unreadIds, 'read');
          if (!selectedFolderId && smartView === 'unread') {
            setSessionReadIds((prev) => {
              const copy = new Set(prev);
              for (const id of unreadIds) copy.add(id);
              return copy;
            });
          }
        }
      }
      const dedupeSuffix =
        effectiveGroupByTopic && targets.length < visibleSelectedBookmarks.length
          ? '（同帖已自动去重）'
          : '';
      const readSuffix = markedRead > 0 ? `，并将 ${markedRead} 条标为已读` : '';
      flash(`已在后台打开 ${res.opened} 篇原帖${dedupeSuffix}${readSuffix}`);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkAddTags = async (tags: string[]) => {
    if (visibleSelectedIds.length === 0 || tags.length === 0) return;
    setBulkBusy(true);
    try {
      const updated = await updateBookmarksTagsBatch(visibleSelectedIds, { addTags: tags });
      flash(updated > 0 ? `已为 ${updated} 篇收藏添加标签` : '所选收藏已包含这些标签');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkRemoveTags = async (tags: string[]) => {
    if (visibleSelectedIds.length === 0 || tags.length === 0) return;
    setBulkBusy(true);
    try {
      const updated = await updateBookmarksTagsBatch(visibleSelectedIds, { removeTags: tags });
      flash(updated > 0 ? `已从 ${updated} 篇收藏移除标签` : '所选收藏未包含该标签');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkSetReadStatus = async (readStatus: ReadStatus) => {
    if (visibleSelectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const updated = await updateBookmarksReadStatusBatch(visibleSelectedIds, readStatus);
      flash(
        updated > 0
          ? `已将 ${updated} 篇收藏标为${readStatus === 'read' ? '已读' : '未读'}`
          : `所选收藏均已是${readStatus === 'read' ? '已读' : '未读'}状态`,
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkSetStarred = async (starred: boolean) => {
    if (visibleSelectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const updated = await updateBookmarksStarBatch(visibleSelectedIds, starred);
      flash(
        updated > 0
          ? `已为 ${updated} 篇收藏${starred ? '加星标' : '取消星标'}`
          : '所选收藏无需变更星标状态',
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkAiClassify = async () => {
    if (visibleSelectedIds.length === 0) return;
    if (!isLlmConfigured(settings.llm)) {
      openSettingsModal('llm');
      flash('请先配置大模型接口与 API Key（本地 Ollama 可留空 Key）');
      return;
    }
    setBulkBusy(true);
    try {
      const res = await sendMessage('enqueueAiClassify', {
        bookmarkIds: visibleSelectedIds,
        mode: 'review',
      });
      const count = res.queued;
      exitBulkMode();
      flash(count ? `已将所选 ${count} 篇加入 AI 审核队列` : '所选收藏已在队列中');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkExportMarkdown = async () => {
    if (visibleSelectedBookmarks.length === 0) return;
    setBulkBusy(true);
    try {
      const md = await exportBookmarksToObsidianMarkdown(visibleSelectedBookmarks, folders);
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dokeep-selected-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      flash(`已导出所选 ${visibleSelectedBookmarks.length} 篇为 Obsidian Markdown`);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkSoftDelete = async () => {
    if (visibleSelectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const movedIds = await softDeleteBookmarksBatch(visibleSelectedIds);
      if (selectedId && movedIds.includes(selectedId)) setSelectedId(null);
      exitBulkMode();
      if (movedIds.length > 0) {
        flash(`已将 ${movedIds.length} 篇收藏移入回收站`, movedIds);
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const handleUndoBulkDelete = async (ids: string[]) => {
    const count = await restoreBookmarksBatch(ids);
    if (count > 0) {
      flash(`已撤销删除，恢复 ${count} 篇收藏`);
    }
  };

  const handleBulkRestore = async () => {
    if (visibleSelectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const count = await restoreBookmarksBatch(visibleSelectedIds);
      if (selectedId && visibleSelectedIds.includes(selectedId)) setSelectedId(null);
      exitBulkMode();
      flash(`已从回收站恢复 ${count} 篇收藏`);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkPermanentDelete = async () => {
    if (visibleSelectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await permanentlyDeleteBookmarksBatch(visibleSelectedIds);
      if (res.deletedNativeIds && res.deletedNativeIds.length > 0) {
        await appendIgnoredNativeBookmarkIds(res.deletedNativeIds);
      }
      if (selectedId && visibleSelectedIds.includes(selectedId)) setSelectedId(null);
      exitBulkMode();
      const freed =
        res.freedSnapshotBytes > 0 ? `，释放快照 ${formatBytes(res.freedSnapshotBytes)}` : '';
      flash(`已永久删除 ${res.deletedCount} 篇收藏${freed}`);
    } finally {
      setBulkBusy(false);
    }
  };

  const openSettingsModal = (tab: SettingsTabKey = 'review') => {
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

  const toggleGroupByTopic = async () => {
    const next = await patchSettings({ groupByTopic: !settings.groupByTopic });
    setSettings(next);
    flash(next.groupByTopic ? '已切换为按原帖合并楼层' : '已切换为按楼层平铺展示');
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

  const handleChangeGroupFolder = async (group: TopicBookmarkGroup, folderId: string) => {
    const folderName = foldersMap.get(folderId)?.name ?? folderId;
    if (group.isMultiPost) {
      await moveBookmarksFolderBatch(
        group.items.map((b) => b.id),
        folderId,
      );
      flash(`已将该帖 ${group.items.length} 个楼层移至「${folderName}」`);
      return;
    }
    await moveBookmarksFolderBatch([group.primary.id], folderId);
    flash('已更新分类');
  };

  const handleUnifyTopicToFolder = async (topicId: number, folderId: string) => {
    const moved = await unifyTopicBookmarksFolder(topicId, folderId);
    const folderName = foldersMap.get(folderId)?.name ?? folderId;
    if (moved > 0) {
      flash(`已将该帖其余 ${moved} 个楼层统一归入「${folderName}」`);
    }
  };

  const handleAddTag = async (bookmark: BookmarkRecord) => {
    const trimmed = newTagText.trim();
    if (!trimmed) return;
    const res = await addTagToBookmark(bookmark.id, trimmed);
    setNewTagText('');
    setAddingTag(false);
    if (res.addedTag && res.addedTag !== trimmed.replace(/^#+/, '').trim()) {
      flash(`已自动对齐规范标签 #${res.addedTag}`);
    }
  };

  const handlePromoteDiscourseTag = async (bookmark: BookmarkRecord, tag: string) => {
    const res = await addTagToBookmark(bookmark.id, tag);
    if (res.addedTag) {
      flash(`已转为个人标签 #${res.addedTag}`);
    }
  };

  const handleRemoveGroupTag = async (group: TopicBookmarkGroup, tagToRemove: string) => {
    if (group.isMultiPost) {
      await updateBookmarksTagsBatch(
        group.items.map((b) => b.id),
        { removeTags: [tagToRemove] },
      );
      return;
    }
    await updateBookmarksTagsBatch([group.primary.id], { removeTags: [tagToRemove] });
  };

  const handleToggleGroupRead = async (group: TopicBookmarkGroup) => {
    const next: ReadStatus = group.hasUnread ? 'read' : 'unread';
    const ids = group.items.map((b) => b.id);
    if (!selectedFolderId && smartView === 'unread') {
      setSessionReadIds((prev) => {
        const copy = new Set(prev);
        for (const id of ids) {
          if (next === 'read') {
            copy.add(id);
          } else {
            copy.delete(id);
          }
        }
        return copy;
      });
    }
    await updateBookmarksReadStatusBatch(ids, next);
  };

  const handleOpenOriginalPost = useCallback(
    (bookmark: BookmarkRecord, group?: TopicBookmarkGroup) => {
      if (!settings.autoMarkReadOnOpen) return;
      const targets = group ? group.items : [bookmark];
      const unreadIds = targets.filter((b) => b.readStatus === 'unread').map((b) => b.id);
      if (unreadIds.length === 0) return;
      if (!selectedFolderId && smartView === 'unread') {
        setSessionReadIds((prev) => {
          const copy = new Set(prev);
          for (const id of unreadIds) copy.add(id);
          return copy;
        });
      }
      void updateBookmarksReadStatusBatch(unreadIds, 'read');
    },
    [settings.autoMarkReadOnOpen, selectedFolderId, smartView],
  );

  const handleMarkAllRead = async () => {
    const targetIds = filteredBookmarks.filter((b) => b.readStatus === 'unread').map((b) => b.id);
    const updated = await markAllBookmarksRead(targetIds.length > 0 ? targetIds : undefined);
    setSessionReadIds(new Set());
    if (updated > 0) {
      flash(`已将 ${updated} 篇未读收藏全部标为已读`);
    } else {
      flash('当前已全部是已读状态');
    }
  };

  const handleBatchApproveReview = async (onlyExistingFolders: boolean) => {
    if (reviewBatchMeta.reviewIds.length === 0) return;
    setBatchReviewBusy(true);
    try {
      const res = await applyAiSuggestionsBatch(reviewBatchMeta.reviewIds, {
        allowCreateFolder: !onlyExistingFolders,
        onlyExistingFolders,
      });
      if (res.appliedCount === 0) {
        flash('没有可采纳的已有分类条目，请点击“一键全部采纳”或“逐条审核”');
      } else {
        const createdText =
          res.createdFolders.length > 0 ? `，新建分类：${res.createdFolders.join('、')}` : '';
        flash(`已批量采纳 ${res.appliedCount} 条 AI 建议${createdText}`);
      }
    } finally {
      setBatchReviewBusy(false);
    }
  };

  const handleBatchDismissReview = async () => {
    if (reviewBatchMeta.reviewIds.length === 0) return;
    setBatchReviewBusy(true);
    try {
      const count = await dismissAiSuggestionsBatch(reviewBatchMeta.reviewIds);
      flash(`已忽略 ${count} 条待审核建议`);
    } finally {
      setBatchReviewBusy(false);
    }
  };

  const handleBatchClassifyInbox = async () => {
    if (inboxClassifiableIds.length === 0) {
      flash('当前待整理目录暂无可排队条目');
      return;
    }
    if (!isLlmConfigured(settings.llm)) {
      openSettingsModal('llm');
      flash('请先配置大模型接口与 API Key（本地 Ollama 可留空 Key）');
      return;
    }
    const res = await sendMessage('enqueueAiClassify', {
      bookmarkIds: inboxClassifiableIds,
      mode: 'review',
    });
    flash(res.queued ? `已将 ${res.queued} 条待整理加入 AI 审核队列` : '所选收藏已在队列中');
  };

  const handleToggleStar = useCallback(
    async (bookmark: BookmarkRecord) => {
      const next = await toggleBookmarkStar(bookmark.id);
      flash(next ? '已加入星标精选' : '已取消星标');
    },
    [flash],
  );

  const handleToggleGroupStar = useCallback(
    async (group: TopicBookmarkGroup) => {
      if (!group.isMultiPost) {
        await handleToggleStar(group.primary);
        return;
      }
      if (group.hasStarred) {
        const starredIds = group.items.filter((b) => b.starred).map((b) => b.id);
        await updateBookmarksStarBatch(starredIds, false);
        flash('已取消本帖星标');
      } else {
        await toggleBookmarkStar(group.primary.id);
        flash('已加入星标精选');
      }
    },
    [flash, handleToggleStar],
  );

  const handleReclassify = async (bookmarkId: string) => {
    const { queued } = await sendMessage('enqueueAiClassify', {
      bookmarkIds: [bookmarkId],
      mode: 'auto',
    });
    flash(queued ? '已加入 AI 分类队列' : '已在 AI 队列中');
  };

  const handleReclassifyGroup = async (group: TopicBookmarkGroup) => {
    const ids = group.items.map((b) => b.id);
    const { queued } = await sendMessage('enqueueAiClassify', { bookmarkIds: ids, mode: 'auto' });
    flash(queued ? `已将本帖 ${queued} 个楼层加入 AI 分类队列` : '已在 AI 队列中');
  };

  const handleApproveInlineSuggestion = async (bookmark: BookmarkRecord) => {
    if (!bookmark.aiSuggestion) return;
    await applyAiSuggestionToBookmark(bookmark.id, bookmark.aiSuggestion, {
      allowCreateFolder: true,
    });
    flash('已采纳 AI 分类建议');
  };

  const handleSoftDeleteGroup = (group: TopicBookmarkGroup) => {
    pendingDeleteTargetsRef.current.set(
      group.key,
      group.items.map((b) => b.id),
    );
    scheduleDelete(group.key);
  };

  const handleCancelGroupDelete = (groupKey: string) => {
    pendingDeleteTargetsRef.current.delete(groupKey);
    cancelDelete(groupKey);
  };

  const handleDeleteSingleFloor = async (floor: BookmarkRecord) => {
    await softDeleteBookmark(floor.id);
    flash(`已将 ${buildFloorLabel(floor.postNumber)} 移入回收站`, [floor.id]);
  };

  const handleSaveFloorNote = async (floorId: string, note: string) => {
    await updateBookmarkNote(floorId, note);
    flash('已保存楼层批注');
  };

  const handleRestoreBookmark = async (bookmarkId: string) => {
    const ok = await restoreBookmark(bookmarkId);
    if (ok) {
      if (isTrashView && selectedId === bookmarkId) setSelectedId(null);
      flash('已从回收站恢复到原分类');
    }
  };

  const handlePermanentDeleteBookmark = async (bookmarkId: string) => {
    const res = await deleteBookmark(bookmarkId);
    if (res.wasNative) {
      await appendIgnoredNativeBookmarkIds([bookmarkId]);
    }
    if (selectedId === bookmarkId) setSelectedId(null);
    flash('已永久彻底删除收藏与离线快照');
  };

  const handleRestoreAllTrash = async () => {
    if (trashBookmarks.length === 0) return;
    setTrashBusy(true);
    try {
      const count = await restoreBookmarksBatch();
      setSelectedId(null);
      setConfirmEmptyTrash(false);
      flash(`已恢复 ${count} 篇回收站收藏`);
    } finally {
      setTrashBusy(false);
    }
  };

  const handleEmptyTrash = async () => {
    setTrashBusy(true);
    try {
      const res = await emptyTrash();
      if (res.deletedNativeIds && res.deletedNativeIds.length > 0) {
        await appendIgnoredNativeBookmarkIds(res.deletedNativeIds);
      }
      setSelectedId(null);
      setConfirmEmptyTrash(false);
      const freedText =
        res.freedSnapshotBytes > 0 ? `，释放快照 ${formatBytes(res.freedSnapshotBytes)}` : '';
      flash(`已清空回收站（永久删除 ${res.deletedCount} 篇${freedText}）`);
    } finally {
      setTrashBusy(false);
    }
  };

  const handleTrashRetentionChange = async (days: number) => {
    const next = await patchSettings({ trashRetentionDays: days });
    setSettings(next);
    const purged = await purgeExpiredTrash(days);
    if (days <= 0) {
      flash('已关闭回收站自动清除（仅手动清空）');
    } else if (purged.deletedCount > 0) {
      flash(`已设为 ${days} 天自动清除，并顺手清理了 ${purged.deletedCount} 篇超期条目`);
    } else {
      flash(`已设回收站 ${days} 天后自动清除`);
    }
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

  const tocHeadings = useMemo(() => extractMarkdownHeadings(snapshotMd), [snapshotMd]);
  const hasToc = tocHeadings.length >= 3;

  // 切帖时同步个人批注、重置阅读进度条与收起浮层（切换前先刷盘未保存批注防丢字）
  const activeBookmarkNote = activeBookmark?.note ?? '';
  useEffect(() => {
    const prevId = noteOwnerIdRef.current;
    if (prevId && prevId !== activeBookmarkId && noteDirtyRef.current) {
      if (noteDebounceRef.current !== null) {
        clearTimeout(noteDebounceRef.current);
        noteDebounceRef.current = null;
      }
      noteDirtyRef.current = false;
      void updateBookmarkNote(prevId, noteDraftRef.current);
    }

    if (prevId !== activeBookmarkId) {
      noteOwnerIdRef.current = activeBookmarkId;
      noteDirtyRef.current = false;
      noteDraftRef.current = activeBookmarkNote;
      setNoteDraft(activeBookmarkNote);
      setNoteExpanded(Boolean(activeBookmarkNote));
      setMetaDetailsExpanded(false);
      setNoteSaveState('idle');
      setReadProgress(0);
      setTocOpen(false);
      setReaderMoreOpen(false);
      if (readerScrollRef.current) {
        readerScrollRef.current.scrollTop = 0;
      }
    } else if (!noteDirtyRef.current && activeBookmarkNote !== noteDraftRef.current) {
      noteDraftRef.current = activeBookmarkNote;
      setNoteDraft(activeBookmarkNote);
      if (activeBookmarkNote) setNoteExpanded(true);
    }
  }, [activeBookmarkId, activeBookmarkNote]);

  // 组件卸载前刷盘待保存批注
  useEffect(() => {
    return () => {
      if (noteDebounceRef.current !== null) {
        clearTimeout(noteDebounceRef.current);
      }
    };
  }, []);

  // 点击外部关闭精读顶栏「更多」菜单
  useEffect(() => {
    if (!readerMoreOpen) return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      if (readerMoreRef.current && !readerMoreRef.current.contains(e.target as Node)) {
        setReaderMoreOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [readerMoreOpen]);

  const handleReaderScroll = () => {
    const el = readerScrollRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) {
      setReadProgress(0);
      return;
    }
    setReadProgress(Math.min(1, Math.max(0, el.scrollTop / maxScroll)));
  };

  const handleJumpToHeading = (headingId: string) => {
    const container = readerScrollRef.current;
    const target = document.getElementById(headingId);
    if (!container || !target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - 16;
    container.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
  };

  const handleJumpToFloor = useCallback((floorId: string) => {
    const container = readerScrollRef.current;
    const target = document.getElementById(`dokeep-floor-${floorId}`);
    if (!container || !target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - 56;
    container.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
  }, []);

  // 通过 Hash 跳指定楼层或搜索命中非主楼层时，快照加载完自动平滑滚动到目标楼层
  useEffect(() => {
    const targetFloorId = pendingScrollFloorIdRef.current;
    if (!targetFloorId || snapshotLoading || !activeGroup?.isMultiPost) return;
    if (!activeGroup.items.some((b) => b.id === targetFloorId)) return;
    pendingScrollFloorIdRef.current = null;
    if (targetFloorId === activeGroup.primary.id) return;
    requestAnimationFrame(() => {
      handleJumpToFloor(targetFloorId);
    });
  }, [activeGroup, snapshotLoading, handleJumpToFloor]);

  const persistNoteNow = useCallback(async (bookmarkId: string, value: string) => {
    if (noteDebounceRef.current !== null) {
      clearTimeout(noteDebounceRef.current);
      noteDebounceRef.current = null;
    }
    noteDirtyRef.current = false;
    setNoteSaveState('saving');
    try {
      await updateBookmarkNote(bookmarkId, value);
      setNoteSaveState('saved');
      setTimeout(() => {
        setNoteSaveState((curr) => (curr === 'saved' ? 'idle' : curr));
      }, 1500);
    } catch {
      setNoteSaveState('idle');
    }
  }, []);

  const handleNoteChange = (bookmarkId: string, value: string) => {
    noteDraftRef.current = value;
    setNoteDraft(value);
    noteDirtyRef.current = true;
    setNoteSaveState('saving');
    if (noteDebounceRef.current !== null) {
      clearTimeout(noteDebounceRef.current);
    }
    noteDebounceRef.current = setTimeout(() => {
      void persistNoteNow(bookmarkId, value);
    }, 500);
  };

  const estimatedMinutes = Math.max(1, Math.round(snapshotMd.length / 450));

  // 精读区高频键盘流快捷键：J/K(↑/↓) 切帖、F 专注模式、S 星标、R 已读、O 打开原帖、Esc 退出专注或浮层
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (commandOpen || settingsOpen || bulkMode) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tagName = target?.tagName;
      if (
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (readerMoreOpen) {
          e.preventDefault();
          setReaderMoreOpen(false);
          return;
        }
        if (tocOpen) {
          e.preventDefault();
          setTocOpen(false);
          return;
        }
        if (focusMode) {
          e.preventDefault();
          setFocusMode(false);
        }
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'f' && activeBookmark) {
        e.preventDefault();
        setFocusMode((v) => !v);
        return;
      }

      if (lower === 'j' || e.key === 'ArrowDown') {
        if (displayGroups.length === 0) return;
        e.preventDefault();
        const idx = activeGroup ? displayGroups.findIndex((g) => g.key === activeGroup.key) : -1;
        const nextIdx = Math.min(displayGroups.length - 1, idx + 1);
        const nextGroup = displayGroups[nextIdx];
        if (nextGroup) {
          setSelectedId(nextGroup.primary.id);
          virtualizer.scrollToIndex(nextIdx, { align: 'auto' });
        }
        return;
      }

      if (lower === 'k' || e.key === 'ArrowUp') {
        if (displayGroups.length === 0) return;
        e.preventDefault();
        const idx = activeGroup ? displayGroups.findIndex((g) => g.key === activeGroup.key) : 0;
        const prevIdx = Math.max(0, idx - 1);
        const prevGroup = displayGroups[prevIdx];
        if (prevGroup) {
          setSelectedId(prevGroup.primary.id);
          virtualizer.scrollToIndex(prevIdx, { align: 'auto' });
        }
        return;
      }

      if (!activeGroup || !activeBookmark || isTrashView) return;

      if (lower === 's') {
        e.preventDefault();
        void handleToggleGroupStar(activeGroup);
        return;
      }

      if (lower === 'r') {
        e.preventDefault();
        const nextStatus: ReadStatus = activeGroup.hasUnread ? 'read' : 'unread';
        void updateBookmarksReadStatusBatch(
          activeGroup.items.map((b) => b.id),
          nextStatus,
        ).then(() => flash(nextStatus === 'read' ? '已标记为已读' : '已标记为未读'));
        return;
      }

      if (lower === 'o') {
        e.preventDefault();
        handleOpenOriginalPost(activeBookmark, activeGroup);
        window.open(activeBookmark.url, '_blank', 'noopener,noreferrer');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    commandOpen,
    settingsOpen,
    bulkMode,
    readerMoreOpen,
    tocOpen,
    focusMode,
    activeGroup,
    activeBookmark,
    displayGroups,
    isTrashView,
    handleOpenOriginalPost,
    handleToggleGroupStar,
    virtualizer,
    flash,
  ]);

  return (
    <div
      data-testid="vault-fullpage"
      data-focus-mode={focusMode ? 'true' : 'false'}
      className="flex h-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* 1. 左侧目录导航栏（最底层 --bg-base） */}
      {!focusMode && sidebarOpen && (
        <aside className="flex w-56 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-base)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-3">
            <div className="flex items-center gap-2">
              <VaultLogo className="h-7 w-7" />
              <div>
                <div className="text-xs font-semibold leading-tight">DoKeep</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  独立阅读库 · v{appVersion}
                </div>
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
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="text-[11px] font-medium tracking-wider text-[var(--text-muted)]">
                  视图
                </span>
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
                {
                  key: 'trash' as const,
                  label: '回收站',
                  count: trashBookmarks.length,
                  icon: Trash2,
                },
              ].map((item) => {
                const Icon = item.icon;
                const active = !selectedFolderId && smartView === item.key;
                const isStarNav = item.key === 'starred';
                const isHighlightCount =
                  item.count > 0 && (item.key === 'unread' || item.key === 'review');
                const countTone =
                  item.count === 0
                    ? 'text-[var(--text-muted)] opacity-35'
                    : active
                      ? isStarNav
                        ? 'text-amber-600 dark:text-amber-300'
                        : 'text-[var(--accent-text)]'
                      : isStarNav
                        ? 'text-amber-600 dark:text-amber-400'
                        : isHighlightCount
                          ? 'text-[var(--accent-text)]'
                          : 'text-[var(--text-muted)]';
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={`nav-${item.key}`}
                    onClick={() => {
                      setSelectedFolderId(null);
                      setSmartView(item.key);
                      setSessionReadIds(new Set());
                      setConfirmEmptyTrash(false);
                      exitBulkMode();
                    }}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 font-medium transition-colors duration-120 ease-out cursor-pointer',
                      active
                        ? isStarNav
                          ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                          : 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'text-[var(--text-secondary)] hover:bg-slate-200/50 dark:hover:bg-white/[0.04]',
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Icon
                        className={cn(
                          'h-3.5 w-3.5',
                          isStarNav && (active || item.count > 0)
                            ? 'fill-amber-400 text-amber-500'
                            : active
                              ? 'text-[var(--accent-text)]'
                              : 'text-[var(--text-muted)]',
                        )}
                      />
                      {item.label}
                    </span>
                    <span className={cn('text-[11px] font-medium tabular-nums', countTone)}>
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {settingsLoaded && (
              <NativeTaskPanel
                settings={settings}
                bookmarks={bookmarks}
                openSettings={openSettingsModal}
                flash={flash}
              />
            )}

            {/* 自定义分类目录（语义专属极简图标 + 空目录柔和降噪） */}
            <div className="space-y-0.5">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="text-[11px] font-medium tracking-wider text-[var(--text-muted)]">
                  分类目录
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="sidebar-manage-folders-btn"
                    onClick={() => openSettingsModal('folders')}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:underline cursor-pointer"
                  >
                    管理
                  </button>
                  <button
                    type="button"
                    aria-label="新建分类"
                    onClick={() => setCreatingFolder((v) => !v)}
                    className="rounded-md p-0.5 text-[var(--text-muted)] transition-colors duration-120 hover:bg-slate-200/60 hover:text-[var(--accent-text)] dark:hover:bg-white/[0.06] cursor-pointer"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                  </button>
                </div>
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
                const isEmpty = count === 0;
                return (
                  <div
                    key={folder.id}
                    className={cn(
                      'group flex items-center justify-between rounded-lg px-2.5 py-1.5 font-medium transition-all duration-120 ease-out',
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : cn(
                            'text-[var(--text-secondary)] hover:bg-slate-200/50 dark:hover:bg-white/[0.04]',
                            isEmpty && 'opacity-55 hover:opacity-100',
                          ),
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFolderId(folder.id);
                        setSessionReadIds(new Set());
                        exitBulkMode();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                    >
                      <FolderIcon
                        folderId={folder.id}
                        icon={folder.icon}
                        className={cn(
                          'h-3.5 w-3.5 shrink-0',
                          active ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]',
                        )}
                      />
                      <span className="truncate">{folder.name}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <span
                        className={cn(
                          'text-[11px] tabular-nums',
                          active
                            ? 'text-[var(--accent-text)]'
                            : isEmpty
                              ? 'text-[var(--text-muted)] opacity-55'
                              : 'text-[var(--text-muted)]',
                        )}
                      >
                        {count}
                      </span>
                      {!folder.isSystem && (
                        <button
                          type="button"
                          aria-label={`删除分类 ${folder.name}`}
                          onClick={() => void handleDeleteFolder(folder.id, folder.name)}
                          className="hidden rounded p-0.5 text-[var(--text-muted)] hover:text-rose-500 group-hover:inline-flex cursor-pointer"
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
                  <span className="text-[11px] font-medium tracking-wider text-[var(--text-muted)]">
                    热门标签
                  </span>
                  <div className="flex items-center gap-2">
                    {selectedTag && (
                      <button
                        type="button"
                        onClick={() => setSelectedTag(null)}
                        className="text-[11px] text-[var(--accent-text)] hover:underline cursor-pointer"
                      >
                        清除
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="sidebar-manage-tags-btn"
                      onClick={() => openSettingsModal('tags')}
                      className="text-[11px] text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:underline cursor-pointer"
                    >
                      管理
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1 px-1.5">
                  {topTags.map(([tag, count]) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        setSelectedTag(selectedTag === tag ? null : tag);
                        exitBulkMode();
                      }}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[11px] transition-colors duration-120 cursor-pointer',
                        selectedTag === tag
                          ? 'bg-[var(--accent)] text-white'
                          : 'bg-slate-200/60 text-[var(--text-secondary)] hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.11]',
                      )}
                    >
                      <span>#{tag}</span>
                      <span className="opacity-60">{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-[var(--border-subtle)] p-2.5 text-[11px] text-[var(--text-muted)]">
            <div className="px-1">
              快照 {stats.snapshotCount} 份 · {formatBytes(stats.snapshotCompressedBytes)}
            </div>
            <div className="flex items-center gap-1">
              <Button
                data-testid="vault-open-settings-btn"
                variant="outline"
                size="xs"
                className="flex-1"
                onClick={() => openSettingsModal('review')}
              >
                <Settings className="h-3.5 w-3.5" />
                管理与设置
              </Button>
              <Button
                data-testid="vault-open-help-btn"
                variant="outline"
                size="icon"
                aria-label="使用帮助与快捷键"
                title="使用帮助与快捷键"
                onClick={() => openSettingsModal('help')}
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="outline"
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
            </div>
          </div>
        </aside>
      )}

      {/* 2. 中间收藏列表栏（中间层 --bg-canvas） */}
      {!focusMode && (
        <section className="flex w-[320px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)] lg:w-[370px]">
          <div className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5">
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

            {bulkMode ? (
              <div
                data-testid="vault-bulk-header"
                className="flex items-center justify-between gap-2 rounded-lg bg-teal-50/90 px-2.5 py-1.5 text-[11px] dark:bg-teal-500/15"
              >
                <span className="font-semibold text-teal-800 dark:text-teal-200">
                  {displayGroups.length < filteredBookmarks.length
                    ? `已选 ${visibleSelectedGroupCount} / ${displayGroups.length} 帖（${visibleSelectedBookmarks.length} 条）`
                    : `已选 ${visibleSelectedBookmarks.length} / ${filteredBookmarks.length}`}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="vault-bulk-select-all"
                    onClick={handleBulkSelectAllToggle}
                    className="font-medium text-teal-700 hover:underline dark:text-teal-300 cursor-pointer"
                  >
                    {allVisibleSelected ? '全不选' : '全选'}
                  </button>
                  <button
                    type="button"
                    data-testid="vault-bulk-invert"
                    onClick={handleBulkInvertSelection}
                    className="text-slate-600 hover:text-teal-700 hover:underline dark:text-slate-300 dark:hover:text-teal-300 cursor-pointer"
                  >
                    反选
                  </button>
                  <button
                    type="button"
                    data-testid="vault-bulk-exit"
                    onClick={exitBulkMode}
                    className="rounded bg-white px-1.5 py-0.5 font-medium text-slate-600 shadow-2xs hover:text-slate-900 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white cursor-pointer"
                  >
                    完成
                  </button>
                </div>
              </div>
            ) : (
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
                  {isTrashView && (
                    <span
                      data-testid="trash-page-badge"
                      className="inline-flex items-center gap-1 font-semibold text-rose-600 dark:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                      回收站
                    </span>
                  )}
                  <span>
                    {displayGroups.length < filteredBookmarks.length
                      ? `共 ${displayGroups.length} 帖 · ${filteredBookmarks.length} 条`
                      : `共 ${filteredBookmarks.length} 篇`}
                  </span>
                </span>
                <div className="flex items-center gap-1.5">
                  {!isTrashView && (
                    <button
                      type="button"
                      data-testid="vault-group-toggle"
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
                        'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition cursor-pointer',
                        settings.groupByTopic
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'border-slate-200 text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300 dark:hover:border-teal-500 dark:hover:text-teal-300',
                      )}
                    >
                      {settings.groupByTopic ? (
                        <>
                          <Layers className="h-3 w-3" />
                          按帖
                        </>
                      ) : (
                        <>
                          <List className="h-3 w-3" />
                          平铺
                        </>
                      )}
                    </button>
                  )}
                  {filteredBookmarks.length > 0 && (
                    <button
                      type="button"
                      data-testid="vault-bulk-toggle"
                      title="进入批量多选（也可直接 Shift+点击 或 Ctrl+点击卡片）"
                      onClick={() => setBulkMode(true)}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 transition hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300 dark:hover:border-teal-500 dark:hover:text-teal-300 cursor-pointer"
                    >
                      <ListChecks className="h-3 w-3" />
                      多选
                    </button>
                  )}
                  {!isTrashView && (
                    <div className="inline-flex items-center gap-1">
                      <select
                        data-testid="vault-sort-select"
                        aria-label="排序方式"
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as BookmarkSortBy)}
                        className="rounded border border-slate-200 bg-transparent px-1.5 py-0.5 text-[11px] dark:border-slate-700"
                      >
                        <option value="createdAt">按收藏时间</option>
                        <option value="importedAt">按导入时间</option>
                        <option value="postCreatedAt">按发帖时间</option>
                        <option value="updatedAt">按最近修改</option>
                      </select>
                      <button
                        type="button"
                        data-testid="vault-sort-order-btn"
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
                        onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                        className="inline-flex h-[22px] w-[22px] items-center justify-center rounded border border-slate-200 text-slate-600 transition hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300 dark:hover:border-teal-500 dark:hover:text-teal-300 cursor-pointer"
                      >
                        {sortOrder === 'desc' ? (
                          <ArrowDownWideNarrow className="h-3 w-3" />
                        ) : (
                          <ArrowUpNarrowWide className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 后台 AI 并发整理实时进度提示条 */}
            {!isTrashView && aiProgressStats.total > 0 && (
              <div
                data-testid="ai-queue-progress-bar"
                className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/75 px-2.5 py-1.5 text-[11px] text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/12 dark:text-indigo-200"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 animate-pulse text-indigo-500 dark:text-indigo-300" />
                  <span className="truncate">
                    AI 整理中（进行 {aiProgressStats.processing} · 剩余 {aiProgressStats.total} 篇）
                  </span>
                </span>
                <button
                  type="button"
                  data-testid="ai-queue-resume-btn"
                  title="立即唤醒后台队列继续处理"
                  onClick={() => {
                    void sendMessage('processAiQueue', undefined);
                    flash('已唤醒后台 AI 整理队列');
                  }}
                  className="shrink-0 font-medium text-indigo-700 hover:underline dark:text-indigo-300 cursor-pointer"
                >
                  续跑
                </button>
              </div>
            )}

            {/* 回收站自动清理周期与一键清空控制条 */}
            {isTrashView && (
              <div
                data-testid="trash-action-bar"
                className="space-y-2 rounded-lg border border-rose-200/80 bg-rose-50/70 p-2 text-[11px] dark:border-rose-500/30 dark:bg-rose-500/10"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-slate-600 dark:text-slate-300">自动清除</span>
                  <select
                    aria-label="回收站自动清除周期"
                    data-testid="trash-retention-select"
                    value={settings.trashRetentionDays}
                    onChange={(e) => void handleTrashRetentionChange(Number(e.target.value))}
                    className="h-6 rounded border border-slate-200 bg-white px-1.5 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    {TRASH_RETENTION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {trashBookmarks.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <Button
                      data-testid="vault-trash-restore-all"
                      variant="outline"
                      size="xs"
                      disabled={trashBusy}
                      onClick={() => void handleRestoreAllTrash()}
                    >
                      <RotateCcw className="h-3 w-3" />
                      全部恢复
                    </Button>
                    <Button
                      data-testid="vault-trash-empty-btn"
                      variant="danger"
                      size="xs"
                      disabled={trashBusy}
                      onClick={() => setConfirmEmptyTrash((v) => !v)}
                    >
                      <Trash2 className="h-3 w-3" />
                      一键清空
                    </Button>
                  </div>
                )}

                {confirmEmptyTrash && trashBookmarks.length > 0 && (
                  <div
                    data-testid="vault-trash-empty-confirm"
                    className="flex items-center justify-between gap-2 rounded-md border border-rose-300 bg-white/90 px-2 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/40 dark:bg-slate-950/90 dark:text-rose-300"
                  >
                    <span>将永久删除 {trashBookmarks.length} 篇与快照</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        data-testid="vault-trash-confirm-empty"
                        variant="danger"
                        size="xs"
                        disabled={trashBusy}
                        onClick={() => void handleEmptyTrash()}
                      >
                        确认清空
                      </Button>
                      <Button variant="ghost" size="xs" onClick={() => setConfirmEmptyTrash(false)}>
                        取消
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 未读待看快捷条 */}
            {!selectedFolderId && smartView === 'unread' && unreadCount > 0 && (
              <div
                data-testid="unread-action-bar"
                className="flex items-center justify-between gap-2 rounded-lg bg-slate-100/90 px-2.5 py-1.5 text-[11px] dark:bg-slate-900"
              >
                <span className="truncate text-slate-500 dark:text-slate-400">
                  {settings.autoMarkReadOnOpen
                    ? '精读 3 秒或打开原帖自动已读'
                    : '自动已读已关闭（需手动标记）'}
                </span>
                <Button
                  data-testid="vault-mark-all-read"
                  variant="outline"
                  size="xs"
                  onClick={() => void handleMarkAllRead()}
                  className="shrink-0"
                >
                  <CheckCheck className="h-3 w-3" />
                  全部标为已读
                </Button>
              </div>
            )}

            {/* AI 待审核顶部批量操作条 */}
            {!selectedFolderId &&
              smartView === 'review' &&
              reviewBatchMeta.reviewIds.length > 0 && (
                <div
                  data-testid="review-batch-bar"
                  className="space-y-1.5 rounded-lg border border-amber-200/80 bg-amber-50/80 p-2 text-[11px] dark:border-amber-500/30 dark:bg-amber-500/10"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-amber-900 dark:text-amber-200">
                      待审核 {reviewBatchMeta.reviewIds.length} 条
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openSettingsModal('review')}
                        className="text-[10px] text-amber-800 hover:underline dark:text-amber-300 cursor-pointer"
                      >
                        逐条审
                      </button>
                      <span className="text-amber-400">·</span>
                      <button
                        type="button"
                        data-testid="vault-review-dismiss-all"
                        disabled={batchReviewBusy}
                        onClick={() => void handleBatchDismissReview()}
                        className="text-[10px] text-slate-500 hover:text-rose-600 hover:underline dark:text-slate-400 cursor-pointer"
                      >
                        全部忽略
                      </button>
                    </div>
                  </div>

                  {reviewBatchMeta.newFolderNames.length > 0 && (
                    <div className="truncate text-[10px] text-amber-800/90 dark:text-amber-300/90">
                      将新建目录：{reviewBatchMeta.newFolderNames.join('、')}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      data-testid="vault-review-approve-all"
                      variant="primary"
                      size="xs"
                      disabled={batchReviewBusy}
                      onClick={() => void handleBatchApproveReview(false)}
                    >
                      <CheckCheck className="h-3 w-3" />
                      {batchReviewBusy ? '处理中…' : '一键全部采纳'}
                    </Button>
                    {reviewBatchMeta.newFolderNames.length > 0 &&
                      reviewBatchMeta.existingFolderCount > 0 && (
                        <Button
                          data-testid="vault-review-approve-existing"
                          variant="outline"
                          size="xs"
                          disabled={batchReviewBusy}
                          onClick={() => void handleBatchApproveReview(true)}
                        >
                          仅采纳已有 ({reviewBatchMeta.existingFolderCount})
                        </Button>
                      )}
                  </div>
                </div>
              )}

            {/* 待整理目录顶部一键 AI 整理条 */}
            {selectedFolderId === 'inbox' && inboxClassifiableIds.length > 0 && (
              <div
                data-testid="inbox-batch-ai-bar"
                className="flex items-center justify-between gap-2 rounded-lg border border-teal-200/80 bg-teal-50/70 px-2.5 py-1.5 text-[11px] dark:border-teal-500/30 dark:bg-teal-500/10"
              >
                <span className="truncate text-teal-900 dark:text-teal-200">
                  可整理 {inboxClassifiableIds.length} 篇（结果进审核台）
                </span>
                <Button
                  data-testid="vault-inbox-batch-ai"
                  variant="primary"
                  size="xs"
                  onClick={() => void handleBatchClassifyInbox()}
                  className="shrink-0"
                >
                  <Sparkles className="h-3 w-3" />
                  一键 AI 整理
                </Button>
              </div>
            )}
          </div>

          {/* 虚拟滚动列表 */}
          <div ref={listParentRef} className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
            {displayGroups.length === 0 ? (
              !selectedFolderId && smartView === 'starred' ? (
                <EmptyState
                  compact
                  icon={<Star className="h-5 w-5 text-amber-500" />}
                  title="还没有星标精选帖子"
                  description="在任意收藏卡片或精读页点击星标图标，即可将高价值干货收入这里"
                />
              ) : isTrashView ? (
                <EmptyState
                  compact
                  icon={<Trash2 className="h-5 w-5 text-slate-400" />}
                  title="回收站是空的"
                  description="删除的帖子会先暂存在这里，支持随时恢复、定时自动清除或一键清空"
                />
              ) : (
                <EmptyState
                  compact
                  icon={<Inbox className="h-5 w-5" />}
                  title="当前筛选条件下暂无收藏"
                />
              )
            ) : (
              <div
                style={{
                  height: `${virtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                {virtualizer.getVirtualItems().map((row) => {
                  const group = displayGroups[row.index];
                  if (!group) return null;
                  const item = group.primary;
                  const isSelected = activeGroup?.key === group.key;
                  const isBulkChecked =
                    bulkMode && group.items.every((b) => bulkSelectedIds.has(b.id));
                  const folder = foldersMap.get(item.folderId);
                  const visibleItemTags = group.mergedTags.slice(0, 3);
                  const extraItemTagCount = Math.max(
                    0,
                    group.mergedTags.length - visibleItemTags.length,
                  );
                  const isPendingDelete = !isTrashView && pendingDeleteKeys.has(group.key);
                  const floorsBrief = group.isMultiPost ? formatGroupFloorsBrief(group.items) : '';
                  const matchedFloors =
                    group.isMultiPost && searchMatchedIds
                      ? group.items.filter((b) => searchMatchedIds.has(b.id))
                      : [];
                  const isGroupRead = !group.hasUnread;

                  return (
                    <div
                      key={row.key}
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
                      {isPendingDelete ? (
                        <PendingDeleteCard
                          title={item.title}
                          count={group.items.length}
                          durationMs={deleteDelayMs}
                          onUndo={() => handleCancelGroupDelete(group.key)}
                          onCommitNow={() => commitDelete(group.key)}
                        />
                      ) : (
                        <div
                          data-testid="vault-list-item"
                          data-topic-id={group.topicId}
                          data-floor-count={group.items.length}
                          data-bulk-checked={isBulkChecked ? 'true' : 'false'}
                          className={cn(
                            'group relative overflow-hidden rounded-xl border transition-colors duration-120 ease-out',
                            bulkMode
                              ? isBulkChecked
                                ? isTrashView
                                  ? 'border-rose-500/60 bg-rose-500/10'
                                  : 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]'
                              : isSelected
                                ? 'border-[var(--border-strong)] bg-[var(--bg-surface-hover)] shadow-xs'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                          )}
                        >
                          {/* 选中态左侧 3px 状态竖条（克制替代整圈亮描边） */}
                          {!bulkMode && isSelected && (
                            <span
                              aria-hidden="true"
                              className={cn(
                                'absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full',
                                isTrashView ? 'bg-rose-500' : 'bg-[var(--accent)]',
                              )}
                            />
                          )}

                          <button
                            type="button"
                            onClick={(e) => handleCardSelectClick(e, group)}
                            className={cn(
                              'flex w-full items-start gap-2.5 p-3 text-left cursor-pointer',
                              !bulkMode && 'pr-14',
                            )}
                          >
                            {bulkMode && (
                              <span
                                data-testid="vault-item-checkbox"
                                aria-hidden="true"
                                className={cn(
                                  'mt-0.5 shrink-0 transition-colors duration-120',
                                  isBulkChecked
                                    ? isTrashView
                                      ? 'text-rose-500'
                                      : 'text-[var(--accent-text)]'
                                    : 'text-[var(--text-muted)] opacity-50',
                                )}
                              >
                                {isBulkChecked ? (
                                  <CheckSquare className="h-4 w-4" />
                                ) : (
                                  <Square className="h-4 w-4" />
                                )}
                              </span>
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="flex items-start justify-between gap-2">
                                <span
                                  className={cn(
                                    'line-clamp-2 text-[14px] font-semibold leading-snug transition-colors duration-120',
                                    !bulkMode && isSelected
                                      ? isTrashView
                                        ? 'text-rose-600 dark:text-rose-300'
                                        : 'text-[var(--accent-text)]'
                                      : isGroupRead
                                        ? 'text-[var(--text-secondary)]'
                                        : 'text-[var(--text-primary)]',
                                  )}
                                >
                                  {item.title}
                                </span>
                                {group.isMultiPost ? (
                                  <span
                                    data-testid="vault-group-floor-badge"
                                    title={`已合并同帖 ${group.items.length} 个楼层：${floorsBrief}`}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]"
                                  >
                                    <Layers className="h-3 w-3" />
                                    {group.items.length}楼
                                  </span>
                                ) : (
                                  item.postNumber > 1 && (
                                    <Badge tone="indigo">#{item.postNumber}</Badge>
                                  )
                                )}
                              </div>

                              {group.isMultiPost && (
                                <div
                                  data-testid="vault-group-floors-brief"
                                  className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--accent-text)] opacity-85"
                                >
                                  <span className="truncate">{floorsBrief}</span>
                                  {matchedFloors.length > 0 &&
                                    matchedFloors.length < group.items.length && (
                                      <span className="rounded bg-[var(--accent-soft)] px-1 py-0.2 text-[10px]">
                                        命中{' '}
                                        {matchedFloors
                                          .slice(0, 2)
                                          .map((b) => buildFloorLabel(b.postNumber))
                                          .join('·')}
                                      </span>
                                    )}
                                </div>
                              )}

                              {(item.summary || item.excerpt || item.legacySummary) && (
                                <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-muted)]">
                                  {item.summary || item.excerpt || item.legacySummary}
                                </p>
                              )}

                              <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--text-muted)]">
                                <div className="flex flex-wrap items-center gap-1">
                                  <FolderChip
                                    folderId={folder?.id ?? item.folderId}
                                    icon={folder?.icon}
                                    name={folder?.name ?? '待整理'}
                                  />
                                  <span
                                    data-testid="vault-item-source"
                                    className="rounded-[6px] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
                                  >
                                    {formatBookmarkSourcesSummary(group.items)}
                                  </span>
                                  {isTrashView && item.deletedAt && (
                                    <Badge tone="rose">
                                      {formatTrashRemaining(
                                        item.deletedAt,
                                        settings.trashRetentionDays,
                                      )}
                                    </Badge>
                                  )}
                                  {!isTrashView && group.hasReview && (
                                    <Badge tone="indigo">待审核</Badge>
                                  )}
                                  {!isTrashView && group.hasDeletedAlive && (
                                    <Badge tone="rose">404</Badge>
                                  )}
                                  {!selectedFolderId && smartView === 'unread' && isGroupRead && (
                                    <Badge tone="emerald">已读</Badge>
                                  )}
                                  {visibleItemTags.length > 0
                                    ? visibleItemTags.map((tag) => (
                                        <span
                                          key={tag}
                                          className="rounded-[6px] bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-white/[0.05] dark:text-slate-400"
                                        >
                                          #{tag}
                                        </span>
                                      ))
                                    : group.mergedDiscourseTags.slice(0, 3).map((tag) => (
                                        <span
                                          key={`orig-${tag}`}
                                          data-testid="vault-discourse-fallback-tag"
                                          title="原帖标签（辅助展示）"
                                          className="rounded-[6px] border border-dashed border-[var(--border-strong)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                                        >
                                          #{tag}
                                        </span>
                                      ))}
                                  {extraItemTagCount > 0 && (
                                    <span className="px-0.5 text-[10px] text-[var(--text-muted)]">
                                      +{extraItemTagCount}
                                    </span>
                                  )}
                                </div>
                                {(() => {
                                  const groupImportedAt =
                                    sortBy === 'importedAt' && sortOrder === 'asc'
                                      ? group.earliestImportedAt
                                      : group.latestImportedAt;
                                  return (
                                    <span
                                      data-testid="vault-item-time"
                                      className="shrink-0 text-[11px] opacity-75"
                                      title={
                                        isTrashView && item.deletedAt
                                          ? `删除于 ${new Date(item.deletedAt).toLocaleString('zh-CN')}`
                                          : sortBy === 'importedAt'
                                            ? groupImportedAt !== undefined
                                              ? `导入于 ${new Date(groupImportedAt).toLocaleString('zh-CN')}`
                                              : '暂无原生导入时间（插件收藏或旧版数据）'
                                            : sortBy === 'postCreatedAt'
                                              ? group.earliestPostCreatedAt
                                                ? `发帖于 ${new Date(group.earliestPostCreatedAt).toLocaleString('zh-CN')}`
                                                : '暂未获取原帖发帖时间，回退按收藏时间展示'
                                              : sortBy === 'updatedAt'
                                                ? `修改于 ${new Date(group.latestUpdatedAt).toLocaleString('zh-CN')}`
                                                : group.latestImportedAt !== undefined
                                                  ? `收藏于 ${new Date(group.latestCreatedAt).toLocaleString('zh-CN')} · 导入于 ${new Date(group.latestImportedAt).toLocaleString('zh-CN')}`
                                                  : `收藏于 ${new Date(group.latestCreatedAt).toLocaleString('zh-CN')}`
                                      }
                                    >
                                      {isTrashView && item.deletedAt
                                        ? `删于 ${formatRelativeTime(item.deletedAt)}`
                                        : sortBy === 'importedAt'
                                          ? groupImportedAt !== undefined
                                            ? `导于 ${formatRelativeTime(groupImportedAt)}`
                                            : '无导入时间'
                                          : sortBy === 'postCreatedAt'
                                            ? group.earliestPostCreatedAt
                                              ? `发于 ${formatRelativeTime(group.earliestPostCreatedAt)}`
                                              : `藏于 ${formatRelativeTime(group.latestCreatedAt)}`
                                            : sortBy === 'updatedAt'
                                              ? `改于 ${formatRelativeTime(group.latestUpdatedAt)}`
                                              : formatRelativeTime(group.latestCreatedAt)}
                                    </span>
                                  );
                                })()}
                              </div>
                            </div>
                          </button>

                          {/* 卡片右上角快捷操作（默认低调隐退，悬停/聚焦显现，已星标常驻） */}
                          {!bulkMode && (
                            <div className="absolute top-2.5 right-2 flex items-center gap-0.5">
                              {isTrashView ? (
                                <>
                                  <button
                                    type="button"
                                    data-testid="vault-item-restore-btn"
                                    aria-label="恢复收藏"
                                    title="恢复到原分类"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleRestoreBookmark(item.id);
                                    }}
                                    className="rounded-lg p-1 text-[var(--text-muted)] transition-all duration-120 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] cursor-pointer"
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="vault-item-perm-delete-btn"
                                    aria-label="永久删除"
                                    title="永久彻底删除"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handlePermanentDeleteBookmark(item.id);
                                    }}
                                    className="rounded-lg p-1 text-[var(--text-muted)] transition-all duration-120 hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    data-testid="vault-item-star-btn"
                                    data-starred={group.hasStarred ? 'true' : 'false'}
                                    aria-label={group.hasStarred ? '取消星标' : '加星标'}
                                    title={group.hasStarred ? '取消星标' : '加入星标精选'}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleToggleGroupStar(group);
                                    }}
                                    className={cn(
                                      'rounded-lg p-1 transition-all duration-120 cursor-pointer',
                                      group.hasStarred
                                        ? 'text-amber-500 hover:bg-amber-500/12'
                                        : cn(
                                            'text-[var(--text-muted)] hover:bg-slate-200/60 hover:text-amber-500 dark:hover:bg-white/[0.06]',
                                            isSelected
                                              ? 'opacity-45 hover:opacity-100 group-hover:opacity-100'
                                              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
                                          ),
                                    )}
                                  >
                                    <Star
                                      className={cn(
                                        'h-3.5 w-3.5',
                                        group.hasStarred && 'fill-amber-400 text-amber-500',
                                      )}
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="vault-item-delete-btn"
                                    aria-label="移入回收站"
                                    title={
                                      group.isMultiPost
                                        ? `将本帖 ${group.items.length} 个楼层移入回收站`
                                        : '移入回收站'
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSoftDeleteGroup(group);
                                    }}
                                    className={cn(
                                      'rounded-lg p-1 text-[var(--text-muted)] transition-all duration-120 hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer',
                                      isSelected
                                        ? 'opacity-45 hover:opacity-100 group-hover:opacity-100'
                                        : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
                                    )}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 中间栏吸底批量操作条（仅在多选模式且有选中项时渲染） */}
          {bulkMode && (
            <BulkActionBar
              mode={isTrashView ? 'trash' : 'normal'}
              selectedBookmarks={visibleSelectedBookmarks}
              folders={folders}
              topTags={topTags.map(([tag]) => tag)}
              busy={bulkBusy}
              dedupeOpenByTopic={effectiveGroupByTopic}
              onOpenOriginals={handleBulkOpenOriginals}
              onMoveFolder={handleBulkMoveFolder}
              onAddTags={handleBulkAddTags}
              onRemoveTags={handleBulkRemoveTags}
              onSetReadStatus={handleBulkSetReadStatus}
              onSetStarred={handleBulkSetStarred}
              onAiClassify={handleBulkAiClassify}
              onExportMarkdown={handleBulkExportMarkdown}
              onSoftDelete={handleBulkSoftDelete}
              onRestore={handleBulkRestore}
              onPermanentDelete={handleBulkPermanentDelete}
            />
          )}
        </section>
      )}

      {/* 3. 右侧宽屏精读主区（阅读高光层 --bg-surface） */}
      <main className="relative flex min-w-0 flex-1 flex-col bg-[var(--bg-surface)]">
        {!activeGroup || !activeBookmark ? (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState
              icon={<BookOpen className="h-6 w-6" />}
              title="选择左侧任意收藏开始精读"
              description="在 Linux.do 帖子任意楼层点击「☆ 收藏」即可自动保存离线 Markdown 快照与 AI 摘要，在这里享受宽屏沉浸式阅读。"
              action={
                <Button variant="primary" size="md" onClick={() => openSettingsModal('llm')}>
                  前往设置模型 / 导入历史书签
                </Button>
              }
            />
          </div>
        ) : (
          <>
            {/* 顶部精读工具栏（收敛为：分类与状态图标组 + 唯一主操作『打开原帖』 + ⋯ 更多菜单） */}
            <header className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-2.5 sm:px-6">
              <div className="flex min-w-0 items-center gap-1.5">
                {focusMode && (
                  <Button
                    data-testid="reader-exit-focus-btn"
                    variant="outline"
                    size="sm"
                    title="退出专注模式 (F / Esc)"
                    onClick={() => setFocusMode(false)}
                  >
                    <Minimize2 className="h-3.5 w-3.5" />
                    退出专注
                  </Button>
                )}

                {isTrashView ? (
                  <>
                    <Badge tone="rose">
                      位于回收站 ·{' '}
                      {activeBookmark.deletedAt
                        ? formatTrashRemaining(
                            activeBookmark.deletedAt,
                            settings.trashRetentionDays,
                          )
                        : '暂存中'}
                    </Badge>
                    <Button
                      data-testid="reader-restore-btn"
                      variant="primary"
                      size="sm"
                      onClick={() => void handleRestoreBookmark(activeBookmark.id)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      恢复收藏
                    </Button>
                    <Button
                      data-testid="reader-perm-delete-btn"
                      variant="danger"
                      size="sm"
                      onClick={() => void handlePermanentDeleteBookmark(activeBookmark.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      永久删除
                    </Button>
                  </>
                ) : (
                  <>
                    <select
                      aria-label="修改当前帖子所属分类"
                      value={activeBookmark.folderId}
                      onChange={(e) => void handleChangeGroupFolder(activeGroup, e.target.value)}
                      className="h-7 max-w-[160px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs font-medium text-[var(--text-primary)]"
                    >
                      {folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          分类：{f.name}
                        </option>
                      ))}
                    </select>

                    <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />

                    <Button
                      data-testid="reader-star-btn"
                      data-starred={activeGroup.hasStarred ? 'true' : 'false'}
                      variant="ghost"
                      size="icon"
                      aria-label={activeGroup.hasStarred ? '取消星标' : '加星标'}
                      title={activeGroup.hasStarred ? '取消星标 (S)' : '加入星标精选 (S)'}
                      onClick={() => void handleToggleGroupStar(activeGroup)}
                      className={cn(
                        activeGroup.hasStarred &&
                          'bg-amber-500/12 text-amber-600 hover:bg-amber-500/20 dark:text-amber-300',
                      )}
                    >
                      <Star
                        className={cn(
                          'h-3.5 w-3.5',
                          activeGroup.hasStarred && 'fill-amber-400 text-amber-500',
                        )}
                      />
                    </Button>

                    <Button
                      data-testid="reader-read-btn"
                      variant="ghost"
                      size="icon"
                      aria-label={!activeGroup.hasUnread ? '标为未读' : '标记已读'}
                      title={!activeGroup.hasUnread ? '已读 · 点击改未读 (R)' : '标记已读 (R)'}
                      onClick={() => void handleToggleGroupRead(activeGroup)}
                      className={cn(
                        !activeGroup.hasUnread && 'text-emerald-600 dark:text-emerald-400',
                      )}
                    >
                      {!activeGroup.hasUnread ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <Circle className="h-3.5 w-3.5" />
                      )}
                    </Button>

                    {!focusMode && (
                      <Button
                        data-testid="reader-focus-btn"
                        variant="ghost"
                        size="icon"
                        aria-label="进入专注模式"
                        title="专注阅读模式 (F)"
                        onClick={() => setFocusMode(true)}
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </Button>
                    )}

                    {hasToc && (
                      <Button
                        data-testid="reader-toc-btn"
                        variant={tocOpen ? 'secondary' : 'ghost'}
                        size="sm"
                        aria-label="文章目录"
                        title="长文目录导航"
                        onClick={() => setTocOpen((v) => !v)}
                        className={cn(
                          tocOpen && 'bg-[var(--accent-soft)] text-[var(--accent-text)]',
                        )}
                      >
                        <ListTree className="h-3.5 w-3.5" />
                        目录
                      </Button>
                    )}
                  </>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {!isTrashView && pendingDeleteKeys.has(activeGroup.key) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleCancelGroupDelete(activeGroup.key)}
                    className="border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    撤销删除
                  </Button>
                )}

                <a
                  href={activeBookmark.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="打开原帖 (O)"
                  onClick={() => handleOpenOriginalPost(activeBookmark, activeGroup)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-white shadow-2xs transition-all duration-120 ease-out active:scale-[0.97] hover:bg-[var(--accent-hover)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  打开原帖
                </a>

                {/* ⋯ 更多阅读操作菜单 */}
                <div ref={readerMoreRef} className="relative">
                  <Button
                    data-testid="reader-more-btn"
                    variant="outline"
                    size="icon"
                    aria-label="更多阅读操作"
                    aria-expanded={readerMoreOpen}
                    title="更多操作（显图切换、复制 Markdown、重新 AI 分类、删除）"
                    onClick={() => setReaderMoreOpen((v) => !v)}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>

                  {readerMoreOpen && (
                    <div
                      data-testid="reader-more-menu"
                      role="menu"
                      className="absolute right-0 z-30 mt-1.5 w-48 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 text-xs shadow-xl"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="toggle-images-btn"
                        onClick={() => {
                          void toggleShowImages();
                          setReaderMoreOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          {settings.showSnapshotImages ? (
                            <ImageOff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          ) : (
                            <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                          )}
                          <span>
                            {settings.showSnapshotImages ? '切换为无图极速' : '恢复显示图片'}
                          </span>
                        </span>
                      </button>

                      {snapshotMd && (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="reader-copy-md-btn"
                          onClick={() => {
                            void handleCopyMarkdown();
                            setReaderMoreOpen(false);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                        >
                          {copiedMd ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          )}
                          <span>{copiedMd ? '已复制 Markdown' : '复制离线 Markdown'}</span>
                        </button>
                      )}

                      {!isTrashView && (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="reader-reclassify-btn"
                            onClick={() => {
                              void handleReclassifyGroup(activeGroup);
                              setReaderMoreOpen(false);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                          >
                            <RefreshCw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            <span>
                              {activeGroup.isMultiPost
                                ? `重新 AI 分类 (${activeGroup.items.length} 楼)`
                                : '重新 AI 分类'}
                            </span>
                          </button>

                          <div className="my-1 h-px bg-[var(--border-subtle)]" />

                          <button
                            type="button"
                            role="menuitem"
                            data-testid="reader-trash-btn"
                            onClick={() => {
                              handleSoftDeleteGroup(activeGroup);
                              setReaderMoreOpen(false);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 transition-colors duration-120 hover:bg-rose-500/10 dark:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>
                              {activeGroup.isMultiPost
                                ? `整帖移入回收站 (${activeGroup.items.length} 楼)`
                                : '移入回收站'}
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </header>

            {/* 顶部 2px 精读进度条（纯 GPU scaleX，零布局回流） */}
            <div className="h-[2px] w-full shrink-0 bg-transparent">
              <div
                data-testid="reader-progress-bar"
                className="h-full w-full origin-left bg-[var(--accent)] transition-transform duration-75 ease-out"
                style={{ transform: `scaleX(${readProgress})` }}
              />
            </div>

            {/* 长文按需目录浮层（仅正文含 ≥3 个标题且用户展开时显示） */}
            {hasToc && tocOpen && (
              <aside
                data-testid="reader-toc-panel"
                aria-label="文章目录"
                className="absolute top-14 right-6 z-20 max-h-[60vh] w-60 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 p-3 text-xs shadow-xl backdrop-blur"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-semibold text-[var(--text-primary)]">
                    目录 ({tocHeadings.length})
                  </span>
                  <button
                    type="button"
                    aria-label="关闭目录"
                    onClick={() => setTocOpen(false)}
                    className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <nav className="space-y-0.5">
                  {tocHeadings.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => handleJumpToHeading(h.id)}
                      style={{ paddingLeft: `${Math.max(0, h.level - 1) * 10 + 8}px` }}
                      className="block w-full truncate rounded-md py-1 pr-2 text-left text-[11px] text-[var(--text-secondary)] transition-colors duration-120 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] cursor-pointer"
                      title={h.text}
                    >
                      {h.text}
                    </button>
                  ))}
                </nav>
              </aside>
            )}

            {/* 宽屏居中正文阅读容器（黄金行宽 46em） */}
            <div
              ref={readerScrollRef}
              onScroll={handleReaderScroll}
              data-testid="vault-reader-pane"
              className="min-h-0 flex-1 overflow-y-auto"
            >
              <article className="mx-auto max-w-[46em] px-8 py-7">
                {/* 标题与元信息 */}
                <div className="space-y-3 border-b border-[var(--border-subtle)] pb-5">
                  <div className="flex flex-wrap items-center gap-2">
                    {activeGroup.isMultiPost ? (
                      <Badge tone="teal">
                        <Layers className="h-3 w-3" />
                        已合并 {activeGroup.items.length} 个收藏楼层
                      </Badge>
                    ) : (
                      activeBookmark.postNumber > 1 && (
                        <Badge tone="indigo">第 #{activeBookmark.postNumber} 楼回复</Badge>
                      )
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
                    {activeGroup.hasDeletedAlive && (
                      <Badge tone="rose">
                        <AlertTriangle className="h-3 w-3" />
                        原帖已 404（离线快照保护中）
                      </Badge>
                    )}
                    {activeGroup.hasForbiddenAlive && <Badge tone="amber">原帖无权限访问</Badge>}
                  </div>

                  <h1 className="text-2xl font-semibold leading-snug tracking-tight text-[var(--text-primary)]">
                    {activeBookmark.title}
                  </h1>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
                    <span>作者：@{activeBookmark.author}</span>
                    {activeBookmark.discourseCategory && (
                      <span>原板块：{activeBookmark.discourseCategory}</span>
                    )}
                    <span data-testid="reader-source">
                      来源：{formatBookmarkSourcesSummary(activeGroup.items)}
                    </span>
                    {activeGroup.earliestPostCreatedAt && (
                      <span
                        data-testid="reader-post-created-at"
                        title={new Date(activeGroup.earliestPostCreatedAt).toLocaleString('zh-CN')}
                      >
                        发帖于 {formatShortDate(activeGroup.earliestPostCreatedAt)}
                      </span>
                    )}
                    <span>
                      收藏于 {new Date(activeGroup.latestCreatedAt).toLocaleString('zh-CN')}
                    </span>
                    {(() => {
                      const readerImportedAt =
                        sortBy === 'importedAt' && sortOrder === 'asc'
                          ? activeGroup.earliestImportedAt
                          : activeGroup.latestImportedAt;
                      if (readerImportedAt !== undefined) {
                        return (
                          <span
                            data-testid="reader-imported-at"
                            title={new Date(readerImportedAt).toLocaleString('zh-CN')}
                          >
                            导入于 {new Date(readerImportedAt).toLocaleString('zh-CN')}
                          </span>
                        );
                      }
                      if (activeGroup.items.some((floor) => hasNativeSource(floor.source))) {
                        return <span data-testid="reader-imported-at">导入时间：未知</span>;
                      }
                      return null;
                    })()}
                    {activeGroup.hasSnapshot && (
                      <span>
                        快照 {formatBytes(activeGroup.totalSnapshotBytes)} · 约 {estimatedMinutes}{' '}
                        分钟阅读
                      </span>
                    )}
                  </div>
                </div>

                {/* 同帖跨分类温和提示：帮助一键将历史拆散在多分类的同帖楼层归拢 */}
                {otherFolderSiblings.length > 0 && selectedFolderId && (
                  <div
                    data-testid="reader-cross-folder-banner"
                    className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200/80 bg-teal-50/70 px-3.5 py-2 text-xs text-teal-900 dark:border-teal-500/30 dark:bg-teal-500/10 dark:text-teal-200"
                  >
                    <span>
                      该帖另有 <strong>{otherFolderSiblings.length}</strong>{' '}
                      个收藏楼层位于其他分类（
                      {Array.from(
                        new Set(
                          otherFolderSiblings.map(
                            (b) => foldersMap.get(b.folderId)?.name ?? '待整理',
                          ),
                        ),
                      ).join('、')}
                      ）
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        data-testid="unify-topic-folder-btn"
                        variant="primary"
                        size="xs"
                        onClick={() =>
                          void handleUnifyTopicToFolder(activeGroup.topicId, selectedFolderId)
                        }
                      >
                        全部归入当前分类
                      </Button>
                      <Button
                        data-testid="view-all-topic-floors-btn"
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          setSelectedFolderId(null);
                          setSmartView('all');
                          setSelectedId(activeBookmark.id);
                        }}
                      >
                        查看全部楼层
                      </Button>
                    </div>
                  </div>
                )}

                {/* AI 摘要、待审核提示、外链与标签编辑卡片 */}
                <div className="my-5 space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
                  {activeBookmark.aiStatus === 'review' && activeBookmark.aiSuggestion && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/15 dark:text-amber-200">
                      <span>
                        AI 建议归入「{activeBookmark.aiSuggestion.folderName}」
                        {activeBookmark.aiSuggestion.isNewFolder ? '（新分类）' : ''} · 置信度{' '}
                        {Math.round(activeBookmark.aiSuggestion.confidence * 100)}%
                        {activeBookmark.aiSuggestion.summary && (
                          <span className="mt-1 block">
                            待审核摘要 · {activeBookmark.aiSuggestion.summary}
                          </span>
                        )}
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
                        <strong className="mr-2 text-xs text-teal-600 dark:text-teal-400">
                          AI 摘要
                        </strong>
                        {activeBookmark.summary}
                      </p>
                    </div>
                  )}

                  <LegacySummary bookmark={activeBookmark} />

                  {/* 个人标签管理 */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag className="h-3.5 w-3.5 text-slate-400" />
                    {activeGroup.mergedTags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 text-xs text-slate-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
                      >
                        #{tag}
                        <button
                          type="button"
                          aria-label={`移除标签 ${tag}`}
                          onClick={() => void handleRemoveGroupTag(activeGroup, tag)}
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

                  {/* 可折叠区：原帖标签、提取外链与个人批注（默认折叠，点击展开，保持精读首屏清爽） */}
                  {(() => {
                    const promotable = getPromotableDiscourseTags({
                      tags: activeGroup.mergedTags,
                      discourseTags: activeGroup.mergedDiscourseTags,
                    });
                    const linkCount = activeGroup.mergedExtractedLinks.length;
                    const trimmedNote = noteDraft.trim();
                    const hasOnlyNote = promotable.length === 0 && linkCount === 0;

                    return (
                      <div className="border-t border-[var(--border-subtle)] pt-2">
                        <button
                          type="button"
                          data-testid="reader-meta-toggle"
                          aria-expanded={metaDetailsExpanded}
                          onClick={() => {
                            const next = !metaDetailsExpanded;
                            setMetaDetailsExpanded(next);
                            if (next && hasOnlyNote) {
                              setNoteExpanded(true);
                            }
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-md py-0.5 text-[11px] text-[var(--text-muted)] transition-colors duration-120 hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <span className="flex min-w-0 items-center gap-2 truncate">
                            {promotable.length > 0 && (
                              <span className="shrink-0">原帖标签 {promotable.length}</span>
                            )}
                            {linkCount > 0 && (
                              <span className="shrink-0">提取外链 {linkCount}</span>
                            )}
                            {trimmedNote ? (
                              <span className="inline-flex min-w-0 items-center gap-1 truncate text-[var(--accent-text)]">
                                <StickyNote className="h-3 w-3 shrink-0" />
                                <span className="truncate">批注：{trimmedNote}</span>
                              </span>
                            ) : (
                              <span className="inline-flex shrink-0 items-center gap-1">
                                <StickyNote className="h-3 w-3 shrink-0 opacity-70" />
                                个人批注
                              </span>
                            )}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium">
                            {metaDetailsExpanded ? (
                              <>
                                收起
                                <ChevronUp className="h-3.5 w-3.5" />
                              </>
                            ) : (
                              <>
                                展开
                                <ChevronDown className="h-3.5 w-3.5" />
                              </>
                            )}
                          </span>
                        </button>

                        {metaDetailsExpanded && (
                          <div
                            data-testid="reader-meta-details"
                            className="mt-2.5 space-y-2.5 border-t border-[var(--border-subtle)]/70 pt-2.5"
                          >
                            {/* 原帖辅助标签（点击一键转为个人标签） */}
                            {promotable.length > 0 && (
                              <div
                                data-testid="reader-discourse-tags"
                                className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400"
                              >
                                <span>原帖标签：</span>
                                {promotable.map((tag) => (
                                  <button
                                    key={`promote-${tag}`}
                                    type="button"
                                    data-testid="promote-discourse-tag"
                                    title="点击转为个人标签（自动大小写归一化）"
                                    onClick={() =>
                                      void handlePromoteDiscourseTag(activeBookmark, tag)
                                    }
                                    className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-slate-300 bg-white/70 px-1.5 py-0.5 text-[11px] text-slate-500 transition hover:border-teal-500 hover:bg-teal-50 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-teal-500 dark:hover:text-teal-300 cursor-pointer"
                                  >
                                    <Plus className="h-2.5 w-2.5" />#{tag}
                                  </button>
                                ))}
                              </div>
                            )}

                            {/* 提取的高价值外链 */}
                            {linkCount > 0 && (
                              <div className="flex flex-wrap gap-2">
                                {activeGroup.mergedExtractedLinks.map((link) => (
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

                            {/* 个人批注 / 心得备注 */}
                            <div
                              className={cn(
                                (promotable.length > 0 || linkCount > 0) &&
                                  'border-t border-[var(--border-subtle)]/70 pt-2.5',
                              )}
                            >
                              {!noteExpanded && !trimmedNote ? (
                                <button
                                  type="button"
                                  data-testid="reader-add-note-btn"
                                  onClick={() => setNoteExpanded(true)}
                                  className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] transition-colors duration-120 hover:text-[var(--accent-text)] cursor-pointer"
                                >
                                  <StickyNote className="h-3.5 w-3.5" />
                                  <span>
                                    添加个人批注（记录收藏原因、实操备忘，支持搜索与导出）…
                                  </span>
                                </button>
                              ) : (
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                                      <StickyNote className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                                      个人批注
                                    </span>
                                    <div className="flex items-center gap-2">
                                      {noteSaveState === 'saving' && <span>保存中…</span>}
                                      {noteSaveState === 'saved' && (
                                        <span className="text-emerald-600 dark:text-emerald-400">
                                          已保存
                                        </span>
                                      )}
                                      {!trimmedNote && (
                                        <button
                                          type="button"
                                          onClick={() => setNoteExpanded(false)}
                                          className="hover:text-[var(--text-primary)] cursor-pointer"
                                        >
                                          收起
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  <textarea
                                    data-testid="reader-note-input"
                                    aria-label="个人批注"
                                    rows={2}
                                    value={noteDraft}
                                    onChange={(e) =>
                                      handleNoteChange(activeBookmark.id, e.target.value)
                                    }
                                    onBlur={() => {
                                      if (noteDirtyRef.current) {
                                        void persistNoteNow(activeBookmark.id, noteDraft);
                                      }
                                    }}
                                    placeholder="记下收藏原因、配置修改点或避坑备忘…"
                                    className="w-full resize-y rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* 离线正文快照主体（多楼层启用连读与楼层快速跳转，单楼层保持原汁精读） */}
                <section className="pt-2">
                  {activeGroup.isMultiPost ? (
                    <MultiFloorReader
                      items={activeGroup.items}
                      primaryId={activeBookmark.id}
                      primarySummary={activeBookmark.summary}
                      snapshotsById={groupSnapshots}
                      loading={snapshotLoading}
                      hideImages={!settings.showSnapshotImages}
                      isTrashView={isTrashView}
                      matchedIds={searchMatchedIds}
                      onToggleFloorStar={handleToggleStar}
                      onDeleteFloor={handleDeleteSingleFloor}
                      onApproveFloorSuggestion={handleApproveInlineSuggestion}
                      onReclassifyFloor={handleReclassify}
                      onSaveFloorNote={handleSaveFloorNote}
                      onOpenFloorOriginal={(floor) => handleOpenOriginalPost(floor)}
                      onJumpFloor={handleJumpToFloor}
                    />
                  ) : snapshotLoading ? (
                    <SnapshotSkeleton />
                  ) : snapshotMd ? (
                    <MarkdownRenderer
                      markdown={snapshotMd}
                      hideImages={!settings.showSnapshotImages}
                    />
                  ) : (
                    <ReadingFallback bookmark={activeBookmark} />
                  )}
                </section>
              </article>
            </div>
          </>
        )}
      </main>

      {/* 右下角统一悬浮轻 Toast（不挤动阅读区布局，与帖内提示同源） */}
      {notice && (
        <FloatingToast
          testId="vault-notice"
          message={notice.text}
          action={
            notice.undoRestoreIds && notice.undoRestoreIds.length > 0 ? (
              <button
                type="button"
                data-testid="vault-undo-bulk-delete"
                onClick={() => void handleUndoBulkDelete(notice.undoRestoreIds!)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/10 px-2 py-1 text-xs font-medium text-teal-300 transition-colors duration-120 hover:bg-white/20 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                撤销 ({notice.undoRestoreIds.length})
              </button>
            ) : undefined
          }
        />
      )}

      {/* 全局命令搜索面板 */}
      <CommandSearch
        open={commandOpen}
        onOpenChange={setCommandOpen}
        bookmarks={bookmarks}
        folders={folders}
        onSelectBookmark={(b) => {
          pendingScrollFloorIdRef.current = b.id;
          setSelectedId(b.id);
        }}
        onSelectFolder={(folderId) => {
          setSelectedFolderId(folderId);
          setSessionReadIds(new Set());
          exitBulkMode();
        }}
        onOpenStarredView={() => {
          setSelectedFolderId(null);
          setSmartView('starred');
          exitBulkMode();
        }}
        onOpenUnreadView={() => {
          setSelectedFolderId(null);
          setSmartView('unread');
          exitBulkMode();
        }}
        onOpenTrashView={() => {
          setSelectedFolderId(null);
          setSmartView('trash');
          exitBulkMode();
        }}
        onOpenFolderManager={() => openSettingsModal('folders')}
        onOpenTagManager={() => openSettingsModal('tags')}
        onOpenHelp={() => openSettingsModal('help')}
        onOpenOptions={() => openSettingsModal('review')}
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
