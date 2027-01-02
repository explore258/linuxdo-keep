import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { vaultDb } from '@/core/db';
import { compressText } from '@/core/db/compression';
import { getSearchHistory } from '@/core/search/history';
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

  afterEach(async () => {
    await vaultDb.snapshots.clear();
    localStorage.clear();
  });

  it('支持高级查询语法、命中位置微标、高亮标题与摘录，并记录搜索历史', async () => {
    const user = userEvent.setup();
    const onSelectBookmark = vi.fn();
    const onOpenChange = vi.fn();

    const richBookmarks: BookmarkRecord[] = [
      {
        ...bookmarks[0]!,
        id: '10:1',
        topicId: 10,
        title: 'Cloudflare R2 免费图床实战',
        author: 'alice_dev',
        tags: ['Cloudflare', '图床'],
        starred: true,
        note: '上线前记得修改反代端口 8443',
        extractedLinks: [{ label: '源码仓库', url: 'https://github.com/explore258/linuxdo-keep' }],
      },
      {
        ...bookmarks[0]!,
        id: '20:1',
        topicId: 20,
        title: 'PostgreSQL 联合索引避坑指南',
        author: 'bob_dba',
        tags: ['数据库'],
        starred: false,
        readStatus: 'read',
        summary: '并发建索引实录',
        note: undefined,
      },
    ];

    const { container } = render(
      <CommandSearch
        open
        onOpenChange={onOpenChange}
        bookmarks={richBookmarks}
        folders={folders}
        onSelectBookmark={onSelectBookmark}
        onSelectFolder={vi.fn()}
        onOpenOptions={vi.fn()}
      />,
    );

    const input = screen.getByPlaceholderText(/搜索全库帖子标题/);

    // 1. 纯操作符筛选：is:starred has:note
    await user.type(input, 'is:starred has:note');
    expect(screen.getByText('Cloudflare R2 免费图床实战')).toBeInTheDocument();
    expect(screen.queryByText('PostgreSQL 联合索引避坑指南')).not.toBeInTheDocument();
    expect(screen.getByTestId('command-search-match-badge')).toHaveTextContent('筛选');

    // 2. 批注命中：展示「批注」微标、保留「批注：…」前缀并高亮关键词
    await user.clear(input);
    await user.type(input, '8443');
    expect(screen.getByTestId('command-search-match-badge')).toHaveTextContent('批注');
    const noteSnippet = screen.getByTestId('command-search-snippet');
    expect(noteSnippet).toHaveTextContent('批注：上线前记得修改反代端口 8443');
    expect(container.querySelector('mark.dokeep-search-mark')?.textContent).toBe('8443');

    // 3. 链接命中：展示「链接」微标与高亮 URL 摘录
    await user.clear(input);
    await user.type(input, 'explore258');
    expect(screen.getByTestId('command-search-match-badge')).toHaveTextContent('链接');
    expect(screen.getByTestId('command-search-snippet')).toHaveTextContent(
      'https://github.com/explore258/linuxdo-keep',
    );

    // 4. 选中后记入最近搜索历史
    await user.click(screen.getByText('Cloudflare R2 免费图床实战'));
    expect(onSelectBookmark).toHaveBeenCalledWith(richBookmarks[0]);
    expect(getSearchHistory()[0]).toBe('explore258');
  });

  it('支持顶部「搜正文」按钮一键切换并实时检索离线正文快照，in:body 也能自动激活正文搜索', async () => {
    const user = userEvent.setup();
    const snapshotText =
      '这是隐藏在离线正文快照里的核心内容：PostgreSQL 使用 EXPLAIN ANALYZE 排查覆盖索引命中率。';

    await vaultDb.snapshots.put({
      bookmarkId: '1:1',
      format: 'md-gzip',
      compressed: await compressText(snapshotText),
      rawCharCount: snapshotText.length,
      capturedAt: Date.now(),
    });

    render(
      <CommandSearch
        open
        onOpenChange={vi.fn()}
        bookmarks={bookmarks}
        folders={folders}
        onSelectBookmark={vi.fn()}
        onSelectFolder={vi.fn()}
        onOpenOptions={vi.fn()}
      />,
    );

    const toggleBtn = screen.getByTestId('command-search-fulltext-toggle');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');

    const input = screen.getByPlaceholderText(/搜索全库帖子标题/);
    await user.type(input, '覆盖索引命中率');

    // 未开启「搜正文」时不命中正文快照
    expect(screen.queryByText('Cloudflare R2 免费图床实战')).not.toBeInTheDocument();

    // 开启「搜正文」后实时解压快照并命中，展示「正文」微标与高亮摘录
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => {
      expect(screen.getByText('Cloudflare R2 免费图床实战')).toBeInTheDocument();
    });
    expect(screen.getByTestId('command-search-match-badge')).toHaveTextContent('正文');
    expect(screen.getByTestId('command-search-snippet')).toHaveTextContent('覆盖索引命中率');

    // 关闭手动开关后，输入 in:body 自动启用全文检索
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');

    await user.clear(input);
    await user.type(input, 'in:body 覆盖索引命中率');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(screen.getByText('Cloudflare R2 免费图床实战')).toBeInTheDocument();
    });
    expect(screen.getByTestId('command-search-match-badge')).toHaveTextContent('正文');
  });
});
