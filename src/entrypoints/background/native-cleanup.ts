import { vaultDb } from '@/core/db';
import { getSnapshotContent } from '@/core/db/repository';
import { SNAPSHOT_LIMITS } from '@/core/db/snapshot-codec';
import type { NativeCleanupForumResult } from '@/core/discourse/native-cleanup';
import { waitForForum } from '@/core/discourse/rate-limiter';
import { type NativeCleanupSummary, sendMessage } from '@/core/messaging/protocol';
import { getSettings } from '@/core/settings/store';
import {
  matchesCleanupAccount,
  type NativeCleanupCandidate,
  type NativeCleanupGrant,
  type NativeCleanupTarget,
  resetNativeCleanup,
} from '@/core/sync/native-cleanup-state';
import { nativeKey } from '@/core/sync/native-migration';
import { forumOrigin, raceWithTimeoutAndSignal, snapshotReader } from './forum-account';

const MAX_PER_RUN = 3;
const MAX_ATTEMPTS = 2;
const CANDIDATE_TTL_MS = 14 * 86400000;
let settingChange = 0;

type CleanupForum = (
  target: NativeCleanupTarget,
  authorize: () => Promise<boolean>,
) => Promise<NativeCleanupForumResult>;

let activeDispatch:
  | {
      token: string;
      origin: string;
      tabId: number;
      authorize: () => Promise<boolean>;
    }
  | undefined;

async function forumBaseline(origin: string, username: string, signal?: AbortSignal) {
  const { page } = await snapshotReader(origin, username, undefined, signal);
  if (!page) throw new Error('请打开并登录同账号的论坛页面后再开启');
  return raceWithTimeoutAndSignal(
    sendMessage(
      'readNativeCleanupBaseline',
      { origin, username, session: page.session },
      { tabId: page.tabId, frameId: 0 },
    ),
    25_000,
    signal,
    () => new Error('核实原站账号超时，已跳过本轮清理'),
  );
}

export async function confirmNativeCleanupAccount(
  grant: NativeCleanupGrant,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await forumBaseline(grant.origin, grant.username, signal);
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortOperationError') {
      throw error;
    }
    if (
      error instanceof Error &&
      /论坛当前账号与同步账号不一致|原站当前账号与授权账号不一致|多个论坛标签页的账号状态不一致/.test(
        error.message,
      )
    )
      await resetNativeCleanup(vaultDb, grant.id);
    return false;
  }
}

export async function authorizeNativeCleanupDispatch(
  token: string,
  sender: { tab?: { id?: number }; frameId?: number; url?: string },
) {
  const current = activeDispatch;
  if (
    !current ||
    token !== current.token ||
    sender.frameId !== 0 ||
    sender.tab?.id !== current.tabId ||
    !sender.url ||
    new URL(sender.url).origin !== current.origin
  )
    return false;
  activeDispatch = undefined;
  return current.authorize();
}

export async function setNativeCleanup(options: {
  enabled: boolean;
  origin?: string;
  username?: string;
}) {
  const change = ++settingChange;
  if (!options.enabled) {
    await resetNativeCleanup();
    return;
  }
  const origin = forumOrigin(options.origin ?? '');
  const username = options.username?.trim().toLowerCase() ?? '';
  const configured = (await getSettings()).nativeSync;
  if (
    !username ||
    origin !== configured.baseOrigin ||
    username !== configured.username.trim().toLowerCase()
  )
    throw new Error('请先自动识别并确认当前论坛账号');
  const after = await forumBaseline(origin, username);
  const latest = (await getSettings()).nativeSync;
  if (
    !Number.isSafeInteger(after) ||
    after < 1 ||
    change !== settingChange ||
    latest.baseOrigin !== origin ||
    latest.username.trim().toLowerCase() !== username
  )
    throw new Error('论坛账号或开关状态已变化，请重新确认');
  await vaultDb.transaction(
    'rw',
    [vaultDb.nativeCleanupGrant, vaultDb.nativeCleanupQueue],
    async () => {
      if (change !== settingChange) throw new Error('开关状态已变化，请重新确认');
      await vaultDb.nativeCleanupQueue.clear();
      await vaultDb.nativeCleanupGrant.put({
        key: 'current',
        id: crypto.randomUUID(),
        origin,
        username,
        after,
      });
    },
  );
}

async function pageCleanupForum(origin: string, username: string): Promise<CleanupForum> {
  const { page } = await snapshotReader(origin, username);
  if (!page) throw new Error('请打开同账号论坛页面，待下次增量同步复核');
  return async (target, authorize) => {
    const token = crypto.randomUUID();
    activeDispatch = { origin, token, tabId: page.tabId, authorize };
    try {
      return await sendMessage(
        'processNativeCleanupCandidate',
        { origin, username, target, session: page.session, dispatch: token },
        { tabId: page.tabId, frameId: 0 },
      );
    } finally {
      if (activeDispatch?.token === token) activeDispatch = undefined;
    }
  };
}

async function activeGrant(grant: NativeCleanupGrant, signal: AbortSignal) {
  if (signal.aborted) return false;
  const configured = (await getSettings()).nativeSync;
  return (
    matchesCleanupAccount(grant, configured.baseOrigin, configured.username) &&
    (await vaultDb.nativeCleanupGrant.get('current'))?.id === grant.id &&
    !signal.aborted
  );
}

async function localEvidence(candidate: NativeCleanupCandidate, origin: string) {
  const id = `${candidate.topicId}:${candidate.postNumber}`;
  const bookmark = await vaultDb.bookmarks.get(id);
  if (
    !bookmark ||
    bookmark.deletedAt ||
    bookmark.recreatedAt ||
    bookmark.isPrivateMessage ||
    bookmark.source !== 'native-sync' ||
    bookmark.importedAt !== candidate.importedAt ||
    bookmark.createdAt !== candidate.createdAt ||
    bookmark.topicId !== candidate.topicId ||
    bookmark.postNumber !== candidate.postNumber ||
    (candidate.type === 'Post' && bookmark.discoursePostId !== candidate.targetId)
  )
    return 'retained';
  try {
    const url = new URL(bookmark.url);
    if (url.origin !== origin) return 'retained';
    if (
      !bookmark.hasSnapshot ||
      bookmark.snapshotBackfillFailed ||
      bookmark.aliveStatus !== 'alive'
    )
      return 'pending';
    const snapshot = await getSnapshotContent(id);
    if (
      !snapshot ||
      snapshot.legacyReadCompat ||
      snapshot.structureDegraded ||
      !snapshot.markdown.trim() ||
      new TextEncoder().encode(snapshot.markdown).byteLength > SNAPSHOT_LIMITS.maxMarkdownBytes
    )
      return 'pending';
    return 'ready';
  } catch {
    return 'pending';
  }
}

export async function finishNativeCleanup(
  grant: NativeCleanupGrant,
  signal: AbortSignal,
  forum?: CleanupForum,
): Promise<NativeCleanupSummary> {
  const summary: NativeCleanupSummary = { cancelled: 0, retained: 0, pending: 0 };
  const candidates = (
    await vaultDb.nativeCleanupQueue.where('state').equals('ready').toArray()
  ).filter((item) => item.grantId === grant.id);
  let inspected = 0;
  for (const candidate of candidates) {
    if (!(await activeGrant(grant, signal))) {
      summary.stopped = true;
      break;
    }
    if (
      candidate.importedAt + CANDIDATE_TTL_MS < Date.now() ||
      candidate.attempts >= MAX_ATTEMPTS
    ) {
      await vaultDb.nativeCleanupQueue.delete(candidate.key);
      summary.retained++;
      continue;
    }
    const evidence = await localEvidence(candidate, grant.origin);
    if (evidence === 'retained') {
      await vaultDb.nativeCleanupQueue.delete(candidate.key);
      summary.retained++;
    }
    if (evidence !== 'ready') continue;
    if (inspected >= MAX_PER_RUN) break;
    inspected++;
    try {
      if (inspected > 1 && grant.origin === 'https://linux.do') await waitForForum(5000, signal);
      forum ??= await pageCleanupForum(grant.origin, grant.username);
      const outcome = await forum(candidate, async () => {
        if (
          !(await activeGrant(grant, signal)) ||
          (await localEvidence(candidate, grant.origin)) !== 'ready'
        )
          return false;
        return vaultDb.transaction(
          'rw',
          [vaultDb.nativeCleanupGrant, vaultDb.nativeCleanupQueue, vaultDb.nativeTasks],
          async () => {
            const current = await vaultDb.nativeCleanupGrant.get('current');
            const queued = await vaultDb.nativeCleanupQueue.get(candidate.key);
            if (
              signal.aborted ||
              current?.id !== grant.id ||
              queued?.state !== 'ready' ||
              queued.attempts !== candidate.attempts
            )
              return false;
            // 后台在请求发出前记录次数，重启后先复核旧 ID；清除可能被取消的已扫描边界。
            await vaultDb.nativeCleanupQueue.update(candidate.key, {
              attempts: queued.attempts + 1,
            });
            const taskKey = `${nativeKey(grant.origin, grant.username)}:delta`;
            const task = await vaultDb.nativeTasks.get(taskKey);
            if (task) {
              const nextAnchors = (task.fallbackAnchors ?? []).filter(
                (id) => id !== candidate.nativeId,
              );
              if (task.head === candidate.nativeId) {
                await vaultDb.nativeTasks.update(taskKey, {
                  head: nextAnchors[0],
                  fallbackAnchors: nextAnchors,
                });
              } else if (task.fallbackAnchors?.includes(candidate.nativeId)) {
                await vaultDb.nativeTasks.update(taskKey, {
                  fallbackAnchors: nextAnchors,
                });
              }
            }
            return !signal.aborted;
          },
        );
      });
      if (outcome === 'cancelled' || outcome === 'retained') {
        await vaultDb.nativeCleanupQueue.delete(candidate.key);
        summary[outcome]++;
      } else if (outcome === 'stopped' || outcome === 'account-changed') {
        if (outcome === 'account-changed') await resetNativeCleanup(vaultDb, grant.id);
        summary.stopped = true;
        break;
      }
    } catch {
      // 请求未确认。原始候选只能由后续完整增量同步复查。
      summary.stopped = true;
      break;
    }
  }
  summary.pending = (
    await vaultDb.nativeCleanupQueue.where('state').equals('ready').toArray()
  ).filter((item) => item.grantId === grant.id).length;
  return summary;
}
