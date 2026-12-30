import { liveQuery } from 'dexie';
import { useEffect, useMemo, useState } from 'react';
import { vaultDb } from '@/core/db';
import { decompressText } from '@/core/db/compression';
import { BookmarkSearchEngine } from '@/core/search/engine';
import type { BookmarkRecord } from '@/types';

// 只订阅快照表。标星、修改批注和 AI 写回不应导致全部正文再次解压。
function useSnapshotText(enabled: boolean) {
  const [texts, setTexts] = useState<Map<string, string>>();
  useEffect(() => {
    if (!enabled) {
      setTexts(undefined);
      return;
    }
    let stopped = false;
    // 按主键分批读，解压后不保留整库的压缩副本。
    const subscription = liveQuery(async () => {
      const next = new Map<string, string>();
      let after = '';
      while (!stopped) {
        const batch = await vaultDb.snapshots.where('bookmarkId').above(after).limit(32).toArray();
        if (!batch.length) break;
        for (let i = 0; i < batch.length; i += 8) {
          if (stopped) return next;
          await Promise.all(
            batch.slice(i, i + 8).map(async (row) => {
              try {
                next.set(row.bookmarkId, await decompressText(row.compressed));
              } catch {
                /* 单条损坏不影响其他快照。 */
              }
            }),
          );
        }
        after = batch[batch.length - 1]!.bookmarkId;
        if (batch.length < 32) break;
      }
      return next;
    }).subscribe({ next: setTexts, error: () => setTexts(undefined) });
    return () => {
      stopped = true;
      subscription.unsubscribe();
    };
  }, [enabled]);
  return enabled ? texts : undefined;
}

// 在渲染完成后分片更新索引。查询变化只执行检索，不会重启索引任务。
export function useBookmarkIndex(records: BookmarkRecord[], fullText = false, enabled = true) {
  const texts = useSnapshotText(fullText && enabled);
  const [engine] = useState(() => new BookmarkSearchEngine());
  const [ready, setReady] = useState<{ records: BookmarkRecord[]; texts?: Map<string, string> }>();
  useEffect(() => {
    if (!enabled) {
      engine.clear();
      setReady(undefined);
      return;
    }
    const steps = engine.updateSteps(records, texts);
    let timer: ReturnType<typeof setTimeout>;
    const run = () => {
      const start = performance.now();
      do {
        if (steps.next().done) {
          setReady({ records, texts });
          return;
        }
      } while (performance.now() - start < 8);
      timer = setTimeout(run, 0);
    };
    run();
    return () => clearTimeout(timer);
  }, [engine, records, texts, enabled]);
  return useMemo(() => {
    if (!enabled) return undefined;
    if (ready?.records === records && ready.texts === texts) return engine;
    // 首屏建索引期间先匹配字面值，完成后自动切回完整的前缀、模糊及加权检索。
    return {
      searchIds(query: string) {
        const terms = query.trim().toLowerCase().split(/\s+/);
        const ids: string[] = [];
        for (const b of records) {
          const value = [
            b.title,
            b.author,
            b.discourseCategory,
            b.note,
            b.summary,
            b.excerpt,
            b.legacySummary,
            ...b.tags,
            ...b.discourseTags,
            texts?.get(b.id),
          ]
            .join(' ')
            .toLowerCase();
          if (terms.every((term) => value.includes(term))) ids.push(b.id);
        }
        return ids;
      },
    };
  }, [records, enabled, texts, ready, engine]);
}
