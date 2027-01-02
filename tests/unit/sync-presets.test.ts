// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  mergeSettings,
  normalizeAutoSyncDebounceSeconds,
  normalizeAutoSyncIntervalMinutes,
  sanitizeSettingsForExport,
  VALID_AUTO_SYNC_INTERVAL_MINUTES,
} from '@/core/settings/store';
import {
  DEFAULT_WEBDAV_BACKUP_PATH,
  deriveWebdavSnapshotPath,
  extractParentDirectoryPaths,
  normalizeWebdavFilePath,
  WEBDAV_PRESETS,
} from '@/core/sync/presets';
import { DEFAULT_SETTINGS } from '@/types';

describe('WebDAV 预设与路径推导工具 (sync-presets)', () => {
  it('WEBDAV_PRESETS 包含坚果云、Alist、Nextcloud 与自定义四项预设及中文配置提示', () => {
    expect(WEBDAV_PRESETS.map((p) => p.id)).toEqual(['jianguoyun', 'alist', 'nextcloud', 'custom']);

    for (const preset of WEBDAV_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.defaultPath).toBe(DEFAULT_WEBDAV_BACKUP_PATH);
      expect(preset.hint.length).toBeGreaterThan(10);
    }

    const jianguoyun = WEBDAV_PRESETS.find((p) => p.id === 'jianguoyun');
    expect(jianguoyun?.defaultUrl).toBe('https://dav.jianguoyun.com/dav/');
    expect(jianguoyun?.hint).toContain('应用专用密码');
  });

  it('deriveWebdavSnapshotPath 正确推导同目录伴生快照路径并具备幂等性', () => {
    expect(deriveWebdavSnapshotPath('/dokeep/backup.json')).toBe('/dokeep/backup.snapshots.json');
    expect(deriveWebdavSnapshotPath('/backup')).toBe('/backup.snapshots.json');
    expect(deriveWebdavSnapshotPath('dokeep/backup.json')).toBe('/dokeep/backup.snapshots.json');
    expect(deriveWebdavSnapshotPath('/nested/dir/Vault.JSON')).toBe(
      '/nested/dir/Vault.snapshots.json',
    );
    expect(deriveWebdavSnapshotPath('/dokeep/backup.bak')).toBe(
      '/dokeep/backup.bak.snapshots.json',
    );
    expect(deriveWebdavSnapshotPath('/dokeep/backup.snapshots.json')).toBe(
      '/dokeep/backup.snapshots.json',
    );
    expect(deriveWebdavSnapshotPath('///dokeep//backup.json/')).toBe(
      '/dokeep/backup.snapshots.json',
    );
    expect(deriveWebdavSnapshotPath('')).toBe('/dokeep/backup.snapshots.json');
    expect(deriveWebdavSnapshotPath('/')).toBe('/dokeep/backup.snapshots.json');
  });

  it('extractParentDirectoryPaths 按由浅入深返回全部父目录并清理非法路径段', () => {
    expect(extractParentDirectoryPaths('/dokeep/backup.json')).toEqual(['/dokeep']);
    expect(extractParentDirectoryPaths('/a/b/c/backup.json')).toEqual(['/a', '/a/b', '/a/b/c']);
    expect(extractParentDirectoryPaths('dokeep/sub/backup.json')).toEqual([
      '/dokeep',
      '/dokeep/sub',
    ]);
    expect(extractParentDirectoryPaths('/backup.json')).toEqual([]);
    expect(extractParentDirectoryPaths('')).toEqual([]);
    expect(extractParentDirectoryPaths('/')).toEqual([]);
    expect(extractParentDirectoryPaths('/../dokeep/./sub//backup.json')).toEqual([
      '/dokeep',
      '/dokeep/sub',
    ]);
    expect(normalizeWebdavFilePath('\\dokeep\\backup.json')).toBe('/dokeep/backup.json');
  });
});

describe('SyncConfig 默认值、规范化与脱敏导出 (settings/store)', () => {
  it('DEFAULT_SETTINGS.sync 与 mergeSettings 提供安全默认值并兼容老用户配置', () => {
    expect(DEFAULT_SETTINGS.sync.autoSyncEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.sync.autoSyncIntervalMinutes).toBe(15);
    expect(DEFAULT_SETTINGS.sync.autoSyncDebounceSeconds).toBe(20);
    expect(DEFAULT_SETTINGS.sync.syncSnapshots).toBe(false);

    // 模拟老配置缺少新增字段
    const legacy = mergeSettings({
      sync: {
        provider: 'webdav',
        webdavUrl: 'https://dav.jianguoyun.com/dav/',
        webdavUsername: 'alice@example.com',
        webdavPassword: 'app-password',
        webdavPath: '/dokeep/backup.json',
        gistToken: '',
        gistId: '',
        lastSyncedAt: 1_700_000_000_000,
      },
    });
    expect(legacy.sync.autoSyncEnabled).toBe(false);
    expect(legacy.sync.autoSyncIntervalMinutes).toBe(15);
    expect(legacy.sync.autoSyncDebounceSeconds).toBe(20);
    expect(legacy.sync.syncSnapshots).toBe(false);
    expect(legacy.sync.lastSyncedAt).toBe(1_700_000_000_000);
    expect(legacy.sync.webdavUsername).toBe('alice@example.com');
  });

  it('autoSyncIntervalMinutes 与 autoSyncDebounceSeconds 严格校验并在非法时回落默认值', () => {
    for (const valid of VALID_AUTO_SYNC_INTERVAL_MINUTES) {
      expect(normalizeAutoSyncIntervalMinutes(valid)).toBe(valid);
    }
    expect(normalizeAutoSyncIntervalMinutes(10)).toBe(15);
    expect(normalizeAutoSyncIntervalMinutes(0)).toBe(15);
    expect(normalizeAutoSyncIntervalMinutes(-5)).toBe(15);
    expect(normalizeAutoSyncIntervalMinutes('30')).toBe(15);
    expect(normalizeAutoSyncIntervalMinutes(undefined)).toBe(15);

    expect(normalizeAutoSyncDebounceSeconds(5)).toBe(5);
    expect(normalizeAutoSyncDebounceSeconds(20)).toBe(20);
    expect(normalizeAutoSyncDebounceSeconds(120)).toBe(120);
    expect(normalizeAutoSyncDebounceSeconds(35.6)).toBe(36);
    expect(normalizeAutoSyncDebounceSeconds(4)).toBe(20);
    expect(normalizeAutoSyncDebounceSeconds(121)).toBe(20);
    expect(normalizeAutoSyncDebounceSeconds(Number.NaN)).toBe(20);
    expect(normalizeAutoSyncDebounceSeconds('20')).toBe(20);

    const normalized = mergeSettings({
      sync: {
        ...DEFAULT_SETTINGS.sync,
        autoSyncEnabled: true,
        autoSyncIntervalMinutes: 99,
        autoSyncDebounceSeconds: 1,
        syncSnapshots: true,
        syncDeviceId: 'dev-alpha-01',
        lastRemoteEtag: '"etag-1"',
        lastRemoteRevision: '7',
        lastSnapshotDigest: 'v1:2:abcdef',
      },
    });
    expect(normalized.sync.autoSyncEnabled).toBe(true);
    expect(normalized.sync.autoSyncIntervalMinutes).toBe(15);
    expect(normalized.sync.autoSyncDebounceSeconds).toBe(20);
    expect(normalized.sync.syncSnapshots).toBe(true);
    expect(normalized.sync.syncDeviceId).toBe('dev-alpha-01');
    expect(normalized.sync.lastRemoteEtag).toBe('"etag-1"');
    expect(normalized.sync.lastRemoteRevision).toBe('7');
    expect(normalized.sync.lastSnapshotDigest).toBe('v1:2:abcdef');
  });

  it('sanitizeSettingsForExport 剥离所有凭证与本机同步跟踪态且不修改原对象', () => {
    const raw = mergeSettings({
      llm: { ...DEFAULT_SETTINGS.llm, apiKey: 'sk-test-secret' },
      sync: {
        ...DEFAULT_SETTINGS.sync,
        provider: 'webdav',
        webdavUrl: 'https://dav.example.com/dav',
        webdavUsername: 'alice',
        webdavPassword: 'secret-dav-password',
        gistToken: 'ghp_secret_token',
        autoSyncEnabled: true,
        autoSyncIntervalMinutes: 30,
        autoSyncDebounceSeconds: 45,
        syncSnapshots: true,
        syncDeviceId: 'device-fingerprint-uuid',
        lastRemoteEtag: '"etag-99"',
        lastRemoteRevision: '42',
        lastSnapshotDigest: 'v1:3:1234567890abcdef',
      },
    });

    const sanitized = sanitizeSettingsForExport(raw);
    const json = JSON.stringify(sanitized);

    expect(sanitized.llm.apiKey).toBe('');
    expect(sanitized.sync.webdavPassword).toBe('');
    expect(sanitized.sync.gistToken).toBe('');
    expect(sanitized.sync.syncDeviceId).toBeUndefined();
    expect(sanitized.sync.lastRemoteEtag).toBeUndefined();
    expect(sanitized.sync.lastRemoteRevision).toBeUndefined();
    expect(sanitized.sync.lastSnapshotDigest).toBeUndefined();
    expect(json).not.toContain('secret-dav-password');
    expect(json).not.toContain('ghp_secret_token');
    expect(json).not.toContain('device-fingerprint-uuid');
    expect(json).not.toContain('etag-99');
    expect(json).not.toContain('1234567890abcdef');

    // 非敏感配置完整保留，且原对象未被修改
    expect(sanitized.sync.autoSyncEnabled).toBe(true);
    expect(sanitized.sync.autoSyncIntervalMinutes).toBe(30);
    expect(sanitized.sync.autoSyncDebounceSeconds).toBe(45);
    expect(sanitized.sync.syncSnapshots).toBe(true);
    expect(raw.sync.webdavPassword).toBe('secret-dav-password');
    expect(raw.sync.syncDeviceId).toBe('device-fingerprint-uuid');
  });
});
