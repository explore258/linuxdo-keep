import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, ChevronUp, FolderMinus, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import {
  listUndoableAiReviewBatches,
  type UndoAiReviewBatchResult,
  undoAiReviewBatch,
} from '@/core/db/repository';
import type { AiReviewBatchRecord } from '@/types';
import { Button } from '@/ui/components/ui/primitives';
import { cn } from '@/ui/lib/utils';

export function formatUndoAiReviewBatchSummary(res: UndoAiReviewBatchResult): string {
  if (!res.found) return '未找到对应的审核批次记录';
  if (res.alreadyUndone) return '该审核批次已撤销，无需重复操作';

  const s = res.summary;
  const details: string[] = [];
  if (s.revertedCount > 0) {
    details.push(`完整回退 ${s.revertedCount} 条`);
  }
  if (s.partialCount > 0 || s.preservedCount > 0) {
    const keptLabels: string[] = [];
    if (s.preservedFields.folderId > 0) keptLabels.push('分类');
    if (s.preservedFields.tags > 0) keptLabels.push('标签');
    if (s.preservedFields.ai > 0) keptLabels.push('AI 建议');
    const keptSuffix = keptLabels.length > 0 ? `的${keptLabels.join('/')}` : '';
    const affected = s.partialCount + s.preservedCount;
    details.push(`保留后续修改 ${affected} 条${keptSuffix}`);
  }
  if (s.skippedCount > 0) {
    details.push(`跳过已删/重建 ${s.skippedCount} 条`);
  }
  if (s.fallbackInboxCount > 0) {
    details.push(`原分类已删退回待整理 ${s.fallbackInboxCount} 条`);
  }
  if (s.deletedFolderNames.length > 0) {
    details.push(`清理空新建目录 ${s.deletedFolderNames.length} 个`);
  }
  if (s.preservedFolderNames.length > 0) {
    details.push(`保留新建目录 ${s.preservedFolderNames.length} 个`);
  }

  const head = `已撤销本批 ${s.totalItems} 条`;
  return details.length > 0 ? `${head}（${details.join('，')}）` : head;
}

function formatBatchTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatBatchActionLabel(action: AiReviewBatchRecord['action']): string {
  return action === 'approve' ? '批量采纳' : '批量忽略';
}

export interface AiReviewUndoBarProps {
  batches: AiReviewBatchRecord[];
  busy?: boolean;
  compact?: boolean;
  lastResultMessage?: string | null;
  onDismissResult?: () => void;
  onUndo: (batchId: string) => Promise<UndoAiReviewBatchResult | undefined>;
  className?: string;
}

export function AiReviewUndoBar({
  batches,
  busy = false,
  compact = false,
  lastResultMessage,
  onDismissResult,
  onUndo,
  className,
}: AiReviewUndoBarProps) {
  const [confirmBatchId, setConfirmBatchId] = useState<string | null>(null);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const visibleBatches = batches.slice(0, 5);
  const latest = visibleBatches[0];
  const olderBatches = visibleBatches.slice(1);

  if (visibleBatches.length === 0 && !lastResultMessage) {
    return null;
  }

  const isWorking = busy || pendingId !== null;

  const executeUndo = async (batchId: string) => {
    setPendingId(batchId);
    try {
      await onUndo(batchId);
      setConfirmBatchId(null);
    } finally {
      setPendingId(null);
    }
  };

  const handleRequestUndo = (batch: AiReviewBatchRecord) => {
    if (isWorking) return;
    const needsConfirm = batch.appliedCount > 1 || batch.createdFolderIds.length > 0;
    if (needsConfirm) {
      setConfirmBatchId((prev) => (prev === batch.id ? null : batch.id));
      return;
    }
    void executeUndo(batch.id);
  };

  const renderConfirmPanel = (batch: AiReviewBatchRecord) => {
    if (confirmBatchId !== batch.id) return null;
    return (
      <div
        data-testid="ai-review-undo-confirm-panel"
        role="alert"
        className="mt-1.5 space-y-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[11px] text-[var(--text-secondary)]"
      >
        <p className="leading-relaxed">
          仅回退本批未再修改的字段，保留后续手工编辑与跨端同步变更。
          {batch.createdFolderNames.length > 0 && (
            <>
              {' '}
              本批新建的目录（{batch.createdFolderNames.join('、')}
              ）仅在仍为空且未被编辑时安全清理。
            </>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            data-testid="ai-review-undo-confirm"
            variant="primary"
            size="xs"
            disabled={isWorking}
            onClick={() => void executeUndo(batch.id)}
          >
            {pendingId === batch.id ? '撤销中…' : '确认撤销'}
          </Button>
          <Button
            data-testid="ai-review-undo-cancel"
            variant="ghost"
            size="xs"
            disabled={isWorking}
            onClick={() => setConfirmBatchId(null)}
          >
            取消
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="ai-review-undo-bar"
      className={cn(
        'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-secondary)]',
        compact ? 'p-2' : 'p-3',
        className,
      )}
    >
      {lastResultMessage && (
        <div
          data-testid="ai-review-undo-result"
          className={cn(
            'flex items-start justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]',
            latest && 'mb-2',
          )}
        >
          <span className="leading-relaxed">{lastResultMessage}</span>
          {onDismissResult && (
            <button
              type="button"
              aria-label="关闭撤销提示"
              onClick={onDismissResult}
              className="mt-0.5 shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {latest && (
        <div data-testid="ai-review-undo-latest">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[var(--text-primary)]">
                <RotateCcw className="h-3 w-3 shrink-0 text-[var(--accent-text)]" />
                <span className="font-medium">
                  最近{formatBatchActionLabel(latest.action)} {latest.appliedCount} 条
                </span>
                <span className="text-[10.5px] text-[var(--text-muted)] tabular-nums">
                  · {formatBatchTime(latest.createdAt)}
                </span>
              </div>
              {latest.createdFolderNames.length > 0 && (
                <div className="flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                  <FolderMinus className="h-3 w-3 shrink-0" />
                  <span className="truncate">新建目录：{latest.createdFolderNames.join('、')}</span>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                data-testid="ai-review-undo-trigger"
                variant="outline"
                size="xs"
                disabled={isWorking}
                onClick={() => handleRequestUndo(latest)}
              >
                <RotateCcw className="h-3 w-3" />
                {pendingId === latest.id ? '撤销中…' : '撤销本批'}
              </Button>
              {olderBatches.length > 0 && (
                <button
                  type="button"
                  data-testid="ai-review-undo-toggle-history"
                  aria-expanded={historyExpanded}
                  onClick={() => setHistoryExpanded((v) => !v)}
                  className="inline-flex h-6 items-center gap-0.5 rounded-[var(--radius-control)] px-1.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <span>历史({olderBatches.length})</span>
                  {historyExpanded ? (
                    <ChevronUp className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              )}
            </div>
          </div>

          {renderConfirmPanel(latest)}

          {historyExpanded && olderBatches.length > 0 && (
            <div
              data-testid="ai-review-undo-history-list"
              className="mt-2 space-y-1.5 border-t border-[var(--border-subtle)] pt-2"
            >
              {olderBatches.map((batch) => (
                <div
                  key={batch.id}
                  data-testid={`ai-review-undo-item-${batch.id}`}
                  className="rounded-md bg-[var(--bg-canvas)]/70 px-2 py-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-[var(--text-primary)]">
                        {formatBatchActionLabel(batch.action)} {batch.appliedCount} 条
                      </span>
                      <span className="ml-1.5 text-[10.5px] text-[var(--text-muted)] tabular-nums">
                        {formatBatchTime(batch.createdAt)}
                      </span>
                      {batch.createdFolderNames.length > 0 && (
                        <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                          新建目录：{batch.createdFolderNames.join('、')}
                        </div>
                      )}
                    </div>
                    <Button
                      data-testid={`ai-review-undo-btn-${batch.id}`}
                      variant="ghost"
                      size="xs"
                      disabled={isWorking}
                      onClick={() => handleRequestUndo(batch)}
                    >
                      {pendingId === batch.id ? '撤销中…' : '撤销'}
                    </Button>
                  </div>
                  {renderConfirmPanel(batch)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export interface LiveAiReviewUndoBarProps {
  compact?: boolean;
  className?: string;
  onUndone?: (result: UndoAiReviewBatchResult, summaryText: string) => void;
}

/** 实时订阅 IndexedDB 可撤销批次的轻量封装（适用于设置中心等独立挂载点） */
export function LiveAiReviewUndoBar({
  compact = false,
  className,
  onUndone,
}: LiveAiReviewUndoBarProps) {
  const batches = useLiveQuery(() => listUndoableAiReviewBatches(5), []) ?? [];
  const [lastResultMessage, setLastResultMessage] = useState<string | null>(null);

  const handleUndo = async (batchId: string) => {
    const res = await undoAiReviewBatch(batchId);
    const msg = formatUndoAiReviewBatchSummary(res);
    setLastResultMessage(msg);
    onUndone?.(res, msg);
    return res;
  };

  return (
    <AiReviewUndoBar
      batches={batches}
      compact={compact}
      lastResultMessage={lastResultMessage}
      onDismissResult={() => setLastResultMessage(null)}
      onUndo={handleUndo}
      className={className}
    />
  );
}
