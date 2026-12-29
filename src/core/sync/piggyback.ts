import type { NativeBookmarkSyncConfig } from '@/types';

export const PIGGYBACK_LOCK = 'dokeep_piggyback_lock_v1';

// 页面先判断，避免无谓唤醒后台。后台拿到执行权后再次核对最新配置与跨页锁。
export function isPiggybackDue(
  cfg: Partial<NativeBookmarkSyncConfig> | undefined,
  origin: string,
  lock: unknown,
  now = Date.now(),
): boolean {
  if (
    !cfg?.autoSyncEnabled ||
    origin !== (cfg.baseOrigin || 'https://linux.do').trim().replace(/\/+$/, '')
  )
    return false;
  const hours =
    typeof cfg.cooldownHours === 'number' && cfg.cooldownHours > 0 ? cfg.cooldownHours : 24;
  if (cfg.lastSyncedAt && now - cfg.lastSyncedAt < hours * 3600000) return false;
  return !(typeof lock === 'number' && lock > 0 && now - lock < 5 * 60000);
}
