import { useVirtualizer } from '@tanstack/react-virtual';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUp,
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
  Download,
  ExternalLink,
  FileSearch,
  FolderCog,
  FolderPlus,
  HardDrive,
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
  Pencil,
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
  Trash2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type MouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isLlmConfigured } from '@/core/ai/client';
import { vaultDb } from '@/core/db';
import {
  addTagToBookmark,
  applyAiSuggestionsBatch,
  applyAiSuggestionToBookmark,
  createFolder,
  deleteBookmark,
  deleteFolder,
  dismissAiSuggestionsBatchDetailed,
  emptyTrash,
  getSnapshotContent,
  getSnapshotHistory,
  getSuggestionVersion,
  listUndoableAiReviewBatches,
  markAllBookmarksRead,
  moveBookmarksFolderBatch,
  permanentlyDeleteBookmarksBatch,
  purgeExpiredTrash,
  type ReviewSkipReason,
  reorderFolders,
  restoreBookmark,
  restoreBookmarksBatch,
  softDeleteBookmark,
  softDeleteBookmarksBatch,
  toggleBookmarkStar,
  undoAiReviewBatch,
  unifyTopicBookmarksFolder,
  updateBookmarkNote,
  updateBookmarksReadStatusBatch,
  updateBookmarksStarBatch,
  updateBookmarksTagsBatch,
  updateFolder,
} from '@/core/db/repository';
import { extractArchivableImageUrls, normalizeMediaUrl } from '@/core/media/url-extract';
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
  appendIgnoredNativeBookmarkIds,
  getDayNightToggleTarget,
  getReaderThemeClass,
  isDayAppTheme,
  patchSettings,
  resolveEffectiveReaderTheme,
} from '@/core/settings/store';
import { exportBookmarksToObsidianMarkdown } from '@/core/sync/exporter';
import { computeTagStats, getPromotableDiscourseTags } from '@/core/tags/normalize';
import type {
  BookmarkRecord,
  BookmarkSortBy,
  DayAppTheme,
  NightAppTheme,
  ReaderPrefs,
  ReadStatus,
  SortOrder,
} from '@/types';
import { AiReviewUndoBar, formatUndoAiReviewBatchSummary } from '@/ui/components/AiReviewUndoBar';
import { BulkActionBar } from '@/ui/components/BulkActionBar';
import { CardTags } from '@/ui/components/CardTags';
import { CommandSearch } from '@/ui/components/CommandSearch';
import { HighlightText } from '@/ui/components/HighlightText';
import { extractMarkdownHeadings, MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import { FloorTocMenu, MultiFloorReader } from '@/ui/components/MultiFloorReader';
import { NativeTaskPanel } from '@/ui/components/NativeTaskPanel';
import { OnboardingGuide } from '@/ui/components/OnboardingGuide';
import { PendingDeleteCard } from '@/ui/components/PendingDeleteCard';
import { type OutlineEntry, ReaderOutline } from '@/ui/components/ReaderOutline';
import {
  ReaderTypographyMenu,
  resolveReaderFontFamily,
} from '@/ui/components/ReaderTypographyMenu';
import { LegacySummary, ReadingFallback } from '@/ui/components/ReadingFallback';
import {
  createInitialReviewDraft,
  isDraftEffectivelyDirty,
  type ReviewDraft,
  type ReviewSessionSummary,
  ReviewWorkspace,
} from '@/ui/components/ReviewWorkspace';
import { appendSearchToken, SearchAssistBar } from '@/ui/components/SearchAssistBar';
import type { SettingsTabKey } from '@/ui/components/SettingsCenter';
import { SettingsModal } from '@/ui/components/SettingsModal';
import { SnapshotRestoreModal, SnapshotUpdateModal } from '@/ui/components/SnapshotUpdateModal';
import { SyncStatusPill } from '@/ui/components/SyncStatusPill';
import { AnchoredMenu } from '@/ui/components/ui/AnchoredMenu';
import {
  Badge,
  Button,
  EmptyState,
  FloatingToast,
  FolderIcon,
  Input,
  SnapshotSkeleton,
} from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import { useBookmarkIndex } from '@/ui/hooks/useBookmarkIndex';
import { useBookmarkMedia } from '@/ui/hooks/useBookmarkMedia';
import { usePendingDeletes } from '@/ui/hooks/usePendingDeletes';
import { useSyncRuntimeState } from '@/ui/hooks/useSyncRuntimeState';
import {
  useAppSettings,
  useSystemPrefersDark,
  useVaultFolders,
  useVaultLibrary,
} from '@/ui/hooks/useVaultData';
import { useReaderBackNavigation } from '@/ui/lib/back-navigation';
import {
  shouldAutoArchiveOnFolder,
  shouldAutoArchiveOnStar,
  triggerAutoArchiveMedia,
} from '@/ui/lib/media-auto-trigger';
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

function formatSkipReasons(items: Array<{ reason: ReviewSkipReason }>): string {
  const counts = new Map<ReviewSkipReason, number>();
  for (const item of items) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  }
  const labels: Record<ReviewSkipReason, string> = {
    missing: '已不存在',
    deleted: '已删除',
    not_review: '状态已变',
    suggestion_changed: '建议已更新',
    existing_only: '需新建分类',
    empty_folder: '空目录',
    override_missing: '目标分类已删',
  };
  return Array.from(counts.entries())
    .map(([reason, n]) => `${labels[reason]} ${n}`)
    .join('、');
}

interface FrozenReviewBatch {
  action: 'approve' | 'dismiss';
  onlyExistingFolders: boolean;
  isBulkScope: boolean;
  frozenIds: string[];
  expectedSuggestions: Record<string, string>;
  expectedFolderIds: Record<string, string>;
  frozenDraftRevisions: Record<string, number>;
  folderOverrides: Record<string, string>;
  tagOverrides: Record<string, string[]>;
  summaryOverrides: Record<string, string>;
  dirtyDraftIds: string[];
  conflictingDraftIds: string[];
  newFolderNames: string[];
  eligibleDirtyCount: number;
}

type SmartView = 'all' | 'starred' | 'unread' | 'review' | 'broken' | 'trash';

interface ReadingAnchor {
  scrollTop: number;
  anchorScope?: 'content' | 'floor';
  anchorType?: 'id' | 'index';
  anchorId?: string;
  anchorIndex?: number;
  offsetTop?: number;
}

interface SavedReadingView {
  smartView: SmartView;
  selectedFolderId: string | null;
  selectedTag: string | null;
  searchQuery: string;
  fullTextSearch: boolean;
  sortBy: BookmarkSortBy;
  sortOrder: SortOrder;
  selectedId: string;
  groupKey: string;
  title: string;
  listScrollTop: number;
  readerAnchor: ReadingAnchor | null;
}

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
    tab === 'general' ||
    tab === 'reading' ||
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

function readInitialSettingsSection(): 'conflicts' | undefined {
  return readHashParam('section') === 'conflicts' ? 'conflicts' : undefined;
}

const WIDE_LAYOUT_MIN_WIDTH = 1040;
const MEDIUM_LAYOUT_MIN_WIDTH = 820;

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter(
    (el) =>
      !el.hasAttribute('hidden') &&
      el.getAttribute('aria-hidden') !== 'true' &&
      el.getClientRects().length > 0,
  );
}

export function VaultFullPageApp() {
  const { bookmarks, trashBookmarks, stats } = useVaultLibrary();
  const folders = useVaultFolders();
  const { settings, setSettings, loaded: settingsLoaded } = useAppSettings();
  const systemPrefersDark = useSystemPrefersDark();
  const syncRuntime = useSyncRuntimeState();
  const openConflictCount =
    useLiveQuery(() => vaultDb.mergeConflicts.where('status').equals('open').count(), []) ??
    syncRuntime.openConflictCount ??
    0;
  const effectiveReaderTheme = resolveEffectiveReaderTheme(
    settings.reader.readingTheme,
    settings.theme,
    systemPrefersDark,
    settings.dayTheme,
    settings.nightTheme,
  );
  const themeToggleInfo = getDayNightToggleTarget(settings, systemPrefersDark);

  const vaultRootRef = useRef<HTMLDivElement>(null);
  const [showAllSidebarTags, setShowAllSidebarTags] = useState(false);
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1366,
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [drawerSidebarOpen, setDrawerSidebarOpen] = useState(false);
  const [narrowPane, setNarrowPane] = useState<'list' | 'reader'>(() =>
    readHashParam('id') ? 'reader' : 'list',
  );
  const isNarrowLayout = containerWidth < MEDIUM_LAYOUT_MIN_WIDTH;
  const isMediumLayout =
    containerWidth >= MEDIUM_LAYOUT_MIN_WIDTH && containerWidth < WIDE_LAYOUT_MIN_WIDTH;
  const isWideLayout = containerWidth >= WIDE_LAYOUT_MIN_WIDTH;
  const layoutMode = isNarrowLayout ? 'narrow' : isMediumLayout ? 'medium' : 'wide';
  const savedListScrollTopRef = useRef(0);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const inlineSidebarCollapseRef = useRef<HTMLButtonElement>(null);
  const drawerAsideRef = useRef<HTMLElement>(null);
  const drawerPrevFocusRef = useRef<HTMLElement | null>(null);
  const drawerCloseReasonRef = useRef<'trigger' | 'nav' | 'viewport' | 'modal' | null>(null);
  const wasDrawerActiveRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [smartView, setSmartView] = useState<SmartView>(() => readInitialSmartView());
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [reviewConfidenceFilter, setReviewConfidenceFilter] = useState<'all' | 'low' | 'high'>(
    'all',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [fullTextSearch, setFullTextSearch] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchHistory, setSearchHistory] = useState<string[]>(() => getSearchHistory());
  const [useRelevanceSort, setUseRelevanceSort] = useState(true);
  const [sortBy, setSortBy] = useState<BookmarkSortBy>('createdAt');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [selectedId, setSelectedId] = useState<string | null>(() => readHashParam('id'));
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(() => readInitialSettingsTab() !== null);
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>(
    () => readInitialSettingsTab() ?? 'general',
  );
  const [settingsSection, setSettingsSection] = useState<'conflicts' | undefined>(() =>
    readInitialSettingsSection(),
  );
  const [settingsSectionNonce, setSettingsSectionNonce] = useState(0);
  const [onboardingReplayOpen, setOnboardingReplayOpen] = useState(
    () => readHashParam('onboarding') === '1',
  );

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [folderMenuId, setFolderMenuId] = useState<string | null>(null);
  const folderMenuAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState('');
  const [newTagText, setNewTagText] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [reviewDrafts, setReviewDrafts] = useState<Record<string, ReviewDraft>>({});
  const [pendingBatchAction, setPendingBatchAction] = useState<FrozenReviewBatch | null>(null);
  const [reviewSessionSummary, setReviewSessionSummary] = useState<ReviewSessionSummary | null>(
    null,
  );
  const [pendingDirtyAction, setPendingDirtyAction] = useState<{
    label: string;
    onConfirm: () => void;
  } | null>(null);
  const reviewActionLockRef = useRef(false);
  const draftRevisionsRef = useRef<Map<string, number>>(new Map());

  const [groupSnapshots, setGroupSnapshots] = useState<Record<string, string>>({});
  const [groupStructures, setGroupStructures] = useState<
    Record<string, import('@/core/discourse/content-model').StructuredBlock[]>
  >({});
  const [mediaRevision, setMediaRevision] = useState(0);
  const [archivingPost, setArchivingPost] = useState(false);
  const [archivingUrls, setArchivingUrls] = useState<Set<string>>(() => new Set());
  const [groupStructureDegraded, setGroupStructureDegraded] = useState<Record<string, string>>({});
  const [snapshotRefreshNonce, setSnapshotRefreshNonce] = useState(0);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [updateInitialFloorId, setUpdateInitialFloorId] = useState<string>('');
  const readerUpdateBtnRef = useRef<HTMLButtonElement | null>(null);
  const modalReturnFocusRef = useRef<HTMLElement | null>(null);
  const [activeCurrentRevision, setActiveCurrentRevision] = useState(0);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [readProgress, setReadProgress] = useState(0);
  const [manualOutlineChoice, setManualOutlineChoice] = useState<Record<string, boolean>>({});
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const [readerMoreOpen, setReaderMoreOpen] = useState(false);
  const [moreCategoryExpanded, setMoreCategoryExpanded] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(true);
  const [savedReturnView, setSavedReturnView] = useState<SavedReadingView | null>(null);
  const [readerPaneWidth, setReaderPaneWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.max(0, window.innerWidth - 572) : 794,
  );
  const showInlineSidebar = !focusMode && isWideLayout && sidebarOpen;
  const isDrawerActive = !isWideLayout && !focusMode && drawerSidebarOpen;
  const showListPane = !focusMode && (!isNarrowLayout || narrowPane === 'list');
  const showReaderPane = focusMode || !isNarrowLayout || narrowPane === 'reader';
  const [noteDraft, setNoteDraft] = useState('');
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [metaDetailsExpanded, setMetaDetailsExpanded] = useState(false);
  const [noteSaveState, setNoteSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const readerMainRef = useRef<HTMLElement>(null);
  const readerScrollRef = useRef<HTMLDivElement>(null);
  const categoryBtnRef = useRef<HTMLButtonElement>(null);
  const typographyBtnRef = useRef<HTMLButtonElement>(null);
  const tocBtnRef = useRef<HTMLButtonElement>(null);
  const readerMoreBtnRef = useRef<HTMLButtonElement>(null);
  const readingPositionsRef = useRef<Map<string, ReadingAnchor>>(new Map());
  const pendingPositionRestoreRef = useRef<{ groupKey: string; anchor: ReadingAnchor } | null>(
    null,
  );
  const pendingReturnRestoreRef = useRef<SavedReadingView | null>(null);
  const prevGroupKeyRef = useRef<string | null>(null);
  const summaryInitDoneRef = useRef(false);
  const summaryManualToggleRef = useRef(false);
  const latestReaderPrefsRef = useRef<ReaderPrefs>(settings.reader);
  const readerPatchSeqRef = useRef(0);
  latestReaderPrefsRef.current = settings.reader;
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
  const isReviewView = !selectedFolderId && smartView === 'review';
  const isUnreadSmartViewRef = useRef(false);
  isUnreadSmartViewRef.current = !selectedFolderId && smartView === 'unread';

  // 监听容器实际宽度以切换宽/中/窄屏布局（禁用整页缩放）
  useEffect(() => {
    const el = vaultRootRef.current;
    if (!el) return;
    const syncWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width || window.innerWidth);
      if (next > 0) setContainerWidth(next);
    };
    syncWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncWidth);
    return () => window.removeEventListener('resize', syncWidth);
  }, []);

  // 监听阅读区实际宽度以决定大纲停靠（>=960px）或覆盖抽屉（<960px）
  useEffect(() => {
    if (!showReaderPane) return;
    const el = readerMainRef.current;
    if (!el) return;
    const syncReaderWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) setReaderPaneWidth(next);
    };
    syncReaderWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncReaderWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncReaderWidth);
    return () => window.removeEventListener('resize', syncReaderWidth);
  }, [showReaderPane]);

  // 首次读取设置完成后同步 AI 摘要默认展开偏好
  useEffect(() => {
    if (!settingsLoaded || summaryInitDoneRef.current) return;
    summaryInitDoneRef.current = true;
    if (!summaryManualToggleRef.current) {
      setSummaryExpanded(settings.reader.expandAiSummary);
    }
  }, [settingsLoaded, settings.reader.expandAiSummary]);

  // 切回宽屏或进入专注模式时关闭抽屉导航（记录 viewport 原因以便后续将焦点移至可见控件）
  useEffect(() => {
    if ((isWideLayout || focusMode) && drawerSidebarOpen) {
      drawerCloseReasonRef.current = 'viewport';
      setDrawerSidebarOpen(false);
    }
  }, [isWideLayout, focusMode, drawerSidebarOpen]);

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

  // 开启多端自动同步时，打开大屏自动触发一次静默过期拉取/补推
  const cloudAutoPullRef = useRef(false);
  useEffect(() => {
    if (!settingsLoaded || cloudAutoPullRef.current) return;
    if (settings.sync.provider === 'none' || !settings.sync.autoSyncEnabled) return;
    cloudAutoPullRef.current = true;
    void sendMessage('triggerCloudSyncIfStale', undefined).catch(() => undefined);
  }, [settingsLoaded, settings.sync.provider, settings.sync.autoSyncEnabled]);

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
        setNarrowPane('reader');
        if (!targetView) setSmartView('all');
        setSelectedFolderId(null);
        setSelectedTag(null);
      }
      if (targetSettings) {
        setSettingsTab(targetSettings);
        const targetSection = readInitialSettingsSection();
        setSettingsSection(targetSection);
        if (targetSection) setSettingsSectionNonce((n) => n + 1);
        setSettingsOpen(true);
      }
      if (readHashParam('onboarding') === '1') {
        setOnboardingReplayOpen(true);
      }
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  const parsedSearchQuery = useMemo(() => parseSearchQuery(searchQuery), [searchQuery]);
  const effectiveFullText = fullTextSearch || parsedSearchQuery.needsFullText;
  const searchEngine = useBookmarkIndex(
    isTrashView ? trashBookmarks : bookmarks,
    effectiveFullText,
  );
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
    () => computeTagStats(bookmarks).map((item) => [item.tag, item.count] as const),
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

  const { searchMatchedIds, matchInfoById, searchRankById } = useMemo(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      return {
        searchMatchedIds: undefined as Set<string> | undefined,
        matchInfoById: undefined as
          | Map<string, { fieldLabel: string; snippet: string }>
          | undefined,
        searchRankById: undefined as Map<string, number> | undefined,
      };
    }
    const hits = searchEngine?.searchDetailed(trimmed) ?? [];
    const idSet = new Set<string>();
    const infoMap = new Map<string, { fieldLabel: string; snippet: string }>();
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
    return { searchMatchedIds: idSet, matchInfoById: infoMap, searchRankById: rankMap };
  }, [searchQuery, searchEngine]);

  const reviewConfidenceStats = useMemo(() => {
    let total = 0;
    let matchedTotal = 0;
    let low = 0;
    let high = 0;
    const selectedTagLower = selectedTag?.toLowerCase();
    for (const b of bookmarks) {
      if (b.aiStatus !== 'review') continue;
      total++;
      if (searchMatchedIds && !searchMatchedIds.has(b.id)) continue;
      if (
        selectedTagLower &&
        !b.tags.some((t) => t.toLowerCase() === selectedTagLower) &&
        !b.discourseTags.some((t) => t.toLowerCase() === selectedTagLower)
      ) {
        continue;
      }
      matchedTotal++;
      const conf = b.aiSuggestion?.confidence;
      if (typeof conf === 'number' && Number.isFinite(conf)) {
        if (conf < 0.8) low++;
        else if (conf >= 0.9) high++;
      }
    }
    return { total, matchedTotal, low, high };
  }, [bookmarks, searchMatchedIds, selectedTag]);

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
        if (reviewConfidenceFilter !== 'all') {
          const conf = b.aiSuggestion?.confidence;
          if (typeof conf !== 'number' || !Number.isFinite(conf)) return false;
          if (reviewConfidenceFilter === 'low' && conf >= 0.8) return false;
          if (reviewConfidenceFilter === 'high' && conf < 0.9) return false;
        }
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
    reviewConfidenceFilter,
    sortBy,
    sortOrder,
    sessionReadIds,
  ]);

  // 回收站与 AI 待审核始终单楼平铺，便于精确审阅/多选某一条回复（不将同帖 A/B 合并为 1 条）
  const effectiveGroupByTopic = !isTrashView && !isReviewView && settings.groupByTopic;

  const displayGroups = useMemo<TopicBookmarkGroup[]>(() => {
    if (isTrashView || isReviewView) {
      return filteredBookmarks.map((item) => ({
        key: `${isTrashView ? 'trash' : 'review'}:${item.id}`,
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
    const grouped = groupBookmarksByTopic(filteredBookmarks, {
      groupByTopic: effectiveGroupByTopic,
      sortBy,
      sortOrder,
      useStarredAt: !selectedFolderId && smartView === 'starred',
    });
    if (!useRelevanceSort || !searchRankById || searchRankById.size === 0) {
      return grouped;
    }
    return [...grouped].sort((a, b) => {
      const rankA = Math.min(
        ...a.items.map((item) => searchRankById.get(item.id) ?? Number.MAX_SAFE_INTEGER),
      );
      const rankB = Math.min(
        ...b.items.map((item) => searchRankById.get(item.id) ?? Number.MAX_SAFE_INTEGER),
      );
      return rankA - rankB;
    });
  }, [
    isTrashView,
    isReviewView,
    filteredBookmarks,
    effectiveGroupByTopic,
    sortBy,
    sortOrder,
    selectedFolderId,
    smartView,
    useRelevanceSort,
    searchRankById,
  ]);

  // 统计当前审核批量操作范围（多选时仅算所选，否则按当前筛选后逐条记录计，绝不按聚合卡片计数）
  const reviewHasActiveFilter = Boolean(
    searchQuery.trim() || selectedTag || reviewConfidenceFilter !== 'all',
  );
  const reviewBatchMeta = useMemo(() => {
    if (!isReviewView) {
      return {
        reviewIds: [] as string[],
        reviewItems: [] as BookmarkRecord[],
        existingFolderCount: 0,
        emptyFolderCount: 0,
        newFolderNames: [] as string[],
        isBulkScope: false,
      };
    }
    const sourceItems = bulkMode
      ? filteredBookmarks.filter((b) => bulkSelectedIds.has(b.id))
      : filteredBookmarks;
    const existingLower = new Set(folders.map((f) => f.name.trim().toLowerCase()));
    const seen = new Set<string>();
    const reviewItems: BookmarkRecord[] = [];
    const newFolderMap = new Map<string, string>();
    let existingFolderCount = 0;
    let emptyFolderCount = 0;

    for (const item of sourceItems) {
      if (item.aiStatus !== 'review' || !item.aiSuggestion || seen.has(item.id)) continue;
      seen.add(item.id);
      reviewItems.push(item);

      const draft = reviewDrafts[item.id];
      const currentVersion = getSuggestionVersion(item.aiSuggestion);
      const isDraftVersionValid = Boolean(draft && draft.suggestionVersion === currentVersion);
      const draftOverride = isDraftVersionValid ? draft?.overrideFolderId : undefined;
      if (draftOverride && foldersMap.has(draftOverride)) {
        existingFolderCount++;
        continue;
      }
      const name = item.aiSuggestion.folderName.trim();
      if (!name) {
        emptyFolderCount++;
      } else {
        const lower = name.toLowerCase();
        if (!existingLower.has(lower)) {
          if (!newFolderMap.has(lower)) newFolderMap.set(lower, name);
        } else {
          existingFolderCount++;
        }
      }
    }

    return {
      reviewIds: reviewItems.map((b) => b.id),
      reviewItems,
      existingFolderCount,
      emptyFolderCount,
      newFolderNames: Array.from(newFolderMap.values()),
      isBulkScope: bulkMode,
    };
  }, [
    isReviewView,
    bulkMode,
    bulkSelectedIds,
    filteredBookmarks,
    folders,
    foldersMap,
    reviewDrafts,
  ]);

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
  const activeMediaIds = useMemo(
    () => (activeGroup ? activeGroup.items.map((i) => i.id) : []),
    [activeGroup],
  );
  const { mediaByUrl: activeLocalMediaMap, stats: activeLocalMediaStats } = useBookmarkMedia(
    activeMediaIds,
    mediaRevision,
  );
  const detectedMediaCandidates = useMemo(() => {
    if (!activeGroup) return [];
    const all: ReturnType<typeof extractArchivableImageUrls> = [];
    for (const item of activeGroup.items) {
      const md = groupSnapshots[item.id] ?? '';
      if (!md) continue;
      all.push(
        ...extractArchivableImageUrls({
          markdown: md,
          structuredBlocks: groupStructures[item.id],
        }),
      );
    }
    return all;
  }, [activeGroup, groupSnapshots, groupStructures]);
  const savedMediaCount = useMemo(
    () =>
      detectedMediaCandidates.filter(
        (c) =>
          activeLocalMediaMap.has(c.normalizedUrl) ||
          (c.fallbackNormalizedUrl ? activeLocalMediaMap.has(c.fallbackNormalizedUrl) : false),
      ).length,
    [detectedMediaCandidates, activeLocalMediaMap],
  );

  // 分类筛选模式下检查同帖是否还有其他楼层散落在别的分类（提供一键统一入口）
  const otherFolderSiblings = useMemo(() => {
    if (isTrashView || !selectedFolderId || !activeGroup) return [] as BookmarkRecord[];
    return bookmarks.filter(
      (b) => b.topicId === activeGroup.topicId && b.folderId !== selectedFolderId,
    );
  }, [isTrashView, selectedFolderId, activeGroup, bookmarks]);

  const activeGroupSnapSig = activeGroup
    ? `${activeGroup.items
        .filter((b) => b.hasSnapshot)
        .map((b) => `${b.id}\u0001${b.snapshotSizeBytes}\u0001${b.updatedAt}`)
        .join('\u0002')}\u0003${snapshotRefreshNonce}`
    : '';

  const loadedGroupSnapshotsRef = useRef<Record<string, string>>({});

  // 按需并行解压当前精读帖子（及同帖连读楼层）的离线快照；仅元数据变动（批注/星标/已读）静默核对不卸载正文，防止阅读滚动回顶
  useEffect(() => {
    if (!activeGroupSnapSig) {
      loadedGroupSnapshotsRef.current = {};
      setGroupSnapshots({});
      setGroupStructures({});
      setGroupStructureDegraded({});
      setSnapshotLoading(false);
      return;
    }
    const targetIds = activeGroupSnapSig
      .split('\u0003')[0]!
      .split('\u0002')
      .map((entry) => entry.split('\u0001')[0])
      .filter((id): id is string => Boolean(id));
    if (targetIds.length === 0) {
      loadedGroupSnapshotsRef.current = {};
      setGroupSnapshots({});
      setGroupStructures({});
      setGroupStructureDegraded({});
      setSnapshotLoading(false);
      return;
    }
    const prevLoaded = loadedGroupSnapshotsRef.current;
    const allAlreadyLoaded = targetIds.every((id) => id in prevLoaded);
    let active = true;
    if (!allAlreadyLoaded) {
      setSnapshotLoading(true);
    }
    void Promise.all(
      targetIds.map(async (id) => {
        try {
          const content = await getSnapshotContent(id);
          return [id, content, null] as const;
        } catch (err) {
          return [id, null, (err as Error).message || '快照读取失败'] as const;
        }
      }),
    )
      .then((entries) => {
        if (!active) return;
        const map: Record<string, string> = {};
        const structMap: Record<
          string,
          import('@/core/discourse/content-model').StructuredBlock[]
        > = {};
        const degradedMap: Record<string, string> = {};
        for (const [id, content, readErr] of entries) {
          map[id] = content?.markdown ?? '';
          if (content?.structuredBlocks) {
            structMap[id] = content.structuredBlocks;
          }
          if (readErr) {
            degradedMap[id] = `快照读取失败（${readErr}）`;
          } else if (content?.structureDegraded) {
            degradedMap[id] = content.degradeReason ?? '附加结构异常，已回退 Markdown 显示';
          }
        }
        const prev = loadedGroupSnapshotsRef.current;
        const prevKeys = Object.keys(prev);
        const unchanged =
          prevKeys.length === entries.length &&
          entries.every(([id, content]) => prev[id] === (content?.markdown ?? ''));
        if (!unchanged) {
          loadedGroupSnapshotsRef.current = map;
          setGroupSnapshots(map);
        }
        setGroupStructures(structMap);
        setGroupStructureDegraded(degradedMap);
        const primaryEntry = entries.find(([id]) => id === activeBookmark?.id);
        setActiveCurrentRevision(primaryEntry?.[1]?.revision ?? 0);
      })
      .finally(() => {
        if (active) setSnapshotLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeGroupSnapSig, activeBookmark?.id]);

  // 切篇时关闭未确认的更新/恢复对话框
  const prevActiveBookmarkIdRef = useRef<string | undefined>(activeBookmark?.id);
  useEffect(() => {
    if (prevActiveBookmarkIdRef.current !== activeBookmark?.id) {
      prevActiveBookmarkIdRef.current = activeBookmark?.id;
      setUpdateModalOpen(false);
      setRestoreModalOpen(false);
    }
  }, [activeBookmark?.id]);

  // 实时跨窗口订阅当前主楼层是否存在可恢复的本机上一版历史
  const liveActiveHistory = useLiveQuery(
    async () => {
      const id = activeBookmark?.id;
      const _nonce = snapshotRefreshNonce;
      if (!id || _nonce < 0) return null;
      return (await vaultDb.snapshotHistory.get(id)) ?? null;
    },
    [activeBookmark?.id, snapshotRefreshNonce],
    null,
  );
  const activeHistory = liveActiveHistory ?? null;

  // 实时订阅最近可撤销的 AI 审核批次（本机私有表）
  const liveUndoableAiBatches = useLiveQuery(() => listUndoableAiReviewBatches(5), [], []);
  const undoableAiBatches = liveUndoableAiBatches ?? [];
  const [lastUndoResultMessage, setLastUndoResultMessage] = useState<string | null>(null);

  const resolveCurrentVisibleFloorId = useCallback((): string => {
    const fallback = activeBookmark?.id ?? '';
    if (!activeGroup?.isMultiPost) return fallback;
    const sections = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="reader-floor-section"][data-floor-id]'),
    );
    if (sections.length === 0) return fallback;
    const anchorTop = 140;
    let bestId = fallback;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const el of sections) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= 60) continue;
      const dist = Math.abs(rect.top - anchorTop);
      if (dist < bestDist) {
        bestDist = dist;
        bestId = el.dataset.floorId || fallback;
      }
    }
    return bestId;
  }, [activeBookmark?.id, activeGroup?.isMultiPost]);

  const openUpdateModal = useCallback(
    (source: 'toolbar' | 'more') => {
      modalReturnFocusRef.current =
        source === 'toolbar' ? readerUpdateBtnRef.current : readerMoreBtnRef.current;
      setUpdateInitialFloorId(resolveCurrentVisibleFloorId());
      setUpdateModalOpen(true);
    },
    [resolveCurrentVisibleFloorId],
  );

  // 确保旧版 getSnapshotHistory 仍可被其他分支引用
  void getSnapshotHistory;

  const snapshotMd = useMemo(() => {
    if (!activeGroup) return '';
    return buildCombinedTopicMarkdown(activeGroup.items, groupSnapshots);
  }, [activeGroup, groupSnapshots]);

  // 精读停留 3 秒自动标记已读（连读模式同步标已读该帖展示的全部未读楼层）
  const activeBookmarkId = activeBookmark?.id ?? null;
  const activeGroupKey = activeGroup?.key ?? null;

  // 提取单楼或多楼分级大纲（多楼使用 floor-{id} 前缀避免重名标题冲突并附带楼层标识）
  const outlineEntries = useMemo<OutlineEntry[]>(() => {
    if (!activeGroup) return [];
    if (activeGroup.isMultiPost) {
      const list: OutlineEntry[] = [];
      for (const floor of activeGroup.items) {
        const md = groupSnapshots[floor.id] ?? '';
        if (!md) continue;
        const floorLabel = buildFloorLabel(floor.postNumber);
        for (const h of extractMarkdownHeadings(md, `floor-${floor.id}`)) {
          list.push({ ...h, floorLabel });
        }
      }
      return list;
    }
    return extractMarkdownHeadings(snapshotMd, 'single');
  }, [activeGroup, groupSnapshots, snapshotMd]);

  const hasToc = outlineEntries.length >= 3;
  const canDockOutline = readerPaneWidth >= 960;
  const outlineMode: 'docked' | 'overlay' = canDockOutline ? 'docked' : 'overlay';
  const effectiveOutlineOpen =
    hasToc &&
    (activeGroupKey && activeGroupKey in manualOutlineChoice
      ? Boolean(manualOutlineChoice[activeGroupKey])
      : settings.reader.autoShowOutline && canDockOutline && outlineEntries.length >= 4);
  const anyReaderMenuOpen =
    categoryMenuOpen ||
    readerMoreOpen ||
    typographyOpen ||
    (effectiveOutlineOpen && outlineMode === 'overlay');
  const activeGroupUnreadSig = activeGroup
    ? activeGroup.items
        .filter((b) => b.readStatus === 'unread')
        .map((b) => b.id)
        .join(',')
    : '';

  useEffect(() => {
    if (
      isTrashView ||
      isReviewView ||
      !settings.autoMarkReadOnOpen ||
      !showReaderPane ||
      isDrawerActive ||
      !activeGroupKey ||
      !activeGroupUnreadSig
    ) {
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
  }, [
    isTrashView,
    isReviewView,
    showReaderPane,
    isDrawerActive,
    activeGroupKey,
    activeGroupUnreadSig,
    settings.autoMarkReadOnOpen,
  ]);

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

  // 多选模式键盘快捷键：Esc 退出，Ctrl/Cmd+A 全选当前列表（尊重 IME 组合态与输入框）
  useEffect(() => {
    if (!bulkMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (commandOpen || settingsOpen || drawerSidebarOpen || anyReaderMenuOpen) return;
      const target = e.target as HTMLElement | null;
      const tagName = target?.tagName;
      const inInput =
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        Boolean(target?.isContentEditable);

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
  }, [
    bulkMode,
    commandOpen,
    settingsOpen,
    drawerSidebarOpen,
    anyReaderMenuOpen,
    filteredBookmarks,
  ]);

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
      if (group && !isTrashView && pendingDeleteKeys.has(group.key)) return 76;
      if (group && matchInfoById && group.items.some((b) => matchInfoById.has(b.id))) return 132;
      return 105;
    },
    [displayGroups, isTrashView, pendingDeleteKeys, matchInfoById],
  );

  const virtualizer = useVirtualizer({
    count: displayGroups.length,
    getScrollElement: () => listParentRef.current,
    getItemKey,
    estimateSize: estimateItemSize,
    overscan: 8,
  });

  // 窄屏从详情返回列表时同步恢复列表滚动偏移与虚拟化内部偏移，避免竞态归零
  useEffect(() => {
    if (!isNarrowLayout || narrowPane !== 'list') return;
    const saved = savedListScrollTopRef.current;
    if (saved <= 0) return;
    const apply = () => {
      if (!listParentRef.current) return;
      listParentRef.current.scrollTop = saved;
      virtualizer.scrollToOffset(saved);
    };
    apply();
    const rafId = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(rafId);
  }, [isNarrowLayout, narrowPane, virtualizer]);

  const flash = useCallback((msg: string, undoRestoreIds?: string[]) => {
    setNotice({ text: msg, undoRestoreIds });
    setTimeout(
      () => {
        setNotice((curr) => (curr?.text === msg ? null : curr));
      },
      undoRestoreIds ? 5000 : 2600,
    );
  }, []);

  const exitBulkMode = useCallback(() => {
    setBulkMode(false);
    setBulkSelectedIds(new Set());
  }, []);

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
    // 若当前在审核工作台且存在未保存草稿，拦截切篇提示用户处理
    if (isReviewView && activeBookmark && activeBookmark.id !== item.id) {
      const currDraft = reviewDrafts[activeBookmark.id];
      if (isDraftEffectivelyDirty(currDraft, activeBookmark, folders)) {
        setPendingDirtyAction({
          label: '是否先保存草稿再切换条目',
          onConfirm: () => {
            setSelectedId(item.id);
            lastClickedGroupKeyRef.current = group.key;
            if (isNarrowLayout) {
              savedListScrollTopRef.current = listParentRef.current?.scrollTop ?? 0;
              setNarrowPane('reader');
            }
          },
        });
        return;
      }
    }
    setSelectedId(item.id);
    lastClickedGroupKeyRef.current = group.key;
    if (isNarrowLayout) {
      savedListScrollTopRef.current = listParentRef.current?.scrollTop ?? 0;
      setNarrowPane('reader');
    }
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
      const movedIds = [...visibleSelectedIds];
      exitBulkMode();
      flash(
        moved > 0
          ? `已将 ${moved} 篇收藏移动到「${folderName}」`
          : `所选收藏已在「${folderName}」中`,
      );
      if (moved > 0 && shouldAutoArchiveOnFolder(settings, folderId)) {
        // 小批（≤ 5 条）自动留图，避免大批量移动触发源站风控
        triggerAutoArchiveMedia(movedIds, () => setMediaRevision((r) => r + 1), 5);
      }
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

  const openSettingsModal = (tab: SettingsTabKey = 'general', section?: 'conflicts') => {
    setSettingsTab(tab);
    setSettingsSection(section);
    if (section) setSettingsSectionNonce((n) => n + 1);
    setSettingsOpen(true);
  };

  const closeSettingsModal = () => {
    setSettingsOpen(false);
    setSettingsSection(undefined);
    // 清理 hash 中的 settings=... / section=...，保证下次从侧边栏再点设置时能再次触发 hashchange
    if (window.location.hash.includes('settings=') || window.location.hash.includes('section=')) {
      const rest = window.location.hash
        .replace(/^#/, '')
        .split('&')
        .filter((part) => part && !part.startsWith('settings=') && !part.startsWith('section='));
      const nextUrl =
        rest.length > 0
          ? `${window.location.pathname}#${rest.join('&')}`
          : window.location.pathname;
      window.history.replaceState(null, '', nextUrl);
    }
  };

  const toggleTheme = async () => {
    const next = await patchSettings({ theme: themeToggleInfo.target });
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

  const handleStartRenameFolder = (folderId: string, currentName: string) => {
    setFolderMenuId(null);
    setRenamingFolderId(folderId);
    setRenameFolderValue(currentName);
  };

  const handleSubmitRenameFolder = async () => {
    const targetId = renamingFolderId;
    if (!targetId) return;
    const trimmed = renameFolderValue.trim();
    if (!trimmed) {
      setRenamingFolderId(null);
      return;
    }
    try {
      const updated = await updateFolder(targetId, { name: trimmed });
      setRenamingFolderId(null);
      flash(`已重命名分类为「${updated.name}」`);
    } catch (err) {
      flash((err as Error).message || '重命名失败');
    }
  };

  const handleMoveFolderOrder = async (folderId: string, direction: 'up' | 'down') => {
    setFolderMenuId(null);
    const ids = folders.map((f) => f.id);
    const idx = ids.indexOf(folderId);
    if (idx <= 0) return; // index 0 is system inbox
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx <= 0 || targetIdx >= ids.length) return;
    const nextIds = [...ids];
    const [moved] = nextIds.splice(idx, 1);
    nextIds.splice(targetIdx, 0, moved!);
    await reorderFolders(nextIds);
    flash('已更新分类顺序');
  };

  const handleChangeGroupFolder = async (group: TopicBookmarkGroup, folderId: string) => {
    const folderName = foldersMap.get(folderId)?.name ?? folderId;
    try {
      if (group.isMultiPost) {
        const ids = group.items.map((b) => b.id);
        await moveBookmarksFolderBatch(ids, folderId);
        flash(`已将该帖 ${group.items.length} 个楼层移至「${folderName}」`);
        if (shouldAutoArchiveOnFolder(settings, folderId)) {
          triggerAutoArchiveMedia(ids, () => setMediaRevision((r) => r + 1), 5);
        }
        return;
      }
      await moveBookmarksFolderBatch([group.primary.id], folderId);
      flash(`已移至「${folderName}」`);
      if (shouldAutoArchiveOnFolder(settings, folderId)) {
        triggerAutoArchiveMedia([group.primary.id], () => setMediaRevision((r) => r + 1), 5);
      }
    } catch {
      flash('更新分类失败，请重试');
    }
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

  const pickAdjacentReviewId = useCallback(
    (processedIds: string[]) => {
      const processedSet = new Set(processedIds);
      const list = filteredBookmarks;
      const currentIdx = activeBookmark ? list.findIndex((b) => b.id === activeBookmark.id) : 0;
      for (let i = Math.max(0, currentIdx + 1); i < list.length; i++) {
        if (!processedSet.has(list[i]!.id)) return list[i]!.id;
      }
      for (let i = Math.max(0, currentIdx - 1); i >= 0; i--) {
        if (!processedSet.has(list[i]!.id)) return list[i]!.id;
      }
      return null;
    },
    [filteredBookmarks, activeBookmark],
  );

  const runWithReviewDraftGuard = useCallback(
    (label: string, action: () => void) => {
      if (isReviewView && activeBookmark) {
        const currDraft = reviewDrafts[activeBookmark.id];
        if (isDraftEffectivelyDirty(currDraft, activeBookmark, folders)) {
          setPendingDirtyAction({ label, onConfirm: action });
          return;
        }
      }
      action();
    },
    [isReviewView, activeBookmark, reviewDrafts, folders],
  );

  const recordSessionSummary = useCallback(
    (delta: {
      appliedCount: number;
      skippedCount: number;
      createdFolders: string[];
      targetFolderId?: string;
    }) => {
      setReviewSessionSummary((prev) => ({
        appliedCount: (prev?.appliedCount ?? 0) + delta.appliedCount,
        skippedCount: (prev?.skippedCount ?? 0) + delta.skippedCount,
        createdFolders: Array.from(
          new Set([...(prev?.createdFolders ?? []), ...delta.createdFolders]),
        ),
        lastTargetFolderId: delta.targetFolderId ?? prev?.lastTargetFolderId,
      }));
    },
    [],
  );

  const handleApproveReviewItem = useCallback(
    async (bookmark: BookmarkRecord, draft: ReviewDraft): Promise<boolean> => {
      if (!bookmark.aiSuggestion || reviewActionLockRef.current) return false;
      reviewActionLockRef.current = true;
      setBatchReviewBusy(true);
      try {
        const nextId = pickAdjacentReviewId([bookmark.id]);
        const expectedVersion =
          draft.suggestionVersion || getSuggestionVersion(bookmark.aiSuggestion);
        const submitDraftRev = draftRevisionsRef.current.get(bookmark.id) ?? 0;
        const updated = await applyAiSuggestionToBookmark(bookmark.id, bookmark.aiSuggestion, {
          allowCreateFolder: !draft.overrideFolderId,
          overrideFolderId: draft.overrideFolderId || undefined,
          overrideTags: draft.tags,
          overrideSummary: draft.summary,
          expectedSuggestionVersion: expectedVersion,
          requireReviewStatus: true,
        });
        if (!updated) {
          flash('该记录已删除、已处理或建议已更新，已跳过未覆盖');
          return false;
        }
        setReviewDrafts((prev) => {
          const curr = prev[bookmark.id];
          if (curr && curr.suggestionVersion !== expectedVersion) return prev;
          if ((draftRevisionsRef.current.get(bookmark.id) ?? 0) !== submitDraftRev) return prev;
          const next = { ...prev };
          delete next[bookmark.id];
          return next;
        });
        const createdNew =
          !draft.overrideFolderId &&
          !folders.some(
            (f) =>
              f.name.trim().toLowerCase() ===
              bookmark.aiSuggestion!.folderName.trim().toLowerCase(),
          )
            ? [bookmark.aiSuggestion.folderName.trim()]
            : [];
        recordSessionSummary({
          appliedCount: 1,
          skippedCount: 0,
          createdFolders: createdNew,
          targetFolderId: updated.folderId,
        });
        setSelectedId(nextId);
        const folderName =
          foldersMap.get(updated.folderId)?.name ??
          createdNew[0] ??
          bookmark.aiSuggestion.folderName;
        flash(`已采纳并归入「${folderName}」`);
        return true;
      } catch (err) {
        flash(`采纳失败（事务已回滚，未写入改动，可重试）：${(err as Error).message}`);
        return false;
      } finally {
        reviewActionLockRef.current = false;
        setBatchReviewBusy(false);
      }
    },
    [pickAdjacentReviewId, folders, foldersMap, recordSessionSummary, flash],
  );

  const handleDismissReviewItem = useCallback(
    async (bookmark: BookmarkRecord) => {
      if (reviewActionLockRef.current) return;
      reviewActionLockRef.current = true;
      setBatchReviewBusy(true);
      try {
        const nextId = pickAdjacentReviewId([bookmark.id]);
        const expectedSuggestions = {
          [bookmark.id]: getSuggestionVersion(bookmark.aiSuggestion),
        };
        const submitDraftRev = draftRevisionsRef.current.get(bookmark.id) ?? 0;
        const res = await dismissAiSuggestionsBatchDetailed([bookmark.id], {
          expectedSuggestions,
        });
        if (res.dismissedCount === 0) {
          const reasonText =
            res.skippedItems.length > 0 ? `（${formatSkipReasons(res.skippedItems)}）` : '';
          flash(`未能忽略该建议${reasonText}`);
          return;
        }
        setReviewDrafts((prev) => {
          const curr = prev[bookmark.id];
          if (curr && curr.suggestionVersion !== expectedSuggestions[bookmark.id]) return prev;
          if ((draftRevisionsRef.current.get(bookmark.id) ?? 0) !== submitDraftRev) return prev;
          const next = { ...prev };
          delete next[bookmark.id];
          return next;
        });
        setSelectedId(nextId);
        flash('已忽略该建议（保留收藏与离线快照）');
      } catch (err) {
        flash(`忽略失败（未写入改动，可重试）：${(err as Error).message}`);
      } finally {
        reviewActionLockRef.current = false;
        setBatchReviewBusy(false);
      }
    },
    [pickAdjacentReviewId, flash],
  );

  const handleSkipReviewItem = useCallback(
    (bookmark: BookmarkRecord) => {
      const list = filteredBookmarks;
      if (list.length <= 1) return;
      const idx = list.findIndex((b) => b.id === bookmark.id);
      const nextItem = list[(idx + 1) % list.length];
      if (nextItem && nextItem.id !== bookmark.id) {
        setSelectedId(nextItem.id);
        flash('已跳过并保留待审核状态');
      }
    },
    [filteredBookmarks, flash],
  );

  const handleResolvePendingDirty = useCallback(
    async (mode: 'save' | 'discard' | 'cancel') => {
      const pending = pendingDirtyAction;
      if (!pending) return;
      if (mode === 'cancel') {
        setPendingDirtyAction(null);
        return;
      }
      if (mode === 'discard' && activeBookmark) {
        setReviewDrafts((prev) => {
          const next = { ...prev };
          delete next[activeBookmark.id];
          return next;
        });
        setPendingDirtyAction(null);
        pending.onConfirm();
        return;
      }
      if (mode === 'save' && activeBookmark) {
        const draft =
          reviewDrafts[activeBookmark.id] ?? createInitialReviewDraft(activeBookmark, folders);
        const ok = await handleApproveReviewItem(activeBookmark, draft);
        if (ok) {
          setPendingDirtyAction(null);
          pending.onConfirm();
        }
      }
    },
    [pendingDirtyAction, activeBookmark, reviewDrafts, folders, handleApproveReviewItem],
  );

  const freezeReviewBatch = useCallback(
    (
      items: BookmarkRecord[],
      action: 'approve' | 'dismiss',
      onlyExistingFolders: boolean,
    ): FrozenReviewBatch => {
      const existingLower = new Set(folders.map((f) => f.name.trim().toLowerCase()));
      const seen = new Set<string>();
      const frozenIds: string[] = [];
      const expectedSuggestions: Record<string, string> = {};
      const expectedFolderIds: Record<string, string> = {};
      const frozenDraftRevisions: Record<string, number> = {};
      const folderOverrides: Record<string, string> = {};
      const tagOverrides: Record<string, string[]> = {};
      const summaryOverrides: Record<string, string> = {};
      const dirtyDraftIds: string[] = [];
      const conflictingDraftIds: string[] = [];
      const newFolderMap = new Map<string, string>();
      let eligibleDirtyCount = 0;

      for (const item of items) {
        if (item.aiStatus !== 'review' || !item.aiSuggestion || seen.has(item.id)) continue;
        seen.add(item.id);
        frozenIds.push(item.id);
        const currentVersion = getSuggestionVersion(item.aiSuggestion);
        expectedSuggestions[item.id] = currentVersion;
        expectedFolderIds[item.id] = item.folderId;
        frozenDraftRevisions[item.id] = draftRevisionsRef.current.get(item.id) ?? 0;

        const draft = reviewDrafts[item.id];
        const isVersionMatch = Boolean(draft && draft.suggestionVersion === currentVersion);
        const isDirty = Boolean(draft && isDraftEffectivelyDirty(draft, item, folders));
        const isConflicted = Boolean(draft && !isVersionMatch);

        if (isConflicted) {
          conflictingDraftIds.push(item.id);
          continue;
        }
        if (isDirty && draft) {
          dirtyDraftIds.push(item.id);
          const base = createInitialReviewDraft(item, folders);
          if (draft.overrideFolderId) {
            folderOverrides[item.id] = draft.overrideFolderId;
          }
          if (
            draft.tags.length !== base.tags.length ||
            draft.tags.some((t, idx) => t !== base.tags[idx])
          ) {
            tagOverrides[item.id] = [...draft.tags];
          }
          if (draft.summary !== base.summary) {
            summaryOverrides[item.id] = draft.summary;
          }
        }

        const effectiveOverride = isVersionMatch ? draft?.overrideFolderId : undefined;
        let isEligibleForExisting = false;
        if (effectiveOverride && foldersMap.has(effectiveOverride)) {
          isEligibleForExisting = true;
        } else {
          const folderName = item.aiSuggestion.folderName.trim();
          if (folderName) {
            const lower = folderName.toLowerCase();
            if (existingLower.has(lower)) {
              isEligibleForExisting = true;
            } else if (!onlyExistingFolders && !newFolderMap.has(lower)) {
              newFolderMap.set(lower, folderName);
            }
          }
        }
        if (isDirty && (!onlyExistingFolders || isEligibleForExisting)) {
          eligibleDirtyCount++;
        }
      }

      return {
        action,
        onlyExistingFolders,
        isBulkScope: bulkMode,
        frozenIds,
        expectedSuggestions,
        expectedFolderIds,
        frozenDraftRevisions,
        folderOverrides,
        tagOverrides,
        summaryOverrides,
        dirtyDraftIds,
        conflictingDraftIds,
        newFolderNames: Array.from(newFolderMap.values()),
        eligibleDirtyCount,
      };
    },
    [folders, foldersMap, reviewDrafts, bulkMode],
  );

  const hasFrozenDraftChanged = useCallback((frozen: FrozenReviewBatch) => {
    for (const id of frozen.frozenIds) {
      const currentRev = draftRevisionsRef.current.get(id) ?? 0;
      if (currentRev !== (frozen.frozenDraftRevisions[id] ?? 0)) {
        return true;
      }
    }
    return false;
  }, []);

  const handleUpdateReviewDraft = useCallback(
    (id: string, next: ReviewDraft) => {
      draftRevisionsRef.current.set(id, (draftRevisionsRef.current.get(id) ?? 0) + 1);
      setReviewDrafts((prev) => ({
        ...prev,
        [id]: next,
      }));
      if (pendingBatchAction?.frozenIds.includes(id)) {
        setPendingBatchAction(null);
        flash('草稿已变更，已取消旧的批量确认，请重新发起');
      }
    },
    [pendingBatchAction, flash],
  );

  const handleDiscardReviewDraft = useCallback(
    (id: string) => {
      draftRevisionsRef.current.set(id, (draftRevisionsRef.current.get(id) ?? 0) + 1);
      setReviewDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (pendingBatchAction?.frozenIds.includes(id)) {
        setPendingBatchAction(null);
        flash('草稿已变更，已取消旧的批量确认，请重新发起');
      }
    },
    [pendingBatchAction, flash],
  );

  const executeFrozenBatchApprove = useCallback(
    async (frozen: FrozenReviewBatch, mode: 'applyWithDrafts' | 'skipDrafts') => {
      if (reviewActionLockRef.current) return;
      if (hasFrozenDraftChanged(frozen)) {
        setPendingBatchAction(null);
        flash('草稿已变更，已取消旧的批量确认，请重新发起');
        return;
      }
      const excluded = new Set<string>(frozen.conflictingDraftIds);
      if (mode === 'skipDrafts') {
        for (const id of frozen.dirtyDraftIds) excluded.add(id);
      }
      const targetIds = frozen.frozenIds.filter((id) => !excluded.has(id));
      const conflictSkipCount = frozen.conflictingDraftIds.length;
      const draftSkipCount = mode === 'skipDrafts' ? frozen.dirtyDraftIds.length : 0;

      if (targetIds.length === 0) {
        setPendingBatchAction(null);
        const reasons: string[] = [];
        if (draftSkipCount > 0) reasons.push(`保留未保存草稿 ${draftSkipCount} 条`);
        if (conflictSkipCount > 0) reasons.push(`建议版本冲突 ${conflictSkipCount} 条`);
        flash(`未写入任何改动（${reasons.join('、') || '无可采纳条目'}）`);
        return;
      }

      reviewActionLockRef.current = true;
      setBatchReviewBusy(true);
      try {
        const res = await applyAiSuggestionsBatch(targetIds, {
          allowCreateFolder: !frozen.onlyExistingFolders,
          onlyExistingFolders: frozen.onlyExistingFolders,
          folderOverrides: mode === 'applyWithDrafts' ? frozen.folderOverrides : undefined,
          tagOverrides: mode === 'applyWithDrafts' ? frozen.tagOverrides : undefined,
          summaryOverrides: mode === 'applyWithDrafts' ? frozen.summaryOverrides : undefined,
          expectedSuggestions: frozen.expectedSuggestions,
          expectedFolderIds: frozen.expectedFolderIds,
        });
        if (res.appliedCount > 0) {
          const appliedDraftCount =
            mode === 'applyWithDrafts'
              ? res.appliedIds.filter((id) => frozen.dirtyDraftIds.includes(id)).length
              : 0;
          setReviewDrafts((prev) => {
            const next = { ...prev };
            for (const id of res.appliedIds) {
              const revUnchanged =
                (draftRevisionsRef.current.get(id) ?? 0) === (frozen.frozenDraftRevisions[id] ?? 0);
              if (
                revUnchanged &&
                next[id] &&
                next[id]!.suggestionVersion === frozen.expectedSuggestions[id]
              ) {
                delete next[id];
              }
            }
            return next;
          });
          recordSessionSummary({
            appliedCount: res.appliedCount,
            skippedCount: res.skippedCount + conflictSkipCount + draftSkipCount,
            createdFolders: res.createdFolders,
          });
          if (frozen.isBulkScope) {
            exitBulkMode();
          }
          setSelectedId(pickAdjacentReviewId(res.appliedIds));
          setPendingBatchAction(null);
          const parts: string[] = [`已采纳 ${res.appliedCount} 条`];
          if (appliedDraftCount > 0) {
            parts.push(`含修订草稿 ${appliedDraftCount} 条`);
          }
          if (res.createdFolders.length > 0) {
            parts.push(`新建分类：${res.createdFolders.join('、')}`);
          }
          if (res.skippedCount > 0) {
            parts.push(`跳过 ${res.skippedCount} 条（${formatSkipReasons(res.skippedItems)}）`);
          }
          if (draftSkipCount > 0) {
            parts.push(`保留未保存草稿 ${draftSkipCount} 条`);
          }
          if (conflictSkipCount > 0) {
            parts.push(`草稿版本冲突未套用 ${conflictSkipCount} 条`);
          }
          flash(parts.join('，'));
          return;
        }
        setPendingBatchAction(null);
        const parts: string[] = [];
        if (res.skippedCount > 0) {
          parts.push(`跳过 ${res.skippedCount} 条（${formatSkipReasons(res.skippedItems)}）`);
        }
        if (draftSkipCount > 0) parts.push(`保留草稿 ${draftSkipCount} 条`);
        if (conflictSkipCount > 0) parts.push(`版本冲突 ${conflictSkipCount} 条`);
        flash(
          parts.length > 0
            ? `未写入任何改动：${parts.join('，')}`
            : '没有可采纳的已有分类条目，请点击“一键全部采纳”或改选分类',
        );
      } catch (err) {
        flash(`批量采纳失败（事务已回滚，未写入任何改动，可重试）：${(err as Error).message}`);
      } finally {
        reviewActionLockRef.current = false;
        setBatchReviewBusy(false);
      }
    },
    [hasFrozenDraftChanged, recordSessionSummary, exitBulkMode, pickAdjacentReviewId, flash],
  );

  const executeFrozenBatchDismiss = useCallback(
    async (frozen: FrozenReviewBatch) => {
      if (reviewActionLockRef.current) return;
      if (hasFrozenDraftChanged(frozen)) {
        setPendingBatchAction(null);
        flash('草稿已变更，已取消旧的批量确认，请重新发起');
        return;
      }
      reviewActionLockRef.current = true;
      setBatchReviewBusy(true);
      try {
        const res = await dismissAiSuggestionsBatchDetailed(frozen.frozenIds, {
          expectedSuggestions: frozen.expectedSuggestions,
        });
        if (res.dismissedCount > 0) {
          setReviewDrafts((prev) => {
            const next = { ...prev };
            for (const id of res.dismissedIds) {
              const revUnchanged =
                (draftRevisionsRef.current.get(id) ?? 0) === (frozen.frozenDraftRevisions[id] ?? 0);
              if (
                revUnchanged &&
                next[id] &&
                next[id]!.suggestionVersion === frozen.expectedSuggestions[id]
              ) {
                delete next[id];
              }
            }
            return next;
          });
          if (frozen.isBulkScope) {
            exitBulkMode();
          }
          setSelectedId(pickAdjacentReviewId(res.dismissedIds));
        }
        setPendingBatchAction(null);
        const skipText =
          res.skippedCount > 0
            ? `，跳过 ${res.skippedCount} 条（${formatSkipReasons(res.skippedItems)}）`
            : '';
        flash(`已忽略 ${res.dismissedCount} 条待审核建议（保留收藏与快照）${skipText}`);
      } catch (err) {
        flash(`批量忽略失败（未写入任何改动，可重试）：${(err as Error).message}`);
      } finally {
        reviewActionLockRef.current = false;
        setBatchReviewBusy(false);
      }
    },
    [hasFrozenDraftChanged, exitBulkMode, pickAdjacentReviewId, flash],
  );

  const handleBatchApproveReview = (onlyExistingFolders: boolean) => {
    if (reviewBatchMeta.reviewItems.length === 0 || reviewActionLockRef.current) return;
    const frozen = freezeReviewBatch(reviewBatchMeta.reviewItems, 'approve', onlyExistingFolders);
    if (frozen.dirtyDraftIds.length > 0 || frozen.conflictingDraftIds.length > 0) {
      setPendingBatchAction(frozen);
      return;
    }
    setPendingBatchAction(null);
    void executeFrozenBatchApprove(frozen, 'applyWithDrafts');
  };

  const handleRequestBatchDismissReview = () => {
    if (reviewBatchMeta.reviewItems.length === 0 || reviewActionLockRef.current) return;
    if (pendingBatchAction?.action === 'dismiss') {
      setPendingBatchAction(null);
      return;
    }
    const frozen = freezeReviewBatch(reviewBatchMeta.reviewItems, 'dismiss', false);
    setPendingBatchAction(frozen);
  };

  const handleUndoAiReviewBatch = useCallback(
    async (batchId: string) => {
      if (reviewActionLockRef.current) return;
      reviewActionLockRef.current = true;
      setBatchReviewBusy(true);
      try {
        const res = await undoAiReviewBatch(batchId);
        const msg = formatUndoAiReviewBatchSummary(res);
        setLastUndoResultMessage(msg);
        flash(msg);
        return res;
      } catch (err) {
        const msg = `撤销失败（事务已回滚，未写入改动）：${(err as Error).message}`;
        setLastUndoResultMessage(msg);
        flash(msg);
        return undefined;
      } finally {
        reviewActionLockRef.current = false;
        setBatchReviewBusy(false);
      }
    },
    [flash],
  );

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
      if (next && shouldAutoArchiveOnStar(settings) && bookmark.hasSnapshot) {
        triggerAutoArchiveMedia([bookmark.id], () => setMediaRevision((r) => r + 1));
      }
    },
    [flash, settings],
  );

  const handleArchiveActiveImages = useCallback(async () => {
    if (!activeGroup || archivingPost) return;
    setArchivingPost(true);
    try {
      let totalSaved = 0;
      let totalReused = 0;
      let totalFailed = 0;
      let totalBytes = 0;
      let rateLimited = false;
      for (const item of activeGroup.items) {
        const res = await sendMessage('archiveBookmarkImages', {
          bookmarkId: item.id,
          trigger: 'manual',
        });
        totalSaved += res.saved;
        totalReused += res.reused;
        totalFailed += res.failed;
        totalBytes += res.totalBytes;
        if (res.rateLimited) {
          rateLimited = true;
          break;
        }
      }
      setMediaRevision((r) => r + 1);
      if (rateLimited) {
        flash('源站限流，已暂停本批抓图');
      } else if (totalSaved > 0 || totalReused > 0) {
        const reusedText = totalReused > 0 ? `，复用 ${totalReused} 张` : '';
        const failText = totalFailed > 0 ? `，失败 ${totalFailed} 张` : '';
        flash(
          `已离线留存 ${totalSaved} 张图片（${formatBytes(totalBytes)}${reusedText}${failText}）`,
        );
      } else if (totalFailed > 0) {
        flash(`留档失败 ${totalFailed} 张，请稍后重试`);
      } else {
        flash('暂无可留档的新图片');
      }
    } finally {
      setArchivingPost(false);
    }
  }, [activeGroup, archivingPost, flash]);

  const handleReleaseActiveImages = useCallback(async () => {
    if (!activeGroup) return;
    let freedBytes = 0;
    let freedAssets = 0;
    for (const item of activeGroup.items) {
      const res = await sendMessage('removeBookmarkMedia', { bookmarkId: item.id });
      freedBytes += res.freedBytes;
      freedAssets += res.freedAssets;
    }
    setMediaRevision((r) => r + 1);
    flash(
      freedAssets > 0
        ? `已释放本文 ${freedAssets} 张离线图片（${formatBytes(freedBytes)}），保留文字快照`
        : '已移除本文图片留档引用（共享资产仍保留）',
    );
  }, [activeGroup, flash]);

  const handleArchiveSingleImage = useCallback(
    async (bookmarkId: string, url: string) => {
      const norm = normalizeMediaUrl(url) ?? url;
      setArchivingUrls((prev) => {
        const next = new Set(prev);
        next.add(norm);
        return next;
      });
      try {
        const res = await sendMessage('archiveBookmarkImages', {
          bookmarkId,
          urls: [url],
          trigger: 'manual',
          forceRetry: true,
        });
        setMediaRevision((r) => r + 1);
        if (res.rateLimited) {
          flash('源站限流，请稍后再试');
        } else if (res.saved > 0 || res.reused > 0) {
          flash(`已离线留存图片（${formatBytes(res.totalBytes)}）`);
        } else {
          flash(res.errors[0] || '图片留存失败');
        }
      } finally {
        setArchivingUrls((prev) => {
          const next = new Set(prev);
          next.delete(norm);
          return next;
        });
      }
    },
    [flash],
  );

  const handleRemoveSingleImage = useCallback(
    async (bookmarkId: string, normalizedUrl: string) => {
      await sendMessage('removeBookmarkMedia', { bookmarkId, normalizedUrl });
      setMediaRevision((r) => r + 1);
      flash('已移除该图片的本地留档');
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
        if (shouldAutoArchiveOnStar(settings) && group.primary.hasSnapshot) {
          triggerAutoArchiveMedia([group.primary.id], () => setMediaRevision((r) => r + 1));
        }
      }
    },
    [flash, handleToggleStar, settings],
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

  // 切帖时同步个人批注、重置浮层与记忆阅读位置（切换前先刷盘未保存批注防丢字）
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
      setNoteExpanded(false);
      setNoteSaveState('idle');
    } else if (!noteDirtyRef.current && activeBookmarkNote !== noteDraftRef.current) {
      noteDraftRef.current = activeBookmarkNote;
      setNoteDraft(activeBookmarkNote);
      setNoteExpanded(false);
    }
  }, [activeBookmarkId, activeBookmarkNote]);

  // 切换文章组时重置面板状态，并按偏好恢复同会话阅读位置
  useEffect(() => {
    const prevGroupKey = prevGroupKeyRef.current;
    if (prevGroupKey === activeGroupKey) return;
    prevGroupKeyRef.current = activeGroupKey;

    setMetaDetailsExpanded(false);
    summaryManualToggleRef.current = false;
    setSummaryExpanded(settings.reader.expandAiSummary);
    setReadProgress(0);
    setActiveHeadingId(null);
    setCategoryMenuOpen(false);
    setReaderMoreOpen(false);
    setMoreCategoryExpanded(false);
    setTypographyOpen(false);

    if (
      activeGroupKey &&
      !pendingReturnRestoreRef.current &&
      !pendingScrollFloorIdRef.current &&
      settings.reader.rememberReadingPosition
    ) {
      const remembered = readingPositionsRef.current.get(activeGroupKey);
      if (remembered) {
        pendingPositionRestoreRef.current = { groupKey: activeGroupKey, anchor: remembered };
        return;
      }
    }

    if (!pendingReturnRestoreRef.current && readerScrollRef.current) {
      readerScrollRef.current.scrollTop = 0;
    }
  }, [activeGroupKey, settings.reader.expandAiSummary, settings.reader.rememberReadingPosition]);

  // 组件卸载前刷盘待保存批注
  useEffect(() => {
    return () => {
      if (noteDebounceRef.current !== null) {
        clearTimeout(noteDebounceRef.current);
      }
    };
  }, []);

  const closeDrawerSidebar = useCallback(
    (reason: 'trigger' | 'nav' | 'viewport' | 'modal' = 'trigger') => {
      drawerCloseReasonRef.current = reason;
      setDrawerSidebarOpen(false);
    },
    [],
  );

  // 中/窄屏导航抽屉：打开移焦至内部；关闭在 React 移除背景 inert 后按原因落焦至可见控件
  useEffect(() => {
    if (isDrawerActive && !wasDrawerActiveRef.current) {
      const aside = drawerAsideRef.current;
      if (aside) {
        const focusables = getFocusableElements(aside);
        if (focusables[0]) {
          focusables[0].focus();
        } else {
          aside.focus();
        }
      }
    } else if (!isDrawerActive && wasDrawerActiveRef.current) {
      const reason = drawerCloseReasonRef.current ?? 'trigger';
      drawerCloseReasonRef.current = null;
      const prev = drawerPrevFocusRef.current;
      drawerPrevFocusRef.current = null;

      if (reason === 'trigger') {
        if (prev?.isConnected) {
          prev.focus();
        } else if (sidebarToggleRef.current?.isConnected) {
          sidebarToggleRef.current.focus();
        } else if (inlineSidebarCollapseRef.current?.isConnected) {
          inlineSidebarCollapseRef.current.focus();
        }
      } else if (reason === 'nav') {
        const firstListBtn = listParentRef.current?.querySelector<HTMLElement>(
          '[data-testid="vault-list-item"] button',
        );
        if (firstListBtn?.isConnected) {
          firstListBtn.focus();
        } else if (sidebarToggleRef.current?.isConnected) {
          sidebarToggleRef.current.focus();
        } else if (inlineSidebarCollapseRef.current?.isConnected) {
          inlineSidebarCollapseRef.current.focus();
        }
      } else if (reason === 'viewport') {
        if (showInlineSidebar && inlineSidebarCollapseRef.current?.isConnected) {
          inlineSidebarCollapseRef.current.focus();
        } else if (sidebarToggleRef.current?.isConnected) {
          sidebarToggleRef.current.focus();
        } else {
          const exitFocusBtn = document.querySelector<HTMLElement>(
            '[data-testid="reader-exit-focus-btn"]',
          );
          exitFocusBtn?.focus();
        }
      }
    }
    wasDrawerActiveRef.current = isDrawerActive;
  }, [isDrawerActive, showInlineSidebar]);

  // 中/窄屏导航抽屉：Tab/Shift+Tab 焦点闭环、焦点逃逸拦截、Esc 优先关闭并归还触发器
  useEffect(() => {
    if (!isDrawerActive) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (commandOpen || settingsOpen) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDrawerSidebar('trigger');
        return;
      }

      if (e.key === 'Tab') {
        const aside = drawerAsideRef.current;
        if (!aside) return;
        const focusables = getFocusableElements(aside);
        if (focusables.length === 0) {
          e.preventDefault();
          aside.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !aside.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !aside.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (commandOpen || settingsOpen) return;
      const aside = drawerAsideRef.current;
      if (!aside) return;
      const target = e.target as Node | null;
      if (target && aside.contains(target)) return;
      const focusables = getFocusableElements(aside);
      if (focusables[0]) {
        focusables[0].focus();
      } else {
        aside.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [isDrawerActive, commandOpen, settingsOpen, closeDrawerSidebar]);

  const handleOpenSidebar = () => {
    if (isWideLayout) {
      setSidebarOpen(true);
    } else {
      drawerPrevFocusRef.current = document.activeElement as HTMLElement | null;
      drawerCloseReasonRef.current = null;
      setDrawerSidebarOpen(true);
    }
  };

  const handleCloseSidebar = () => {
    if (isWideLayout) {
      setSidebarOpen(false);
    } else {
      closeDrawerSidebar('trigger');
    }
  };

  const captureReadingAnchor = useCallback((): ReadingAnchor | null => {
    const container = readerScrollRef.current;
    if (!container) return null;
    const scrollTop = container.scrollTop;
    if (scrollTop <= 16) {
      return { scrollTop };
    }
    const containerRect = container.getBoundingClientRect();
    // 避开多楼吸顶楼层导航条遮挡，以实际可见阅读行起点作为锚点基线
    let readingTop = containerRect.top + 8;
    const stickyNav = container.querySelector<HTMLElement>('[data-testid="reader-floor-nav"]');
    if (stickyNav) {
      const navRect = stickyNav.getBoundingClientRect();
      if (navRect.bottom > containerRect.top && navRect.top <= containerRect.top + 4) {
        readingTop = Math.max(readingTop, navRect.bottom + 4);
      }
    }

    const pickFromNodes = (
      nodes: NodeListOf<HTMLElement>,
      scope: 'content' | 'floor',
    ): ReadingAnchor | null => {
      const upperBandBottom = Math.min(containerRect.bottom - 16, readingTop + 140);
      let firstVisible: { node: HTMLElement; index: number; top: number } | null = null;
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]!;
        const rect = node.getBoundingClientRect();
        if (rect.height <= 0 || rect.bottom <= readingTop || rect.top >= containerRect.bottom) {
          continue;
        }
        if (!firstVisible) {
          firstVisible = { node, index: i, top: rect.top };
        }
        if (rect.top >= readingTop - 8 && rect.top <= upperBandBottom) {
          return node.id
            ? {
                scrollTop,
                anchorScope: scope,
                anchorType: 'id',
                anchorId: node.id,
                offsetTop: rect.top - containerRect.top,
              }
            : {
                scrollTop,
                anchorScope: scope,
                anchorType: 'index',
                anchorIndex: i,
                offsetTop: rect.top - containerRect.top,
              };
        }
      }
      if (!firstVisible) return null;
      return firstVisible.node.id
        ? {
            scrollTop,
            anchorScope: scope,
            anchorType: 'id',
            anchorId: firstVisible.node.id,
            offsetTop: firstVisible.top - containerRect.top,
          }
        : {
            scrollTop,
            anchorScope: scope,
            anchorType: 'index',
            anchorIndex: firstVisible.index,
            offsetTop: firstVisible.top - containerRect.top,
          };
    };

    // 优先命中正文段落/标题细粒度锚点，无可见正文锚点时才回退到楼层容器
    const contentAnchor = pickFromNodes(
      container.querySelectorAll<HTMLElement>('[data-md-anchor]'),
      'content',
    );
    if (contentAnchor) return contentAnchor;

    const floorAnchor = pickFromNodes(
      container.querySelectorAll<HTMLElement>('[data-testid="reader-floor-section"]'),
      'floor',
    );
    return floorAnchor ?? { scrollTop };
  }, []);

  const syncActiveHeading = useCallback(
    (container: HTMLElement) => {
      if (outlineEntries.length === 0) {
        setActiveHeadingId(null);
        return;
      }
      const containerRect = container.getBoundingClientRect();
      let currentId: string | null = outlineEntries[0]?.id ?? null;
      for (const entry of outlineEntries) {
        const target = document.getElementById(entry.id);
        if (!target) continue;
        const relTop = target.getBoundingClientRect().top - containerRect.top;
        if (relTop <= 96) {
          currentId = entry.id;
        } else {
          break;
        }
      }
      setActiveHeadingId((prev) => (prev === currentId ? prev : currentId));
    },
    [outlineEntries],
  );

  const restoreReadingAnchor = useCallback(
    (anchor: ReadingAnchor | null) => {
      const container = readerScrollRef.current;
      if (!container || !anchor) return;
      if (anchor.scrollTop <= 16) {
        container.scrollTop = anchor.scrollTop;
      } else {
        let target: HTMLElement | null = null;
        if (anchor.anchorType === 'id' && anchor.anchorId) {
          target = document.getElementById(anchor.anchorId);
        } else if (anchor.anchorType === 'index' && anchor.anchorIndex !== undefined) {
          const selector =
            anchor.anchorScope === 'floor'
              ? '[data-testid="reader-floor-section"]'
              : '[data-md-anchor]';
          const nodes = container.querySelectorAll<HTMLElement>(selector);
          target = nodes[anchor.anchorIndex] ?? null;
        }
        if (target) {
          const containerRect = container.getBoundingClientRect();
          const targetRect = target.getBoundingClientRect();
          const nextTop =
            container.scrollTop + (targetRect.top - containerRect.top) - (anchor.offsetTop ?? 0);
          container.scrollTop = Math.max(0, nextTop);
        } else {
          container.scrollTop = Math.max(0, anchor.scrollTop);
        }
      }
      const maxScroll = container.scrollHeight - container.clientHeight;
      setReadProgress(
        maxScroll <= 0 ? 0 : Math.min(1, Math.max(0, container.scrollTop / maxScroll)),
      );
      syncActiveHeading(container);
    },
    [syncActiveHeading],
  );

  const handleToggleOutline = useCallback(() => {
    if (!activeGroupKey || !hasToc) return;
    setCategoryMenuOpen(false);
    setReaderMoreOpen(false);
    setMoreCategoryExpanded(false);
    setTypographyOpen(false);
    setManualOutlineChoice((prev) => ({
      ...prev,
      [activeGroupKey]: !effectiveOutlineOpen,
    }));
  }, [activeGroupKey, hasToc, effectiveOutlineOpen]);

  const handleCloseOutline = useCallback(() => {
    if (!activeGroupKey) return;
    setManualOutlineChoice((prev) => ({
      ...prev,
      [activeGroupKey]: false,
    }));
  }, [activeGroupKey]);

  const handleScrollReaderTop = useCallback(() => {
    const container = readerScrollRef.current;
    if (!container) return;
    container.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleToggleFocusMode = useCallback(
    (next?: boolean) => {
      const anchor = captureReadingAnchor();
      setCategoryMenuOpen(false);
      setReaderMoreOpen(false);
      setTypographyOpen(false);
      setFocusMode((prev) => (typeof next === 'boolean' ? next : !prev));
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          restoreReadingAnchor(anchor);
        });
      });
    },
    [captureReadingAnchor, restoreReadingAnchor],
  );

  const handleReaderPrefsChange = useCallback(
    (patch: Partial<ReaderPrefs>) => {
      const anchor = captureReadingAnchor();
      const nextReader: ReaderPrefs = {
        ...latestReaderPrefsRef.current,
        ...patch,
      };
      latestReaderPrefsRef.current = nextReader;
      const seq = ++readerPatchSeqRef.current;
      setSettings({
        ...settings,
        reader: nextReader,
      });
      if (patch.expandAiSummary !== undefined) {
        summaryManualToggleRef.current = false;
        setSummaryExpanded(patch.expandAiSummary);
      }
      if (patch.autoShowOutline !== undefined && activeGroupKey) {
        setManualOutlineChoice((prev) => {
          if (!(activeGroupKey in prev)) return prev;
          const next = { ...prev };
          delete next[activeGroupKey];
          return next;
        });
      }
      void patchSettings({ reader: patch })
        .then((next) => {
          if (seq === readerPatchSeqRef.current) {
            latestReaderPrefsRef.current = next.reader;
            setSettings(next);
          }
        })
        .catch(() => undefined);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          restoreReadingAnchor(anchor);
        });
      });
    },
    [activeGroupKey, captureReadingAnchor, restoreReadingAnchor, setSettings, settings],
  );

  const captureReturnViewBeforeSwitch = useCallback(() => {
    if (!activeGroup || !activeBookmark || isTrashView) return;
    const anchor = captureReadingAnchor();
    const listScrollTop = listParentRef.current?.scrollTop ?? savedListScrollTopRef.current ?? 0;
    setSavedReturnView({
      smartView,
      selectedFolderId,
      selectedTag,
      searchQuery,
      fullTextSearch,
      sortBy,
      sortOrder,
      selectedId: activeBookmark.id,
      groupKey: activeGroup.key,
      title: activeBookmark.title,
      listScrollTop,
      readerAnchor: anchor,
    });
  }, [
    activeGroup,
    activeBookmark,
    isTrashView,
    captureReadingAnchor,
    smartView,
    selectedFolderId,
    selectedTag,
    searchQuery,
    fullTextSearch,
    sortBy,
    sortOrder,
  ]);

  const handleReturnToSavedView = useCallback(() => {
    const target = savedReturnView;
    if (!target) return;
    setSavedReturnView(null);
    pendingReturnRestoreRef.current = target;
    setSelectedFolderId(target.selectedFolderId);
    setSmartView(target.smartView);
    setSelectedTag(target.selectedTag);
    setSearchQuery(target.searchQuery);
    setFullTextSearch(target.fullTextSearch);
    setSortBy(target.sortBy);
    setSortOrder(target.sortOrder);
    setSelectedId(target.selectedId);
    setSessionReadIds(new Set());
    setConfirmEmptyTrash(false);
    exitBulkMode();
    if (isNarrowLayout) {
      savedListScrollTopRef.current = target.listScrollTop;
      setNarrowPane('reader');
    }
  }, [savedReturnView, exitBulkMode, isNarrowLayout]);

  const handleReturnToList = useCallback(() => {
    setCategoryMenuOpen(false);
    setReaderMoreOpen(false);
    setMoreCategoryExpanded(false);
    setTypographyOpen(false);
    setNarrowPane('list');
  }, []);

  const showInlineOnboarding =
    settingsLoaded &&
    bookmarks.length === 0 &&
    trashBookmarks.length === 0 &&
    !settings.onboardingDismissed &&
    !isTrashView &&
    !isReviewView &&
    !activeBookmark;
  const showOverlayOnboarding = onboardingReplayOpen && (!showInlineOnboarding || isNarrowLayout);

  useReaderBackNavigation({
    active:
      isNarrowLayout &&
      narrowPane === 'reader' &&
      !settingsOpen &&
      !commandOpen &&
      !updateModalOpen &&
      !restoreModalOpen &&
      !showOverlayOnboarding,
    onBack: handleReturnToList,
    stateKey: 'dokeepVaultReaderBack',
    popHistoryOnDeactivate: false,
  });

  const clearOnboardingUrlMarker = useCallback(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.has('onboarding')) {
      url.searchParams.delete('onboarding');
      changed = true;
    }
    if (url.hash.includes('onboarding=')) {
      const rest = url.hash
        .replace(/^#/, '')
        .split('&')
        .filter((part) => part && !part.startsWith('onboarding='));
      url.hash = rest.length > 0 ? `#${rest.join('&')}` : '';
      changed = true;
    }
    if (changed) {
      window.history.replaceState(
        window.history.state,
        '',
        `${url.pathname}${url.search}${url.hash}`,
      );
    }
  }, []);

  const handleDismissOnboarding = useCallback(() => {
    setOnboardingReplayOpen(false);
    clearOnboardingUrlMarker();
    if (!settings.onboardingDismissed) {
      void patchSettings({
        onboardingDismissed: true,
        onboardingCompletedAt: Date.now(),
      })
        .then(setSettings)
        .catch(() => undefined);
    }
  }, [clearOnboardingUrlMarker, settings.onboardingDismissed, setSettings]);

  const handleOnboardingSelectTheme = useCallback(
    async (theme: DayAppTheme | NightAppTheme) => {
      const patch = isDayAppTheme(theme)
        ? { dayTheme: theme, theme }
        : { nightTheme: theme, theme };
      const next = await patchSettings(patch);
      setSettings(next);
    },
    [setSettings],
  );

  useEffect(() => {
    if (!showOverlayOnboarding) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleDismissOnboarding();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [showOverlayOnboarding, handleDismissOnboarding]);

  const handleReaderScroll = () => {
    const el = readerScrollRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) {
      setReadProgress(0);
    } else {
      setReadProgress(Math.min(1, Math.max(0, el.scrollTop / maxScroll)));
    }
    syncActiveHeading(el);
    if (activeGroupKey && settings.reader.rememberReadingPosition) {
      const anchor = captureReadingAnchor();
      if (anchor) {
        readingPositionsRef.current.set(activeGroupKey, anchor);
      }
    }
  };

  const handleJumpToHeading = (headingId: string) => {
    const container = readerScrollRef.current;
    const target = document.getElementById(headingId);
    if (!container || !target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const topOffset = activeGroup?.isMultiPost ? 56 : 16;
    const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - topOffset;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo({ top: Math.max(0, nextTop), behavior: reduced ? 'auto' : 'smooth' });
    setActiveHeadingId(headingId);
  };

  const handleJumpToFloor = useCallback((floorId: string) => {
    const container = readerScrollRef.current;
    const target = document.getElementById(`dokeep-floor-${floorId}`);
    if (!container || !target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - 56;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo({ top: Math.max(0, nextTop), behavior: reduced ? 'auto' : 'smooth' });
    const bar = target.querySelector('.dokeep-floor-bar');
    for (const animation of bar?.getAnimations() ?? []) animation.cancel();
    bar?.animate([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'transparent' }], {
      duration: reduced ? 1 : 1000,
      easing: 'ease-out',
    });
  }, []);

  // 快照就绪后同步初始大纲高亮，并恢复同会话位置或「返回上次阅读」的列表与段落锚点
  useEffect(() => {
    if (snapshotLoading) return;
    const container = readerScrollRef.current;
    if (container && outlineEntries.length > 0) {
      syncActiveHeading(container);
    }
  }, [snapshotLoading, outlineEntries, syncActiveHeading]);

  const activeGroupSnapshotsReady = useMemo(() => {
    if (!activeGroup) return true;
    const needed = activeGroup.items.filter((b) => b.hasSnapshot);
    return needed.every((b) => b.id in groupSnapshots);
  }, [activeGroup, groupSnapshots]);

  useEffect(() => {
    const pending = pendingPositionRestoreRef.current;
    if (
      !pending ||
      snapshotLoading ||
      !activeGroupSnapshotsReady ||
      activeGroupKey !== pending.groupKey
    ) {
      return;
    }
    pendingPositionRestoreRef.current = null;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        restoreReadingAnchor(pending.anchor);
      });
    });
  }, [activeGroupKey, snapshotLoading, activeGroupSnapshotsReady, restoreReadingAnchor]);

  useEffect(() => {
    const target = pendingReturnRestoreRef.current;
    if (!target) return;
    if (
      smartView !== target.smartView ||
      selectedFolderId !== target.selectedFolderId ||
      selectedTag !== target.selectedTag ||
      searchQuery !== target.searchQuery
    ) {
      return;
    }

    const restoreListScroll = () => {
      if (listParentRef.current) {
        listParentRef.current.scrollTop = target.listScrollTop;
      }
      virtualizer.scrollToOffset(target.listScrollTop);
    };

    const existsInView = displayGroups.some((g) => g.items.some((b) => b.id === target.selectedId));
    if (!existsInView) {
      pendingReturnRestoreRef.current = null;
      restoreListScroll();
      requestAnimationFrame(restoreListScroll);
      const fallbackId = displayGroups[0]?.primary.id ?? null;
      setSelectedId(fallbackId);
      flash(fallbackId ? '原阅读条目已不在当前视图，已切换至相邻条目' : '原阅读条目已被移动或删除');
      return;
    }

    if (snapshotLoading || !activeGroupSnapshotsReady) return;
    if (!activeGroup?.items.some((b) => b.id === target.selectedId)) return;

    pendingReturnRestoreRef.current = null;
    restoreListScroll();
    requestAnimationFrame(() => {
      restoreListScroll();
      requestAnimationFrame(() => {
        restoreReadingAnchor(target.readerAnchor);
      });
    });
  }, [
    smartView,
    selectedFolderId,
    selectedTag,
    searchQuery,
    displayGroups,
    snapshotLoading,
    activeGroupSnapshotsReady,
    activeGroup,
    virtualizer,
    restoreReadingAnchor,
    flash,
  ]);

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

  // 精读区高频键盘流快捷键：/ 聚焦搜索、J/K(↑/↓) 切帖、F 专注模式、S 星标、R 已读、O 打开原帖、Esc 逐层退出
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (
        commandOpen ||
        settingsOpen ||
        drawerSidebarOpen ||
        anyReaderMenuOpen ||
        bulkMode ||
        showOverlayOnboarding
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tagName = target?.tagName;
      if (
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        target?.isContentEditable ||
        target?.closest('[role="menu"], [role="dialog"]')
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (focusMode) {
          e.preventDefault();
          handleToggleFocusMode(false);
          return;
        }
        if (isNarrowLayout && narrowPane === 'reader') {
          e.preventDefault();
          handleReturnToList();
        }
        return;
      }

      if (e.key === '/') {
        if (showListPane && searchInputRef.current) {
          e.preventDefault();
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'f' && activeBookmark && !isReviewView) {
        e.preventDefault();
        handleToggleFocusMode();
        return;
      }

      if (lower === 'j' || e.key === 'ArrowDown') {
        if (displayGroups.length === 0) return;
        e.preventDefault();
        const idx = activeGroup ? displayGroups.findIndex((g) => g.key === activeGroup.key) : -1;
        const nextIdx = Math.min(displayGroups.length - 1, idx + 1);
        const nextGroup = displayGroups[nextIdx];
        if (nextGroup) {
          runWithReviewDraftGuard('是否先保存草稿再切换条目', () => {
            setSelectedId(nextGroup.primary.id);
            virtualizer.scrollToIndex(nextIdx, { align: 'auto' });
          });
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
          runWithReviewDraftGuard('是否先保存草稿再切换条目', () => {
            setSelectedId(prevGroup.primary.id);
            virtualizer.scrollToIndex(prevIdx, { align: 'auto' });
          });
        }
        return;
      }

      if (!activeGroup || !activeBookmark || isTrashView || isReviewView) return;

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
    drawerSidebarOpen,
    anyReaderMenuOpen,
    bulkMode,
    showOverlayOnboarding,
    focusMode,
    isNarrowLayout,
    narrowPane,
    showListPane,
    activeGroup,
    activeBookmark,
    displayGroups,
    isTrashView,
    isReviewView,
    runWithReviewDraftGuard,
    handleOpenOriginalPost,
    handleReturnToList,
    handleToggleFocusMode,
    handleToggleGroupStar,
    virtualizer,
    flash,
  ]);

  const activeFolder = activeBookmark ? foldersMap.get(activeBookmark.folderId) : undefined;

  const readerThemeClass = getReaderThemeClass(effectiveReaderTheme);

  const articleStyle = useMemo<CSSProperties>(
    () =>
      ({
        maxWidth:
          settings.reader.contentWidth === 'full'
            ? '100%'
            : `${settings.reader.contentWidth + 64}px`,
        '--reader-font-family': resolveReaderFontFamily(settings.reader.fontFamily),
        '--reader-font-size': `${settings.reader.fontSize}px`,
        '--reader-line-height': String(settings.reader.lineHeight),
        '--reader-para-gap': `${settings.reader.paragraphGap}px`,
      }) as CSSProperties,
    [settings.reader],
  );

  const switchSmartView = (view: SmartView, isDrawer: boolean) => {
    const switchNav = () => {
      if (selectedFolderId !== null || smartView !== view) {
        captureReturnViewBeforeSwitch();
      }
      setSelectedFolderId(null);
      setSmartView(view);
      setSessionReadIds(new Set());
      setConfirmEmptyTrash(false);
      setPendingBatchAction(null);
      if (view !== 'review') {
        setPendingDirtyAction(null);
        setReviewConfidenceFilter('all');
        if (sortBy === 'confidence') setSortBy('createdAt');
      }
      exitBulkMode();
      if (isNarrowLayout) {
        savedListScrollTopRef.current = 0;
        setNarrowPane('list');
      }
      if (isDrawer) closeDrawerSidebar('nav');
    };
    if (isReviewView && view !== 'review') {
      runWithReviewDraftGuard('是否先保存草稿再离开审核台', switchNav);
    } else {
      switchNav();
    }
  };

  const renderSidebarContent = (isDrawer: boolean) => (
    <>
      <div className="flex h-[46px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <VaultLogo className="h-7 w-7 shrink-0" />
          <div className="min-w-0">
            <div className="truncate text-[15px] font-bold leading-tight tracking-tight text-[var(--text-primary)]">
              DoKeep
            </div>
          </div>
        </div>
        <div className="flex items-center">
          <Button
            data-testid="vault-open-help-btn"
            variant="ghost"
            size="icon"
            className="h-8 w-7 shrink-0"
            aria-label="使用帮助与快捷键"
            title="使用帮助与快捷键"
            onClick={() => {
              if (isDrawer) closeDrawerSidebar('modal');
              openSettingsModal('help');
            }}
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </Button>
          <Button
            ref={!isDrawer ? inlineSidebarCollapseRef : undefined}
            variant="ghost"
            size="icon"
            aria-label={isDrawer ? '关闭左侧导航' : '收起左侧栏'}
            title={isDrawer ? '关闭导航 (Esc)' : '收起导航'}
            onClick={handleCloseSidebar}
          >
            <PanelLeftClose className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-2.5 py-2 text-[13px]">
        {/* 智能视图 */}
        <div className="space-y-0.5">
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-[12px] font-medium tracking-wide text-[var(--text-muted)]">
              我的收藏
            </span>
          </div>
          <div className="grid grid-cols-2 gap-0.5">
            {[
              { key: 'all' as const, label: '全部收藏', count: bookmarks.length, icon: Inbox },
              {
                key: 'starred' as const,
                label: '星标',
                count: stats.starredCount,
                icon: Star,
              },
              { key: 'unread' as const, label: '未读', count: unreadCount, icon: Circle },
              {
                key: 'review' as const,
                label: '待审核',
                count: stats.reviewAiCount,
                icon: Sparkles,
              },
              {
                key: 'broken' as const,
                label: '失效',
                count: brokenCount,
                icon: AlertTriangle,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = !selectedFolderId && smartView === item.key;
              const isStarNav = item.key === 'starred';
              const isHighlightCount =
                item.count > 0 && (item.key === 'unread' || item.key === 'review');
              const countTone =
                item.count === 0
                  ? 'text-[var(--text-muted)] opacity-45'
                  : active
                    ? isStarNav
                      ? 'text-[var(--warning-text)]'
                      : 'text-[var(--accent-text)]'
                    : isStarNav
                      ? 'text-[var(--warning-text)]'
                      : isHighlightCount
                        ? 'text-[var(--accent-text)]'
                        : 'text-[var(--text-muted)]';
              return (
                <button
                  key={item.key}
                  type="button"
                  data-testid={`nav-${item.key}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => switchSmartView(item.key, isDrawer)}
                  className={cn(
                    'flex min-w-0 items-center justify-between rounded-md px-2 text-[12px] font-medium transition-colors cursor-pointer',
                    item.key === 'all' ? 'col-span-2 h-8' : 'h-7 px-1.5',
                    active
                      ? isStarNav
                        ? 'bg-[var(--warning-soft)] text-[var(--warning-text)]'
                        : 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Icon
                      className={cn(
                        'size-3.5 shrink-0',
                        isStarNav && (active || item.count > 0)
                          ? 'fill-amber-400 text-amber-500'
                          : active
                            ? 'text-[var(--accent-text)]'
                            : 'text-[var(--text-muted)]',
                      )}
                    />
                    <span className="truncate" title={item.label}>
                      {item.label}
                    </span>
                  </span>
                  <span
                    className={cn('ml-1 shrink-0 text-[11px] font-medium tabular-nums', countTone)}
                  >
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 自定义分类目录（语义专属极简图标 + 空目录柔和降噪） */}
        <div className="space-y-0.5">
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-[12px] font-medium tracking-wide text-[var(--text-muted)]">
              分类目录
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="sidebar-manage-folders-btn"
                onClick={() => {
                  if (isDrawer) closeDrawerSidebar('modal');
                  openSettingsModal('folders');
                }}
                className="rounded px-1 py-0.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:underline cursor-pointer"
              >
                管理
              </button>
              <button
                type="button"
                aria-label="新建分类"
                title="新建分类"
                onClick={() => setCreatingFolder((v) => !v)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] hover:text-[var(--accent-text)] cursor-pointer"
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
                className="h-7 text-[12px]"
              />
              <Button variant="primary" size="xs" onClick={() => void handleCreateFolder()}>
                加
              </Button>
            </div>
          )}

          {folders.map((folder, folderIdx) => {
            const active = selectedFolderId === folder.id;
            const count = folderCounts.get(folder.id) ?? 0;
            const isEmpty = count === 0;
            const isRenaming = renamingFolderId === folder.id;
            const isMenuOpen = folderMenuId === folder.id;
            const canMoveUp = !folder.isSystem && folderIdx > 1;
            const canMoveDown = !folder.isSystem && folderIdx < folders.length - 1;
            return (
              <div
                key={folder.id}
                data-testid={`sidebar-folder-row-${folder.id}`}
                className={cn(
                  'group flex min-h-[30px] items-center justify-between rounded-[var(--radius-control)] px-2.5 py-0.5 font-medium transition-colors duration-120 ease-out',
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : cn(
                        'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                        isEmpty && 'opacity-65 hover:opacity-100',
                      ),
                )}
              >
                {isRenaming ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <Input
                      autoFocus
                      data-testid={`sidebar-rename-input-${folder.id}`}
                      aria-label={`重命名分类 ${folder.name}`}
                      value={renameFolderValue}
                      onChange={(e) => setRenameFolderValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter') void handleSubmitRenameFolder();
                        if (e.key === 'Escape') setRenamingFolderId(null);
                      }}
                      className="h-6 min-w-0 flex-1 text-[12px]"
                    />
                    <Button
                      size="xs"
                      variant="primary"
                      data-testid={`sidebar-rename-save-${folder.id}`}
                      onClick={() => void handleSubmitRenameFolder()}
                    >
                      存
                    </Button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        const menuBtn = e.currentTarget
                          .closest(`[data-testid="sidebar-folder-row-${folder.id}"]`)
                          ?.querySelector<HTMLButtonElement>(
                            `[data-testid="sidebar-folder-menu-${folder.id}"]`,
                          );
                        folderMenuAnchorRef.current = menuBtn ?? null;
                        setFolderMenuId(folder.id);
                      }}
                      onClick={() => {
                        const go = () => {
                          if (selectedFolderId !== folder.id) {
                            captureReturnViewBeforeSwitch();
                          }
                          setSelectedFolderId(folder.id);
                          setSessionReadIds(new Set());
                          exitBulkMode();
                          if (isNarrowLayout) {
                            savedListScrollTopRef.current = 0;
                            setNarrowPane('list');
                          }
                          if (isDrawer) closeDrawerSidebar('nav');
                        };
                        if (isReviewView) {
                          runWithReviewDraftGuard('是否先保存草稿再切换分类', go);
                        } else {
                          go();
                        }
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                    >
                      <FolderIcon
                        folderId={folder.id}
                        icon={folder.icon}
                        className={cn(
                          'h-4 w-4 shrink-0',
                          active ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]',
                        )}
                      />
                      <span className="truncate">{folder.name}</span>
                    </button>
                    <div className="flex items-center gap-0.5">
                      <span
                        className={cn(
                          'text-[12px] tabular-nums',
                          active
                            ? 'text-[var(--accent-text)]'
                            : isEmpty
                              ? 'text-[var(--text-muted)] opacity-55'
                              : 'text-[var(--text-muted)]',
                        )}
                      >
                        {count}
                      </span>
                      <button
                        type="button"
                        data-testid={`sidebar-folder-menu-${folder.id}`}
                        aria-label={`分类 ${folder.name} 更多操作`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        title="重命名、排序、合并或删除迁移"
                        onClick={(e) => {
                          e.stopPropagation();
                          folderMenuAnchorRef.current = e.currentTarget;
                          setFolderMenuId(isMenuOpen ? null : folder.id);
                        }}
                        className={cn(
                          'rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                          isMenuOpen
                            ? 'inline-flex opacity-100'
                            : 'hidden group-hover:inline-flex group-focus-within:inline-flex',
                        )}
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>
                      <AnchoredMenu
                        open={isMenuOpen}
                        anchorRef={folderMenuAnchorRef}
                        align="start"
                        offset={6}
                        testId={`sidebar-folder-popover-${folder.id}`}
                        ariaLabel={`${folder.name} 分类操作`}
                        onClose={() => setFolderMenuId(null)}
                        className="w-44"
                      >
                        {!folder.isSystem && (
                          <>
                            <button
                              type="button"
                              role="menuitem"
                              data-testid={`sidebar-folder-rename-${folder.id}`}
                              onClick={() => handleStartRenameFolder(folder.id, folder.name)}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-0.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                              重命名
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              disabled={!canMoveUp}
                              data-testid={`sidebar-folder-up-${folder.id}`}
                              onClick={() => void handleMoveFolderOrder(folder.id, 'up')}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-0.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-40 cursor-pointer"
                            >
                              <ArrowUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                              上移
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              disabled={!canMoveDown}
                              data-testid={`sidebar-folder-down-${folder.id}`}
                              onClick={() => void handleMoveFolderOrder(folder.id, 'down')}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-0.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-40 cursor-pointer"
                            >
                              <ArrowDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                              下移
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setFolderMenuId(null);
                            if (isDrawer) closeDrawerSidebar('modal');
                            openSettingsModal('folders');
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-0.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                        >
                          <FolderCog className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          {folder.isSystem ? '编辑图标与说明' : '合并 / 管理分类'}
                        </button>
                        {!folder.isSystem && (
                          <>
                            <div className="my-1 h-px bg-[var(--border-subtle)]" />
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setFolderMenuId(null);
                                void handleDeleteFolder(folder.id, folder.name);
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-0.5 text-left text-xs text-[var(--danger-text)] hover:bg-[var(--danger-soft)] cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              移回待整理并删除
                            </button>
                          </>
                        )}
                      </AnchoredMenu>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>

        {/* 高频标签 */}
        {topTags.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-2">
              <span className="text-[12px] font-medium tracking-wide text-[var(--text-muted)]">
                热门标签
              </span>
              <div className="flex items-center gap-2">
                {selectedTag && (
                  <button
                    type="button"
                    onClick={() => setSelectedTag(null)}
                    className="text-[12px] text-[var(--accent-text)] hover:underline cursor-pointer"
                  >
                    清除
                  </button>
                )}
                {topTags.length > 8 && (
                  <button
                    type="button"
                    aria-expanded={showAllSidebarTags}
                    onClick={() => setShowAllSidebarTags((open) => !open)}
                    className="text-[11px] hover:text-[var(--accent-text)]"
                  >
                    {showAllSidebarTags ? '收起' : '更多'}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="sidebar-manage-tags-btn"
                  onClick={() => {
                    if (isDrawer) closeDrawerSidebar('modal');
                    openSettingsModal('tags');
                  }}
                  className="text-[12px] text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:underline cursor-pointer"
                >
                  管理
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 px-1.5">
              {(showAllSidebarTags ? topTags : topTags.slice(0, 8)).map(([tag, count]) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    captureReturnViewBeforeSwitch();
                    setSelectedTag(selectedTag === tag ? null : tag);
                    exitBulkMode();
                    if (isNarrowLayout) {
                      savedListScrollTopRef.current = 0;
                      setNarrowPane('list');
                    }
                    if (isDrawer) closeDrawerSidebar('nav');
                  }}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-[var(--radius-chip)] max-w-[7.5rem] px-1.5 py-0.5 text-[11px] transition-colors duration-120 cursor-pointer',
                    selectedTag === tag
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span className="truncate">{tag}</span>
                  <span className="text-[10px] opacity-65 tabular-nums">{count}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-2 border-t border-[var(--border-subtle)] px-2.5 py-2.5 text-[12px] text-[var(--text-muted)]">
        {settingsLoaded && (
          <NativeTaskPanel
            settings={settings}
            bookmarks={bookmarks}
            reviewCount={stats.reviewAiCount}
            onOpenReview={() => {
              if (!isReviewView) captureReturnViewBeforeSwitch();
              setSelectedFolderId(null);
              setSmartView('review');
              setSessionReadIds(new Set());
              exitBulkMode();
              if (isNarrowLayout) {
                savedListScrollTopRef.current = 0;
                setNarrowPane('list');
              }
              if (isDrawer) closeDrawerSidebar('nav');
            }}
            onOpenBroken={() => {
              captureReturnViewBeforeSwitch();
              setSelectedFolderId(null);
              setSmartView('broken');
              setSessionReadIds(new Set());
              exitBulkMode();
              if (isNarrowLayout) {
                savedListScrollTopRef.current = 0;
                setNarrowPane('list');
              }
              if (isDrawer) closeDrawerSidebar('nav');
            }}
            openSettings={(tab) => {
              if (isDrawer) closeDrawerSidebar('modal');
              openSettingsModal(tab);
            }}
            flash={flash}
          />
        )}

        {settingsLoaded && settings.sync.provider !== 'none' && (
          <SyncStatusPill
            provider={settings.sync.provider}
            autoSyncEnabled={settings.sync.autoSyncEnabled}
            status={syncRuntime.status}
            lastSuccessAt={syncRuntime.lastSuccessAt ?? settings.sync.lastSyncedAt}
            lastError={syncRuntime.lastError}
            openConflictCount={openConflictCount}
            onTriggerSync={() => {
              void sendMessage('runSync', { direction: 'merge' })
                .then((res) => {
                  if (!res.ok) flash(res.message);
                })
                .catch(() => undefined);
            }}
            onOpenSyncSettings={() => {
              if (isDrawer) closeDrawerSidebar('modal');
              openSettingsModal('sync');
            }}
            onOpenConflicts={() => {
              if (isDrawer) closeDrawerSidebar('modal');
              openSettingsModal('sync', 'conflicts');
            }}
          />
        )}

        <div className="flex items-center gap-1">
          <Button
            data-testid="vault-open-settings-btn"
            variant="outline"
            size="md"
            className="h-[30px] min-w-0 flex-1 justify-start gap-1.5 px-2 whitespace-nowrap"
            title={`快照 ${stats.snapshotCount} 份 · ${formatBytes(stats.snapshotCompressedBytes)}`}
            onClick={() => {
              if (isDrawer) closeDrawerSidebar('modal');
              openSettingsModal('general');
            }}
          >
            <Settings className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">管理与设置</span>
          </Button>
          <Button
            variant="outline"
            size="icon"
            data-testid="nav-trash"
            aria-label="回收站"
            aria-current={!selectedFolderId && smartView === 'trash' ? 'page' : undefined}
            title={`回收站 · ${trashBookmarks.length}`}
            onClick={() => switchSmartView('trash', isDrawer)}
            className="relative h-[30px] min-w-8 shrink-0 gap-0.5 px-1"
          >
            <Trash2 className="size-3.5" />
            {trashBookmarks.length > 0 && (
              <span className="absolute -top-1.5 -right-1 min-w-3.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-0.5 text-[9px] leading-3 text-[var(--text-secondary)] tabular-nums">
                {trashBookmarks.length}
              </span>
            )}
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-7 shrink-0"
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
        </div>
      </div>
    </>
  );

  return (
    <div
      ref={vaultRootRef}
      data-testid="vault-fullpage"
      data-focus-mode={focusMode ? 'true' : 'false'}
      data-layout-mode={layoutMode}
      data-narrow-pane={isNarrowLayout ? narrowPane : undefined}
      className="relative flex h-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* 1. 左侧目录导航栏（宽屏内联：188–242px；中/窄屏以抽屉形式展开） */}
      {showInlineSidebar && (
        <aside
          aria-label="主导航"
          className="flex w-[clamp(210px,16.4%,242px)] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-base)]"
        >
          {renderSidebarContent(false)}
        </aside>
      )}

      {isDrawerActive && (
        <div data-testid="vault-sidebar-drawer" className="fixed inset-0 z-40 flex">
          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭导航遮罩"
            onClick={() => closeDrawerSidebar('trigger')}
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
          />
          <aside
            ref={drawerAsideRef}
            role="dialog"
            aria-modal="true"
            aria-label="导航目录"
            tabIndex={-1}
            className="relative z-10 flex h-full w-[clamp(220px,78vw,264px)] flex-col border-r border-[var(--border-strong)] bg-[var(--bg-base)] shadow-[var(--shadow-popover)] focus:outline-none"
          >
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* 2. 中间收藏列表栏（中间层 --bg-canvas，宽/中屏 298–410px，窄屏全宽切换） */}
      {showListPane && (
        <section
          aria-label="收藏列表"
          data-testid="vault-list-pane"
          inert={isDrawerActive}
          aria-hidden={isDrawerActive || undefined}
          className={cn(
            'dokeep-list-pane flex min-w-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
            isNarrowLayout ? 'w-full border-r-0' : 'w-[clamp(300px,24.3%,410px)] shrink-0',
          )}
        >
          {!showReaderPane && savedReturnView && (
            <div
              data-testid="reader-return-bar"
              className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs text-[var(--accent-text)]"
            >
              <button
                type="button"
                data-testid="reader-return-btn"
                onClick={handleReturnToSavedView}
                className="flex min-w-0 flex-1 items-center gap-1.5 truncate font-medium hover:underline cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">返回上次阅读：{savedReturnView.title}</span>
              </button>
              <button
                type="button"
                data-testid="reader-return-dismiss-btn"
                aria-label="关闭返回上次阅读提示"
                onClick={() => setSavedReturnView(null)}
                className="rounded p-0.5 hover:bg-[var(--bg-control-hover)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <div className="flex h-[58px] shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3">
            {!showInlineSidebar && (
              <Button
                ref={sidebarToggleRef}
                data-testid="vault-expand-sidebar-btn"
                variant="ghost"
                size="icon"
                aria-label="展开左侧栏"
                title="展开导航"
                onClick={handleOpenSidebar}
              >
                <PanelLeftOpen className="h-4 w-4" />
              </Button>
            )}
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-4 w-4 text-[var(--text-muted)]" />
              <Input
                ref={searchInputRef}
                data-testid="vault-search-input"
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
                    setUseRelevanceSort(true);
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
                    e.stopPropagation();
                    setSearchFocused(false);
                    e.currentTarget.blur();
                  }
                }}
                placeholder="搜标题、摘要、标签…"
                title="搜标题、摘要、标签，或使用 #标签、@作者、has:note、is:unread、in:body 等语法"
                className="h-8 bg-[var(--bg-control)] pl-8 pr-8 text-[13px]"
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => {
                    setSearchQuery('');
                    setUseRelevanceSort(true);
                    setSearchFocused(false);
                  }}
                  className="absolute top-1.5 right-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute top-1.5 right-2 rounded border border-[var(--border-strong)] px-1 font-mono text-[11px] leading-[18px] text-[var(--text-muted)]">
                  /
                </kbd>
              )}
            </div>
            <Button
              variant={effectiveFullText ? 'primary' : 'outline'}
              size="icon"
              aria-label="切换全文检索"
              aria-pressed={effectiveFullText}
              title="按需解压快照参与全文检索"
              onClick={() => setFullTextSearch((v) => !v)}
            >
              <FileSearch className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              aria-label="全局命令搜索"
              title="命令面板 (Alt+K)"
              onClick={() => setCommandOpen(true)}
            >
              <CommandIcon className="h-4 w-4" />
            </Button>
          </div>

          {searchFocused && (
            <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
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
            </div>
          )}

          <div className="shrink-0 space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            {bulkMode ? (
              <div
                data-testid="vault-bulk-header"
                className="flex items-center justify-between gap-2 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1.5 text-[12px]"
              >
                <span className="font-semibold text-[var(--accent-text)] tabular-nums">
                  {displayGroups.length < filteredBookmarks.length
                    ? `已选 ${visibleSelectedGroupCount} / ${displayGroups.length} 帖（${visibleSelectedBookmarks.length} 条）`
                    : `已选 ${visibleSelectedBookmarks.length} / ${filteredBookmarks.length}`}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="vault-bulk-select-all"
                    onClick={handleBulkSelectAllToggle}
                    className="font-medium text-[var(--accent-text)] hover:underline cursor-pointer"
                  >
                    {allVisibleSelected ? '全不选' : '全选'}
                  </button>
                  <button
                    type="button"
                    data-testid="vault-bulk-invert"
                    onClick={handleBulkInvertSelection}
                    className="text-[var(--text-secondary)] hover:text-[var(--accent-text)] hover:underline cursor-pointer"
                  >
                    反选
                  </button>
                  <button
                    type="button"
                    data-testid="vault-bulk-exit"
                    onClick={exitBulkMode}
                    className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-0.5 font-medium text-[var(--text-primary)] shadow-2xs hover:border-[var(--accent)] cursor-pointer"
                  >
                    完成
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[12px] text-[var(--text-muted)]">
                <span className="flex items-center gap-1.5 whitespace-nowrap tabular-nums">
                  {!selectedFolderId && smartView === 'starred' && (
                    <span
                      data-testid="starred-page-badge"
                      className="inline-flex items-center gap-1 font-semibold text-[var(--warning-text)]"
                    >
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                      星标精选
                    </span>
                  )}
                  {isTrashView && (
                    <span
                      data-testid="trash-page-badge"
                      className="inline-flex items-center gap-1 font-semibold text-[var(--danger-text)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      回收站
                    </span>
                  )}
                  {isReviewView ? (
                    <span
                      data-testid="review-queue-count"
                      className="font-medium text-[var(--text-primary)]"
                    >
                      {reviewHasActiveFilter
                        ? `待审核 ${filteredBookmarks.length} / ${reviewConfidenceStats.total}`
                        : `待审核 ${reviewConfidenceStats.total}`}
                    </span>
                  ) : (
                    <span>
                      {displayGroups.length < filteredBookmarks.length
                        ? `共 ${displayGroups.length} 帖 · ${filteredBookmarks.length} 条`
                        : `共 ${filteredBookmarks.length} 篇`}
                    </span>
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {isReviewView && (
                    <fieldset
                      data-testid="review-confidence-filters"
                      aria-label="置信度筛选"
                      className="inline-flex items-center gap-0.5 rounded-[var(--radius-chip)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]"
                    >
                      {(
                        [
                          { key: 'all', label: '全部', count: reviewConfidenceStats.matchedTotal },
                          { key: 'low', label: '<80%', count: reviewConfidenceStats.low },
                          { key: 'high', label: '≥90%', count: reviewConfidenceStats.high },
                        ] as const
                      ).map((opt) => {
                        const active = reviewConfidenceFilter === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            data-testid={`review-filter-${opt.key}`}
                            aria-pressed={active}
                            onClick={() => {
                              const nextKey = active && opt.key !== 'all' ? 'all' : opt.key;
                              if (nextKey === reviewConfidenceFilter) return;
                              runWithReviewDraftGuard('是否先保存草稿再切换置信度筛选', () => {
                                setReviewConfidenceFilter(nextKey);
                                setPendingBatchAction(null);
                                setBulkSelectedIds(new Set());
                              });
                            }}
                            className={cn(
                              'inline-flex h-5 items-center gap-1 rounded px-1.5 font-medium tabular-nums transition-colors cursor-pointer',
                              active
                                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            <span>{opt.label}</span>
                            {opt.key !== 'all' && <span className="opacity-75">{opt.count}</span>}
                          </button>
                        );
                      })}
                    </fieldset>
                  )}
                  {!isTrashView && !isReviewView && (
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
                        'inline-flex h-6 items-center gap-1 rounded-[var(--radius-chip)] border px-1.5 text-[11px] font-medium transition-colors cursor-pointer',
                        settings.groupByTopic
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'border-[var(--border-strong)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]',
                      )}
                    >
                      {settings.groupByTopic ? (
                        <>
                          <Layers className="h-3.5 w-3.5" />
                          按帖
                        </>
                      ) : (
                        <>
                          <List className="h-3.5 w-3.5" />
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
                      className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-chip)] border border-[var(--border-strong)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)] cursor-pointer"
                    >
                      <ListChecks className="h-3.5 w-3.5" />
                      多选
                    </button>
                  )}
                  {!isTrashView && (
                    <div className="inline-flex items-center gap-1">
                      {searchQuery.trim() && (
                        <button
                          type="button"
                          data-testid="vault-relevance-sort-toggle"
                          aria-pressed={useRelevanceSort}
                          title={
                            useRelevanceSort
                              ? '当前按搜索相关度优先排序，点击切回时间排序'
                              : '点击切换为按搜索相关度优先排序'
                          }
                          onClick={() => setUseRelevanceSort((v) => !v)}
                          className={cn(
                            'inline-flex h-6 items-center rounded-[var(--radius-chip)] border px-1.5 text-[11px] font-medium transition-colors cursor-pointer',
                            useRelevanceSort
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                              : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]',
                          )}
                        >
                          相关度
                        </button>
                      )}
                      <select
                        data-testid="vault-sort-select"
                        aria-label="排序方式"
                        value={sortBy}
                        onChange={(e) => {
                          setSortBy(e.target.value as BookmarkSortBy);
                          if (searchQuery.trim()) setUseRelevanceSort(false);
                        }}
                        className="h-6 rounded-[var(--radius-chip)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-secondary)]"
                      >
                        <option value="createdAt">按收藏时间</option>
                        <option value="importedAt">按导入时间</option>
                        <option value="postCreatedAt">按发帖时间</option>
                        <option value="updatedAt">按最近修改</option>
                        {isReviewView && <option value="confidence">按置信度</option>}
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
                        className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-chip)] border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)] cursor-pointer"
                      >
                        {sortOrder === 'desc' ? (
                          <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowUpNarrowWide className="h-3.5 w-3.5" />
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
                    className="h-6 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)]"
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
                className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]"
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

            {/* AI 待审核常驻批量操作条（中性炭灰背景，按逐条记录精确计数，避免重复待审核计数） */}
            {isReviewView && (
              <div
                data-testid="review-batch-bar"
                className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text-secondary)] tabular-nums">
                    {reviewBatchMeta.isBulkScope
                      ? `已选 ${reviewBatchMeta.reviewIds.length} 条`
                      : reviewHasActiveFilter
                        ? `当前范围 ${reviewBatchMeta.reviewIds.length} 条`
                        : '批量处理'}
                  </span>
                  {reviewBatchMeta.reviewIds.length > 0 && (
                    <button
                      type="button"
                      data-testid="vault-review-dismiss-all"
                      disabled={batchReviewBusy}
                      onClick={handleRequestBatchDismissReview}
                      className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--danger-text)] hover:underline cursor-pointer disabled:opacity-45"
                    >
                      {reviewBatchMeta.isBulkScope ? '忽略所选' : '全部忽略'}
                    </button>
                  )}
                </div>

                {reviewBatchMeta.newFolderNames.length > 0 && (
                  <div
                    data-testid="review-new-folders-preview"
                    className="break-words text-[10.5px] leading-snug text-[var(--warning-text)]"
                  >
                    将新建目录（{reviewBatchMeta.newFolderNames.length}）：
                    {reviewBatchMeta.newFolderNames.join('、')}
                  </div>
                )}

                {reviewBatchMeta.emptyFolderCount > 0 && (
                  <div
                    data-testid="review-empty-folders-warning"
                    className="text-[10.5px] text-[var(--danger-text)]"
                  >
                    含 {reviewBatchMeta.emptyFolderCount} 条空目录建议（批量将跳过）
                  </div>
                )}

                {pendingBatchAction?.action === 'approve' && (
                  <div
                    data-testid="review-batch-draft-guard"
                    role="alert"
                    className="space-y-1.5 rounded-md border border-amber-400/70 bg-[var(--bg-surface)] p-2 text-[11px] text-[var(--text-primary)]"
                  >
                    <div className="font-medium text-[var(--warning-text)]">
                      本批冻结 {pendingBatchAction.frozenIds.length} 条
                      {pendingBatchAction.onlyExistingFolders ? '（仅已有分类）' : ''}
                    </div>
                    <div className="space-y-0.5 text-[10.5px] text-[var(--text-secondary)]">
                      {pendingBatchAction.dirtyDraftIds.length > 0 && (
                        <div data-testid="review-batch-draft-count">
                          含 {pendingBatchAction.dirtyDraftIds.length} 条未保存草稿（其中{' '}
                          {pendingBatchAction.eligibleDirtyCount} 条可随本批一并采纳）
                        </div>
                      )}
                      {pendingBatchAction.conflictingDraftIds.length > 0 && (
                        <div
                          data-testid="review-batch-conflict-count"
                          className="text-[var(--danger-text)]"
                        >
                          含 {pendingBatchAction.conflictingDraftIds.length}{' '}
                          条建议已更新（旧草稿将跳过，不覆盖新建议）
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {pendingBatchAction.dirtyDraftIds.length > 0 && (
                        <Button
                          data-testid="review-batch-apply-with-drafts"
                          variant="primary"
                          size="xs"
                          disabled={batchReviewBusy}
                          onClick={() =>
                            void executeFrozenBatchApprove(pendingBatchAction, 'applyWithDrafts')
                          }
                        >
                          带草稿一并采纳
                        </Button>
                      )}
                      <Button
                        data-testid="review-batch-skip-drafts"
                        variant="outline"
                        size="xs"
                        disabled={batchReviewBusy}
                        onClick={() =>
                          void executeFrozenBatchApprove(pendingBatchAction, 'skipDrafts')
                        }
                      >
                        跳过草稿采纳其余
                      </Button>
                      <Button
                        data-testid="review-batch-cancel-draft-guard"
                        variant="ghost"
                        size="xs"
                        onClick={() => setPendingBatchAction(null)}
                      >
                        取消保留草稿
                      </Button>
                    </div>
                  </div>
                )}

                {pendingBatchAction?.action === 'dismiss' && (
                  <div
                    data-testid="review-dismiss-confirm-bar"
                    role="alert"
                    className="space-y-1.5 rounded-md border border-[var(--danger-text)]/40 bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] text-[var(--danger-text)]"
                  >
                    <div>
                      确认忽略冻结的{pendingBatchAction.isBulkScope ? '所选 ' : ' '}
                      {pendingBatchAction.frozenIds.length} 条？（保留收藏与快照）
                    </div>
                    {pendingBatchAction.dirtyDraftIds.length > 0 && (
                      <div
                        data-testid="review-dismiss-draft-warning"
                        className="font-semibold text-[var(--danger-text)]"
                      >
                        注意：将丢弃 {pendingBatchAction.dirtyDraftIds.length} 条未保存审核草稿！
                      </div>
                    )}
                    {pendingBatchAction.conflictingDraftIds.length > 0 && (
                      <div className="text-[10.5px] text-[var(--warning-text)]">
                        含 {pendingBatchAction.conflictingDraftIds.length}{' '}
                        条建议已更新（将跳过保护）
                      </div>
                    )}
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        data-testid="vault-review-dismiss-confirm"
                        variant="danger"
                        size="xs"
                        disabled={batchReviewBusy}
                        onClick={() => void executeFrozenBatchDismiss(pendingBatchAction)}
                      >
                        确认忽略
                      </Button>
                      <Button
                        data-testid="vault-review-dismiss-cancel"
                        variant="ghost"
                        size="xs"
                        onClick={() => setPendingBatchAction(null)}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    data-testid="vault-review-approve-all"
                    variant="primary"
                    size="xs"
                    disabled={batchReviewBusy || reviewBatchMeta.reviewIds.length === 0}
                    onClick={() => handleBatchApproveReview(false)}
                  >
                    <CheckCheck className="h-3 w-3" />
                    {batchReviewBusy
                      ? '处理中…'
                      : reviewBatchMeta.isBulkScope
                        ? `采纳所选 · ${reviewBatchMeta.reviewIds.length} 条`
                        : reviewHasActiveFilter
                          ? `采纳筛选结果 · ${reviewBatchMeta.reviewIds.length} 条`
                          : `一键全部采纳 · ${reviewBatchMeta.reviewIds.length} 条`}
                  </Button>
                  {reviewBatchMeta.newFolderNames.length > 0 &&
                    reviewBatchMeta.existingFolderCount > 0 && (
                      <Button
                        data-testid="vault-review-approve-existing"
                        variant="outline"
                        size="xs"
                        disabled={batchReviewBusy}
                        onClick={() => handleBatchApproveReview(true)}
                      >
                        仅采纳已有分类 · {reviewBatchMeta.existingFolderCount} 条
                      </Button>
                    )}
                </div>
              </div>
            )}

            {/* AI 审核批次撤销条（即使待审核队列全部采纳清空，仍可在此一键精准回退） */}
            {isReviewView && (
              <AiReviewUndoBar
                batches={undoableAiBatches}
                busy={batchReviewBusy}
                compact
                lastResultMessage={lastUndoResultMessage}
                onDismissResult={() => setLastUndoResultMessage(null)}
                onUndo={handleUndoAiReviewBatch}
              />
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

          {/* 虚拟滚动列表（V5 连续列表形态：15px 半粗标题、13px 两行摘要、12px 元信息，细分隔线） */}
          <div ref={listParentRef} className="min-h-0 flex-1 overflow-y-auto">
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
                  icon={<Trash2 className="h-5 w-5 text-[var(--text-muted)]" />}
                  title="回收站是空的"
                  description="删除的帖子会先暂存在这里，支持随时恢复、定时自动清除或一键清空"
                />
              ) : (
                <EmptyState
                  compact
                  icon={<Inbox className="h-5 w-5" />}
                  title="当前筛选条件下暂无收藏"
                  description={searchQuery ? '试试换个关键词，或清空搜索条件' : undefined}
                  action={
                    searchQuery || selectedTag || selectedFolderId || smartView !== 'all' ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSearchQuery('');
                          setSelectedTag(null);
                          setSelectedFolderId(null);
                          setSmartView('all');
                        }}
                      >
                        返回全部收藏
                      </Button>
                    ) : undefined
                  }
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
                  const isPendingDelete = !isTrashView && pendingDeleteKeys.has(group.key);
                  const floorsBrief = group.isMultiPost ? formatGroupFloorsBrief(group.items) : '';
                  const matchedFloorLabels = searchQuery.trim()
                    ? group.items
                        .filter((floor) => searchMatchedIds?.has(floor.id))
                        .map((floor) => buildFloorLabel(floor.postNumber))
                    : [];
                  const cardMatchInfo = matchInfoById
                    ? (matchInfoById.get(item.id) ??
                      group.items
                        .map((floor) => matchInfoById.get(floor.id))
                        .find((info) => Boolean(info)))
                    : undefined;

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
                      className={isPendingDelete ? 'px-2.5 py-1.5' : undefined}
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
                          data-selected={isSelected ? 'true' : 'false'}
                          className={cn(
                            'dokeep-list-card group mx-2',
                            bulkMode &&
                              isBulkChecked &&
                              (isTrashView ? 'bg-[var(--danger-soft)]' : 'bg-[var(--accent-soft)]'),
                          )}
                        >
                          <button
                            type="button"
                            aria-current={!bulkMode && isSelected ? 'true' : undefined}
                            onClick={(e) => handleCardSelectClick(e, group)}
                            className={cn(
                              'dokeep-card-open flex w-full items-start gap-2 px-3 pt-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus-ring)] cursor-pointer',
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
                                      ? 'text-[var(--danger-text)]'
                                      : 'text-[var(--accent-text)]'
                                    : 'text-[var(--text-muted)] opacity-60',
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
                              <div className="dokeep-card-title-wrap dokeep-card-gutter relative">
                                {!isTrashView && !isGroupRead && (
                                  <>
                                    <span aria-hidden="true" className="dokeep-card-unread" />
                                    <span className="sr-only">未读：</span>
                                  </>
                                )}
                                <span className="dokeep-card-title line-clamp-2 wrap-anywhere text-[15px] font-semibold leading-snug">
                                  <HighlightText
                                    text={item.title}
                                    terms={parsedSearchQuery.highlightTerms}
                                  />
                                </span>
                              </div>

                              {(item.summary || item.excerpt || item.legacySummary) && (
                                <p className="dokeep-card-gutter mt-1.5 line-clamp-2 text-[13px] leading-[1.6] text-[var(--text-secondary)]">
                                  <HighlightText
                                    text={item.summary || item.excerpt || item.legacySummary || ''}
                                    terms={parsedSearchQuery.highlightTerms}
                                  />
                                </p>
                              )}

                              {cardMatchInfo?.snippet && (
                                <p
                                  data-testid="card-search-snippet"
                                  className="dokeep-card-gutter mt-1.5 flex items-baseline gap-1.5 rounded-md bg-[var(--bg-control)] px-2 py-1 text-[11.5px] leading-snug text-[var(--text-secondary)]"
                                >
                                  <span className="shrink-0 font-medium text-[var(--accent-text)]">
                                    {cardMatchInfo.fieldLabel}
                                  </span>
                                  <span className="min-w-0 truncate">
                                    <HighlightText
                                      text={cardMatchInfo.snippet}
                                      terms={parsedSearchQuery.highlightTerms}
                                    />
                                  </span>
                                </p>
                              )}
                            </div>
                          </button>

                          <div
                            className={cn(
                              'mt-1 flex items-center justify-between gap-1.5 pr-3 pb-2.5 text-[11px] text-[var(--text-muted)]',
                              bulkMode ? 'pl-[45px]' : 'pl-[21px]',
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden whitespace-nowrap">
                              {group.isMultiPost ? (
                                <span
                                  data-testid="vault-group-floor-badge"
                                  title={`已合并同帖 ${group.items.length} 个楼层：${floorsBrief}${matchedFloorLabels.length ? ` · 命中 ${matchedFloorLabels.join(' · ')}` : ''}`}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-chip)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]"
                                >
                                  <Layers className="h-3 w-3" />
                                  {group.items.length}楼
                                </span>
                              ) : (
                                item.postNumber > 1 && (
                                  <Badge tone="indigo">#{item.postNumber}</Badge>
                                )
                              )}
                              <span className="dokeep-card-category" title={folder?.name}>
                                {folder?.name ?? '待整理'}
                              </span>
                              {isTrashView && item.deletedAt && (
                                <Badge tone="rose">
                                  {formatTrashRemaining(
                                    item.deletedAt,
                                    settings.trashRetentionDays,
                                  )}
                                </Badge>
                              )}
                              {!isTrashView && isReviewView && item.aiSuggestion ? (
                                <>
                                  {typeof item.aiSuggestion.confidence === 'number' &&
                                  Number.isFinite(item.aiSuggestion.confidence) ? (
                                    <Badge
                                      data-testid="review-card-confidence"
                                      tone={
                                        item.aiSuggestion.confidence >= 0.9
                                          ? 'emerald'
                                          : item.aiSuggestion.confidence < 0.8
                                            ? 'amber'
                                            : 'neutral'
                                      }
                                    >
                                      {Math.round(item.aiSuggestion.confidence * 100)}%
                                    </Badge>
                                  ) : (
                                    <Badge data-testid="review-card-confidence" tone="neutral">
                                      未知
                                    </Badge>
                                  )}
                                  {item.aiSuggestion.folderName.trim() && (
                                    <Badge
                                      tone={
                                        folders.some(
                                          (f) =>
                                            f.name.trim().toLowerCase() ===
                                            item.aiSuggestion!.folderName.trim().toLowerCase(),
                                        )
                                          ? 'teal'
                                          : 'amber'
                                      }
                                    >
                                      {folders.some(
                                        (f) =>
                                          f.name.trim().toLowerCase() ===
                                          item.aiSuggestion!.folderName.trim().toLowerCase(),
                                      )
                                        ? `建议→${item.aiSuggestion.folderName.trim()}`
                                        : `新建→${item.aiSuggestion.folderName.trim()}`}
                                    </Badge>
                                  )}
                                </>
                              ) : (
                                !isTrashView &&
                                group.hasReview && <Badge tone="indigo">待审核</Badge>
                              )}
                              {!isTrashView && group.hasDeletedAlive && (
                                <Badge tone="rose">404</Badge>
                              )}
                              {!isTrashView && group.hasForbiddenAlive && (
                                <Badge tone="amber">无权限</Badge>
                              )}
                              {!isTrashView && item.aiStatus === 'failed' && (
                                <Badge tone="rose">AI 失败</Badge>
                              )}
                              <CardTags
                                tags={
                                  group.mergedTags.length
                                    ? group.mergedTags
                                    : group.mergedDiscourseTags
                                }
                                fallbackTestId={
                                  !group.mergedTags.length
                                    ? 'vault-discourse-fallback-tag'
                                    : undefined
                                }
                              />
                            </div>
                            <div className={bulkMode ? 'shrink-0' : 'dokeep-card-end'}>
                              {(() => {
                                const groupImportedAt =
                                  sortBy === 'importedAt' && sortOrder === 'asc'
                                    ? group.earliestImportedAt
                                    : group.latestImportedAt;
                                return (
                                  <span className="dokeep-card-idle">
                                    {!bulkMode && !isTrashView && group.hasStarred && (
                                      <Star
                                        aria-label="已加星标"
                                        className="size-3.5 shrink-0 fill-amber-400 text-[var(--warning-text)]"
                                      />
                                    )}
                                    <span
                                      data-testid="vault-item-time"
                                      className="whitespace-nowrap tabular-nums"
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
                                  </span>
                                );
                              })()}
                              {!bulkMode && (
                                <div className="dokeep-card-actions">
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
                                        className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors duration-120 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] cursor-pointer"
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
                                        className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors duration-120 hover:bg-[var(--danger-soft)] hover:text-[var(--danger-text)] cursor-pointer"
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
                                          'rounded-lg p-1 transition-colors duration-120 cursor-pointer',
                                          group.hasStarred
                                            ? 'text-amber-500 hover:bg-amber-500/12'
                                            : 'text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-amber-500',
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
                                        className="rounded-lg p-1 text-[var(--text-muted)] transition-colors duration-120 hover:bg-[var(--danger-soft)] hover:text-[var(--danger-text)] cursor-pointer"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 中间栏吸底批量操作条（审核视图多选时由顶部审核批量栏统一承接所选范围操作） */}
          {bulkMode && !isReviewView && (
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

      {/* 3. 右侧宽屏精读主区（阅读高光层 --bg-surface，独立阅读主题仅作用于本区域） */}
      {showReaderPane && (
        <main
          ref={readerMainRef}
          data-reader-theme={effectiveReaderTheme}
          data-reader-theme-pref={settings.reader.readingTheme}
          inert={isDrawerActive}
          aria-hidden={isDrawerActive || undefined}
          className={cn(
            'relative flex min-w-0 flex-1 flex-col bg-[var(--bg-surface)] text-[var(--text-primary)]',
            readerThemeClass,
          )}
        >
          {savedReturnView && !focusMode && (
            <div
              data-testid="reader-return-bar"
              className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-4 py-1.5 text-xs text-[var(--accent-text)] sm:px-6"
            >
              <button
                type="button"
                data-testid="reader-return-btn"
                onClick={() =>
                  isReviewView
                    ? runWithReviewDraftGuard(
                        '是否先保存草稿再返回上次阅读',
                        handleReturnToSavedView,
                      )
                    : handleReturnToSavedView()
                }
                className="flex min-w-0 flex-1 items-center gap-1.5 truncate font-medium hover:underline cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">返回上次阅读：{savedReturnView.title}</span>
              </button>
              <button
                type="button"
                data-testid="reader-return-dismiss-btn"
                aria-label="关闭返回上次阅读提示"
                onClick={() => setSavedReturnView(null)}
                className="rounded p-0.5 hover:bg-[var(--bg-control-hover)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {isReviewView ? (
            <ReviewWorkspace
              bookmark={activeBookmark}
              folders={folders}
              snapshotMarkdown={activeBookmark ? (groupSnapshots[activeBookmark.id] ?? '') : ''}
              snapshotLoading={snapshotLoading}
              hideImages={!settings.showSnapshotImages}
              paragraphIndent={settings.reader.paragraphIndent}
              queueCount={filteredBookmarks.length}
              hasActiveFilter={reviewHasActiveFilter}
              busy={batchReviewBusy}
              draft={activeBookmark ? reviewDrafts[activeBookmark.id] : undefined}
              sessionSummary={reviewSessionSummary}
              undoBar={
                isNarrowLayout ? (
                  <AiReviewUndoBar
                    batches={undoableAiBatches}
                    busy={batchReviewBusy}
                    compact
                    lastResultMessage={lastUndoResultMessage}
                    onDismissResult={() => setLastUndoResultMessage(null)}
                    onUndo={handleUndoAiReviewBatch}
                  />
                ) : undefined
              }
              hasReturnView={Boolean(savedReturnView)}
              showBackToList={isNarrowLayout}
              pendingDirtyAction={pendingDirtyAction}
              onUpdateDraft={handleUpdateReviewDraft}
              onDiscardDraft={handleDiscardReviewDraft}
              onApprove={async (b, d) => {
                await handleApproveReviewItem(b, d);
              }}
              onSkip={handleSkipReviewItem}
              onDismiss={handleDismissReviewItem}
              onClearFilter={() => {
                setSearchQuery('');
                setSelectedTag(null);
                setReviewConfidenceFilter('all');
                setPendingBatchAction(null);
                setBulkSelectedIds(new Set());
              }}
              onViewBatchBookmarks={() => {
                setSelectedFolderId(reviewSessionSummary?.lastTargetFolderId ?? null);
                setSmartView('all');
                setSearchQuery('');
                setSelectedTag(null);
              }}
              onReturnToReading={() =>
                runWithReviewDraftGuard('是否先保存草稿再返回上次阅读', handleReturnToSavedView)
              }
              onBackToList={handleReturnToList}
              onOpenRecovery={() => openSettingsModal('import')}
              onResolvePendingDirty={handleResolvePendingDirty}
              onOpenOriginal={() => undefined}
            />
          ) : !activeGroup || !activeBookmark ? (
            <div className="flex flex-1 flex-col">
              {isNarrowLayout && (
                <header className="flex h-[58px] shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-4">
                  <Button
                    data-testid="vault-mobile-back-btn"
                    variant="ghost"
                    size="md"
                    onClick={handleReturnToList}
                  >
                    <ArrowLeft className="h-4 w-4" />
                    返回列表
                  </Button>
                </header>
              )}
              <div className="flex flex-1 items-center justify-center overflow-y-auto p-4 sm:p-6">
                {showInlineOnboarding ? (
                  <OnboardingGuide
                    settings={settings}
                    bookmarkCount={bookmarks.length}
                    onSelectTheme={handleOnboardingSelectTheme}
                    onOpenNativeImport={() => {
                      handleDismissOnboarding();
                      openSettingsModal('import');
                    }}
                    onOpenAiSettings={() => {
                      handleDismissOnboarding();
                      openSettingsModal('llm');
                    }}
                    onOpenSyncSettings={() => {
                      handleDismissOnboarding();
                      openSettingsModal('sync');
                    }}
                    onDismiss={handleDismissOnboarding}
                  />
                ) : (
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
                )}
              </div>
            </div>
          ) : (
            <>
              <header className="flex h-[46px] shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] px-2 sm:px-4">
                <div className="flex min-w-0 items-center gap-1.5">
                  {isNarrowLayout && !focusMode && (
                    <>
                      <Button
                        data-testid="vault-mobile-back-btn"
                        variant="ghost"
                        size="md"
                        aria-label="返回收藏列表"
                        title="返回收藏列表 (Esc)"
                        onClick={handleReturnToList}
                        className="shrink-0 whitespace-nowrap px-2"
                      >
                        <ArrowLeft className="h-4 w-4 shrink-0" />
                        列表
                      </Button>
                      <Button
                        ref={!showListPane ? sidebarToggleRef : undefined}
                        data-testid="vault-reader-expand-sidebar-btn"
                        variant="ghost"
                        size="icon"
                        aria-label="展开左侧栏"
                        title="展开导航"
                        onClick={handleOpenSidebar}
                      >
                        <PanelLeftOpen className="h-4 w-4" />
                      </Button>
                      <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />
                    </>
                  )}

                  {focusMode && (
                    <Button
                      data-testid="reader-exit-focus-btn"
                      variant="outline"
                      size="md"
                      title="退出专注模式 (F / Esc)"
                      onClick={() => handleToggleFocusMode(false)}
                    >
                      <Minimize2 className="h-4 w-4" />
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
                        size="md"
                        onClick={() => void handleRestoreBookmark(activeBookmark.id)}
                      >
                        <RotateCcw className="h-4 w-4" />
                        恢复收藏
                      </Button>
                      <Button
                        data-testid="reader-perm-delete-btn"
                        variant="danger"
                        size="md"
                        onClick={() => void handlePermanentDeleteBookmark(activeBookmark.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                        永久删除
                      </Button>
                    </>
                  ) : (
                    <>
                      <button
                        ref={categoryBtnRef}
                        type="button"
                        data-testid="reader-category-btn"
                        aria-label="修改当前帖子所属分类"
                        aria-haspopup="menu"
                        aria-expanded={categoryMenuOpen}
                        title={`当前分类：${activeFolder?.name ?? '待整理'}（点击切换）`}
                        onClick={() => {
                          setReaderMoreOpen(false);
                          setTypographyOpen(false);
                          setCategoryMenuOpen((v) => !v);
                        }}
                        className={cn(
                          'hidden h-8 max-w-[170px] items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors duration-120 cursor-pointer sm:inline-flex',
                          categoryMenuOpen
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'border-[var(--border-strong)] bg-[var(--bg-control)] text-[var(--text-primary)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-control-hover)]',
                        )}
                      >
                        <FolderIcon
                          folderId={activeFolder?.id ?? activeBookmark.folderId}
                          icon={activeFolder?.icon}
                          className="h-4 w-4 shrink-0 text-[var(--accent-text)]"
                        />
                        <span className="truncate">{activeFolder?.name ?? '待整理'}</span>
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      </button>

                      <AnchoredMenu
                        open={categoryMenuOpen}
                        anchorRef={categoryBtnRef}
                        align="start"
                        offset={8}
                        testId="reader-category-menu"
                        ariaLabel="选择所属分类"
                        repositionKey={`${sidebarOpen}-${focusMode}-${containerWidth}`}
                        onClose={() => setCategoryMenuOpen(false)}
                        className="w-56"
                      >
                        <div className="px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                          移动到分类
                        </div>
                        {folders.map((f) => {
                          const isCurrent = f.id === activeBookmark.folderId;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={isCurrent}
                              data-testid={`reader-category-option-${f.id}`}
                              data-folder-id={f.id}
                              onClick={() => {
                                setCategoryMenuOpen(false);
                                void handleChangeGroupFolder(activeGroup, f.id);
                                categoryBtnRef.current?.focus();
                              }}
                              className={cn(
                                'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors duration-120 cursor-pointer',
                                isCurrent
                                  ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]'
                                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]',
                              )}
                            >
                              <FolderIcon
                                folderId={f.id}
                                icon={f.icon}
                                className={cn(
                                  'h-4 w-4 shrink-0',
                                  isCurrent
                                    ? 'text-[var(--accent-text)]'
                                    : 'text-[var(--text-muted)]',
                                )}
                              />
                              <span className="min-w-0 flex-1 truncate">{f.name}</span>
                              {isCurrent && (
                                <Check className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                              )}
                            </button>
                          );
                        })}
                      </AnchoredMenu>

                      <div className="mx-0.5 hidden h-4 w-px bg-[var(--border-subtle)] sm:block" />

                      <Button
                        data-testid="reader-star-btn"
                        data-starred={activeGroup.hasStarred ? 'true' : 'false'}
                        aria-pressed={activeGroup.hasStarred}
                        variant="ghost"
                        size="icon"
                        aria-label={activeGroup.hasStarred ? '取消星标' : '加星标'}
                        title={activeGroup.hasStarred ? '取消星标 (S)' : '加入星标精选 (S)'}
                        onClick={() => void handleToggleGroupStar(activeGroup)}
                        className={cn(
                          'hidden sm:inline-flex',
                          activeGroup.hasStarred &&
                            'bg-[var(--warning-soft)] text-[var(--warning-text)] hover:bg-amber-500/20',
                        )}
                      >
                        <Star
                          className={cn(
                            'h-4 w-4',
                            activeGroup.hasStarred && 'fill-amber-400 text-amber-500',
                          )}
                        />
                      </Button>

                      <Button
                        data-testid="reader-read-btn"
                        aria-pressed={!activeGroup.hasUnread}
                        variant="ghost"
                        size="icon"
                        aria-label={!activeGroup.hasUnread ? '标为未读' : '标记已读'}
                        title={!activeGroup.hasUnread ? '已读 · 点击改未读 (R)' : '标记已读 (R)'}
                        onClick={() => void handleToggleGroupRead(activeGroup)}
                        className={cn(
                          'hidden sm:inline-flex',
                          !activeGroup.hasUnread && 'text-[var(--accent-text)]',
                        )}
                      >
                        {!activeGroup.hasUnread ? (
                          <CheckCircle2 className="h-4 w-4" />
                        ) : (
                          <Circle className="h-4 w-4" />
                        )}
                      </Button>
                    </>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    ref={typographyBtnRef}
                    data-testid="reader-typography-btn"
                    variant={typographyOpen ? 'secondary' : 'ghost'}
                    size="md"
                    aria-label="排版偏好设置"
                    aria-haspopup="dialog"
                    aria-expanded={typographyOpen}
                    title="调整字体、字号、行距、版心宽度与暖纸阅读主题"
                    onClick={() => {
                      setCategoryMenuOpen(false);
                      setReaderMoreOpen(false);
                      setTypographyOpen((v) => !v);
                    }}
                    className={cn(
                      'px-2.5',
                      typographyOpen && 'bg-[var(--accent-soft)] text-[var(--accent-text)]',
                    )}
                  >
                    <span className="font-serif text-[13px] font-semibold">Aa</span>
                    <span className="hidden xl:inline">排版</span>
                  </Button>

                  <ReaderTypographyMenu
                    open={typographyOpen}
                    anchorRef={typographyBtnRef}
                    prefs={settings.reader}
                    effectiveTheme={effectiveReaderTheme}
                    repositionKey={`${sidebarOpen}-${focusMode}-${containerWidth}-${readerPaneWidth}`}
                    onChange={handleReaderPrefsChange}
                    onClose={() => setTypographyOpen(false)}
                  />

                  {hasToc && (
                    <Button
                      ref={tocBtnRef}
                      data-testid="reader-toc-btn"
                      variant={effectiveOutlineOpen ? 'secondary' : 'ghost'}
                      size="md"
                      aria-label="文章大纲"
                      aria-pressed={effectiveOutlineOpen}
                      title={
                        outlineMode === 'docked' ? '展开或收起右侧停靠大纲' : '打开文章大纲抽屉'
                      }
                      onClick={handleToggleOutline}
                      className={cn(
                        effectiveOutlineOpen && 'bg-[var(--accent-soft)] text-[var(--accent-text)]',
                      )}
                    >
                      <ListTree className="h-4 w-4" />
                      <span className="hidden xl:inline">大纲</span>
                    </Button>
                  )}

                  {!focusMode && (
                    <Button
                      data-testid="reader-focus-btn"
                      variant="ghost"
                      size="icon"
                      aria-label="进入专注模式"
                      title="专注阅读模式 (F)"
                      onClick={() => handleToggleFocusMode(true)}
                      className="hidden sm:inline-flex"
                    >
                      <Maximize2 className="h-4 w-4" />
                    </Button>
                  )}

                  <div className="mx-0.5 hidden h-4 w-px bg-[var(--border-subtle)] sm:block" />

                  {!isTrashView && pendingDeleteKeys.has(activeGroup.key) && (
                    <Button
                      variant="outline"
                      size="md"
                      onClick={() => handleCancelGroupDelete(activeGroup.key)}
                      className="border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      撤销删除
                    </Button>
                  )}

                  <Button
                    data-testid="reader-note-toggle"
                    variant="ghost"
                    size="xs"
                    aria-label="批注"
                    aria-expanded={noteExpanded}
                    data-has-note={Boolean(activeBookmark.note?.trim())}
                    onClick={() => setNoteExpanded((open) => !open)}
                    className={cn(
                      'shrink-0',
                      (noteExpanded || activeBookmark.note?.trim()) && 'text-[var(--accent-text)]',
                    )}
                  >
                    <StickyNote className="size-3.5" />
                    <span className="hidden min-[440px]:inline">批注</span>
                    {!!activeBookmark.note?.trim() && (
                      <span className="size-1.5 rounded-full bg-current" />
                    )}
                  </Button>

                  {!isTrashView && detectedMediaCandidates.length > 0 && (
                    <Button
                      data-testid="reader-archive-images-btn"
                      variant="outline"
                      size="md"
                      disabled={archivingPost}
                      title={
                        savedMediaCount >= detectedMediaCandidates.length
                          ? `已离线留档 ${savedMediaCount}/${detectedMediaCandidates.length} 张（${formatBytes(activeLocalMediaStats.totalBytes)}）`
                          : '将本文图片按需离线留档到本地'
                      }
                      onClick={() => void handleArchiveActiveImages()}
                      className="hidden sm:inline-flex"
                    >
                      {archivingPost ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : savedMediaCount >= detectedMediaCandidates.length ? (
                        <HardDrive className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      {archivingPost
                        ? '留图中…'
                        : savedMediaCount >= detectedMediaCandidates.length
                          ? `已留图 (${savedMediaCount}/${detectedMediaCandidates.length} · ${formatBytes(activeLocalMediaStats.totalBytes)})`
                          : savedMediaCount > 0
                            ? `补存图片 (${savedMediaCount}/${detectedMediaCandidates.length})`
                            : `留存图片 (0/${detectedMediaCandidates.length})`}
                    </Button>
                  )}

                  {!isTrashView && (
                    <Button
                      ref={readerUpdateBtnRef}
                      data-testid="reader-update-snapshot-btn"
                      variant="outline"
                      size="md"
                      title="检查并预览该楼层最新正文"
                      onClick={() => openUpdateModal('toolbar')}
                      className="hidden sm:inline-flex"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      更新快照
                    </Button>
                  )}

                  <a
                    href={activeBookmark.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="打开原帖 (O)"
                    onClick={() => handleOpenOriginalPost(activeBookmark, activeGroup)}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--border-subtle)] px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--accent-text)] whitespace-nowrap sm:px-3"
                  >
                    <ExternalLink className="h-4 w-4 shrink-0" />
                    <span>
                      <span className="hidden min-[440px]:inline">打开</span>原帖
                    </span>
                  </a>

                  {/* ⋯ 更多阅读操作菜单（右下锚定，边界自动翻转/平移，Esc 归还焦点） */}
                  <Button
                    ref={readerMoreBtnRef}
                    data-testid="reader-more-btn"
                    variant="outline"
                    size="icon"
                    aria-label="更多阅读操作"
                    aria-haspopup="menu"
                    aria-expanded={readerMoreOpen}
                    title="更多操作（显图切换、复制 Markdown、重新 AI 分类、删除）"
                    onClick={() => {
                      setCategoryMenuOpen(false);
                      setTypographyOpen(false);
                      setMoreCategoryExpanded(false);
                      setReaderMoreOpen((v) => !v);
                    }}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>

                  <AnchoredMenu
                    open={readerMoreOpen}
                    anchorRef={readerMoreBtnRef}
                    align="end"
                    offset={8}
                    testId="reader-more-menu"
                    ariaLabel="更多阅读操作"
                    repositionKey={`${sidebarOpen}-${focusMode}-${containerWidth}-${moreCategoryExpanded}`}
                    onClose={() => {
                      setReaderMoreOpen(false);
                      setMoreCategoryExpanded(false);
                    }}
                    className="max-h-[75dvh] w-56 overflow-y-auto"
                  >
                    {!isTrashView && (
                      <div className="sm:hidden">
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="reader-more-category-btn"
                          aria-expanded={moreCategoryExpanded}
                          onClick={() => setMoreCategoryExpanded((v) => !v)}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer"
                        >
                          <FolderIcon
                            folderId={activeFolder?.id ?? activeBookmark.folderId}
                            icon={activeFolder?.icon}
                            className="h-4 w-4 shrink-0 text-[var(--accent-text)]"
                          />
                          <span className="min-w-0 flex-1 truncate">
                            移动到：{activeFolder?.name ?? '待整理'}
                          </span>
                          <ChevronDown
                            className={cn(
                              'h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-120',
                              moreCategoryExpanded && 'rotate-180',
                            )}
                          />
                        </button>

                        {moreCategoryExpanded && (
                          <div
                            data-testid="reader-more-category-list"
                            className="mx-1 mb-1 space-y-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1"
                          >
                            {folders.map((f) => {
                              const isCurrent = f.id === activeBookmark.folderId;
                              return (
                                <button
                                  key={f.id}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={isCurrent}
                                  data-testid={`reader-more-category-option-${f.id}`}
                                  data-folder-id={f.id}
                                  onClick={() => {
                                    setReaderMoreOpen(false);
                                    setMoreCategoryExpanded(false);
                                    void handleChangeGroupFolder(activeGroup, f.id);
                                    readerMoreBtnRef.current?.focus();
                                  }}
                                  className={cn(
                                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors duration-120 cursor-pointer',
                                    isCurrent
                                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]'
                                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]',
                                  )}
                                >
                                  <FolderIcon
                                    folderId={f.id}
                                    icon={f.icon}
                                    className={cn(
                                      'h-3.5 w-3.5 shrink-0',
                                      isCurrent
                                        ? 'text-[var(--accent-text)]'
                                        : 'text-[var(--text-muted)]',
                                    )}
                                  />
                                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                                  {isCurrent && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="reader-more-star-btn"
                      onClick={() => {
                        void handleToggleGroupStar(activeGroup);
                        setReaderMoreOpen(false);
                        readerMoreBtnRef.current?.focus();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer sm:hidden"
                    >
                      <Star
                        className={cn(
                          'h-4 w-4 shrink-0',
                          activeGroup.hasStarred
                            ? 'fill-amber-400 text-[var(--warning-text)]'
                            : 'text-[var(--text-muted)]',
                        )}
                      />
                      <span>{activeGroup.hasStarred ? '取消星标' : '加入星标精选'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="reader-more-read-btn"
                      onClick={() => {
                        void handleToggleGroupRead(activeGroup);
                        setReaderMoreOpen(false);
                        readerMoreBtnRef.current?.focus();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer sm:hidden"
                    >
                      {!activeGroup.hasUnread ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                      ) : (
                        <Circle className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span>{!activeGroup.hasUnread ? '标为未读' : '标记已读'}</span>
                    </button>

                    {!focusMode && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="reader-more-focus-btn"
                        onClick={() => {
                          setReaderMoreOpen(false);
                          handleToggleFocusMode(true);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer sm:hidden"
                      >
                        <Maximize2 className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span>专注阅读模式</span>
                      </button>
                    )}

                    {!isTrashView && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="reader-more-update-snapshot-btn"
                          onClick={() => {
                            setReaderMoreOpen(false);
                            openUpdateModal('more');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer"
                        >
                          <RefreshCw className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                          <span>更新离线快照</span>
                        </button>
                        {activeHistory && (
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="reader-more-restore-snapshot-btn"
                            onClick={() => {
                              setReaderMoreOpen(false);
                              modalReturnFocusRef.current = readerMoreBtnRef.current;
                              setRestoreModalOpen(true);
                            }}
                            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer"
                          >
                            <RotateCcw className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                            <span>恢复上一版快照</span>
                          </button>
                        )}
                      </>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="toggle-images-btn"
                      onClick={() => {
                        void toggleShowImages();
                        setReaderMoreOpen(false);
                        readerMoreBtnRef.current?.focus();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer"
                    >
                      {settings.showSnapshotImages ? (
                        <ImageOff className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                      ) : (
                        <ImageIcon className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                      )}
                      <span>{settings.showSnapshotImages ? '切换为无图极速' : '恢复显示图片'}</span>
                    </button>

                    {!isTrashView && activeLocalMediaStats.savedCount > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="reader-release-media-btn"
                        onClick={() => {
                          setReaderMoreOpen(false);
                          void handleReleaseActiveImages();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                      >
                        <HardDrive className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span>释放本文离线图片</span>
                      </button>
                    )}

                    {snapshotMd && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="reader-copy-md-btn"
                        onClick={() => {
                          void handleCopyMarkdown();
                          setReaderMoreOpen(false);
                          readerMoreBtnRef.current?.focus();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer"
                      >
                        {copiedMd ? (
                          <Check className="h-4 w-4 shrink-0 text-emerald-500" />
                        ) : (
                          <Copy className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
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
                            readerMoreBtnRef.current?.focus();
                          }}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer"
                        >
                          <RefreshCw className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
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
                            readerMoreBtnRef.current?.focus();
                          }}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--danger-text)] transition-colors duration-120 hover:bg-[var(--danger-soft)] cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4 shrink-0" />
                          <span>
                            {activeGroup.isMultiPost
                              ? `整帖移入回收站 (${activeGroup.items.length} 楼)`
                              : '移入回收站'}
                          </span>
                        </button>
                      </>
                    )}
                  </AnchoredMenu>
                </div>
              </header>

              {/* 顶栏正下方 2.5px 精读进度条（纯 GPU scaleX，顶部 0% 自动隐形） */}
              <div className="h-[2.5px] w-full shrink-0 bg-transparent">
                <div
                  data-testid="reader-progress-bar"
                  className="h-full w-full origin-left dokeep-reader-progress transition-transform duration-75 ease-out"
                  style={{ transform: `scaleX(${readProgress})` }}
                />
              </div>

              {/* 正文滚动容器 + 右侧分级大纲（阅读区 >=960px 停靠，否则覆盖抽屉） */}
              <div className="relative flex min-h-0 flex-1 overflow-hidden">
                <div
                  ref={readerScrollRef}
                  onScroll={handleReaderScroll}
                  data-testid="vault-reader-pane"
                  className="min-h-0 flex-1 overflow-y-auto"
                >
                  <article
                    data-testid="reader-article"
                    data-reader-indent={settings.reader.paragraphIndent}
                    data-reader-width={String(settings.reader.contentWidth)}
                    style={articleStyle}
                    className="mx-auto w-full px-4 py-6 sm:px-8 sm:py-7"
                  >
                    <div className="space-y-2.5">
                      <h1 className="text-2xl font-semibold leading-snug tracking-tight text-[var(--text-primary)]">
                        {activeBookmark.title}
                      </h1>
                      <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                        <div className="dokeep-reader-meta flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
                          {!activeGroup.isMultiPost && activeBookmark.postNumber > 1 && (
                            <span className="shrink-0">第 #{activeBookmark.postNumber} 楼回复</span>
                          )}
                          {activeBookmark.contentType !== 'other' && (
                            <span className="shrink-0 text-[var(--text-secondary)]">
                              [{CONTENT_TYPE_LABELS[activeBookmark.contentType]}]
                            </span>
                          )}
                          <span className="truncate">@{activeBookmark.author}</span>
                          {activeBookmark.discourseCategory && (
                            <span className="truncate">· {activeBookmark.discourseCategory}</span>
                          )}
                          {activeGroup.earliestPostCreatedAt && (
                            <span
                              className="hidden shrink-0 sm:inline"
                              data-testid="reader-post-created-at"
                              title={new Date(activeGroup.earliestPostCreatedAt).toLocaleString(
                                'zh-CN',
                              )}
                            >
                              · 发于 {formatShortDate(activeGroup.earliestPostCreatedAt).slice(5)}
                            </span>
                          )}
                          {activeGroup.hasSnapshot && (
                            <span className="hidden shrink-0 md:inline">
                              · 约 {estimatedMinutes} 分钟
                            </span>
                          )}
                          <button
                            type="button"
                            data-testid="reader-meta-toggle"
                            aria-expanded={metaDetailsExpanded}
                            onClick={() => setMetaDetailsExpanded((open) => !open)}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                          >
                            详情与原帖标签
                            {metaDetailsExpanded ? (
                              <ChevronUp className="size-3" />
                            ) : (
                              <ChevronDown className="size-3" />
                            )}
                          </button>
                        </div>
                        {activeGroup.isMultiPost && (
                          <FloorTocMenu
                            items={activeGroup.items}
                            matchedIds={searchMatchedIds}
                            onJumpFloor={handleJumpToFloor}
                          />
                        )}
                      </div>
                      {(activeBookmark.timeliness === 'time-sensitive' ||
                        activeGroup.hasDeletedAlive ||
                        activeGroup.hasForbiddenAlive) && (
                        <div className="flex flex-wrap gap-1">
                          {activeBookmark.timeliness === 'time-sensitive' && (
                            <Badge tone="amber">
                              <Clock className="size-3" />
                              限时内容
                            </Badge>
                          )}
                          {activeGroup.hasDeletedAlive && (
                            <Badge tone="rose">原帖已 404（离线快照保护中）</Badge>
                          )}
                          {activeGroup.hasForbiddenAlive && (
                            <Badge tone="amber">原帖无权限访问</Badge>
                          )}
                        </div>
                      )}
                      {metaDetailsExpanded &&
                        (() => {
                          const promotable = getPromotableDiscourseTags({
                            tags: activeGroup.mergedTags,
                            discourseTags: activeGroup.mergedDiscourseTags,
                          });
                          const linkCount = activeGroup.mergedExtractedLinks.length;
                          return (
                            <div
                              data-testid="reader-meta-details"
                              className="space-y-2 p-2 text-xs text-[var(--text-secondary)]"
                            >
                              <dl
                                data-testid="reader-time-details"
                                className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[11.5px] text-[var(--text-secondary)] sm:grid-cols-2"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">收藏时间</dt>
                                  <dd className="tabular-nums">
                                    {new Date(activeGroup.latestCreatedAt).toLocaleString('zh-CN')}
                                  </dd>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">首次导入</dt>
                                  <dd className="tabular-nums">
                                    {activeGroup.earliestImportedAt !== undefined
                                      ? new Date(activeGroup.earliestImportedAt).toLocaleString(
                                          'zh-CN',
                                        )
                                      : activeGroup.items.some((f) => hasNativeSource(f.source))
                                        ? '未知'
                                        : '手动收藏'}
                                  </dd>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">发帖时间</dt>
                                  <dd className="tabular-nums">
                                    {activeGroup.earliestPostCreatedAt
                                      ? new Date(activeGroup.earliestPostCreatedAt).toLocaleString(
                                          'zh-CN',
                                        )
                                      : '未知'}
                                  </dd>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">最近更新</dt>
                                  <dd className="tabular-nums">
                                    {new Date(activeGroup.latestUpdatedAt).toLocaleString('zh-CN')}
                                  </dd>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">数据来源</dt>
                                  <dd className="truncate" data-testid="reader-source">
                                    来源：
                                    {formatBookmarkSourcesSummary(activeGroup.items)}
                                  </dd>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <dt className="text-[var(--text-muted)]">离线快照</dt>
                                  <dd className="tabular-nums">
                                    {activeGroup.hasSnapshot
                                      ? `${formatBytes(activeGroup.totalSnapshotBytes)} · 约 ${snapshotMd.length} 字`
                                      : '暂无正文快照'}
                                  </dd>
                                </div>
                              </dl>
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
                                if (
                                  activeGroup.items.some((floor) => hasNativeSource(floor.source))
                                ) {
                                  return (
                                    <span data-testid="reader-imported-at">导入时间：未知</span>
                                  );
                                }
                                return null;
                              })()}
                              {/* 原帖辅助标签（点击一键转为个人标签） */}
                              {promotable.length > 0 && (
                                <div
                                  data-testid="reader-discourse-tags"
                                  className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]"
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
                                      className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] hover:text-[var(--accent-text)] cursor-pointer"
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
                                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-xs hover:text-[var(--accent-text)]"
                                    >
                                      <Link2 className="h-3.5 w-3.5" />
                                      <span>{link.label}</span>
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      {/* 个人标签管理 */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {activeGroup.mergedTags.map((tag) => (
                          <span
                            key={tag}
                            className="dokeep-reader-tag inline-flex items-center rounded-md border border-[var(--border-subtle)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]"
                          >
                            #{tag}
                            <button
                              type="button"
                              aria-label={`移除标签 ${tag}`}
                              onClick={() => void handleRemoveGroupTag(activeGroup, tag)}
                              className="dokeep-reader-tag-remove text-[var(--text-muted)] hover:text-[var(--danger-text)] cursor-pointer"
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
                            aria-label="加标签"
                            onClick={() => setAddingTag(true)}
                            className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-[var(--border-strong)] px-2 py-0.5 text-[11px] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] cursor-pointer"
                          >
                            <Plus className="h-3 w-3" />
                            标签
                          </button>
                        )}
                      </div>

                      {noteExpanded ? (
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
                              <button
                                type="button"
                                onClick={() => setNoteExpanded(false)}
                                className="hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                收起
                              </button>
                            </div>
                          </div>
                          <textarea
                            data-testid="reader-note-input"
                            aria-label="个人批注"
                            rows={2}
                            value={noteDraft}
                            onChange={(e) => handleNoteChange(activeBookmark.id, e.target.value)}
                            onBlur={() => {
                              if (noteDirtyRef.current) {
                                void persistNoteNow(activeBookmark.id, noteDraft);
                              }
                            }}
                            placeholder="记下收藏原因、配置修改点或避坑备忘…"
                            className="w-full resize-y rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                          />
                        </div>
                      ) : noteDraft.trim() ? (
                        <button
                          type="button"
                          data-testid="reader-note-preview"
                          onClick={() => setNoteExpanded(true)}
                          className="flex w-full items-center gap-2 rounded-md border-l-2 border-[var(--accent)]/60 bg-[var(--bg-control)] px-2.5 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] cursor-pointer"
                        >
                          <StickyNote className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                          <span className="min-w-0 flex-1 truncate">{noteDraft.trim()}</span>
                          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                            编辑批注
                          </span>
                        </button>
                      ) : null}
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
                    <div className="my-3 space-y-2 empty:hidden">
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
                        <div
                          className="dokeep-summary-quote"
                          data-testid="reader-ai-summary"
                          data-open={summaryExpanded ? 'true' : 'false'}
                        >
                          <button
                            type="button"
                            data-testid="reader-ai-summary-toggle"
                            aria-expanded={summaryExpanded}
                            onClick={() => {
                              summaryManualToggleRef.current = true;
                              setSummaryExpanded((v) => !v);
                            }}
                            className="flex w-full items-center justify-between gap-2 text-left cursor-pointer select-none"
                          >
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-text)] whitespace-nowrap shrink-0">
                              <Sparkles className="h-3.5 w-3.5 shrink-0" />
                              <span>AI 摘要</span>
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                              {summaryExpanded ? (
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
                          {summaryExpanded && (
                            <p className="mt-2 text-[14px] leading-relaxed text-[var(--text-secondary)]">
                              {activeBookmark.summary}
                            </p>
                          )}
                        </div>
                      )}

                      <LegacySummary bookmark={activeBookmark} />
                    </div>

                    {/* 离线正文快照主体（多楼层启用连读与楼层快速跳转，单楼层保持原汁精读） */}
                    <section className="pt-2">
                      {activeGroup.isMultiPost ? (
                        <MultiFloorReader
                          items={activeGroup.items}
                          primaryId={activeBookmark.id}
                          primarySummary={activeBookmark.summary}
                          snapshotsById={groupSnapshots}
                          structuresById={groupStructures}
                          degradedById={groupStructureDegraded}
                          loading={snapshotLoading}
                          hideImages={!settings.showSnapshotImages}
                          isTrashView={isTrashView}
                          hideTocButton
                          matchedIds={searchMatchedIds}
                          onToggleFloorStar={handleToggleStar}
                          onDeleteFloor={handleDeleteSingleFloor}
                          onApproveFloorSuggestion={handleApproveInlineSuggestion}
                          onReclassifyFloor={handleReclassify}
                          onUpdateFloorSnapshot={(floor) => {
                            modalReturnFocusRef.current =
                              document.activeElement as HTMLElement | null;
                            setUpdateInitialFloorId(floor.id);
                            setUpdateModalOpen(true);
                          }}
                          onSaveFloorNote={handleSaveFloorNote}
                          onOpenFloorOriginal={(floor) => handleOpenOriginalPost(floor)}
                          onJumpFloor={handleJumpToFloor}
                          onOpenRecovery={() => openSettingsModal('import')}
                          localMediaMap={activeLocalMediaMap}
                          onArchiveImage={handleArchiveSingleImage}
                          onRemoveArchivedImage={handleRemoveSingleImage}
                          archivingUrls={archivingUrls}
                        />
                      ) : snapshotLoading ? (
                        <SnapshotSkeleton />
                      ) : snapshotMd ? (
                        <>
                          {groupStructureDegraded[activeBookmark.id] && (
                            <div
                              data-testid="snapshot-structure-degraded"
                              className="mb-3 rounded border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
                            >
                              {groupStructureDegraded[activeBookmark.id]}
                            </div>
                          )}
                          <MarkdownRenderer
                            markdown={snapshotMd}
                            structuredBlocks={groupStructures[activeBookmark.id]}
                            idPrefix="single"
                            hideImages={!settings.showSnapshotImages}
                            localMediaMap={activeLocalMediaMap}
                            onArchiveImage={(url) =>
                              handleArchiveSingleImage(activeBookmark.id, url)
                            }
                            onRemoveArchivedImage={(normUrl) =>
                              handleRemoveSingleImage(activeBookmark.id, normUrl)
                            }
                            archivingUrls={archivingUrls}
                          />
                        </>
                      ) : (
                        <ReadingFallback
                          bookmark={activeBookmark}
                          onOpenRecovery={() => openSettingsModal('import')}
                        />
                      )}
                    </section>
                  </article>
                </div>

                <ReaderOutline
                  open={effectiveOutlineOpen}
                  mode={outlineMode}
                  entries={outlineEntries}
                  activeId={activeHeadingId}
                  triggerRef={tocBtnRef}
                  onJump={handleJumpToHeading}
                  onScrollTop={handleScrollReaderTop}
                  onClose={handleCloseOutline}
                />
              </div>
            </>
          )}
        </main>
      )}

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
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-control)] px-2 py-1 text-xs font-medium text-[var(--accent-text)] transition-colors duration-120 hover:bg-[var(--bg-control-hover)] cursor-pointer"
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
          if (isNarrowLayout) {
            savedListScrollTopRef.current = listParentRef.current?.scrollTop ?? 0;
            setNarrowPane('reader');
          }
        }}
        onSelectFolder={(folderId) => {
          setSelectedFolderId(folderId);
          setSessionReadIds(new Set());
          exitBulkMode();
          if (isNarrowLayout) {
            savedListScrollTopRef.current = 0;
            setNarrowPane('list');
          }
        }}
        onOpenStarredView={() => {
          setSelectedFolderId(null);
          setSmartView('starred');
          exitBulkMode();
          if (isNarrowLayout) {
            savedListScrollTopRef.current = 0;
            setNarrowPane('list');
          }
        }}
        onOpenUnreadView={() => {
          setSelectedFolderId(null);
          setSmartView('unread');
          exitBulkMode();
          if (isNarrowLayout) {
            savedListScrollTopRef.current = 0;
            setNarrowPane('list');
          }
        }}
        onOpenTrashView={() => {
          setSelectedFolderId(null);
          setSmartView('trash');
          exitBulkMode();
          if (isNarrowLayout) {
            savedListScrollTopRef.current = 0;
            setNarrowPane('list');
          }
        }}
        onOpenFolderManager={() => openSettingsModal('folders')}
        onOpenTagManager={() => openSettingsModal('tags')}
        onOpenHelp={() => openSettingsModal('help')}
        onOpenOptions={() => openSettingsModal('general')}
      />

      {/* 页面内设置与管理弹窗（无需跳转离开全屏阅读页） */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        initialSection={settingsSection}
        sectionRequestNonce={settingsSectionNonce}
        onClose={closeSettingsModal}
        onSettingsSaved={(next) => setSettings(next)}
        onReplayOnboarding={() => {
          closeSettingsModal();
          setOnboardingReplayOpen(true);
        }}
      />

      {showOverlayOnboarding && (
        <div
          data-testid="onboarding-modal"
          role="dialog"
          aria-modal="true"
          aria-label="DoKeep 30 秒开箱上手引导"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
        >
          <button
            type="button"
            aria-label="关闭新手引导遮罩"
            onClick={handleDismissOnboarding}
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-[2px]"
          />
          <div className="relative z-10 max-h-[90dvh] w-full max-w-2xl overflow-y-auto">
            <OnboardingGuide
              settings={settings}
              bookmarkCount={bookmarks.length}
              isReplay={bookmarks.length > 0 || Boolean(settings.onboardingDismissed)}
              onSelectTheme={handleOnboardingSelectTheme}
              onOpenNativeImport={() => {
                handleDismissOnboarding();
                openSettingsModal('import');
              }}
              onOpenAiSettings={() => {
                handleDismissOnboarding();
                openSettingsModal('llm');
              }}
              onOpenSyncSettings={() => {
                handleDismissOnboarding();
                openSettingsModal('sync');
              }}
              onDismiss={handleDismissOnboarding}
            />
          </div>
        </div>
      )}

      {activeGroup && activeBookmark && (
        <>
          <SnapshotUpdateModal
            open={updateModalOpen}
            floors={activeGroup.items}
            initialFloorId={updateInitialFloorId || activeBookmark.id}
            hideImages={!settings.showSnapshotImages}
            returnFocusRef={modalReturnFocusRef}
            onClose={() => setUpdateModalOpen(false)}
            onApplied={() => {
              setSnapshotRefreshNonce((n) => n + 1);
            }}
          />
          <SnapshotRestoreModal
            open={restoreModalOpen}
            bookmark={activeBookmark}
            currentRevision={activeCurrentRevision}
            history={activeHistory}
            hideImages={!settings.showSnapshotImages}
            returnFocusRef={modalReturnFocusRef}
            onClose={() => setRestoreModalOpen(false)}
            onRestored={() => {
              setSnapshotRefreshNonce((n) => n + 1);
            }}
          />
        </>
      )}
    </div>
  );
}
