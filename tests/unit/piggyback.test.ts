import { describe, expect, it } from 'vitest';
import { isPiggybackDue } from '@/core/sync/piggyback';

describe('顺风车自动同步触发条件', () => {
  const origin = 'https://linux.do';
  const now = Date.UTC(2026, 0, 2);
  const config = { autoSyncEnabled: true, baseOrigin: `${origin}/` };
  it('未开启或站点不匹配时不触发', () => {
    expect(isPiggybackDue(undefined, origin, 0, now)).toBe(false);
    expect(isPiggybackDue({ ...config, autoSyncEnabled: false }, origin, 0, now)).toBe(false);
    expect(isPiggybackDue(config, 'http://localhost:3000', 0, now)).toBe(false);
  });
  it('默认冷却 24 小时，尊重自定义间隔和 5 分钟锁', () => {
    const hour = 3600000;
    const recent = { ...config, lastSyncedAt: now - 6 * hour };
    expect(isPiggybackDue(recent, origin, 0, now)).toBe(false);
    expect(isPiggybackDue(recent, origin, 0, now + 18 * hour)).toBe(true);
    expect(isPiggybackDue({ ...recent, cooldownHours: 6 }, origin, 0, now)).toBe(true);
    expect(isPiggybackDue(config, origin, now - 299999, now)).toBe(false);
    expect(isPiggybackDue(config, origin, now - 300000, now)).toBe(true);
  });
});
