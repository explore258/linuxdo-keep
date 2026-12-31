import { browser } from 'wxt/browser';
import {
  type AppSettings,
  DEFAULT_READER_PREFS,
  DEFAULT_SETTINGS,
  type ReaderFontFamily,
  type ReaderFontSize,
  type ReaderLineHeight,
  type ReaderParagraphGap,
  type ReaderPrefs,
  type ReaderTheme,
  type ReaderWidth,
} from '@/types';

const SETTINGS_KEY = 'dokeep_settings_v1';

const VALID_FONTS: readonly ReaderFontFamily[] = ['sans', 'serif', 'mono'];
const VALID_FONT_SIZES: readonly ReaderFontSize[] = [15, 17, 19, 21];
const VALID_LINE_HEIGHTS: readonly ReaderLineHeight[] = [1.5, 1.78, 2];
const VALID_PARA_GAPS: readonly ReaderParagraphGap[] = [6, 12, 19];
const VALID_WIDTHS: readonly ReaderWidth[] = [580, 720, 860, 'full'];
const VALID_THEMES: readonly ReaderTheme[] = ['follow', 'dark', 'paper', 'light'];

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
    paragraphGap: VALID_PARA_GAPS.includes(partial.paragraphGap as ReaderParagraphGap)
      ? (partial.paragraphGap as ReaderParagraphGap)
      : DEFAULT_READER_PREFS.paragraphGap,
    contentWidth: VALID_WIDTHS.includes(partial.contentWidth as ReaderWidth)
      ? (partial.contentWidth as ReaderWidth)
      : DEFAULT_READER_PREFS.contentWidth,
    readingTheme: VALID_THEMES.includes(partial.readingTheme as ReaderTheme)
      ? (partial.readingTheme as ReaderTheme)
      : DEFAULT_READER_PREFS.readingTheme,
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
  'llm' | 'privacy' | 'sync' | 'nativeSync' | 'reader'
> & {
  llm?: Partial<AppSettings['llm']>;
  privacy?: Partial<AppSettings['privacy']>;
  sync?: Partial<AppSettings['sync']>;
  nativeSync?: Partial<AppSettings['nativeSync']>;
  reader?: Partial<ReaderPrefs>;
};

export function mergeSettings(partial?: Partial<AppSettings> | null): AppSettings {
  if (!partial) return structuredClone(DEFAULT_SETTINGS);
  return {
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
    sync: {
      ...DEFAULT_SETTINGS.sync,
      ...(partial.sync ?? {}),
    },
    nativeSync: {
      ...DEFAULT_SETTINGS.nativeSync,
      ...(partial.nativeSync ?? {}),
      ignoredBookmarkIds: Array.isArray(partial.nativeSync?.ignoredBookmarkIds)
        ? partial.nativeSync.ignoredBookmarkIds
        : DEFAULT_SETTINGS.nativeSync.ignoredBookmarkIds,
    },
    reader: normalizeReaderPrefs(partial.reader),
    rules: Array.isArray(partial.rules) ? partial.rules : DEFAULT_SETTINGS.rules,
    allowedDomains:
      Array.isArray(partial.allowedDomains) && partial.allowedDomains.length > 0
        ? partial.allowedDomains
        : DEFAULT_SETTINGS.allowedDomains,
  };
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
      reader: { ...current.reader, ...(patch.reader ?? {}) },
    });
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
      ...current.nativeSync,
      ignoredBookmarkIds: merged,
    },
  });
}

/** 导出或云同步配置前强制脱敏所有敏感凭证 */
export function sanitizeSettingsForExport(settings: AppSettings): AppSettings {
  const copy = structuredClone(settings);
  copy.llm.apiKey = '';
  copy.sync.webdavPassword = '';
  copy.sync.gistToken = '';
  return copy;
}
