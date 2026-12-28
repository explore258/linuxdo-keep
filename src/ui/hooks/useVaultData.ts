import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { ensureDefaultFolders, vaultDb } from '@/core/db';
import { getStorageStats } from '@/core/db/repository';
import { getSettings } from '@/core/settings/store';
import { type AppSettings, DEFAULT_SETTINGS, type StorageStats } from '@/types';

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
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    void getSettings().then((s) => {
      if (active) {
        setSettings(s);
        setLoaded(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const apply = (mode: AppSettings['theme']) => {
      if (mode === 'dark') {
        root.classList.add('dark');
      } else if (mode === 'light') {
        root.classList.remove('dark');
      } else {
        const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
        root.classList.toggle('dark', Boolean(prefersDark));
      }
    };
    apply(settings.theme);
  }, [settings.theme]);

  return { settings, setSettings, loaded };
}
