import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { type BookmarkRecord, DEFAULT_FOLDERS } from '@/types';
import { AiReviewTable } from '@/ui/components/AiReviewTable';

const folders = DEFAULT_FOLDERS.map((f) => ({ ...f, createdAt: 1 }));

const reviewItem: BookmarkRecord = {
  id: '900:1',
  topicId: 900,
  postNumber: 1,
  url: 'https://linux.do/t/topic/900',
  title: '迷你主机水冷静音改造实录',
  author: 'maker',
  discourseCategory: '硬件',
  discourseTags: [],
  folderId: 'inbox',
  tags: [],
  summary: '',
  contentType: 'other',
  timeliness: 'evergreen',
  extractedLinks: [],
  aiStatus: 'review',
  aiSuggestion: {
    folderName: '硬件折腾',
    isNewFolder: true,
    tags: ['NAS', '散热'],
    summary: '分享迷你主机改水冷散热的实测数据。',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    confidence: 0.62,
    estimatedTokens: 420,
  },
  readStatus: 'unread',
  aliveStatus: 'alive',
  hasSnapshot: true,
  snapshotSizeBytes: 1024,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

describe('AiReviewTable 批量审核组件', () => {
  it('展示建议新建分类徽标，支持改选已有分类后单条采纳', async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn().mockResolvedValue(undefined);
    const onDismiss = vi.fn().mockResolvedValue(undefined);

    render(
      <AiReviewTable
        items={[reviewItem]}
        folders={folders}
        onApprove={onApprove}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByText('建议新建：硬件折腾')).toBeInTheDocument();
    expect(screen.getByText('置信度 62%')).toBeInTheDocument();

    const select = screen.getByLabelText('选择 迷你主机水冷静音改造实录 的目标分类');
    await user.selectOptions(select, 'guides');
    await user.click(screen.getByRole('button', { name: '采纳' }));

    expect(onApprove).toHaveBeenCalledWith(reviewItem, {
      allowCreateFolder: false,
      overrideFolderId: 'guides',
    });
  });
});
