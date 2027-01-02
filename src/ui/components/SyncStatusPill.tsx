import {
  AlertTriangle,
  CloudAlert,
  CloudCheck,
  CloudUpload,
  RefreshCw,
  Settings2,
  WifiOff,
} from 'lucide-react';
import { cn, formatRelativeTime } from '@/ui/lib/utils';

export type SyncPillStatus =
  'idle' | 'syncing' | 'synced' | 'pending' | 'conflict' | 'error' | 'offline';

export interface SyncStatusPillProps {
  provider: 'none' | 'webdav' | 'gist';
  autoSyncEnabled?: boolean;
  status: SyncPillStatus;
  lastSuccessAt?: number;
  lastError?: string;
  openConflictCount?: number;
  compact?: boolean;
  className?: string;
  onTriggerSync: () => void;
  onOpenSyncSettings: () => void;
  /** 存在同步冲突时点击胶囊优先跳转到冲突恢复区（未传时回退至 onOpenSyncSettings） */
  onOpenConflicts?: () => void;
}

function getProviderShortLabel(provider: 'webdav' | 'gist'): string {
  return provider === 'webdav' ? 'WebDAV' : 'Gist';
}

function getProviderDisplayName(provider: 'webdav' | 'gist'): string {
  return provider === 'webdav' ? 'WebDAV' : 'GitHub Gist';
}

function normalizeTimestamp(ts?: number): number | undefined {
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : undefined;
}

export function SyncStatusPill({
  provider,
  autoSyncEnabled = false,
  status,
  lastSuccessAt,
  lastError,
  openConflictCount = 0,
  compact = false,
  className,
  onTriggerSync,
  onOpenSyncSettings,
  onOpenConflicts,
}: SyncStatusPillProps) {
  if (provider === 'none') {
    return null;
  }

  const conflictCount =
    typeof openConflictCount === 'number' && Number.isFinite(openConflictCount)
      ? Math.max(0, Math.floor(openConflictCount))
      : 0;

  const effectiveStatus: SyncPillStatus =
    status === 'syncing'
      ? 'syncing'
      : status === 'conflict' || conflictCount > 0
        ? 'conflict'
        : status;

  const validSuccessAt = normalizeTimestamp(lastSuccessAt);
  const relativeTime = validSuccessAt ? formatRelativeTime(validSuccessAt) : undefined;
  const fullTime = validSuccessAt ? new Date(validSuccessAt).toLocaleString('zh-CN') : undefined;
  const providerName = getProviderDisplayName(provider);
  const providerShort = getProviderShortLabel(provider);
  const autoModeHint = autoSyncEnabled ? '智能自动同步' : '手动同步';
  const trimmedError = lastError?.trim();

  let label = '已同步';
  let tooltip = `${providerName}（${autoModeHint}）· 点击立即同步`;
  let toneClass =
    'border-transparent bg-[var(--bg-control)] text-[var(--text-muted)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]';
  let dotClass: string | null = null;
  let icon = (
    <CloudCheck
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0 text-[var(--emerald-text)] opacity-80"
    />
  );

  switch (effectiveStatus) {
    case 'syncing': {
      label = '同步中';
      tooltip = `${providerName} · 正在同步数据，请稍候…`;
      toneClass =
        'border-[var(--accent-text)]/25 bg-[var(--accent-soft)] text-[var(--accent-text)]';
      icon = <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin" />;
      break;
    }
    case 'conflict': {
      label = conflictCount > 0 ? `${conflictCount} 项冲突` : '存在冲突';
      tooltip = `${providerName} · 检测到 ${conflictCount > 0 ? `${conflictCount} 项` : ''}合并冲突，点击前往冲突恢复面板处理`;
      toneClass =
        'border-[var(--warning-text)]/25 bg-[var(--warning-soft)] text-[var(--warning-text)] hover:border-[var(--warning-text)]/45';
      dotClass = 'bg-[var(--warning-text)]';
      icon = <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />;
      break;
    }
    case 'error': {
      label = '同步失败';
      tooltip = trimmedError
        ? `${providerName} · 同步失败：${trimmedError} · 点击重试`
        : `${providerName} · 同步失败 · 点击重试`;
      toneClass =
        'border-[var(--danger-text)]/25 bg-[var(--danger-soft)] text-[var(--danger-text)] hover:border-[var(--danger-text)]/45';
      dotClass = 'bg-[var(--danger-text)]';
      icon = <CloudAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />;
      break;
    }
    case 'offline': {
      label = '离线待传';
      tooltip = trimmedError
        ? `${providerName} · 离线待传：${trimmedError} · 点击重试`
        : `${providerName} · 当前处于离线状态，联网后将续传 · 点击重试`;
      toneClass =
        'border-[var(--danger-text)]/25 bg-[var(--danger-soft)] text-[var(--danger-text)] hover:border-[var(--danger-text)]/45';
      dotClass = 'bg-[var(--danger-text)]';
      icon = <WifiOff aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />;
      break;
    }
    case 'pending': {
      label = '待同步';
      tooltip = `${providerName} · 有本地变更${autoSyncEnabled ? '即将自动推送' : '等待同步'} · 点击立即同步`;
      toneClass =
        'border-[var(--accent-text)]/20 bg-[var(--accent-soft)]/75 text-[var(--accent-text)] hover:border-[var(--accent-text)]/40 hover:bg-[var(--accent-soft)]';
      dotClass = 'bg-[var(--accent-text)]';
      icon = <CloudUpload aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />;
      break;
    }
    case 'synced':
    case 'idle': {
      if (relativeTime) {
        label = compact
          ? relativeTime === '刚刚'
            ? '已同步'
            : relativeTime
          : relativeTime === '刚刚'
            ? '已同步 · 刚刚'
            : `已同步 · ${relativeTime}`;
      } else {
        label = '已同步';
      }
      tooltip = fullTime
        ? `${providerName}（${autoModeHint}）· 上次同步：${fullTime} · 点击立即同步`
        : `${providerName}（${autoModeHint}）· 点击立即同步`;
      break;
    }
  }

  const isSyncing = effectiveStatus === 'syncing';
  const handlePillClick = () => {
    if (isSyncing) return;
    if (effectiveStatus === 'conflict') {
      (onOpenConflicts ?? onOpenSyncSettings)();
      return;
    }
    onTriggerSync();
  };

  if (compact) {
    return (
      <button
        type="button"
        data-testid="sync-status-pill"
        data-sync-status={effectiveStatus}
        data-sync-provider={provider}
        data-compact="true"
        aria-busy={isSyncing || undefined}
        aria-label={tooltip}
        title={tooltip}
        disabled={isSyncing}
        onClick={handlePillClick}
        className={cn(
          'inline-flex h-6 max-w-full items-center gap-1 rounded-full border px-2 text-[11px] font-medium leading-none transition-colors duration-120 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] cursor-pointer disabled:cursor-default disabled:opacity-90',
          toneClass,
          className,
        )}
      >
        {dotClass && (
          <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass)} />
        )}
        {icon}
        <span className="truncate whitespace-nowrap tabular-nums">{label}</span>
      </button>
    );
  }

  return (
    <div className={cn('flex w-full items-center gap-1', className)}>
      <button
        type="button"
        data-testid="sync-status-pill"
        data-sync-status={effectiveStatus}
        data-sync-provider={provider}
        data-compact="false"
        aria-busy={isSyncing || undefined}
        aria-label={tooltip}
        title={tooltip}
        disabled={isSyncing}
        onClick={handlePillClick}
        className={cn(
          'flex h-7 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg border px-2 text-[11px] font-medium leading-none transition-colors duration-120 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] cursor-pointer disabled:cursor-default disabled:opacity-90',
          toneClass,
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {dotClass && (
            <span
              aria-hidden="true"
              className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass)}
            />
          )}
          {icon}
          <span className="truncate whitespace-nowrap tabular-nums">{label}</span>
        </span>
        <span className="shrink-0 text-[10px] font-normal opacity-65">{providerShort}</span>
      </button>
      <button
        type="button"
        data-testid="sync-status-settings-btn"
        aria-label="云同步设置"
        title="配置云同步"
        onClick={onOpenSyncSettings}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-transparent text-[var(--text-muted)] transition-colors duration-120 hover:border-[var(--border-subtle)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] cursor-pointer"
      >
        <Settings2 aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
