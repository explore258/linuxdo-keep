import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildHistoryBackState,
  DEFAULT_BACK_NAV_STATE_KEY,
  hasHistoryBackState,
  isMouseBackButtonEvent,
  MOUSE_BACK_BUTTON,
  resetBackNavigationStateForTest,
  shouldSuppressDuplicateBackTrigger,
  useReaderBackNavigation,
} from '@/ui/lib/back-navigation';

describe('back-navigation 纯函数帮助工具', () => {
  it('正确识别鼠标后退侧键 (XButton1, button === 3)', () => {
    expect(isMouseBackButtonEvent({ button: MOUSE_BACK_BUTTON })).toBe(true);
    expect(isMouseBackButtonEvent({ button: 0 })).toBe(false);
    expect(isMouseBackButtonEvent({ button: 1 })).toBe(false);
    expect(isMouseBackButtonEvent({ button: 2 })).toBe(false);
    expect(isMouseBackButtonEvent({ button: 4 })).toBe(false);
  });

  it('hasHistoryBackState 与 buildHistoryBackState 正确检测并无损合并历史状态', () => {
    expect(hasHistoryBackState(null)).toBe(false);
    expect(hasHistoryBackState(undefined)).toBe(false);
    expect(hasHistoryBackState('str')).toBe(false);
    expect(hasHistoryBackState(['arr'])).toBe(false);
    expect(hasHistoryBackState({ [DEFAULT_BACK_NAV_STATE_KEY]: false })).toBe(false);
    expect(hasHistoryBackState({ [DEFAULT_BACK_NAV_STATE_KEY]: true })).toBe(true);
    expect(hasHistoryBackState({ customKey: true }, 'customKey')).toBe(true);

    const merged = buildHistoryBackState({ existing: 'keep', nested: 1 }, 'dokeepReader');
    expect(merged).toEqual({ existing: 'keep', nested: 1, dokeepReader: true });

    expect(buildHistoryBackState(null)).toEqual({ [DEFAULT_BACK_NAV_STATE_KEY]: true });
    expect(buildHistoryBackState(['bad'])).toEqual({ [DEFAULT_BACK_NAV_STATE_KEY]: true });
  });

  it('shouldSuppressDuplicateBackTrigger 精准拦截防抖窗口内的跨事件源伴生触发', () => {
    expect(shouldSuppressDuplicateBackTrigger(null, 'popstate', 1000)).toBe(false);
    expect(
      shouldSuppressDuplicateBackTrigger({ source: 'mouseup', at: 1000 }, 'popstate', 1050, 220),
    ).toBe(true);
    expect(
      shouldSuppressDuplicateBackTrigger({ source: 'popstate', at: 1000 }, 'mouseup', 1100, 220),
    ).toBe(true);
    // 超出窗口后正常放行
    expect(
      shouldSuppressDuplicateBackTrigger({ source: 'mouseup', at: 1000 }, 'popstate', 1250, 220),
    ).toBe(false);
    // 同事件源不跨源误拦截（由实例锁与栈顶隔离负责）
    expect(
      shouldSuppressDuplicateBackTrigger({ source: 'mouseup', at: 1000 }, 'mouseup', 1050, 220),
    ).toBe(false);
  });
});

describe('useReaderBackNavigation Hook', () => {
  beforeEach(() => {
    resetBackNavigationStateForTest();
    window.history.replaceState({ root: true }, '');
  });

  afterEach(() => {
    resetBackNavigationStateForTest();
    vi.restoreAllMocks();
  });

  it('active 从 false -> true 时压入带保留字段的历史记录，popstate 触发时调用 onBack', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const onBack = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ active }) => useReaderBackNavigation({ active, onBack, stateKey: 'testReader' }),
      { initialProps: { active: false } },
    );

    expect(pushSpy).not.toHaveBeenCalled();

    rerender({ active: true });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual({ root: true, testReader: true });

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { root: true } }));
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('捕获阶段 mouseup(button === 3) 作为兜底阻止默认行为并调用 onBack，普通按键不触发', () => {
    const onBack = vi.fn();
    const { unmount } = renderHook(() =>
      useReaderBackNavigation({ active: true, onBack, stateKey: 'testMouseUp' }),
    );

    // 左键 / 右键不触发
    const leftClick = new MouseEvent('mouseup', { button: 0, bubbles: true, cancelable: true });
    window.dispatchEvent(leftClick);
    expect(leftClick.defaultPrevented).toBe(false);
    expect(onBack).not.toHaveBeenCalled();

    // 侧键 button === 3 触发并阻止默认行为
    const backClick = new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(backClick);
    });
    expect(backClick.defaultPrevented).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('同一次点击同时触发 mouseup(3) 与 popstate 时严格防重入，绝不重复调用或连退两层', () => {
    const onBackOuter = vi.fn();
    const onBackInner = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ innerActive }) => {
        useReaderBackNavigation({ active: true, onBack: onBackOuter, stateKey: 'layerOuter' });
        useReaderBackNavigation({
          active: innerActive,
          onBack: onBackInner,
          stateKey: 'layerInner',
        });
      },
      { initialProps: { innerActive: true } },
    );

    // 一次物理侧键：先触发 mouseup(3) 关闭内层，随后紧跟伴生 popstate
    act(() => {
      window.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }),
      );
    });
    expect(onBackInner).toHaveBeenCalledTimes(1);
    expect(onBackOuter).not.toHaveBeenCalled();

    // 模拟内层立刻关闭卸载，紧接着同一次按键的伴生 popstate 到达
    rerender({ innerActive: false });
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { root: true } }));
    });

    // 外层绝不能被同一次按键误退
    expect(onBackInner).toHaveBeenCalledTimes(1);
    expect(onBackOuter).not.toHaveBeenCalled();

    unmount();
  });

  it('通过界面主动关闭（active: true -> false）时静默 history.back() 清理合成条目且不触发 onBack', async () => {
    const backSpy = vi.spyOn(window.history, 'back');
    const onBack = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ active }) => useReaderBackNavigation({ active, onBack, stateKey: 'testSilentClean' }),
      { initialProps: { active: true } },
    );

    expect(hasHistoryBackState(window.history.state, 'testSilentClean')).toBe(true);

    // 模拟用户点击 × 或 Esc 主动关闭
    rerender({ active: false });
    expect(backSpy).toHaveBeenCalledTimes(1);

    // 等待可能异步派发的 popstate，确认绝不触发 onBack
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(onBack).not.toHaveBeenCalled();

    unmount();
  });

  it('双层嵌套下点击主动关闭内层后，不误伤外层，且后续侧键可正常退出外层', async () => {
    const onBackOuter = vi.fn();
    const onBackInner = vi.fn();
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {
      // 模拟浏览器异步退回到外层 state 并派发 popstate
      window.history.replaceState({ root: true, layerOuter: true }, '');
      window.dispatchEvent(
        new PopStateEvent('popstate', { state: { root: true, layerOuter: true } }),
      );
    });

    const { rerender, unmount } = renderHook(
      ({ innerActive }) => {
        useReaderBackNavigation({ active: true, onBack: onBackOuter, stateKey: 'layerOuter' });
        useReaderBackNavigation({
          active: innerActive,
          onBack: onBackInner,
          stateKey: 'layerInner',
        });
      },
      { initialProps: { innerActive: true } },
    );

    // 主动关闭内层弹窗
    rerender({ innerActive: false });
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(onBackInner).not.toHaveBeenCalled();
    expect(onBackOuter).not.toHaveBeenCalled();

    // 之后用户按鼠标后退侧键，正常关闭外层阅读器
    act(() => {
      window.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }),
      );
    });
    expect(onBackOuter).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('popHistoryOnDeactivate=false 时退出不调用 history.back() 且重复进入仅复用单条槽位', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    const backSpy = vi.spyOn(window.history, 'back');
    const onBack = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ active }) =>
        useReaderBackNavigation({
          active,
          onBack,
          stateKey: 'vaultNarrow',
          popHistoryOnDeactivate: false,
        }),
      { initialProps: { active: true } },
    );

    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(hasHistoryBackState(window.history.state, 'vaultNarrow')).toBe(true);

    // 窗口变宽自动退出：同步 replaceState 清理标记，绝不调用 history.back()
    rerender({ active: false });
    expect(backSpy).not.toHaveBeenCalled();
    expect(hasHistoryBackState(window.history.state, 'vaultNarrow')).toBe(false);
    expect(replaceSpy).toHaveBeenCalled();

    // 再次进入时复用同一槽位，不再重复 pushState
    rerender({ active: true });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(hasHistoryBackState(window.history.state, 'vaultNarrow')).toBe(true);

    unmount();
    expect(backSpy).not.toHaveBeenCalled();
  });
});
