import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Folder,
  GitMerge,
  Loader2,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  BookmarkRecord,
  FolderRecord,
  MergeConflictEntityType,
  MergeConflictRecord,
  MergeConflictResolution,
} from '@/types';
import { Badge, Button, EmptyState, Input } from '@/ui/components/ui/primitives';
import {
  buildConflictViewItems,
  type ConflictViewItem,
  type FormattedConflictValue,
  filterConflictItems,
  groupConflictsByEntity,
} from '@/ui/lib/conflict-format';
import { cn } from '@/ui/lib/utils';

export interface MergeConflictPanelProps {
  conflicts: MergeConflictRecord[];
  bookmarks: BookmarkRecord[];
  folders: FolderRecord[];
  onResolveConflict: (
    conflictId: string,
    resolution: MergeConflictResolution,
    options?: { expectedFieldUpdatedAt?: number },
  ) => Promise<MergeConflictRecord | null>;
  onExportWithSnapshots?: () => Promise<void> | void;
  onFeedback?: (message: string) => void;
}

function ConflictValueBlock({ display }: { display: FormattedConflictValue }) {
  if (display.kind === 'empty') {
    return <p className="text-xs italic text-[var(--text-muted)]">{display.primary}</p>;
  }

  if (display.kind === 'multiline') {
    return (
      <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-surface)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-body)] border border-[var(--border-subtle)]">
        {display.primary}
      </div>
    );
  }

  if (display.kind === 'color') {
    return (
      <div className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
        <span
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 rounded-full border border-[var(--border-strong)]"
          style={{ backgroundColor: display.colorHex }}
        />
        <span className="font-mono text-[11px]">{display.primary}</span>
      </div>
    );
  }

  if (display.kind === 'tags') {
    const diff = display.tagDiff;
    if (diff) {
      const hasAny = diff.added.length > 0 || diff.unchanged.length > 0 || diff.removed.length > 0;
      if (!hasAny) {
        return <p className="text-xs italic text-[var(--text-muted)]">{display.primary}</p>;
      }
      return (
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-1.5">
            {diff.added.map((tag) => (
              <span
                key={`add-${tag}`}
                className="inline-flex items-center gap-0.5 rounded-[var(--radius-chip)] bg-[var(--emerald-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--emerald-text)]"
              >
                <span>+{tag}</span>
              </span>
            ))}
            {diff.unchanged.map((tag) => (
              <span
                key={`keep-${tag}`}
                className="inline-flex items-center rounded-[var(--radius-chip)] bg-[var(--bg-muted)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
              >
                #{tag}
              </span>
            ))}
            {diff.removed.map((tag) => (
              <span
                key={`rem-${tag}`}
                className="inline-flex items-center gap-0.5 rounded-[var(--radius-chip)] bg-[var(--danger-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--danger-text)] line-through"
              >
                <span>-{tag}</span>
              </span>
            ))}
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">
            {diff.isPartialCandidate
              ? '原子标签候选（合并追加可将其并入当前标签）'
              : `对比当前：${diff.added.length > 0 ? `新增 ${diff.added.length} 个` : '无新增'}${diff.removed.length > 0 ? `，将移除 ${diff.removed.length} 个` : ''}`}
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-1.5">
        {display.tags && display.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {display.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center rounded-[var(--radius-chip)] bg-[var(--bg-muted)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
              >
                #{tag}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs italic text-[var(--text-muted)]">{display.primary}</p>
        )}
        {display.secondary && (
          <p className="text-[11px] text-[var(--text-muted)]">{display.secondary}</p>
        )}
      </div>
    );
  }

  if (display.kind === 'lifecycle' || display.kind === 'summary-list') {
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-[var(--text-primary)]">{display.primary}</span>
          {display.hasSnapshot && (
            <Badge tone="teal">
              <Archive className="h-3 w-3" />
              含离线快照
            </Badge>
          )}
        </div>
        {display.lines && display.lines.length > 0 && (
          <ul className="space-y-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {display.lines.map((line) => (
              <li key={line} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <p className="break-words text-xs font-medium text-[var(--text-primary)]">{display.primary}</p>
  );
}

function ConflictItemCard({
  item,
  busy,
  onResolve,
  onExportWithSnapshots,
}: {
  item: ConflictViewItem;
  busy: boolean;
  onResolve: (
    item: ConflictViewItem,
    resolution: MergeConflictResolution,
    staleConfirmed?: boolean,
  ) => Promise<void>;
  onExportWithSnapshots?: () => Promise<void> | void;
}) {
  const [staleOverrideConfirmed, setStaleOverrideConfirmed] = useState(false);
  const { conflict, stale, actions } = item;

  if (conflict.status === 'resolved') {
    return (
      <div
        data-testid={`conflict-item-${conflict.id}`}
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--emerald-text)]" />
          <span className="font-medium text-[var(--text-primary)]">{item.fieldLabel}</span>
          <Badge tone={item.reasonMeta.tone}>{item.reasonMeta.label}</Badge>
          {item.resolutionLabel && <Badge tone="emerald">{item.resolutionLabel}</Badge>}
        </div>
        <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
          处理于 {item.resolvedTimeText ?? item.detectedTimeText}
        </span>
      </div>
    );
  }

  const leftTitle =
    stale.isStale && item.liveDisplay ? '最新本机值（已更新）' : '当前保留值（本机生效）';
  const leftDisplay = stale.isStale && item.liveDisplay ? item.liveDisplay : item.keptDisplay;
  const leftTime = stale.isStale && item.liveTimeText ? item.liveTimeText : item.keptTimeText;
  const canExecuteCandidate = !stale.isStale || staleOverrideConfirmed;

  return (
    <div
      data-testid={`conflict-item-${conflict.id}`}
      className="space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3"
    >
      {/* 字段头 + 原因说明 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            {item.fieldLabel}
          </span>
          <Badge tone={item.reasonMeta.tone}>{item.reasonMeta.label}</Badge>
          {stale.isStale && (
            <Badge tone="amber" data-testid={`conflict-stale-badge-${conflict.id}`}>
              <AlertTriangle className="h-3 w-3" />
              本机主值已更新
            </Badge>
          )}
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] tabular-nums text-[var(--text-muted)]">
          <Clock className="h-3 w-3" />
          检测于 {item.detectedTimeText}
        </span>
      </div>

      <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
        {item.reasonMeta.description}
      </p>

      {/* 过期冲突提示条 */}
      {stale.isStale && (
        <div
          data-testid={`conflict-stale-notice-${conflict.id}`}
          className="flex items-start gap-2 rounded-lg bg-[var(--warning-soft)] px-3 py-2 text-[11px] leading-relaxed text-[var(--warning-text)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium">
              {stale.reasonText ?? '本机主值已更新（自检测后有新编辑）'}
            </div>
            <div>
              {stale.entityMissing
                ? '目标条目已不存在，无需恢复操作。'
                : '为防止误覆盖你的最新编辑，默认仅激活「保留最新主值并结束冲突」。如需恢复历史候选，请先勾选下方二次确认。'}
            </div>
          </div>
        </div>
      )}

      {/* 对称双栏对比（宽屏并列，窄屏堆叠） */}
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
        <div
          data-testid={`conflict-kept-${conflict.id}`}
          className="flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
              <span className="text-[11px] font-semibold text-[var(--accent-text)]">
                {leftTitle}
              </span>
              <span className="text-[10px] tabular-nums text-[var(--text-muted)]">{leftTime}</span>
            </div>
            <ConflictValueBlock display={leftDisplay} />
          </div>

          {stale.isStale && item.liveDisplay && (
            <details className="border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-muted)]">
              <summary className="cursor-pointer select-none hover:text-[var(--text-secondary)]">
                查看冲突检测时的历史保留值（{item.keptTimeText}）
              </summary>
              <div className="mt-2">
                <ConflictValueBlock display={item.keptDisplay} />
              </div>
            </details>
          )}
        </div>

        <div
          data-testid={`conflict-discarded-${conflict.id}`}
          className="flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
              <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                冲突候选值（待决定）
              </span>
              <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                {item.discardedTimeText}
              </span>
            </div>
            <ConflictValueBlock display={item.discardedDisplay} />
          </div>
        </div>
      </div>

      {/* 过期覆盖二次确认勾选 */}
      {stale.isStale && !stale.entityMissing && (actions.canRestore || actions.canAppend) && (
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            data-testid={`stale-override-confirm-${conflict.id}`}
            checked={staleOverrideConfirmed}
            disabled={busy}
            onChange={(e) => setStaleOverrideConfirmed(e.target.checked)}
            className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)] cursor-pointer"
          />
          <span>确认以历史候选覆盖或追加当前已更新的本机值</span>
        </label>
      )}

      {/* 操作区（遵循单焦点色纪律：仅 1 个实心主按钮，其余轻描边/幽灵态） */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
        {actions.showExportWithSnapshots && onExportWithSnapshots && (
          <Button
            data-testid={`conflict-export-snapshots-${conflict.id}`}
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => void onExportWithSnapshots()}
          >
            <Download className="h-3 w-3" />
            导出含快照恢复包
          </Button>
        )}

        {actions.canAppend && (
          <Button
            data-testid={`conflict-append-${conflict.id}`}
            variant="outline"
            size="xs"
            disabled={busy || !canExecuteCandidate}
            onClick={() => void onResolve(item, 'append', staleOverrideConfirmed)}
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            {actions.appendLabel}
          </Button>
        )}

        {actions.canRestore && (
          <Button
            data-testid={`conflict-restore-${conflict.id}`}
            variant={conflict.reason === 'remote-tombstone-vs-local-live' ? 'primary' : 'outline'}
            size="xs"
            disabled={busy || !canExecuteCandidate}
            onClick={() => void onResolve(item, 'restore', staleOverrideConfirmed)}
          >
            {busy ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RotateCcw className="h-3 w-3" />
            )}
            {actions.restoreLabel}
          </Button>
        )}

        {actions.canKeep && (
          <Button
            data-testid={`conflict-keep-${conflict.id}`}
            variant={
              conflict.reason === 'remote-tombstone-vs-local-live' && actions.canRestore
                ? 'outline'
                : 'primary'
            }
            size="xs"
            disabled={busy}
            onClick={() => void onResolve(item, 'keep', false)}
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
            {actions.keepLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

export function MergeConflictPanel({
  conflicts,
  bookmarks,
  folders,
  onResolveConflict,
  onExportWithSnapshots,
  onFeedback,
}: MergeConflictPanelProps) {
  const [statusFilter, setStatusFilter] = useState<'open' | 'resolved'>('open');
  const [entityFilter, setEntityFilter] = useState<'all' | MergeConflictEntityType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [confirmBatchAction, setConfirmBatchAction] = useState<'keep' | 'restore' | null>(null);
  const [batchProcessing, setBatchProcessing] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  const viewItems = useMemo(
    () => buildConflictViewItems(conflicts, bookmarks, folders),
    [conflicts, bookmarks, folders],
  );

  const openItems = useMemo(
    () => viewItems.filter((item) => item.conflict.status === 'open'),
    [viewItems],
  );
  const resolvedItems = useMemo(
    () => viewItems.filter((item) => item.conflict.status === 'resolved'),
    [viewItems],
  );

  const openEntityCount = useMemo(
    () => new Set(openItems.map((i) => `${i.entityType}:${i.entityId}`)).size,
    [openItems],
  );
  const staleOpenItems = useMemo(() => openItems.filter((item) => item.stale.isStale), [openItems]);
  const freshOpenItems = useMemo(
    () => openItems.filter((item) => !item.stale.isStale && item.actions.canKeep),
    [openItems],
  );
  const freshRestorableItems = useMemo(
    () =>
      openItems.filter(
        (item) =>
          !item.stale.isStale && item.actions.canRestore && item.conflict.field !== 'lifecycle',
      ),
    [openItems],
  );

  const filteredItems = useMemo(
    () =>
      filterConflictItems(viewItems, {
        status: statusFilter,
        entityType: entityFilter,
        query: searchQuery,
      }),
    [viewItems, statusFilter, entityFilter, searchQuery],
  );

  const groups = useMemo(() => groupConflictsByEntity(filteredItems), [filteredItems]);

  const report = (msg: string) => {
    setInlineNotice(msg);
    onFeedback?.(msg);
  };

  const handleResolveSingle = async (
    item: ConflictViewItem,
    resolution: MergeConflictResolution,
  ) => {
    const id = item.conflict.id;
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      const opts =
        item.stale.isStale && item.stale.currentFieldTs !== undefined
          ? { expectedFieldUpdatedAt: item.stale.currentFieldTs }
          : undefined;
      const result = await onResolveConflict(id, resolution, opts);
      if (!result) {
        report(
          `「${item.entityTitle} · ${item.fieldLabel}」检测到本机版本已再次变更，请刷新核对后再操作`,
        );
        return;
      }
      const actionText =
        resolution === 'restore'
          ? '已恢复候选版本'
          : resolution === 'append'
            ? '已合并追加候选内容'
            : '已保留当前值并结束冲突';
      report(`「${item.entityTitle} · ${item.fieldLabel}」${actionText}`);
    } catch (err) {
      report(`处理冲突失败：${(err as Error).message || '请稍后重试'}`);
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleBatchKeepFresh = async () => {
    if (freshOpenItems.length === 0) {
      setConfirmBatchAction(null);
      report(
        staleOpenItems.length > 0
          ? `全部 ${staleOpenItems.length} 条待处理冲突均已过期，请逐项核对确认`
          : '当前没有可批量保留的未决冲突',
      );
      return;
    }

    setBatchProcessing(true);
    let resolvedCount = 0;
    let skippedCount = staleOpenItems.length;
    try {
      for (const item of freshOpenItems) {
        // 批量保留严格走无 options 默认校验，绝不越过过期版本保护
        const res = await onResolveConflict(item.conflict.id, 'keep');
        if (res && res.status === 'resolved') {
          resolvedCount += 1;
        } else {
          skippedCount += 1;
        }
      }
      setConfirmBatchAction(null);
      const summary =
        skippedCount > 0
          ? `已批量保留 ${resolvedCount} 条当前值，已跳过 ${skippedCount} 条已过期或状态变更的冲突（请逐项确认）`
          : `已批量保留 ${resolvedCount} 条冲突的当前值`;
      report(summary);
    } catch (err) {
      report(`批量保留过程中出现异常：${(err as Error).message || '请稍后重试'}`);
    } finally {
      setBatchProcessing(false);
    }
  };

  const handleBatchRestoreFresh = async () => {
    if (freshRestorableItems.length === 0) {
      setConfirmBatchAction(null);
      report('当前没有可一键采纳候选版本的常规字段冲突（删除隔离或已过期冲突需逐项确认）');
      return;
    }

    setBatchProcessing(true);
    let resolvedCount = 0;
    let skippedCount = openItems.length - freshRestorableItems.length;
    try {
      for (const item of freshRestorableItems) {
        // 批量采纳候选严格走无 options 默认校验，绝不越过过期版本保护
        const res = await onResolveConflict(item.conflict.id, 'restore');
        if (res && res.status === 'resolved') {
          resolvedCount += 1;
        } else {
          skippedCount += 1;
        }
      }
      setConfirmBatchAction(null);
      const summary =
        skippedCount > 0
          ? `已批量采纳 ${resolvedCount} 条候选版本，已跳过 ${skippedCount} 条已过期或需人工核对的冲突`
          : `已批量采纳 ${resolvedCount} 条冲突的候选版本`;
      report(summary);
    } catch (err) {
      report(`批量采纳过程中出现异常：${(err as Error).message || '请稍后重试'}`);
    } finally {
      setBatchProcessing(false);
    }
  };

  return (
    <div data-testid="merge-conflict-panel" className="space-y-4">
      {/* 顶部概览与批量操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <GitMerge className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
          <span
            className="font-medium text-[var(--text-primary)]"
            data-testid="conflict-overview-text"
          >
            {openItems.length > 0
              ? `待处理 ${openItems.length} 条 · 涉及 ${openEntityCount} 项`
              : '暂无待处理冲突'}
          </span>
          {staleOpenItems.length > 0 && (
            <Badge tone="amber">含 {staleOpenItems.length} 条已更新</Badge>
          )}
          {resolvedItems.length > 0 && (
            <Badge tone="neutral">已处理 {resolvedItems.length} 条</Badge>
          )}
        </div>

        {openItems.length > 0 && !confirmBatchAction && (
          <div className="flex flex-wrap items-center gap-2">
            {freshRestorableItems.length > 0 && (
              <Button
                data-testid="conflict-batch-restore-trigger"
                variant="outline"
                size="xs"
                disabled={batchProcessing}
                title="批量采纳所有未过期常规字段冲突的候选（对端）版本"
                onClick={() => setConfirmBatchAction('restore')}
              >
                <RotateCcw className="h-3 w-3" />
                全部采纳候选版本
              </Button>
            )}
            <Button
              data-testid="conflict-batch-keep-trigger"
              variant="outline"
              size="xs"
              disabled={batchProcessing || freshOpenItems.length === 0}
              title={
                freshOpenItems.length === 0
                  ? '当前待处理冲突均已过期，请逐项核对处理'
                  : '批量保留所有未过期冲突的当前值'
              }
              onClick={() => setConfirmBatchAction('keep')}
            >
              全部保留当前值
            </Button>
          </div>
        )}
      </div>

      {/* 批量保留内联二次确认条 */}
      {confirmBatchAction === 'keep' && (
        <div
          data-testid="batch-keep-confirm-bar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-xs text-[var(--warning-text)]"
        >
          <span className="leading-relaxed">
            确认保留 <strong>{freshOpenItems.length}</strong> 条未过期冲突的当前值并结束冲突？
            {staleOpenItems.length > 0 && (
              <>
                {' '}
                另有 <strong>{staleOpenItems.length}</strong>{' '}
                条本机已更新的过期冲突将被自动跳过，留待你逐项确认。
              </>
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button
              data-testid="batch-keep-cancel-btn"
              variant="outline"
              size="xs"
              disabled={batchProcessing}
              onClick={() => setConfirmBatchAction(null)}
            >
              取消
            </Button>
            <Button
              data-testid="batch-keep-confirm-btn"
              variant="primary"
              size="xs"
              disabled={batchProcessing}
              onClick={() => void handleBatchKeepFresh()}
            >
              {batchProcessing ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              确认全部保留当前值
            </Button>
          </div>
        </div>
      )}

      {/* 批量采纳候选内联二次确认条 */}
      {confirmBatchAction === 'restore' && (
        <div
          data-testid="batch-restore-confirm-bar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-xs text-[var(--warning-text)]"
        >
          <span className="leading-relaxed">
            确认以候选版本覆盖 <strong>{freshRestorableItems.length}</strong> 条未过期常规冲突？
            {openItems.length - freshRestorableItems.length > 0 && (
              <>
                {' '}
                另有 <strong>{openItems.length - freshRestorableItems.length}</strong>{' '}
                条已过期或删除隔离类冲突将被自动跳过，留待你逐项确认。
              </>
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button
              data-testid="batch-restore-cancel-btn"
              variant="outline"
              size="xs"
              disabled={batchProcessing}
              onClick={() => setConfirmBatchAction(null)}
            >
              取消
            </Button>
            <Button
              data-testid="batch-restore-confirm-btn"
              variant="primary"
              size="xs"
              disabled={batchProcessing}
              onClick={() => void handleBatchRestoreFresh()}
            >
              {batchProcessing ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              确认全部采纳候选
            </Button>
          </div>
        </div>
      )}

      {/* 局部反馈条 */}
      {inlineNotice && (
        <div
          data-testid="conflict-inline-notice"
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent-text)]"
        >
          <span>{inlineNotice}</span>
          <button
            type="button"
            onClick={() => setInlineNotice(null)}
            className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
          >
            知道了
          </button>
        </div>
      )}

      {/* 筛选与搜索栏（存在任意历史或未决冲突时展示） */}
      {viewItems.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              <button
                type="button"
                data-testid="conflict-filter-status-open"
                onClick={() => setStatusFilter('open')}
                className={cn(
                  'rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer',
                  statusFilter === 'open'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                待处理 ({openItems.length})
              </button>
              <button
                type="button"
                data-testid="conflict-filter-status-resolved"
                onClick={() => setStatusFilter('resolved')}
                className={cn(
                  'rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer',
                  statusFilter === 'resolved'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                已处理 ({resolvedItems.length})
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              {(
                [
                  { key: 'all', label: '全部' },
                  { key: 'bookmark', label: '收藏' },
                  { key: 'folder', label: '分类' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  data-testid={`conflict-filter-entity-${opt.key}`}
                  onClick={() => setEntityFilter(opt.key)}
                  className={cn(
                    'rounded-md px-2 py-1 font-medium transition-colors cursor-pointer',
                    entityFilter === opt.key
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input
              data-testid="conflict-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索标题、批注、标签或分类…"
              className="pl-8"
            />
          </div>
        </div>
      )}

      {/* 主列表 / 空态 */}
      {statusFilter === 'open' && openItems.length === 0 ? (
        <EmptyState
          compact
          icon={<ShieldCheck className="h-5 w-5" />}
          title="暂无待处理合并冲突"
          description="备份合并时若发现并发编辑或跨端删除冲突，会安全暂存于此供逐项对比恢复。"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
        />
      ) : groups.length === 0 ? (
        <div
          data-testid="conflict-filter-empty"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-8 text-center text-xs text-[var(--text-muted)]"
        >
          当前筛选条件下没有匹配的冲突记录。
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => (
            <div
              key={group.key}
              data-testid={`conflict-group-${group.entityType}-${group.entityId}`}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
            >
              {/* 实体分组头 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-muted)] text-[var(--text-secondary)]">
                    {group.entityType === 'bookmark' ? (
                      <BookOpen className="h-3.5 w-3.5" />
                    ) : (
                      <Folder className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                      {group.entityTitle}
                    </div>
                    {group.entitySubtitle && (
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {group.entitySubtitle}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge tone="neutral">{group.entityType === 'bookmark' ? '收藏' : '分类'}</Badge>
                  <Badge tone={group.openCount > 0 ? 'amber' : 'emerald'}>
                    {group.openCount > 0
                      ? `${group.openCount} 项待处理`
                      : `${group.items.length} 项已处理`}
                  </Badge>
                </div>
              </div>

              {/* 组内冲突字段列表 */}
              <div className="mt-3 space-y-2.5">
                {group.items.map((item) => (
                  <ConflictItemCard
                    key={item.conflict.id}
                    item={item}
                    busy={busyIds.has(item.conflict.id) || batchProcessing}
                    onResolve={handleResolveSingle}
                    onExportWithSnapshots={onExportWithSnapshots}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
