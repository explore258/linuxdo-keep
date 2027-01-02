import { vaultDb as db, ensureDefaultFolders, type NativeTask } from '@/core/db';
import { importNativeBookmarkRecord } from '@/core/db/repository';
import { fetchNativeBookmarksPaged, type NativeDiscourseBookmark } from '@/core/discourse/api';
import { AbortOperationError } from '@/core/discourse/rate-limiter';
import { matchesCleanupAccount, type NativeCleanupGrant } from './native-cleanup-state';

export function nativeKey(origin: string, user: string) {
  return `${origin.trim().replace(/\/+$/, '')}/u/${encodeURIComponent(user.trim().toLowerCase())}`;
}

type PageOptions = Parameters<typeof fetchNativeBookmarksPaged>[0];
type Options = PageOptions & {
  action?: 'scan' | 'confirm' | 'discard';
  ignored: Set<string>;
  read: boolean;
  onProgress: (task: NativeTask) => Promise<void>;
  onAdded: (item: NativeDiscourseBookmark) => void;
  cleanupGrant?: NativeCleanupGrant;
  migrationTail?: boolean;
};
function create(key: string, phase: NativeTask['phase']): NativeTask {
  return {
    key,
    phase,
    paths: [],
    scanned: 0,
    nonPost: 0,
    imported: 0,
    existing: 0,
    ignored: 0,
    written: 0,
  };
}

const idOf = (item: NativeDiscourseBookmark) => `${item.topicId}:${item.postNumber}`;
function check(opts: Options) {
  if (opts.signal?.aborted) throw new AbortOperationError();
}

async function writePage(
  opts: Options,
  task: NativeTask,
  items: NativeDiscourseBookmark[],
): Promise<Set<number>> {
  const queuedNativeIds = new Set<number>();
  for (const item of items) {
    check(opts);
    const res = await importNativeBookmarkRecord({
      ...item,
      ignoredIds: opts.ignored,
      readStatus: task.read ? 'read' : 'unread',
      source: task.phase === 'delta' ? 'native-sync' : 'native-import',
      aiStatus: 'skipped',
    });
    if (res.status === 'imported') {
      opts.onAdded(item);
      const target = item.cleanupTarget;
      const grant = opts.cleanupGrant;
      if (
        task.cleanupBatch &&
        grant?.id === task.cleanupBatch.grantId &&
        res.bookmark?.importedAt !== undefined &&
        target &&
        target.createdAt > grant.after &&
        (await db.nativeCleanupGrant.get('current'))?.id === grant.id
      ) {
        await db.nativeCleanupQueue.add({
          ...target,
          key: `${grant.id}:${target.nativeId}`,
          grantId: grant.id,
          batchId: task.cleanupBatch.id,
          importedAt: res.bookmark.importedAt,
          state: 'staged',
          attempts: 0,
        });
        queuedNativeIds.add(target.nativeId);
      }
    }
    task[res.status]++;
  }
  task.written++;
  return queuedNativeIds;
}

async function estimate(task: NativeTask, ignored: Set<string>) {
  const known = new Set(await db.bookmarks.toCollection().primaryKeys());
  const skip = new Set([...ignored, ...(await db.nativeIgnored.toCollection().primaryKeys())]);
  let added = 0;
  task.ignored = 0;
  task.existing = 0;
  for (let p = 1; p <= task.paths.length; p++) {
    const page = await db.nativePages.get(`${task.key}:${p}`);
    if (!page) throw new Error('缺少扫描缓存，请重新扫描');
    for (const item of page.items) {
      const id = idOf(item);
      if (skip.has(id)) task.ignored++;
      else if (known.has(id)) task.existing++;
      else {
        known.add(id);
        added++;
      }
    }
  }
  task.estimated = added;
  task.phase = 'preview';
}

// 每页与断点一起提交。断电后未完成的那一页回滚，已提交页无需重放。
async function collect(task: NativeTask, opts: Options) {
  const staging = task.phase === 'scan';
  await fetchNativeBookmarksPaged({
    ...opts,
    mode: staging ? 'full' : 'incremental',
    startPath: task.next,
    seenPaths: task.paths,
    stopAtNativeId: staging ? undefined : task.anchor,
    onPage: async (items, meta) => {
      check(opts);
      task.paths.push(meta.currentPath);
      task.head ??= items.find((item) => !item.pinned)?.nativeId;
      task.next = meta.nextPath;
      task.nonPost += meta.skippedNonPostInPage;
      task.scanned += items.length + meta.skippedNonPostInPage;
      await db.transaction(
        'rw',
        [
          db.nativePages,
          db.nativeTasks,
          db.bookmarks,
          db.nativeIgnored,
          db.folders,
          db.nativeCleanupGrant,
          db.nativeCleanupQueue,
        ],
        async () => {
          if (staging) {
            await db.nativePages.put({
              id: `${task.key}:${task.paths.length}`,
              task: task.key,
              items,
            });
            if (!task.next) await estimate(task, opts.ignored);
          } else {
            const queuedNativeIds = await writePage(opts, task, items);
            // 收集未被本轮加入清理队列的非置顶书签作为安全备用锚点（最多 5 条）
            const anchors = task.fallbackAnchors ? [...task.fallbackAnchors] : [];
            for (const item of items) {
              if (anchors.length >= 5) break;
              if (
                !item.pinned &&
                item.nativeId &&
                !queuedNativeIds.has(item.nativeId) &&
                !anchors.includes(item.nativeId)
              ) {
                anchors.push(item.nativeId);
              }
            }
            if (anchors.length > 0) task.fallbackAnchors = anchors;
            if (!task.next) {
              task.phase = 'done';
              if (!task.anchor) task.lastAudit = Date.now();
              task.finishedAt = Date.now();
              if (task.cleanupBatch)
                await db.nativeCleanupQueue
                  .where('batchId')
                  .equals(task.cleanupBatch.id)
                  .modify({ state: 'ready' });
            }
          }
          await db.nativeTasks.put(task);
        },
      );
      await opts.onProgress(task);
    },
  });
}

async function commit(task: NativeTask, opts: Options) {
  if (task.phase === 'preview') {
    task.phase = 'write';
    task.read = opts.read;
    task.ignored = 0;
    task.existing = 0;
    await db.nativeTasks.put(task);
  }
  while (task.written < task.paths.length) {
    check(opts);
    await db.transaction(
      'rw',
      [db.nativePages, db.nativeTasks, db.bookmarks, db.nativeIgnored, db.folders],
      async () => {
        const id = `${task.key}:${task.written + 1}`;
        const page = await db.nativePages.get(id);
        if (!page) throw new Error('缺少扫描缓存，请重新扫描');
        await writePage(opts, task, page.items);
        await db.nativePages.delete(id);
        if (task.written === task.paths.length) {
          if (task.scanned !== task.nonPost + task.imported + task.ignored + task.existing)
            throw new Error('数量核对未通过，请重试本页');
          task.phase = 'done';
          task.finishedAt = Date.now();
          // 以扫描开始时的原站边界回查新增，不能沿用上一次未完成的增量位置。
          const delta = create(`${task.key}:delta`, 'done');
          delta.head = task.head;
          delta.lastAudit = Date.now();
          await db.nativeTasks.put(delta);
        }
        await db.nativeTasks.put(task);
      },
    );
    await opts.onProgress(task);
  }
}

export async function migrate(opts: Options): Promise<NativeTask> {
  const key = nativeKey(opts.baseOrigin, opts.username);
  const full = opts.mode === 'full';
  let task = await db.nativeTasks.get(key);
  if (opts.action === 'discard') {
    await db.transaction('rw', [db.nativePages, db.nativeTasks], async () => {
      await db.nativePages.where('task').equals(key).delete();
      await db.nativeTasks.delete(key);
    });
    return create(key, 'done');
  }
  if (!full && task && task.phase !== 'done') throw new Error('请先确认或取消尚未完成的历史导入');
  await ensureDefaultFolders();
  if (full) {
    if (opts.action === 'confirm') {
      if (!task || !['preview', 'write'].includes(task.phase))
        throw new Error('请先扫描并核对当前账号');
    } else if (!task || task.phase === 'done') {
      task = create(key, 'scan');
      await db.nativeTasks.put(task);
    }
  } else {
    const prev = await db.nativeTasks.get(`${key}:delta`);
    if (prev?.phase === 'delta') task = prev;
    else {
      task = create(`${key}:delta`, 'delta');
      task.lastAudit = prev?.lastAudit;
      task.migrationTail = opts.migrationTail;
      task.historyAudit = Boolean(task.lastAudit && Date.now() - task.lastAudit >= 7 * 86400000);
      // 每七天利用既有访问机会进行一次限速全量核对，补齐历史缺口。
      if (task.lastAudit && Date.now() - task.lastAudit < 7 * 86400000) task.anchor = prev?.head;
      if (
        !opts.migrationTail &&
        !task.historyAudit &&
        matchesCleanupAccount(opts.cleanupGrant, opts.baseOrigin, opts.username)
      ) {
        task.cleanupBatch = { grantId: opts.cleanupGrant.id, id: crypto.randomUUID() };
      }
    }
  }
  if (!task) throw new Error('未找到迁移任务');
  task.error = undefined;
  try {
    if (task.phase === 'delta') await db.nativeTasks.put(task);
    if (opts.action === 'confirm' && (task.phase === 'write' || task.phase === 'preview'))
      await commit(task, opts);
    else if (task.phase === 'scan' || task.phase === 'delta') await collect(task, opts);
    return task;
  } catch (error) {
    // 失败时只标记已提交的断点，不能用内存中已前移的页码覆盖它。
    await db.nativeTasks.update(task.key, { error: (error as Error).message });
    throw error;
  }
}
