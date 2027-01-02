import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { ensureDefaultFolders, vaultDb } from '@/core/db';
import { getStorageStats, summarizeBookmarks } from '@/core/db/repository';
import {
  getSettings,
  isAppThemeDark,
  isSettingsWritePending,
  mergeSettings,
  normalizeAppTheme,
  resolveEffectiveAppTheme,
} from '@/core/settings/store';
import {
  type AppSettings,
  type BookmarkRecord,
  DEFAULT_SETTINGS,
  type ResolvedAppTheme,
} from '@/types';

const SETTINGS_STORAGE_KEY = 'dokeep_settings_v1';
const THEME_SYNC_CACHE_KEY = 'dokeep_theme_v1';
const DAY_THEME_CACHE_KEY = 'dokeep_day_theme_v1';
const NIGHT_THEME_CACHE_KEY = 'dokeep_night_theme_v1';
// 模块级内存缓存：弹窗等子组件再次挂载 useAppSettings 时零延迟拿到真实配置，彻底杜绝闪黑屏
let cachedSettings: AppSettings | null = null;

const THEME_BG_MAP: Record<ResolvedAppTheme, string> = {
  charcoal: '#1c1e20',
  'classic-dark': '#10161e',
  'warm-night': '#221f1a',
  forest: '#141d1a',
  oled: '#0b0d0f',
  nord: '#2b313e',
  dusk: '#1d1b29',
  paper: '#e9dfca',
  light: '#f8fafc',
  sage: '#edf4ef',
  mist: '#eef3f9',
};

function readSyncThemeCache(): AppSettings['theme'] | null {
  try {
    const raw = window.localStorage.getItem(THEME_SYNC_CACHE_KEY);
    if (!raw) return null;
    return normalizeAppTheme(raw);
  } catch {
    return null;
  }
}

function applyDocumentTheme(
  mode: AppSettings['theme'],
  dayTheme: AppSettings['dayTheme'] = DEFAULT_SETTINGS.dayTheme,
  nightTheme: AppSettings['nightTheme'] = DEFAULT_SETTINGS.nightTheme,
): void {
  const root = document.documentElement;
  const prefersDark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const resolved = resolveEffectiveAppTheme(mode, prefersDark, dayTheme, nightTheme);
  const isDark = isAppThemeDark(resolved);
  root.dataset.appTheme = resolved;
  root.classList.toggle('dark', isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
  root.style.backgroundColor = THEME_BG_MAP[resolved];
  try {
    window.localStorage.setItem(THEME_SYNC_CACHE_KEY, normalizeAppTheme(mode));
    window.localStorage.setItem(DAY_THEME_CACHE_KEY, dayTheme);
    window.localStorage.setItem(NIGHT_THEME_CACHE_KEY, nightTheme);
  } catch {
    // 忽略受限存储环境
  }
}

const emptyLibrary = {
  bookmarks: [] as BookmarkRecord[],
  trashBookmarks: [] as BookmarkRecord[],
  stats: summarizeBookmarks([]),
};

export function useVaultLibrary(detailed = false) {
  return (
    useLiveQuery(async () => {
      // 一次 getAll 替代逆序游标、回收站全表扫描和重复的统计查询。
      const all = await vaultDb.bookmarks.toArray();
      const bookmarks: BookmarkRecord[] = [];
      const trashBookmarks: BookmarkRecord[] = [];
      for (const b of all) (b.deletedAt ? trashBookmarks : bookmarks).push(b);
      bookmarks.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
      trashBookmarks.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
      const stats = detailed ? await getStorageStats(vaultDb, all) : summarizeBookmarks(all);
      return { bookmarks, trashBookmarks, stats };
    }, [detailed]) ?? emptyLibrary
  );
}

export function useVaultFolders() {
  return (
    useLiveQuery(async () => {
      await ensureDefaultFolders();
      return vaultDb.folders.orderBy('order').toArray();
    }, []) ?? []
  );
}

export function useAppSettings() {
  const [settings, setSettingsState] = useState<AppSettings>(() => {
    if (cachedSettings) return cachedSettings;
    const syncTheme = readSyncThemeCache();
    return syncTheme ? { ...DEFAULT_SETTINGS, theme: syncTheme } : DEFAULT_SETTINGS;
  });
  const [loaded, setLoaded] = useState(() => cachedSettings !== null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  const setSettings = (next: AppSettings) => {
    cachedSettings = next;
    setLoadError(null);
    setSettingsState(next);
  };

  const retryLoad = useCallback(() => {
    setLoadError(null);
    setLoadAttempt((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void loadAttempt;
    getSettings()
      .then((s) => {
        cachedSettings = s;
        if (active) {
          setLoadError(null);
          setSettingsState(s);
          setLoaded(true);
        }
      })
      .catch((err) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message : '读取本地配置失败';
        setLoadError(msg || '读取本地配置失败');
        setLoaded(false);
      });

    const onStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return;
      // 本页仍有连续排队的乐观写入（如快速连点 Aa 多项开关）时，忽略中间态回推防界面闪烁
      if (isSettingsWritePending()) return;
      const merged = mergeSettings(
        changes[SETTINGS_STORAGE_KEY]?.newValue as Partial<AppSettings> | undefined,
      );
      cachedSettings = merged;
      if (active) {
        setLoadError(null);
        setSettingsState(merged);
        setLoaded(true);
      }
    };

    browser.storage?.onChanged?.addListener(onStorageChanged);
    return () => {
      active = false;
      browser.storage?.onChanged?.removeListener(onStorageChanged);
    };
  }, [loadAttempt]);

  // 仅在真实配置加载完成后才应用并镜像主题，避免新挂载弹窗抢刷，同时响应系统深浅色切换
  useEffect(() => {
    if (!loaded) return;
    applyDocumentTheme(settings.theme, settings.dayTheme, settings.nightTheme);

    if (settings.theme !== 'system' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () =>
      applyDocumentTheme('system', settings.dayTheme, settings.nightTheme);
    media.addEventListener?.('change', onSystemThemeChange);
    return () => {
      media.removeEventListener?.('change', onSystemThemeChange);
    };
  }, [loaded, settings.theme, settings.dayTheme, settings.nightTheme]);

  return { settings, setSettings, loaded, loadError, retryLoad };
}

/** 响应式监听系统 prefers-color-scheme: dark，供旧版「跟随」阅读主题动态解析使用 */
export function useSystemPrefersDark(): boolean {
  const [prefersDark, setPrefersDark] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setPrefersDark(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => {
      media.removeEventListener?.('change', sync);
    };
  }, []);

  return prefersDark;
}
