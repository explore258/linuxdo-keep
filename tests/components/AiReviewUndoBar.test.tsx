import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AiReviewBatchRecord } from '@/types';
import { AiReviewUndoBar, formatUndoAiReviewBatchSummary } from '@/ui/components/AiReviewUndoBar';

function makeBatch(overrides: Partial<AiReviewBatchRecord> = {}): AiReviewBatchRecord {
  return {
    id: overrides.id ?? 'batch_1',
    action: overrides.action ?? 'approve',
    createdAt: overrides.createdAt ?? Date.now() - 30_000,
    status: 'active',
    appliedCount: overrides.appliedCount ?? 3,
    createdFolderIds: overrides.createdFolderIds ?? [],
    createdFolderNames: overrides.createdFolderNames ?? [],
    items: [],
    ...overrides,
  };
}

describe('AiReviewUndoBar 组件', () => {
  it('无批次且无结果消息时不渲染占位', () => {
    const { container } = render(<AiReviewUndoBar batches={[]} onUndo={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('多条批次点击撤销先展开内联二次确认，确认后调用 onUndo', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn().mockResolvedValue(undefined);
    const batch = makeBatch({
      id: 'batch_multi',
      appliedCount: 4,
      createdFolderIds: ['f_new'],
      createdFolderNames: ['AI新目录'],
    });

    render(<AiReviewUndoBar batches={[batch]} onUndo={onUndo} />);

    expect(screen.getByText(/最近批量采纳 4 条/)).toBeInTheDocument();
    expect(screen.getByText(/新建目录：AI新目录/)).toBeInTheDocument();

    await user.click(screen.getByTestId('ai-review-undo-trigger'));
    expect(screen.getByTestId('ai-review-undo-confirm-panel')).toBeInTheDocument();
    expect(onUndo).not.toHaveBeenCalled();

    // 取消后收起且不调用
    await user.click(screen.getByTestId('ai-review-undo-cancel'));
    expect(screen.queryByTestId('ai-review-undo-confirm-panel')).not.toBeInTheDocument();
    expect(onUndo).not.toHaveBeenCalled();

    // 再次点击并确认
    await user.click(screen.getByTestId('ai-review-undo-trigger'));
    await user.click(screen.getByTestId('ai-review-undo-confirm'));
    expect(onUndo).toHaveBeenCalledWith('batch_multi');
  });

  it('单条且无新建目录直接撤销，不弹出额外确认', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn().mockResolvedValue(undefined);
    const batch = makeBatch({ id: 'batch_single', action: 'dismiss', appliedCount: 1 });

    render(<AiReviewUndoBar batches={[batch]} onUndo={onUndo} />);
    await user.click(screen.getByTestId('ai-review-undo-trigger'));
    expect(onUndo).toHaveBeenCalledWith('batch_single');
  });

  it('支持展开多批次历史并撤销指定批次，且展示可关闭的结果反馈', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn().mockResolvedValue(undefined);
    const onDismissResult = vi.fn();
    const batches = [
      makeBatch({ id: 'b1', appliedCount: 2 }),
      makeBatch({ id: 'b2', action: 'dismiss', appliedCount: 1 }),
    ];

    render(
      <AiReviewUndoBar
        batches={batches}
        lastResultMessage="已撤销本批 2 条（完整回退 2 条）"
        onDismissResult={onDismissResult}
        onUndo={onUndo}
      />,
    );

    expect(screen.getByTestId('ai-review-undo-result')).toHaveTextContent(
      '已撤销本批 2 条（完整回退 2 条）',
    );
    await user.click(screen.getByLabelText('关闭撤销提示'));
    expect(onDismissResult).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('ai-review-undo-toggle-history'));
    expect(screen.getByTestId('ai-review-undo-history-list')).toBeInTheDocument();
    await user.click(screen.getByTestId('ai-review-undo-btn-b2'));
    expect(onUndo).toHaveBeenCalledWith('b2');
  });

  it('formatUndoAiReviewBatchSummary 正确拼接完整回退、保留字段与目录清理文案', () => {
    const text = formatUndoAiReviewBatchSummary({
      found: true,
      alreadyUndone: false,
      batchId: 'b1',
      action: 'approve',
      summary: {
        totalItems: 5,
        revertedCount: 4,
        partialCount: 1,
        preservedCount: 0,
        skippedCount: 0,
        fallbackInboxCount: 0,
        deletedFolderNames: ['AI新目录'],
        preservedFolderNames: [],
        preservedFields: { folderId: 1, tags: 1, ai: 0 },
      },
    });
    expect(text).toContain('已撤销本批 5 条');
    expect(text).toContain('完整回退 4 条');
    expect(text).toContain('保留后续修改 1 条的分类/标签');
    expect(text).toContain('清理空新建目录 1 个');
  });
});
