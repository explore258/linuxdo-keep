import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord, FolderRecord } from '@/types';
import { HighlightText } from '@/ui/components/HighlightText';
import { appendSearchToken, SearchAssistBar } from '@/ui/components/SearchAssistBar';
import { VirtualBookmarkList } from '@/ui/components/VirtualBookmarkList';
import { groupBookmarksByTopic } from '@/ui/lib/topic-grouping';

describe('HighlightText 纯 React 安全高亮组件', () => {
  it('大小写不敏感包裹 <mark class="dokeep-search-mark"> 且安全转义正则/HTML 特殊字符', () => {
    const { container } = render(
      <HighlightText
        text="学习 C++ 与 <script>alert(1)</script> Cloudflare R2 教程"
        terms={['c++', '<script>', 'cloudflare r2', 'cloudflare']}
      />,
    );

    // 零 dangerouslySetInnerHTML，不产生真实 script 标签
    expect(container.querySelector('script')).toBeNull();

    const marks = Array.from(container.querySelectorAll('mark.dokeep-search-mark')).map(
      (el) => el.textContent,
    );
    expect(marks).toEqual(['C++', '<script>', 'Cloudflare R2']);
  });
});

describe('SearchAssistBar 搜索辅助条与 appendSearchToken', () => {
  it('appendSearchToken 正确追加、切换常用筛选芯片与前缀引导符', () => {
    expect(appendSearchToken('', 'is:starred')).toBe('is:starred');
    expect(appendSearchToken('图床', 'has:note')).toBe('图床 has:note');
    expect(appendSearchToken('图床 has:note', 'has:note')).toBe('图床');
    expect(appendSearchToken('图床', '#')).toBe('图床 #');
    expect(appendSearchToken('图床 #', '#')).toBe('图床 #');
    expect(appendSearchToken('', '@')).toBe('@');
  });

  it('渲染全部 7 个常用筛选芯片与最近搜索历史，支持插入、回填、单条删除与清空', async () => {
    const user = userEvent.setup();
    const onInsertToken = vi.fn();
    const onSelectHistory = vi.fn();
    const onRemoveHistory = vi.fn();
    const onClearHistory = vi.fn();

    render(
      <SearchAssistBar
        query="is:starred"
        history={['Cloudflare R2', 'in:body 覆盖索引']}
        onInsertToken={onInsertToken}
        onSelectHistory={onSelectHistory}
        onRemoveHistory={onRemoveHistory}
        onClearHistory={onClearHistory}
      />,
    );

    expect(screen.getByTestId('search-assist-bar')).toBeInTheDocument();
    expect(screen.getByTestId('search-assist-chip-is-starred')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('search-assist-chip-has-note')).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await user.click(screen.getByTestId('search-assist-chip-tag'));
    expect(onInsertToken).toHaveBeenCalledWith('#');

    await user.click(screen.getByTestId('search-assist-chip-author'));
    expect(onInsertToken).toHaveBeenCalledWith('@');

    await user.click(screen.getByTestId('search-assist-chip-has-note'));
    expect(onInsertToken).toHaveBeenCalledWith('has:note');

    await user.click(screen.getByTestId('search-assist-chip-is-unread'));
    expect(onInsertToken).toHaveBeenCalledWith('is:unread');

    await user.click(screen.getByTestId('search-assist-chip-is-404'));
    expect(onInsertToken).toHaveBeenCalledWith('is:404');

    await user.click(screen.getByTestId('search-assist-chip-in-body'));
    expect(onInsertToken).toHaveBeenCalledWith('in:body');

    const historyItems = screen.getAllByTestId('search-history-item');
    expect(historyItems).toHaveLength(2);
    await user.click(historyItems[0]!);
    expect(onSelectHistory).toHaveBeenCalledWith('Cloudflare R2');

    const removeButtons = screen.getAllByTestId('search-history-remove');
    await user.click(removeButtons[1]!);
    expect(onRemoveHistory).toHaveBeenCalledWith('in:body 覆盖索引');

    await user.click(screen.getByTestId('search-history-clear'));
    expect(onClearHistory).toHaveBeenCalledTimes(1);
  });
});

describe('VirtualBookmarkList 搜索高亮与摘录透传', () => {
  it('将 searchHighlightTerms 与 matchInfoById（含聚合楼层子项回落）透传给 BookmarkCard', () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 360,
      height: 600,
      top: 0,
      left: 0,
      right: 360,
      bottom: 600,
      toJSON: () => ({}),
    });
    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(600);
    const clientHeightSpy = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockReturnValue(600);

    const folder: FolderRecord = { id: 'guides', name: '教程攻略', order: 1, createdAt: 1 };
    const op: BookmarkRecord = {
      id: '500:1',
      topicId: 500,
      postNumber: 1,
      url: 'https://linux.do/t/topic/500/1',
      title: 'Cloudflare R2 部署指南',
      author: 'alice',
      discourseCategory: '开发调优',
      discourseTags: [],
      folderId: 'guides',
      tags: ['Cloudflare'],
      summary: '主楼部署步骤',
      contentType: 'guide',
      timeliness: 'evergreen',
      extractedLinks: [],
      aiStatus: 'done',
      readStatus: 'unread',
      aliveStatus: 'alive',
      hasSnapshot: true,
      snapshotSizeBytes: 512,
      createdAt: 2000,
      updatedAt: 2000,
    };
    const reply: BookmarkRecord = {
      ...op,
      id: '500:8',
      postNumber: 8,
      url: 'https://linux.do/t/topic/500/8',
      note: '8楼补充了自定义域名缓存规则',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const groups = groupBookmarksByTopic([op, reply], { groupByTopic: true });

    const { container } = render(
      <VirtualBookmarkList
        bookmarks={[op, reply]}
        groups={groups}
        foldersMap={new Map([[folder.id, folder]])}
        searchHighlightTerms={['Cloudflare', '缓存规则']}
        matchInfoById={
          new Map([['500:8', { fieldLabel: '批注命中', snippet: '8楼补充了自定义域名缓存规则' }]])
        }
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onToggleStar={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
        onTagClick={vi.fn()}
        onOpenOptions={vi.fn()}
      />,
    );

    try {
      const snippet = screen.getByTestId('card-search-snippet');
      expect(snippet).toHaveTextContent('批注命中');
      expect(snippet).toHaveTextContent('8楼补充了自定义域名缓存规则');
      const marks = Array.from(container.querySelectorAll('mark.dokeep-search-mark')).map(
        (el) => el.textContent,
      );
      expect(marks).toContain('Cloudflare');
      expect(marks).toContain('缓存规则');
    } finally {
      rectSpy.mockRestore();
      offsetHeightSpy.mockRestore();
      clientHeightSpy.mockRestore();
    }
  });
});
