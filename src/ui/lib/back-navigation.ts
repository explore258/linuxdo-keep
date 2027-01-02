import { useEffect, useRef } from 'react';

export const DEFAULT_BACK_NAV_STATE_KEY = 'dokeepReaderBack';
const SYNTHETIC_BACK_SLOT_KEY = '__dokeepBackSlot';
export const MOUSE_BACK_BUTTON = 3;
export const DEFAULT_BACK_NAV_DEDUPE_MS = 220;
const SILENT_BACK_TIMEOUT_MS = 320;

export type BackNavTriggerSource = 'popstate' | 'mouseup';

export interface BackNavLastTrigger {
  source: BackNavTriggerSource;
  at: number;
}

export interface ReaderBackNavigationOptions {
  active: boolean;
  onBack: () => void;
  stateKey?: string;
  /**
   * 退出阅读态时是否通过 `history.back()` 弹栈清理合成历史条目（默认 true）。
   * 对于可能因窗口缩放而自动退出的全页视图（如 Vault 窄屏阅读区），设为 false 可改用同步 `replaceState`
   * 复用单条历史槽位，彻底避免异步 `history.back()` 与紧随其后的跨页跳转产生竞态。
   */
  popHistoryOnDeactivate?: boolean;
}

interface ActiveBackNavEntry {
  id: number;
  stateKey: string;
  onBack: () => void;
  triggered: boolean;
}

/** 判断鼠标事件是否为后退侧键（XButton1，button === 3） */
export function isMouseBackButtonEvent(event: Pick<MouseEvent, 'button'>): boolean {
  return event.button === MOUSE_BACK_BUTTON;
}

/** 检查 history.state 中是否包含指定阅读态历史标记 */
export function hasHistoryBackState(
  state: unknown,
  stateKey: string = DEFAULT_BACK_NAV_STATE_KEY,
): boolean {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return false;
  }
  return (state as Record<string, unknown>)[stateKey] === true;
}

/** 保留现有 history.state 并合并阅读态历史标记 */
export function buildHistoryBackState(
  currentState: unknown,
  stateKey: string = DEFAULT_BACK_NAV_STATE_KEY,
): Record<string, unknown> {
  const base =
    currentState && typeof currentState === 'object' && !Array.isArray(currentState)
      ? { ...(currentState as Record<string, unknown>) }
      : {};
  base[stateKey] = true;
  return base;
}

/**
 * 跨事件源防重入判定：
 * 同一次按鼠标后退侧键可能先后触发 `mouseup(button === 3)` 与 `popstate`。
 * 在防抖时间窗内若已由另一事件源处理过返回，则拦截伴生事件，避免一次点击连退两层。
 */
export function shouldSuppressDuplicateBackTrigger(
  lastTrigger: BackNavLastTrigger | null,
  nextSource: BackNavTriggerSource,
  now: number,
  dedupeWindowMs: number = DEFAULT_BACK_NAV_DEDUPE_MS,
): boolean {
  if (!lastTrigger) return false;
  const elapsed = now - lastTrigger.at;
  if (elapsed < 0 || elapsed >= dedupeWindowMs) return false;
  return lastTrigger.source !== nextSource;
}

let nextEntryId = 1;
const activeStack: ActiveBackNavEntry[] = [];
let lastTrigger: BackNavLastTrigger | null = null;
let pendingSilentBackCount = 0;
let silentBackTimer: ReturnType<typeof setTimeout> | null = null;
let listenersAttached = false;

function clearSilentBackTimer(): void {
  if (silentBackTimer !== null) {
    clearTimeout(silentBackTimer);
    silentBackTimer = null;
  }
}

function detachListenersIfIdle(): void {
  if (!listenersAttached) return;
  if (activeStack.length > 0 || pendingSilentBackCount > 0) return;
  if (typeof window !== 'undefined') {
    window.removeEventListener('popstate', handleGlobalPopState);
    window.removeEventListener('mouseup', handleGlobalMouseUp, true);
  }
  listenersAttached = false;
}

function attachListenersIfNeeded(): void {
  if (listenersAttached || typeof window === 'undefined') return;
  window.addEventListener('popstate', handleGlobalPopState);
  window.addEventListener('mouseup', handleGlobalMouseUp, true);
  listenersAttached = true;
}

function handleGlobalPopState(event: PopStateEvent): void {
  if (pendingSilentBackCount > 0) {
    pendingSilentBackCount -= 1;
    if (pendingSilentBackCount === 0) {
      clearSilentBackTimer();
      detachListenersIfIdle();
    }
    return;
  }

  if (activeStack.length === 0) return;

  const now = Date.now();
  if (shouldSuppressDuplicateBackTrigger(lastTrigger, 'popstate', now)) {
    return;
  }

  const top = activeStack[activeStack.length - 1];
  if (!top || top.triggered) return;

  if ('state' in event && hasHistoryBackState(event.state, top.stateKey)) {
    return;
  }

  top.triggered = true;
  lastTrigger = { source: 'popstate', at: now };
  top.onBack();
}

function handleGlobalMouseUp(event: MouseEvent): void {
  if (!isMouseBackButtonEvent(event)) return;
  if (activeStack.length === 0) return;

  event.preventDefault();

  const now = Date.now();
  if (shouldSuppressDuplicateBackTrigger(lastTrigger, 'mouseup', now)) {
    return;
  }

  const top = activeStack[activeStack.length - 1];
  if (!top || top.triggered) return;

  top.triggered = true;
  lastTrigger = { source: 'mouseup', at: now };
  top.onBack();
}

function scheduleSilentHistoryBack(): void {
  if (typeof window === 'undefined') return;
  attachListenersIfNeeded();
  pendingSilentBackCount += 1;
  clearSilentBackTimer();
  silentBackTimer = setTimeout(() => {
    pendingSilentBackCount = 0;
    silentBackTimer = null;
    detachListenersIfIdle();
  }, SILENT_BACK_TIMEOUT_MS);

  try {
    window.history.back();
  } catch {
    pendingSilentBackCount = Math.max(0, pendingSilentBackCount - 1);
    if (pendingSilentBackCount === 0) {
      clearSilentBackTimer();
      detachListenersIfIdle();
    }
  }
}

/** 测试辅助：重置模块级导航协调状态 */
export function resetBackNavigationStateForTest(): void {
  activeStack.length = 0;
  lastTrigger = null;
  pendingSilentBackCount = 0;
  clearSilentBackTimer();
  detachListenersIfIdle();
}

/**
 * 通用阅读器 / 弹窗鼠标后退侧键 + 历史栈防抖返回 Hook：
 * - active 从 false -> true 时压入一条轻量阅读态历史记录
 * - 支持 popstate（鼠标后退侧键 / Alt+←）与捕获阶段 mouseup(button === 3) 兜底
 * - 支持多层嵌套按后进先出逐层退出，且严格防重入防抖防止一次点击连退两层
 * - 界面点击 × / Esc 主动关闭时，静默清理合成历史条目且不再触发 onBack
 */
export function useReaderBackNavigation(options: ReaderBackNavigationOptions): void {
  const {
    active,
    onBack,
    stateKey = DEFAULT_BACK_NAV_STATE_KEY,
    popHistoryOnDeactivate = true,
  } = options;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;

    // 从空栈全新进入阅读态时，清理上一次会话可能残留的防重入/静默标记
    if (activeStack.length === 0) {
      lastTrigger = null;
      pendingSilentBackCount = 0;
      clearSilentBackTimer();
    }

    const entry: ActiveBackNavEntry = {
      id: nextEntryId++,
      stateKey,
      onBack: () => onBackRef.current(),
      triggered: false,
    };

    let pushed = false;
    try {
      if (!popHistoryOnDeactivate) {
        const nextState = buildHistoryBackState(window.history.state, stateKey);
        nextState[SYNTHETIC_BACK_SLOT_KEY] = true;
        if (hasHistoryBackState(window.history.state, SYNTHETIC_BACK_SLOT_KEY)) {
          window.history.replaceState(nextState, '');
        } else {
          window.history.pushState(nextState, '');
        }
        pushed = true;
      } else {
        const nextState = buildHistoryBackState(window.history.state, stateKey);
        window.history.pushState(nextState, '');
        pushed = true;
      }
    } catch {
      pushed = false;
    }

    activeStack.push(entry);
    attachListenersIfNeeded();

    return () => {
      const idx = activeStack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) {
        activeStack.splice(idx, 1);
      }

      if (pushed && hasHistoryBackState(window.history.state, stateKey)) {
        if (popHistoryOnDeactivate) {
          scheduleSilentHistoryBack();
        } else {
          try {
            const current = window.history.state;
            if (current && typeof current === 'object' && !Array.isArray(current)) {
              const cleaned = { ...(current as Record<string, unknown>) };
              delete cleaned[stateKey];
              window.history.replaceState(cleaned, '');
            }
          } catch {
            // 忽略 history.replaceState 异常
          }
          detachListenersIfIdle();
        }
      } else {
        detachListenersIfIdle();
      }
    };
  }, [active, stateKey, popHistoryOnDeactivate]);
}
