export const SEARCH_HISTORY_STORAGE_KEY = 'dokeep_search_history_v1';
export const MAX_SEARCH_HISTORY = 8;

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function normalizeHistoryList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_SEARCH_HISTORY) break;
  }
  return result;
}

function writeHistoryList(items: string[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    if (items.length === 0) {
      storage.removeItem(SEARCH_HISTORY_STORAGE_KEY);
    } else {
      storage.setItem(SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(items));
    }
  } catch {
    // 隐私模式或存储配额受限时静默降级
  }
}

export function getSearchHistory(): string[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SEARCH_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    return normalizeHistoryList(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function pushSearchHistory(query: string): string[] {
  const trimmed = query.trim();
  const current = getSearchHistory();
  if (!trimmed) return current;

  const lower = trimmed.toLowerCase();
  const next = [trimmed, ...current.filter((item) => item.toLowerCase() !== lower)].slice(
    0,
    MAX_SEARCH_HISTORY,
  );
  writeHistoryList(next);
  return next;
}

export function removeSearchHistory(query: string): string[] {
  const trimmed = query.trim();
  const current = getSearchHistory();
  if (!trimmed) return current;

  const lower = trimmed.toLowerCase();
  const next = current.filter((item) => item !== trimmed && item.toLowerCase() !== lower);
  writeHistoryList(next);
  return next;
}

export function clearSearchHistory(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(SEARCH_HISTORY_STORAGE_KEY);
  } catch {
    // 静默忽略隐私模式异常
  }
}
