import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { sendMessage } from '@/core/messaging/protocol';
import type { NativeImportProgress } from '@/types';

const PROGRESS_KEY = 'dokeep_native_import_progress_v1';

// 不订阅收藏表。即使收藏列表渲染失败，仍能单独显示后台进度。
export function useNativeProgress() {
  const [progress, setProgress] = useState<NativeImportProgress | null>(null);
  useEffect(() => {
    let active = true;
    let receivedUpdate = false;
    const onChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
      if (areaName !== 'local' || !changes[PROGRESS_KEY]) return;
      receivedUpdate = true;
      setProgress((changes[PROGRESS_KEY]?.newValue as NativeImportProgress | undefined) ?? null);
    };
    browser.storage?.onChanged?.addListener(onChanged);
    void sendMessage('getNativeSyncProgress', undefined)
      .then((p) => {
        if (active && !receivedUpdate && p) setProgress(p);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      browser.storage?.onChanged?.removeListener(onChanged);
    };
  }, []);
  return progress;
}
