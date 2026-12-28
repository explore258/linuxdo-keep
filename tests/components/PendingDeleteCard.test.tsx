import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PendingDeleteCard } from '@/ui/components/PendingDeleteCard';
import { usePendingDeletes } from '@/ui/hooks/usePendingDeletes';

describe('PendingDeleteCard 与 usePendingDeletes 原地 3 秒撤销体验', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('PendingDeleteCard 原地渲染标题、3 秒进度条并触发撤销或立即移除', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn();
    const onCommitNow = vi.fn();

    render(
      <PendingDeleteCard
        title="待撤销的帖子标题"
        durationMs={3000}
        onUndo={onUndo}
        onCommitNow={onCommitNow}
      />,
    );

    expect(screen.getByText('即将移入回收站')).toBeInTheDocument();
    expect(screen.getByText('待撤销的帖子标题')).toBeInTheDocument();
    expect(screen.getByTestId('pending-delete-progress')).toHaveStyle({
      animation: 'dokeep-countdown 3000ms linear forwards',
    });

    await user.click(screen.getByTestId('inline-undo-delete-btn'));
    expect(onUndo).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('inline-commit-delete-btn'));
    expect(onCommitNow).toHaveBeenCalledTimes(1);
  });

  it('usePendingDeletes 支持 3 秒内撤销取消、到期自动提交及卸载前兜底提交', () => {
    vi.useFakeTimers();
    const onCommit = vi.fn();

    const { result, unmount } = renderHook(() => usePendingDeletes({ delayMs: 3000, onCommit }));

    // 1. 3 秒内撤销：不触发真实软删除
    act(() => {
      result.current.scheduleDelete('1:1');
    });
    expect(result.current.pendingIds.has('1:1')).toBe(true);

    act(() => {
      vi.advanceTimersByTime(2500);
      result.current.cancelDelete('1:1');
    });
    expect(result.current.pendingIds.has('1:1')).toBe(false);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(onCommit).not.toHaveBeenCalled();

    // 2. 完整等待 3 秒：自动提交进入回收站
    act(() => {
      result.current.scheduleDelete('2:1');
    });
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('2:1');
    expect(result.current.pendingIds.has('2:1')).toBe(false);

    // 3. 倒计时未结束就关闭页面（组件卸载）：自动兜底提交，不丢失删除意图
    act(() => {
      result.current.scheduleDelete('3:1');
    });
    unmount();
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith('3:1');
  });
});
