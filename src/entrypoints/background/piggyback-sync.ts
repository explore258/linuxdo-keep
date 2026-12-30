import { browser } from 'wxt/browser';
import { getSettings } from '@/core/settings/store';
import { isPiggybackDue, PIGGYBACK_LOCK } from '@/core/sync/piggyback';
import { pageFetcher } from './forum-account';
import { runNativeBookmarkImport } from './native-sync';

const MAX_PIGGYBACK_SNAPSHOTS = 10;
let running = false;

export async function runPiggybackSync(
  tabId: number,
  pageUrl: string,
  session: string,
): Promise<void> {
  if (running) return;
  running = true;
  try {
    const currentOrigin = new URL(pageUrl).origin;
    const local = ['localhost', '127.0.0.1'].includes(new URL(currentOrigin).hostname);
    if (!local && currentOrigin !== 'https://linux.do') return;
    const [settings, stored] = await Promise.all([
      getSettings(),
      browser.storage.local.get(PIGGYBACK_LOCK),
    ]);
    const syncCfg = settings.nativeSync;
    if (!isPiggybackDue(syncCfg, currentOrigin, stored[PIGGYBACK_LOCK])) return;
    await browser.storage.local.set({ [PIGGYBACK_LOCK]: Date.now() });
    const fetchImpl = pageFetcher(tabId, session, currentOrigin);
    await runNativeBookmarkImport(
      {
        baseOrigin: currentOrigin,
        username: syncCfg.username,
        mode: 'incremental',
        triggerAi: syncCfg.triggerAiOnSync,
        fetchFullSnapshots: syncCfg.fetchFullSnapshots,
        maxSnapshots: Math.min(MAX_PIGGYBACK_SNAPSHOTS, syncCfg.maxSnapshotsPerRun),
      },
      fetchImpl,
    );
  } finally {
    running = false;
  }
}
