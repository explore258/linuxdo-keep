import type { SyncConfig } from '@/types';
import type { VaultBackupPayload } from './exporter';

export interface SyncAdapter {
  name: string;
  push(payload: VaultBackupPayload): Promise<void>;
  pull(): Promise<VaultBackupPayload | null>;
}

function encodeBasicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

export class WebDavSyncAdapter implements SyncAdapter {
  readonly name = 'WebDAV';
  private readonly targetUrl: string;
  private readonly authHeader: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: SyncConfig, fetchImpl: typeof fetch = fetch) {
    const base = config.webdavUrl.trim().replace(/\/+$/, '');
    const filePath = config.webdavPath.trim().startsWith('/')
      ? config.webdavPath.trim()
      : `/${config.webdavPath.trim()}`;
    if (!base) throw new Error('请先配置 WebDAV 地址');
    this.targetUrl = `${base}${filePath}`;
    this.authHeader = encodeBasicAuth(config.webdavUsername, config.webdavPassword);
    this.fetchFn = fetchImpl;
  }

  async push(payload: VaultBackupPayload): Promise<void> {
    const res = await this.fetchFn(this.targetUrl, {
      method: 'PUT',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`WebDAV 上传失败 (HTTP ${res.status})`);
    }
  }

  async pull(): Promise<VaultBackupPayload | null> {
    const res = await this.fetchFn(this.targetUrl, {
      method: 'GET',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`WebDAV 拉取失败 (HTTP ${res.status})`);
    }
    return (await res.json()) as VaultBackupPayload;
  }
}

export class GistSyncAdapter implements SyncAdapter {
  readonly name = 'GitHub Gist';
  private readonly token: string;
  private gistId: string;
  private readonly fetchFn: typeof fetch;
  private readonly filename = 'dokeep-backup.json';

  constructor(config: SyncConfig, fetchImpl: typeof fetch = fetch) {
    if (!config.gistToken.trim()) {
      throw new Error('请先配置 GitHub Personal Access Token (gist 权限)');
    }
    this.token = config.gistToken.trim();
    this.gistId = config.gistId.trim();
    this.fetchFn = fetchImpl;
  }

  get resolvedGistId(): string {
    return this.gistId;
  }

  async push(payload: VaultBackupPayload): Promise<void> {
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

    const data = (await res.json()) as { id?: string };
    if (data.id) this.gistId = data.id;
  }

  async pull(): Promise<VaultBackupPayload | null> {
    if (!this.gistId) return null;
    const res = await this.fetchFn(`https://api.github.com/gists/${this.gistId}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
      },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`GitHub Gist 拉取失败 (HTTP ${res.status})`);
    }
    const data = (await res.json()) as {
      files?: Record<string, { content?: string }>;
    };
    const content = data.files?.[this.filename]?.content;
    if (!content) return null;
    return JSON.parse(content) as VaultBackupPayload;
  }
}

export function createSyncAdapter(config: SyncConfig, fetchImpl?: typeof fetch): SyncAdapter {
  if (config.provider === 'webdav') {
    return new WebDavSyncAdapter(config, fetchImpl);
  }
  if (config.provider === 'gist') {
    return new GistSyncAdapter(config, fetchImpl);
  }
  throw new Error('当前未启用云同步，请先选择 WebDAV 或 GitHub Gist');
}
