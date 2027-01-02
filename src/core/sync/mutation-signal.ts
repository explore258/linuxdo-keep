import { sendMessage } from '@/core/messaging/protocol';

type MutationListener = (reason: string) => void;

const listeners = new Set<MutationListener>();
let suppressionDepth = 0;
let throttleTimer: ReturnType<typeof setTimeout> | null = null;
let pendingReason: string | null = null;
const THROTTLE_MS = 1000;

/** 当前是否处于远端同步回写静默期（避免 pull/merge 回写触发二次自动推送死循环） */
export function isSuppressedSyncMutation(): boolean {
  return suppressionDepth > 0;
}

/** 在远端合并写入期间临时静默本地变更通知，支持嵌套且保证异常时恢复 */
export async function withSuppressedSyncMutation<T>(fn: () => Promise<T>): Promise<T> {
  suppressionDepth += 1;
  try {
    return await fn();
  } finally {
    suppressionDepth = Math.max(0, suppressionDepth - 1);
  }
}

/** 后台 Service Worker 注册本域直接监听器 */
export function registerLocalSyncMutationListener(listener: MutationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function flushMutationSignal(): void {
  throttleTimer = null;
  const reason = pendingReason ?? 'local-write';
  pendingReason = null;
  if (isSuppressedSyncMutation()) return;

  if (listeners.size > 0) {
    for (const listener of listeners) {
      try {
        listener(reason);
      } catch {
        // 忽略单个监听异常，防止影响数据库写入
      }
    }
    return;
  }

  // UI 页面（vault / sidepanel / options）写库后，以零阻塞方式通知后台防抖推送
  try {
    void sendMessage('notifyCloudSyncDirty', { reason }).catch(() => undefined);
  } catch {
    // 单元测试或非扩展环境忽略 IPC 不可用
  }
}

/** 标记本地收藏库发生有效变更（1 秒节流合并，防止批量导入/审核风暴触发多次 IPC） */
export function notifyLocalSyncMutation(reason = 'local-write'): void {
  if (isSuppressedSyncMutation()) return;
  pendingReason = reason;
  if (throttleTimer !== null) return;
  throttleTimer = setTimeout(flushMutationSignal, THROTTLE_MS);
}

/** 仅测试用：重置节流与监听态 */
export function resetMutationSignalForTest(): void {
  if (throttleTimer !== null) {
    clearTimeout(throttleTimer);
    throttleTimer = null;
  }
  pendingReason = null;
  suppressionDepth = 0;
  listeners.clear();
}
