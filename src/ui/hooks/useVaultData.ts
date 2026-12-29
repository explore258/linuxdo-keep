import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { ensureDefaultFolders, vaultDb } from '@/core/db';
import { getStorageStats } from '@/core/db/repository';
import { getSettings, mergeSettings } from '@/core/settings/store';
import { type AppSettings, DEFAULT_SETTINGS, type StorageStats } from '@/types';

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
  root.style.backgroundColor = isDark ? '#0d1117' : '#f8fafc';
  try {
    window.localStorage.setItem(THEME_SYNC_CACHE_KEY, mode);
  } catch {
    // 忽略受限存储环境
  }
}

export function useVaultBookmarks() {
  return (
    useLiveQuery(async () => {
      await ensureDefaultFolders();
      const all = await vaultDb.bookmarks.orderBy('createdAt').reverse().toArray();
      return all.filter((b) => !b.deletedAt);
    }, []) ?? []
  );
}

export function useVaultTrash() {
  return (
    useLiveQuery(async () => {
      await ensureDefaultFolders();
      const trashed = await vaultDb.bookmarks.filter((b) => Boolean(b.deletedAt)).toArray();
      return trashed.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
    }, []) ?? []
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

export function useVaultStats(): StorageStats {
  return (
    useLiveQuery(() => getStorageStats(), []) ?? {
      bookmarkCount: 0,
      snapshotCount: 0,
      snapshotCompressedBytes: 0,
      snapshotRawChars: 0,
      estimatedHotBytes: 0,
      pendingAiCount: 0,
      reviewAiCount: 0,
      starredCount: 0,
      trashCount: 0,
    }
  );
}

export function useAppSettings() {
  const [settings, setSettingsState] = useState<AppSettings>(() => {
    if (cachedSettings) return cachedSettings;
    const syncTheme = readSyncThemeCache();
    return syncTheme ? { ...DEFAULT_SETTINGS, theme: syncTheme } : DEFAULT_SETTINGS;
  });
  const [loaded, setLoaded] = useState(() => cachedSettings !== null);

  const setSettings = (next: AppSettings) => {
    cachedSettings = next;
    setSettingsState(next);
  };

  useEffect(() => {
    let active = true;
    void getSettings().then((s) => {
      cachedSettings = s;
      if (active) {
        setSettingsState(s);
        setLoaded(true);
      }
    });

    const onStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return;
      const merged = mergeSettings(
        changes[SETTINGS_STORAGE_KEY]?.newValue as Partial<AppSettings> | undefined,
      );
      cachedSettings = merged;
      if (active) {
        setSettingsState(merged);
        setLoaded(true);
      }
    };

    browser.storage?.onChanged?.addListener(onStorageChanged);
    return () => {
      active = false;
      browser.storage?.onChanged?.removeListener(onStorageChanged);
    };
  }, []);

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

  return { settings, setSettings, loaded };
}
