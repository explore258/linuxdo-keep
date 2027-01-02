import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord } from '@/types';
import { SnapshotViewer } from '@/ui/components/SnapshotViewer';
import { resetBackNavigationStateForTest } from '@/ui/lib/back-navigation';

vi.mock('@/core/db/repository', () => ({
  getSnapshotContent: vi.fn().mockResolvedValue({
    markdown: '# 标题\n\n这是离线正文内容，用于快照抽屉测试。',
    capturedAt: Date.now(),
  }),
  getSnapshotMarkdown: vi.fn().mockResolvedValue('# 标题\n\n这是离线正文内容，用于快照抽屉测试。'),
}));

vi.mock('@/core/messaging/protocol', () => ({
  sendMessage: vi.fn().mockResolvedValue({ ok: true }),
}));

const sampleBookmark: BookmarkRecord = {
  id: '9001:1',
  topicId: 9001,
  postNumber: 1,
  url: 'https://linux.do/t/topic/9001',
  title: '抄作业级干货！AI、美卡、智慧上网、全套海外数字基建指北完整指南',
  author: 'tester',
  discourseCategory: '开发调优',
  discourseTags: ['AI工具'],
  folderId: 'guides',
  tags: ['AI工具'],
  summary: '一份全套指南',
  contentType: 'guide',
  timeliness: 'evergreen',
  extractedLinks: [],
  aiStatus: 'done',
  readStatus: 'unread',
  aliveStatus: 'alive',
  hasSnapshot: true,
  snapshotSizeBytes: 3174,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

describe('SnapshotViewer 侧边栏快照阅读器', () => {
  afterEach(() => {
    resetBackNavigationStateForTest();
  });

  it('双行顶栏清晰展示完整标题、快照元信息与操作按钮，并支持直接移入回收站', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    const onClose = vi.fn();

    render(<SnapshotViewer bookmark={sampleBookmark} onDelete={onDelete} onClose={onClose} />);

    await waitFor(() => {
      expect(screen.getByText(/这是离线正文内容/)).toBeInTheDocument();
    });

    expect(screen.getByText(sampleBookmark.title)).toBeInTheDocument();
    expect(screen.getByText('离线快照')).toBeInTheDocument();
    expect(screen.getByText('3.1 KB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /大屏读/ })).toBeInTheDocument();

    await user.click(screen.getByLabelText('移入回收站'));
    expect(onDelete).toHaveBeenCalledWith('9001:1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('传入同帖多个楼层 groupItems 时渲染楼层导航条并纵向连读各楼层正文', async () => {
    const floor14: BookmarkRecord = {
      ...sampleBookmark,
      id: '9001:14',
      postNumber: 14,
      author: 'helper',
      url: 'https://linux.do/t/topic/9001/14',
    };

    render(
      <SnapshotViewer
        bookmark={sampleBookmark}
        groupItems={[floor14, sampleBookmark]}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('snapshot-viewer-floor-section')).toHaveLength(2);
    });
    expect(screen.getByText(/离线快照 · 2楼/)).toBeInTheDocument();
    expect(screen.getByTestId('snapshot-viewer-floor-nav')).toHaveTextContent('主楼');
    expect(screen.getByTestId('snapshot-viewer-floor-nav')).toHaveTextContent('#14');
  });

  it('传入 readerPrefs 时在侧栏快照应用共享主题类与排版 CSS 变量并渲染 dokeep-prose-compact', async () => {
    render(
      <SnapshotViewer
        bookmark={sampleBookmark}
        readerPrefs={{
          fontFamily: 'serif',
          fontSize: 21,
          lineHeight: 2,
          paragraphGap: 19,
          paragraphIndent: 'long',
          contentWidth: 820,
          readingTheme: 'paper',
          expandAiSummary: true,
          autoShowOutline: true,
          rememberReadingPosition: true,
        }}
        effectiveTheme="paper"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/这是离线正文内容/)).toBeInTheDocument();
    });

    const viewer = screen.getByTestId('snapshot-viewer');
    expect(viewer).toHaveAttribute('data-reader-theme', 'paper');
    expect(viewer).toHaveAttribute('data-reader-indent', 'long');
    expect(viewer.className).toContain('dokeep-reader-theme-paper');
    const prose = viewer.querySelector('.dokeep-prose-compact');
    expect(prose).not.toBeNull();
    const scroller = prose?.closest('[style]') as HTMLElement | null;
    expect(scroller?.style.getPropertyValue('--reader-font-size')).toBe('21px');
    expect(scroller?.style.getPropertyValue('--reader-line-height')).toBe('2');
    expect(scroller?.style.getPropertyValue('--reader-para-gap')).toBe('19px');
    expect(scroller?.style.getPropertyValue('--reader-font-family')).toContain('serif');
  });

  it('在顶栏正下方渲染极简阅读进度条，随滚动平滑更新并在切换帖子时重置为 0', async () => {
    const secondBookmark: BookmarkRecord = {
      ...sampleBookmark,
      id: '9002:1',
      topicId: 9002,
      title: '第二篇帖子标题',
    };

    const { rerender } = render(<SnapshotViewer bookmark={sampleBookmark} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/这是离线正文内容/)).toBeInTheDocument();
    });

    const header = screen.getByTestId('snapshot-viewer-header');
    const progressBar = screen.getByTestId('snapshot-viewer-progress-bar');
    // 紧贴 header 正下方，复用 dokeep-reader-progress 类
    expect(header.nextElementSibling).toContainElement(progressBar);
    expect(progressBar.className).toContain('dokeep-reader-progress');
    expect(progressBar.style.transform).toBe('scaleX(0)');

    // 滚动内容容器更新进度
    const scroller = header.nextElementSibling?.nextElementSibling as HTMLDivElement;
    expect(scroller).toBeTruthy();
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      value: 400,
      writable: true,
      configurable: true,
    });

    fireEvent.scroll(scroller);
    expect(progressBar.style.transform).toBe('scaleX(0.5)');

    scroller.scrollTop = 800;
    fireEvent.scroll(scroller);
    expect(progressBar.style.transform).toBe('scaleX(1)');

    // 切换帖子后进度条立即重置为 0
    rerender(<SnapshotViewer bookmark={secondBookmark} onClose={vi.fn()} />);
    expect(progressBar.style.transform).toBe('scaleX(0)');
    await waitFor(() => {
      expect(screen.getByText('第二篇帖子标题')).toBeInTheDocument();
      expect(screen.getByText(/这是离线正文内容/)).toBeInTheDocument();
    });
  });

  it('支持鼠标后退侧键分层返回：先关闭更新弹窗，无子弹窗时退回列表且不连退两层', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const floor14: BookmarkRecord = {
      ...sampleBookmark,
      id: '9001:14',
      postNumber: 14,
      author: 'helper',
      url: 'https://linux.do/t/topic/9001/14',
    };

    render(
      <SnapshotViewer
        bookmark={sampleBookmark}
        groupItems={[sampleBookmark, floor14]}
        onClose={onClose}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('snapshot-viewer-floor-section')).toHaveLength(2);
    });

    // 打开更新弹窗（优先层级 1）
    await user.click(screen.getByLabelText('更新 主楼 快照'));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    // 按一次鼠标后退侧键：仅关闭更新弹窗，绝不退出阅读器
    act(() => {
      window.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();

    // 同一次点击若伴生 popstate，防重入保护确保不连退到列表
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // 无子弹窗时再按一次鼠标后退侧键：调用 onClose 退回列表
    act(() => {
      window.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
