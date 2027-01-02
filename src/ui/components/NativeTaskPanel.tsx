import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { isLlmConfigured } from '@/core/ai/client';
import { vaultDb } from '@/core/db';
import { sendMessage } from '@/core/messaging/protocol';
import { nativeKey } from '@/core/sync/native-migration';
import { nativeWork } from '@/core/sync/native-work';
import type { AppSettings, BookmarkRecord } from '@/types';
import type { SettingsTabKey } from '@/ui/components/SettingsCenter';
import { SnapshotRecovery } from '@/ui/components/SnapshotRecovery';
import { TaskResultReport } from '@/ui/components/TaskResultReport';
import { Button } from '@/ui/components/ui/primitives';
import { useNativeProgress } from '@/ui/hooks/useNativeProgress';
import { cn } from '@/ui/lib/utils';

interface Props {
  settings: AppSettings;
  bookmarks: BookmarkRecord[];
  reviewCount?: number;
  openSettings: (tab: SettingsTabKey) => void;
  onOpenReview?: () => void;
  onOpenBroken?: () => void;
  flash: (text: string) => void;
}

export function NativeTaskPanel({
  settings,
  bookmarks,
  reviewCount = 0,
  openSettings,
  onOpenReview,
  onOpenBroken,
  flash,
}: Props) {
  const cfg = settings.nativeSync;
  const key = nativeKey(cfg.baseOrigin, cfg.username);
  const tasks = useLiveQuery(() => vaultDb.nativeTasks.bulkGet([key, `${key}:delta`]), [key]);
  const [scan, delta] = tasks ?? [];
  const pendingScan = scan && scan.phase !== 'done';
  const firstImport = !cfg.username || (!cfg.lastSyncedAt && !scan && !delta);
  const progress = useNativeProgress();
  const [action, setAction] = useState<'sync' | 'backfill' | 'ai' | null>(null);
  const [confirmBatch, setConfirmBatch] = useState('');
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState<boolean>(() => {
    try {
      return (
        typeof localStorage !== 'undefined' &&
        localStorage.getItem('dokeep_native_tasks_collapsed_v1') === '1'
      );
    } catch {
      return false;
    }
  });
  const togglePanelCollapsed = () => {
    setPanelCollapsed((prev) => {
      const next = !prev;
      try {
        if (typeof localStorage !== 'undefined') {
          if (next) localStorage.setItem('dokeep_native_tasks_collapsed_v1', '1');
          else localStorage.removeItem('dokeep_native_tasks_collapsed_v1');
        }
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };
  const busy = !!action || !!progress?.running;
  const { eligible, missingSnapshotCount, failures } = useMemo(
    () => nativeWork(bookmarks, settings, cfg.baseOrigin),
    [bookmarks, settings, cfg.baseOrigin],
  );
  const batch = eligible.slice(0, 10);
  const batchKey = JSON.stringify([
    key,
    settings.llm.baseUrl,
    settings.llm.model,
    batch.map((b) => b.id),
  ]);
  const showConfirm = confirmBatch === batchKey && batch.length > 0;
  const configured = isLlmConfigured(settings.llm);
  const lastSync =
    cfg.lastSyncedAt && Number.isFinite(new Date(cfg.lastSyncedAt).getTime())
      ? new Date(cfg.lastSyncedAt)
      : null;
  const status =
    progress &&
    (progress.running ||
      progress.phase === 'paused' ||
      progress.phase === 'cancelled' ||
      progress.phase === 'partial' ||
      progress.phase === 'error')
      ? progress.message
      : '';
  const manage = () => openSettings('import');

  async function run(task: 'sync' | 'backfill' | 'ai') {
    if (busy || pendingScan || !tasks) return;
    setAction(task);
    setConfirmBatch('');
    try {
      if (task === 'ai') {
        if (!showConfirm || !configured) return;
        const { queued } = await sendMessage('enqueueAiClassify', {
          bookmarkIds: batch.map((b) => b.id),
          mode: 'review',
        });
        flash(`已提交 ${queued} 篇，请在「AI 待审核」中查看建议`);
        return;
      }
      const result =
        task === 'sync'
          ? await sendMessage('importNativeBookmarks', {
              baseOrigin: cfg.baseOrigin,
              username: cfg.username,
              mode: 'incremental',
              fetchFullSnapshots: cfg.fetchFullSnapshots,
              maxSnapshots: cfg.maxSnapshotsPerRun,
              triggerAi: cfg.triggerAiOnSync,
            })
          : await sendMessage('backfillMissingSnapshots', {
              baseOrigin: cfg.baseOrigin,
              maxCount: cfg.maxSnapshotsPerRun,
            });
      flash([result.summary, ...result.errors].join(' · '));
    } catch {
      flash('暂时无法连接扩展后台，请稍后查看任务进度。');
    } finally {
      setAction(null);
    }
  }

  async function stop(reason: 'pause' | 'cancel' = 'pause') {
    try {
      const { stopped } = await sendMessage('stopNativeBookmarkSync', { reason });
      flash(
        stopped
          ? reason === 'cancel'
            ? '已请求取消，已保存的收藏与正文会保留'
            : '已请求暂停，断点已保留，可稍后继续'
          : '当前没有运行中的同步或补抓任务',
      );
    } catch {
      flash('未能确认停止，请查看任务进度。');
    }
  }

  async function resume() {
    if (busy || !progress?.canResume) return;
    setAction('backfill');
    try {
      const res = await sendMessage('resumeNativeSync', undefined);
      flash([res.summary, ...res.errors].filter(Boolean).join(' · '));
    } catch {
      flash('暂时无法连接扩展后台，请稍后重试恢复。');
    } finally {
      setAction(null);
    }
  }

  const blocked = busy || !!pendingScan || !tasks;
  const countClass =
    'flex items-center gap-1.5 text-[11px] tabular-nums text-[var(--text-secondary)]';
  const hasBodyContent = Boolean(
    busy ||
      status ||
      pendingScan ||
      delta?.phase === 'delta' ||
      missingSnapshotCount ||
      eligible.length ||
      reviewCount ||
      failures.length,
  );
  const expanded = hasBodyContent && !panelCollapsed;
  return (
    <section
      aria-label="同步与任务"
      data-testid="vault-native-tasks"
      data-expanded={expanded}
      data-collapsed={panelCollapsed}
      className={cn(
        'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[11px]',
        expanded && 'max-h-72 space-y-1.5 overflow-y-auto p-1.5',
      )}
    >
      <div className="flex h-8 items-center justify-between gap-1 px-1">
        <button
          type="button"
          aria-label="打开原站同步"
          onClick={manage}
          title={cfg.lastSyncSummary || '原站同步管理'}
          className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-[var(--text-secondary)] hover:text-[var(--accent-text)]"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 shrink-0 rounded-full bg-current',
              progress?.running
                ? 'animate-pulse text-[var(--accent-text)]'
                : progress?.phase === 'paused' || progress?.phase === 'error'
                  ? 'text-[var(--warning-text)]'
                  : cfg.username && 'text-[var(--accent-text)]',
            )}
          />
          <span className="truncate">{cfg.username ? `@${cfg.username}` : '原站同步管理'}</span>
          {lastSync && (
            <time
              className="shrink-0 whitespace-nowrap tabular-nums"
              dateTime={lastSync.toISOString()}
              title={lastSync.toLocaleString('zh-CN')}
            >
              <span className="sr-only">最近同步</span>
              {' · '}
              {lastSync.toLocaleString('zh-CN', {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}
            </time>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="xs"
            variant="ghost"
            className="shrink-0 bg-[var(--accent-soft)] px-1.5 text-[var(--accent-text)]"
            data-testid="vault-quick-native-sync-btn"
            disabled={busy || !tasks}
            onClick={() => (pendingScan || firstImport ? manage() : void run('sync'))}
          >
            <RefreshCw
              className={cn(
                'h-3 w-3',
                (action === 'sync' || (progress?.running && progress.mode !== 'backfill')) &&
                  'animate-spin',
              )}
            />
            {pendingScan
              ? '继续导入'
              : firstImport
                ? '首次导入'
                : delta?.phase === 'delta'
                  ? '继续同步'
                  : '同步'}
          </Button>
          {hasBodyContent && (
            <button
              type="button"
              data-testid="vault-native-tasks-toggle"
              aria-label={panelCollapsed ? '展开同步与任务详情' : '收起同步与任务详情'}
              aria-expanded={!panelCollapsed}
              title={panelCollapsed ? '展开任务详情' : '收起任务详情'}
              onClick={togglePanelCollapsed}
              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
            >
              {panelCollapsed ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>
      {expanded && status && progress && (
        <div className="space-y-1.5" role="status">
          <TaskResultReport
            progress={progress}
            compact
            busy={busy}
            onPause={() => void stop('pause')}
            onCancel={() => void stop('cancel')}
            onResume={() => void resume()}
          />
          <SnapshotRecovery
            bookmarks={bookmarks}
            progress={progress}
            disabled={blocked}
            flash={flash}
          />
        </div>
      )}
      {expanded &&
        (missingSnapshotCount > 0 ||
          eligible.length > 0 ||
          reviewCount > 0 ||
          failures.length > 0 ||
          Boolean(cfg.lastSyncSummary)) && (
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
            {missingSnapshotCount > 0 && (
              <div className="flex items-center justify-between">
                <span className={countClass}>
                  <Download className="h-3 w-3" />
                  待补抓 {missingSnapshotCount}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  data-testid="vault-task-backfill"
                  disabled={blocked}
                  title="按当前站点分批补抓，连续补抓可在管理中开启"
                  onClick={() => void run('backfill')}
                >
                  补抓 {Math.min(missingSnapshotCount, cfg.maxSnapshotsPerRun)} 篇
                </Button>
              </div>
            )}
            {eligible.length > 0 && (
              <div className="flex items-center justify-between">
                <span className={countClass} title="有快照、尚未整理或整理失败的原生书签">
                  <Sparkles className="h-3 w-3" />
                  待整理 {eligible.length}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  data-testid="vault-task-ai"
                  disabled={blocked}
                  onClick={() =>
                    configured ? setConfirmBatch(showConfirm ? '' : batchKey) : openSettings('llm')
                  }
                >
                  {!configured ? '配置 AI' : showConfirm ? '取消' : 'AI 整理'}
                </Button>
              </div>
            )}
            {showConfirm && (
              <div className="space-y-1.5 rounded-md bg-[var(--bg-canvas)] p-2 text-[var(--text-secondary)]">
                <p className="break-words leading-relaxed">
                  仅整理有正文的原生书签。按隐私设置处理，模型调用可能计费。
                  {batch.some((b) => b.aiStatus === 'failed') && '含失败重试。'}
                </p>
                <Button
                  size="xs"
                  variant="primary"
                  disabled={blocked}
                  data-testid="vault-task-ai-confirm"
                  onClick={() => void run('ai')}
                >
                  提交 {batch.length} 篇待审核
                </Button>
              </div>
            )}
            {reviewCount > 0 && onOpenReview && (
              <button
                type="button"
                data-testid="vault-task-open-review"
                className="flex w-full cursor-pointer items-center gap-1.5 text-[var(--accent-text)] hover:underline"
                onClick={onOpenReview}
              >
                <Sparkles className="h-3 w-3" />
                待审核 {reviewCount}
                <ChevronRight className="ml-auto h-3 w-3" />
              </button>
            )}
            {failures.length > 0 && (
              <div className="flex w-full items-center justify-between gap-1">
                <button
                  type="button"
                  data-testid="vault-task-open-broken-manage"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-amber-700 hover:underline dark:text-amber-400"
                  onClick={manage}
                >
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span className="truncate">失效或无权限 {failures.length}</span>
                </button>
                {onOpenBroken && (
                  <button
                    type="button"
                    data-testid="vault-task-open-broken"
                    aria-label="在列表查看失效或无权限"
                    title="在收藏库列表中筛选失效或无权限"
                    onClick={onOpenBroken}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                  >
                    查看
                    <ChevronRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
            {cfg.lastSyncSummary && (
              <div className="pt-0.5">
                <button
                  type="button"
                  data-testid="vault-task-details-toggle"
                  aria-expanded={detailsExpanded}
                  onClick={() => setDetailsExpanded((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <span>{detailsExpanded ? '收起上次结果' : '展开上次结果'}</span>
                  <ChevronRight
                    className={cn('h-3 w-3 transition-transform', detailsExpanded && 'rotate-90')}
                  />
                </button>
                {detailsExpanded && (
                  <p
                    data-testid="vault-task-details"
                    className="mt-1 break-words rounded-md bg-[var(--bg-canvas)] px-2 py-1 text-[10px] leading-relaxed text-[var(--text-secondary)]"
                  >
                    {cfg.lastSyncSummary}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
    </section>
  );
}
