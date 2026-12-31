// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { buildOutlineTree, type OutlineEntry, ReaderOutline } from '@/ui/components/ReaderOutline';

const SAMPLE_ENTRIES: OutlineEntry[] = [
  { id: 'floor-10:1-md-heading-0', level: 2, text: '环境准备', floorLabel: '主楼' },
  { id: 'floor-10:1-md-heading-1', level: 3, text: 'Docker 安装', floorLabel: '主楼' },
  { id: 'floor-10:1-md-heading-2', level: 3, text: '网络配置', floorLabel: '主楼' },
  { id: 'floor-10:3-md-heading-0', level: 2, text: '环境准备', floorLabel: '#3' },
  { id: 'floor-10:3-md-heading-1', level: 4, text: '进阶调优', floorLabel: '#3' },
];

describe('ReaderOutline', () => {
  it('buildOutlineTree 按实际标题级别嵌套并保留跨级与顺序', () => {
    const tree = buildOutlineTree(SAMPLE_ENTRIES);
    expect(tree).toHaveLength(2);
    expect(tree[0]?.id).toBe('floor-10:1-md-heading-0');
    expect(tree[0]?.children.map((c) => c.text)).toEqual(['Docker 安装', '网络配置']);
    expect(tree[1]?.id).toBe('floor-10:3-md-heading-0');
    expect(tree[1]?.children).toHaveLength(1);
    expect(tree[1]?.children[0]?.text).toBe('进阶调优');
  });

  it('停靠模式下支持单分支折叠/展开、全部折叠/展开、楼层标识和精确定位跳转', () => {
    const onJump = vi.fn();
    const onScrollTop = vi.fn();
    const onClose = vi.fn();

    render(
      <ReaderOutline
        open
        mode="docked"
        entries={SAMPLE_ENTRIES}
        activeId="floor-10:1-md-heading-1"
        onJump={onJump}
        onScrollTop={onScrollTop}
        onClose={onClose}
      />,
    );

    const panel = screen.getByTestId('reader-toc-panel');
    expect(panel.getAttribute('data-outline-mode')).toBe('docked');
    expect(panel.tagName).toBe('DIV');
    expect(screen.getByText('Docker 安装')).toBeTruthy();

    // 折叠第一个 H2 分支
    fireEvent.click(screen.getByTestId('outline-toggle-floor-10:1-md-heading-0'));
    expect(screen.queryByText('Docker 安装')).toBeNull();
    expect(screen.getByText('进阶调优')).toBeTruthy();

    // 全部折叠与全部展开
    fireEvent.click(screen.getByTestId('outline-toggle-all-btn'));
    expect(screen.queryByText('进阶调优')).toBeNull();
    fireEvent.click(screen.getByTestId('outline-toggle-all-btn'));
    expect(screen.getByText('Docker 安装')).toBeTruthy();
    expect(screen.getByText('进阶调优')).toBeTruthy();

    // 重名标题分别指向主楼与 #3，且停靠模式点击跳转不自动关闭大纲
    const items = screen.getAllByTestId('outline-item-btn');
    const floor3Heading = items.find(
      (btn) => btn.getAttribute('data-heading-id') === 'floor-10:3-md-heading-0',
    );
    expect(floor3Heading).toBeTruthy();
    expect(floor3Heading?.textContent).toContain('#3');
    fireEvent.click(floor3Heading!);
    expect(onJump).toHaveBeenCalledWith('floor-10:3-md-heading-0');
    expect(onClose).not.toHaveBeenCalled();

    // 回到文首
    fireEvent.click(screen.getByTestId('outline-scroll-top-btn'));
    expect(onScrollTop).toHaveBeenCalledTimes(1);
  });

  it('覆盖抽屉模式点击条目后自动收起，按 Esc 关闭并将焦点归还触发器', () => {
    const onJump = vi.fn();
    const onClose = vi.fn();
    const triggerRef = createRef<HTMLButtonElement>();

    const { rerender } = render(
      <div>
        <button ref={triggerRef} type="button">
          大纲按钮
        </button>
        <ReaderOutline
          open
          mode="overlay"
          entries={SAMPLE_ENTRIES}
          activeId={null}
          triggerRef={triggerRef}
          onJump={onJump}
          onScrollTop={vi.fn()}
          onClose={onClose}
        />
      </div>,
    );

    const panel = screen.getByTestId('reader-toc-panel');
    expect(panel.getAttribute('data-outline-mode')).toBe('overlay');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(triggerRef.current);

    onClose.mockClear();
    rerender(
      <div>
        <button ref={triggerRef} type="button">
          大纲按钮
        </button>
        <ReaderOutline
          open
          mode="overlay"
          entries={SAMPLE_ENTRIES}
          activeId={null}
          triggerRef={triggerRef}
          onJump={onJump}
          onScrollTop={vi.fn()}
          onClose={onClose}
        />
      </div>,
    );

    const firstItem = screen.getAllByTestId('outline-item-btn')[0]!;
    fireEvent.click(firstItem);
    expect(onJump).toHaveBeenCalledWith('floor-10:1-md-heading-0');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
