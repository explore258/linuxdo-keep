// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type BookmarkRecord, DEFAULT_FOLDERS } from '@/types';
import { createInitialReviewDraft, ReviewWorkspace } from '@/ui/components/ReviewWorkspace';

const folders = DEFAULT_FOLDERS.map((f) => ({ ...f, createdAt: 1 }));

const sampleBookmark: BookmarkRecord = {
  id: '704:1',
  topicId: 704,
  postNumber: 1,
  url: 'https://linux.do/t/topic/704/1',
  title: '旅行随笔与日常记录',
  author: 'traveler',
  discourseCategory: '搞七捻三',
  discourseTags: ['life'],
  folderId: 'inbox',
  tags: ['旧标签', '保留标签'],
  summary: '原始摘要文本',
  note: '我的人工批注',
  contentType: 'other',
  timeliness: 'evergreen',
  extractedLinks: [],
  aiStatus: 'review',
  aiSuggestion: {
    folderName: '随笔故事',
    isNewFolder: true,
    tags: ['保留标签', '旅行'],
    summary: 'AI 建议的新摘要内容',
    contentType: 'discussion',
    timeliness: 'evergreen',
    extractedLinks: [{ label: '攻略链接', url: 'https://example.com/guide' }],
    confidence: 0.64,
    estimatedTokens: 310,
  },
  readStatus: 'unread',
  aliveStatus: 'alive',
  hasSnapshot: true,
  snapshotSizeBytes: 512,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

describe('ReviewWorkspace 三栏审核对照组件', () => {
  it('展示当前/建议三列对照、新建目录预告、标签新增/移除文字标明，并支持改后采纳与仅剩 1 条跳过提示', async () => {
    const onUpdateDraft = vi.fn();
    const onApprove = vi.fn().mockResolvedValue(undefined);
    const onSkip = vi.fn();
    const onDismiss = vi.fn().mockResolvedValue(undefined);

    const draft = createInitialReviewDraft(sampleBookmark, folders);

    const { rerender } = render(
      <ReviewWorkspace
        bookmark={sampleBookmark}
        folders={folders}
        snapshotMarkdown={'## 离线正文\n\n这是本楼离线正文预览。'}
        snapshotLoading={false}
        hideImages={false}
        queueCount={1}
        hasActiveFilter={false}
        busy={false}
        draft={draft}
        sessionSummary={null}
        hasReturnView
        pendingDirtyAction={null}
        onUpdateDraft={onUpdateDraft}
        onDiscardDraft={vi.fn()}
        onApprove={onApprove}
        onSkip={onSkip}
        onDismiss={onDismiss}
        onClearFilter={vi.fn()}
        onViewBatchBookmarks={vi.fn()}
        onReturnToReading={vi.fn()}
        onOpenRecovery={vi.fn()}
        onResolvePendingDirty={vi.fn().mockResolvedValue(undefined)}
        onOpenOriginal={vi.fn()}
      />,
    );

    expect(screen.getByTestId('review-diff-table')).toBeTruthy();
    expect(screen.getByTestId('review-will-create-badge').textContent).toContain('随笔故事');
    expect(screen.getByText('移除')).toBeTruthy();
    expect(screen.getByText('新增')).toBeTruthy();
    expect(screen.getByText('这是本楼离线正文预览。')).toBeTruthy();
    expect(screen.getByText(/未读（审核浏览不会自动标已读）/)).toBeTruthy();

    // 仅剩 1 条时跳过提示不循环提交
    fireEvent.click(screen.getByTestId('review-skip-btn'));
    expect(onSkip).not.toHaveBeenCalled();
    expect(screen.getByTestId('review-skip-hint').textContent).toContain('仅剩 1 条');

    // 修改目标分类并编辑摘要后，草稿标记 dirty 且按钮变为「改后采纳」
    fireEvent.change(screen.getByTestId('review-folder-select'), {
      target: { value: 'guides' },
    });
    expect(onUpdateDraft).toHaveBeenCalledTimes(1);
    const updatedDraft = onUpdateDraft.mock.calls[0]![1];
    expect(updatedDraft.overrideFolderId).toBe('guides');
    expect(updatedDraft.dirty).toBe(true);

    rerender(
      <ReviewWorkspace
        bookmark={sampleBookmark}
        folders={folders}
        snapshotMarkdown={'## 离线正文\n\n这是本楼离线正文预览。'}
        snapshotLoading={false}
        hideImages={false}
        queueCount={2}
        hasActiveFilter={false}
        busy={false}
        draft={updatedDraft}
        sessionSummary={null}
        hasReturnView
        pendingDirtyAction={null}
        onUpdateDraft={onUpdateDraft}
        onDiscardDraft={vi.fn()}
        onApprove={onApprove}
        onSkip={onSkip}
        onDismiss={onDismiss}
        onClearFilter={vi.fn()}
        onViewBatchBookmarks={vi.fn()}
        onReturnToReading={vi.fn()}
        onOpenRecovery={vi.fn()}
        onResolvePendingDirty={vi.fn().mockResolvedValue(undefined)}
        onOpenOriginal={vi.fn()}
      />,
    );

    expect(screen.getByTestId('review-approve-btn').textContent).toContain('改后采纳');
    expect(screen.queryByTestId('review-will-create-badge')).toBeNull();
    fireEvent.click(screen.getByTestId('review-approve-btn'));
    expect(onApprove).toHaveBeenCalledWith(sampleBookmark, updatedDraft);

    // 忽略需二次确认且保留收藏提示
    fireEvent.click(screen.getByTestId('review-dismiss-btn'));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('review-dismiss-confirm-btn'));
    expect(onDismiss).toHaveBeenCalledWith(sampleBookmark);
  });

  it('空筛选提供清除筛选按钮，队列清空展示本批结果摘要与返回入口', () => {
    const onClearFilter = vi.fn();
    const onViewBatch = vi.fn();
    const onReturn = vi.fn();

    const { rerender } = render(
      <ReviewWorkspace
        bookmark={null}
        folders={folders}
        snapshotMarkdown=""
        snapshotLoading={false}
        hideImages={false}
        queueCount={0}
        hasActiveFilter
        busy={false}
        draft={undefined}
        sessionSummary={null}
        hasReturnView
        pendingDirtyAction={null}
        onUpdateDraft={vi.fn()}
        onDiscardDraft={vi.fn()}
        onApprove={vi.fn().mockResolvedValue(undefined)}
        onSkip={vi.fn()}
        onDismiss={vi.fn().mockResolvedValue(undefined)}
        onClearFilter={onClearFilter}
        onViewBatchBookmarks={onViewBatch}
        onReturnToReading={onReturn}
        onOpenRecovery={vi.fn()}
        onResolvePendingDirty={vi.fn().mockResolvedValue(undefined)}
        onOpenOriginal={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('review-clear-filter-btn'));
    expect(onClearFilter).toHaveBeenCalledTimes(1);

    rerender(
      <ReviewWorkspace
        bookmark={null}
        folders={folders}
        snapshotMarkdown=""
        snapshotLoading={false}
        hideImages={false}
        queueCount={0}
        hasActiveFilter={false}
        busy={false}
        draft={undefined}
        sessionSummary={{ appliedCount: 5, skippedCount: 1, createdFolders: ['随笔故事'] }}
        hasReturnView
        pendingDirtyAction={null}
        onUpdateDraft={vi.fn()}
        onDiscardDraft={vi.fn()}
        onApprove={vi.fn().mockResolvedValue(undefined)}
        onSkip={vi.fn()}
        onDismiss={vi.fn().mockResolvedValue(undefined)}
        onClearFilter={onClearFilter}
        onViewBatchBookmarks={onViewBatch}
        onReturnToReading={onReturn}
        onOpenRecovery={vi.fn()}
        onResolvePendingDirty={vi.fn().mockResolvedValue(undefined)}
        onOpenOriginal={vi.fn()}
      />,
    );

    expect(screen.getByTestId('review-workspace-complete').textContent).toContain('随笔故事');
    fireEvent.click(screen.getByTestId('review-view-batch-btn'));
    expect(onViewBatch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('review-complete-return-btn'));
    expect(onReturn).toHaveBeenCalledTimes(1);
  });
});
