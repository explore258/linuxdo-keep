import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord } from '@/types';
import { TagManagerPanel } from '@/ui/components/TagManagerPanel';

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
    folderId: 'guides',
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

describe('TagManagerPanel 标签管理面板', () => {
  const sampleBookmarks = [
    makeBookmark('1:1', ['Telegram', 'AI']),
    makeBookmark('2:1', ['Telegram', '一次性标签']),
    makeBookmark('3:1', ['AI', '孤立标签']),
  ];

  it('展示标签统计、重命名（含同名合并提示）、合并与低频一键清理', async () => {
    const user = userEvent.setup();
    const onRenameOrMerge = vi.fn().mockResolvedValue(undefined);
    const onDeleteTags = vi.fn().mockResolvedValue(undefined);

    render(
      <TagManagerPanel
        bookmarks={sampleBookmarks}
        onRenameOrMerge={onRenameOrMerge}
        onDeleteTags={onDeleteTags}
      />,
    );

    expect(screen.getAllByTestId('tag-manager-row')).toHaveLength(4);

    // 1. 重命名并输入已有标签名，触发自动合并提示
    await user.click(screen.getByLabelText('重命名 一次性标签'));
    const renameInput = screen.getByLabelText('重命名标签 一次性标签');
    await user.clear(renameInput);
    await user.type(renameInput, 'Telegram{Enter}');
    expect(onRenameOrMerge).toHaveBeenCalledWith('一次性标签', 'Telegram');

    // 2. 选择目标合并
    await user.click(screen.getByLabelText('合并 孤立标签'));
    await user.selectOptions(screen.getByLabelText('选择将 孤立标签 合并到的目标标签'), 'AI');
    await user.click(screen.getByRole('button', { name: '确认合并' }));
    expect(onRenameOrMerge).toHaveBeenCalledWith('孤立标签', 'AI');

    // 3. 仅看低频筛选 & 一键清理低频标签（需内联二次确认）
    await user.click(screen.getByRole('button', { name: /仅看低频/ }));
    expect(screen.getAllByTestId('tag-manager-row')).toHaveLength(2);

    await user.click(screen.getByTestId('cleanup-low-freq-tags-btn'));
    expect(screen.getByTestId('cleanup-low-freq-confirm')).toBeVisible();
    await user.click(screen.getByTestId('confirm-cleanup-low-freq-btn'));
    expect(onDeleteTags).toHaveBeenCalledWith(['孤立标签', '一次性标签']);
  });
});
