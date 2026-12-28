import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { type BookmarkRecord, DEFAULT_FOLDERS } from '@/types';
import { CommandSearch } from '@/ui/components/CommandSearch';

const folders = DEFAULT_FOLDERS.map((f) => ({ ...f, createdAt: 1 }));
const bookmarks: BookmarkRecord[] = [
  {
    id: '1:1',
    topicId: 1,
    postNumber: 1,
    url: 'https://linux.do/t/topic/1',
    title: 'Cloudflare R2 免费图床实战',
    author: 'alice',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: ['Cloudflare', '图床'],
    summary: '个人零成本图床教程',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'unread',
    aliveStatus: 'alive',
    hasSnapshot: true,
    snapshotSizeBytes: 800,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  },
];

describe('CommandSearch 全局命令面板', () => {
  it('支持实时筛选收藏并触发选中回调', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onSelectBookmark = vi.fn();
    const onSelectFolder = vi.fn();
    const onOpenOptions = vi.fn();

    render(
      <CommandSearch
        open
        onOpenChange={onOpenChange}
        bookmarks={bookmarks}
        folders={folders}
        onSelectBookmark={onSelectBookmark}
        onSelectFolder={onSelectFolder}
        onOpenOptions={onOpenOptions}
      />,
    );

    const input = screen.getByPlaceholderText(/搜索帖子标题/);
    await user.type(input, '图床');

    const item = screen.getByText('Cloudflare R2 免费图床实战');
    await user.click(item);

    expect(onSelectBookmark).toHaveBeenCalledWith(bookmarks[0]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
