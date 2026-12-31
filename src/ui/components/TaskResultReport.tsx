import {
  AlertTriangle,
  CheckCircle2,
  PauseCircle,
  Play,
  RotateCcw,
  Square,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import type { NativeImportProgress } from '@/types';
import { Badge, Button } from '@/ui/components/ui/primitives';
import { cn } from '@/ui/lib/utils';

export interface TaskResultReportProps {
  progress: NativeImportProgress;
  busy?: boolean;
  compact?: boolean;
  onResume?: () => void;
  onPause?: () => void;
  onCancel?: () => void;
  onRetryFailed?: () => void;
}

function getPhaseMeta(progress: NativeImportProgress): {
  label: string;
  tone: 'teal' | 'emerald' | 'amber' | 'rose' | 'neutral';
  Icon: typeof CheckCircle2;
} {
  if (progress.running) {
    return { label: '进行中', tone: 'teal', Icon: Play };
  }
  switch (progress.phase) {
    case 'done':
      return { label: '已完成', tone: 'emerald', Icon: CheckCircle2 };
    case 'partial':
      return { label: '部分失败', tone: 'amber', Icon: AlertTriangle };
    case 'paused':
      return { label: '已暂停', tone: 'amber', Icon: PauseCircle };
    case 'cancelled':
      return { label: '已取消', tone: 'neutral', Icon: XCircle };
    case 'preview':
      return { label: '待确认', tone: 'emerald', Icon: CheckCircle2 };
    case 'error':
      return { label: '异常中断', tone: 'rose', Icon: XCircle };
    default:
      return { label: '就绪', tone: 'neutral', Icon: CheckCircle2 };
  }
}

function formatDuration(startedAt?: number, finishedAt?: number): string | null {
  if (!startedAt || !finishedAt || finishedAt < startedAt) return null;
  const sec = Math.max(1, Math.round((finishedAt - startedAt) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分钟`;
}

export function TaskResultReport({
  progress,
  busy = false,
  compact = false,
  onResume,
  onPause,
  onCancel,
  onRetryFailed,
}: TaskResultReportProps) {
  const [showFailures, setShowFailures] = useState(false);
  if (progress.phase === 'idle') return null;

  const { label, tone, Icon } = getPhaseMeta(progress);
  const duration = !progress.running
    ? formatDuration(progress.startedAt, progress.finishedAt)
    : null;
  const failedItems = progress.failedItems ?? [];
  const failedCount = progress.snapshotFailedCount;
  const canShowPauseCancel = progress.running && (onPause || onCancel);
  const canShowResume = !progress.running && progress.canResume && onResume;
  const canShowRetry = !progress.running && failedCount > 0 && onRetryFailed;

  return (
    <div
      data-testid="task-result-report"
      data-task-phase={progress.phase}
      className={cn(
        'rounded-lg border text-xs',
        compact ? 'space-y-1.5 p-2 text-[11px]' : 'space-y-2 p-3',
        progress.phase === 'error'
          ? 'border-rose-300/60 bg-[var(--danger-soft)] text-[var(--danger-text)]'
          : progress.phase === 'paused' || progress.phase === 'partial'
            ? 'border-amber-300/60 bg-[var(--warning-soft)] text-[var(--warning-text)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--text-primary)]">
          <Icon className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{progress.message}</span>
        </div>
        <Badge tone={tone}>{label}</Badge>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums opacity-90">
        {progress.mode !== 'backfill' && progress.pagesFetched > 0 && (
          <span>已翻 {progress.pagesFetched} 页</span>
        )}
        {progress.mode !== 'backfill' && <span>新增 {progress.importedCount} 篇</span>}
        {progress.snapshotTotal > 0 && <span>正文成功 {progress.snapshotDone} 份</span>}
        {failedCount > 0 && <span className="text-[var(--danger-text)]">失败 {failedCount}</span>}
        {progress.skippedCount > 0 && <span>跳过 {progress.skippedCount} 条</span>}
        {progress.skippedNonPostCount > 0 && (
          <span>跳过非帖子 {progress.skippedNonPostCount} 条</span>
        )}
        {progress.snapshotTotal > 0 && (
          <span>
            快照 {progress.snapshotDone + progress.snapshotFailedCount} / {progress.snapshotTotal}
          </span>
        )}
        {duration && <span>耗时 {duration}</span>}
      </div>

      {progress.snapshotTotal > 0 && (
        <div
          role="progressbar"
          aria-label="任务进度"
          aria-valuemin={0}
          aria-valuemax={progress.snapshotTotal}
          aria-valuenow={progress.snapshotDone + progress.snapshotFailedCount}
          className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-muted)]"
        >
          <div
            className={cn(
              'h-full rounded-full transition-all duration-200',
              progress.phase === 'error'
                ? 'bg-rose-500'
                : progress.phase === 'cancelled'
                  ? 'bg-slate-400'
                  : 'bg-[var(--accent)]',
            )}
            style={{
              width: `${Math.min(
                100,
                Math.round(
                  ((progress.snapshotDone + progress.snapshotFailedCount) /
                    progress.snapshotTotal) *
                    100,
                ),
              )}%`,
            }}
          />
        </div>
      )}

      {!progress.running && progress.recoveryHint && (
        <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {progress.recoveryHint}
        </p>
      )}

      {(canShowPauseCancel || canShowResume || canShowRetry) && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {progress.running && onPause && (
            <Button size="xs" variant="outline" data-testid="task-pause-btn" onClick={onPause}>
              <PauseCircle className="h-3 w-3" />
              暂停
            </Button>
          )}
          {progress.running && onCancel && (
            <Button size="xs" variant="ghost" data-testid="task-cancel-btn" onClick={onCancel}>
              <Square className="h-2.5 w-2.5" />
              取消任务
            </Button>
          )}
          {canShowResume && (
            <Button
              size="xs"
              variant="primary"
              data-testid="task-resume-btn"
              disabled={busy}
              onClick={onResume}
            >
              <Play className="h-3 w-3" />
              {progress.resumeLabel ?? '继续任务'}
            </Button>
          )}
          {canShowRetry && (
            <Button
              size="xs"
              variant="outline"
              data-testid="task-retry-failed-btn"
              disabled={busy}
              onClick={onRetryFailed}
            >
              <RotateCcw className="h-3 w-3" />
              重试失败项
            </Button>
          )}
        </div>
      )}

      {!compact && failedItems.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            data-testid="task-failures-toggle"
            onClick={() => setShowFailures((v) => !v)}
            className="text-[11px] font-medium text-[var(--text-secondary)] underline-offset-2 hover:underline cursor-pointer"
          >
            {showFailures ? '收起失败明细' : `查看失败明细（${failedItems.length}）`}
          </button>
          {showFailures && (
            <ul
              data-testid="task-failures-list"
              className="mt-1.5 max-h-40 space-y-1 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[11px]"
            >
              {failedItems.map((item) => (
                <li
                  key={item.bookmarkId}
                  className="flex flex-wrap items-baseline justify-between gap-2"
                >
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {item.label}
                  </span>
                  <span className="shrink-0 text-[var(--danger-text)]">{item.reason}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
