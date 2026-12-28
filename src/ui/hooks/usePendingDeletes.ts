import { useCallback, useEffect, useRef, useState } from 'react';

export interface UsePendingDeletesOptions {
  /** 延迟提交软删除的毫秒数，默认 3000ms */
  delayMs?: number;
  /** 倒计时结束或强制提交时触发的真实软删除回调 */
  onCommit: (bookmarkId: string) => void | Promise<void>;
}

/**
 * 原地延迟删除状态管理器：
 * - 点击删除时仅在本地挂起 3 秒（卡片原地展示倒计时撤销条，零列表抖动与误连删）
 * - 3 秒内点击「撤销」直接取消定时器，零 IndexedDB 写入
 * - 3 秒到期、手动立即移除或页面/组件卸载时自动提交软删除进回收站
 */
export function usePendingDeletes({ delayMs = 3000, onCommit }: UsePendingDeletesOptions) {
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const committingRef = useRef<Set<string>>(new Set());
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const commitDelete = useCallback((id: string) => {
    if (committingRef.current.has(id)) return;
    committingRef.current.add(id);

    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }

    const cleanupPending = () => {
      committingRef.current.delete(id);
      setPendingIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    };

    const result = onCommitRef.current(id);
    if (result && typeof (result as PromiseLike<void>).then === 'function') {
      void Promise.resolve(result).finally(cleanupPending);
    } else {
      cleanupPending();
    }
  }, []);

  const scheduleDelete = useCallback(
    (id: string) => {
      if (timersRef.current.has(id)) return;
      setPendingIds((prev) => {
        if (prev.has(id)) return prev;
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      const timer = setTimeout(() => {
        commitDelete(id);
      }, delayMs);
      timersRef.current.set(id, timer);
    },
    [delayMs, commitDelete],
  );

  const cancelDelete = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setPendingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  // 组件卸载前立即提交尚未到期的删除项，避免用户刚点删除就关闭页面导致删除丢失
  useEffect(() => {
    return () => {
      const remaining = Array.from(timersRef.current.entries());
      timersRef.current.clear();
      for (const [id, timer] of remaining) {
        clearTimeout(timer);
        void onCommitRef.current(id);
      }
    };
  }, []);

  return {
    pendingIds,
    delayMs,
    scheduleDelete,
    cancelDelete,
    commitDelete,
  };
}
