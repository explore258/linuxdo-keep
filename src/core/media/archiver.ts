import { type VaultDatabase, vaultDb } from '@/core/db';
import { getSnapshotContent } from '@/core/db/repository';
import type { AppSettings, MediaQualityPreset } from '@/types';
import { type ImageTranscoderAdapter, MEDIA_LIMITS, transcodeImageBytes } from './compress';
import { sha256Hex } from './hash';
import {
  computeMediaStorageStats,
  getBookmarkMediaMap,
  recordFailedMediaForBookmark,
  saveArchivedMediaForBookmark,
} from './repository';
import {
  type ArchivableImageCandidate,
  extractArchivableImageUrls,
  normalizeMediaUrl,
} from './url-extract';

export const MEDIA_ARCHIVE_DEFAULTS = {
  maxConcurrency: 2,
  minDelayMs: 250,
  requestTimeoutMs: 15_000,
} as const;

export interface ArchiveMediaResult {
  ok: boolean;
  bookmarkId: string;
  totalFound: number;
  saved: number;
  reused: number;
  skipped: number;
  failed: number;
  totalBytes: number;
  rateLimited?: boolean;
  quotaExceeded?: boolean;
  errors: string[];
}

export interface FetchImageResult {
  ok: boolean;
  bytes?: Uint8Array;
  mimeType?: string;
  rateLimited?: boolean;
  error?: string;
}

export interface ArchiveMediaDependencies {
  fetchImage?: (url: string, signal: AbortSignal) => Promise<FetchImageResult>;
  transcoder?: ImageTranscoderAdapter;
  delayMs?: number;
  maxConcurrency?: number;
}

function isSameAllowedOrigin(
  url: string,
  settings: Pick<AppSettings, 'allowedDomains' | 'nativeSync'>,
): boolean {
  try {
    const target = new URL(url);
    const host = target.hostname.toLowerCase();
    for (const domain of settings.allowedDomains ?? ['linux.do']) {
      const normalized = domain.trim().toLowerCase();
      if (!normalized) continue;
      if (host === normalized || host.endsWith(`.${normalized}`)) {
        return true;
      }
    }
    const baseOrigin = settings.nativeSync?.baseOrigin?.trim();
    if (baseOrigin) {
      try {
        if (target.origin.toLowerCase() === new URL(baseOrigin).origin.toLowerCase()) {
          return true;
        }
      } catch {
        // ignore invalid origin
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** 安全抓取单张图片（仅 http/https、15s 超时、第三方图床不带 cookie、429/CF 熔断、8MB 流式上限） */
export async function fetchSafeImageBytes(
  rawUrl: string,
  settings: Pick<AppSettings, 'allowedDomains' | 'nativeSync'>,
  externalSignal?: AbortSignal,
): Promise<FetchImageResult> {
  const normalized = normalizeMediaUrl(rawUrl);
  if (!normalized) {
    return { ok: false, error: '非法图片地址（仅支持 http/https）' };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MEDIA_ARCHIVE_DEFAULTS.requestTimeoutMs);
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId);
      return { ok: false, error: '已取消' };
    }
    externalSignal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const withCreds = isSameAllowedOrigin(normalized, settings);
    const res = await fetch(normalized, {
      method: 'GET',
      credentials: withCreds ? 'include' : 'omit',
      signal: controller.signal,
    });

    if (res.status === 429 || res.headers.get('cf-mitigated')) {
      return {
        ok: false,
        rateLimited: true,
        error: `源站限流或触发安全验证（HTTP ${res.status}），已暂停本批抓取`,
      };
    }

    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }

    const contentLengthHeader = res.headers.get('content-length');
    if (contentLengthHeader) {
      const length = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(length) && length > MEDIA_LIMITS.maxInputBytes) {
        return { ok: false, error: '原图体积超出 8 MB 上限' };
      }
    }

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength > MEDIA_LIMITS.maxInputBytes) {
      return { ok: false, error: '原图体积超出 8 MB 上限' };
    }

    return {
      ok: true,
      bytes: new Uint8Array(arrayBuffer),
      mimeType: res.headers.get('content-type') ?? undefined,
    };
  } catch (err) {
    if (controller.signal.aborted) {
      return { ok: false, error: '请求超时或已取消' };
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 为指定书签执行受控并发图片留档：
 * - 最大并发 2，每次请求间隔 >= 250ms
 * - 遇 429 或 Cloudflare Challenge 立即熔断本批
 * - 幂等跳过已保存且资产存在的图片
 * - 自动留档遵守 softQuotaMb 软上限
 */
export async function archiveBookmarkMedia(params: {
  bookmarkId: string;
  urls?: string[];
  trigger: 'manual' | 'auto';
  forceRetry?: boolean;
  settings: AppSettings;
  db?: VaultDatabase;
  signal?: AbortSignal;
  deps?: ArchiveMediaDependencies;
}): Promise<ArchiveMediaResult> {
  const db = params.db ?? vaultDb;
  const result: ArchiveMediaResult = {
    ok: true,
    bookmarkId: params.bookmarkId,
    totalFound: 0,
    saved: 0,
    reused: 0,
    skipped: 0,
    failed: 0,
    totalBytes: 0,
    errors: [],
  };

  const bookmark = await db.bookmarks.get(params.bookmarkId);
  if (!bookmark || bookmark.deletedAt) {
    return { ...result, ok: false, errors: ['收藏不存在或已在回收站'] };
  }

  // 配额软上限守卫
  const quotaBytes = params.settings.media.softQuotaMb * 1024 * 1024;
  const currentStats = await computeMediaStorageStats(db);
  if (currentStats.mediaTotalBytes >= quotaBytes) {
    if (params.trigger === 'auto') {
      return {
        ...result,
        ok: true,
        quotaExceeded: true,
        errors: [
          `已达到本地离线图片软上限（${params.settings.media.softQuotaMb} MB），已暂停自动留档`,
        ],
      };
    }
    result.quotaExceeded = true;
  }

  // 提取候选图片
  let candidates: ArchivableImageCandidate[];
  if (params.urls && params.urls.length > 0) {
    const seen = new Set<string>();
    candidates = [];
    for (const raw of params.urls) {
      const normalized = normalizeMediaUrl(raw);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      candidates.push({ url: normalized, normalizedUrl: normalized, alt: '' });
    }
  } else {
    const snapshot = await getSnapshotContent(params.bookmarkId, db);
    if (!snapshot) {
      return { ...result, ok: true };
    }
    candidates = extractArchivableImageUrls({
      markdown: snapshot.markdown,
      structuredBlocks: snapshot.structuredBlocks,
    });
  }

  result.totalFound = candidates.length;
  if (candidates.length === 0) {
    return result;
  }

  const maxImages = params.settings.media.maxImagesPerPost || 20;
  const sliceCandidates = params.urls?.length ? candidates : candidates.slice(0, maxImages);
  if (candidates.length > sliceCandidates.length) {
    result.skipped += candidates.length - sliceCandidates.length;
  }

  const existingMap = await getBookmarkMediaMap(params.bookmarkId, db);
  const toFetch: Array<{ candidate: ArchivableImageCandidate; order: number }> = [];

  for (let i = 0; i < sliceCandidates.length; i++) {
    const candidate = sliceCandidates[i]!;
    const hit =
      existingMap.get(candidate.normalizedUrl) ??
      (candidate.fallbackNormalizedUrl
        ? existingMap.get(candidate.fallbackNormalizedUrl)
        : undefined);
    if (hit && !params.forceRetry) {
      result.reused += 1;
      result.totalBytes += hit.asset.sizeBytes;
    } else {
      toFetch.push({ candidate, order: i });
    }
  }

  if (toFetch.length === 0) {
    return result;
  }

  const preset: MediaQualityPreset = params.settings.media.qualityPreset || 'balanced';
  const concurrency = Math.max(
    1,
    Math.min(
      MEDIA_ARCHIVE_DEFAULTS.maxConcurrency,
      params.deps?.maxConcurrency ?? MEDIA_ARCHIVE_DEFAULTS.maxConcurrency,
    ),
  );
  const delayMs = params.deps?.delayMs ?? MEDIA_ARCHIVE_DEFAULTS.minDelayMs;
  const fetchImpl =
    params.deps?.fetchImage ??
    ((url: string, signal: AbortSignal) => fetchSafeImageBytes(url, params.settings, signal));

  const abortController = new AbortController();
  const onExternalAbort = () => abortController.abort();
  params.signal?.addEventListener('abort', onExternalAbort, { once: true });

  let cursor = 0;
  let rateLimited = false;
  const isManualSingleImage = Boolean(params.trigger === 'manual' && params.urls?.length === 1);

  const worker = async (workerIdx: number) => {
    while (!abortController.signal.aborted && !rateLimited) {
      const idx = cursor;
      cursor += 1;
      if (idx >= toFetch.length) break;

      if (idx > 0 || workerIdx > 0) {
        await sleep(delayMs, abortController.signal);
      }
      if (abortController.signal.aborted || rateLimited) break;

      const { candidate, order } = toFetch[idx]!;
      const fetched = await fetchImpl(candidate.url, abortController.signal);
      if (fetched.rateLimited) {
        rateLimited = true;
        result.rateLimited = true;
        result.errors.push(fetched.error ?? '源站限流，已暂停本批抓取');
        abortController.abort();
        break;
      }
      if (!fetched.ok || !fetched.bytes) {
        result.failed += 1;
        const errText = fetched.error ?? '下载失败';
        result.errors.push(errText);
        await recordFailedMediaForBookmark(
          {
            bookmarkId: params.bookmarkId,
            originalUrl: candidate.url,
            normalizedUrl: candidate.normalizedUrl,
            order,
            error: errText,
          },
          db,
        );
        continue;
      }

      const transcoded = await transcodeImageBytes(
        fetched.bytes,
        fetched.mimeType,
        { preset, allowTinyImage: isManualSingleImage },
        params.deps?.transcoder,
      );

      if (!transcoded.ok) {
        if (transcoded.reason === 'tiny-image') {
          result.skipped += 1;
        } else {
          result.failed += 1;
          result.errors.push(transcoded.detail);
          await recordFailedMediaForBookmark(
            {
              bookmarkId: params.bookmarkId,
              originalUrl: candidate.url,
              normalizedUrl: candidate.normalizedUrl,
              order,
              error: transcoded.detail,
            },
            db,
          );
        }
        continue;
      }

      const hash = await sha256Hex(transcoded.data.bytes);
      const saved = await saveArchivedMediaForBookmark(
        {
          bookmarkId: params.bookmarkId,
          originalUrl: candidate.url,
          normalizedUrl: candidate.normalizedUrl,
          fallbackNormalizedUrl: candidate.fallbackNormalizedUrl,
          order,
          assetHash: hash,
          mimeType: transcoded.data.mimeType,
          bytes: transcoded.data.bytes,
          originalSizeBytes: transcoded.data.originalSizeBytes,
          width: transcoded.data.width,
          height: transcoded.data.height,
          animated: transcoded.data.animated,
        },
        db,
      );

      if (saved.reusedAsset) {
        result.reused += 1;
      } else {
        result.saved += 1;
      }
      result.totalBytes += saved.asset.sizeBytes;
    }
  };

  try {
    const workerCount = Math.min(concurrency, toFetch.length);
    await Promise.all(Array.from({ length: workerCount }, (_, idx) => worker(idx)));
  } finally {
    params.signal?.removeEventListener('abort', onExternalAbort);
  }

  result.ok = !result.rateLimited && result.errors.length === 0;
  return result;
}
