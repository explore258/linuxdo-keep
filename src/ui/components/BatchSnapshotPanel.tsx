import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  PauseCircle,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import { sendMessage } from '@/core/messaging/protocol';
import { atOrigin, needsSnapshot } from '@/core/sync/native-work';
import type {
  BatchSnapshotItemResult,
  BatchSnapshotJobState,
  BatchSnapshotScope,
  BookmarkRecord,
} from '@/types';
import { Badge, Button } from '@/ui/components/ui/primitives';
import { cn } from '@/ui/lib/utils';

const BATCH_JOB_STORAGE_KEY = 'dokeep_batch_snapshot_job_v1';

export interface BatchSnapshotPanelProps {
  bookmarks: BookmarkRecord[];
  baseOrigin: string;
  flash: (msg: string) => void;
}

type ResultFilter = 'all' | 'updated' | 'failed' | 'unchanged';

const JOB_STATUS_META: Record<
  BatchSnapshotJobState['status'],
  { label: string; tone: 'teal' | 'emerald' | 'amber' | 'rose' | 'neutral' }
> = {
  idle: { label: '就绪', tone: 'neutral' },
  running: { label: '检查中', tone: 'teal' },
  paused: { label: '已暂停', tone: 'amber' },
  cancelled: { label: '已取消', tone: 'neutral' },
  done: { label: '已完成', tone: 'emerald' },
  partial: { label: '部分失败', tone: 'amber' },
  error: { label: '异常中断', tone: 'rose' },
};

const ITEM_STATUS_LABEL: Record<BatchSnapshotItemResult['status'], string> = {
  pending: '待检查',
  checking: '检查中',
  updated: '已更新',
  unchanged: '无变化',
  skipped: '已跳过',
  failed: '失败',
  cancelled: '已取消',
};

export function BatchSnapshotPanel({ bookmarks, baseOrigin, flash }: BatchSnapshotPanelProps) {
  const [scope, setScope] = useState<Exclude<BatchSnapshotScope, 'selected'>>('missing');
  const [job, setJob] = useState<BatchSnapshotJobState | null>(null);
  const [filter, setFilter] = useState<ResultFilter>('all');
  const [showItems, setShowItems] = useState(true);
  const [busyAction, setBusyAction] = useState(false);

  useEffect(() => {
    let active = true;
    const onChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
      if (areaName !== 'local' || !changes[BATCH_JOB_STORAGE_KEY]) return;
      const next =
        (changes[BATCH_JOB_STORAGE_KEY]?.newValue as BatchSnapshotJobState | null) ?? null;
      if (active) setJob(next);
    };
    browser.storage?.onChanged?.addListener(onChanged);
    void sendMessage('getBatchSnapshotJobState', undefined)
      .then((state) => {
        if (active && state) setJob(state);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      browser.storage?.onChanged?.removeListener(onChanged);
    };
  }, []);

  const scopedBookmarks = useMemo(() => {
    let origin = '';
    try {
      origin = new URL(baseOrigin).origin;
    } catch {
      return [];
    }
    return bookmarks.filter((b) => !b.deletedAt && atOrigin(b, origin));
  }, [bookmarks, baseOrigin]);

  const missingIds = useMemo(
    () => scopedBookmarks.filter((b) => needsSnapshot(b)).map((b) => b.id),
    [scopedBookmarks],
  );
  const failedIds = useMemo(
    () =>
      scopedBookmarks
        .filter(
          (b) =>
            b.snapshotBackfillFailed ||
            b.aliveStatus === 'deleted' ||
            b.aliveStatus === 'forbidden',
        )
        .map((b) => b.id),
    [scopedBookmarks],
  );
  const allIds = useMemo(() => scopedBookmarks.map((b) => b.id), [scopedBookmarks]);

  const targetIds = scope === 'missing' ? missingIds : scope === 'failed' ? failedIds : allIds;

  const isRunning = job?.status === 'running';
  const filteredItems = useMemo(() => {
    if (!job) return [];
    if (filter === 'all') return job.items;
    return job.items.filter((item) => item.status === filter);
  }, [job, filter]);

  const startBatch = async (
    mode: 'new' | 'resume' | 'retry-failed',
    overrideIds?: string[],
    overrideScope?: BatchSnapshotScope,
  ) => {
    if (busyAction || (mode === 'new' && isRunning)) return;
    setBusyAction(true);
    try {
      if (mode === 'resume') {
        const next = await sendMessage('resumeBatchSnapshotMaintenance', undefined);
        if (next) setJob(next);
        flash('已从断点继续批量快照维护');
        return;
      }
      const ids = overrideIds ?? targetIds;
      if (mode === 'new' && ids.length === 0) {
        flash('当前所选范围没有可维护的收藏');
        return;
      }
      const useScope = overrideScope ?? scope;
      const scopeLabel =
        mode === 'retry-failed'
          ? '失败项重试'
          : useScope === 'missing'
            ? '缺失快照'
            : useScope === 'failed'
              ? '失效/失败收藏'
              : '当前站点全部有效收藏';
      const next = await sendMessage('startBatchSnapshotMaintenance', {
        scope: useScope,
        scopeLabel,
        bookmarkIds: ids,
        mode,
      });
      setJob(next);
      setShowItems(true);
      flash(
        mode === 'retry-failed'
          ? `已开始重试 ${next.total} 条失败项`
          : `已开始批量快照维护（共 ${next.total} 条）`,
      );
    } catch {
      flash('无法连接扩展后台，请稍后重试');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePause = async () => {
    try {
      const res = await sendMessage('pauseBatchSnapshotMaintenance', undefined);
      if (res.state) setJob(res.state);
      flash(res.paused ? '已请求暂停，当前进度与逐条结果已保留' : '当前没有运行中的批次');
    } catch {
      flash('暂停请求失败，请检查任务状态');
    }
  };

  const handleCancel = async () => {
    try {
      const res = await sendMessage('cancelBatchSnapshotMaintenance', undefined);
      if (res.state) setJob(res.state);
      flash(res.cancelled ? '已取消批量维护，已写入的更新均已保留' : '当前没有运行中的批次');
    } catch {
      flash('取消请求失败，请检查任务状态');
    }
  };

  const handleClear = async () => {
    if (isRunning) return;
    try {
      const res = await sendMessage('clearBatchSnapshotJobState', undefined);
      if (res.cleared) {
        setJob(null);
        flash('已清空上次批次结果');
      }
    } catch {
      flash('清空批次记录失败');
    }
  };

  const statusMeta = job ? JOB_STATUS_META[job.status] : null;
  const progressPct =
    job && job.total > 0
      ? Math.min(100, Math.round(((job.done + job.cancelledCount) / job.total) * 100))
      : 0;

  return (
    <div
      data-testid="batch-snapshot-panel"
      className="mt-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">04　批量快照维护</h3>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
            与单篇「更新快照」共用安全检查与局部写入逻辑。仅更新目标楼层快照，绝不覆盖批注、标签、分类、已读或非目标楼层正文。
          </p>
        </div>
        {statusMeta && <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>}
      </div>

      {/* 范围选择与主控制 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select
          aria-label="批量维护范围"
          data-testid="batch-snapshot-scope"
          value={scope}
          disabled={isRunning}
          onChange={(e) => setScope(e.target.value as Exclude<BatchSnapshotScope, 'selected'>)}
          className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] disabled:opacity-50"
        >
          <option value="missing">缺失快照（{missingIds.length} 篇）</option>
          <option value="failed">失效/失败记录（{failedIds.length} 篇）</option>
          <option value="all-in-scope">当前站点全部有效收藏（{allIds.length} 篇）</option>
        </select>

        {!isRunning ? (
          <Button
            size="xs"
            variant="primary"
            data-testid="batch-snapshot-start-btn"
            disabled={busyAction || targetIds.length === 0}
            onClick={() => void startBatch('new')}
          >
            <RefreshCw className="h-3 w-3" />
            开始批量检查（{targetIds.length}）
          </Button>
        ) : (
          <>
            <Button
              size="xs"
              variant="outline"
              data-testid="batch-snapshot-pause-btn"
              onClick={() => void handlePause()}
            >
              <PauseCircle className="h-3 w-3" />
              暂停
            </Button>
            <Button
              size="xs"
              variant="ghost"
              data-testid="batch-snapshot-cancel-btn"
              onClick={() => void handleCancel()}
            >
              <Square className="h-2.5 w-2.5" />
              取消
            </Button>
          </>
        )}

        {!isRunning && job?.canResume && (
          <Button
            size="xs"
            variant="primary"
            data-testid="batch-snapshot-resume-btn"
            disabled={busyAction}
            onClick={() => void startBatch('resume')}
          >
            <Play className="h-3 w-3" />
            继续维护
          </Button>
        )}

        {!isRunning && job && job.failedCount > 0 && (
          <Button
            size="xs"
            variant="outline"
            data-testid="batch-snapshot-retry-failed-btn"
            disabled={busyAction}
            onClick={() =>
              void startBatch(
                'retry-failed',
                job.items.filter((i) => i.status === 'failed').map((i) => i.bookmarkId),
                'failed',
              )
            }
          >
            <RotateCcw className="h-3 w-3" />
            重试失败项（{job.failedCount}）
          </Button>
        )}

        {!isRunning && job && (
          <Button
            size="xs"
            variant="ghost"
            data-testid="batch-snapshot-clear-btn"
            onClick={() => void handleClear()}
            className="ml-auto"
          >
            <Trash2 className="h-3 w-3" />
            清空记录
          </Button>
        )}
      </div>

      {/* 批次报告与进度 */}
      {job && (
        <div
          data-testid="batch-snapshot-report"
          data-job-status={job.status}
          className="mt-3 space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-primary)]">{job.message}</span>
            <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
              {job.done + job.cancelledCount} / {job.total}（{progressPct}%）
            </span>
          </div>

          <div
            role="progressbar"
            aria-label="批量快照维护进度"
            aria-valuemin={0}
            aria-valuemax={job.total}
            aria-valuenow={job.done + job.cancelledCount}
            className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-muted)]"
          >
            <div
              className={cn(
                'h-full rounded-full transition-all duration-200',
                job.status === 'error'
                  ? 'bg-rose-500'
                  : job.status === 'cancelled'
                    ? 'bg-slate-400'
                    : job.status === 'partial'
                      ? 'bg-amber-500'
                      : 'bg-[var(--accent)]',
              )}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1 text-[var(--emerald-text)]">
              <CheckCircle2 className="h-3 w-3" />
              更新 {job.updatedCount}
            </span>
            <span>无变化 {job.unchangedCount}</span>
            {job.failedCount > 0 && (
              <span className="inline-flex items-center gap-1 text-[var(--danger-text)]">
                <XCircle className="h-3 w-3" />
                失败 {job.failedCount}
              </span>
            )}
            {job.skippedCount > 0 && <span>跳过 {job.skippedCount}</span>}
            {job.cancelledCount > 0 && <span>已取消 {job.cancelledCount}</span>}
          </div>

          {job.recoveryHint && (
            <p className="flex items-start gap-1.5 text-[11px] text-[var(--warning-text)]">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{job.recoveryHint}</span>
            </p>
          )}

          {/* 逐楼/逐条结果筛选与列表 */}
          {job.items.length > 0 && (
            <div className="border-t border-[var(--border-subtle)] pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ['all', `全部 (${job.items.length})`],
                      ['updated', `已更新 (${job.updatedCount})`],
                      ['failed', `失败 (${job.failedCount})`],
                      ['unchanged', `无变化 (${job.unchangedCount})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setFilter(key)}
                      className={cn(
                        'rounded px-2 py-0.5 text-[11px] cursor-pointer transition-colors',
                        filter === key
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setShowItems((v) => !v)}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showItems ? '收起明细' : '展开明细'}
                </button>
              </div>

              {showItems && (
                <ul
                  data-testid="batch-snapshot-items"
                  className="mt-2 max-h-60 space-y-1 overflow-y-auto pr-1 text-[11px]"
                >
                  {filteredItems.map((item) => (
                    <li
                      key={item.bookmarkId}
                      data-testid="batch-snapshot-item"
                      data-item-status={item.status}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <Badge
                          tone={
                            item.status === 'updated'
                              ? 'emerald'
                              : item.status === 'failed'
                                ? 'rose'
                                : item.status === 'checking'
                                  ? 'teal'
                                  : item.status === 'cancelled'
                                    ? 'amber'
                                    : 'neutral'
                          }
                        >
                          {ITEM_STATUS_LABEL[item.status]}
                        </Badge>
                        <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                          {item.postNumber > 1 ? `#${item.postNumber}` : '主楼'}
                        </span>
                        <span className="truncate text-[var(--text-primary)]">{item.title}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-[10px]">
                        {item.status === 'updated' && (
                          <span className="tabular-nums text-[var(--emerald-text)]">
                            +{item.addedLines ?? 0} / -{item.removedLines ?? 0}
                          </span>
                        )}
                        {item.error && (
                          <span
                            className="max-w-[200px] truncate text-[var(--danger-text)]"
                            title={item.error}
                          >
                            {item.error}
                          </span>
                        )}
                        {item.url && (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="打开原楼"
                            className="text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </li>
                  ))}
                  {filteredItems.length === 0 && (
                    <li className="py-3 text-center text-[var(--text-muted)]">暂无匹配的记录</li>
                  )}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
