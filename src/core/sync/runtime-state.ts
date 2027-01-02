import { browser } from 'wxt/browser';
import type { SyncRuntimeState } from '@/types';

export const CLOUD_SYNC_STATE_KEY = 'dokeep_cloud_sync_state_v1';

export const DEFAULT_SYNC_RUNTIME_STATE: SyncRuntimeState = {
  status: 'idle',
  retryCount: 0,
};

function normalizeRuntimeState(raw: unknown): SyncRuntimeState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SYNC_RUNTIME_STATE };
  }
  const obj = raw as Partial<SyncRuntimeState>;
  const validStatus =
    obj.status === 'idle' ||
    obj.status === 'syncing' ||
    obj.status === 'synced' ||
    obj.status === 'pending' ||
    obj.status === 'conflict' ||
    obj.status === 'error' ||
    obj.status === 'offline'
      ? obj.status
      : 'idle';
  return {
    status: validStatus,
    dirtySince: typeof obj.dirtySince === 'number' ? obj.dirtySince : undefined,
    lastAttemptAt: typeof obj.lastAttemptAt === 'number' ? obj.lastAttemptAt : undefined,
    lastSuccessAt: typeof obj.lastSuccessAt === 'number' ? obj.lastSuccessAt : undefined,
    lastDirection:
      obj.lastDirection === 'push' || obj.lastDirection === 'pull' || obj.lastDirection === 'merge'
        ? obj.lastDirection
        : undefined,
    lastSummary: typeof obj.lastSummary === 'string' ? obj.lastSummary : undefined,
    lastError: typeof obj.lastError === 'string' ? obj.lastError : undefined,
    retryCount:
      typeof obj.retryCount === 'number' && Number.isFinite(obj.retryCount) && obj.retryCount >= 0
        ? Math.floor(obj.retryCount)
        : 0,
    nextRetryAt: typeof obj.nextRetryAt === 'number' ? obj.nextRetryAt : undefined,
    openConflictCount:
      typeof obj.openConflictCount === 'number' && obj.openConflictCount >= 0
        ? Math.floor(obj.openConflictCount)
        : undefined,
    snapshotsSyncedCount:
      typeof obj.snapshotsSyncedCount === 'number' && obj.snapshotsSyncedCount >= 0
        ? Math.floor(obj.snapshotsSyncedCount)
        : undefined,
  };
}

export async function getSyncRuntimeState(): Promise<SyncRuntimeState> {
  try {
    const res = await browser.storage.local.get(CLOUD_SYNC_STATE_KEY);
    return normalizeRuntimeState(res?.[CLOUD_SYNC_STATE_KEY]);
  } catch {
    return { ...DEFAULT_SYNC_RUNTIME_STATE };
  }
}

export async function setSyncRuntimeState(state: SyncRuntimeState): Promise<SyncRuntimeState> {
  const normalized = normalizeRuntimeState(state);
  try {
    await browser.storage.local.set({ [CLOUD_SYNC_STATE_KEY]: normalized });
  } catch {
    // 忽略测试环境或存储暂不可用
  }
  return normalized;
}

export async function patchSyncRuntimeState(
  patch: Partial<SyncRuntimeState>,
): Promise<SyncRuntimeState> {
  const current = await getSyncRuntimeState();
  return setSyncRuntimeState({
    ...current,
    ...patch,
  });
}

export function subscribeSyncRuntimeState(listener: (state: SyncRuntimeState) => void): () => void {
  const onChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
    if (areaName !== 'local') return;
    if (!Object.hasOwn(changes, CLOUD_SYNC_STATE_KEY)) return;
    listener(normalizeRuntimeState(changes[CLOUD_SYNC_STATE_KEY]?.newValue));
  };
  try {
    browser.storage?.onChanged?.addListener(onChanged);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      browser.storage?.onChanged?.removeListener(onChanged);
    } catch {
      // ignore
    }
  };
}
