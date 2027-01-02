export const DOKEEP_REPO_SLUG = 'explore258/linuxdo-keep';
export const DOKEEP_RELEASES_PAGE_URL = `https://github.com/${DOKEEP_REPO_SLUG}/releases`;
export const DOKEEP_LATEST_RELEASE_API_URL = `https://api.github.com/repos/${DOKEEP_REPO_SLUG}/releases/latest`;

const ALLOWED_RELEASE_URL_PREFIX = `https://github.com/${DOKEEP_REPO_SLUG}/releases`;
const ALLOWED_ASSET_DOWNLOAD_PREFIX = `https://github.com/${DOKEEP_REPO_SLUG}/releases/download/`;

export type BrowserFlavor = 'chrome' | 'firefox';

export interface UpdateCheckResult {
  status: 'up-to-date' | 'update-available' | 'error';
  currentVersion: string;
  latestVersion?: string;
  releaseUrl: string;
  chromeZipUrl?: string;
  firefoxZipUrl?: string;
  publishedAt?: string;
  notesLines?: string[];
  error?: string;
}

interface GithubReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
}

interface GithubLatestReleasePayload {
  tag_name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  body?: unknown;
  assets?: unknown;
}

export function detectBrowserFlavor(userAgent?: string): BrowserFlavor {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return /\bFirefox\//i.test(ua) ? 'firefox' : 'chrome';
}

export function parseSemverParts(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** 比较版本号：latest > current 返回 1，相等返回 0，latest < current 返回 -1，解析失败返回 null */
export function compareSemver(current: string, latest: string): -1 | 0 | 1 | null {
  const a = parseSemverParts(current);
  const b = parseSemverParts(latest);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) {
    if (b[i]! > a[i]!) return 1;
    if (b[i]! < a[i]!) return -1;
  }
  const aPre = current.trim().replace(/^v/i, '').includes('-');
  const bPre = latest.trim().replace(/^v/i, '').includes('-');
  if (aPre && !bPre) return 1;
  if (!aPre && bPre) return -1;
  return 0;
}

function isAllowedUrl(url: unknown, prefix: string): url is string {
  return typeof url === 'string' && url.startsWith(prefix);
}

function extractNotesSummary(body: unknown, maxLines = 4): string[] {
  if (typeof body !== 'string' || !body.trim()) return [];
  const lines: string[] = [];
  for (const rawLine of body.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s/.test(trimmed)) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    const cleaned = trimmed
      .replace(/^[-*+]\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`]/g, '')
      .trim();
    if (!cleaned) continue;
    lines.push(cleaned.length > 120 ? `${cleaned.slice(0, 120)}…` : cleaned);
    if (lines.length >= maxLines) break;
  }
  return lines;
}

/**
 * 仅在用户主动点击「检查更新」时请求一次公开 GitHub Releases API（支持公开 CORS，零新增权限、零后台轮询）。
 */
export async function checkLatestGithubRelease(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UpdateCheckResult> {
  const normalizedCurrent = currentVersion.trim().replace(/^v/i, '');
  try {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(10_000)
        : undefined;
    const res = await fetchImpl(DOKEEP_LATEST_RELEASE_API_URL, {
      method: 'GET',
      cache: 'no-store',
      signal,
      headers: {
        Accept: 'application/vnd.github+json',
      },
    });
    if (res.status === 403 || res.status === 429) {
      return {
        status: 'error',
        currentVersion: normalizedCurrent,
        releaseUrl: DOKEEP_RELEASES_PAGE_URL,
        error: 'GitHub 接口请求受限，请稍后再试或直接打开发布页查看。',
      };
    }
    if (!res.ok) {
      return {
        status: 'error',
        currentVersion: normalizedCurrent,
        releaseUrl: DOKEEP_RELEASES_PAGE_URL,
        error: `检查更新失败（HTTP ${res.status}），可前往 GitHub 发布页手动查看。`,
      };
    }

    const data = (await res.json()) as GithubLatestReleasePayload;
    const rawTag = typeof data?.tag_name === 'string' ? data.tag_name.trim() : '';
    const latestVersion = rawTag.replace(/^v/i, '');
    const cmp = compareSemver(normalizedCurrent, latestVersion);
    if (!latestVersion || cmp === null) {
      return {
        status: 'error',
        currentVersion: normalizedCurrent,
        releaseUrl: DOKEEP_RELEASES_PAGE_URL,
        error: '未能解析最新版本号，请前往 GitHub 发布页查看。',
      };
    }

    const releaseUrl = isAllowedUrl(data.html_url, ALLOWED_RELEASE_URL_PREFIX)
      ? data.html_url
      : DOKEEP_RELEASES_PAGE_URL;

    let chromeZipUrl: string | undefined;
    let firefoxZipUrl: string | undefined;
    if (Array.isArray(data.assets)) {
      for (const rawAsset of data.assets as GithubReleaseAsset[]) {
        const name = typeof rawAsset?.name === 'string' ? rawAsset.name.toLowerCase() : '';
        const url = rawAsset?.browser_download_url;
        if (!name.endsWith('.zip') || !isAllowedUrl(url, ALLOWED_ASSET_DOWNLOAD_PREFIX)) continue;
        if (name.includes('firefox')) {
          firefoxZipUrl = url;
        } else if (name.includes('chrome')) {
          chromeZipUrl = url;
        }
      }
    }

    return {
      status: cmp > 0 ? 'update-available' : 'up-to-date',
      currentVersion: normalizedCurrent,
      latestVersion,
      releaseUrl,
      chromeZipUrl,
      firefoxZipUrl,
      publishedAt: typeof data.published_at === 'string' ? data.published_at : undefined,
      notesLines: extractNotesSummary(data.body),
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'TimeoutError'
        ? '连接 GitHub 超时，请检查网络或直接打开发布页。'
        : '无法连接 GitHub Releases，请检查网络后重试或直接前往发布页。';
    return {
      status: 'error',
      currentVersion: normalizedCurrent,
      releaseUrl: DOKEEP_RELEASES_PAGE_URL,
      error: msg,
    };
  }
}
