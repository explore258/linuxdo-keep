import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { type BookmarkRecord, DEFAULT_FOLDERS } from '@/types';
import { BulkActionBar } from '@/ui/components/BulkActionBar';

const folders = DEFAULT_FOLDERS.map((f) => ({ ...f, createdAt: 1 }));

function makeBookmark(id: string, tags: string[]): BookmarkRecord {
  return {
    id,
    topicId: Number(id.split(':')[0]),
    postNumber: 1,
    url: `https://linux.do/t/topic/${id}`,
    title: `测试帖 ${id}`,
    author: 'tester',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'inbox',
    tags,
    summary: '',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'unread',
    aliveStatus: 'alive',
    hasSnapshot: false,
    snapshotSizeBytes: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

describe('BulkActionBar 中间栏吸底批量操作组件', () => {
  const sampleItems = [makeBookmark('1:1', ['AI工具', '美卡']), makeBookmark('2:1', ['AI工具'])];

  it('普通模式支持移动分类、批量加/移标签、AI 分类、已读/星标、导出 MD 与移入回收站', async () => {
    const user = userEvent.setup();
    const handlers = {
      onMoveFolder: vi.fn().mockResolvedValue(undefined),
      onAddTags: vi.fn().mockResolvedValue(undefined),
      onRemoveTags: vi.fn().mockResolvedValue(undefined),
      onSetReadStatus: vi.fn().mockResolvedValue(undefined),
      onSetStarred: vi.fn().mockResolvedValue(undefined),
      onAiClassify: vi.fn().mockResolvedValue(undefined),
      onExportMarkdown: vi.fn().mockResolvedValue(undefined),
      onSoftDelete: vi.fn().mockResolvedValue(undefined),
      onRestore: vi.fn().mockResolvedValue(undefined),
      onPermanentDelete: vi.fn().mockResolvedValue(undefined),
    };

    render(
      <BulkActionBar
        mode="normal"
        selectedBookmarks={sampleItems}
        folders={folders}
        topTags={['AI工具', '教程']}
        {...handlers}
      />,
    );

    // 1. 移动分类
    await user.click(screen.getByTestId('bulk-move-btn'));
    await user.click(screen.getByTestId('bulk-move-to-tools'));
    expect(handlers.onMoveFolder).toHaveBeenCalledWith('tools');

    // 2. 批量加标签 & 移标签
    await user.click(screen.getByTestId('bulk-tags-btn'));
    await user.type(screen.getByTestId('bulk-add-tag-input'), '专题, 干货{Enter}');
    expect(handlers.onAddTags).toHaveBeenCalledWith(['专题', '干货']);

    await user.click(screen.getByTestId('bulk-tags-tab-remove'));
    const removeChips = screen.getAllByTestId('bulk-remove-tag-chip');
    expect(removeChips).toHaveLength(2);
    await user.click(removeChips[0]!);
    expect(handlers.onRemoveTags).toHaveBeenCalledWith(['AI工具']);

    // 3. 更多面板（已读、加星标、导出 MD）
    await user.click(screen.getByTestId('bulk-more-btn'));
    await user.click(screen.getByTestId('bulk-mark-read-btn'));
    expect(handlers.onSetReadStatus).toHaveBeenCalledWith('read');

    await user.click(screen.getByTestId('bulk-more-btn'));
    await user.click(screen.getByTestId('bulk-star-btn'));
    expect(handlers.onSetStarred).toHaveBeenCalledWith(true);

    await user.click(screen.getByTestId('bulk-more-btn'));
    await user.click(screen.getByTestId('bulk-export-md-btn'));
    expect(handlers.onExportMarkdown).toHaveBeenCalledTimes(1);

    // 4. AI 分类与软删除
    await user.click(screen.getByTestId('bulk-ai-btn'));
    expect(handlers.onAiClassify).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('bulk-delete-btn'));
    expect(handlers.onSoftDelete).toHaveBeenCalledTimes(1);
  });

  it('回收站模式支持恢复所选与带二次确认的批量永久删除', async () => {
    const user = userEvent.setup();
    const onRestore = vi.fn().mockResolvedValue(undefined);
    const onPermanentDelete = vi.fn().mockResolvedValue(undefined);

    render(
      <BulkActionBar
        mode="trash"
        selectedBookmarks={sampleItems}
        folders={folders}
        topTags={[]}
        onMoveFolder={vi.fn()}
        onAddTags={vi.fn()}
        onRemoveTags={vi.fn()}
        onSetReadStatus={vi.fn()}
        onSetStarred={vi.fn()}
        onAiClassify={vi.fn()}
        onExportMarkdown={vi.fn()}
        onSoftDelete={vi.fn()}
        onRestore={onRestore}
        onPermanentDelete={onPermanentDelete}
      />,
    );

    await user.click(screen.getByTestId('bulk-restore-btn'));
    expect(onRestore).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('bulk-perm-delete-btn'));
    expect(screen.getByTestId('bulk-perm-delete-confirm')).toBeVisible();
    expect(onPermanentDelete).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('bulk-confirm-perm-delete-btn'));
    expect(onPermanentDelete).toHaveBeenCalledTimes(1);
  });
});
