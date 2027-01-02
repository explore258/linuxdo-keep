import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord } from '@/types';
import { SnapshotViewer } from '@/ui/components/SnapshotViewer';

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
});
