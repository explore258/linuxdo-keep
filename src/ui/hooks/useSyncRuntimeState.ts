import { useEffect, useState } from 'react';
import {
  DEFAULT_SYNC_RUNTIME_STATE,
  getSyncRuntimeState,
  subscribeSyncRuntimeState,
} from '@/core/sync/runtime-state';
import type { SyncRuntimeState } from '@/types';

/** 订阅后台云同步实时状态（chrome.storage.onChanged 驱动，零轮询） */
export function useSyncRuntimeState(): SyncRuntimeState {
  const [state, setState] = useState<SyncRuntimeState>(DEFAULT_SYNC_RUNTIME_STATE);

  useEffect(() => {
    let active = true;
    void getSyncRuntimeState().then((initial) => {
      if (active) setState(initial);
    });
    const unsubscribe = subscribeSyncRuntimeState((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return state;
}
