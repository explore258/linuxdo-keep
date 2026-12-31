import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AnchoredMenu, computeAnchoredPosition } from '@/ui/components/ui/AnchoredMenu';

describe('computeAnchoredPosition 锚定几何计算', () => {
  it('start 对齐触发器左下角，end 对齐右下角，间距 8px', () => {
    const trigger = { top: 14, bottom: 46, left: 240, right: 360, width: 120, height: 32 };

    const startPos = computeAnchoredPosition({
      trigger,
      menuWidth: 220,
      menuHeight: 180,
      viewportWidth: 1366,
      viewportHeight: 768,
      align: 'start',
    });
    expect(startPos).toEqual({
      top: 54,
      left: 240,
      maxHeight: 706,
      placement: 'bottom',
    });

    const endPos = computeAnchoredPosition({
      trigger: { top: 14, bottom: 46, left: 1300, right: 1332, width: 32, height: 32 },
      menuWidth: 220,
      menuHeight: 180,
      viewportWidth: 1366,
      viewportHeight: 768,
      align: 'end',
    });
    expect(endPos).toEqual({
      top: 54,
      left: 1112,
      maxHeight: 706,
      placement: 'bottom',
    });
  });

  it('受右边缘或左边缘限制时水平平移，不裁切出屏', () => {
    const nearRight = computeAnchoredPosition({
      trigger: { top: 16, bottom: 48, left: 950, right: 1010, width: 60, height: 32 },
      menuWidth: 240,
      menuHeight: 160,
      viewportWidth: 1024,
      viewportHeight: 768,
      align: 'start',
    });
    expect(nearRight.left).toBe(1024 - 8 - 240);

    const nearLeft = computeAnchoredPosition({
      trigger: { top: 16, bottom: 48, left: 20, right: 52, width: 32, height: 32 },
      menuWidth: 220,
      menuHeight: 160,
      viewportWidth: 1024,
      viewportHeight: 768,
      align: 'end',
    });
    expect(nearLeft.left).toBe(8);
  });

  it('底部空间不足且上方空间更充裕时自动向上翻转', () => {
    const flipped = computeAnchoredPosition({
      trigger: { top: 700, bottom: 732, left: 300, right: 420, width: 120, height: 32 },
      menuWidth: 220,
      menuHeight: 200,
      viewportWidth: 1366,
      viewportHeight: 768,
      align: 'start',
    });
    expect(flipped.placement).toBe('top');
    expect(flipped.top).toBe(700 - 8 - 200);
    expect(flipped.maxHeight).toBe(684);
  });
});

function MenuHarness({ align = 'start' }: { align?: 'start' | 'end' }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('b');
  const btnRef = useRef<HTMLButtonElement>(null);

  return (
    <div>
      <button
        ref={btnRef}
        type="button"
        data-testid="menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        打开菜单
      </button>
      <button type="button" data-testid="outside-btn">
        外部按钮
      </button>
      <AnchoredMenu
        open={open}
        anchorRef={btnRef}
        align={align}
        testId="anchored-menu"
        ariaLabel="测试菜单"
        onClose={() => setOpen(false)}
      >
        <button
          type="button"
          role="menuitemradio"
          aria-checked={selected === 'a'}
          onClick={() => {
            setSelected('a');
            setOpen(false);
          }}
        >
          选项 A
        </button>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={selected === 'b'}
          onClick={() => {
            setSelected('b');
            setOpen(false);
          }}
        >
          选项 B
        </button>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={selected === 'c'}
          onClick={() => {
            setSelected('c');
            setOpen(false);
          }}
        >
          选项 C
        </button>
      </AnchoredMenu>
    </div>
  );
}

describe('AnchoredMenu 键盘导航、焦点归还与外部交互', () => {
  it('打开后聚焦当前选中项，支持方向键/Home/End 循环，Esc 关闭且归还焦点并不冒泡到外层', async () => {
    const user = userEvent.setup();
    const outerEscape = vi.fn();
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') outerEscape();
    };
    window.addEventListener('keydown', onWindowKey);

    try {
      render(<MenuHarness />);

      const trigger = screen.getByTestId('menu-trigger');
      await user.click(trigger);

      const menu = screen.getByTestId('anchored-menu');
      expect(menu).toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '选项 B' }));

      await user.keyboard('{ArrowDown}');
      expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '选项 C' }));

      await user.keyboard('{ArrowDown}');
      expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '选项 A' }));

      await user.keyboard('{End}');
      expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '选项 C' }));

      await user.keyboard('{Home}');
      expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '选项 A' }));

      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('anchored-menu')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
      expect(outerEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('中文输入法组合态不误关菜单，点击外部关闭菜单，外部滚动关闭而菜单内部滚动不关闭', async () => {
    const user = userEvent.setup();
    render(<MenuHarness align="end" />);

    await user.click(screen.getByTestId('menu-trigger'));
    const menu = screen.getByTestId('anchored-menu');
    expect(menu).toHaveAttribute('data-align', 'end');

    // 模拟 IME 组合输入中的 Escape，不应关闭菜单
    const composingEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEsc, 'isComposing', { value: true });
    window.dispatchEvent(composingEsc);
    expect(screen.getByTestId('anchored-menu')).toBeInTheDocument();

    // 菜单自身滚动不关闭
    fireEvent.scroll(menu);
    expect(screen.getByTestId('anchored-menu')).toBeInTheDocument();

    // 外部页面滚动自动关闭
    fireEvent.scroll(document.body);
    expect(screen.queryByTestId('anchored-menu')).not.toBeInTheDocument();

    // 再次打开后点击外部区域关闭
    await user.click(screen.getByTestId('menu-trigger'));
    expect(screen.getByTestId('anchored-menu')).toBeInTheDocument();
    await user.click(screen.getByTestId('outside-btn'));
    expect(screen.queryByTestId('anchored-menu')).not.toBeInTheDocument();
  });
});
