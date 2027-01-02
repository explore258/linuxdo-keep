import { browser } from 'wxt/browser';
import { resetNativeCleanup } from '@/core/sync/native-cleanup-state';
import {
  type AppSettings,
  type AppTheme,
  type DayAppTheme,
  DEFAULT_READER_PREFS,
  DEFAULT_SETTINGS,
  type MediaArchiveConfig,
  type MediaAutoArchiveMode,
  type MediaQualityPreset,
  type NightAppTheme,
  type ReaderFontFamily,
  type ReaderFontSize,
  type ReaderLineHeight,
  type ReaderParagraphGap,
  type ReaderPrefs,
  type ReaderTheme,
  type ReaderWidth,
  type ResolvedAppTheme,
  type ResolvedReaderTheme,
} from '@/types';

const SETTINGS_KEY = 'dokeep_settings_v1';

const VALID_DAY_THEMES: readonly DayAppTheme[] = ['light', 'paper', 'sage', 'mist'];
const VALID_NIGHT_THEMES: readonly NightAppTheme[] = [
  'charcoal',
  'classic-dark',
  'warm-night',
  'forest',
  'oled',
  'nord',
  'dusk',
];
const VALID_APP_THEMES: readonly AppTheme[] = [
  'system',
  ...VALID_DAY_THEMES,
  ...VALID_NIGHT_THEMES,
];
const VALID_FONTS: readonly ReaderFontFamily[] = ['sans', 'serif', 'mono'];
const VALID_FONT_SIZES: readonly ReaderFontSize[] = [15, 17, 19, 21];
const VALID_LINE_HEIGHTS: readonly ReaderLineHeight[] = [1.5, 1.65, 1.78, 2];
const VALID_PARA_GAPS: readonly ReaderParagraphGap[] = [6, 12, 15, 19];
const VALID_WIDTHS: readonly ReaderWidth[] = [580, 720, 820, 860, 'full'];
const VALID_THEMES: readonly ReaderTheme[] = ['follow', ...VALID_NIGHT_THEMES, ...VALID_DAY_THEMES];
export const VALID_AUTO_SYNC_INTERVAL_MINUTES = [5, 15, 30, 60] as const;

export function normalizeAutoSyncIntervalMinutes(raw: unknown): number {
  if (
    typeof raw === 'number' &&
    (VALID_AUTO_SYNC_INTERVAL_MINUTES as readonly number[]).includes(raw)
  ) {
    return raw;
  }
  return DEFAULT_SETTINGS.sync.autoSyncIntervalMinutes ?? 15;
}

export function normalizeAutoSyncDebounceSeconds(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 5 && raw <= 120) {
    return Math.round(raw);
  }
  return DEFAULT_SETTINGS.sync.autoSyncDebounceSeconds ?? 20;
}

const VALID_AUTO_ARCHIVE_MODES: readonly MediaAutoArchiveMode[] = [
  'off',
  'starred',
  'folders',
  'starred-and-folders',
];
const VALID_MEDIA_QUALITY_PRESETS: readonly MediaQualityPreset[] = ['compact', 'balanced', 'high'];

export function normalizeMediaConfig(
  partial?: Partial<MediaArchiveConfig> | null,
): MediaArchiveConfig {
  const raw = partial ?? {};
  const maxImagesRaw =
    typeof raw.maxImagesPerPost === 'number' && Number.isFinite(raw.maxImagesPerPost)
      ? Math.round(raw.maxImagesPerPost)
      : DEFAULT_SETTINGS.media.maxImagesPerPost;
  const softQuotaRaw =
    typeof raw.softQuotaMb === 'number' && Number.isFinite(raw.softQuotaMb)
      ? Math.round(raw.softQuotaMb)
      : DEFAULT_SETTINGS.media.softQuotaMb;

  return {
    autoMode: VALID_AUTO_ARCHIVE_MODES.includes(raw.autoMode as MediaAutoArchiveMode)
      ? (raw.autoMode as MediaAutoArchiveMode)
      : DEFAULT_SETTINGS.media.autoMode,
    autoFolderIds: Array.isArray(raw.autoFolderIds)
      ? Array.from(
          new Set(
            raw.autoFolderIds
              .filter((id): id is string => typeof id === 'string')
              .map((id) => id.trim())
              .filter(Boolean),
          ),
        )
      : [...DEFAULT_SETTINGS.media.autoFolderIds],
    qualityPreset: VALID_MEDIA_QUALITY_PRESETS.includes(raw.qualityPreset as MediaQualityPreset)
      ? (raw.qualityPreset as MediaQualityPreset)
      : DEFAULT_SETTINGS.media.qualityPreset,
    maxImagesPerPost: Math.min(50, Math.max(1, maxImagesRaw)),
    softQuotaMb: Math.min(2048, Math.max(20, softQuotaRaw)),
  };
}

function normalizeSyncConfig(partial?: Partial<AppSettings['sync']> | null): AppSettings['sync'] {
  const raw = partial ?? {};
  const merged: AppSettings['sync'] = {
    ...DEFAULT_SETTINGS.sync,
    ...raw,
    autoSyncEnabled:
      typeof raw.autoSyncEnabled === 'boolean'
        ? raw.autoSyncEnabled
        : (DEFAULT_SETTINGS.sync.autoSyncEnabled ?? false),
    autoSyncIntervalMinutes: normalizeAutoSyncIntervalMinutes(raw.autoSyncIntervalMinutes),
    autoSyncDebounceSeconds: normalizeAutoSyncDebounceSeconds(raw.autoSyncDebounceSeconds),
    syncSnapshots:
      typeof raw.syncSnapshots === 'boolean'
        ? raw.syncSnapshots
        : (DEFAULT_SETTINGS.sync.syncSnapshots ?? false),
    syncMedia:
      typeof raw.syncMedia === 'boolean'
        ? raw.syncMedia
        : (DEFAULT_SETTINGS.sync.syncMedia ?? false),
  };

  if (typeof raw.syncDeviceId === 'string' && raw.syncDeviceId.trim()) {
    merged.syncDeviceId = raw.syncDeviceId.trim();
  } else {
    delete merged.syncDeviceId;
  }
  if (typeof raw.lastRemoteEtag === 'string' && raw.lastRemoteEtag.trim()) {
    merged.lastRemoteEtag = raw.lastRemoteEtag.trim();
  } else {
    delete merged.lastRemoteEtag;
  }
  if (typeof raw.lastRemoteRevision === 'string' && raw.lastRemoteRevision.trim()) {
    merged.lastRemoteRevision = raw.lastRemoteRevision.trim();
  } else {
    delete merged.lastRemoteRevision;
  }
  if (typeof raw.lastSnapshotDigest === 'string' && raw.lastSnapshotDigest.trim()) {
    merged.lastSnapshotDigest = raw.lastSnapshotDigest.trim();
  } else {
    delete merged.lastSnapshotDigest;
  }
  if (typeof raw.lastMediaManifestDigest === 'string' && raw.lastMediaManifestDigest.trim()) {
    merged.lastMediaManifestDigest = raw.lastMediaManifestDigest.trim();
  } else {
    delete merged.lastMediaManifestDigest;
  }

  return merged;
}

/** 规范化全局插件主题：旧版明确 'dark' 保留为 v1.5.0 经典深色，避免升级突变用户外观 */
export function normalizeAppTheme(raw: unknown): AppTheme {
  if (VALID_APP_THEMES.includes(raw as AppTheme)) {
    return raw as AppTheme;
  }
  if (raw === 'dark') {
    return 'classic-dark';
  }
  return DEFAULT_SETTINGS.theme;
}

export function normalizeDayTheme(raw: unknown): DayAppTheme {
  return VALID_DAY_THEMES.includes(raw as DayAppTheme)
    ? (raw as DayAppTheme)
    : DEFAULT_SETTINGS.dayTheme;
}

export function normalizeNightTheme(raw: unknown): NightAppTheme {
  if (VALID_NIGHT_THEMES.includes(raw as NightAppTheme)) {
    return raw as NightAppTheme;
  }
  if (raw === 'dark') return 'classic-dark';
  return DEFAULT_SETTINGS.nightTheme;
}

export function getThemeDisplayName(theme: ResolvedAppTheme): string {
  switch (theme) {
    case 'light':
      return '浅色';
    case 'paper':
      return '暖纸';
    case 'sage':
      return '青瓷护眼';
    case 'mist':
      return '晨雾浅蓝';
    case 'classic-dark':
      return '经典深色';
    case 'warm-night':
      return '暖夜';
    case 'forest':
      return '墨松暗绿';
    case 'oled':
      return '墨砚深黑';
    case 'nord':
      return '极夜冰蓝';
    case 'dusk':
      return '暮紫夜色';
    default:
      return '炭灰';
  }
}

/** 将全局主题解析为实际生效的色板之一（支持日/夜自选预设） */
export function resolveEffectiveAppTheme(
  appTheme: AppTheme | 'dark',
  systemPrefersDark: boolean,
  dayTheme: DayAppTheme = DEFAULT_SETTINGS.dayTheme,
  nightTheme: NightAppTheme = DEFAULT_SETTINGS.nightTheme,
): ResolvedAppTheme {
  const normalized = normalizeAppTheme(appTheme);
  if (normalized === 'system') {
    return systemPrefersDark ? nightTheme : dayTheme;
  }
  return normalized;
}

export function isDayAppTheme(theme: AppTheme | 'dark'): theme is DayAppTheme {
  return VALID_DAY_THEMES.includes(theme as DayAppTheme);
}

export function isNightAppTheme(theme: AppTheme | 'dark'): theme is NightAppTheme {
  return VALID_NIGHT_THEMES.includes(theme as NightAppTheme);
}

export function isAppThemeDark(theme: ResolvedAppTheme): boolean {
  return VALID_NIGHT_THEMES.includes(theme as NightAppTheme);
}

/** 计算日/夜两档快捷切换的目标主题与可读提示 */
export function getDayNightToggleTarget(
  settings: Pick<AppSettings, 'theme' | 'dayTheme' | 'nightTheme'>,
  systemPrefersDark: boolean,
): { current: ResolvedAppTheme; isDark: boolean; target: ResolvedAppTheme; label: string } {
  const day = normalizeDayTheme(settings.dayTheme);
  const night = normalizeNightTheme(settings.nightTheme);
  const current = resolveEffectiveAppTheme(settings.theme, systemPrefersDark, day, night);
  const isDark = isAppThemeDark(current);
  const target: ResolvedAppTheme = isDark ? day : night;
  const label = isDark
    ? `切换为白天模式（${getThemeDisplayName(target)}）`
    : `切换为夜间模式（${getThemeDisplayName(target)}）`;
  return { current, isDark, target, label };
}

/** 规范化阅读主题：保留「跟随插件主题」与五套显式主题，旧版 'dark' 映射到经典深色 */
export function normalizeReaderTheme(raw: unknown): ReaderTheme {
  if (VALID_THEMES.includes(raw as ReaderTheme)) {
    return raw as ReaderTheme;
  }
  if (raw === 'dark') {
    return 'classic-dark';
  }
  return DEFAULT_READER_PREFS.readingTheme;
}

/** 将阅读主题偏好解析为当前实际生效的色板（「跟随」精确跟随当前全局色板） */
export function resolveEffectiveReaderTheme(
  readingTheme: ReaderTheme,
  appTheme: AppTheme | 'dark',
  systemPrefersDark: boolean,
  dayTheme: DayAppTheme = DEFAULT_SETTINGS.dayTheme,
  nightTheme: NightAppTheme = DEFAULT_SETTINGS.nightTheme,
): ResolvedReaderTheme {
  if (readingTheme !== 'follow') return readingTheme;
  return resolveEffectiveAppTheme(appTheme, systemPrefersDark, dayTheme, nightTheme);
}

export function getReaderThemeClass(theme: ResolvedReaderTheme): string {
  switch (theme) {
    case 'classic-dark':
      return 'dokeep-reader-theme-classic-dark';
    case 'paper':
      return 'dokeep-reader-theme-paper';
    case 'light':
      return 'dokeep-reader-theme-light';
    case 'sage':
      return 'dokeep-reader-theme-sage';
    case 'mist':
      return 'dokeep-reader-theme-mist';
    case 'warm-night':
      return 'dokeep-reader-theme-warm-night';
    case 'forest':
      return 'dokeep-reader-theme-forest';
    case 'oled':
      return 'dokeep-reader-theme-oled';
    case 'nord':
      return 'dokeep-reader-theme-nord';
    case 'dusk':
      return 'dokeep-reader-theme-dusk';
    default:
      return 'dokeep-reader-theme-charcoal';
  }
}

export function normalizeReaderPrefs(partial?: Partial<ReaderPrefs> | null): ReaderPrefs {
  if (!partial) return { ...DEFAULT_READER_PREFS };
  return {
    fontFamily: VALID_FONTS.includes(partial.fontFamily as ReaderFontFamily)
      ? (partial.fontFamily as ReaderFontFamily)
      : DEFAULT_READER_PREFS.fontFamily,
    fontSize: VALID_FONT_SIZES.includes(partial.fontSize as ReaderFontSize)
      ? (partial.fontSize as ReaderFontSize)
      : DEFAULT_READER_PREFS.fontSize,
    lineHeight: VALID_LINE_HEIGHTS.includes(partial.lineHeight as ReaderLineHeight)
      ? (partial.lineHeight as ReaderLineHeight)
      : DEFAULT_READER_PREFS.lineHeight,
    paragraphIndent:
      partial.paragraphIndent === 'long' || partial.paragraphIndent === 'all'
        ? partial.paragraphIndent
        : DEFAULT_READER_PREFS.paragraphIndent,
    paragraphGap: VALID_PARA_GAPS.includes(partial.paragraphGap as ReaderParagraphGap)
      ? (partial.paragraphGap as ReaderParagraphGap)
      : DEFAULT_READER_PREFS.paragraphGap,
    contentWidth: VALID_WIDTHS.includes(partial.contentWidth as ReaderWidth)
      ? (partial.contentWidth as ReaderWidth)
      : DEFAULT_READER_PREFS.contentWidth,
    readingTheme: normalizeReaderTheme(partial.readingTheme),
    expandAiSummary:
      typeof partial.expandAiSummary === 'boolean'
        ? partial.expandAiSummary
        : DEFAULT_READER_PREFS.expandAiSummary,
    autoShowOutline:
      typeof partial.autoShowOutline === 'boolean'
        ? partial.autoShowOutline
        : DEFAULT_READER_PREFS.autoShowOutline,
    rememberReadingPosition:
      typeof partial.rememberReadingPosition === 'boolean'
        ? partial.rememberReadingPosition
        : DEFAULT_READER_PREFS.rememberReadingPosition,
  };
}

export type SettingsPatch = Omit<
  Partial<AppSettings>,
  'llm' | 'privacy' | 'sync' | 'nativeSync' | 'media' | 'reader'
> & {
  llm?: Partial<AppSettings['llm']>;
  privacy?: Partial<AppSettings['privacy']>;
  sync?: Partial<AppSettings['sync']>;
  nativeSync?: Partial<AppSettings['nativeSync']>;
  media?: Partial<MediaArchiveConfig>;
  reader?: Partial<ReaderPrefs>;
};

export function mergeSettings(partial?: Partial<AppSettings> | null): AppSettings {
  if (!partial) return structuredClone(DEFAULT_SETTINGS);
  const normalizedTheme = normalizeAppTheme(partial.theme);
  const rawDay = partial.dayTheme;
  const rawNight = partial.nightTheme;
  // 若旧配置是固定主题且尚未显式保存对应档位预设，自动迁移到对应档以保留用户当前色板
  const dayTheme: DayAppTheme = VALID_DAY_THEMES.includes(rawDay as DayAppTheme)
    ? (rawDay as DayAppTheme)
    : VALID_DAY_THEMES.includes(normalizedTheme as DayAppTheme)
      ? (normalizedTheme as DayAppTheme)
      : DEFAULT_SETTINGS.dayTheme;
  const nightTheme: NightAppTheme = VALID_NIGHT_THEMES.includes(rawNight as NightAppTheme)
    ? (rawNight as NightAppTheme)
    : VALID_NIGHT_THEMES.includes(normalizedTheme as NightAppTheme)
      ? (normalizedTheme as NightAppTheme)
      : DEFAULT_SETTINGS.nightTheme;
  const merged: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...partial,
    llm: {
      ...DEFAULT_SETTINGS.llm,
      ...(partial.llm ?? {}),
    },
    privacy: {
      ...DEFAULT_SETTINGS.privacy,
      ...(partial.privacy ?? {}),
    },
    sync: normalizeSyncConfig(partial.sync),
    nativeSync: {
      ...DEFAULT_SETTINGS.nativeSync,
      ...(partial.nativeSync ?? {}),
      ignoredBookmarkIds: Array.isArray(partial.nativeSync?.ignoredBookmarkIds)
        ? partial.nativeSync.ignoredBookmarkIds
        : DEFAULT_SETTINGS.nativeSync.ignoredBookmarkIds,
    },
    media: normalizeMediaConfig(partial.media),
    reader: normalizeReaderPrefs(partial.reader),
    theme: normalizedTheme,
    dayTheme,
    nightTheme,
    rules: Array.isArray(partial.rules) ? partial.rules : DEFAULT_SETTINGS.rules,
    allowedDomains:
      Array.isArray(partial.allowedDomains) && partial.allowedDomains.length > 0
        ? partial.allowedDomains
        : DEFAULT_SETTINGS.allowedDomains,
  };
  if (typeof partial.onboardingDismissed === 'boolean') {
    merged.onboardingDismissed = partial.onboardingDismissed;
  } else {
    delete merged.onboardingDismissed;
  }
  if (
    typeof partial.onboardingCompletedAt === 'number' &&
    Number.isFinite(partial.onboardingCompletedAt)
  ) {
    merged.onboardingCompletedAt = partial.onboardingCompletedAt;
  } else {
    delete merged.onboardingCompletedAt;
  }
  return merged;
}

let settingsWriteQueue: Promise<unknown> = Promise.resolve();
let pendingSettingsWrites = 0;

export function isSettingsWritePending(): boolean {
  return pendingSettingsWrites > 0;
}

function enqueueSettingsWrite<T>(task: () => Promise<T>): Promise<T> {
  pendingSettingsWrites += 1;
  const run = settingsWriteQueue.then(task, task);
  const finalized = run.finally(() => {
    pendingSettingsWrites = Math.max(0, pendingSettingsWrites - 1);
  });
  settingsWriteQueue = finalized.then(
    () => undefined,
    () => undefined,
  );
  return finalized;
}

export async function getSettings(): Promise<AppSettings> {
  const result = await browser.storage.local.get(SETTINGS_KEY);
  const raw = result[SETTINGS_KEY] as Partial<AppSettings> | undefined;
  return mergeSettings(raw);
}

export async function saveSettings(next: AppSettings): Promise<AppSettings> {
  return enqueueSettingsWrite(async () => {
    const merged = mergeSettings(next);
    await resetNativeCleanup();
    await browser.storage.local.set({ [SETTINGS_KEY]: merged });
    return merged;
  });
}

export async function patchSettings(patch: SettingsPatch): Promise<AppSettings> {
  return enqueueSettingsWrite(async () => {
    const current = await getSettings();
    const next = mergeSettings({
      ...current,
      ...patch,
      llm: { ...current.llm, ...(patch.llm ?? {}) },
      privacy: { ...current.privacy, ...(patch.privacy ?? {}) },
      sync: { ...current.sync, ...(patch.sync ?? {}) },
      nativeSync: { ...current.nativeSync, ...(patch.nativeSync ?? {}) },
      media: { ...current.media, ...(patch.media ?? {}) },
      reader: { ...current.reader, ...(patch.reader ?? {}) },
    });
    if (
      current.nativeSync.baseOrigin !== next.nativeSync.baseOrigin ||
      current.nativeSync.username.trim().toLowerCase() !==
        next.nativeSync.username.trim().toLowerCase()
    ) {
      await resetNativeCleanup();
    }
    await browser.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  });
}

/** 记录在 DoKeep 中被永久删除的原生书签 ID，防止后续增量同步复活 */
export async function appendIgnoredNativeBookmarkIds(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const current = await getSettings();
  const merged = Array.from(new Set([...current.nativeSync.ignoredBookmarkIds, ...ids]));
  if (merged.length === current.nativeSync.ignoredBookmarkIds.length) return;
  await patchSettings({
    nativeSync: {
      ignoredBookmarkIds: merged,
    },
  });
}

/** 导出或云同步配置前强制脱敏所有敏感凭证与本机同步跟踪态 */
export function sanitizeSettingsForExport(settings: AppSettings): AppSettings {
  const copy = structuredClone(settings);
  copy.llm.apiKey = '';
  copy.sync.webdavPassword = '';
  copy.sync.gistToken = '';
  delete copy.sync.lastRemoteEtag;
  delete copy.sync.lastRemoteRevision;
  delete copy.sync.lastSnapshotDigest;
  delete copy.sync.lastMediaManifestDigest;
  delete copy.sync.syncDeviceId;
  return copy;
}
