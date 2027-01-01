import { browser } from 'wxt/browser';
import { nativeCleanupForum } from '@/core/discourse/native-cleanup';
import { onMessage, sendMessage } from '@/core/messaging/protocol';
import { isPiggybackDue, PIGGYBACK_LOCK } from '@/core/sync/piggyback';
import type { NativeBookmarkSyncConfig } from '@/types';
import { extractPostFromArticle, extractTopicIdFromUrl, findPostElements } from './extractor';
import { readForumAccount } from './forum-account';

const documentSession = crypto.randomUUID();
let autoSession: string | undefined;

function sameAccount(session: string, username: string) {
  const account = readForumAccount(document);
  return (
    session === documentSession &&
    account.state === 'found' &&
    account.username.toLowerCase() === username.toLowerCase()
  );
}

const SETTINGS_KEY = 'dokeep_settings_v1';

// 自动同步仅在本次任务期间接收同源 GET 请求。
async function maybeRunPiggybackSync(): Promise<void> {
  const stored = await browser.storage.local.get([SETTINGS_KEY, PIGGYBACK_LOCK]);
  const settings = stored[SETTINGS_KEY] as
    | { nativeSync?: Partial<NativeBookmarkSyncConfig> }
    | undefined;
  if (!isPiggybackDue(settings?.nativeSync, location.origin, stored[PIGGYBACK_LOCK])) return;

  autoSession = crypto.randomUUID();
  try {
    await sendMessage('runPiggybackSync', { session: autoSession });
  } finally {
    autoSession = undefined;
  }
}

export function schedulePiggybackSync(): void {
  onMessage('readForumAccount', ({ data }) =>
    data.origin === location.origin
      ? { ...readForumAccount(document), documentSession }
      : { state: 'unknown' },
  );
  onMessage('readNativeCleanupBaseline', ({ data }) => {
    if (data.origin !== location.origin || !sameAccount(data.session, data.username))
      throw new Error('论坛页面或账号已变化');
    return nativeCleanupForum(location.origin, data.username).baseline();
  });
  onMessage('processNativeCleanupCandidate', ({ data }) => {
    if (data.origin !== location.origin || !sameAccount(data.session, data.username))
      throw new Error('论坛页面或账号已变化');
    return nativeCleanupForum(location.origin, data.username).remove(data.target, async () => {
      if (!sameAccount(data.session, data.username)) return false;
      const allowed = await sendMessage('authorizeNativeCleanupDispatch', {
        dispatch: data.dispatch,
      });
      return allowed && sameAccount(data.session, data.username);
    });
  });
  // 用户手动打开原帖后，仅从已渲染的目标楼层读取，绝不自动导航或发送请求。
  onMessage('readOpenFloor', ({ data }) => {
    if (
      !sameAccount(data.documentSession, data.username) ||
      extractTopicIdFromUrl(location.pathname) !== data.topicId
    )
      return null;
    for (const article of findPostElements(document)) {
      const number =
        article.closest<HTMLElement>('[data-post-number]')?.dataset.postNumber ??
        article.closest('[id^="post_"]')?.id.slice(5);
      if (Number(number) !== data.postNumber || !article.querySelector('.cooked')) continue;
      const post = extractPostFromArticle(article);
      if (
        post?.topicId === data.topicId &&
        post.postNumber === data.postNumber &&
        post.rawHtml.trim()
      )
        return post;
    }
    return null;
  });
  onMessage('readPiggybackJson', async ({ data }) => {
    const url = new URL(data.url);
    const allowed =
      data.username !== undefined
        ? sameAccount(data.session, data.username) &&
          /^\/(?:site|posts\/\d+|t\/\d+(?:\/\d+)?)\.json$/.test(url.pathname) &&
          !url.search
        : !!autoSession && data.session === autoSession;
    if (!allowed || url.origin !== location.origin) throw new Error('论坛页面或账号已变化');
    const res = await fetch(data.url, {
      mode: 'same-origin',
      signal: AbortSignal.timeout(20000),
      credentials: 'include',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    });
    const body = await res.text();
    if (data.username !== undefined && !sameAccount(data.session, data.username))
      throw new Error('论坛账号已变化');
    return {
      status: res.status,
      body,
      contentType: res.headers.get('content-type'),
      retryAfter: res.headers.get('retry-after'),
      cfMitigated: res.headers.get('cf-mitigated'),
    };
  });
  setTimeout(
    () => {
      void maybeRunPiggybackSync().catch(() => undefined);
    },
    location.hostname === 'linux.do' ? 2800 : 350,
  );
}
