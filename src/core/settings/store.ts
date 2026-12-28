import { browser } from 'wxt/browser';
import { type AppSettings, DEFAULT_SETTINGS } from '@/types';

const SETTINGS_KEY = 'dokeep_settings_v1';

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
    rules: Array.isArray(partial.rules) ? partial.rules : DEFAULT_SETTINGS.rules,
    allowedDomains:
      Array.isArray(partial.allowedDomains) && partial.allowedDomains.length > 0
        ? partial.allowedDomains
        : DEFAULT_SETTINGS.allowedDomains,
  };
}

export async function getSettings(): Promise<AppSettings> {
  const result = await browser.storage.local.get(SETTINGS_KEY);
  const raw = result[SETTINGS_KEY] as Partial<AppSettings> | undefined;
  return mergeSettings(raw);
}

export async function saveSettings(next: AppSettings): Promise<AppSettings> {
  const merged = mergeSettings(next);
  await browser.storage.local.set({ [SETTINGS_KEY]: merged });
  return merged;
}

export async function patchSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const next = mergeSettings({
    ...current,
    ...patch,
    llm: { ...current.llm, ...(patch.llm ?? {}) },
    privacy: { ...current.privacy, ...(patch.privacy ?? {}) },
    sync: { ...current.sync, ...(patch.sync ?? {}) },
  });
  return saveSettings(next);
}

/** 导出或云同步配置前强制脱敏所有敏感凭证 */
export function sanitizeSettingsForExport(settings: AppSettings): AppSettings {
  const copy = structuredClone(settings);
  copy.llm.apiKey = '';
  copy.sync.webdavPassword = '';
  copy.sync.gistToken = '';
  return copy;
}
