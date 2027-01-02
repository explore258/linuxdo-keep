import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord, FolderRecord } from '@/types';
import { BookmarkCard } from '@/ui/components/BookmarkCard';
import { groupBookmarksByTopic } from '@/ui/lib/topic-grouping';

const sampleFolder: FolderRecord = {
  id: 'deals',
  name: '羊毛福利',
  order: 4,
  createdAt: 1,
};

const sampleBookmark: BookmarkRecord = {
  id: '200102:14',
  topicId: 200102,
  postNumber: 14,
  url: 'https://linux.do/t/free-gpu/200102/14',
  title: '年末免费 GPU 额度汇总',
  author: 'deal_hunter',
  discourseCategory: '福利羊毛',
  discourseTags: ['gpu'],
  folderId: 'deals',
  tags: ['GPU', '免费额度'],
  summary: '14楼补充本月截止的 50 美元体验金领取入口。',
  contentType: 'deal',
  timeliness: 'time-sensitive',
  extractedLinks: [{ label: '官方活动页', url: 'https://example.com/gpu' }],
  aiStatus: 'done',
  readStatus: 'unread',
  aliveStatus: 'deleted',
  hasSnapshot: true,
  snapshotSizeBytes: 2048,
  createdAt: Date.now() - 120_000,
  updatedAt: Date.now(),
};

describe('BookmarkCard 组件渲染与交互', () => {
  it('渲染紧凑卡片、保留 404 状态并触发快捷操作', async () => {
    const user = userEvent.setup();
    const onOpenSnapshot = vi.fn();
    const onToggleRead = vi.fn();
    const onToggleStar = vi.fn();
    const onReclassify = vi.fn();
    const onDelete = vi.fn();
    const onTagClick = vi.fn();

    render(
      <BookmarkCard
        bookmark={sampleBookmark}
        folder={sampleFolder}
        onOpenSnapshot={onOpenSnapshot}
        onToggleRead={onToggleRead}
        onToggleStar={onToggleStar}
        onReclassify={onReclassify}
        onDelete={onDelete}
        onTagClick={onTagClick}
      />,
    );

    expect(screen.getByText('年末免费 GPU 额度汇总')).toBeInTheDocument();
    expect(screen.getByText('#14楼')).toBeInTheDocument();
    expect(screen.queryByText('限时')).not.toBeInTheDocument();
    expect(screen.getByText('404 已删')).toBeInTheDocument();
    expect(screen.getByText('羊毛福利')).toBeInTheDocument();
    expect(screen.queryByText('官方活动页')).not.toBeInTheDocument();

    await user.click(screen.getByTitle('查看离线快照'));
    expect(onOpenSnapshot).toHaveBeenCalledWith('200102:14');

    await user.click(screen.getByLabelText('加星标'));
    expect(onToggleStar).toHaveBeenCalledWith(sampleBookmark);

    await user.click(screen.getByLabelText('标记为已读'));
    expect(onToggleRead).toHaveBeenCalledWith(sampleBookmark);

    await user.click(screen.getByLabelText('重新 AI 分类'));
    expect(onReclassify).toHaveBeenCalledWith('200102:14');

    await user.click(screen.getByText('#GPU'));
    expect(onTagClick).toHaveBeenCalledWith('GPU');

    await user.click(screen.getByLabelText('删除收藏'));
    expect(onDelete).toHaveBeenCalledWith('200102:14');
  });

  it('无个人标签时兜底显示原帖标签，点击外链触发 onOpenExternal', async () => {
    const user = userEvent.setup();
    const onTagClick = vi.fn();
    const onOpenExternal = vi.fn();

    render(
      <BookmarkCard
        bookmark={{ ...sampleBookmark, tags: [], discourseTags: ['cloudflare', 'r2'] }}
        folder={sampleFolder}
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onOpenExternal={onOpenExternal}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
        onTagClick={onTagClick}
      />,
    );

    const fallbackTags = screen.getAllByTestId('discourse-fallback-tag');
    expect(fallbackTags).toHaveLength(2);
    await user.click(fallbackTags[0]!);
    expect(onTagClick).toHaveBeenCalledWith('cloudflare');

    const extLink = screen.getByLabelText('打开原帖');
    extLink.addEventListener('click', (e) => e.preventDefault());
    await user.click(extLink);
    expect(onOpenExternal).toHaveBeenCalledTimes(1);
  });

  it('传入多楼层聚合 group 时在徽标提示中展示楼层概览并保留合并标签', () => {
    const op: BookmarkRecord = {
      ...sampleBookmark,
      id: '200102:1',
      postNumber: 1,
      tags: ['主楼标'],
      starred: false,
      readStatus: 'read',
    };
    const [group] = groupBookmarksByTopic([sampleBookmark, op], { groupByTopic: true });
    expect(group).toBeDefined();

    render(
      <BookmarkCard
        bookmark={group!.primary}
        group={group}
        folder={sampleFolder}
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.getByTestId('card-group-floor-badge')).toHaveTextContent('2楼');
    expect(screen.getByTestId('card-group-floor-badge')).toHaveAttribute(
      'title',
      expect.stringContaining('主楼 · #14'),
    );
    expect(screen.queryByTestId('card-group-floors-brief')).not.toBeInTheDocument();
    expect(screen.getByText('#主楼标')).toBeInTheDocument();
    expect(screen.getByText('#GPU')).toBeInTheDocument();
  });

  it('正确展示来源与导入时间排序文案，兼容未知来源与最近修改文案', () => {
    const importedAt = Date.now() - 60_000;
    const { rerender } = render(
      <BookmarkCard
        bookmark={{ ...sampleBookmark, source: 'native-import', importedAt }}
        folder={sampleFolder}
        sortBy="importedAt"
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('card-source')).not.toBeInTheDocument();
    expect(screen.getByTestId('card-time')).toHaveTextContent('导于');

    rerender(
      <BookmarkCard
        bookmark={{ ...sampleBookmark, source: undefined, importedAt: undefined }}
        folder={sampleFolder}
        sortBy="importedAt"
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByTestId('card-time')).toHaveTextContent('无导入时间');

    rerender(
      <BookmarkCard
        bookmark={{ ...sampleBookmark, source: 'native-sync', importedAt }}
        folder={sampleFolder}
        sortBy="updatedAt"
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByTestId('card-time')).toHaveTextContent('改于');

    // 聚合卡片导入时间按排序依据取组内最新或最早，而非只取主楼；非法导入时间按未知展示
    const earlyTs = Date.now() - 5 * 86_400_000;
    const lateTs = Date.now() - 2 * 3_600_000;
    const opInpage: BookmarkRecord = {
      ...sampleBookmark,
      id: '200102:1',
      postNumber: 1,
      source: 'inpage',
      importedAt: undefined,
    };
    const replyEarly: BookmarkRecord = {
      ...sampleBookmark,
      id: '200102:8',
      postNumber: 8,
      source: 'native-import',
      importedAt: earlyTs,
    };
    const replyLate: BookmarkRecord = {
      ...sampleBookmark,
      id: '200102:14',
      postNumber: 14,
      source: 'native-sync',
      importedAt: lateTs,
    };
    const [multiGroup] = groupBookmarksByTopic([opInpage, replyEarly, replyLate], {
      groupByTopic: true,
    });
    expect(multiGroup?.primary.id).toBe('200102:1');

    rerender(
      <BookmarkCard
        bookmark={multiGroup!.primary}
        group={multiGroup}
        folder={sampleFolder}
        sortBy="importedAt"
        sortOrder="desc"
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByTestId('card-time')).toHaveAttribute(
      'title',
      `导入于 ${new Date(lateTs).toLocaleString('zh-CN')}`,
    );

    rerender(
      <BookmarkCard
        bookmark={multiGroup!.primary}
        group={multiGroup}
        folder={sampleFolder}
        sortBy="importedAt"
        sortOrder="asc"
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByTestId('card-time')).toHaveAttribute(
      'title',
      `导入于 ${new Date(earlyTs).toLocaleString('zh-CN')}`,
    );

    rerender(
      <BookmarkCard
        bookmark={{ ...sampleBookmark, source: 'native-import', importedAt: 9e15 }}
        folder={sampleFolder}
        sortBy="importedAt"
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByTestId('card-time')).toHaveTextContent('无导入时间');
  });

  it('已读卡片不衰减透明度且保留标题主色与可见状态图标', () => {
    render(
      <BookmarkCard
        bookmark={{ ...sampleBookmark, readStatus: 'read' }}
        folder={sampleFolder}
        selected
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    const card = screen.getByTestId('bookmark-card');
    expect(card.className).not.toContain('opacity-75');
    expect(card).toHaveAttribute('data-read-status', 'read');
    expect(card).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTitle('查看离线快照')).toHaveClass('dokeep-card-title');
    expect(screen.queryByTestId('card-unread-dot')).not.toBeInTheDocument();
    expect(screen.getByTestId('card-read-toggle-btn')).toHaveAttribute('data-read-status', 'read');
  });

  it('传入 highlightTerms、matchSnippet 与 matchFieldLabel 时高亮标题/摘要并展示命中摘录条', () => {
    const { container } = render(
      <BookmarkCard
        bookmark={sampleBookmark}
        folder={sampleFolder}
        highlightTerms={['GPU', '50 美元', '并发索引']}
        matchFieldLabel="批注命中"
        matchSnippet="…生产库迁移前务必先建并发索引以防锁表…"
        onOpenSnapshot={vi.fn()}
        onToggleRead={vi.fn()}
        onReclassify={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    const marks = Array.from(container.querySelectorAll('mark.dokeep-search-mark')).map(
      (el) => el.textContent,
    );
    expect(marks).toContain('GPU');
    expect(marks).toContain('50 美元');
    expect(marks).toContain('并发索引');

    const snippetRow = screen.getByTestId('card-search-snippet');
    expect(snippetRow).toHaveTextContent('批注命中');
    expect(snippetRow).toHaveTextContent('生产库迁移前务必先建并发索引以防锁表');
  });
});
