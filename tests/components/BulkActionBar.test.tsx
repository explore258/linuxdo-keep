import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { type BookmarkRecord, DEFAULT_FOLDERS } from '@/types';
import { BulkActionBar } from '@/ui/components/BulkActionBar';

const folders = DEFAULT_FOLDERS.map((f) => ({ ...f, createdAt: 1 }));

function makeBookmark(id: string, tags: string[], starred = false): BookmarkRecord {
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
    starred,
    hasSnapshot: false,
    snapshotSizeBytes: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

describe('BulkActionBar 中间栏吸底批量操作组件', () => {
  const sampleItems = [makeBookmark('1:1', ['AI工具', '美卡']), makeBookmark('2:1', ['AI工具'])];

  it('两排布局：第一排后台打开原帖，第二排智能星标/AI/更多(分类与标签)/删除', async () => {
    const user = userEvent.setup();
    const handlers = {
      onOpenOriginals: vi.fn().mockResolvedValue(undefined),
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

    const { rerender } = render(
      <BulkActionBar
        mode="normal"
        selectedBookmarks={sampleItems}
        folders={folders}
        topTags={['AI工具', '教程']}
        {...handlers}
      />,
    );

    // 1. 第一排醒目主按钮：≤ 10 篇直接一键后台打开
    await user.click(screen.getByTestId('bulk-open-btn'));
    expect(handlers.onOpenOriginals).toHaveBeenCalledWith(sampleItems);

    // 2. 第二排智能星标：未全星标时显示「加星标」→ 全星标后自动变为「取消星标」
    expect(screen.getByTestId('bulk-star-btn')).toHaveTextContent('加星标');
    await user.click(screen.getByTestId('bulk-star-btn'));
    expect(handlers.onSetStarred).toHaveBeenCalledWith(true);

    const allStarredItems = sampleItems.map((item) => ({ ...item, starred: true }));
    rerender(
      <BulkActionBar
        mode="normal"
        selectedBookmarks={allStarredItems}
        folders={folders}
        topTags={['AI工具', '教程']}
        {...handlers}
      />,
    );
    expect(screen.getByTestId('bulk-star-btn')).toHaveTextContent('取消星标');
    await user.click(screen.getByTestId('bulk-star-btn'));
    expect(handlers.onSetStarred).toHaveBeenCalledWith(false);

    // 3. 更多面板 → 移动分类
    await user.click(screen.getByTestId('bulk-more-btn'));
    await user.click(screen.getByTestId('bulk-move-btn'));
    await user.click(screen.getByTestId('bulk-move-to-tools'));
    expect(handlers.onMoveFolder).toHaveBeenCalledWith('tools');

    // 4. 更多面板 → 批量加标签 & 移标签
    await user.click(screen.getByTestId('bulk-more-btn'));
    await user.click(screen.getByTestId('bulk-tags-btn'));
    await user.type(screen.getByTestId('bulk-add-tag-input'), '专题, 干货{Enter}');
    expect(handlers.onAddTags).toHaveBeenCalledWith(['专题', '干货']);

    await user.click(screen.getByTestId('bulk-tags-tab-remove'));
    const removeChips = screen.getAllByTestId('bulk-remove-tag-chip');
    expect(removeChips).toHaveLength(2);
    await user.click(removeChips[0]!);
    expect(handlers.onRemoveTags).toHaveBeenCalledWith(['AI工具']);

    // 5. 更多面板 → 标为已读与导出 MD
    await user.click(screen.getByLabelText('返回更多菜单'));
    await user.click(screen.getByTestId('bulk-mark-read-btn'));
    expect(handlers.onSetReadStatus).toHaveBeenCalledWith('read');

    await user.click(screen.getByTestId('bulk-more-btn'));
    await user.click(screen.getByTestId('bulk-export-md-btn'));
    expect(handlers.onExportMarkdown).toHaveBeenCalledTimes(1);

    // 6. AI 分类与软删除
    await user.click(screen.getByTestId('bulk-ai-btn'));
    expect(handlers.onAiClassify).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('bulk-delete-btn'));
    expect(handlers.onSoftDelete).toHaveBeenCalledTimes(1);
  });

  it('超过安全阈值（>10 篇）点击打开原帖时先弹出防手滑确认，支持仅开前 10 篇或全部打开', async () => {
    const user = userEvent.setup();
    const onOpenOriginals = vi.fn().mockResolvedValue(undefined);
    const twelveItems = Array.from({ length: 12 }, (_, idx) => makeBookmark(`${idx + 1}:1`, []));

    render(
      <BulkActionBar
        mode="normal"
        selectedBookmarks={twelveItems}
        folders={folders}
        topTags={[]}
        onOpenOriginals={onOpenOriginals}
        onMoveFolder={vi.fn()}
        onAddTags={vi.fn()}
        onRemoveTags={vi.fn()}
        onSetReadStatus={vi.fn()}
        onSetStarred={vi.fn()}
        onAiClassify={vi.fn()}
        onExportMarkdown={vi.fn()}
        onSoftDelete={vi.fn()}
        onRestore={vi.fn()}
        onPermanentDelete={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId('bulk-open-btn'));
    expect(onOpenOriginals).not.toHaveBeenCalled();
    expect(screen.getByTestId('bulk-open-confirm')).toBeVisible();

    await user.click(screen.getByTestId('bulk-open-first-batch-btn'));
    expect(onOpenOriginals).toHaveBeenCalledTimes(1);
    expect(onOpenOriginals.mock.calls[0]?.[0]).toHaveLength(10);

    await user.click(screen.getByTestId('bulk-open-btn'));
    await user.click(screen.getByTestId('bulk-open-all-confirm-btn'));
    expect(onOpenOriginals).toHaveBeenCalledTimes(2);
    expect(onOpenOriginals.mock.calls[1]?.[0]).toHaveLength(12);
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
        onOpenOriginals={vi.fn()}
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

  it('开启 dedupeOpenByTopic 时后台打开原帖自动按 topicId 去重同帖多楼层', async () => {
    const user = userEvent.setup();
    const onOpenOriginals = vi.fn().mockResolvedValue(undefined);
    const sameTopicItems = [
      makeBookmark('10:1', ['A']),
      { ...makeBookmark('10:14', ['B']), topicId: 10, postNumber: 14 },
      makeBookmark('20:1', ['C']),
    ];

    render(
      <BulkActionBar
        mode="normal"
        selectedBookmarks={sameTopicItems}
        folders={folders}
        topTags={[]}
        dedupeOpenByTopic
        onOpenOriginals={onOpenOriginals}
        onMoveFolder={vi.fn()}
        onAddTags={vi.fn()}
        onRemoveTags={vi.fn()}
        onSetReadStatus={vi.fn()}
        onSetStarred={vi.fn()}
        onAiClassify={vi.fn()}
        onExportMarkdown={vi.fn()}
        onSoftDelete={vi.fn()}
        onRestore={vi.fn()}
        onPermanentDelete={vi.fn()}
      />,
    );

    expect(screen.getByTestId('bulk-open-btn')).toHaveTextContent('后台打开 2 篇原帖');
    await user.click(screen.getByTestId('bulk-open-btn'));
    expect(onOpenOriginals).toHaveBeenCalledTimes(1);
    expect(onOpenOriginals.mock.calls[0]?.[0].map((b: BookmarkRecord) => b.id)).toEqual([
      '10:1',
      '20:1',
    ]);
  });
});
