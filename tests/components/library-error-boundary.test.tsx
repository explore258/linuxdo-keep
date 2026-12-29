import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LibraryErrorBoundary } from '@/ui/components/LibraryErrorBoundary';

vi.mock('@/ui/hooks/useNativeProgress', () => ({
  useNativeProgress: () => ({
    running: false,
    mode: 'full',
    phase: 'done',
    message: '全量导入核对完成，新增 473 篇',
    pagesFetched: 24,
    importedCount: 473,
  }),
}));
let broken = true;
function Page() {
  if (broken) throw new Error('模拟列表渲染异常');
  return <div>收藏库已打开</div>;
}
it('列表渲染异常仍显示导入结果，可仅重试界面', () => {
  broken = true;
  const output = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    render(
      <LibraryErrorBoundary>
        <Page />
      </LibraryErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('全量导入核对完成，新增 473 篇');
    expect(screen.getByRole('link')).toHaveAttribute('href', 'options.html#import');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: '重试显示' }));
    expect(screen.getByText('收藏库已打开')).toBeVisible();
  } finally {
    output.mockRestore();
  }
});
