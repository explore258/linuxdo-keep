import { browser } from 'wxt/browser';
import { sendMessage } from '@/core/messaging/protocol';
import { getSettings } from '@/core/settings/store';
import { isPiggybackDue, PIGGYBACK_LOCK } from '@/core/sync/piggyback';
import { runNativeBookmarkImport } from './native-sync';

const MAX_PIGGYBACK_SNAPSHOTS = 10;
let running = false;

// 保留 Discourse API 原有的 Response 处理流程，分页链接只允许访问本源的只读接口。
function pageFetcher(tabId: number, session: string, origin: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      url.origin !== origin ||
      (init?.method ?? 'GET') !== 'GET' ||
      !/^\/(?:session\/current|site|u\/[^/]+\/bookmarks|posts\/\d+|t\/\d+(?:\/\d+)?)\.json$/.test(
        url.pathname,
      )
    ) {
      throw new Error('非法的同步地址');
    }
    const result = await sendMessage(
      'readPiggybackJson',
      { session, url: url.href },
      { tabId, frameId: 0 },
    );
    const headers = new Headers();
    if (result.contentType) headers.set('content-type', result.contentType);
    if (result.retryAfter) headers.set('retry-after', result.retryAfter);
    if (result.cfMitigated) headers.set('cf-mitigated', result.cfMitigated);
    return new Response(result.body || null, { status: result.status, headers });
  };
}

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
