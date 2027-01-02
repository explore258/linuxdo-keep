import { useLiveQuery } from 'dexie-react-hooks';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  BookOpenText,
  Download,
  Eye,
  EyeOff,
  Filter,
  FolderCog,
  HardDrive,
  HelpCircle,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Tag,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import {
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { browser } from 'wxt/browser';
import { isLlmConfigured } from '@/core/ai/client';
import { vaultDb } from '@/core/db';
import {
  applyAiSuggestionsBatch,
  applyAiSuggestionToBookmark,
  clearAllSnapshots,
  createFolder,
  deleteEmptyFolders,
  deleteTagsFromAllBookmarks,
  dismissAiSuggestionsBatch,
  emptyTrash,
  mergeOrDeleteFolder,
  purgeExpiredTrash,
  renameOrMergeTag,
  reorderFolders,
  resolveMergeConflict,
  updateFolder,
} from '@/core/db/repository';
import {
  clearAllArchivedMedia,
  gcOrphanMediaAssets,
  getTopMediaConsumers,
  removeMediaForBookmark,
} from '@/core/media/repository';
import { sendMessage } from '@/core/messaging/protocol';
import {
  appendIgnoredNativeBookmarkIds,
  getReaderThemeClass,
  getThemeDisplayName,
  isDayAppTheme,
  isNightAppTheme,
  patchSettings,
  resolveEffectiveAppTheme,
  resolveEffectiveReaderTheme,
  type SettingsPatch,
} from '@/core/settings/store';
import {
  buildSanitizedBackupPayload,
  exportBookmarksToCsv,
  exportBookmarksToObsidianMarkdown,
  formatMergeSafetyNotice,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';
import { clearReadyNativeCleanupQueue } from '@/core/sync/native-cleanup-state';
import { nativeKey } from '@/core/sync/native-migration';
import { nativeWork } from '@/core/sync/native-work';
import {
  type AiTagMode,
  type AppSettings,
  type BookmarkRecord,
  DEFAULT_READER_PREFS,
  type FolderIconKey,
  type LocalRule,
  type MediaAutoArchiveMode,
  type MediaQualityPreset,
  type NativeBookmarkSyncConfig,
  type PrivacyConfig,
  type ReaderPrefs,
} from '@/types';
import { AiReviewTable } from '@/ui/components/AiReviewTable';
import { LiveAiReviewUndoBar } from '@/ui/components/AiReviewUndoBar';
import { BatchSnapshotPanel } from '@/ui/components/BatchSnapshotPanel';
import {
  type CloudSyncDiscoveredGist,
  CloudSyncPanel,
  type CloudSyncTestResult,
} from '@/ui/components/CloudSyncPanel';
import { FolderManagerPanel } from '@/ui/components/FolderManagerPanel';
import { HelpCenterPanel } from '@/ui/components/HelpCenterPanel';
import { MergeConflictPanel } from '@/ui/components/MergeConflictPanel';
import {
  READER_FONT_OPTIONS,
  READER_LINE_HEIGHT_OPTIONS,
  READER_PARA_GAP_OPTIONS,
  READER_SIZE_OPTIONS,
  READER_THEME_OPTIONS,
  READER_WIDTH_OPTIONS,
  ReaderParagraphIndentControl,
  resolveReaderFontFamily,
} from '@/ui/components/ReaderTypographyMenu';
import { SnapshotRecovery } from '@/ui/components/SnapshotRecovery';
import { TagManagerPanel } from '@/ui/components/TagManagerPanel';
import { TaskResultReport } from '@/ui/components/TaskResultReport';
import { ThemeSwatchCard, ThemeSwatchPill } from '@/ui/components/ThemeSwatchCard';
import { Badge, Button, Input } from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import { useNativeProgress } from '@/ui/hooks/useNativeProgress';
import { useSyncRuntimeState } from '@/ui/hooks/useSyncRuntimeState';
import {
  useAppSettings,
  useSystemPrefersDark,
  useVaultFolders,
  useVaultLibrary,
} from '@/ui/hooks/useVaultData';
import { DAY_THEME_SWATCHES, NIGHT_THEME_SWATCHES } from '@/ui/lib/theme-swatches';
import { cn, formatBytes, TRASH_RETENTION_OPTIONS } from '@/ui/lib/utils';

export type SettingsTabKey =
  | 'general'
  | 'reading'
  | 'llm'
  | 'rules'
  | 'import'
  | 'sync'
  | 'help'
  | 'review'
  | 'folders'
  | 'tags';

export interface SettingsCenterProps {
  mode: 'page' | 'modal';
  initialTab?: SettingsTabKey;
  initialSection?: 'conflicts';
  sectionRequestNonce?: number;
  onClose?: () => void;
  requestCloseRef?: MutableRefObject<(() => void) | null>;
  onSettingsSaved?: (next: AppSettings) => void;
  onReplayOnboarding?: () => void;
}

interface LlmSectionDraft {
  llm: AppSettings['llm'];
  privacy: PrivacyConfig;
  autoClassifyOnSave: boolean;
}

interface SettingsErrorState {
  message: string;
  retry?: () => Promise<void>;
}

const DEFAULT_GRANTED_HOSTS = new Set(['linux.do', 'localhost', '127.0.0.1']);

const SELECT_CLASS =
  'h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-50';

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 在用户点击「测试/保存」手势内按需申请目标 API 域名的可选主机权限，彻底避免无 CORS 头中转站 Failed to fetch */
async function ensureHostPermissionForUrl(
  rawUrl: string,
): Promise<'granted' | 'denied' | 'skipped'> {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'skipped';
    if (DEFAULT_GRANTED_HOSTS.has(parsed.hostname.toLowerCase())) return 'granted';
    const permsApi = browser.permissions;
    if (!permsApi?.contains || !permsApi?.request) return 'skipped';

    const originPattern = `${parsed.origin}/*`;
    const alreadyGranted = await permsApi.contains({ origins: [originPattern] });
    if (alreadyGranted) return 'granted';

    const granted = await permsApi.request({ origins: [originPattern] });
    return granted ? 'granted' : 'denied';
  } catch {
    return 'skipped';
  }
}

function makeLlmDraft(settings: AppSettings): LlmSectionDraft {
  return {
    llm: { ...settings.llm },
    privacy: {
      ...settings.privacy,
      privateCategories: [...settings.privacy.privateCategories],
    },
    autoClassifyOnSave: settings.autoClassifyOnSave,
  };
}

function areLlmDraftsEqual(a: LlmSectionDraft, settings: AppSettings): boolean {
  return (
    a.autoClassifyOnSave === settings.autoClassifyOnSave &&
    JSON.stringify(a.llm) === JSON.stringify(settings.llm) &&
    JSON.stringify(a.privacy) === JSON.stringify(settings.privacy)
  );
}

function areSyncDraftsEqual(a: AppSettings['sync'], b: AppSettings['sync']): boolean {
  return (
    a.provider === b.provider &&
    a.webdavUrl === b.webdavUrl &&
    a.webdavUsername === b.webdavUsername &&
    a.webdavPassword === b.webdavPassword &&
    a.webdavPath === b.webdavPath &&
    a.gistToken === b.gistToken &&
    a.gistId === b.gistId &&
    Boolean(a.autoSyncEnabled) === Boolean(b.autoSyncEnabled) &&
    (a.autoSyncIntervalMinutes ?? 15) === (b.autoSyncIntervalMinutes ?? 15) &&
    Boolean(a.syncSnapshots) === Boolean(b.syncSnapshots)
  );
}

function SettingsCard({
  title,
  description,
  badge,
  headerExtra,
  compact = false,
  children,
  className,
}: {
  title: string;
  description?: string;
  badge?: ReactNode;
  headerExtra?: ReactNode;
  compact?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]',
        compact ? 'px-4 py-3.5' : 'p-4 sm:p-5',
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
            {title}
          </h2>
          {description && (
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-muted)]">{description}</p>
          )}
        </div>
        {(badge || headerExtra) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {badge}
            {headerExtra}
          </div>
        )}
      </div>
      <div className={compact ? 'mt-3' : 'mt-3.5'}>{children}</div>
    </div>
  );
}

function SettingsToggleRow({
  title,
  description,
  checked,
  disabled,
  testId,
  onChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  testId?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start justify-between gap-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs cursor-pointer transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]/60">
      <div className="min-w-0 space-y-0.5">
        <div className="font-medium text-[var(--text-primary)]">{title}</div>
        {description && (
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">{description}</p>
        )}
      </div>
      <input
        data-testid={testId}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)] cursor-pointer disabled:opacity-50"
      />
    </label>
  );
}

function SettingsLoadingSkeleton() {
  return (
    <div data-testid="settings-loading" className="space-y-4">
      {[1, 2].map((idx) => (
        <div
          key={idx}
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
        >
          <div className="h-4 w-36 animate-pulse rounded bg-[var(--bg-muted)]" />
          <div className="mt-2 h-3 w-72 max-w-full animate-pulse rounded bg-[var(--bg-muted)]" />
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="h-9 animate-pulse rounded-lg bg-[var(--bg-muted)]" />
            <div className="h-9 animate-pulse rounded-lg bg-[var(--bg-muted)]" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SettingsCenter({
  mode,
  initialTab = 'general',
  initialSection,
  sectionRequestNonce = 0,
  onClose,
  requestCloseRef,
  onSettingsSaved,
  onReplayOnboarding,
}: SettingsCenterProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>(initialTab);
  const {
    settings,
    setSettings,
    loaded: settingsLoaded,
    loadError: settingsLoadError,
    retryLoad: retryLoadSettings,
  } = useAppSettings();
  const systemPrefersDark = useSystemPrefersDark();
  const effectiveAppTheme = resolveEffectiveAppTheme(
    settings.theme,
    systemPrefersDark,
    settings.dayTheme,
    settings.nightTheme,
  );
  const effectiveReaderTheme = resolveEffectiveReaderTheme(
    settings.reader.readingTheme,
    settings.theme,
    systemPrefersDark,
    settings.dayTheme,
    settings.nightTheme,
  );
  const { bookmarks, trashBookmarks, stats } = useVaultLibrary(activeTab === 'sync');
  const folders = useVaultFolders();

  // 分区草稿（等待 settingsLoaded 后才初始化，避免在配置加载前用默认值覆盖旧值）
  const [llmDraft, setLlmDraftState] = useState<LlmSectionDraft | null>(null);
  const [syncDraft, setSyncDraftState] = useState<AppSettings['sync'] | null>(null);
  const [privacyCategoriesText, setPrivacyCategoriesTextState] = useState('');

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const settingsLoadedRef = useRef(settingsLoaded);
  settingsLoadedRef.current = settingsLoaded;
  const onSettingsSavedRef = useRef(onSettingsSaved);
  onSettingsSavedRef.current = onSettingsSaved;

  const llmDraftRef = useRef<LlmSectionDraft | null>(null);
  const privacyCategoriesTextRef = useRef('');
  const syncDraftRef = useRef<AppSettings['sync'] | null>(null);
  const llmDraftRevRef = useRef(0);
  const syncDraftRevRef = useRef(0);
  const immediateSeqRef = useRef(0);

  const setLlmDraft = useCallback((next: LlmSectionDraft | null) => {
    llmDraftRevRef.current += 1;
    llmDraftRef.current = next;
    setLlmDraftState(next);
  }, []);
  const setPrivacyCategoriesText = useCallback((next: string) => {
    llmDraftRevRef.current += 1;
    privacyCategoriesTextRef.current = next;
    setPrivacyCategoriesTextState(next);
  }, []);
  const setSyncDraft = useCallback((next: AppSettings['sync'] | null) => {
    syncDraftRevRef.current += 1;
    syncDraftRef.current = next;
    setSyncDraftState(next);
  }, []);
  const [showApiKey, setShowApiKey] = useState(false);
  const [testingSync, setTestingSync] = useState(false);
  const [syncTestResult, setSyncTestResult] = useState<CloudSyncTestResult | null>(null);
  const [activeSyncAction, setActiveSyncAction] = useState<'merge' | 'push' | 'pull' | null>(null);
  const syncRuntimeState = useSyncRuntimeState();
  const [savingSection, setSavingSection] = useState<'llm' | 'sync' | 'rules' | 'immediate' | null>(
    null,
  );
  const [errorState, setErrorState] = useState<SettingsErrorState | null>(null);
  const [pendingAction, setPendingAction] = useState<
    { type: 'tab'; tab: SettingsTabKey } | { type: 'close' } | null
  >(null);

  const [confirmClearSnapshots, setConfirmClearSnapshots] = useState(false);
  const [confirmClearMedia, setConfirmClearMedia] = useState(false);
  const [clearMediaAlsoRemote, setClearMediaAlsoRemote] = useState(false);
  const [pruningRemoteMedia, setPruningRemoteMedia] = useState(false);
  const [clearingMediaBusy, setClearingMediaBusy] = useState(false);
  const [mediaGovExpanded, setMediaGovExpanded] = useState(false);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const topMediaConsumers = useLiveQuery(
    () => (activeTab === 'sync' && mediaGovExpanded ? getTopMediaConsumers(10) : []),
    [activeTab, mediaGovExpanded, stats.mediaAssetCount, stats.mediaTotalBytes],
  );

  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);
  const [llmTestResult, setLlmTestResult] = useState<{
    ok: boolean;
    message: string;
    endpoint?: string;
  } | null>(null);

  const [importOrigin, setImportOrigin] = useState('https://linux.do');
  const [importUsername, setImportUsername] = useState('');
  const [maxSnapshotsInput, setMaxSnapshotsInput] = useState('25');
  const [nativeFormSynced, setNativeFormSynced] = useState(false);
  const [accountResult, setAccountResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [detectingUser, setDetectingUser] = useState(false);
  const [importing, setImporting] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const nativeProgress = useNativeProgress();

  const [checkingAlive, setCheckingAlive] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [recentImportConflicts, setRecentImportConflicts] = useState<number | null>(null);
  const [conflictHighlight, setConflictHighlight] = useState(false);
  const conflictSectionRef = useRef<HTMLDivElement | null>(null);
  const conflictHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollToConflictsSection = useCallback(() => {
    const el = conflictSectionRef.current;
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setConflictHighlight(true);
    if (conflictHighlightTimerRef.current) clearTimeout(conflictHighlightTimerRef.current);
    conflictHighlightTimerRef.current = setTimeout(() => {
      conflictHighlightTimerRef.current = null;
      setConflictHighlight(false);
    }, 2200);
  }, []);

  const mergeConflicts = useLiveQuery(() => vaultDb.mergeConflicts.toArray(), []) ?? [];
  const openConflictCount = useMemo(
    () => mergeConflicts.filter((c) => c.status === 'open').length,
    [mergeConflicts],
  );
  const allBookmarksForConflicts = useMemo(
    () => [...bookmarks, ...trashBookmarks],
    [bookmarks, trashBookmarks],
  );

  const prevOpenConflictCountRef = useRef(openConflictCount);
  useEffect(() => {
    if (prevOpenConflictCountRef.current > 0 && openConflictCount === 0) {
      setRecentImportConflicts(null);
    }
    prevOpenConflictCountRef.current = openConflictCount;
  }, [openConflictCount]);

  const [ruleName, setRuleName] = useState('');
  const [ruleCat, setRuleCat] = useState('');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleTargetFolder, setRuleTargetFolder] = useState('tools');
  const [ruleTags, setRuleTags] = useState('');
  const [ruleSkipAi, setRuleSkipAi] = useState(true);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const isLlmDirty = useMemo(
    () => (settingsLoaded && llmDraft ? !areLlmDraftsEqual(llmDraft, settings) : false),
    [settingsLoaded, llmDraft, settings],
  );
  const isSyncDirty = useMemo(
    () => (settingsLoaded && syncDraft ? !areSyncDraftsEqual(syncDraft, settings.sync) : false),
    [settingsLoaded, syncDraft, settings.sync],
  );
  const hasAnyDirty = isLlmDirty || isSyncDirty;

  // 记录初始化与外部同步（仅在对应分区无未保存草稿时同步最新持久化值）
  const draftsInitializedRef = useRef(false);
  const lastPersistedRef = useRef<AppSettings | null>(null);
  useEffect(() => {
    if (!settingsLoaded) return;
    if (!draftsInitializedRef.current) {
      draftsInitializedRef.current = true;
      lastPersistedRef.current = settings;
      setLlmDraft(makeLlmDraft(settings));
      setPrivacyCategoriesText(settings.privacy.privateCategories.join(', '));
      setSyncDraft({ ...settings.sync });
      return;
    }
    const prevPersisted = lastPersistedRef.current;
    lastPersistedRef.current = settings;
    const currentLlmDraft = llmDraftRef.current;
    if (!currentLlmDraft || (prevPersisted && areLlmDraftsEqual(currentLlmDraft, prevPersisted))) {
      setLlmDraft(makeLlmDraft(settings));
      setPrivacyCategoriesText(settings.privacy.privateCategories.join(', '));
    }
    const currentSyncDraft = syncDraftRef.current;
    if (
      !currentSyncDraft ||
      (prevPersisted && areSyncDraftsEqual(currentSyncDraft, prevPersisted.sync))
    ) {
      setSyncDraft({ ...settings.sync });
    }
  }, [settingsLoaded, settings, setLlmDraft, setPrivacyCategoriesText, setSyncDraft]);

  // 切换标签时保留当前草稿，仅同步 initialTab
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // 点击左下角冲突胶囊或带 section=conflicts 深链打开时，自动平滑滚动到冲突恢复卡片并短暂高亮
  useEffect(() => {
    if (sectionRequestNonce < 0) return;
    if (!settingsLoaded || activeTab !== 'sync' || initialSection !== 'conflicts') return;
    const rafId = window.requestAnimationFrame(() => {
      scrollToConflictsSection();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [settingsLoaded, activeTab, initialSection, sectionRequestNonce, scrollToConflictsSection]);

  useEffect(() => {
    return () => {
      if (conflictHighlightTimerRef.current) clearTimeout(conflictHighlightTimerRef.current);
    };
  }, []);

  // 将持久化保存的原生书签站点与用户名同步到输入框（仅初始化一次）
  useEffect(() => {
    if (!settingsLoaded || nativeFormSynced) return;
    setImportOrigin(settings.nativeSync.baseOrigin || 'https://linux.do');
    setImportUsername(settings.nativeSync.username || '');
    setMaxSnapshotsInput(String(settings.nativeSync.maxSnapshotsPerRun || 25));
    setNativeFormSynced(true);
  }, [
    settingsLoaded,
    nativeFormSynced,
    settings.nativeSync.baseOrigin,
    settings.nativeSync.username,
    settings.nativeSync.maxSnapshotsPerRun,
  ]);

  // 独立设置页未保存退出提醒
  useEffect(() => {
    if (mode !== 'page' || !hasAnyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [mode, hasAnyDirty]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const flash = (msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 4000);
  };

  const applyImmediatePatch = async (patch: SettingsPatch, successMessage?: string) => {
    if (!settingsLoadedRef.current) return;
    const seq = ++immediateSeqRef.current;
    const previous = settingsRef.current;
    const optimistic: AppSettings = {
      ...previous,
      ...patch,
      llm: { ...previous.llm, ...(patch.llm ?? {}) },
      privacy: { ...previous.privacy, ...(patch.privacy ?? {}) },
      sync: { ...previous.sync, ...(patch.sync ?? {}) },
      nativeSync: { ...previous.nativeSync, ...(patch.nativeSync ?? {}) },
      media: { ...previous.media, ...(patch.media ?? {}) },
      reader: { ...previous.reader, ...(patch.reader ?? {}) },
    };
    setErrorState(null);
    settingsRef.current = optimistic;
    setSettings(optimistic);
    onSettingsSavedRef.current?.(optimistic);
    setSavingSection('immediate');
    try {
      const saved = await patchSettings(patch);
      if (immediateSeqRef.current === seq) {
        settingsRef.current = saved;
        setSettings(saved);
        onSettingsSavedRef.current?.(saved);
      }
      if (successMessage) flash(successMessage);
    } catch (err) {
      if (immediateSeqRef.current === seq) {
        settingsRef.current = previous;
        setSettings(previous);
        onSettingsSavedRef.current?.(previous);
      }
      setErrorState({
        message: `保存失败：${(err as Error).message || '本地存储写入异常'}`,
        retry: async () => {
          await applyImmediatePatch(patch, successMessage);
        },
      });
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveLlmSection = async (): Promise<boolean> => {
    const draft = llmDraftRef.current;
    if (!settingsLoadedRef.current || !draft) return false;
    const categoriesRaw = privacyCategoriesTextRef.current;
    const startRev = llmDraftRevRef.current;
    setErrorState(null);
    setSavingSection('llm');
    try {
      await ensureHostPermissionForUrl(draft.llm.baseUrl);
      const parsedCategories = categoriesRaw
        .split(/[,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const normalizedLlm: AppSettings['llm'] = {
        ...draft.llm,
        maxInputChars: Math.min(8000, Math.max(500, Math.round(draft.llm.maxInputChars) || 1400)),
        timeoutMs: Math.min(180_000, Math.max(10_000, Math.round(draft.llm.timeoutMs) || 45_000)),
        temperature: Number.isFinite(draft.llm.temperature)
          ? Math.min(2, Math.max(0, Number(draft.llm.temperature.toFixed(2))))
          : 0.2,
        confidenceThreshold: Number.isFinite(draft.llm.confidenceThreshold)
          ? Math.min(1, Math.max(0.1, Number(draft.llm.confidenceThreshold.toFixed(2))))
          : 0.7,
        concurrency: Math.min(5, Math.max(1, Math.round(draft.llm.concurrency ?? 3) || 3)),
      };
      const normalizedPrivacy: PrivacyConfig = {
        ...draft.privacy,
        privateCategories: parsedCategories,
      };
      const saved = await patchSettings({
        llm: normalizedLlm,
        privacy: normalizedPrivacy,
        autoClassifyOnSave: draft.autoClassifyOnSave,
      });
      settingsRef.current = saved;
      setSettings(saved);
      onSettingsSavedRef.current?.(saved);
      if (llmDraftRevRef.current === startRev) {
        setLlmDraft(makeLlmDraft(saved));
        setPrivacyCategoriesText(saved.privacy.privateCategories.join(', '));
        flash('配置已安全保存到本地扩展存储');
        return true;
      }
      flash('已保存之前版本，检测到保存期间有新修改，请再次点击保存');
      return false;
    } catch (err) {
      setErrorState({
        message: `AI 与隐私设置保存失败：${(err as Error).message || '本地存储写入异常'}`,
        retry: async () => {
          await handleSaveLlmSection();
        },
      });
      return false;
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveSyncSection = async (): Promise<boolean> => {
    const draft = syncDraftRef.current;
    if (!settingsLoadedRef.current || !draft) return false;
    const startRev = syncDraftRevRef.current;
    setErrorState(null);
    setSavingSection('sync');
    try {
      const saved = await patchSettings({ sync: { ...draft } });
      settingsRef.current = saved;
      setSettings(saved);
      onSettingsSavedRef.current?.(saved);
      if (syncDraftRevRef.current === startRev) {
        setSyncDraft({ ...saved.sync });
        flash('配置已安全保存到本地扩展存储');
        return true;
      }
      flash('已保存之前版本，检测到保存期间有新修改，请再次点击保存');
      return false;
    } catch (err) {
      setErrorState({
        message: `云同步配置保存失败：${(err as Error).message || '本地存储写入异常'}`,
        retry: async () => {
          await handleSaveSyncSection();
        },
      });
      return false;
    } finally {
      setSavingSection(null);
    }
  };

  const discardDirtyDrafts = () => {
    setLlmDraft(makeLlmDraft(settings));
    setPrivacyCategoriesText(settings.privacy.privateCategories.join(', '));
    setSyncDraft({ ...settings.sync });
    setErrorState(null);
  };

  const executePendingAction = (
    action: { type: 'tab'; tab: SettingsTabKey } | { type: 'close' },
  ) => {
    setPendingAction(null);
    if (action.type === 'tab') {
      setActiveTab(action.tab);
      setConfirmClearSnapshots(false);
      setConfirmEmptyTrash(false);
      scrollContainerRef.current?.scrollTo({ top: 0 });
    } else {
      onClose?.();
    }
  };

  const handleRequestTabChange = (nextTab: SettingsTabKey) => {
    if (nextTab === activeTab) return;
    if (hasAnyDirty) {
      setPendingAction({ type: 'tab', tab: nextTab });
      return;
    }
    setActiveTab(nextTab);
    setConfirmClearSnapshots(false);
    setConfirmEmptyTrash(false);
    setErrorState(null);
    scrollContainerRef.current?.scrollTo({ top: 0 });
  };

  const handleRequestClose = () => {
    if (hasAnyDirty) {
      setPendingAction({ type: 'close' });
      return;
    }
    onClose?.();
  };

  useEffect(() => {
    if (!requestCloseRef) return;
    requestCloseRef.current = handleRequestClose;
    return () => {
      requestCloseRef.current = null;
    };
  });

  const handleSaveDirtyAndProceed = async () => {
    if (!pendingAction) return;
    if (isLlmDirty) {
      const ok = await handleSaveLlmSection();
      if (!ok) return;
    }
    if (isSyncDirty) {
      const ok = await handleSaveSyncSection();
      if (!ok) return;
    }
    executePendingAction(pendingAction);
  };

  const handleDiscardAndProceed = () => {
    if (!pendingAction) return;
    discardDirtyDrafts();
    executePendingAction(pendingAction);
  };

  const taskKey = nativeKey(
    importOrigin.trim() || 'https://linux.do',
    importUsername.trim() || settings.nativeSync.username,
  );
  const scan = useLiveQuery(() => vaultDb.nativeTasks.get(taskKey), [taskKey]);
  const delta = useLiveQuery(() => vaultDb.nativeTasks.get(`${taskKey}:delta`), [taskKey]);
  const ignored = useLiveQuery(() => vaultDb.nativeIgnored.toCollection().primaryKeys(), []) ?? [];
  const ignoredCount = new Set([...ignored, ...settings.nativeSync.ignoredBookmarkIds]).size;
  const nativeBusy = importing || backfilling || !!nativeProgress?.running;
  const cleanupGrant = useLiveQuery(() => vaultDb.nativeCleanupGrant.get('current'), []);
  const cleanupPendingCount =
    useLiveQuery(
      () =>
        cleanupGrant
          ? vaultDb.nativeCleanupQueue
              .where('state')
              .equals('ready')
              .filter((item) => item.grantId === cleanupGrant.id)
              .count()
          : 0,
      [cleanupGrant?.id],
    ) ?? 0;
  const [cleanupConfirm, setCleanupConfirm] = useState<{ origin: string; username: string } | null>(
    null,
  );
  const [cleanupSaving, setCleanupSaving] = useState(false);
  const [cleanupClearing, setCleanupClearing] = useState(false);

  useEffect(() => {
    if (!cleanupConfirm) return;
    const normOrigin = importOrigin.trim().replace(/\/+$/, '');
    const normUser = importUsername.trim().toLowerCase();
    if (
      normOrigin !== cleanupConfirm.origin ||
      normUser !== cleanupConfirm.username.toLowerCase()
    ) {
      setCleanupConfirm(null);
    }
  }, [cleanupConfirm, importOrigin, importUsername]);
  const pendingScan = !!scan && scan.phase !== 'done';
  const [batchSize, setBatchSize] = useState(10);
  const [scope, setScope] = useState('snapshots');
  const [aiSubmitting, setAiSubmitting] = useState(false);
  const { missingSnapshotCount, failures, eligible } = useMemo(
    () =>
      nativeWork(bookmarks, settings, importOrigin.trim() || 'https://linux.do', scope === 'all'),
    [bookmarks, settings, importOrigin, scope],
  );
  const candidates = eligible.slice(0, batchSize);
  const queueMigration = async () => {
    if (!isLlmConfigured(settings.llm)) {
      flash('请先在「AI 助手」中配置模型接口');
      return;
    }
    setAiSubmitting(true);
    try {
      const { queued } = await sendMessage('enqueueAiClassify', {
        bookmarkIds: candidates.map((b) => b.id),
        mode: 'review',
      });
      flash(`已提交 ${queued} 篇，请在 AI 待审核中查看建议`);
    } finally {
      setAiSubmitting(false);
    }
  };

  const reviewItems = bookmarks.filter((b) => b.aiStatus === 'review' && b.aiSuggestion);

  const handleTestLlm = async () => {
    if (!llmDraft) return;
    setTestingLlm(true);
    setLlmTestResult(null);
    try {
      const perm = await ensureHostPermissionForUrl(llmDraft.llm.baseUrl);
      const res = await sendMessage('testLlmConnection', {
        baseUrl: llmDraft.llm.baseUrl,
        apiKey: llmDraft.llm.apiKey,
        model: llmDraft.llm.model,
        timeoutMs: llmDraft.llm.timeoutMs,
        disableThinking: llmDraft.llm.disableThinking,
      });
      if (res.ok) {
        const fastTag = res.thinkingDisabled ? ' · 已关闭深度思考' : '';
        const msg = `模型连通成功（延迟 ${res.latencyMs ?? 0} ms${fastTag}）`;
        setLlmTestResult({ ok: true, message: msg, endpoint: res.endpoint });
        flash(msg);
      } else {
        const permHint =
          perm === 'denied' && /failed to fetch/i.test(res.error ?? '')
            ? '（未授予该域名访问权限，请允许浏览器权限弹窗后重试）'
            : '';
        const msg = `模型连通失败：${res.error}${permHint}`;
        setLlmTestResult({ ok: false, message: msg, endpoint: res.endpoint });
        flash(msg);
      }
    } catch (err) {
      const raw = (err as Error).message || '未知异常';
      const friendly = /context invalidated|receiving end does not exist|message port closed/i.test(
        raw,
      )
        ? '扩展刚完成更新或重载，请按 F5 刷新当前页面后再点「测试连通性」'
        : raw;
      const msg = `模型连通失败：${friendly}`;
      setLlmTestResult({ ok: false, message: msg });
      flash(msg);
    } finally {
      setTestingLlm(false);
    }
  };

  const handleApproveReview = async (
    bookmark: BookmarkRecord,
    opts: { allowCreateFolder: boolean; overrideFolderId?: string },
  ) => {
    if (!bookmark.aiSuggestion) return;
    await applyAiSuggestionToBookmark(bookmark.id, bookmark.aiSuggestion, opts);
  };

  const handleApproveAllReview = async (
    items: BookmarkRecord[],
    overrides: Record<string, string>,
  ) => {
    const res = await applyAiSuggestionsBatch(
      items.map((item) => item.id),
      {
        allowCreateFolder: true,
        folderOverrides: overrides,
      },
    );
    const createdText =
      res.createdFolders.length > 0 ? `（新建分类：${res.createdFolders.join('、')}）` : '';
    flash(`已批量采纳 ${res.appliedCount} 条 AI 建议${createdText}`);
  };

  const handleRenameOrMergeTag = async (sourceTag: string, targetTag: string) => {
    const res = await renameOrMergeTag(sourceTag, targetTag);
    if (res.updatedBookmarks === 0) return;
    flash(
      res.merged
        ? `已将 #${sourceTag} 合并到 #${res.targetTag}（更新 ${res.updatedBookmarks} 篇收藏）`
        : `已将 #${sourceTag} 重命名为 #${res.targetTag}（更新 ${res.updatedBookmarks} 篇收藏）`,
    );
  };

  const handleDeleteTags = async (tags: string[]) => {
    const res = await deleteTagsFromAllBookmarks(tags);
    if (res.updatedBookmarks === 0) return;
    flash(`已移除 ${res.removedTags} 个标签（影响 ${res.updatedBookmarks} 篇收藏）`);
  };

  const handleCreateFolderManaged = async (input: {
    name: string;
    description: string;
    icon: FolderIconKey;
  }) => {
    const created = await createFolder(input.name, input.description, undefined, input.icon);
    flash(`已新建分类「${created.name}」`);
  };

  const handleUpdateFolderManaged = async (
    folderId: string,
    patch: { name?: string; description?: string; icon?: FolderIconKey },
  ) => {
    const updated = await updateFolder(folderId, patch);
    flash(`已更新分类「${updated.name}」`);
  };

  const handleReorderFoldersManaged = async (orderedFolderIds: string[]) => {
    await reorderFolders(orderedFolderIds);
    flash('分类排序已保存');
  };

  const handleMergeOrDeleteFolderManaged = async (
    sourceFolderId: string,
    targetFolderId: string,
    actionType: 'merge' | 'delete',
  ) => {
    const res = await mergeOrDeleteFolder(sourceFolderId, targetFolderId);

    const affectedRules = settings.rules.filter((r) => r.targetFolderId === sourceFolderId).length;
    if (affectedRules > 0) {
      const next = await patchSettings({
        rules: settings.rules.map((r) =>
          r.targetFolderId === sourceFolderId ? { ...r, targetFolderId } : r,
        ),
      });
      setSettings(next);
      onSettingsSaved?.(next);
    }
    if (ruleTargetFolder === sourceFolderId) {
      setRuleTargetFolder(targetFolderId);
    }

    const detailParts: string[] = [];
    if (res.movedBookmarks > 0) detailParts.push(`迁移 ${res.movedBookmarks} 篇收藏`);
    if (affectedRules > 0) detailParts.push(`同步改绑 ${affectedRules} 条前置规则`);
    const detail = detailParts.length > 0 ? `（${detailParts.join('，')}）` : '';

    flash(
      actionType === 'merge'
        ? `已将「${res.sourceName}」合并到「${res.targetName}」${detail}`
        : `已删除分类「${res.sourceName}」${detail}`,
    );
  };

  const handleDeleteEmptyFoldersManaged = async (folderIds: string[]) => {
    const res = await deleteEmptyFolders(folderIds);
    if (res.deletedCount > 0) {
      flash(`已清理 ${res.deletedCount} 个空闲分类`);
    }
  };

  const handleDismissReview = async (bookmarkId: string) => {
    await dismissAiSuggestionsBatch([bookmarkId]);
  };

  const updateRules = async (nextRules: LocalRule[], message?: string) => {
    setErrorState(null);
    setSavingSection('rules');
    try {
      const next = await patchSettings({ rules: nextRules });
      setSettings(next);
      onSettingsSaved?.(next);
      if (message) flash(message);
    } catch (err) {
      setErrorState({
        message: `规则保存失败：${(err as Error).message || '本地存储写入异常'}`,
        retry: async () => {
          await updateRules(nextRules, message);
        },
      });
    } finally {
      setSavingSection(null);
    }
  };

  const handleAddRule = async () => {
    if (!ruleName.trim()) {
      flash('请填写规则名称');
      return;
    }
    if (!ruleCat.trim() && !rulePattern.trim()) {
      flash('请至少填写「匹配板块名」或「标题正则」之一');
      return;
    }
    const newRule: LocalRule = {
      id: `rule_${crypto.randomUUID().slice(0, 8)}`,
      name: ruleName.trim(),
      enabled: true,
      matchCategory: ruleCat.trim() || undefined,
      titlePattern: rulePattern.trim() || undefined,
      targetFolderId: ruleTargetFolder,
      addTags: ruleTags
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
      skipAi: ruleSkipAi,
    };
    await updateRules([...settings.rules, newRule], '前置规则已添加');
    setRuleName('');
    setRuleCat('');
    setRulePattern('');
    setRuleTags('');
  };

  const handleDeleteRule = async (id: string) => {
    await updateRules(
      settings.rules.filter((r) => r.id !== id),
      '已删除规则',
    );
  };

  const handleToggleRule = async (id: string, enabled: boolean) => {
    await updateRules(
      settings.rules.map((r) => (r.id === id ? { ...r, enabled } : r)),
      enabled ? '已启用规则' : '已暂停规则',
    );
  };

  const handleMoveRule = async (index: number, deltaIdx: -1 | 1) => {
    const targetIdx = index + deltaIdx;
    if (targetIdx < 0 || targetIdx >= settings.rules.length) return;
    const copy = [...settings.rules];
    const [moved] = copy.splice(index, 1);
    if (!moved) return;
    copy.splice(targetIdx, 0, moved);
    await updateRules(copy, '规则匹配顺序已更新');
  };

  const handlePatchNativeSync = async (patch: Partial<NativeBookmarkSyncConfig>) => {
    await applyImmediatePatch({ nativeSync: patch });
  };

  const handleSetNativeCleanup = async (confirmation?: { origin: string; username: string }) => {
    setCleanupSaving(true);
    try {
      await sendMessage('setNativeCleanup', {
        enabled: Boolean(confirmation),
        ...confirmation,
      });
      setCleanupConfirm(null);
      flash(confirmation ? '已开启增量同步后的原站书签清理' : '已关闭原站书签清理');
    } catch (err) {
      flash((err as Error).message || '无法更新原站书签清理设置');
    } finally {
      setCleanupSaving(false);
    }
  };

  const handleClearCleanupQueue = async () => {
    if (!cleanupGrant) return;
    setCleanupClearing(true);
    try {
      const cleared = await clearReadyNativeCleanupQueue(cleanupGrant.id);
      flash(
        cleared > 0
          ? `已清空 ${cleared} 条待核实清理队列，开关与生效起点保持不变`
          : '当前没有待核实的清理候选',
      );
    } catch (err) {
      flash((err as Error).message || '清空待核实队列失败');
    } finally {
      setCleanupClearing(false);
    }
  };

  const handleDetectNativeUser = async () => {
    setDetectingUser(true);
    setAccountResult(null);
    try {
      const origin = importOrigin.trim() || 'https://linux.do';
      const res = await sendMessage('detectDiscourseUser', { baseOrigin: origin });
      if (res.ok && res.username) {
        setImportOrigin(new URL(origin).origin);
        setImportUsername(res.username);
        setAccountResult({
          ok: true,
          message: `已从${res.source === 'page' ? '论坛页面' : '论坛接口'}识别 @${res.username}，请核对后再扫描。`,
        });
      } else
        setAccountResult({ ok: false, message: res.error || '未能识别账号，请确认论坛登录状态。' });
    } catch {
      setAccountResult({ ok: false, message: '无法连接扩展后台，请重新打开设置页。' });
    } finally {
      setDetectingUser(false);
    }
  };

  const handleImportNative = async (
    importMode: 'full' | 'incremental' = 'full',
    action?: 'confirm' | 'scan' | 'discard',
  ) => {
    const origin = importOrigin.trim() || 'https://linux.do';
    const username = importUsername.trim();
    setImporting(true);
    try {
      const res = await sendMessage('importNativeBookmarks', {
        baseOrigin: origin,
        username: username || (action === 'scan' ? '' : undefined),
        mode: importMode,
        action,
        fetchFullSnapshots: settings.nativeSync.fetchFullSnapshots,
        maxSnapshots: settings.nativeSync.maxSnapshotsPerRun,
        importAsRead: settings.nativeSync.importAsRead,
        triggerAi: settings.nativeSync.triggerAiOnSync,
      });
      if (res.detectedUsername && !username) {
        setImportUsername(res.detectedUsername);
      }
      if (res.errors.length > 0) {
        flash(`${res.summary}（提示：${res.errors.join('；')}）`);
      } else {
        flash(res.summary);
      }
    } finally {
      setImporting(false);
    }
  };

  const handleBackfillSnapshots = async (continuous = false, retryId?: string) => {
    const origin = importOrigin.trim() || settings.nativeSync.baseOrigin || 'https://linux.do';
    setBackfilling(true);
    try {
      const res = await sendMessage('backfillMissingSnapshots', {
        baseOrigin: origin,
        maxCount: settings.nativeSync.maxSnapshotsPerRun,
        continuous,
        retryId,
      });
      if (res.errors.length > 0) {
        flash(`${res.summary}（提示：${res.errors.join('；')}）`);
      } else {
        flash(res.summary);
      }
    } finally {
      setBackfilling(false);
    }
  };

  const handleStopNativeSync = async (reason: 'pause' | 'cancel' = 'pause') => {
    const res = await sendMessage('stopNativeBookmarkSync', { reason });
    flash(
      res.stopped
        ? reason === 'cancel'
          ? '已请求取消任务，当前已完成条目均已落库保留'
          : '已请求暂停任务，断点与已完成条目均已保留'
        : '当前没有运行中的任务',
    );
  };

  const handleResumeNativeSync = async () => {
    setBackfilling(true);
    try {
      const res = await sendMessage('resumeNativeSync', undefined);
      flash([res.summary, ...res.errors].filter(Boolean).join(' · '));
    } finally {
      setBackfilling(false);
    }
  };

  const handleCheckAlive = async () => {
    const targets = bookmarks.slice(0, 20).map((b) => b.id);
    if (targets.length === 0) return;
    setCheckingAlive(true);
    try {
      const res = await sendMessage('checkAliveStatuses', { bookmarkIds: targets });
      const deletedCount = Object.values(res.results).filter((s) => s === 'deleted').length;
      const forbiddenCount = Object.values(res.results).filter((s) => s === 'forbidden').length;
      flash(
        `已完成低频巡检 ${res.checked} 条：404 已删 ${deletedCount} 条，无权限 ${forbiddenCount} 条`,
      );
    } finally {
      setCheckingAlive(false);
    }
  };

  const handleExportJson = async (includeSnapshots: boolean) => {
    const payload = await buildSanitizedBackupPayload({
      settings,
      includeSnapshots,
      includeTrashed: false,
      includeLocalRecovery: includeSnapshots,
    });
    const filename = `dokeep-backup-${new Date().toISOString().slice(0, 10)}.json`;
    triggerDownload(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    flash('已导出脱敏 JSON 备份（所有 API Key 与同步密钥均已自动剔除）');
  };

  const handleExportCsv = () => {
    const csv = exportBookmarksToCsv(bookmarks, folders);
    triggerDownload(
      `dokeep-${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      'text/csv;charset=utf-8',
    );
  };

  const handleExportObsidian = async () => {
    const md = await exportBookmarksToObsidianMarkdown(bookmarks, folders);
    triggerDownload(
      `dokeep-obsidian-${new Date().toISOString().slice(0, 10)}.md`,
      md,
      'text/markdown;charset=utf-8',
    );
  };

  const handleImportJsonFile = async (file: File) => {
    try {
      const text = await file.text();
      const payload = JSON.parse(text) as VaultBackupPayload;
      const res = await mergeBackupPayload(payload);
      const safetyNotice = formatMergeSafetyNotice(res);
      if (res.conflictCount > 0) {
        setRecentImportConflicts(res.conflictCount);
      } else {
        setRecentImportConflicts(null);
      }
      flash(
        `合并导入成功：收藏 ${res.importedBookmarks} 条，分类 ${res.importedFolders} 个，快照 ${res.importedSnapshots} 份${safetyNotice}`,
      );
    } catch (err) {
      flash(`备份解析失败：${(err as Error).message}`);
    }
  };

  const handleTestSyncConnection = async (
    draft: AppSettings['sync'],
  ): Promise<CloudSyncTestResult> => {
    setTestingSync(true);
    setSyncTestResult(null);
    try {
      const targetUrl =
        draft.provider === 'webdav'
          ? draft.webdavUrl
          : draft.provider === 'gist'
            ? 'https://api.github.com'
            : '';
      const perm = targetUrl ? await ensureHostPermissionForUrl(targetUrl) : 'skipped';
      const res = await sendMessage('testSyncConnection', { sync: draft });
      const enriched: CloudSyncTestResult =
        !res.ok && perm === 'denied' && /failed to fetch|网络/i.test(res.message)
          ? {
              ...res,
              hint: res.hint ?? '未授予该域名访问权限，请允许浏览器权限弹窗后重试。',
            }
          : res;
      setSyncTestResult(enriched);
      flash(enriched.message);
      return enriched;
    } catch (err) {
      const failed: CloudSyncTestResult = {
        ok: false,
        message: `连接测试失败：${(err as Error).message || '未知异常'}`,
      };
      setSyncTestResult(failed);
      flash(failed.message);
      return failed;
    } finally {
      setTestingSync(false);
    }
  };

  const handleDiscoverGists = async (token: string): Promise<CloudSyncDiscoveredGist[]> => {
    await ensureHostPermissionForUrl('https://api.github.com');
    const res = await sendMessage('discoverGistSyncTargets', { token });
    if (!res.ok) {
      throw new Error(res.error || '自动查找已有 Gist 失败');
    }
    return res.gists.map((item) => ({
      id: item.id,
      description: item.description,
      updatedAt: item.updatedAt,
      filename: item.filename,
    }));
  };

  const handleRunSync = async (direction: 'push' | 'pull' | 'merge') => {
    setSyncing(true);
    setActiveSyncAction(direction);
    try {
      if (isSyncDirty) {
        const ok = await handleSaveSyncSection();
        if (!ok) return;
      } else {
        const targetUrl =
          settings.sync.provider === 'webdav'
            ? settings.sync.webdavUrl
            : settings.sync.provider === 'gist'
              ? 'https://api.github.com'
              : '';
        if (targetUrl) {
          await ensureHostPermissionForUrl(targetUrl);
        }
      }
      const res = await sendMessage('runSync', { direction });
      flash(res.message);
    } finally {
      setSyncing(false);
      setActiveSyncAction(null);
    }
  };

  const handleUpdateReaderPref = (patch: Partial<ReaderPrefs>, msg?: string) => {
    void applyImmediatePatch({ reader: patch }, msg);
  };

  const settingsTabs: Array<{
    key: SettingsTabKey;
    label: string;
    icon: typeof Sparkles;
    dirty?: boolean;
    badge?: number;
  }> = [
    { key: 'general', label: '通用设置', icon: SlidersHorizontal },
    { key: 'reading', label: '阅读与收藏', icon: BookOpenText },
    { key: 'llm', label: 'AI 助手', icon: Sparkles, dirty: isLlmDirty },
    { key: 'import', label: '原站同步', icon: Activity },
    { key: 'rules', label: '自动整理规则', icon: Filter },
    {
      key: 'sync',
      label: '数据与备份',
      icon: HardDrive,
      dirty: isSyncDirty,
      badge: openConflictCount,
    },
    { key: 'help', label: '帮助与关于', icon: HelpCircle },
  ];

  const manageTabs: Array<{
    key: SettingsTabKey;
    label: string;
    icon: typeof Sparkles;
    badge?: number;
  }> = [
    { key: 'review', label: 'AI 审核台', icon: ShieldCheck, badge: reviewItems.length },
    { key: 'folders', label: '分类管理', icon: FolderCog },
    { key: 'tags', label: '标签管理', icon: Tag },
  ];

  const isModal = mode === 'modal';
  const appVersion = (() => {
    try {
      const manifest = (
        globalThis as unknown as {
          chrome?: { runtime?: { getManifest?: () => { version?: string } } };
        }
      ).chrome?.runtime?.getManifest?.();
      return manifest?.version ?? '1.10.1';
    } catch {
      return '1.10.1';
    }
  })();

  const isSettingsFormTab =
    activeTab === 'general' ||
    activeTab === 'reading' ||
    activeTab === 'llm' ||
    activeTab === 'rules' ||
    activeTab === 'import' ||
    activeTab === 'sync';

  const currentTabTitle =
    [...settingsTabs, ...manageTabs].find((t) => t.key === activeTab)?.label ?? '设置中心';

  const isReaderDefault =
    settings.reader.fontFamily === DEFAULT_READER_PREFS.fontFamily &&
    settings.reader.fontSize === DEFAULT_READER_PREFS.fontSize &&
    settings.reader.lineHeight === DEFAULT_READER_PREFS.lineHeight &&
    settings.reader.paragraphGap === DEFAULT_READER_PREFS.paragraphGap &&
    settings.reader.paragraphIndent === DEFAULT_READER_PREFS.paragraphIndent &&
    settings.reader.contentWidth === DEFAULT_READER_PREFS.contentWidth &&
    settings.reader.readingTheme === DEFAULT_READER_PREFS.readingTheme &&
    settings.reader.expandAiSummary === DEFAULT_READER_PREFS.expandAiSummary &&
    settings.reader.autoShowOutline === DEFAULT_READER_PREFS.autoShowOutline &&
    settings.reader.rememberReadingPosition === DEFAULT_READER_PREFS.rememberReadingPosition;

  const readerPreviewSurfaceClass = cn(
    getReaderThemeClass(effectiveReaderTheme),
    'bg-[var(--bg-surface)] text-[var(--text-body)] border-[var(--border-subtle)]',
  );

  const renderNavButton = (tab: {
    key: SettingsTabKey;
    label: string;
    icon: typeof Sparkles;
    badge?: number;
    dirty?: boolean;
  }) => {
    const Icon = tab.icon;
    const active = activeTab === tab.key;
    return (
      <button
        key={tab.key}
        type="button"
        data-testid={`tab-${tab.key}`}
        aria-current={active ? 'page' : undefined}
        onClick={() => handleRequestTabChange(tab.key)}
        className={cn(
          'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors duration-120 ease-out cursor-pointer',
          active
            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{tab.label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {tab.dirty && (
            <span
              data-testid={`tab-dirty-${tab.key}`}
              title="有未保存修改"
              className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
            />
          )}
          {tab.badge ? (
            <span
              data-testid={`tab-badge-${tab.key}`}
              className="shrink-0 rounded-full bg-[var(--warning-soft)] px-1.5 py-0.2 text-[10px] font-bold tabular-nums text-[var(--warning-text)]"
            >
              {tab.badge}
            </span>
          ) : null}
        </span>
      </button>
    );
  };

  return (
    <div
      className={cn(
        'flex flex-col text-[var(--text-primary)]',
        isModal ? 'h-full min-h-0 bg-[var(--bg-canvas)]' : 'min-h-screen bg-[var(--bg-canvas)]',
      )}
    >
      {/* 顶栏 */}
      <header
        className={cn(
          'shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)]',
          isModal ? 'px-5 py-3.5' : 'px-5 py-4 sm:px-6',
        )}
      >
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-3',
            !isModal && 'mx-auto max-w-[1070px]',
          )}
        >
          <div className="flex min-w-0 items-center gap-3">
            <VaultLogo className={isModal ? 'h-8 w-8 shrink-0' : 'h-9 w-9 shrink-0'} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className={cn('font-bold tracking-tight', isModal ? 'text-base' : 'text-lg')}>
                  DoKeep 设置中心
                </h1>
                <Badge tone="neutral">v{appVersion}</Badge>
                {hasAnyDirty && (
                  <Badge tone="amber" data-testid="settings-unsaved-badge">
                    有未保存修改
                  </Badge>
                )}
              </div>
              <p className="truncate text-xs text-[var(--text-muted)]">
                本地优先 · 离线精读与隐私保护
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {!isModal && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => void sendMessage('openFullPage', undefined)}
              >
                <BookOpen className="h-3.5 w-3.5" />
                打开独立阅读库
              </Button>
            )}
            <Badge tone="teal">收藏 {stats.bookmarkCount}</Badge>
            <Badge tone="neutral">
              快照 {stats.snapshotCount} ({formatBytes(stats.snapshotCompressedBytes)})
            </Badge>
            {stats.pendingAiCount > 0 && (
              <Badge tone="indigo">AI 排队中 {stats.pendingAiCount}</Badge>
            )}
            {isModal && onClose && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="关闭设置弹窗"
                onClick={handleRequestClose}
                className="ml-0.5"
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* 窄屏下拉导航 (<768px) */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-4 py-2.5 md:hidden">
        <div className="flex items-center gap-2">
          <label htmlFor="settings-mobile-nav-select" className="sr-only">
            切换设置页面
          </label>
          <select
            id="settings-mobile-nav-select"
            data-testid="settings-mobile-nav"
            value={activeTab}
            onChange={(e) => handleRequestTabChange(e.target.value as SettingsTabKey)}
            className={SELECT_CLASS}
          >
            <optgroup label="偏好设置（7 页）">
              {settingsTabs.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                  {t.badge ? ` (${t.badge})` : ''}
                  {t.dirty ? '（未保存）' : ''}
                </option>
              ))}
            </optgroup>
            <optgroup label="内容管理（快捷）">
              {manageTabs.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                  {t.badge ? ` (${t.badge})` : ''}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
      </div>

      {/* 主体两栏结构：左导航 218px + 右滚动区 */}
      <div className={cn('flex min-h-0 flex-1', !isModal && 'mx-auto w-full max-w-[1070px]')}>
        <aside
          aria-label="设置分类导航"
          className="hidden w-[218px] shrink-0 flex-col overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-4 md:flex"
        >
          <div className="px-2 pb-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
            偏好设置
          </div>
          <nav className="space-y-0.5">{settingsTabs.map(renderNavButton)}</nav>

          <div className="mt-5 px-2 pb-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
            内容管理
          </div>
          <nav className="space-y-0.5">{manageTabs.map(renderNavButton)}</nav>

          <div className="mt-auto pt-4">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
              <div className="font-medium text-[var(--text-secondary)]">本地隐私提示</div>
              <div className="mt-0.5">偏好与密钥仅保存在本机浏览器，修改后互不影响。</div>
            </div>
          </div>
        </aside>

        {/* 右侧独立滚动区 */}
        <div
          ref={scrollContainerRef}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5"
        >
          {/* 未保存退出 / 切页拦截条 */}
          {pendingAction && (
            <div
              data-testid="settings-dirty-guard"
              role="alertdialog"
              aria-label="未保存修改确认"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-[var(--text-primary)]"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                <span>
                  当前「
                  {[isLlmDirty && 'AI 助手', isSyncDirty && '数据与备份（云同步）']
                    .filter(Boolean)
                    .join('、')}
                  」有尚未保存的修改。是否先保存再
                  {pendingAction.type === 'close' ? '关闭弹窗' : '切换页面'}？
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  data-testid="dirty-guard-save-btn"
                  variant="primary"
                  size="xs"
                  disabled={savingSection !== null}
                  onClick={() => void handleSaveDirtyAndProceed()}
                >
                  {pendingAction.type === 'close' ? '保存并关闭' : '保存并继续'}
                </Button>
                <Button
                  data-testid="dirty-guard-discard-btn"
                  variant="danger"
                  size="xs"
                  onClick={handleDiscardAndProceed}
                >
                  放弃修改
                </Button>
                <Button
                  data-testid="dirty-guard-cancel-btn"
                  variant="outline"
                  size="xs"
                  onClick={() => setPendingAction(null)}
                >
                  取消
                </Button>
              </div>
            </div>
          )}

          {/* 错误与重试提示 */}
          {errorState && (
            <div
              data-testid="settings-error-banner"
              role="alert"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-[var(--danger-text)]"
            >
              <span className="min-w-0 flex-1">{errorState.message}</span>
              <div className="flex shrink-0 items-center gap-2">
                {errorState.retry && (
                  <Button
                    data-testid="settings-retry-btn"
                    variant="outline"
                    size="xs"
                    disabled={savingSection !== null}
                    onClick={() => void errorState.retry?.()}
                  >
                    <RefreshCw className="h-3 w-3" />
                    重试保存
                  </Button>
                )}
                <Button variant="ghost" size="xs" onClick={() => setErrorState(null)}>
                  忽略
                </Button>
              </div>
            </div>
          )}

          {/* 成功/提醒消息 */}
          {notice && (
            <div
              data-testid="options-notice"
              role="status"
              className="mb-4 rounded-xl border border-teal-500/30 bg-[var(--accent-soft)] px-4 py-2.5 text-xs font-medium text-[var(--accent-text)]"
            >
              {notice}
            </div>
          )}

          <div className="mb-3 flex items-center justify-between gap-2 md:hidden">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">{currentTabTitle}</h2>
          </div>

          {!settingsLoaded && isSettingsFormTab ? (
            settingsLoadError ? (
              <div
                data-testid="settings-load-error"
                role="alert"
                className="flex flex-col items-start gap-3 rounded-xl border border-rose-500/35 bg-[var(--danger-soft)] p-5 text-xs text-[var(--danger-text)]"
              >
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>无法读取本地设置</span>
                </div>
                <p className="leading-relaxed text-[var(--text-secondary)]">
                  {settingsLoadError}。为避免覆盖您原有配置，当前不会加载默认值或写入存储。
                </p>
                <Button
                  data-testid="settings-reload-btn"
                  variant="outline"
                  size="sm"
                  onClick={retryLoadSettings}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重新加载
                </Button>
              </div>
            ) : (
              <SettingsLoadingSkeleton />
            )
          ) : (
            <>
              {/* 页面 1: 通用设置 */}
              {activeTab === 'general' && (
                <section data-testid="settings-page-general" className="space-y-3.5">
                  <SettingsCard
                    compact
                    title="外观与主题"
                    description="分别自选白天与夜间色板；左下角按钮可在两套预设间直接切换。"
                    headerExtra={
                      <fieldset
                        aria-label="当前外观模式"
                        className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
                      >
                        {(
                          [
                            {
                              value: 'system',
                              label: '跟随系统',
                              desc: '自动跟随系统日/夜外观切换',
                              icon: Monitor,
                            },
                            {
                              value: 'day',
                              label: '白天模式',
                              desc: '固定使用下方自选白天色板',
                              icon: Sun,
                            },
                            {
                              value: 'night',
                              label: '夜间模式',
                              desc: '固定使用下方自选夜间色板',
                              icon: Moon,
                            },
                          ] as const
                        ).map((opt) => {
                          const Icon = opt.icon;
                          const isDayMode = isDayAppTheme(settings.theme);
                          const isNightMode = isNightAppTheme(settings.theme);
                          const active =
                            opt.value === 'system'
                              ? settings.theme === 'system'
                              : opt.value === 'day'
                                ? isDayMode
                                : isNightMode;
                          const nextTheme =
                            opt.value === 'system'
                              ? 'system'
                              : opt.value === 'day'
                                ? settings.dayTheme
                                : settings.nightTheme;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              aria-pressed={active}
                              title={opt.desc}
                              data-testid={`setting-theme-mode-${opt.value}`}
                              onClick={() =>
                                void applyImmediatePatch(
                                  { theme: nextTheme },
                                  `已切换为${opt.label}`,
                                )
                              }
                              className={cn(
                                'inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer',
                                active
                                  ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-2xs ring-1 ring-[var(--accent)]/40'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </fieldset>
                    }
                  >
                    <div className="space-y-3">
                      <div>
                        <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                          <span className="inline-flex items-center gap-1 font-medium">
                            <Sun className="h-3 w-3 opacity-80" aria-hidden="true" />
                            白天主题
                          </span>
                          <span>
                            已选：
                            <strong className="font-medium text-[var(--text-secondary)]">
                              {getThemeDisplayName(settings.dayTheme)}
                            </strong>
                          </span>
                        </div>
                        <fieldset
                          aria-label="白天主题"
                          className="grid grid-cols-2 gap-2 border-0 p-0 sm:grid-cols-4"
                        >
                          {DAY_THEME_SWATCHES.map((opt) => {
                            const active = settings.dayTheme === opt.value;
                            const isCurrentlyDay = isDayAppTheme(settings.theme);
                            return (
                              <ThemeSwatchCard
                                key={opt.value}
                                swatch={opt}
                                active={active}
                                testId={`setting-day-theme-${opt.value}`}
                                onSelect={() =>
                                  void applyImmediatePatch(
                                    isCurrentlyDay
                                      ? { dayTheme: opt.value, theme: opt.value }
                                      : { dayTheme: opt.value },
                                    `已设白天主题为：${opt.label}`,
                                  )
                                }
                              />
                            );
                          })}
                        </fieldset>
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                          <span className="inline-flex items-center gap-1 font-medium">
                            <Moon className="h-3 w-3 opacity-80" aria-hidden="true" />
                            夜间主题
                          </span>
                          <span>
                            已选：
                            <strong className="font-medium text-[var(--text-secondary)]">
                              {getThemeDisplayName(settings.nightTheme)}
                            </strong>
                          </span>
                        </div>
                        <fieldset
                          aria-label="夜间主题"
                          className="grid grid-cols-2 gap-2 border-0 p-0 sm:grid-cols-4"
                        >
                          {NIGHT_THEME_SWATCHES.map((opt) => {
                            const active = settings.nightTheme === opt.value;
                            const isCurrentlyNight = isNightAppTheme(settings.theme);
                            return (
                              <ThemeSwatchCard
                                key={opt.value}
                                swatch={opt}
                                active={active}
                                testId={`setting-night-theme-${opt.value}`}
                                onSelect={() =>
                                  void applyImmediatePatch(
                                    isCurrentlyNight
                                      ? { nightTheme: opt.value, theme: opt.value }
                                      : { nightTheme: opt.value },
                                    `已设夜间主题为：${opt.label}`,
                                  )
                                }
                              />
                            );
                          })}

                          {/* 第 8 格：当前生效色板微提示，平衡 2×4 视觉栅格 */}
                          <div
                            data-testid="setting-active-theme-summary"
                            className="flex flex-col justify-between rounded-[10px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-2"
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                              <span>当前生效</span>
                              <span className="rounded bg-[var(--bg-muted)] px-1 py-[0.5px] text-[9.5px] font-medium text-[var(--text-secondary)]">
                                {settings.theme === 'system'
                                  ? '跟随系统'
                                  : isDayAppTheme(settings.theme)
                                    ? '白天'
                                    : '夜间'}
                              </span>
                            </div>
                            <div className="my-1 flex items-center gap-1.5">
                              <ThemeSwatchPill theme={effectiveAppTheme} size="md" />
                              <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                {getThemeDisplayName(effectiveAppTheme)}
                              </span>
                            </div>
                            <div
                              title="左下角日/夜快捷按钮将在已选白天与夜间主题之间往返"
                              className="truncate text-[10px] leading-[12px] text-[var(--text-muted)]"
                            >
                              日 {getThemeDisplayName(settings.dayTheme)} · 夜{' '}
                              {getThemeDisplayName(settings.nightTheme)}
                            </div>
                          </div>
                        </fieldset>
                      </div>
                    </div>
                  </SettingsCard>

                  <SettingsCard
                    compact
                    title="界面与浏览行为"
                    description="调整扩展在 Linux.do 论坛页面中的快捷入口以及收藏库的默认聚合方式。"
                  >
                    <div className="space-y-2">
                      <SettingsToggleRow
                        testId="setting-show-sidebar-nav"
                        title="在 Linux.do 左侧导航栏显示 DoKeep 快捷入口"
                        description="位于原站「我的消息」下方，点击直接打开独立收藏库；关闭后已打开的论坛标签页将实时移除。"
                        checked={settings.showSidebarNavEntry !== false}
                        onChange={(checked) =>
                          void applyImmediatePatch(
                            { showSidebarNavEntry: checked },
                            checked ? '已开启论坛左侧导航入口' : '已隐藏论坛左侧导航入口',
                          )
                        }
                      />
                      <SettingsToggleRow
                        testId="setting-group-by-topic"
                        title="列表默认按原帖聚合多楼层"
                        description="将同一帖子下收藏的多个楼层合并展示为一张卡片，在阅读区连续精读；关闭则按单楼平铺。"
                        checked={settings.groupByTopic !== false}
                        onChange={(checked) =>
                          void applyImmediatePatch(
                            { groupByTopic: checked },
                            checked ? '已切换为按原帖聚合' : '已切换为按单楼平铺',
                          )
                        }
                      />
                    </div>
                  </SettingsCard>

                  <SettingsCard
                    compact
                    title="站点权限边界（只读）"
                    description="DoKeep 仅在以下允许域名注入收藏按钮与导航入口；自定义中转 API 域名仅在测试或保存时按需申请可选权限。"
                  >
                    <div className="flex flex-wrap gap-1.5">
                      {settings.allowedDomains.map((domain) => (
                        <Badge key={domain} tone="neutral">
                          {domain}
                        </Badge>
                      ))}
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-xs text-[var(--text-muted)]">
                      <span>
                        快捷键支持 Alt+Shift+L（侧栏）、Alt+Shift+V（大屏）、Alt+K（命令搜索）等。
                      </span>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => handleRequestTabChange('help')}
                      >
                        查看全部快捷键
                      </Button>
                    </div>
                  </SettingsCard>
                </section>
              )}

              {/* 页面 2: 阅读与收藏 */}
              {activeTab === 'reading' && (
                <section data-testid="settings-page-reading" className="space-y-3.5">
                  <SettingsCard
                    compact
                    title="收藏与快照行为"
                    description="控制收藏时离线快照保存、阅读图片加载策略与自动已读触发方式。"
                  >
                    <div className="space-y-2">
                      <SettingsToggleRow
                        testId="setting-auto-capture-snapshot"
                        title="收藏时自动保存 gzip 离线 Markdown 快照"
                        description="压缩保存帖子正文，原帖失效或无权限后仍可离线完整阅读。"
                        checked={settings.autoCaptureSnapshot}
                        onChange={(checked) =>
                          void applyImmediatePatch(
                            { autoCaptureSnapshot: checked },
                            checked ? '已开启自动抓取离线快照' : '已关闭自动抓取离线快照',
                          )
                        }
                      />
                      <SettingsToggleRow
                        testId="setting-show-snapshot-images"
                        title="阅读快照时自动渲染在线图片（显图模式）"
                        description="开启时正常加载并渲染帖子图片；关闭即切换为「无图极速模式」，不再发起远程图片请求。与阅读栏「更多」菜单共用同一设置。"
                        checked={settings.showSnapshotImages}
                        onChange={(checked) =>
                          void applyImmediatePatch(
                            { showSnapshotImages: checked },
                            checked ? '已切换为显图模式' : '已切换为无图极速模式',
                          )
                        }
                      />
                      <SettingsToggleRow
                        testId="setting-auto-mark-read"
                        title="精读停留 3 秒或打开原帖时自动标为已读"
                        description="仅在阅读区实际可见且页面处于前台时计时；在「未读待看」视图中保留防跳动稳定焦点。"
                        checked={settings.autoMarkReadOnOpen}
                        onChange={(checked) =>
                          void applyImmediatePatch(
                            { autoMarkReadOnOpen: checked },
                            checked ? '已开启自动已读标记' : '已关闭自动已读标记',
                          )
                        }
                      />
                    </div>
                  </SettingsCard>

                  <div data-testid="settings-media-archive-card">
                    <SettingsCard
                      title="离线图片分级留档"
                      description="按需将易挂图床或重要教程配图本地留档（SHA-256 去重、WebP 智能压缩）。"
                    >
                      <div className="space-y-3 text-xs">
                        <div className="space-y-1.5">
                          <div className="font-medium text-[var(--text-secondary)]">
                            自动留档策略
                          </div>
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {(
                              [
                                { value: 'off', label: '仅手动留存（默认）' },
                                { value: 'starred', label: '加星标时自动留图（推荐）' },
                                { value: 'folders', label: '指定分类自动留图' },
                                { value: 'starred-and-folders', label: '星标 + 指定分类' },
                              ] as Array<{ value: MediaAutoArchiveMode; label: string }>
                            ).map((opt) => {
                              const active = settings.media.autoMode === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  data-testid={`media-auto-mode-${opt.value}`}
                                  onClick={() =>
                                    void applyImmediatePatch(
                                      { media: { autoMode: opt.value } },
                                      `自动留档策略已切换为：${opt.label}`,
                                    )
                                  }
                                  className={cn(
                                    'cursor-pointer rounded-lg border px-3 py-2 text-left font-medium transition',
                                    active
                                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                                  )}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {(settings.media.autoMode === 'folders' ||
                          settings.media.autoMode === 'starred-and-folders') && (
                          <div className="space-y-1.5">
                            <div className="font-medium text-[var(--text-secondary)]">
                              自动留图目标分类
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {folders.map((folder) => {
                                const selected = settings.media.autoFolderIds.includes(folder.id);
                                return (
                                  <button
                                    key={folder.id}
                                    type="button"
                                    data-testid={`media-auto-folder-${folder.id}`}
                                    onClick={() => {
                                      const nextIds = selected
                                        ? settings.media.autoFolderIds.filter(
                                            (id) => id !== folder.id,
                                          )
                                        : [...settings.media.autoFolderIds, folder.id];
                                      void applyImmediatePatch(
                                        { media: { autoFolderIds: nextIds } },
                                        selected
                                          ? `已取消「${folder.name}」自动留图`
                                          : `已启用「${folder.name}」自动留图`,
                                      );
                                    }}
                                    className={cn(
                                      'cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                                      selected
                                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]',
                                    )}
                                  >
                                    {folder.name}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <label className="space-y-1">
                            <span className="font-medium text-[var(--text-secondary)]">
                              压缩画质预设
                            </span>
                            <select
                              data-testid="media-quality-preset-select"
                              value={settings.media.qualityPreset}
                              onChange={(e) =>
                                void applyImmediatePatch(
                                  {
                                    media: {
                                      qualityPreset: e.target.value as MediaQualityPreset,
                                    },
                                  },
                                  '已更新离线图片压缩画质预设',
                                )
                              }
                              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                            >
                              <option value="compact">省空间（1280px）</option>
                              <option value="balanced">均衡推荐（1600px）</option>
                              <option value="high">高清晰（2048px）</option>
                            </select>
                          </label>

                          <label className="space-y-1">
                            <span className="font-medium text-[var(--text-secondary)]">
                              本地配额软上限
                            </span>
                            <select
                              data-testid="media-soft-quota-select"
                              value={String(settings.media.softQuotaMb)}
                              onChange={(e) =>
                                void applyImmediatePatch(
                                  {
                                    media: {
                                      softQuotaMb: Number(e.target.value),
                                    },
                                  },
                                  '已更新离线图片配额软上限',
                                )
                              }
                              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                            >
                              <option value="100">100 MB</option>
                              <option value="200">200 MB（默认）</option>
                              <option value="500">500 MB</option>
                              <option value="1024">1 GB</option>
                            </select>
                          </label>
                        </div>

                        <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                          仅影响自动留档；手动单图留存始终可用。相同图片自动 SHA-256
                          去重，绝不重复占用空间。
                        </p>
                      </div>
                    </SettingsCard>
                  </div>

                  <SettingsCard
                    title="阅读排版偏好"
                    description="优先使用本地系统字体，修改后自动保存并与阅读栏 Aa 菜单同步。"
                    headerExtra={
                      !isReaderDefault ? (
                        <Button
                          data-testid="settings-reader-reset-btn"
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            handleUpdateReaderPref(
                              { ...DEFAULT_READER_PREFS },
                              '已恢复默认阅读排版参数',
                            )
                          }
                        >
                          <RotateCcw className="h-3 w-3" />
                          恢复默认
                        </Button>
                      ) : (
                        <Badge tone="neutral">默认预设</Badge>
                      )
                    }
                  >
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_272px]">
                      <div className="space-y-3 text-xs">
                        <div>
                          <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                            正文字体
                          </div>
                          <div className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-control)] p-1">
                            {READER_FONT_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                data-testid={`setting-reader-font-${opt.value}`}
                                aria-pressed={settings.reader.fontFamily === opt.value}
                                onClick={() => handleUpdateReaderPref({ fontFamily: opt.value })}
                                className={cn(
                                  'rounded-md px-2 py-1.5 font-medium transition-colors cursor-pointer',
                                  settings.reader.fontFamily === opt.value
                                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]',
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                              <span>正文字号</span>
                              <span className="tabular-nums">{settings.reader.fontSize} px</span>
                            </div>
                            <div className="grid grid-cols-4 gap-1 rounded-lg bg-[var(--bg-control)] p-1">
                              {READER_SIZE_OPTIONS.map((size) => (
                                <button
                                  key={size}
                                  type="button"
                                  data-testid={`setting-reader-size-${size}`}
                                  aria-pressed={settings.reader.fontSize === size}
                                  onClick={() => handleUpdateReaderPref({ fontSize: size })}
                                  className={cn(
                                    'rounded-md px-1.5 py-1.5 font-medium tabular-nums transition-colors cursor-pointer',
                                    settings.reader.fontSize === size
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]',
                                  )}
                                >
                                  {size}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                              <span>行间距</span>
                              <span className="tabular-nums">{settings.reader.lineHeight}</span>
                            </div>
                            <div className="grid grid-cols-4 gap-1 rounded-lg bg-[var(--bg-control)] p-1">
                              {READER_LINE_HEIGHT_OPTIONS.map((opt) => (
                                <button
                                  key={opt.value}
                                  type="button"
                                  data-testid={`setting-reader-lh-${String(opt.value).replace('.', '_')}`}
                                  aria-pressed={settings.reader.lineHeight === opt.value}
                                  onClick={() => handleUpdateReaderPref({ lineHeight: opt.value })}
                                  className={cn(
                                    'rounded-md px-1 py-1.5 font-medium transition-colors cursor-pointer',
                                    settings.reader.lineHeight === opt.value
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]',
                                  )}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                              <span>段间距</span>
                              <span className="tabular-nums">
                                {settings.reader.paragraphGap} px
                              </span>
                            </div>
                            <div className="grid grid-cols-4 gap-1 rounded-lg bg-[var(--bg-control)] p-1">
                              {READER_PARA_GAP_OPTIONS.map((opt) => (
                                <button
                                  key={opt.value}
                                  type="button"
                                  data-testid={`setting-reader-gap-${opt.value}`}
                                  aria-pressed={settings.reader.paragraphGap === opt.value}
                                  onClick={() =>
                                    handleUpdateReaderPref({ paragraphGap: opt.value })
                                  }
                                  className={cn(
                                    'rounded-md px-1 py-1.5 font-medium transition-colors cursor-pointer',
                                    settings.reader.paragraphGap === opt.value
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]',
                                  )}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                              正文净宽（px）
                            </div>
                            <div className="grid grid-cols-5 gap-1 rounded-lg bg-[var(--bg-control)] p-1">
                              {READER_WIDTH_OPTIONS.map((opt) => (
                                <button
                                  key={String(opt.value)}
                                  type="button"
                                  data-testid={`setting-reader-width-${opt.value}`}
                                  aria-pressed={settings.reader.contentWidth === opt.value}
                                  onClick={() =>
                                    handleUpdateReaderPref({ contentWidth: opt.value })
                                  }
                                  className={cn(
                                    'rounded-md px-1 py-1.5 font-medium transition-colors cursor-pointer',
                                    settings.reader.contentWidth === opt.value
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]',
                                  )}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div>
                          <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                            阅读区主题（独立于「通用设置」中的应用主题）
                          </div>
                          {settings.reader.readingTheme === 'follow' && (
                            <div
                              data-testid="setting-reader-theme-follow-hint"
                              className="mb-1.5 flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]"
                            >
                              <ThemeSwatchPill theme={effectiveReaderTheme} />
                              <span>
                                当前沿用「跟随应用」模式（当前生效：
                                {getThemeDisplayName(effectiveReaderTheme)}
                                ），点击下方任一主题可固定。
                              </span>
                            </div>
                          )}
                          <div className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--bg-control)] p-1 sm:grid-cols-4">
                            {READER_THEME_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                data-testid={`setting-reader-theme-${opt.value}`}
                                aria-pressed={settings.reader.readingTheme === opt.value}
                                title={opt.description}
                                onClick={() => handleUpdateReaderPref({ readingTheme: opt.value })}
                                className={cn(
                                  'flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 font-medium transition-colors cursor-pointer',
                                  settings.reader.readingTheme === opt.value
                                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] ring-1 ring-[var(--accent)]/35'
                                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                                )}
                              >
                                <ThemeSwatchPill theme={opt.value} />
                                <span>{opt.label}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                        <ReaderParagraphIndentControl
                          value={settings.reader.paragraphIndent}
                          onChange={(paragraphIndent) =>
                            handleUpdateReaderPref({ paragraphIndent })
                          }
                        />
                      </div>

                      {/* 实时排版预览（贴近真实精读阅读器质感） */}
                      <div
                        data-testid="settings-reader-preview"
                        data-reader-indent={settings.reader.paragraphIndent}
                        className={cn(
                          'flex flex-col justify-between overflow-hidden rounded-xl border transition-colors',
                          readerPreviewSurfaceClass,
                        )}
                        style={{
                          fontFamily: resolveReaderFontFamily(settings.reader.fontFamily),
                        }}
                      >
                        <div>
                          {/* 仿真精读顶栏条 */}
                          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2 font-sans text-[10.5px] text-[var(--text-muted)]">
                            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                              <ThemeSwatchPill theme={effectiveReaderTheme} />
                              <span className="truncate">
                                {getThemeDisplayName(effectiveReaderTheme)}
                              </span>
                            </span>
                            <span className="shrink-0 tabular-nums opacity-85">
                              {settings.reader.fontSize}px · {settings.reader.lineHeight}
                            </span>
                          </div>

                          <div className="dokeep-prose px-3.5 py-3">
                            <div className="text-[10.5px] font-sans font-medium text-[var(--accent-text)]">
                              实时排版预览
                            </div>
                            <div
                              className="mt-1 font-semibold text-[var(--text-primary)]"
                              style={{
                                fontSize: `${Math.min(20, settings.reader.fontSize + 1)}px`,
                              }}
                            >
                              离线快照精读样例
                            </div>
                            <p
                              data-md-indent="short"
                              style={{
                                fontSize: `${settings.reader.fontSize}px`,
                                lineHeight: settings.reader.lineHeight,
                                marginTop: `${settings.reader.paragraphGap}px`,
                              }}
                            >
                              以下展示短导语与单换行多段长文效果：
                            </p>
                            <p
                              style={{
                                fontSize: `${settings.reader.fontSize}px`,
                                lineHeight: settings.reader.lineHeight,
                                marginTop: `${settings.reader.paragraphGap}px`,
                              }}
                            >
                              <span className="dokeep-para-line" data-md-indent="long">
                                阅读长篇快照时，首行缩进能帮你迅速看清每一段正文从哪里开始，即使只有四十多字的中文段落也会自动生效。
                              </span>
                              <span className="dokeep-para-line" data-md-indent="long">
                                论坛帖子常见的单回车软换行同样按段独立缩进，搭配字号、行距与版心宽度，让长时间离线精读更轻松从容。
                              </span>
                            </p>
                            <p
                              data-md-indent="short"
                              style={{
                                fontSize: `${settings.reader.fontSize}px`,
                                lineHeight: settings.reader.lineHeight,
                                marginTop: `${settings.reader.paragraphGap}px`,
                              }}
                            >
                              版心宽度上限：
                              {settings.reader.contentWidth === 'full'
                                ? '自适应'
                                : `${settings.reader.contentWidth} px`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-3.5 py-2 font-sans text-[10px] text-[var(--text-muted)]">
                          <span>与阅读栏 Aa 面板共用配置</span>
                          <span className="tabular-nums">
                            段距 {settings.reader.paragraphGap}px
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-3.5 space-y-2 border-t border-[var(--border-subtle)] pt-3.5">
                      <SettingsToggleRow
                        testId="setting-reader-expand-summary"
                        title="默认展开 AI 摘要卡片"
                        checked={settings.reader.expandAiSummary}
                        onChange={(checked) => handleUpdateReaderPref({ expandAiSummary: checked })}
                      />
                      <SettingsToggleRow
                        testId="setting-reader-auto-outline"
                        title="宽屏长文自动显示右侧大纲"
                        description="仅当阅读区足够宽且标题达到门槛时常驻固定，避免挤压正文。"
                        checked={settings.reader.autoShowOutline}
                        onChange={(checked) => handleUpdateReaderPref({ autoShowOutline: checked })}
                      />
                      <SettingsToggleRow
                        testId="setting-reader-remember-position"
                        title="记住当前会话内各篇的阅读滚动位置"
                        checked={settings.reader.rememberReadingPosition}
                        onChange={(checked) =>
                          handleUpdateReaderPref({ rememberReadingPosition: checked })
                        }
                      />
                    </div>
                  </SettingsCard>
                </section>
              )}

              {/* 页面 3: AI 助手（含隐私保护防线） */}
              {activeTab === 'llm' && llmDraft && (
                <section data-testid="settings-page-llm" className="space-y-3.5">
                  <SettingsCard
                    title="OpenAI 兼容大模型接口"
                    description="支持 OpenAI、DeepSeek、Qwen、GLM、Gemini（兼容端点）、OpenRouter、中转站及本地 Ollama。密钥仅保存在本机，绝不随导出泄漏。"
                    badge={
                      isLlmDirty ? (
                        <Badge tone="amber">未保存</Badge>
                      ) : (
                        <Badge tone={isLlmConfigured(settings.llm) ? 'emerald' : 'neutral'}>
                          {isLlmConfigured(settings.llm) ? '已配置' : '未配置密钥'}
                        </Badge>
                      )
                    }
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">
                          服务商备注名称
                        </span>
                        <Input
                          data-testid="llm-provider-name"
                          value={llmDraft.llm.providerName}
                          onChange={(e) =>
                            setLlmDraft({
                              ...llmDraft,
                              llm: { ...llmDraft.llm, providerName: e.target.value },
                            })
                          }
                          placeholder="DeepSeek"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">
                          模型名称 (Model)
                        </span>
                        <Input
                          data-testid="llm-model"
                          value={llmDraft.llm.model}
                          onChange={(e) =>
                            setLlmDraft({
                              ...llmDraft,
                              llm: { ...llmDraft.llm, model: e.target.value },
                            })
                          }
                          placeholder="deepseek-flash / deepseek-chat / qwen2.5:7b"
                        />
                      </label>

                      <label className="space-y-1 text-xs sm:col-span-2">
                        <span className="font-medium text-[var(--text-secondary)]">Base URL</span>
                        <Input
                          data-testid="llm-base-url"
                          value={llmDraft.llm.baseUrl}
                          onChange={(e) =>
                            setLlmDraft({
                              ...llmDraft,
                              llm: { ...llmDraft.llm, baseUrl: e.target.value },
                            })
                          }
                          placeholder="https://api.deepseek.com"
                        />
                      </label>

                      <label className="space-y-1 text-xs sm:col-span-2">
                        <span className="font-medium text-[var(--text-secondary)]">
                          API Key（本地 Ollama 可留空）
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Input
                            data-testid="llm-api-key"
                            type={showApiKey ? 'text' : 'password'}
                            value={llmDraft.llm.apiKey}
                            onChange={(e) =>
                              setLlmDraft({
                                ...llmDraft,
                                llm: { ...llmDraft.llm, apiKey: e.target.value },
                              })
                            }
                            placeholder="sk-..."
                          />
                          <Button
                            variant="outline"
                            size="icon"
                            aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                            onClick={() => setShowApiKey((v) => !v)}
                          >
                            {showApiKey ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </div>
                      </label>
                    </div>

                    <div className="mt-3.5 border-t border-[var(--border-subtle)] pt-3.5">
                      <div className="mb-2.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                        推理与分类参数
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-[var(--text-secondary)]">
                            单帖正文最大输入字数（500~8000）
                          </span>
                          <Input
                            data-testid="llm-max-input-chars"
                            type="number"
                            min={500}
                            max={8000}
                            value={llmDraft.llm.maxInputChars}
                            onChange={(e) =>
                              setLlmDraft({
                                ...llmDraft,
                                llm: {
                                  ...llmDraft.llm,
                                  maxInputChars: Number(e.target.value),
                                },
                              })
                            }
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-[var(--text-secondary)]">
                            单次请求超时（秒，10~180）
                          </span>
                          <Input
                            data-testid="llm-timeout-seconds"
                            type="number"
                            min={10}
                            max={180}
                            value={Math.round((llmDraft.llm.timeoutMs || 45_000) / 1000)}
                            onChange={(e) => {
                              const sec = Number(e.target.value);
                              setLlmDraft({
                                ...llmDraft,
                                llm: {
                                  ...llmDraft.llm,
                                  timeoutMs: Number.isFinite(sec) ? sec * 1000 : 45_000,
                                },
                              });
                            }}
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-[var(--text-secondary)]">
                            采样温度 Temperature（0~2）
                          </span>
                          <Input
                            data-testid="llm-temperature"
                            type="number"
                            step={0.1}
                            min={0}
                            max={2}
                            value={llmDraft.llm.temperature}
                            onChange={(e) => {
                              const val = e.target.value === '' ? 0.2 : Number(e.target.value);
                              setLlmDraft({
                                ...llmDraft,
                                llm: { ...llmDraft.llm, temperature: val },
                              });
                            }}
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-[var(--text-secondary)]">
                            批量 AI 并发数（1~5，推荐 3）
                          </span>
                          <Input
                            data-testid="llm-concurrency"
                            type="number"
                            min={1}
                            max={5}
                            value={llmDraft.llm.concurrency ?? 3}
                            onChange={(e) =>
                              setLlmDraft({
                                ...llmDraft,
                                llm: {
                                  ...llmDraft.llm,
                                  concurrency: Number(e.target.value),
                                },
                              })
                            }
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-[var(--text-secondary)]">
                            自动落库置信度阈值 (0.1~1)
                          </span>
                          <Input
                            data-testid="llm-confidence-threshold"
                            type="number"
                            step={0.05}
                            min={0.1}
                            max={1}
                            value={llmDraft.llm.confidenceThreshold}
                            onChange={(e) => {
                              const val = e.target.value === '' ? 0.7 : Number(e.target.value);
                              setLlmDraft({
                                ...llmDraft,
                                llm: {
                                  ...llmDraft.llm,
                                  confidenceThreshold: val,
                                },
                              });
                            }}
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-[var(--text-secondary)]">
                            AI 标签生成策略
                          </span>
                          <select
                            data-testid="llm-tag-mode"
                            value={llmDraft.llm.aiTagMode}
                            onChange={(e) =>
                              setLlmDraft({
                                ...llmDraft,
                                llm: {
                                  ...llmDraft.llm,
                                  aiTagMode: e.target.value as AiTagMode,
                                },
                              })
                            }
                            className={SELECT_CLASS}
                          >
                            <option value="open">优先复用已有标签，允许适度补充（推荐）</option>
                            <option value="strict">严格仅从已有标签库中选择</option>
                          </select>
                        </label>
                      </div>
                    </div>

                    <div className="mt-3.5 space-y-2">
                      <SettingsToggleRow
                        testId="llm-disable-thinking"
                        title="关闭深度思考（推理模型推荐开启）"
                        description="对 DeepSeek / 推理模型显著降低延迟并节省 Token 消耗。"
                        checked={llmDraft.llm.disableThinking !== false}
                        onChange={(checked) =>
                          setLlmDraft({
                            ...llmDraft,
                            llm: { ...llmDraft.llm, disableThinking: checked },
                          })
                        }
                      />
                      <SettingsToggleRow
                        testId="setting-auto-classify-on-save"
                        title="收藏时自动异步触发 AI 分类"
                        description="仅对已配置密钥（或本机 Ollama）生效；未配置时保持待整理状态。"
                        checked={llmDraft.autoClassifyOnSave}
                        onChange={(checked) =>
                          setLlmDraft({ ...llmDraft, autoClassifyOnSave: checked })
                        }
                      />
                    </div>

                    <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3.5">
                      <Button
                        variant="primary"
                        disabled={savingSection === 'llm'}
                        onClick={() => void handleSaveLlmSection()}
                      >
                        {savingSection === 'llm' ? '保存中…' : '保存模型与隐私设置'}
                      </Button>
                      <Button
                        variant="outline"
                        disabled={testingLlm}
                        onClick={() => void handleTestLlm()}
                      >
                        {testingLlm ? '测试中…' : '测试连通性'}
                      </Button>
                      {isLlmDirty && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setLlmDraft(makeLlmDraft(settings));
                            setPrivacyCategoriesText(settings.privacy.privateCategories.join(', '));
                            setErrorState(null);
                          }}
                        >
                          还原未保存修改
                        </Button>
                      )}
                      <span className="text-[11px] text-[var(--text-muted)]">
                        测试仅检测当前填写的参数，不会自动保存。
                      </span>
                    </div>

                    {llmTestResult && (
                      <div
                        data-testid="llm-test-result"
                        className={cn(
                          'mt-3 rounded-xl border px-3 py-2 text-xs leading-relaxed',
                          llmTestResult.ok
                            ? 'border-emerald-500/30 bg-[var(--emerald-soft)] text-[var(--emerald-text)]'
                            : 'border-rose-500/30 bg-[var(--danger-soft)] text-[var(--danger-text)]',
                        )}
                      >
                        <div className="font-medium">{llmTestResult.message}</div>
                        {llmTestResult.endpoint && (
                          <div className="mt-0.5 break-all font-mono text-[11px] opacity-80">
                            请求端点：{llmTestResult.endpoint}
                          </div>
                        )}
                      </div>
                    )}
                  </SettingsCard>

                  <SettingsCard
                    title="隐私板块保护防线"
                    description="命中高权限/私密板块时，严格按以下策略阻止正文发送到第三方云端模型。若选择「仅走本机 Ollama」，本机不可达时会标记失败，绝不回退发送云端正文。"
                    badge={<Badge tone="teal">隐私优先</Badge>}
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-xs sm:col-span-2">
                        <span className="font-medium text-[var(--text-secondary)]">
                          隐私板块关键词（逗号分隔）
                        </span>
                        <Input
                          data-testid="privacy-categories-input"
                          value={privacyCategoriesText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setPrivacyCategoriesText(raw);
                            setLlmDraft({
                              ...llmDraft,
                              privacy: {
                                ...llmDraft.privacy,
                                privateCategories: raw
                                  .split(/[,，]+/)
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              },
                            });
                          }}
                          placeholder="深海, 搞七捻三, 内板, 私密"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">
                          命中后处理策略
                        </span>
                        <select
                          data-testid="privacy-strategy-select"
                          value={llmDraft.privacy.strategy}
                          onChange={(e) =>
                            setLlmDraft({
                              ...llmDraft,
                              privacy: {
                                ...llmDraft.privacy,
                                strategy: e.target.value as PrivacyConfig['strategy'],
                              },
                            })
                          }
                          className={SELECT_CLASS}
                        >
                          <option value="title-only">仅发标题与原标签（绝不发正文）</option>
                          <option value="skip">完全跳过 AI 分类</option>
                          <option value="local-only">改走本机 Ollama 模型（失败不回退云端）</option>
                        </select>
                      </label>

                      <div className="space-y-1 text-xs">
                        <span className="block font-medium text-[var(--text-secondary)]">
                          本机 Ollama 地址 & 模型
                        </span>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1.3fr_1fr]">
                          <Input
                            data-testid="privacy-local-base-url"
                            aria-label="本机 Ollama 地址"
                            value={llmDraft.privacy.localBaseUrl}
                            onChange={(e) =>
                              setLlmDraft({
                                ...llmDraft,
                                privacy: { ...llmDraft.privacy, localBaseUrl: e.target.value },
                              })
                            }
                            placeholder="http://localhost:11434/v1"
                          />
                          <Input
                            data-testid="privacy-local-model"
                            aria-label="本机 Ollama 模型"
                            value={llmDraft.privacy.localModel}
                            onChange={(e) =>
                              setLlmDraft({
                                ...llmDraft,
                                privacy: { ...llmDraft.privacy, localModel: e.target.value },
                              })
                            }
                            placeholder="qwen2.5:7b"
                          />
                        </div>
                      </div>
                    </div>
                  </SettingsCard>
                </section>
              )}

              {/* 页面 4: 自动整理规则 */}
              {activeTab === 'rules' && (
                <section data-testid="settings-page-rules" className="space-y-3.5">
                  <div className="rounded-xl border border-teal-500/25 bg-[var(--accent-soft)] px-4 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--accent-text)]">
                      规则与隐私协同说明：
                    </span>
                    前置规则按列表顺序自上而下匹配，命中首条即生效。若规则勾选「跳过大模型调用」，将直接完成归类并跳过
                    AI（零 Token）；若未勾选跳过 AI
                    且帖子同时命中隐私板块，隐私保护防线仍会严格限制发送内容（仅标题/跳过/仅本机
                    Ollama）。
                  </div>

                  <SettingsCard
                    title="新增前置本地规则（零 Token 预分类）"
                    description="适合高频板块或固定关键词直达指定分类，命中后可自动附加标签。"
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">规则名称</span>
                        <Input
                          data-testid="rule-name-input"
                          value={ruleName}
                          onChange={(e) => setRuleName(e.target.value)}
                          placeholder="例如：羊毛福利直达"
                        />
                      </label>
                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">
                          匹配板块名（可选）
                        </span>
                        <Input
                          data-testid="rule-cat-input"
                          value={ruleCat}
                          onChange={(e) => setRuleCat(e.target.value)}
                          placeholder="例如：福利羊毛"
                        />
                      </label>
                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">
                          标题正则（可选）
                        </span>
                        <Input
                          data-testid="rule-pattern-input"
                          value={rulePattern}
                          onChange={(e) => setRulePattern(e.target.value)}
                          placeholder="例如：白嫖|免费额度|优惠"
                        />
                      </label>
                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">目标分类</span>
                        <select
                          data-testid="rule-folder-select"
                          aria-label="目标分类"
                          value={ruleTargetFolder}
                          onChange={(e) => setRuleTargetFolder(e.target.value)}
                          className={SELECT_CLASS}
                        >
                          {folders.map((f) => (
                            <option key={f.id} value={f.id}>
                              归入分类：{f.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1 text-xs">
                        <span className="font-medium text-[var(--text-secondary)]">
                          自动附加标签（逗号分隔）
                        </span>
                        <Input
                          data-testid="rule-tags-input"
                          value={ruleTags}
                          onChange={(e) => setRuleTags(e.target.value)}
                          placeholder="例如：福利, 限时"
                        />
                      </label>
                      <div className="flex items-end pb-1">
                        <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer hover:border-[var(--border-strong)]">
                          <input
                            data-testid="rule-skip-ai-checkbox"
                            type="checkbox"
                            checked={ruleSkipAi}
                            onChange={(e) => setRuleSkipAi(e.target.checked)}
                            className="h-4 w-4 accent-[var(--accent)]"
                          />
                          命中后跳过大模型调用（省钱）
                        </label>
                      </div>
                    </div>
                    <div className="mt-3.5 border-t border-[var(--border-subtle)] pt-3">
                      <Button
                        data-testid="rule-add-btn"
                        variant="primary"
                        disabled={savingSection === 'rules'}
                        onClick={() => void handleAddRule()}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        添加规则
                      </Button>
                    </div>
                  </SettingsCard>

                  <SettingsCard
                    title={`已配置规则（${settings.rules.length}）`}
                    description="可使用上下箭头调整优先级顺序，或临时停用某条规则。"
                  >
                    {settings.rules.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                        暂未配置前置规则。添加后可在 AI 调用前自动归类。
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {settings.rules.map((rule, idx) => (
                          <div
                            key={rule.id}
                            data-testid="settings-rule-row"
                            className={cn(
                              'flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs transition-colors hover:border-[var(--border-strong)]',
                              !rule.enabled && 'opacity-65',
                            )}
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex h-4 min-w-[18px] items-center justify-center rounded bg-[var(--bg-muted)] px-1 text-[10px] font-semibold tabular-nums text-[var(--text-muted)]">
                                  {idx + 1}
                                </span>
                                <span className="font-semibold text-[var(--text-primary)]">
                                  {rule.name}
                                </span>
                                {rule.skipAi && <Badge tone="teal">免调 AI</Badge>}
                                {!rule.enabled && <Badge tone="neutral">已停用</Badge>}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                {rule.matchCategory && `板块含「${rule.matchCategory}」 `}
                                {rule.titlePattern && `标题匹配 /${rule.titlePattern}/i `}→{' '}
                                {folders.find((f) => f.id === rule.targetFolderId)?.name ??
                                  rule.targetFolderId}
                                {rule.addTags.length > 0 && ` · 加标签：${rule.addTags.join(', ')}`}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`上移规则 ${rule.name}`}
                                disabled={idx === 0 || savingSection === 'rules'}
                                onClick={() => void handleMoveRule(idx, -1)}
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`下移规则 ${rule.name}`}
                                disabled={
                                  idx === settings.rules.length - 1 || savingSection === 'rules'
                                }
                                onClick={() => void handleMoveRule(idx, 1)}
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={savingSection === 'rules'}
                                onClick={() => void handleToggleRule(rule.id, !rule.enabled)}
                              >
                                {rule.enabled ? '停用' : '启用'}
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`删除规则 ${rule.name}`}
                                disabled={savingSection === 'rules'}
                                onClick={() => void handleDeleteRule(rule.id)}
                              >
                                <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </SettingsCard>
                </section>
              )}

              {/* 页面 5: 原站同步（历史迁移 + 顺风车增量 + 低频巡检） */}
              {activeTab === 'import' && (
                <section data-testid="settings-page-import" className="space-y-3.5">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h2 className="flex items-center gap-2 text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                          <span className="inline-flex rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-text)]">
                            01
                          </span>
                          <span>扫描并导入 Linux.do 书签</span>
                        </h2>
                        <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                          先预览，确认后写入并回查新增。保留本地批注、分类与原站书签。历史导入不会调用
                          AI。
                          <button
                            type="button"
                            className="ml-2 text-[var(--accent-text)] underline cursor-pointer"
                            onClick={() => void handleExportJson(true)}
                          >
                            先备份本地收藏
                          </button>
                        </p>
                      </div>
                      <Badge tone="teal">历史导入只读</Badge>
                    </div>

                    <div className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1fr_auto]">
                      <Input
                        aria-label="Linux.do 站点地址"
                        value={importOrigin}
                        disabled={detectingUser || nativeBusy}
                        onChange={(e) => {
                          setAccountResult(null);
                          setImportOrigin(e.target.value);
                        }}
                        placeholder="https://linux.do"
                      />
                      <Input
                        data-testid="import-username"
                        aria-label="Linux.do 用户名"
                        value={importUsername}
                        disabled={detectingUser || nativeBusy}
                        onChange={(e) => {
                          setAccountResult(null);
                          setImportUsername(e.target.value);
                        }}
                        placeholder="Linux.do 用户名（留空可自动识别）"
                      />
                      <Button
                        data-testid="detect-discourse-user-btn"
                        variant="outline"
                        size="md"
                        disabled={detectingUser || nativeBusy}
                        onClick={() => void handleDetectNativeUser()}
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                        {detectingUser ? '识别中…' : '自动识别账号'}
                      </Button>
                    </div>

                    {accountResult && (
                      <div
                        data-testid="account-diagnostic"
                        role="status"
                        className={cn(
                          'mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs',
                          accountResult.ok
                            ? 'bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                            : 'bg-amber-500/10 text-[var(--warning-text)]',
                        )}
                      >
                        <span>{accountResult.message}</span>
                        {!accountResult.ok && (
                          <button
                            type="button"
                            className="underline cursor-pointer"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(
                                  `DoKeep ${appVersion} · 账号识别 · ${accountResult.message.match(/HTTP \d{3}/)?.[0] ?? '无状态码'} · ${accountResult.message.match(/要求验证|正在验证|拒绝访问|不一致|未检测到登录账号|网络连接|登录已失效|不可用|频繁|格式异常|尚未登录/)?.[0] ?? '未完成'}`,
                                );
                                flash('已复制诊断信息，不含用户名和书签');
                              } catch {
                                flash('无法复制，请手动复制上方提示');
                              }
                            }}
                          >
                            复制诊断
                          </button>
                        )}
                      </div>
                    )}

                    <div className="mt-3 space-y-2 text-xs text-[var(--text-secondary)]">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          data-testid="native-import-as-read-toggle"
                          type="checkbox"
                          checked={settings.nativeSync.importAsRead}
                          onChange={(e) =>
                            void handlePatchNativeSync({ importAsRead: e.target.checked })
                          }
                          className="h-4 w-4 accent-[var(--accent)]"
                        />
                        <span>
                          首次全量导入的历史书签默认标为「已读」（避免淹没未读待看；增量同步的新增手机书签始终标为未读）
                        </span>
                      </label>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        size="md"
                        data-testid="import-native-full-btn"
                        disabled={nativeBusy || detectingUser}
                        onClick={() =>
                          void handleImportNative(
                            'full',
                            scan?.phase === 'preview' || scan?.phase === 'write'
                              ? 'confirm'
                              : 'scan',
                          )
                        }
                      >
                        {scan?.phase === 'preview'
                          ? '确认导入'
                          : scan?.phase === 'write'
                            ? '继续写入'
                            : scan?.phase === 'scan'
                              ? '继续扫描'
                              : scan?.phase === 'done'
                                ? '重新扫描全部书签'
                                : '扫描并预览'}
                      </Button>
                      {pendingScan && (
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={nativeBusy || detectingUser}
                          onClick={() => void handleImportNative('full', 'discard')}
                        >
                          取消任务，保留已写入收藏
                        </Button>
                      )}
                      {!pendingScan && (
                        <Button
                          data-testid="sync-native-incremental-btn"
                          variant="outline"
                          size="md"
                          disabled={nativeBusy || detectingUser}
                          onClick={() => void handleImportNative('incremental')}
                        >
                          {delta?.phase === 'delta' ? '继续增量同步' : '增量同步新增'}
                        </Button>
                      )}
                      {nativeBusy && (
                        <Button
                          data-testid="stop-native-sync-btn"
                          variant="danger"
                          size="md"
                          onClick={() => void handleStopNativeSync()}
                        >
                          <Square className="h-3 w-3" />
                          安全停止
                        </Button>
                      )}
                    </div>

                    {scan && (
                      <div
                        data-testid="native-report"
                        className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong>
                            @{importUsername || settings.nativeSync.username} ·{' '}
                            {scan.phase === 'done'
                              ? '历史导入已核对'
                              : scan.phase === 'preview'
                                ? '待确认 · 尚未写入收藏'
                                : scan.phase === 'scan'
                                  ? '扫描进度'
                                  : '写入进度'}
                          </strong>
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() =>
                              triggerDownload(
                                'dokeep-import-report.json',
                                JSON.stringify(
                                  {
                                    ...scan,
                                    paths: undefined,
                                    next: undefined,
                                    pages: scan.paths.length,
                                    failedSnapshots: failures.map((b) => b.id),
                                  },
                                  null,
                                  2,
                                ),
                                'application/json',
                              )
                            }
                          >
                            导出报告
                          </Button>
                        </div>
                        <div className="my-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                          {Object.entries({
                            已扫描: scan.scanned,
                            [scan.phase === 'preview' ? '预计新增' : '已新增']:
                              scan.phase === 'preview' ? scan.estimated : scan.imported,
                            重复: scan.existing,
                            已忽略: scan.ignored,
                            非帖子: scan.nonPost,
                          }).map(([label, n]) => (
                            <div key={label}>
                              <div className="text-[var(--text-muted)]">{label}</div>
                              <div className="mt-1 text-lg font-semibold tabular-nums">{n}</div>
                            </div>
                          ))}
                        </div>
                        {scan.paths.length} 页 ·{' '}
                        {scan.next ? '尚有下一页' : scan.phase === 'scan' ? '等待重试' : '已到末页'}{' '}
                        · 已写入核对 {scan.written} 页
                        {scan.phase === 'done' && delta?.phase === 'done' && delta.finishedAt && (
                          <p className="mt-1">最近一次增量检查新增 {delta.imported} 篇</p>
                        )}
                        {scan.error && (
                          <p className="mt-2 text-[var(--danger-text)]">
                            {scan.error} · 继续时仅重试未完成的页面。
                          </p>
                        )}
                      </div>
                    )}

                    {delta?.phase === 'delta' && (
                      <p className="mt-2 text-xs text-[var(--warning-text)]">
                        增量核对尚未结束 · 已核对 {delta.paths.length} 页，新增 {delta.imported}{' '}
                        篇。
                        {delta.error} 请继续增量同步。
                      </p>
                    )}

                    {nativeProgress && nativeProgress.phase !== 'idle' && (
                      <div data-testid="native-import-progress" className="mt-4 space-y-2">
                        <TaskResultReport
                          progress={nativeProgress}
                          busy={nativeBusy || detectingUser}
                          onPause={() => void handleStopNativeSync('pause')}
                          onCancel={() => void handleStopNativeSync('cancel')}
                          onResume={() => void handleResumeNativeSync()}
                        />
                        <SnapshotRecovery
                          bookmarks={bookmarks}
                          progress={nativeProgress}
                          disabled={nativeBusy || detectingUser}
                          flash={flash}
                        />
                      </div>
                    )}

                    <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
                      <h3 className="flex items-center gap-2 text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                        <span className="inline-flex rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-text)]">
                          02
                        </span>
                        <span>补抓离线正文</span>
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                        优先使用已登录同一账号的论坛页，请保持页面打开。约每 5 秒抓取一篇，每 20
                        篇休息 20 秒。连续任务可在浏览器重启后恢复，遇验证或限流暂停。
                      </p>
                      {missingSnapshotCount > 0 && (
                        <Button
                          variant="outline"
                          size="xs"
                          className="mt-2"
                          disabled={nativeBusy || detectingUser}
                          data-testid="backfill-all"
                          onClick={() => void handleBackfillSnapshots(true)}
                        >
                          连续补抓剩余正文
                        </Button>
                      )}
                      {failures.length > 0 && (
                        <details className="mt-3 text-xs">
                          <summary className="cursor-pointer text-[var(--text-secondary)]">
                            失效或无权限 · {failures.length} 篇，可单独重试
                          </summary>
                          {failures.map((b) => (
                            <div
                              key={b.id}
                              className="mt-2 flex items-center justify-between gap-2"
                            >
                              <span className="truncate">
                                {b.title} #{b.postNumber}
                              </span>
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={nativeBusy || detectingUser}
                                onClick={() => void handleBackfillSnapshots(false, b.id)}
                              >
                                重试
                              </Button>
                            </div>
                          ))}
                        </details>
                      )}
                      {missingSnapshotCount > 0 && (
                        <div
                          data-testid="backfill-snapshots-card"
                          className="mt-3.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1 text-[var(--text-secondary)]">
                            当前有{' '}
                            <strong className="text-[var(--text-primary)]">
                              {missingSnapshotCount}
                            </strong>{' '}
                            篇有效收藏尚未抓取完整正文快照（404/无权限帖子已自动跳过）。
                          </div>
                          <Button
                            data-testid="backfill-snapshots-btn"
                            variant="outline"
                            size="xs"
                            disabled={backfilling || importing || Boolean(nativeProgress?.running)}
                            onClick={() => void handleBackfillSnapshots()}
                          >
                            <RefreshCw className={cn('h-3 w-3', backfilling && 'animate-spin')} />
                            {backfilling
                              ? '正在慢速补抓…'
                              : `慢速补抓下一批（最多 ${settings.nativeSync.maxSnapshotsPerRun} 篇）`}
                          </Button>
                        </div>
                      )}
                    </div>

                    <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
                      <h3 className="flex items-center gap-2 text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                        <span className="inline-flex rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-text)]">
                          03
                        </span>
                        <span>按批整理 AI 建议</span>
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                        只提交原生导入中未整理或失败的记录，由你审核分类。预计 {candidates.length}{' '}
                        项任务，重试可能额外计费。
                      </p>
                      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                        <select
                          aria-label="AI 整理范围"
                          className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)]"
                          value={scope}
                          onChange={(e) => setScope(e.target.value)}
                        >
                          <option value="snapshots">仅有完整正文</option>
                          <option value="all">包含暂无正文的书签</option>
                        </select>
                        <select
                          aria-label="AI 每批数量"
                          className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)]"
                          value={batchSize}
                          onChange={(e) => setBatchSize(Number(e.target.value))}
                        >
                          {[10, 25, 50, 100].map((n) => (
                            <option key={n} value={n}>
                              每批 {n} 篇
                            </option>
                          ))}
                        </select>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={aiSubmitting || nativeBusy || !candidates.length || pendingScan}
                          onClick={() => void queueMigration()}
                        >
                          提交 {candidates.length} 篇审核
                        </Button>
                      </div>
                    </div>

                    <BatchSnapshotPanel
                      bookmarks={bookmarks}
                      baseOrigin={
                        importOrigin.trim() || settings.nativeSync.baseOrigin || 'https://linux.do'
                      }
                      flash={flash}
                    />
                  </div>

                  {/* 手机端单向顺风车自动同步 */}
                  <SettingsCard
                    title="日常增量同步"
                    description="访问论坛且冷却到期时检查新增，每次最多 3 页，未完时保留断点。每隔 7 天借同步机会分批核对历史书签。"
                  >
                    <div className="space-y-2 text-xs">
                      <SettingsToggleRow
                        testId="native-fetch-snapshots-toggle"
                        title="日常增量同步时慢速补抓完整离线正文快照"
                        description={`单次安全上限 ${settings.nativeSync.maxSnapshotsPerRun} 篇，404/403 自动标记失效不丢记录。`}
                        checked={settings.nativeSync.fetchFullSnapshots}
                        onChange={(checked) =>
                          void handlePatchNativeSync({ fetchFullSnapshots: checked })
                        }
                      />
                      <SettingsToggleRow
                        testId="native-trigger-ai-toggle"
                        title="日常增量新增书签自动排队进入 AI 审核台"
                        description={`每次最多 ${settings.nativeSync.maxSnapshotsPerRun} 篇，遵循前置规则与隐私板块脱敏，绝不自动乱建新分类。`}
                        checked={settings.nativeSync.triggerAiOnSync}
                        onChange={(checked) =>
                          void handlePatchNativeSync({ triggerAiOnSync: checked })
                        }
                      />
                      <SettingsToggleRow
                        testId="native-autosync-toggle"
                        title="开启访问 Linux.do 时自动静默增量同步"
                        checked={settings.nativeSync.autoSyncEnabled}
                        onChange={(checked) =>
                          void handlePatchNativeSync({ autoSyncEnabled: checked })
                        }
                      />
                      <SettingsToggleRow
                        testId="native-cleanup-toggle"
                        title="完整保存后取消原站书签"
                        description={
                          cleanupGrant
                            ? `${cleanupGrant.origin} · @${cleanupGrant.username}。关闭后停止后续取消，已经发出的请求无法撤回。`
                            : '默认关闭。适用于开启后由增量同步新建并保存完整离线正文的书签。'
                        }
                        checked={Boolean(cleanupGrant)}
                        disabled={cleanupSaving || Boolean(cleanupConfirm)}
                        onChange={(checked) => {
                          if (!checked) {
                            void handleSetNativeCleanup();
                            return;
                          }
                          if (
                            !settings.nativeSync.username.trim() ||
                            importUsername.trim().toLowerCase() !==
                              settings.nativeSync.username.trim().toLowerCase() ||
                            importOrigin.trim().replace(/\/+$/, '') !==
                              settings.nativeSync.baseOrigin
                          ) {
                            flash('请先点击「自动识别账号」并核对站点与用户名');
                            return;
                          }
                          setCleanupConfirm({
                            origin: settings.nativeSync.baseOrigin,
                            username: settings.nativeSync.username.trim(),
                          });
                        }}
                      />
                      {cleanupGrant && (
                        <div
                          data-testid="native-cleanup-status"
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[11px] text-[var(--text-secondary)]"
                        >
                          <div className="space-y-0.5">
                            <div>
                              生效起点：{new Date(cleanupGrant.after).toLocaleString('zh-CN')} ·
                              待核实队列{' '}
                              <strong
                                data-testid="native-cleanup-pending-count"
                                className="text-[var(--text-primary)] tabular-nums"
                              >
                                {cleanupPendingCount}
                              </strong>{' '}
                              条
                            </div>
                            {cleanupPendingCount > 0 && (
                              <div className="text-[var(--text-muted)]">
                                清空队列仅移除当前待核实候选，保留开关开启状态与生效起点。
                              </div>
                            )}
                          </div>
                          {cleanupPendingCount > 0 && (
                            <Button
                              size="xs"
                              variant="outline"
                              data-testid="native-cleanup-clear-queue-btn"
                              disabled={cleanupClearing || cleanupSaving}
                              onClick={() => void handleClearCleanupQueue()}
                            >
                              {cleanupClearing ? '清空中…' : '清空待核实队列'}
                            </Button>
                          )}
                        </div>
                      )}
                      {cleanupConfirm && (
                        <div
                          data-testid="native-cleanup-confirmation"
                          className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 leading-relaxed"
                        >
                          <p className="font-medium text-[var(--text-primary)]">
                            为 {cleanupConfirm.origin} 的 @{cleanupConfirm.username}{' '}
                            开启原站书签清理？
                          </p>
                          <p>
                            取消会同步到该账号的所有设备，其他电脑可能尚未保存。卸载扩展或清库后，无法从原站书签找回，建议先导出含快照的备份。
                          </p>
                          <p>
                            仅处理开启后新建、已保存完整离线正文的普通书签。历史、重复、置顶、有名称或备注、有提醒、私信和无法核实的书签会保留。
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={cleanupSaving}
                              onClick={() => void handleExportJson(true)}
                            >
                              导出含快照的备份
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              data-testid="native-cleanup-dismiss"
                              disabled={cleanupSaving}
                              onClick={() => setCleanupConfirm(null)}
                            >
                              取消
                            </Button>
                            <Button
                              size="xs"
                              data-testid="native-cleanup-confirm"
                              disabled={cleanupSaving}
                              onClick={() => void handleSetNativeCleanup(cleanupConfirm)}
                            >
                              确认开启
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-4 text-xs sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="font-medium text-[var(--text-secondary)]">冷却周期</span>
                        <select
                          data-testid="native-sync-cooldown-select"
                          aria-label="顺风车自动同步冷却周期"
                          value={settings.nativeSync.cooldownHours}
                          disabled={!settings.nativeSync.autoSyncEnabled}
                          onChange={(e) =>
                            void handlePatchNativeSync({ cooldownHours: Number(e.target.value) })
                          }
                          className={SELECT_CLASS}
                        >
                          <option value={24}>每 24 小时一次（推荐低频）</option>
                          <option value={12}>每 12 小时一次</option>
                          <option value={6}>每 6 小时一次</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="font-medium text-[var(--text-secondary)]">
                          单轮补抓/送审安全上限（1~100）
                        </span>
                        <div className="flex gap-2">
                          <Input
                            data-testid="native-max-snapshots-input"
                            type="number"
                            min={1}
                            max={100}
                            value={maxSnapshotsInput}
                            onChange={(e) => setMaxSnapshotsInput(e.target.value)}
                            onBlur={() => {
                              const nextVal = Math.min(
                                100,
                                Math.max(1, Math.round(Number(maxSnapshotsInput)) || 25),
                              );
                              setMaxSnapshotsInput(String(nextVal));
                              if (nextVal !== settings.nativeSync.maxSnapshotsPerRun) {
                                void handlePatchNativeSync({ maxSnapshotsPerRun: nextVal });
                                flash(`已更新单轮安全上限为 ${nextVal} 篇`);
                              }
                            }}
                          />
                        </div>
                      </label>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
                      <span>
                        {settings.nativeSync.lastSyncedAt
                          ? `最近同步：${new Date(settings.nativeSync.lastSyncedAt).toLocaleString('zh-CN')}${settings.nativeSync.lastSyncSummary ? ` · ${settings.nativeSync.lastSyncSummary}` : ''}`
                          : '尚未执行过原生书签同步'}
                      </span>

                      {ignoredCount > 0 && (
                        <button
                          type="button"
                          data-testid="reset-ignored-native-btn"
                          onClick={async () => {
                            await vaultDb.nativeIgnored.clear();
                            await handlePatchNativeSync({ ignoredBookmarkIds: [] });
                            flash('已重置忽略名单，可重新扫描全部书签以导入此前永久删除的记录');
                          }}
                          className="text-[var(--accent-text)] hover:underline cursor-pointer"
                        >
                          已忽略 {ignoredCount} 条已删书签 · 重置
                        </button>
                      )}
                    </div>
                  </SettingsCard>

                  {/* 低频失效帖子巡检 */}
                  <SettingsCard
                    title="低频失效帖子巡检"
                    description="每次最多低频巡检最近 20 条收藏，自动标记 404 已删与 403 无权限状态，保护离线快照价值。"
                  >
                    <Button
                      variant="outline"
                      disabled={checkingAlive || bookmarks.length === 0}
                      onClick={() => void handleCheckAlive()}
                    >
                      <Activity className="h-3.5 w-3.5" />
                      {checkingAlive ? '低频巡检中…' : '巡检最近 20 条存活状态'}
                    </Button>
                  </SettingsCard>
                </section>
              )}

              {/* 页面 6: 数据与备份（本地存储统计置顶 → 云同步 → 合并冲突 → 开放导入导出） */}
              {activeTab === 'sync' && syncDraft && (
                <section data-testid="settings-page-sync" className="space-y-3.5">
                  <SettingsCard
                    title="本地冷热存储占用统计"
                    description="热表仅保存元数据与摘要确保列表流畅，正文快照压缩存入独立冷表按需解压。"
                    headerExtra={
                      <Button
                        data-testid="settings-clear-snapshots-btn"
                        variant="outline"
                        size="xs"
                        disabled={stats.snapshotCount === 0}
                        onClick={() => setConfirmClearSnapshots(true)}
                      >
                        清空离线快照释放空间
                      </Button>
                    }
                  >
                    <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
                      <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
                        <div className="text-[11px] text-[var(--text-muted)]">热表元数据</div>
                        <div className="mt-1 text-base font-bold tabular-nums text-[var(--text-primary)]">
                          {formatBytes(stats.estimatedHotBytes)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {stats.bookmarkCount} 条收藏
                        </div>
                      </div>
                      <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
                        <div className="text-[11px] text-[var(--text-muted)]">冷表 gzip 快照</div>
                        <div className="mt-1 text-base font-bold tabular-nums text-[var(--accent-text)]">
                          {formatBytes(stats.snapshotCompressedBytes)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {stats.snapshotCount} 份 · 原文约{' '}
                          {stats.snapshotRawChars.toLocaleString()} 字
                        </div>
                      </div>
                      <div
                        data-testid="stats-media-card"
                        className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5"
                      >
                        <div className="text-[11px] text-[var(--text-muted)]">冷表离线图片留档</div>
                        <div className="mt-1 text-base font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                          {formatBytes(stats.mediaTotalBytes)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {stats.mediaAssetCount} 张独立图片
                          {stats.mediaOriginalTotalBytes > stats.mediaTotalBytes &&
                          stats.mediaOriginalTotalBytes > 0
                            ? ` · 已压缩节省 ${Math.round(
                                (1 - stats.mediaTotalBytes / stats.mediaOriginalTotalBytes) * 100,
                              )}%`
                            : ''}
                        </div>
                      </div>
                      <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
                        <div className="text-[11px] text-[var(--text-muted)]">平均单篇压缩大小</div>
                        <div className="mt-1 text-base font-bold tabular-nums text-[var(--text-primary)]">
                          {stats.snapshotCount > 0
                            ? formatBytes(
                                Math.round(stats.snapshotCompressedBytes / stats.snapshotCount),
                              )
                            : '0 B'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          按需解压，零列表卡顿
                        </div>
                      </div>
                    </div>

                    {/* 可折叠：图片占用治理与释放 */}
                    <div className="mt-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                      <button
                        type="button"
                        data-testid="settings-media-gov-toggle"
                        aria-expanded={mediaGovExpanded}
                        onClick={() => setMediaGovExpanded((v) => !v)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <HardDrive className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                          图片占用治理与释放
                          <span className="text-[11px] font-normal text-[var(--text-muted)]">
                            （{stats.mediaAssetCount} 张 · {formatBytes(stats.mediaTotalBytes)}）
                          </span>
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {mediaGovExpanded ? '收起' : '展开排行与清理'}
                        </span>
                      </button>

                      {mediaGovExpanded && (
                        <div
                          data-testid="settings-media-gov-panel"
                          className="space-y-2.5 border-t border-[var(--border-subtle)] px-3.5 py-3 text-xs"
                        >
                          {topMediaConsumers && topMediaConsumers.length > 0 ? (
                            <div className="space-y-1.5">
                              <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                                Top 10 图片占用帖子
                              </div>
                              <ul className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                                {topMediaConsumers.map((item) => (
                                  <li
                                    key={item.bookmarkId}
                                    data-testid="media-top-consumer-row"
                                    className="flex items-center justify-between gap-2 px-3 py-1.5"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate font-medium text-[var(--text-primary)]">
                                        {item.title}
                                      </div>
                                      <div className="text-[11px] text-[var(--text-muted)]">
                                        {item.imageCount} 张 · {formatBytes(item.totalBytes)}
                                      </div>
                                    </div>
                                    <Button
                                      variant="outline"
                                      size="xs"
                                      data-testid={`media-release-bookmark-${item.bookmarkId}`}
                                      onClick={async () => {
                                        const res = await removeMediaForBookmark(item.bookmarkId);
                                        flash(
                                          `已释放该帖图片（${res.freedAssets} 份资产，${formatBytes(res.freedBytes)}），保留文字快照`,
                                        );
                                      }}
                                    >
                                      释放图片
                                    </Button>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : (
                            <div className="rounded-lg border border-dashed border-[var(--border-subtle)] px-3 py-3 text-center text-[11px] text-[var(--text-muted)]">
                              暂无已留档的离线图片。阅读含图帖子时可点击「留存图片」按需保存。
                            </div>
                          )}

                          <div className="space-y-1.5 pt-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                variant="outline"
                                size="xs"
                                data-testid="settings-media-gc-btn"
                                title="仅清理异常中断遗留的无主图片缓存，正常删帖会自动清理"
                                onClick={async () => {
                                  const res = await gcOrphanMediaAssets();
                                  flash(
                                    res.removedAssets > 0 || res.removedMappings > 0
                                      ? `已清理 ${res.removedMappings} 条无主索引与 ${res.removedAssets} 份残留资产（释放 ${formatBytes(res.freedBytes)}）`
                                      : '未发现残留图片缓存，存储健康',
                                  );
                                }}
                              >
                                扫描清理本地残留
                              </Button>

                              {syncDraft.provider === 'webdav' &&
                                syncDraft.webdavUrl.trim().length > 0 && (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    data-testid="settings-media-prune-remote-btn"
                                    disabled={pruningRemoteMedia}
                                    onClick={async () => {
                                      setPruningRemoteMedia(true);
                                      try {
                                        const res = await sendMessage(
                                          'pruneRemoteUnreferencedMedia',
                                        );
                                        if (res.unsupported) {
                                          flash(
                                            res.error ||
                                              '当前 WebDAV 服务不支持目录列举（PROPFIND），请手动到网盘清理 /dokeep/media 目录',
                                          );
                                        } else if (res.ok) {
                                          flash(
                                            res.deleted > 0
                                              ? `已清理 ${res.deleted} 个云端未引用图片文件`
                                              : '云端 /dokeep/media 无未引用冗余文件',
                                          );
                                        } else {
                                          flash(res.error || '清理云端未引用图片失败');
                                        }
                                      } catch (err) {
                                        flash(
                                          err instanceof Error
                                            ? err.message
                                            : '清理云端未引用图片失败',
                                        );
                                      } finally {
                                        setPruningRemoteMedia(false);
                                      }
                                    }}
                                  >
                                    {pruningRemoteMedia ? (
                                      <RefreshCw className="h-3 w-3 animate-spin" />
                                    ) : null}
                                    {pruningRemoteMedia ? '扫描中…' : '清理云端未引用图片'}
                                  </Button>
                                )}

                              <Button
                                variant="outline"
                                size="xs"
                                data-testid="settings-clear-media-btn"
                                disabled={stats.mediaAssetCount === 0}
                                onClick={() => {
                                  setClearMediaAlsoRemote(false);
                                  setConfirmClearMedia(true);
                                }}
                              >
                                清空全部离线图片
                              </Button>
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)]">
                              仅清理异常中断遗留的无主图片缓存，正常删帖会自动清理。
                            </p>
                          </div>

                          {confirmClearMedia && (
                            <div
                              data-testid="confirm-clear-media-bar"
                              className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span>
                                  确认清空全部 <strong>{stats.mediaAssetCount}</strong> 张离线图片（
                                  {formatBytes(stats.mediaTotalBytes)}
                                  ）？全部收藏与文字快照均会完整保留。
                                </span>
                                <div className="flex items-center gap-2">
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    disabled={clearingMediaBusy}
                                    onClick={() => {
                                      setConfirmClearMedia(false);
                                      setClearMediaAlsoRemote(false);
                                    }}
                                  >
                                    取消
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="xs"
                                    data-testid="confirm-clear-media-btn"
                                    disabled={clearingMediaBusy}
                                    onClick={async () => {
                                      setClearingMediaBusy(true);
                                      try {
                                        const alsoRemote =
                                          clearMediaAlsoRemote &&
                                          syncDraft.provider === 'webdav' &&
                                          syncDraft.webdavUrl.trim().length > 0;
                                        if (alsoRemote) {
                                          const res = await sendMessage('clearAllMediaAssets', {
                                            alsoClearRemote: true,
                                          });
                                          const remoteMsg =
                                            res.remoteFailed && res.remoteFailed > 0
                                              ? `，云端删除 ${res.remoteDeleted ?? 0} 个、失败 ${res.remoteFailed} 个`
                                              : `，并同步清空云端 ${res.remoteDeleted ?? 0} 个图片文件`;
                                          flash(
                                            `已清空本地 ${res.freedAssets} 张离线图片（释放 ${formatBytes(res.freedBytes)}）${remoteMsg}`,
                                          );
                                        } else {
                                          const res = await clearAllArchivedMedia();
                                          flash(
                                            `已清空 ${res.freedAssets} 张离线图片（释放 ${formatBytes(res.freedBytes)}），保留全部收藏与文字快照`,
                                          );
                                        }
                                        setConfirmClearMedia(false);
                                        setClearMediaAlsoRemote(false);
                                      } finally {
                                        setClearingMediaBusy(false);
                                      }
                                    }}
                                  >
                                    {clearingMediaBusy ? '清空中…' : '确认清空'}
                                  </Button>
                                </div>
                              </div>

                              {syncDraft.provider === 'webdav' &&
                                syncDraft.webdavUrl.trim().length > 0 && (
                                  <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--text-primary)]">
                                    <input
                                      type="checkbox"
                                      data-testid="confirm-clear-media-remote-checkbox"
                                      checked={clearMediaAlsoRemote}
                                      onChange={(e) => setClearMediaAlsoRemote(e.target.checked)}
                                      className="h-3.5 w-3.5 cursor-pointer accent-[var(--accent)]"
                                    />
                                    <span>
                                      同时清空 WebDAV 云端已同步图片（删除 /dokeep/media
                                      与清单，防止下次同步拉回）
                                    </span>
                                  </label>
                                )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {confirmClearSnapshots && (
                      <div
                        data-testid="confirm-clear-snapshots-bar"
                        className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs"
                      >
                        <span className="text-[var(--text-primary)]">
                          确认清空 <strong>{stats.snapshotCount}</strong> 份离线快照（约{' '}
                          {formatBytes(stats.snapshotCompressedBytes)}）？收藏条目、AI
                          摘要与个人批注均会保留，但离线阅读需重新抓取正文。
                        </span>
                        <div className="flex items-center gap-2">
                          <Button
                            data-testid="cancel-clear-snapshots-btn"
                            variant="outline"
                            size="xs"
                            onClick={() => setConfirmClearSnapshots(false)}
                          >
                            取消
                          </Button>
                          <Button
                            data-testid="confirm-clear-snapshots-btn"
                            variant="danger"
                            size="xs"
                            onClick={async () => {
                              const cleared = await clearAllSnapshots();
                              setConfirmClearSnapshots(false);
                              flash(`已清理 ${cleared} 份离线快照（收藏条目与摘要均完好保留）`);
                            }}
                          >
                            确认清空快照
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* 回收站自动清除设置与一键清空 */}
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                        <span className="font-medium text-[var(--text-primary)]">
                          回收站自动清除周期
                        </span>
                        <select
                          aria-label="设置回收站自动清除天数"
                          data-testid="settings-trash-retention"
                          value={settings.trashRetentionDays}
                          onChange={async (e) => {
                            const days = Number(e.target.value);
                            await applyImmediatePatch({ trashRetentionDays: days });
                            const purged = await purgeExpiredTrash(days);
                            flash(
                              days <= 0
                                ? '已关闭回收站自动清除（仅手动清空）'
                                : purged.deletedCount > 0
                                  ? `已设为 ${days} 天自动清除，并清理了 ${purged.deletedCount} 篇超期回收站收藏`
                                  : `已设为 ${days} 天后自动清除回收站`,
                            );
                          }}
                          className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)]"
                        >
                          {TRASH_RETENTION_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <Badge tone={stats.trashCount > 0 ? 'rose' : 'neutral'}>
                          当前回收站 {stats.trashCount} 篇
                        </Badge>
                      </div>

                      {stats.trashCount > 0 && !confirmEmptyTrash && (
                        <Button
                          data-testid="settings-empty-trash-btn"
                          variant="danger"
                          size="xs"
                          onClick={() => setConfirmEmptyTrash(true)}
                        >
                          <Trash2 className="h-3 w-3" />
                          一键清空回收站 ({stats.trashCount})
                        </Button>
                      )}
                    </div>

                    {confirmEmptyTrash && (
                      <div
                        data-testid="confirm-empty-trash-bar"
                        className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs"
                      >
                        <span className="text-[var(--text-primary)]">
                          此操作不可恢复：将永久删除回收站内 <strong>{stats.trashCount}</strong>{' '}
                          篇收藏及其关联离线快照，并将对应原站书签加入忽略名单。
                        </span>
                        <div className="flex items-center gap-2">
                          <Button
                            data-testid="cancel-empty-trash-btn"
                            variant="outline"
                            size="xs"
                            onClick={() => setConfirmEmptyTrash(false)}
                          >
                            取消
                          </Button>
                          <Button
                            data-testid="confirm-empty-trash-btn"
                            variant="danger"
                            size="xs"
                            onClick={async () => {
                              const res = await emptyTrash();
                              if (res.deletedNativeIds && res.deletedNativeIds.length > 0) {
                                await appendIgnoredNativeBookmarkIds(res.deletedNativeIds);
                              }
                              setConfirmEmptyTrash(false);
                              flash(
                                `已一键清空回收站：永久删除 ${res.deletedCount} 篇收藏，释放快照 ${formatBytes(res.freedSnapshotBytes)}`,
                              );
                            }}
                          >
                            确认永久清空
                          </Button>
                        </div>
                      </div>
                    )}
                  </SettingsCard>

                  <SettingsCard
                    title="无服务器多端云同步（WebDAV / GitHub Gist）"
                    description="独立于论坛原站单向同步。支持乐观锁防并发覆盖、20 秒变更防抖自动推送与定时拉取；切换服务保留另一项配置，敏感密钥绝不入导出。"
                    badge={isSyncDirty ? <Badge tone="amber">未保存</Badge> : undefined}
                  >
                    <CloudSyncPanel
                      draft={syncDraft}
                      onChange={(next) => {
                        setSyncTestResult(null);
                        setSyncDraft(next);
                      }}
                      isDirty={isSyncDirty}
                      saving={savingSection === 'sync'}
                      syncing={syncing || syncRuntimeState.status === 'syncing'}
                      activeSyncAction={activeSyncAction}
                      runtimeBanner={
                        syncDraft.provider !== 'none'
                          ? {
                              status: syncRuntimeState.status,
                              lastSuccessAt:
                                syncRuntimeState.lastSuccessAt ?? settings.sync.lastSyncedAt,
                              lastError: syncRuntimeState.lastError,
                              nextAutoSyncAt: syncRuntimeState.nextRetryAt,
                              pendingChanges: Boolean(syncRuntimeState.dirtySince),
                              retryCount: syncRuntimeState.retryCount,
                              openConflictCount,
                              message: syncRuntimeState.lastSummary,
                            }
                          : null
                      }
                      snapshotStats={{
                        snapshotCount: stats.snapshotCount,
                        snapshotCompressedBytes: stats.snapshotCompressedBytes,
                        mediaAssetCount: stats.mediaAssetCount,
                        mediaTotalBytes: stats.mediaTotalBytes,
                      }}
                      testResult={syncTestResult}
                      testing={testingSync}
                      onSave={handleSaveSyncSection}
                      onReset={() => {
                        setSyncDraft({ ...settings.sync });
                        setSyncTestResult(null);
                        setErrorState(null);
                      }}
                      onRunSync={handleRunSync}
                      onTestConnection={handleTestSyncConnection}
                      onDiscoverGists={handleDiscoverGists}
                      onScrollToConflicts={scrollToConflictsSection}
                    />
                  </SettingsCard>

                  <div
                    ref={conflictSectionRef}
                    data-testid="settings-conflict-section"
                    data-highlighted={conflictHighlight ? 'true' : 'false'}
                    className={cn(
                      'rounded-xl transition-shadow duration-300',
                      conflictHighlight &&
                        'ring-2 ring-[var(--warning-text)]/60 ring-offset-2 ring-offset-[var(--bg-base)]',
                    )}
                  >
                    <SettingsCard
                      title="合并冲突与可视化恢复"
                      description="多端同步或备份合并发现并发编辑、同刻分叉或跨端删除时，冲突候选会独立暂存于此，避免覆盖你的本机数据。"
                      badge={
                        openConflictCount > 0 ? (
                          <Badge tone="amber" data-testid="conflict-card-open-badge">
                            {openConflictCount} 项待处理
                          </Badge>
                        ) : (
                          <Badge tone="emerald">无未决冲突</Badge>
                        )
                      }
                    >
                      <MergeConflictPanel
                        conflicts={mergeConflicts}
                        bookmarks={allBookmarksForConflicts}
                        folders={folders}
                        onResolveConflict={(conflictId, resolution, opts) =>
                          resolveMergeConflict(conflictId, resolution, vaultDb, opts)
                        }
                        onExportWithSnapshots={() => handleExportJson(true)}
                        onFeedback={flash}
                      />
                    </SettingsCard>
                  </div>

                  <SettingsCard
                    title="开放数据导入与导出（强制脱敏密钥）"
                    description="导出会自动剥离 LLM API Key、WebDAV 密码与 GitHub Token；合并导入不会覆盖或清空现有离线快照。"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        data-testid="export-json-btn"
                        variant="outline"
                        onClick={() => void handleExportJson(false)}
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出 JSON（轻量元数据）
                      </Button>
                      <Button
                        data-testid="export-json-full-btn"
                        variant="outline"
                        onClick={() => void handleExportJson(true)}
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出 JSON（含压缩快照）
                      </Button>
                      <Button
                        data-testid="export-csv-btn"
                        variant="outline"
                        onClick={handleExportCsv}
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出 CSV (Excel)
                      </Button>
                      <Button
                        data-testid="export-obsidian-btn"
                        variant="outline"
                        onClick={() => void handleExportObsidian()}
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出 Obsidian Markdown
                      </Button>

                      <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-control)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]">
                        <Upload className="h-3.5 w-3.5" />
                        <span>导入 JSON 备份</span>
                        <input
                          data-testid="import-json-input"
                          type="file"
                          accept="application/json"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void handleImportJsonFile(file);
                            e.currentTarget.value = '';
                          }}
                        />
                      </label>
                    </div>

                    {recentImportConflicts !== null && recentImportConflicts > 0 && (
                      <div
                        data-testid="import-conflict-banner"
                        className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-xs text-[var(--warning-text)]"
                      >
                        <span className="flex items-center gap-2">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            本次导入检测到 <strong>{recentImportConflicts}</strong>{' '}
                            条并发编辑或删除冲突，已安全暂存于上方供逐项对比恢复。
                          </span>
                        </span>
                        <Button
                          data-testid="jump-to-conflicts-btn"
                          variant="outline"
                          size="xs"
                          onClick={scrollToConflictsSection}
                        >
                          查看并处理冲突
                        </Button>
                      </div>
                    )}
                  </SettingsCard>
                </section>
              )}

              {/* 页面 7: 帮助与关于 */}
              {activeTab === 'help' && (
                <section data-testid="settings-page-help" className="space-y-4">
                  <HelpCenterPanel
                    appVersion={appVersion}
                    onJumpTab={(target) => handleRequestTabChange(target)}
                    onReplayOnboarding={onReplayOnboarding}
                  />
                </section>
              )}

              {/* 内容管理快捷页：AI 审核台（保留原入口） */}
              {activeTab === 'review' && (
                <section className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                    <span>收藏库已提供免弹窗三栏审核。</span>
                    <Button
                      data-testid="open-vault-review-workspace-btn"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        if (isModal && onClose) {
                          window.location.hash = '#view=review';
                          onClose();
                        } else {
                          window.location.href = browser.runtime.getURL('/vault.html#view=review');
                        }
                      }}
                    >
                      前往三栏审核
                    </Button>
                  </div>
                  <LiveAiReviewUndoBar onUndone={(_res, msg) => flash(msg)} />
                  <AiReviewTable
                    items={reviewItems}
                    folders={folders}
                    onApprove={handleApproveReview}
                    onApproveAll={handleApproveAllReview}
                    onDismiss={handleDismissReview}
                  />
                </section>
              )}

              {/* 内容管理快捷页：分类管理 */}
              {activeTab === 'folders' && (
                <section className="space-y-4">
                  <FolderManagerPanel
                    folders={folders}
                    bookmarks={bookmarks}
                    trashBookmarks={trashBookmarks}
                    rules={settings.rules}
                    onCreateFolder={handleCreateFolderManaged}
                    onUpdateFolder={handleUpdateFolderManaged}
                    onReorderFolders={handleReorderFoldersManaged}
                    onMergeOrDeleteFolder={handleMergeOrDeleteFolderManaged}
                    onDeleteEmptyFolders={handleDeleteEmptyFoldersManaged}
                  />
                </section>
              )}

              {/* 内容管理快捷页：标签管理 */}
              {activeTab === 'tags' && (
                <section className="space-y-4">
                  <TagManagerPanel
                    bookmarks={bookmarks}
                    onRenameOrMerge={handleRenameOrMergeTag}
                    onDeleteTags={handleDeleteTags}
                  />
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
