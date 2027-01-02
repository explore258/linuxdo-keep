import { browser } from 'wxt/browser';
import { type VaultDatabase, vaultDb } from '@/core/db';
import {
  getSettings,
  normalizeAutoSyncDebounceSeconds,
  normalizeAutoSyncIntervalMinutes,
  patchSettings,
} from '@/core/settings/store';
import type { SyncAdapter } from '@/core/sync/adapter';
import { executeSmartCloudSync, type SmartSyncRunResult } from '@/core/sync/coordinator';
import { registerLocalSyncMutationListener } from '@/core/sync/mutation-signal';
import {
  getSyncRuntimeState,
  patchSyncRuntimeState,
  setSyncRuntimeState,
} from '@/core/sync/runtime-state';
import type { AppSettings, SyncRuntimeState } from '@/types';

export const CLOUD_SYNC_PERIODIC_ALARM = 'dokeep-cloud-sync-periodic';
export const CLOUD_SYNC_DEBOUNCE_ALARM = 'dokeep-cloud-sync-debounce';
export const CLOUD_SYNC_BACKOFF_ALARM = 'dokeep-cloud-sync-backoff';

const STALE_PULL_WINDOW_MS = 30_000;
const BACKOFF_MINUTES = [1, 5, 15, 30] as const;

export function isCloudSyncConfigured(sync: AppSettings['sync']): boolean {
  if (sync.provider === 'webdav') {
    return Boolean(sync.webdavUrl.trim());
  }
  if (sync.provider === 'gist') {
    return Boolean(sync.gistToken.trim());
  }
  return false;
}

export class CloudSyncManager {
  private runningPromise: Promise<SmartSyncRunResult> | null = null;
  private queuedDirection: 'push' | 'pull' | 'merge' | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private initialized = false;
  private readonly db: VaultDatabase;
  private readonly adapterFactory?: (settings: AppSettings) => SyncAdapter;

  constructor(options?: {
    db?: VaultDatabase;
    adapterFactory?: (settings: AppSettings) => SyncAdapter;
  }) {
    this.db = options?.db ?? vaultDb;
    this.adapterFactory = options?.adapterFactory;
  }

  init(): void {
    if (this.initialized) return;
    this.initialized = true;

    registerLocalSyncMutationListener((reason) => {
      void this.markLocalDirty(reason);
    });

    try {
      browser.alarms?.onAlarm?.addListener((alarm) => {
        if (
          alarm.name === CLOUD_SYNC_PERIODIC_ALARM ||
          alarm.name === CLOUD_SYNC_DEBOUNCE_ALARM ||
          alarm.name === CLOUD_SYNC_BACKOFF_ALARM
        ) {
          void this.handleAlarm(alarm.name);
        }
      });
    } catch {
      // 单元测试或无 alarms 环境忽略
    }

    try {
      browser.storage?.onChanged?.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        if (!Object.hasOwn(changes, 'dokeep_settings_v1')) return;
        void getSettings()
          .then((settings) => this.reconcileAlarms(settings))
          .catch(() => undefined);
      });
    } catch {
      // ignore
    }

    void getSettings()
      .then(async (settings) => {
        await this.reconcileAlarms(settings);
        await this.triggerIfStale();
      })
      .catch(() => undefined);
  }

  async reconcileAlarms(settings: AppSettings): Promise<void> {
    const alarmsApi = browser.alarms;
    if (!alarmsApi) return;

    const enabled = Boolean(settings.sync.autoSyncEnabled) && isCloudSyncConfigured(settings.sync);
    if (!enabled) {
      await Promise.allSettled([
        alarmsApi.clear(CLOUD_SYNC_PERIODIC_ALARM),
        alarmsApi.clear(CLOUD_SYNC_DEBOUNCE_ALARM),
        alarmsApi.clear(CLOUD_SYNC_BACKOFF_ALARM),
      ]);
      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      if (settings.sync.provider === 'none') {
        await setSyncRuntimeState({ status: 'idle', retryCount: 0 });
      }
      return;
    }

    const periodInMinutes = normalizeAutoSyncIntervalMinutes(settings.sync.autoSyncIntervalMinutes);
    try {
      const existing = await alarmsApi.get(CLOUD_SYNC_PERIODIC_ALARM);
      if (!existing || existing.periodInMinutes !== periodInMinutes) {
        await alarmsApi.create(CLOUD_SYNC_PERIODIC_ALARM, {
          delayInMinutes: periodInMinutes,
          periodInMinutes,
        });
      }
    } catch {
      // ignore alarm errors in restricted environments
    }
  }

  async markLocalDirty(_reason = 'local-write'): Promise<void> {
    const settings = await getSettings();
    if (!settings.sync.autoSyncEnabled || !isCloudSyncConfigured(settings.sync)) {
      return;
    }

    const now = Date.now();
    const prev = await getSyncRuntimeState();
    if (prev.status !== 'syncing') {
      await patchSyncRuntimeState({
        status: 'pending',
        dirtySince: prev.dirtySince ?? now,
      });
    } else if (!prev.dirtySince) {
      await patchSyncRuntimeState({ dirtySince: now });
    }

    const debounceSec = normalizeAutoSyncDebounceSeconds(settings.sync.autoSyncDebounceSeconds);
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow('merge', { automatic: true });
    }, debounceSec * 1000);

    // 兜底 1 分钟 MV3 Alarm，防止 Service Worker 在 20 秒防抖窗口期间休眠丢失待推送任务
    try {
      await browser.alarms?.create(CLOUD_SYNC_DEBOUNCE_ALARM, { delayInMinutes: 1 });
    } catch {
      // ignore
    }
  }

  async triggerIfStale(): Promise<{ triggered: boolean }> {
    const settings = await getSettings();
    if (!settings.sync.autoSyncEnabled || !isCloudSyncConfigured(settings.sync)) {
      return { triggered: false };
    }
    const runtime = await getSyncRuntimeState();
    if (this.runningPromise) {
      return { triggered: false };
    }
    const now = Date.now();
    const hasPendingDirty = typeof runtime.dirtySince === 'number' && runtime.dirtySince > 0;
    const lastSuccess = runtime.lastSuccessAt ?? settings.sync.lastSyncedAt ?? 0;
    const isStale = now - lastSuccess >= STALE_PULL_WINDOW_MS;
    if (!hasPendingDirty && !isStale) {
      return { triggered: false };
    }
    void this.syncNow('merge', { automatic: true });
    return { triggered: true };
  }

  private async handleAlarm(name: string): Promise<void> {
    const settings = await getSettings();
    if (!settings.sync.autoSyncEnabled || !isCloudSyncConfigured(settings.sync)) {
      await this.reconcileAlarms(settings);
      return;
    }
    if (name === CLOUD_SYNC_DEBOUNCE_ALARM) {
      const runtime = await getSyncRuntimeState();
      if (!runtime.dirtySince) return;
    }
    await this.syncNow('merge', { automatic: true });
  }

  async syncNow(
    direction: 'push' | 'pull' | 'merge',
    options?: { automatic?: boolean },
  ): Promise<SmartSyncRunResult> {
    if (this.runningPromise) {
      // 合并并发请求为至多一次后续补跑（merge 优先级高于单向）
      if (this.queuedDirection !== 'merge') {
        this.queuedDirection =
          this.queuedDirection && this.queuedDirection !== direction ? 'merge' : direction;
      }
      return this.runningPromise;
    }

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    void browser.alarms?.clear(CLOUD_SYNC_DEBOUNCE_ALARM).catch?.(() => undefined);
    if (!options?.automatic) {
      void browser.alarms?.clear(CLOUD_SYNC_BACKOFF_ALARM).catch?.(() => undefined);
    }

    const run = this.executeSingleFlight(direction, Boolean(options?.automatic));
    this.runningPromise = run;
    try {
      return await run;
    } finally {
      this.runningPromise = null;
      const followUp = this.queuedDirection;
      this.queuedDirection = null;
      if (followUp) {
        void this.syncNow(followUp, { automatic: true });
      }
    }
  }

  private async executeSingleFlight(
    direction: 'push' | 'pull' | 'merge',
    automatic: boolean,
  ): Promise<SmartSyncRunResult> {
    const settings = await getSettings();
    const now = Date.now();
    const prevState = await getSyncRuntimeState();

    await patchSyncRuntimeState({
      status: 'syncing',
      lastAttemptAt: now,
      lastDirection: direction,
    });

    const result = await executeSmartCloudSync({
      direction,
      settings,
      db: this.db,
      adapter: this.adapterFactory?.(settings),
      onPersistSync: async (nextSync) => {
        await patchSettings({ sync: nextSync });
      },
    });

    if (result.ok) {
      const openConflicts = result.openConflictCount ?? 0;
      const nextState: SyncRuntimeState = {
        status: openConflicts > 0 ? 'conflict' : 'synced',
        dirtySince: undefined,
        lastAttemptAt: now,
        lastSuccessAt: Date.now(),
        lastDirection: direction,
        lastSummary: result.message,
        lastError: undefined,
        retryCount: 0,
        nextRetryAt: undefined,
        openConflictCount: openConflicts,
        snapshotsSyncedCount: (result.snapshotsPulled ?? 0) + (result.snapshotsPushed ?? 0),
      };
      await setSyncRuntimeState(nextState);
      void browser.alarms?.clear(CLOUD_SYNC_BACKOFF_ALARM).catch?.(() => undefined);
      return result;
    }

    const nextRetryCount = prevState.retryCount + 1;
    const backoffMin =
      BACKOFF_MINUTES[Math.min(nextRetryCount - 1, BACKOFF_MINUTES.length - 1)] ?? 30;
    const shouldScheduleBackoff =
      Boolean(settings.sync.autoSyncEnabled) && isCloudSyncConfigured(settings.sync);
    const nextRetryAt = shouldScheduleBackoff ? Date.now() + backoffMin * 60_000 : undefined;

    await setSyncRuntimeState({
      status: result.isOfflineError ? 'offline' : 'error',
      dirtySince: prevState.dirtySince ?? (direction !== 'pull' ? now : undefined),
      lastAttemptAt: now,
      lastSuccessAt: prevState.lastSuccessAt,
      lastDirection: direction,
      lastSummary: prevState.lastSummary,
      lastError: result.message,
      retryCount: nextRetryCount,
      nextRetryAt,
      openConflictCount: result.openConflictCount ?? prevState.openConflictCount,
    });

    if (shouldScheduleBackoff && (automatic || result.isOfflineError)) {
      try {
        await browser.alarms?.create(CLOUD_SYNC_BACKOFF_ALARM, { delayInMinutes: backoffMin });
      } catch {
        // ignore
      }
    }

    return result;
  }

  /** 仅测试用：清理定时器 */
  disposeForTest(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.queuedDirection = null;
  }
}

export const defaultCloudSyncManager = new CloudSyncManager();
