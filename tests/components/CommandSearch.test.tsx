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

    const input = screen.getByPlaceholderText(/搜索全库帖子标题/);
    await user.type(input, '图床');

    const item = screen.getByText('Cloudflare R2 免费图床实战');
    await user.click(item);

    expect(onSelectBookmark).toHaveBeenCalledWith(bookmarks[0]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('突破原 50 条截断限制：全库 80 条收藏中第 75 条可通过标题或个人批注精准命中，且支持快捷跳转', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onSelectBookmark = vi.fn();
    const onOpenHelp = vi.fn();
    const onOpenFolderManager = vi.fn();

    const manyBookmarks: BookmarkRecord[] = Array.from({ length: 80 }, (_, idx) => ({
      ...bookmarks[0]!,
      id: `${idx + 100}:1`,
      topicId: idx + 100,
      title: idx === 74 ? '第 75 条老帖子：Caddy 反向代理避坑实录' : `常规收藏帖 #${idx + 1}`,
      summary: idx === 74 ? '老帖子摘要' : '普通摘要',
      note: idx === 74 ? '生产服务器必须加上 tls internal 备忘' : undefined,
      tags: idx === 74 ? ['Caddy'] : ['日常'],
    }));

    render(
      <CommandSearch
        open
        onOpenChange={onOpenChange}
        bookmarks={manyBookmarks}
        folders={folders}
        onSelectBookmark={onSelectBookmark}
        onSelectFolder={vi.fn()}
        onOpenHelp={onOpenHelp}
        onOpenFolderManager={onOpenFolderManager}
        onOpenOptions={vi.fn()}
      />,
    );

    const input = screen.getByPlaceholderText(/搜索全库帖子标题/);
    await user.type(input, 'tls internal');
    const hit = screen.getByText('第 75 条老帖子：Caddy 反向代理避坑实录');
    await user.click(hit);
    expect(onSelectBookmark).toHaveBeenCalledWith(manyBookmarks[74]);

    await user.clear(input);
    await user.type(input, '帮助');
    await user.click(screen.getByText('查看使用帮助与快捷键'));
    expect(onOpenHelp).toHaveBeenCalledTimes(1);
  });

  it('按 Esc 关闭命令面板并将焦点归还到打开前的触发按钮', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <div>
        <button type="button" data-testid="cmd-opener">
          打开命令
        </button>
        <CommandSearch
          open={false}
          onOpenChange={vi.fn()}
          bookmarks={bookmarks}
          folders={folders}
          onSelectBookmark={vi.fn()}
          onSelectFolder={vi.fn()}
          onOpenOptions={vi.fn()}
        />
      </div>,
    );

    const opener = screen.getByTestId('cmd-opener');
    opener.focus();
    expect(document.activeElement).toBe(opener);

    const onOpenChange = vi.fn();
    rerender(
      <div>
        <button type="button" data-testid="cmd-opener">
          打开命令
        </button>
        <CommandSearch
          open
          onOpenChange={onOpenChange}
          bookmarks={bookmarks}
          folders={folders}
          onSelectBookmark={vi.fn()}
          onSelectFolder={vi.fn()}
          onOpenOptions={vi.fn()}
        />
      </div>,
    );

    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);

    rerender(
      <div>
        <button type="button" data-testid="cmd-opener">
          打开命令
        </button>
        <CommandSearch
          open={false}
          onOpenChange={onOpenChange}
          bookmarks={bookmarks}
          folders={folders}
          onSelectBookmark={vi.fn()}
          onSelectFolder={vi.fn()}
          onOpenOptions={vi.fn()}
        />
      </div>,
    );
    expect(document.activeElement).toBe(opener);
  });
});
