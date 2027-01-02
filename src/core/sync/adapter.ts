import type { DiscoveredGistItem, SyncConfig, SyncConnectionTestResult } from '@/types';
import type { VaultBackupPayload } from './exporter';
import type { MediaSyncManifest } from './media-sync';
import {
  deriveWebdavMediaDirPath,
  deriveWebdavMediaManifestPath,
  deriveWebdavSnapshotPath,
  extractParentDirectoryPaths,
  normalizeWebdavFilePath,
} from './presets';
import type { SnapshotSyncBundle } from './snapshot-sync';

export interface SyncPullResult {
  payload: VaultBackupPayload | null;
  etag?: string;
  revision?: string;
}

export interface SyncPushOptions {
  expectedEtag?: string;
  expectedRevision?: string;
}

export interface SyncPushResult {
  etag?: string;
  revision?: string;
}

/** 乐观锁前置条件不匹配错误（远端已被其他设备更新，需触发重拉合并后再推送） */
export class SyncPreconditionError extends Error {
  readonly remoteEtag?: string;
  readonly remoteRevision?: string;

  constructor(
    message = '远端备份已被其他设备更新，需要重新拉取合并后再推送',
    meta?: { remoteEtag?: string; remoteRevision?: string },
  ) {
    super(message);
    this.name = 'SyncPreconditionError';
    this.remoteEtag = meta?.remoteEtag;
    this.remoteRevision = meta?.remoteRevision;
  }
}

export interface SyncAdapter {
  name: string;
  push(payload: VaultBackupPayload): Promise<void>;
  pull(): Promise<VaultBackupPayload | null>;
  pullWithMeta?(): Promise<SyncPullResult>;
  pushWithMeta?(payload: VaultBackupPayload, options?: SyncPushOptions): Promise<SyncPushResult>;
  testConnection?(): Promise<SyncConnectionTestResult>;
  pullSnapshots?(): Promise<SnapshotSyncBundle | null>;
  pushSnapshots?(bundle: SnapshotSyncBundle): Promise<void>;
  pullMediaManifest?(): Promise<MediaSyncManifest | null>;
  pushMediaManifest?(manifest: MediaSyncManifest): Promise<void>;
  hasMediaAsset?(hash: string, ext: string): Promise<boolean>;
  pullMediaAsset?(hash: string, ext: string): Promise<Uint8Array | null>;
  pushMediaAsset?(hash: string, ext: string, bytes: Uint8Array, mimeType: string): Promise<void>;
  deleteMediaAsset?(hash: string, ext: string): Promise<boolean>;
  deleteMediaManifest?(): Promise<boolean>;
  listRemoteMediaFiles?(): Promise<{
    supported: boolean;
    files: Array<{ name: string; hash: string; ext: string }>;
  }>;
}

export interface SyncAdapterWithMeta extends SyncAdapter {
  pullWithMeta(): Promise<SyncPullResult>;
  pushWithMeta(payload: VaultBackupPayload, options?: SyncPushOptions): Promise<SyncPushResult>;
  testConnection(): Promise<SyncConnectionTestResult>;
}

function wrapFetch(fetchImpl?: typeof fetch): typeof fetch {
  if (fetchImpl && fetchImpl !== globalThis.fetch) {
    return fetchImpl;
  }
  return (input, init) => globalThis.fetch(input, init);
}

function encodeBasicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

function extractEtag(headers: Headers): string | undefined {
  const value = headers.get('etag')?.trim();
  return value || undefined;
}

function extractPayloadRevision(
  payload: VaultBackupPayload | null | undefined,
): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  if (typeof payload.syncRevision === 'number' && Number.isFinite(payload.syncRevision)) {
    return String(payload.syncRevision);
  }
  return undefined;
}

interface GitHubGistFile {
  filename?: string;
  content?: string;
  truncated?: boolean;
  raw_url?: string;
  size?: number;
}

interface GitHubGistResponse {
  id?: string;
  description?: string | null;
  public?: boolean;
  updated_at?: string;
  history?: Array<{ version?: string }>;
  files?: Record<string, GitHubGistFile>;
}

function extractGistMeta(
  data: GitHubGistResponse,
  headers?: Headers,
): { revision?: string; etag?: string } {
  const version = data.history?.[0]?.version?.trim();
  const updatedAt = data.updated_at?.trim();
  const revision = version || updatedAt || undefined;
  const etag = headers ? extractEtag(headers) : undefined;
  return {
    ...(etag ? { etag } : {}),
    ...(revision ? { revision } : {}),
  };
}

function matchesGistRevision(expected: string, data: GitHubGistResponse): boolean {
  const version = data.history?.[0]?.version?.trim();
  const updatedAt = data.updated_at?.trim();
  if (version && expected === version) return true;
  if (updatedAt && expected === updatedAt) return true;
  return false;
}

function hasMissingGistScope(headers: Headers): boolean {
  const rawScopes = headers.get('x-oauth-scopes');
  if (rawScopes === null) {
    // Fine-grained PAT 或部分代理不返回 X-OAuth-Scopes 头，不误判缺权限
    return false;
  }
  const scopes = rawScopes
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return !scopes.includes('gist');
}

export class WebDavSyncAdapter implements SyncAdapterWithMeta {
  readonly name = 'WebDAV';
  private readonly baseUrl: string;
  private readonly filePath: string;
  private readonly targetUrl: string;
  private readonly snapshotPath: string;
  private readonly snapshotUrl: string;
  private readonly mediaManifestPath: string;
  private readonly mediaManifestUrl: string;
  private readonly mediaDirPath: string;
  private readonly authHeader: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: SyncConfig, fetchImpl?: typeof fetch) {
    const base = config.webdavUrl.trim().replace(/\/+$/, '');
    if (!base) throw new Error('请先配置 WebDAV 地址');
    this.baseUrl = base;
    this.filePath = normalizeWebdavFilePath(config.webdavPath);
    this.targetUrl = `${base}${this.filePath}`;
    this.snapshotPath = deriveWebdavSnapshotPath(this.filePath);
    this.snapshotUrl = `${base}${this.snapshotPath}`;
    this.mediaManifestPath = deriveWebdavMediaManifestPath(this.filePath);
    this.mediaManifestUrl = `${base}${this.mediaManifestPath}`;
    this.mediaDirPath = deriveWebdavMediaDirPath(this.filePath);
    this.authHeader = encodeBasicAuth(config.webdavUsername, config.webdavPassword);
    this.fetchFn = wrapFetch(fetchImpl);
  }

  private async ensureParentDirectories(filePath: string): Promise<void> {
    const dirs = extractParentDirectoryPaths(filePath);
    for (const dirPath of dirs) {
      const res = await this.fetchFn(`${this.baseUrl}${dirPath}`, {
        method: 'MKCOL',
        headers: { Authorization: this.authHeader },
      });
      if (res.status === 401 || res.status === 403 || res.status >= 500) {
        throw new Error(`WebDAV 创建目录失败 (HTTP ${res.status})`);
      }
      // 201 Created / 200 / 204 / 405 Method Not Allowed (已存在) / 301 / 302 均继续处理下一级
    }
  }

  async pullWithMeta(): Promise<SyncPullResult> {
    const res = await this.fetchFn(this.targetUrl, {
      method: 'GET',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404) return { payload: null };
    if (!res.ok) {
      throw new Error(`WebDAV 拉取失败 (HTTP ${res.status})`);
    }
    const payload = (await res.json()) as VaultBackupPayload;
    const etag = extractEtag(res.headers);
    const revision = extractPayloadRevision(payload);
    return {
      payload,
      ...(etag ? { etag } : {}),
      ...(revision ? { revision } : {}),
    };
  }

  async pull(): Promise<VaultBackupPayload | null> {
    const { payload } = await this.pullWithMeta();
    return payload;
  }

  async pushWithMeta(
    payload: VaultBackupPayload,
    options?: SyncPushOptions,
  ): Promise<SyncPushResult> {
    const expectedEtag = options?.expectedEtag?.trim();
    const expectedRevision = options?.expectedRevision?.trim();

    // 当服务端不提供 ETag 但调用方持有 expectedRevision 时，先轻量校验远端 syncRevision 防并发覆写
    if (!expectedEtag && expectedRevision) {
      const checkRes = await this.fetchFn(this.targetUrl, {
        method: 'GET',
        headers: { Authorization: this.authHeader },
      });
      if (checkRes.ok) {
        let remotePayload: VaultBackupPayload | null = null;
        try {
          remotePayload = (await checkRes.json()) as VaultBackupPayload;
        } catch {
          remotePayload = null;
        }
        const remoteRevision = extractPayloadRevision(remotePayload);
        const remoteEtag = extractEtag(checkRes.headers);
        if (remoteRevision !== undefined && remoteRevision !== expectedRevision) {
          throw new SyncPreconditionError('远端 WebDAV 备份版本已被其他设备推进', {
            ...(remoteEtag ? { remoteEtag } : {}),
            remoteRevision,
          });
        }
      } else if (checkRes.status !== 404 && checkRes.status !== 409) {
        throw new Error(`WebDAV 上传前校验失败 (HTTP ${checkRes.status})`);
      }
    }

    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (expectedEtag) {
      headers['If-Match'] = expectedEtag;
    }

    const body = JSON.stringify(payload);
    let res = await this.fetchFn(this.targetUrl, {
      method: 'PUT',
      headers,
      body,
    });

    if (res.status === 412) {
      const remoteEtag = extractEtag(res.headers);
      throw new SyncPreconditionError('远端 WebDAV 备份已被其他设备更新 (HTTP 412)', {
        ...(remoteEtag ? { remoteEtag } : {}),
      });
    }

    // 父目录尚不存在时返回 409 或 404：自动逐级 MKCOL 后重试 PUT 一次
    if (
      (res.status === 409 || res.status === 404) &&
      extractParentDirectoryPaths(this.filePath).length > 0
    ) {
      await this.ensureParentDirectories(this.filePath);
      res = await this.fetchFn(this.targetUrl, {
        method: 'PUT',
        headers,
        body,
      });
      if (res.status === 412) {
        const remoteEtag = extractEtag(res.headers);
        throw new SyncPreconditionError('远端 WebDAV 备份已被其他设备更新 (HTTP 412)', {
          ...(remoteEtag ? { remoteEtag } : {}),
        });
      }
    }

    if (!res.ok) {
      throw new Error(`WebDAV 上传失败 (HTTP ${res.status})`);
    }

    const etag = extractEtag(res.headers);
    const revision = extractPayloadRevision(payload);
    return {
      ...(etag ? { etag } : {}),
      ...(revision ? { revision } : {}),
    };
  }

  async push(payload: VaultBackupPayload): Promise<void> {
    await this.pushWithMeta(payload);
  }

  async pullSnapshots(): Promise<SnapshotSyncBundle | null> {
    const res = await this.fetchFn(this.snapshotUrl, {
      method: 'GET',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`WebDAV 拉取快照包失败 (HTTP ${res.status})`);
    }
    return (await res.json()) as SnapshotSyncBundle;
  }

  async pushSnapshots(bundle: SnapshotSyncBundle): Promise<void> {
    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'Content-Type': 'application/json; charset=utf-8',
    };
    const body = JSON.stringify(bundle);
    let res = await this.fetchFn(this.snapshotUrl, {
      method: 'PUT',
      headers,
      body,
    });

    if (
      (res.status === 409 || res.status === 404) &&
      extractParentDirectoryPaths(this.snapshotPath).length > 0
    ) {
      await this.ensureParentDirectories(this.snapshotPath);
      res = await this.fetchFn(this.snapshotUrl, {
        method: 'PUT',
        headers,
        body,
      });
    }

    if (!res.ok) {
      throw new Error(`WebDAV 上传快照包失败 (HTTP ${res.status})`);
    }
  }

  private mediaAssetPath(hash: string, ext: string): string {
    const safeExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '');
    return `${this.mediaDirPath}/${hash}.${safeExt}`;
  }

  async pullMediaManifest(): Promise<MediaSyncManifest | null> {
    const res = await this.fetchFn(this.mediaManifestUrl, {
      method: 'GET',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`WebDAV 拉取媒体清单失败 (HTTP ${res.status})`);
    }
    return (await res.json()) as MediaSyncManifest;
  }

  async pushMediaManifest(manifest: MediaSyncManifest): Promise<void> {
    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'Content-Type': 'application/json; charset=utf-8',
    };
    const body = JSON.stringify(manifest);
    let res = await this.fetchFn(this.mediaManifestUrl, {
      method: 'PUT',
      headers,
      body,
    });
    if (
      (res.status === 409 || res.status === 404) &&
      extractParentDirectoryPaths(this.mediaManifestPath).length > 0
    ) {
      await this.ensureParentDirectories(this.mediaManifestPath);
      res = await this.fetchFn(this.mediaManifestUrl, {
        method: 'PUT',
        headers,
        body,
      });
    }
    if (!res.ok) {
      throw new Error(`WebDAV 上传媒体清单失败 (HTTP ${res.status})`);
    }
  }

  async hasMediaAsset(hash: string, ext: string): Promise<boolean> {
    const path = this.mediaAssetPath(hash, ext);
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: 'HEAD',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404 || res.status === 409) return false;
    return res.ok;
  }

  async pullMediaAsset(hash: string, ext: string): Promise<Uint8Array | null> {
    const path = this.mediaAssetPath(hash, ext);
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`WebDAV 拉取媒体文件失败 (HTTP ${res.status})`);
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  async pushMediaAsset(
    hash: string,
    ext: string,
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<void> {
    const path = this.mediaAssetPath(hash, ext);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'Content-Type': mimeType,
    };
    let res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: 'PUT',
      headers,
      body: copy,
    });
    if (
      (res.status === 409 || res.status === 404) &&
      extractParentDirectoryPaths(path).length > 0
    ) {
      await this.ensureParentDirectories(path);
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: 'PUT',
        headers,
        body: copy,
      });
    }
    if (!res.ok) {
      throw new Error(`WebDAV 上传媒体文件失败 (HTTP ${res.status})`);
    }
  }

  async deleteMediaAsset(hash: string, ext: string): Promise<boolean> {
    const path = this.mediaAssetPath(hash, ext);
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: 'DELETE',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404 || res.ok) return true;
    throw new Error(`WebDAV 删除媒体文件失败 (HTTP ${res.status})`);
  }

  async deleteMediaManifest(): Promise<boolean> {
    const res = await this.fetchFn(this.mediaManifestUrl, {
      method: 'DELETE',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404 || res.ok) return true;
    throw new Error(`WebDAV 删除媒体清单失败 (HTTP ${res.status})`);
  }

  async listRemoteMediaFiles(): Promise<{
    supported: boolean;
    files: Array<{ name: string; hash: string; ext: string }>;
  }> {
    const dirUrl = `${this.baseUrl}${this.mediaDirPath}/`;
    const res = await this.fetchFn(dirUrl, {
      method: 'PROPFIND',
      headers: {
        Authorization: this.authHeader,
        Depth: '1',
      },
    });
    if (res.status === 404) {
      return { supported: true, files: [] };
    }
    if (res.status === 405 || res.status === 501) {
      return { supported: false, files: [] };
    }
    if (!res.ok) {
      return { supported: false, files: [] };
    }
    const xml = await res.text();
    const hrefRe = /<[^:>]*:?href[^>]*>([^<]+)<\/[^:>]*:?href>/gi;
    const fileRe = /^([0-9a-f]{64})\.(webp|png|jpg|jpeg|gif)$/i;
    const seen = new Set<string>();
    const files: Array<{ name: string; hash: string; ext: string }> = [];

    for (const match of xml.matchAll(hrefRe)) {
      const rawHref = (match[1] ?? '').trim();
      if (!rawHref) continue;
      const cleaned = rawHref.split('?')[0]?.split('#')[0]?.replace(/\/+$/, '') ?? '';
      const lastSeg = cleaned.slice(cleaned.lastIndexOf('/') + 1);
      let decoded = lastSeg;
      try {
        decoded = decodeURIComponent(lastSeg);
      } catch {
        // keep raw segment
      }
      const fm = decoded.match(fileRe);
      if (!fm) continue;
      const hash = fm[1]!.toLowerCase();
      const ext = fm[2]!.toLowerCase();
      const name = `${hash}.${ext}`;
      if (seen.has(name)) continue;
      seen.add(name);
      files.push({ name, hash, ext });
    }

    return { supported: true, files };
  }

  async testConnection(): Promise<SyncConnectionTestResult> {
    const startedAt = Date.now();
    try {
      const res = await this.fetchFn(this.targetUrl, {
        method: 'GET',
        headers: { Authorization: this.authHeader },
      });
      const latencyMs = Math.max(0, Date.now() - startedAt);

      if (res.ok) {
        let remoteBookmarkCount: number | undefined;
        let remoteRevision: string | undefined;
        try {
          const parsed = (await res.json()) as Partial<VaultBackupPayload>;
          if (parsed && Array.isArray(parsed.bookmarks)) {
            remoteBookmarkCount = parsed.bookmarks.length;
          }
          remoteRevision =
            extractPayloadRevision(parsed as VaultBackupPayload) ?? extractEtag(res.headers);
        } catch {
          return {
            ok: true,
            latencyMs,
            remoteExists: true,
            message: '连接成功，远端目标文件已存在（非 DoKeep 标准 JSON 格式）',
            hint: '请核对备份路径，确认不会覆盖其他重要文件。',
          };
        }

        return {
          ok: true,
          latencyMs,
          remoteExists: true,
          ...(remoteBookmarkCount !== undefined ? { remoteBookmarkCount } : {}),
          ...(remoteRevision ? { remoteRevision } : {}),
          message:
            remoteBookmarkCount !== undefined
              ? `连接成功，远端已有 ${remoteBookmarkCount} 条收藏备份（耗时 ${latencyMs} ms）`
              : `连接成功，远端备份文件已存在（耗时 ${latencyMs} ms）`,
        };
      }

      if (res.status === 401) {
        return {
          ok: false,
          latencyMs,
          message: 'WebDAV 鉴权失败 (HTTP 401)',
          hint: '请检查账号与密码是否正确；坚果云 / Nextcloud 用户请确认使用的是应用专用密码而非登录密码。',
        };
      }

      if (res.status === 403 || res.status === 405) {
        return {
          ok: false,
          latencyMs,
          message: `WebDAV 读写权限不足或方法受限 (HTTP ${res.status})`,
          hint: '请检查账号是否具备读写权限，以及服务端是否允许 WebDAV 访问该路径。',
        };
      }

      if (res.status === 409) {
        return {
          ok: true,
          latencyMs,
          remoteExists: false,
          message: '连接正常，父目录尚未创建，首次同步将自动创建',
          hint: '同步时会自动逐级发送 MKCOL 创建父目录并写入备份文件。',
        };
      }

      if (res.status === 404) {
        // 进一步非破坏性 PROPFIND 根地址以排查“404 但实际未通过鉴权”的服务端
        try {
          const probe = await this.fetchFn(`${this.baseUrl}/`, {
            method: 'PROPFIND',
            headers: {
              Authorization: this.authHeader,
              Depth: '0',
            },
          });
          const totalLatencyMs = Math.max(0, Date.now() - startedAt);
          if (probe.status === 401) {
            return {
              ok: false,
              latencyMs: totalLatencyMs,
              message: 'WebDAV 鉴权失败 (HTTP 401)',
              hint: '请检查账号与密码；坚果云用户请使用应用专用密码。',
            };
          }
          if (probe.status === 403) {
            return {
              ok: false,
              latencyMs: totalLatencyMs,
              message: 'WebDAV 访问被拒绝 (HTTP 403)',
              hint: '请检查该账号是否具备对应目录的读写权限。',
            };
          }
          return {
            ok: true,
            latencyMs: totalLatencyMs,
            remoteExists: false,
            message: '连接正常，远端备份尚未创建，首次同步将自动生成',
            hint: '若父目录尚不存在，首次同步将自动创建目录。',
          };
        } catch {
          return {
            ok: true,
            latencyMs,
            remoteExists: false,
            message: '连接正常，远端备份尚未创建，首次同步将自动生成',
            hint: '若父目录尚不存在，首次同步将自动创建目录。',
          };
        }
      }

      return {
        ok: false,
        latencyMs,
        message: `WebDAV 服务返回异常状态 (HTTP ${res.status})`,
        hint: '请检查 WebDAV 服务运行状态与地址配置。',
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      return {
        ok: false,
        latencyMs,
        message: `无法连接 WebDAV 服务：${(err as Error).message || '网络异常'}`,
        hint: '请检查服务器地址是否填写正确、网络是否可达，以及扩展是否已获该站点访问权限。',
      };
    }
  }
}

export class GistSyncAdapter implements SyncAdapterWithMeta {
  readonly name = 'GitHub Gist';
  private readonly token: string;
  private gistId: string;
  private readonly fetchFn: typeof fetch;
  private readonly filename = 'dokeep-backup.json';

  constructor(config: SyncConfig, fetchImpl?: typeof fetch) {
    if (!config.gistToken.trim()) {
      throw new Error('请先配置 GitHub Personal Access Token (gist 权限)');
    }
    this.token = config.gistToken.trim();
    this.gistId = config.gistId.trim();
    this.fetchFn = wrapFetch(fetchImpl);
  }

  get resolvedGistId(): string {
    return this.gistId;
  }

  private async resolveGistFileContent(file: GitHubGistFile | undefined): Promise<string | null> {
    if (!file) return null;
    if (file.truncated && file.raw_url) {
      const rawRes = await this.fetchFn(file.raw_url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.token}` },
      });
      if (!rawRes.ok) {
        throw new Error(`GitHub Gist 拉取完整文件失败 (HTTP ${rawRes.status})`);
      }
      return await rawRes.text();
    }
    return typeof file.content === 'string' && file.content.length > 0 ? file.content : null;
  }

  async pullWithMeta(): Promise<SyncPullResult> {
    if (!this.gistId) return { payload: null };
    const res = await this.fetchFn(`https://api.github.com/gists/${this.gistId}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
      },
    });
    if (res.status === 404) return { payload: null };
    if (!res.ok) {
      throw new Error(`GitHub Gist 拉取失败 (HTTP ${res.status})`);
    }
    const data = (await res.json()) as GitHubGistResponse;
    const meta = extractGistMeta(data, res.headers);
    const content = await this.resolveGistFileContent(data.files?.[this.filename]);
    if (!content) {
      return {
        payload: null,
        ...meta,
      };
    }
    const payload = JSON.parse(content) as VaultBackupPayload;
    const revision = meta.revision ?? extractPayloadRevision(payload);
    return {
      payload,
      ...(meta.etag ? { etag: meta.etag } : {}),
      ...(revision ? { revision } : {}),
    };
  }

  async pull(): Promise<VaultBackupPayload | null> {
    const { payload } = await this.pullWithMeta();
    return payload;
  }

  async pushWithMeta(
    payload: VaultBackupPayload,
    options?: SyncPushOptions,
  ): Promise<SyncPushResult> {
    const expectedRevision = options?.expectedRevision?.trim();
    const expectedEtag = options?.expectedEtag?.trim();

    // 已有 Gist 且传入期望版本/ETag 时，推送前核对远端是否被其他浏览器推进，避免盲覆盖
    if (this.gistId && (expectedRevision || expectedEtag)) {
      const checkRes = await this.fetchFn(`https://api.github.com/gists/${this.gistId}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
        },
      });
      if (checkRes.ok) {
        const remoteData = (await checkRes.json()) as GitHubGistResponse;
        const remoteMeta = extractGistMeta(remoteData, checkRes.headers);
        if (expectedEtag && remoteMeta.etag && remoteMeta.etag !== expectedEtag) {
          throw new SyncPreconditionError('远端 GitHub Gist 已被其他浏览器更新', {
            remoteEtag: remoteMeta.etag,
            ...(remoteMeta.revision ? { remoteRevision: remoteMeta.revision } : {}),
          });
        }
        if (expectedRevision) {
          const hasGistVersion = Boolean(
            remoteData.history?.[0]?.version?.trim() || remoteData.updated_at?.trim(),
          );
          if (hasGistVersion && !matchesGistRevision(expectedRevision, remoteData)) {
            throw new SyncPreconditionError('远端 GitHub Gist 已被其他浏览器更新', {
              ...(remoteMeta.etag ? { remoteEtag: remoteMeta.etag } : {}),
              ...(remoteMeta.revision ? { remoteRevision: remoteMeta.revision } : {}),
            });
          }
          if (!hasGistVersion) {
            const rawContent = remoteData.files?.[this.filename]?.content;
            if (rawContent) {
              try {
                const remotePayload = JSON.parse(rawContent) as VaultBackupPayload;
                const payloadRev = extractPayloadRevision(remotePayload);
                if (payloadRev !== undefined && payloadRev !== expectedRevision) {
                  throw new SyncPreconditionError('远端 GitHub Gist 已被其他浏览器更新', {
                    ...(remoteMeta.etag ? { remoteEtag: remoteMeta.etag } : {}),
                    remoteRevision: payloadRev,
                  });
                }
              } catch (err) {
                if (err instanceof SyncPreconditionError) throw err;
              }
            }
          }
        }
      } else if (checkRes.status !== 404) {
        throw new Error(`GitHub Gist 拉取失败 (HTTP ${checkRes.status})`);
      }
    }

    const isUpdate = Boolean(this.gistId);
    const url = isUpdate
      ? `https://api.github.com/gists/${this.gistId}`
      : 'https://api.github.com/gists';

    const res = await this.fetchFn(url, {
      method: isUpdate ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: 'DoKeep Backup (Sanitized)',
        public: false,
        files: {
          [this.filename]: { content: JSON.stringify(payload) },
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`GitHub Gist 同步失败 (HTTP ${res.status})`);
    }

    const data = (await res.json()) as GitHubGistResponse;
    if (data.id) this.gistId = data.id;
    const meta = extractGistMeta(data, res.headers);
    const revision = meta.revision ?? extractPayloadRevision(payload);
    return {
      ...(meta.etag ? { etag: meta.etag } : {}),
      ...(revision ? { revision } : {}),
    };
  }

  async push(payload: VaultBackupPayload): Promise<void> {
    await this.pushWithMeta(payload);
  }

  async testConnection(): Promise<SyncConnectionTestResult> {
    const startedAt = Date.now();
    try {
      if (this.gistId) {
        const res = await this.fetchFn(`https://api.github.com/gists/${this.gistId}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: 'application/vnd.github+json',
          },
        });
        const latencyMs = Math.max(0, Date.now() - startedAt);

        if (res.status === 401) {
          return {
            ok: false,
            latencyMs,
            message: 'GitHub Token 无效或已过期 (HTTP 401)',
            hint: '请重新生成具备 gist 权限的 Personal Access Token。',
          };
        }
        if (res.status === 403) {
          return {
            ok: false,
            latencyMs,
            message: 'GitHub API 访问受限 (HTTP 403)',
            hint: '请检查 Token 权限或是否触发了 GitHub API 速率限制。',
          };
        }
        if (res.status === 404) {
          return {
            ok: false,
            latencyMs,
            remoteExists: false,
            message: '未找到指定的 Gist (HTTP 404)',
            hint: '请核对 Gist ID 是否正确、Token 是否具备 gist 权限，或清空 Gist ID 改用自动查找/新建。',
          };
        }
        if (!res.ok) {
          return {
            ok: false,
            latencyMs,
            message: `GitHub Gist 连接异常 (HTTP ${res.status})`,
            hint: '请稍后重试或检查 GitHub 服务状态。',
          };
        }

        if (hasMissingGistScope(res.headers)) {
          return {
            ok: false,
            latencyMs,
            remoteExists: true,
            message: 'GitHub Token 缺少 gist 权限',
            hint: '请在 GitHub Token 设置中勾选 gist 权限后再同步。',
          };
        }

        const data = (await res.json()) as GitHubGistResponse;
        const meta = extractGistMeta(data, res.headers);
        const content = await this.resolveGistFileContent(data.files?.[this.filename]);
        if (!content) {
          return {
            ok: true,
            latencyMs,
            remoteExists: false,
            ...(meta.revision ? { remoteRevision: meta.revision } : {}),
            message: `连接成功，目标 Gist 尚未写入 DoKeep 备份（耗时 ${latencyMs} ms）`,
            hint: '首次同步时将自动创建 dokeep-backup.json 文件。',
          };
        }

        let remoteBookmarkCount: number | undefined;
        try {
          const parsed = JSON.parse(content) as Partial<VaultBackupPayload>;
          if (parsed && Array.isArray(parsed.bookmarks)) {
            remoteBookmarkCount = parsed.bookmarks.length;
          }
        } catch {
          // 保持连接可用提示，具体解析错误由同步流程暴露
        }

        return {
          ok: true,
          latencyMs,
          remoteExists: true,
          ...(remoteBookmarkCount !== undefined ? { remoteBookmarkCount } : {}),
          ...(meta.revision ? { remoteRevision: meta.revision } : {}),
          message:
            remoteBookmarkCount !== undefined
              ? `连接成功，远端 Gist 已有 ${remoteBookmarkCount} 条收藏备份（耗时 ${latencyMs} ms）`
              : `连接成功，远端 Gist 备份文件已存在（耗时 ${latencyMs} ms）`,
        };
      }

      const res = await this.fetchFn('https://api.github.com/user', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
        },
      });
      const latencyMs = Math.max(0, Date.now() - startedAt);

      if (res.status === 401) {
        return {
          ok: false,
          latencyMs,
          message: 'GitHub Token 无效或已过期 (HTTP 401)',
          hint: '请重新生成具备 gist 权限的 Personal Access Token。',
        };
      }
      if (res.status === 403) {
        return {
          ok: false,
          latencyMs,
          message: 'GitHub API 访问受限 (HTTP 403)',
          hint: '请检查 Token 权限或 API 频率限制。',
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          latencyMs,
          message: `GitHub 连接失败 (HTTP ${res.status})`,
          hint: '请检查网络连通性或稍后重试。',
        };
      }

      if (hasMissingGistScope(res.headers)) {
        return {
          ok: false,
          latencyMs,
          remoteExists: false,
          message: 'GitHub Token 缺少 gist 权限',
          hint: '当前 Token 未勾选 gist 权限，无法创建或读写私有 Gist。',
        };
      }

      let login = '';
      try {
        const user = (await res.json()) as { login?: string };
        login = user.login?.trim() ?? '';
      } catch {
        login = '';
      }

      return {
        ok: true,
        latencyMs,
        remoteExists: false,
        message: login
          ? `Token 验证成功（@${login}，耗时 ${latencyMs} ms），首次同步将自动创建私有 Gist`
          : `Token 验证成功（耗时 ${latencyMs} ms），首次同步将自动创建私有 Gist`,
        hint: '若已在其他浏览器同步过，可使用「自动查找已有备份」一键关联。',
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      return {
        ok: false,
        latencyMs,
        message: `无法连接 GitHub API：${(err as Error).message || '网络异常'}`,
        hint: '请检查网络连通性，以及浏览器是否已授予 api.github.com 站点访问权限。',
      };
    }
  }
}

/** 自动扫描账号下包含 dokeep-backup.json 的私有 Gist（供第二台浏览器一键自动关联） */
export async function discoverExistingDoKeepGists(
  token: string,
  fetchImpl?: typeof fetch,
): Promise<DiscoveredGistItem[]> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error('请先配置 GitHub Personal Access Token (gist 权限)');
  }

  const fetchFn = wrapFetch(fetchImpl);
  const res = await fetchFn('https://api.github.com/gists?per_page=100', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${trimmed}`,
      Accept: 'application/vnd.github+json',
    },
  });

  if (!res.ok) {
    throw new Error(`查找已有 DoKeep Gist 失败 (HTTP ${res.status})`);
  }

  const list = (await res.json()) as unknown;
  if (!Array.isArray(list)) {
    return [];
  }

  const targetFilename = 'dokeep-backup.json';
  const matched: DiscoveredGistItem[] = [];

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as GitHubGistResponse;
    if (item.public !== false) continue;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    const file = item.files?.[targetFilename];
    if (!file) continue;

    matched.push({
      id: item.id.trim(),
      description: (item.description ?? '').trim(),
      updatedAt: item.updated_at ?? '',
      filename: file.filename || targetFilename,
      ...(typeof file.size === 'number' && Number.isFinite(file.size)
        ? { sizeBytes: file.size }
        : {}),
    });
  }

  matched.sort((a, b) => {
    const aHasDoKeep = a.description.toLowerCase().includes('dokeep') ? 1 : 0;
    const bHasDoKeep = b.description.toLowerCase().includes('dokeep') ? 1 : 0;
    if (aHasDoKeep !== bHasDoKeep) {
      return bHasDoKeep - aHasDoKeep;
    }
    const timeA = Date.parse(a.updatedAt);
    const timeB = Date.parse(b.updatedAt);
    if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
      return timeB - timeA;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return matched;
}

export function createSyncAdapter(
  config: SyncConfig,
  fetchImpl?: typeof fetch,
): SyncAdapterWithMeta {
  if (config.provider === 'webdav') {
    return new WebDavSyncAdapter(config, fetchImpl);
  }
  if (config.provider === 'gist') {
    return new GistSyncAdapter(config, fetchImpl);
  }
  throw new Error('当前未启用云同步，请先选择 WebDAV 或 GitHub Gist');
}
