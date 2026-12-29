import { browser } from 'wxt/browser';
import { onMessage, sendMessage } from '@/core/messaging/protocol';
import { isPiggybackDue, PIGGYBACK_LOCK } from '@/core/sync/piggyback';
import type { NativeBookmarkSyncConfig } from '@/types';

const SETTINGS_KEY = 'dokeep_settings_v1';

// 只在本次同步期间接收后台的同源 GET 请求。页面切换后旧任务不可借用新页面。
async function maybeRunPiggybackSync(): Promise<void> {
  const stored = await browser.storage.local.get([SETTINGS_KEY, PIGGYBACK_LOCK]);
  const settings = stored[SETTINGS_KEY] as
    | { nativeSync?: Partial<NativeBookmarkSyncConfig> }
    | undefined;
  if (!isPiggybackDue(settings?.nativeSync, location.origin, stored[PIGGYBACK_LOCK])) return;

  const session = crypto.randomUUID();
  const remove = onMessage('readPiggybackJson', async ({ data }) => {
    if (data.session !== session || new URL(data.url).origin !== location.origin)
      throw new Error('无效的同步请求');
    const res = await fetch(data.url, {
      mode: 'same-origin',
      credentials: 'include',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    });
    return {
      status: res.status,
      body: await res.text(),
      contentType: res.headers.get('content-type'),
      retryAfter: res.headers.get('retry-after'),
      cfMitigated: res.headers.get('cf-mitigated'),
    };
  });
  try {
    await sendMessage('runPiggybackSync', { session });
  } finally {
    remove();
  }
}

export function schedulePiggybackSync(): void {
  setTimeout(
    () => {
      void maybeRunPiggybackSync().catch(() => undefined);
    },
    location.hostname === 'linux.do' ? 2800 : 350,
  );
}
