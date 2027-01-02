import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  CloudDownload,
  CloudUpload,
  Eye,
  EyeOff,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  WifiOff,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SyncConfig } from '@/types';
import type { SyncPillStatus } from '@/ui/components/SyncStatusPill';
import { Badge, Button, Input } from '@/ui/components/ui/primitives';
import { cn, formatBytes, formatRelativeTime } from '@/ui/lib/utils';

export interface CloudSyncDraft extends SyncConfig {
  autoSyncEnabled?: boolean;
  autoSyncIntervalMinutes?: number;
  syncSnapshots?: boolean;
  syncMedia?: boolean;
  lastSyncedAt?: number;
}

export interface CloudSyncTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  remoteBookmarkCount?: number;
  remoteUpdatedAt?: number;
  remoteExists?: boolean;
  hint?: string;
}

export interface CloudSyncDiscoveredGist {
  id: string;
  description?: string;
  updatedAt?: string | number;
  filename?: string;
  bookmarkCount?: number;
  isPublic?: boolean;
  htmlUrl?: string;
}

export interface CloudSyncRuntimeBanner {
  status: SyncPillStatus;
  lastSuccessAt?: number;
  lastError?: string;
  nextAutoSyncAt?: number;
  pendingChanges?: boolean;
  retryCount?: number;
  openConflictCount?: number;
  message?: string;
}

export interface CloudSyncSnapshotStats {
  snapshotCount: number;
  snapshotCompressedBytes: number;
  mediaAssetCount?: number;
  mediaTotalBytes?: number;
}

export interface CloudSyncPanelProps {
  draft: CloudSyncDraft;
  onChange: (next: CloudSyncDraft) => void;
  isDirty?: boolean;
  saving?: boolean;
  syncing?: boolean;
  activeSyncAction?: 'merge' | 'push' | 'pull' | null;
  runtimeBanner?: CloudSyncRuntimeBanner | null;
  snapshotStats?: CloudSyncSnapshotStats;
  testResult?: CloudSyncTestResult | null;
  testing?: boolean;
  onSave: () => Promise<boolean> | Promise<void> | boolean | void;
  onReset?: () => void;
  onRunSync: (action: 'merge' | 'push' | 'pull') => Promise<void> | void;
  onTestConnection?: (draft: CloudSyncDraft) => Promise<CloudSyncTestResult>;
  onDiscoverGists?: (token: string) => Promise<CloudSyncDiscoveredGist[]>;
  onScrollToConflicts?: () => void;
}

export type WebDavPresetId = 'jianguoyun' | 'alist' | 'nextcloud' | 'custom';

export interface WebDavPreset {
  id: WebDavPresetId;
  label: string;
  urlTemplate: string;
  recommendedPath: string;
  tip: string;
}

export const WEBDAV_PRESETS: readonly WebDavPreset[] = [
  {
    id: 'jianguoyun',
    label: '坚果云',
    urlTemplate: 'https://dav.jianguoyun.com/dav',
    recommendedPath: '/dokeep/backup.json',
    tip: '请前往坚果云网页版「账户信息 → 安全选项 → 第三方应用管理」新建应用专用密码（勿填账户登录密码），用户名填注册邮箱。',
  },
  {
    id: 'alist',
    label: 'Alist',
    urlTemplate: 'https://your-alist.example.com/dav',
    recommendedPath: '/dokeep/backup.json',
    tip: '将地址替换为你的 Alist 域名（默认保留 /dav 后缀），并在 Alist 后台为对应账号开启「WebDAV 读取与管理」权限。',
  },
  {
    id: 'nextcloud',
    label: 'Nextcloud',
    urlTemplate: 'https://cloud.example.com/remote.php/dav/files/USERNAME',
    recommendedPath: '/dokeep/backup.json',
    tip: '请将地址末尾的 USERNAME 替换为你的 Nextcloud 用户名，建议在「个人设置 → 安全」生成独立设备密码。',
  },
  {
    id: 'custom',
    label: '自定义',
    urlTemplate: '',
    recommendedPath: '/dokeep/backup.json',
    tip: '兼容任意支持标准 PUT / GET / MKCOL 的 WebDAV 服务（群晖 / 飞牛 / 威联通 NAS、InfiniCLOUD、Koofr 等）。',
  },
];

export const AUTO_SYNC_INTERVAL_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 5, label: '每 5 分钟' },
  { value: 15, label: '每 15 分钟（推荐）' },
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每 60 分钟' },
];

const SELECT_CLASS =
  'h-8 w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50';

const PRESET_TEMPLATE_URLS = new Set(
  WEBDAV_PRESETS.map((p) => p.urlTemplate).filter((u) => u.length > 0),
);

function inferPresetFromUrl(url: string): WebDavPresetId {
  const normalized = url.trim().toLowerCase();
  if (!normalized) return 'custom';
  if (normalized.includes('jianguoyun.com')) return 'jianguoyun';
  if (normalized.includes('/remote.php/dav')) return 'nextcloud';
  if (normalized.includes('alist')) return 'alist';
  return 'custom';
}

function formatGistUpdatedAt(updatedAt?: string | number): string | null {
  if (updatedAt === undefined || updatedAt === null || updatedAt === '') return null;
  const ts = typeof updatedAt === 'number' ? updatedAt : Date.parse(updatedAt);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return `${formatRelativeTime(ts)}（${new Date(ts).toLocaleDateString('zh-CN')}）`;
}

function normalizeTimestamp(ts?: number): number | undefined {
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : undefined;
}

export function CloudSyncPanel({
  draft,
  onChange,
  isDirty = false,
  saving = false,
  syncing = false,
  activeSyncAction = null,
  runtimeBanner,
  snapshotStats,
  testResult,
  testing = false,
  onSave,
  onReset,
  onRunSync,
  onTestConnection,
  onDiscoverGists,
  onScrollToConflicts,
}: CloudSyncPanelProps) {
  const idPrefix = useId();
  const providerSelectId = `${idPrefix}-provider`;
  const webdavUrlId = `${idPrefix}-webdav-url`;
  const webdavPathId = `${idPrefix}-webdav-path`;
  const webdavUserId = `${idPrefix}-webdav-user`;
  const webdavPwdId = `${idPrefix}-webdav-pwd`;
  const gistTokenId = `${idPrefix}-gist-token`;
  const gistIdFieldId = `${idPrefix}-gist-id`;
  const autoIntervalId = `${idPrefix}-auto-interval`;

  const [showWebdavPwd, setShowWebdavPwd] = useState(false);
  const [showGistToken, setShowGistToken] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<WebDavPresetId | null>(null);

  const [localTesting, setLocalTesting] = useState(false);
  const [localTestResult, setLocalTestResult] = useState<CloudSyncTestResult | null>(null);

  const [discoveringGists, setDiscoveringGists] = useState(false);
  const [discoveredGists, setDiscoveredGists] = useState<CloudSyncDiscoveredGist[] | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const isConnectionConfigured =
    draft.provider === 'webdav'
      ? Boolean(draft.webdavUrl.trim())
      : draft.provider === 'gist'
        ? Boolean(draft.gistToken.trim())
        : false;
  const shouldDefaultCollapse =
    draft.provider !== 'none' &&
    isConnectionConfigured &&
    Boolean(normalizeTimestamp(draft.lastSyncedAt)) &&
    !isDirty;

  const [connectionExpanded, setConnectionExpanded] = useState<boolean>(
    () => !shouldDefaultCollapse,
  );
  const [automationExpanded, setAutomationExpanded] = useState<boolean>(
    () => !shouldDefaultCollapse,
  );
  const prevProviderRef = useRef(draft.provider);

  // 切换云服务商时清理与上一服务商强相关的临时诊断/寻库结果，并展开对应配置卡方便编辑
  const currentProvider = draft.provider;
  useEffect(() => {
    setLocalTestResult(null);
    setDiscoveredGists(null);
    setDiscoverError(null);
    if (currentProvider !== 'webdav') {
      setSelectedPresetId(null);
    }
    if (prevProviderRef.current !== currentProvider) {
      prevProviderRef.current = currentProvider;
      if (currentProvider !== 'none') {
        setConnectionExpanded(true);
        setAutomationExpanded(true);
      }
    }
  }, [currentProvider]);

  const connectionSummaryText = useMemo(() => {
    if (draft.provider === 'webdav') {
      const rawUrl = draft.webdavUrl.trim();
      const pathText = draft.webdavPath.trim() || '/dokeep/backup.json';
      if (!rawUrl) return '尚未填写 WebDAV 地址';
      let hostLabel = rawUrl;
      try {
        const parsed = new URL(rawUrl);
        hostLabel = `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
      } catch {
        // 保留原始文本
      }
      const userText = draft.webdavUsername.trim();
      return userText ? `${hostLabel} · ${pathText}（${userText}）` : `${hostLabel} · ${pathText}`;
    }
    if (draft.provider === 'gist') {
      const hasToken = Boolean(draft.gistToken.trim());
      const gistIdText = draft.gistId.trim();
      if (!hasToken) return '尚未填写 GitHub PAT';
      return gistIdText ? `私有 Gist · ${gistIdText}` : '已配置 Token（首次同步自动创建私有 Gist）';
    }
    return '';
  }, [
    draft.provider,
    draft.webdavUrl,
    draft.webdavPath,
    draft.webdavUsername,
    draft.gistToken,
    draft.gistId,
  ]);

  const effectivePresetId: WebDavPresetId = useMemo(
    () => selectedPresetId ?? inferPresetFromUrl(draft.webdavUrl),
    [selectedPresetId, draft.webdavUrl],
  );
  const activePreset = useMemo(
    () => WEBDAV_PRESETS.find((p) => p.id === effectivePresetId) ?? WEBDAV_PRESETS[3]!,
    [effectivePresetId],
  );

  const effectiveTesting = testing || localTesting;
  const effectiveTestResult = testResult !== undefined ? testResult : localTestResult;

  const autoSyncEnabled = Boolean(draft.autoSyncEnabled);
  const autoSyncIntervalMinutes = draft.autoSyncIntervalMinutes ?? 15;
  const syncSnapshots = Boolean(draft.syncSnapshots);
  const syncMedia = Boolean(draft.syncMedia);

  // 运行状态条计算（provider !== 'none' 时始终可见，未传 runtimeBanner 时退化为基于 draft.lastSyncedAt 的静态态）
  const bannerData = useMemo(() => {
    const rawStatus: SyncPillStatus = syncing
      ? 'syncing'
      : (runtimeBanner?.status ?? (normalizeTimestamp(draft.lastSyncedAt) ? 'synced' : 'idle'));
    const openConflicts =
      typeof runtimeBanner?.openConflictCount === 'number' &&
      Number.isFinite(runtimeBanner.openConflictCount)
        ? Math.max(0, Math.floor(runtimeBanner.openConflictCount))
        : 0;
    const status: SyncPillStatus =
      rawStatus === 'syncing'
        ? 'syncing'
        : rawStatus === 'conflict' || openConflicts > 0
          ? 'conflict'
          : rawStatus;

    const lastSuccessAt = normalizeTimestamp(runtimeBanner?.lastSuccessAt ?? draft.lastSyncedAt);
    const nextAutoSyncAt = normalizeTimestamp(runtimeBanner?.nextAutoSyncAt);
    const retryCount = runtimeBanner?.retryCount ?? 0;

    let badgeTone: 'neutral' | 'teal' | 'amber' | 'rose' | 'emerald' = 'neutral';
    let statusLabel = '已就绪';
    let containerTone = 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]';

    switch (status) {
      case 'syncing':
        badgeTone = 'teal';
        statusLabel = '同步中';
        containerTone = 'border-[var(--accent-text)]/25 bg-[var(--accent-soft)]/55';
        break;
      case 'synced':
        badgeTone = 'emerald';
        statusLabel = '已同步';
        break;
      case 'pending':
        badgeTone = 'teal';
        statusLabel = '待推送';
        containerTone = 'border-[var(--accent-text)]/20 bg-[var(--accent-soft)]/40';
        break;
      case 'conflict':
        badgeTone = 'amber';
        statusLabel = openConflicts > 0 ? `${openConflicts} 项冲突` : '存在冲突';
        containerTone = 'border-[var(--warning-text)]/30 bg-[var(--warning-soft)]/70';
        break;
      case 'error':
        badgeTone = 'rose';
        statusLabel = retryCount > 0 ? `异常重试中 (${retryCount})` : '同步异常';
        containerTone = 'border-[var(--danger-text)]/30 bg-[var(--danger-soft)]/70';
        break;
      case 'offline':
        badgeTone = 'rose';
        statusLabel = '离线待传';
        containerTone = 'border-[var(--danger-text)]/25 bg-[var(--danger-soft)]/55';
        break;
      case 'idle':
        badgeTone = lastSuccessAt ? 'emerald' : 'neutral';
        statusLabel = lastSuccessAt ? '已同步' : '待首次同步';
        break;
    }

    return {
      status,
      badgeTone,
      statusLabel,
      containerTone,
      lastSuccessAt,
      nextAutoSyncAt,
      openConflicts,
      lastError: runtimeBanner?.lastError?.trim(),
      message: runtimeBanner?.message?.trim(),
      pendingChanges: Boolean(runtimeBanner?.pendingChanges),
    };
  }, [syncing, runtimeBanner, draft.lastSyncedAt]);

  const handleApplyPreset = (preset: WebDavPreset) => {
    setSelectedPresetId(preset.id);
    if (preset.id === 'custom') {
      const shouldClearTemplate = PRESET_TEMPLATE_URLS.has(draft.webdavUrl.trim());
      onChange({
        ...draft,
        webdavUrl: shouldClearTemplate ? '' : draft.webdavUrl,
        webdavPath: draft.webdavPath.trim() || preset.recommendedPath,
      });
      return;
    }
    onChange({
      ...draft,
      webdavUrl: preset.urlTemplate,
      webdavPath: preset.recommendedPath,
    });
  };

  const handleTestConnection = async () => {
    if (!onTestConnection || effectiveTesting) return;
    setLocalTesting(true);
    setLocalTestResult(null);
    try {
      const result = await onTestConnection(draft);
      setLocalTestResult(result);
    } catch (err) {
      setLocalTestResult({
        ok: false,
        message: (err as Error).message || '连接测试发生异常',
        hint: '请检查网络连通性、服务地址与凭证是否正确。',
      });
    } finally {
      setLocalTesting(false);
    }
  };

  const handleDiscoverGists = async () => {
    if (!onDiscoverGists || discoveringGists) return;
    const token = draft.gistToken.trim();
    if (!token) {
      setDiscoveredGists(null);
      setDiscoverError('请先填写 GitHub PAT（需勾选 gist 权限）后再查找已有云库。');
      return;
    }
    setDiscoveringGists(true);
    setDiscoverError(null);
    try {
      const list = await onDiscoverGists(token);
      setDiscoveredGists(list);
    } catch (err) {
      setDiscoveredGists(null);
      setDiscoverError((err as Error).message || '查找已有 Gist 失败，请核对 Token 是否有效。');
    } finally {
      setDiscoveringGists(false);
    }
  };

  return (
    <div data-testid="cloud-sync-panel" className="space-y-3.5 text-xs">
      {/* 服务类型选择 */}
      <div className="space-y-1">
        <label
          htmlFor={providerSelectId}
          className="block font-medium text-[var(--text-secondary)]"
        >
          同步服务
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <select
            id={providerSelectId}
            data-testid="sync-provider-select"
            value={draft.provider}
            onChange={(e) =>
              onChange({
                ...draft,
                provider: e.target.value as CloudSyncDraft['provider'],
              })
            }
            className={cn(SELECT_CLASS, 'sm:w-72')}
          >
            <option value="none">不启用云同步（纯本地）</option>
            <option value="webdav">WebDAV（坚果云 / Alist / Nextcloud / NAS）</option>
            <option value="gist">GitHub 私有 Gist</option>
          </select>
          {draft.provider === 'none' && (
            <span className="text-[11px] text-[var(--text-muted)]">
              当前仅保存在本地浏览器，界面零同步状态占位。
            </span>
          )}
        </div>
      </div>

      {/* 实时运行状态条 */}
      {draft.provider !== 'none' && (
        <div
          data-testid="sync-runtime-banner"
          data-sync-status={bannerData.status}
          className={cn(
            'flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors',
            bannerData.containerTone,
          )}
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
            <Badge tone={bannerData.badgeTone}>
              {bannerData.status === 'syncing' ? (
                <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
              ) : bannerData.status === 'conflict' ? (
                <AlertTriangle aria-hidden="true" className="h-3 w-3" />
              ) : bannerData.status === 'error' ? (
                <AlertCircle aria-hidden="true" className="h-3 w-3" />
              ) : bannerData.status === 'offline' ? (
                <WifiOff aria-hidden="true" className="h-3 w-3" />
              ) : bannerData.status === 'pending' ? (
                <CloudUpload aria-hidden="true" className="h-3 w-3" />
              ) : (
                <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
              )}
              {bannerData.statusLabel}
            </Badge>

            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
              <Clock aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
              {bannerData.lastSuccessAt ? (
                <span className="tabular-nums">
                  最近同步：{formatRelativeTime(bannerData.lastSuccessAt)}（
                  {new Date(bannerData.lastSuccessAt).toLocaleString('zh-CN')}）
                </span>
              ) : (
                <span>尚未完成云端同步</span>
              )}
            </span>

            {bannerData.pendingChanges && bannerData.status === 'pending' && (
              <span className="text-[11px] text-[var(--accent-text)]">有本地修改待推送</span>
            )}

            {autoSyncEnabled &&
              bannerData.nextAutoSyncAt &&
              (bannerData.status === 'synced' ||
                bannerData.status === 'idle' ||
                bannerData.status === 'pending') && (
                <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                  下次自动同步：
                  {new Date(bannerData.nextAutoSyncAt).toLocaleTimeString('zh-CN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}

            {bannerData.message && (
              <span className="text-[11px] text-[var(--text-secondary)]">{bannerData.message}</span>
            )}

            {bannerData.lastError &&
              (bannerData.status === 'error' || bannerData.status === 'offline') && (
                <span className="truncate text-[11px] text-[var(--danger-text)]">
                  原因：{bannerData.lastError}
                </span>
              )}
          </div>

          {bannerData.openConflicts > 0 && (
            <Button
              data-testid="sync-banner-conflicts-btn"
              variant="outline"
              size="xs"
              onClick={() => onScrollToConflicts?.()}
            >
              <AlertTriangle className="h-3 w-3 text-[var(--warning-text)]" />
              查看下方冲突恢复
            </Button>
          )}
        </div>
      )}

      {/* 连接与凭据配置（可折叠卡片：已完成过同步后默认收起为一行摘要） */}
      {draft.provider !== 'none' && (
        <div
          data-testid="sync-connection-card"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
        >
          <button
            type="button"
            data-testid="sync-connection-toggle"
            aria-expanded={connectionExpanded}
            onClick={() => setConnectionExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)]/60 rounded-xl cursor-pointer"
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
              <Server
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]"
              />
              <span className="font-semibold text-[var(--text-primary)]">
                {draft.provider === 'webdav' ? 'WebDAV 连接与凭据' : 'GitHub Gist 连接与凭据'}
              </span>
              {draft.provider === 'webdav' && <Badge tone="neutral">{activePreset.label}</Badge>}
              <span className="min-w-0 truncate text-[11px] text-[var(--text-muted)]">
                {connectionSummaryText}
              </span>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
              {connectionExpanded ? '收起' : '编辑连接'}
              {connectionExpanded ? (
                <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
              )}
            </span>
          </button>

          {connectionExpanded && (
            <div className="border-t border-[var(--border-subtle)] p-3.5">
              {/* WebDAV 配置区 */}
              {draft.provider === 'webdav' && (
                <div className="space-y-3">
                  {/* 快捷服务预设 */}
                  <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                        服务预设
                      </span>
                      {WEBDAV_PRESETS.map((preset) => {
                        const active = effectivePresetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-testid={`sync-preset-${preset.id}`}
                            aria-pressed={active}
                            onClick={() => handleApplyPreset(preset)}
                            className={cn(
                              'inline-flex h-6 items-center gap-1 rounded-[var(--radius-chip)] border px-2 text-[11px] font-medium transition-colors duration-120 cursor-pointer',
                              active
                                ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            {active && <Check aria-hidden="true" className="h-2.5 w-2.5" />}
                            <span>{preset.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div
                      data-testid="sync-webdav-preset-tip"
                      className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]"
                    >
                      <Info
                        aria-hidden="true"
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]"
                      />
                      <span>{activePreset.tip}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor={webdavUrlId}
                        className="block font-medium text-[var(--text-secondary)]"
                      >
                        WebDAV 地址
                      </label>
                      <Input
                        id={webdavUrlId}
                        data-testid="sync-webdav-url"
                        value={draft.webdavUrl}
                        onChange={(e) => onChange({ ...draft, webdavUrl: e.target.value })}
                        placeholder="https://dav.jianguoyun.com/dav"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={webdavPathId}
                        className="block font-medium text-[var(--text-secondary)]"
                      >
                        远程路径
                      </label>
                      <Input
                        id={webdavPathId}
                        data-testid="sync-webdav-path"
                        value={draft.webdavPath}
                        onChange={(e) => onChange({ ...draft, webdavPath: e.target.value })}
                        placeholder="/dokeep/backup.json"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={webdavUserId}
                        className="block font-medium text-[var(--text-secondary)]"
                      >
                        用户名
                      </label>
                      <Input
                        id={webdavUserId}
                        data-testid="sync-webdav-username"
                        value={draft.webdavUsername}
                        onChange={(e) => onChange({ ...draft, webdavUsername: e.target.value })}
                        placeholder="用户名或邮箱"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={webdavPwdId}
                        className="block font-medium text-[var(--text-secondary)]"
                      >
                        应用专用密码
                      </label>
                      <div className="flex items-center gap-1.5">
                        <Input
                          id={webdavPwdId}
                          data-testid="sync-webdav-password"
                          type={showWebdavPwd ? 'text' : 'password'}
                          value={draft.webdavPassword}
                          onChange={(e) => onChange({ ...draft, webdavPassword: e.target.value })}
                          placeholder="应用专用密码"
                        />
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label={showWebdavPwd ? '隐藏密码' : '显示密码'}
                          onClick={() => setShowWebdavPwd((v) => !v)}
                        >
                          {showWebdavPwd ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* GitHub Gist 配置区 */}
              {draft.provider === 'gist' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor={gistTokenId}
                        className="block font-medium text-[var(--text-secondary)]"
                      >
                        GitHub PAT（仅需 gist 权限）
                      </label>
                      <div className="flex items-center gap-1.5">
                        <Input
                          id={gistTokenId}
                          data-testid="sync-gist-token"
                          type={showGistToken ? 'text' : 'password'}
                          value={draft.gistToken}
                          onChange={(e) => {
                            if (discoverError) setDiscoverError(null);
                            onChange({ ...draft, gistToken: e.target.value });
                          }}
                          placeholder="ghp_..."
                        />
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label={showGistToken ? '隐藏 Token' : '显示 Token'}
                          onClick={() => setShowGistToken((v) => !v)}
                        >
                          {showGistToken ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={gistIdFieldId}
                        className="block font-medium text-[var(--text-secondary)]"
                      >
                        Gist ID（首次留空自动创建私有 Gist）
                      </label>
                      <div className="flex items-center gap-1.5">
                        <Input
                          id={gistIdFieldId}
                          data-testid="sync-gist-id"
                          value={draft.gistId}
                          onChange={(e) => onChange({ ...draft, gistId: e.target.value })}
                          placeholder="留空自动创建"
                        />
                        <Button
                          data-testid="sync-gist-discover-btn"
                          variant="outline"
                          size="md"
                          className="shrink-0 whitespace-nowrap"
                          disabled={discoveringGists || !onDiscoverGists}
                          onClick={() => void handleDiscoverGists()}
                        >
                          {discoveringGists ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Search className="h-3.5 w-3.5" />
                          )}
                          {discoveringGists ? '查找中…' : '自动查找已有云库'}
                        </Button>
                      </div>
                    </div>
                  </div>

                  {discoverError && (
                    <div
                      data-testid="sync-gist-discover-error"
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-[var(--danger-text)]/30 bg-[var(--danger-soft)] px-3 py-2 text-[11px] leading-relaxed text-[var(--danger-text)]"
                    >
                      <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{discoverError}</span>
                    </div>
                  )}

                  {discoveredGists !== null && discoveredGists.length === 0 && (
                    <div
                      data-testid="sync-gist-discover-empty"
                      className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-secondary)]"
                    >
                      <Info
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]"
                      />
                      <span>未找到已有库，首次同步时将自动创建</span>
                    </div>
                  )}

                  {discoveredGists !== null && discoveredGists.length > 0 && (
                    <div
                      data-testid="sync-gist-discovered-list"
                      className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-[var(--text-primary)]">
                          发现 {discoveredGists.length} 个已有 DoKeep 云库，点击一键回填 Gist ID
                        </span>
                        <button
                          type="button"
                          onClick={() => setDiscoveredGists(null)}
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          收起
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {discoveredGists.map((gist) => {
                          const selected = draft.gistId.trim() === gist.id;
                          const updatedLabel = formatGistUpdatedAt(gist.updatedAt);
                          return (
                            <button
                              key={gist.id}
                              type="button"
                              data-testid={`sync-gist-item-${gist.id}`}
                              aria-pressed={selected}
                              onClick={() => onChange({ ...draft, gistId: gist.id })}
                              className={cn(
                                'flex w-full items-start justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors duration-120 cursor-pointer',
                                selected
                                  ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/70'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                              )}
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate font-medium text-[var(--text-primary)]">
                                    {gist.description?.trim() || 'DoKeep Backup'}
                                  </span>
                                  <Badge tone={gist.isPublic ? 'amber' : 'emerald'}>
                                    {gist.isPublic ? '公开' : '私有'}
                                  </Badge>
                                  {typeof gist.bookmarkCount === 'number' && (
                                    <Badge tone="neutral">{gist.bookmarkCount} 条收藏</Badge>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                                  <span className="font-mono">{gist.id}</span>
                                  {gist.filename && <span>{gist.filename}</span>}
                                  {updatedLabel && (
                                    <span className="tabular-nums">更新于 {updatedLabel}</span>
                                  )}
                                </div>
                              </div>
                              <span
                                className={cn(
                                  'mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-chip)] px-2 py-0.5 text-[11px] font-medium',
                                  selected
                                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                    : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]',
                                )}
                              >
                                {selected ? (
                                  <>
                                    <Check aria-hidden="true" className="h-3 w-3" />
                                    已选中
                                  </>
                                ) : (
                                  '选用'
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 智能自动同步控制区（可折叠卡片） */}
      {draft.provider !== 'none' && (
        <div
          data-testid="sync-auto-section"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
        >
          <button
            type="button"
            data-testid="sync-automation-toggle"
            aria-expanded={automationExpanded}
            onClick={() => setAutomationExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)]/60 rounded-xl cursor-pointer"
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <SlidersHorizontal
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]"
              />
              <span className="font-semibold text-[var(--text-primary)]">
                智能自动同步与同步范围
              </span>
              <Badge tone={autoSyncEnabled ? 'teal' : 'neutral'}>
                {autoSyncEnabled
                  ? `自动同步 · 每 ${autoSyncIntervalMinutes} 分钟`
                  : '当前为手动同步'}
              </Badge>
              {draft.provider === 'webdav' && (
                <Badge tone={syncSnapshots ? 'emerald' : 'neutral'}>
                  {syncSnapshots ? '含正文快照' : '仅元数据'}
                </Badge>
              )}
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
              {automationExpanded ? '收起' : '调整策略'}
              {automationExpanded ? (
                <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
              )}
            </span>
          </button>

          {automationExpanded && (
            <div className="space-y-3 border-t border-[var(--border-subtle)] p-3.5">
              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 transition-colors hover:border-[var(--border-strong)]">
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium text-[var(--text-primary)]">
                    开启多设备智能自动同步
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                    本地变更 20 秒防抖自动推送 + 打开插件自动拉取 + 乐观锁防并发覆盖
                  </p>
                </div>
                <input
                  data-testid="sync-auto-enabled-toggle"
                  type="checkbox"
                  checked={autoSyncEnabled}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      autoSyncEnabled: e.target.checked,
                      autoSyncIntervalMinutes: draft.autoSyncIntervalMinutes ?? 15,
                    })
                  }
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor={autoIntervalId}
                    className="block font-medium text-[var(--text-secondary)]"
                  >
                    后台定时兜底周期
                  </label>
                  <select
                    id={autoIntervalId}
                    data-testid="sync-auto-interval-select"
                    value={autoSyncIntervalMinutes}
                    disabled={!autoSyncEnabled}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        autoSyncIntervalMinutes: Number(e.target.value),
                      })
                    }
                    className={SELECT_CLASS}
                  >
                    {AUTO_SYNC_INTERVAL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {draft.provider === 'webdav' && (
                <label className="flex cursor-pointer items-start justify-between gap-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 transition-colors hover:border-[var(--border-strong)]">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-[var(--text-primary)]">
                        同时同步离线正文快照（gzip 压缩独立增量文件）
                      </span>
                      {snapshotStats && (
                        <Badge tone="neutral" data-testid="sync-webdav-snapshot-stats">
                          <HardDrive aria-hidden="true" className="h-3 w-3" />
                          当前 {snapshotStats.snapshotCount} 份 ·{' '}
                          {formatBytes(snapshotStats.snapshotCompressedBytes)}
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      仅在快照变化时增量上传，原帖 404 删帖也可跨设备离线阅读。
                    </p>
                  </div>
                  <input
                    data-testid="sync-webdav-snapshots-toggle"
                    type="checkbox"
                    checked={syncSnapshots}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        syncSnapshots: e.target.checked,
                      })
                    }
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
                  />
                </label>
              )}

              {draft.provider === 'webdav' && (
                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--text-primary)]">
                      <span>同时增量同步离线留档图片</span>
                      {snapshotStats && (snapshotStats.mediaAssetCount ?? 0) > 0 && (
                        <Badge tone="emerald">
                          当前 {snapshotStats.mediaAssetCount} 张 ·{' '}
                          {formatBytes(snapshotStats.mediaTotalBytes ?? 0)}
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      WebDAV
                      内容寻址去重（/dokeep/media/&lt;hash&gt;.&lt;ext&gt;），仅上传缺失的新图片（默认关闭）。
                    </p>
                  </div>
                  <input
                    data-testid="sync-webdav-media-toggle"
                    type="checkbox"
                    checked={syncMedia}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        syncMedia: e.target.checked,
                      })
                    }
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
                  />
                </label>
              )}

              {draft.provider === 'gist' && (
                <div className="space-y-1">
                  <p
                    data-testid="sync-gist-snapshot-note"
                    className="flex items-center gap-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]"
                  >
                    <Info
                      aria-hidden="true"
                      className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    />
                    <span>Gist 仅同步轻量元数据，另一端可一键/低频补抓正文快照。</span>
                  </p>
                  <p
                    data-testid="sync-gist-media-note"
                    className="flex items-center gap-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]"
                  >
                    <Info
                      aria-hidden="true"
                      className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    />
                    <span>
                      GitHub Gist 仅适合轻量元数据，不建议存放二进制图片，如需跨设备同步图片请使用
                      WebDAV。
                    </span>
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 测试连接内联诊断卡片 */}
      {effectiveTestResult && (
        <div
          data-testid="sync-test-result"
          data-test-ok={effectiveTestResult.ok ? 'true' : 'false'}
          role="status"
          className={cn(
            'rounded-xl border px-3.5 py-2.5 text-xs',
            effectiveTestResult.ok
              ? 'border-[var(--emerald-text)]/30 bg-[var(--emerald-soft)] text-[var(--emerald-text)]'
              : 'border-[var(--danger-text)]/30 bg-[var(--danger-soft)] text-[var(--danger-text)]',
          )}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2">
              {effectiveTestResult.ok ? (
                <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <div className="min-w-0 space-y-1">
                <div className="font-medium leading-snug">
                  {effectiveTestResult.message ||
                    (effectiveTestResult.ok ? '连通正常' : '连接失败')}
                </div>
                {effectiveTestResult.ok && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] opacity-90">
                    {typeof effectiveTestResult.latencyMs === 'number' && (
                      <span className="tabular-nums">延迟 {effectiveTestResult.latencyMs} ms</span>
                    )}
                    {typeof effectiveTestResult.remoteBookmarkCount === 'number' ? (
                      <span className="tabular-nums">
                        远端 {effectiveTestResult.remoteBookmarkCount} 条收藏
                      </span>
                    ) : effectiveTestResult.remoteExists === false ? (
                      <span>远端尚无备份文件，首次同步将自动创建</span>
                    ) : null}
                    {normalizeTimestamp(effectiveTestResult.remoteUpdatedAt) && (
                      <span className="tabular-nums">
                        远端更新于{' '}
                        {new Date(effectiveTestResult.remoteUpdatedAt!).toLocaleString('zh-CN')}
                      </span>
                    )}
                  </div>
                )}
                {!effectiveTestResult.ok && effectiveTestResult.hint && (
                  <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    排查建议：{effectiveTestResult.hint}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 底部操作栏 */}
      <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={saving} onClick={() => void onSave()}>
            {saving ? '保存中…' : '保存同步配置'}
          </Button>

          {isDirty && onReset && (
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setSelectedPresetId(null);
                setLocalTestResult(null);
                setDiscoveredGists(null);
                setDiscoverError(null);
                onReset();
              }}
            >
              还原未保存修改
            </Button>
          )}

          {draft.provider !== 'none' && (
            <>
              <Button
                data-testid="sync-test-btn"
                variant="outline"
                disabled={effectiveTesting || syncing || !onTestConnection}
                onClick={() => void handleTestConnection()}
              >
                {effectiveTesting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                {effectiveTesting ? '测试中…' : '测试连接'}
              </Button>

              <Button
                data-testid="sync-run-merge-btn"
                variant="outline"
                disabled={syncing || effectiveTesting}
                onClick={() => void onRunSync('merge')}
              >
                {syncing && (!activeSyncAction || activeSyncAction === 'merge') ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Cloud className="h-3.5 w-3.5" />
                )}
                {syncing && activeSyncAction === 'merge' ? '合并同步中…' : '双向合并同步'}
              </Button>

              <Button
                data-testid="sync-run-push-btn"
                variant="ghost"
                disabled={syncing || effectiveTesting}
                onClick={() => void onRunSync('push')}
              >
                {syncing && activeSyncAction === 'push' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="h-3.5 w-3.5" />
                )}
                {syncing && activeSyncAction === 'push' ? '推送中…' : '仅推送'}
              </Button>

              <Button
                data-testid="sync-run-pull-btn"
                variant="ghost"
                disabled={syncing || effectiveTesting}
                onClick={() => void onRunSync('pull')}
              >
                {syncing && activeSyncAction === 'pull' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudDownload className="h-3.5 w-3.5" />
                )}
                {syncing && activeSyncAction === 'pull' ? '拉取中…' : '仅拉取'}
              </Button>
            </>
          )}
        </div>
        {draft.provider !== 'none' && (
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
            开启自动同步后，后台每次自动同步均执行双向合并，日常无需手动点击；仅在刚配好新设备、或修改完准备立刻关机时手动点一次即可。
          </p>
        )}
      </div>
    </div>
  );
}
