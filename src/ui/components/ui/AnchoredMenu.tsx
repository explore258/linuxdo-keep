import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/ui/lib/utils';

export interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface AnchoredPositionInput {
  trigger: AnchorRect;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  align: 'start' | 'end';
  offset?: number;
  padding?: number;
}

export interface AnchoredPositionResult {
  top: number;
  left: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

const DEFAULT_OFFSET = 8;
const DEFAULT_PADDING = 8;
const MIN_MENU_HEIGHT = 80;

/**
 * 纯几何锚定计算：
 * - start：对齐触发器左下角
 * - end：对齐触发器右下角
 * - 间距默认 8px，受视口边界限制时自动向上翻转或水平平移，保证不裁切出屏
 */
export function computeAnchoredPosition({
  trigger,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
  align,
  offset = DEFAULT_OFFSET,
  padding = DEFAULT_PADDING,
}: AnchoredPositionInput): AnchoredPositionResult {
  const safeWidth = Math.max(0, menuWidth);
  const safeHeight = Math.max(0, menuHeight);

  const preferredLeft = align === 'start' ? trigger.left : trigger.right - safeWidth;
  const maxLeft = Math.max(padding, viewportWidth - padding - safeWidth);
  const left = Math.round(Math.max(padding, Math.min(preferredLeft, maxLeft)));

  const spaceBelow = viewportHeight - padding - (trigger.bottom + offset);
  const spaceAbove = trigger.top - offset - padding;

  if (safeHeight <= spaceBelow || spaceBelow >= spaceAbove) {
    const maxHeight = Math.max(MIN_MENU_HEIGHT, Math.floor(spaceBelow));
    const renderedHeight = Math.min(safeHeight, maxHeight);
    const maxTop = Math.max(padding, viewportHeight - padding - renderedHeight);
    const top = Math.round(Math.max(padding, Math.min(trigger.bottom + offset, maxTop)));
    return { top, left, maxHeight, placement: 'bottom' };
  }

  const maxHeight = Math.max(MIN_MENU_HEIGHT, Math.floor(spaceAbove));
  const renderedHeight = Math.min(safeHeight, maxHeight);
  const top = Math.round(Math.max(padding, trigger.top - offset - renderedHeight));
  return { top, left, maxHeight, placement: 'top' };
}

export interface AnchoredMenuProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  align?: 'start' | 'end';
  offset?: number;
  padding?: number;
  role?: 'menu' | 'dialog';
  ariaLabel?: string;
  testId?: string;
  className?: string;
  /** 外部容器滚动时自动关闭（不拦截菜单自身滚动），避免浮层漂移 */
  closeOnScroll?: boolean;
  /** 布局变化依赖（如侧栏收展、专注模式），变化时自动重算位置 */
  repositionKey?: string | number | boolean;
  children: ReactNode;
}

function getFocusableMenuItems(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled]), [role="menuitemcheckbox"]:not([disabled]), button:not(:disabled)',
    ),
  ).filter(
    (el) =>
      el.tabIndex !== -1 && !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true',
  );
}

export function AnchoredMenu({
  open,
  anchorRef,
  onClose,
  align = 'start',
  offset = DEFAULT_OFFSET,
  padding = DEFAULT_PADDING,
  role = 'menu',
  ariaLabel,
  testId,
  className,
  closeOnScroll = true,
  repositionKey,
  children,
}: AnchoredMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<AnchoredPositionResult | null>(null);

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    if (!anchor.isConnected) {
      onClose();
      return;
    }
    const triggerRect = anchor.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const next = computeAnchoredPosition({
      trigger: triggerRect,
      menuWidth: menu.offsetWidth || menuRect.width || 220,
      menuHeight: menu.offsetHeight || menuRect.height || 200,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      align,
      offset,
      padding,
    });
    setPos((prev) =>
      prev &&
      prev.top === next.top &&
      prev.left === next.left &&
      prev.maxHeight === next.maxHeight &&
      prev.placement === next.placement
        ? prev
        : next,
    );
  }, [anchorRef, align, offset, padding, onClose]);

  const closeAndRestoreFocus = useCallback(() => {
    onClose();
    const trigger = anchorRef.current;
    if (trigger?.isConnected) {
      trigger.focus();
    }
  }, [anchorRef, onClose]);

  useLayoutEffect(() => {
    void repositionKey;
    if (!open) {
      setPos(null);
      return;
    }
    updatePosition();
    const rafId = requestAnimationFrame(() => updatePosition());
    return () => cancelAnimationFrame(rafId);
  }, [open, updatePosition, repositionKey]);

  // 打开时将焦点移入菜单（优先当前选中项，其次首项），支持纯键盘操作
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;
    const activeItem = menu.querySelector<HTMLElement>(
      '[aria-checked="true"]:not(:disabled), [data-active="true"]:not(:disabled)',
    );
    if (activeItem) {
      activeItem.focus();
      return;
    }
    const items = getFocusableMenuItems(menu);
    if (items[0]) {
      items[0].focus();
    } else {
      menu.focus();
    }
  }, [open]);

  // 监听窗口缩放、元素尺寸变化、外部点击与滚动
  useEffect(() => {
    if (!open) return;

    const onResize = () => updatePosition();
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      if (closeOnScroll) {
        onClose();
      } else {
        updatePosition();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeAndRestoreFocus();
        return;
      }
      if (e.key === 'Tab') {
        onClose();
        return;
      }
      if (role !== 'menu') return;
      const menu = menuRef.current;
      if (!menu) return;
      const items = getFocusableMenuItems(menu);
      if (items.length === 0) return;
      const activeIdx = items.indexOf(document.activeElement as HTMLElement);

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
        items[nextIdx]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const prevIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
        items[prevIdx]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        items[items.length - 1]?.focus();
      }
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updatePosition());
      ro.observe(document.documentElement);
      if (anchorRef.current) ro.observe(anchorRef.current);
      if (menuRef.current) ro.observe(menuRef.current);
    }

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      ro?.disconnect();
    };
  }, [open, anchorRef, role, closeOnScroll, onClose, closeAndRestoreFocus, updatePosition]);

  if (!open) return null;

  const sharedProps = {
    ref: menuRef,
    'data-testid': testId,
    'data-align': align,
    'data-placement': pos?.placement ?? 'bottom',
    'aria-label': ariaLabel,
    tabIndex: -1,
    style: {
      position: 'fixed' as const,
      top: pos ? `${pos.top}px` : '-9999px',
      left: pos ? `${pos.left}px` : '-9999px',
      maxHeight: pos ? `${pos.maxHeight}px` : undefined,
      visibility: (pos ? 'visible' : 'hidden') as 'visible' | 'hidden',
    },
    className: cn(
      'z-50 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 text-xs text-[var(--text-primary)] shadow-[var(--shadow-popover)] focus:outline-none',
      className,
    ),
  };

  const content =
    role === 'dialog' ? (
      <div role="dialog" {...sharedProps}>
        {children}
      </div>
    ) : (
      <div role="menu" {...sharedProps}>
        {children}
      </div>
    );

  return createPortal(content, document.body);
}
