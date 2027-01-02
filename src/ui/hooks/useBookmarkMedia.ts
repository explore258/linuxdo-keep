import { useCallback, useEffect, useState } from 'react';
import { getBookmarksMediaMap } from '@/core/media/repository';
import type { MediaMimeType } from '@/types';

export interface LocalMediaView {
  assetHash: string;
  objectUrl: string;
  mimeType: MediaMimeType;
  sizeBytes: number;
  originalSizeBytes: number;
  width: number;
  height: number;
  animated?: boolean;
}

export interface BookmarkMediaHookState {
  mediaByUrl: Map<string, LocalMediaView>;
  stats: { savedCount: number; totalBytes: number };
  refresh: () => void;
}

/**
 * 为当前阅读中的收藏（支持连读多楼层）加载本地离线留档图片并管理 ObjectURL 生命周期。
 * 严格在 effect cleanup 中成对调用 URL.revokeObjectURL 防止内存泄漏。
 */
export function useBookmarkMedia(
  bookmarkIds: string[],
  externalRevision = 0,
): BookmarkMediaHookState {
  const [internalRev, setInternalRev] = useState(0);
  const [mediaByUrl, setMediaByUrl] = useState<Map<string, LocalMediaView>>(() => new Map());
  const [stats, setStats] = useState<{ savedCount: number; totalBytes: number }>({
    savedCount: 0,
    totalBytes: 0,
  });

  const idsKey = bookmarkIds.filter(Boolean).sort().join(',');

  const refresh = useCallback(() => {
    setInternalRev((r) => r + 1);
  }, []);

  useEffect(() => {
    void externalRevision;
    void internalRev;
    const ids = idsKey ? idsKey.split(',') : [];
    if (ids.length === 0) {
      setMediaByUrl(new Map());
      setStats({ savedCount: 0, totalBytes: 0 });
      return;
    }

    let cancelled = false;
    const createdUrls: string[] = [];
    const urlByHash = new Map<string, string>();

    const load = async () => {
      try {
        const entryMap = await getBookmarksMediaMap(ids);
        if (cancelled) return;

        const nextMap = new Map<string, LocalMediaView>();
        const countedHashes = new Set<string>();
        let totalBytes = 0;

        for (const [normalizedUrl, { asset }] of entryMap.entries()) {
          let objectUrl = urlByHash.get(asset.hash);
          if (!objectUrl) {
            const copy = new Uint8Array(asset.bytes.byteLength);
            copy.set(asset.bytes);
            objectUrl = URL.createObjectURL(new Blob([copy], { type: asset.mimeType }));
            urlByHash.set(asset.hash, objectUrl);
            createdUrls.push(objectUrl);
          }

          nextMap.set(normalizedUrl, {
            assetHash: asset.hash,
            objectUrl,
            mimeType: asset.mimeType,
            sizeBytes: asset.sizeBytes,
            originalSizeBytes: asset.originalSizeBytes,
            width: asset.width,
            height: asset.height,
            animated: asset.animated,
          });

          if (!countedHashes.has(asset.hash)) {
            countedHashes.add(asset.hash);
            totalBytes += asset.sizeBytes;
          }
        }

        if (cancelled) {
          for (const url of createdUrls) {
            URL.revokeObjectURL(url);
          }
          return;
        }

        setMediaByUrl(nextMap);
        setStats({ savedCount: countedHashes.size, totalBytes });
      } catch {
        if (!cancelled) {
          setMediaByUrl(new Map());
          setStats({ savedCount: 0, totalBytes: 0 });
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [idsKey, externalRevision, internalRev]);

  return { mediaByUrl, stats, refresh };
}
