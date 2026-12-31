import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { ensureDefaultFolders, vaultDb } from '@/core/db';
import { getStorageStats, summarizeBookmarks } from '@/core/db/repository';
import { getSettings, isSettingsWritePending, mergeSettings } from '@/core/settings/store';
import { type AppSettings, type BookmarkRecord, DEFAULT_SETTINGS } from '@/types';

const SETTINGS_STORAGE_KEY = 'dokeep_settings_v1';
const THEME_SYNC_CACHE_KEY = 'dokeep_theme_v1';
// 模块级内存缓存：弹窗等子组件再次挂载 useAppSettings 时零延迟拿到真实配置，彻底杜绝闪黑屏
let cachedSettings: AppSettings | null = null;

function readSyncThemeCache(): AppSettings['theme'] | null {
  try {
    const raw = window.localStorage.getItem(THEME_SYNC_CACHE_KEY);
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw;
    return null;
  } catch {
    return null;
  }
}

function applyDocumentTheme(mode: AppSettings['theme']): void {
  const root = document.documentElement;
  const isDark =
    mode === 'dark' ||
    (mode !== 'light' && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
  root.classList.toggle('dark', isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
  root.style.backgroundColor = isDark ? '#10161e' : '#f8fafc';
  try {
    window.localStorage.setItem(THEME_SYNC_CACHE_KEY, mode);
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
    applyDocumentTheme(settings.theme);

    if (settings.theme !== 'system' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => applyDocumentTheme('system');
    media.addEventListener?.('change', onSystemThemeChange);
    return () => {
      media.removeEventListener?.('change', onSystemThemeChange);
    };
  }, [loaded, settings.theme]);

  return { settings, setSettings, loaded, loadError, retryLoad };
}
