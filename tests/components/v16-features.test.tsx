import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord, NativeImportProgress } from '@/types';
import { MultiFloorReader } from '@/ui/components/MultiFloorReader';
import { SnapshotUpdateModal } from '@/ui/components/SnapshotUpdateModal';
import { TaskResultReport } from '@/ui/components/TaskResultReport';

const sendMessageMock = vi.fn();

vi.mock('@/core/messaging/protocol', () => ({
  sendMessage: (...args: unknown[]) => sendMessageMock(...args),
}));

function makeBookmark(overrides: Partial<BookmarkRecord> = {}): BookmarkRecord {
  return {
    id: '100:1',
    topicId: 100,
    postNumber: 1,
    url: 'https://linux.do/t/topic/100',
    title: '测试主题',
    author: 'chnod777',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: [],
    summary: '',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'read',
    aliveStatus: 'alive',
    hasSnapshot: true,
    snapshotSizeBytes: 120,
    createdAt: Date.now() - 3600_000,
    updatedAt: Date.now() - 3600_000,
    ...overrides,
  };
}

describe('v1.6.0 候选 UI 行为', () => {
  beforeEach(() => {
    sendMessageMock.mockReset();
  });

  it('TaskResultReport 正确展示部分失败、恢复按钮与失败明细', async () => {
    const user = userEvent.setup();
    const onResume = vi.fn();
    const progress: NativeImportProgress = {
      running: false,
      mode: 'backfill',
      phase: 'partial',
      message: '正文补抓部分完成，成功 2 份，失效/无权限 1 篇',
      pagesFetched: 0,
      discoveredCount: 3,
      importedCount: 0,
      skippedCount: 0,
      skippedNonPostCount: 0,
      snapshotDone: 2,
      snapshotTotal: 3,
      snapshotFailedCount: 1,
      queuedAiCount: 0,
      updatedAt: Date.now(),
      startedAt: Date.now() - 8000,
      finishedAt: Date.now(),
      canResume: false,
      failedItems: [
        {
          bookmarkId: '99:3',
          label: '已删帖子 #3',
          reason: '原帖或楼层已删除（404）',
          status: 'deleted',
        },
      ],
    };

    render(<TaskResultReport progress={progress} onResume={onResume} />);
    expect(screen.getByTestId('task-result-report')).toHaveAttribute('data-task-phase', 'partial');
    expect(screen.getByText('部分失败')).toBeInTheDocument();
    await user.click(screen.getByTestId('task-failures-toggle'));
    expect(screen.getByText('已删帖子 #3')).toBeInTheDocument();
    expect(screen.getByText('原帖或楼层已删除（404）')).toBeInTheDocument();
  });

  it('SnapshotUpdateModal 单篇收藏打开即自动检查并进入预览，多楼层保留下拉选择且不自动请求', async () => {
    sendMessageMock.mockResolvedValue({
      ok: true,
      candidate: {
        bookmarkId: '100:1',
        topicId: 100,
        postNumber: 1,
        expectedOrigin: 'https://linux.do',
        expectedBornAt: 1,
        expectedHasSnapshot: true,
        expectedSnapshotEpoch: 0,
        expectedRevision: 1,
        expectedCapturedAt: 1,
        expectedCompressedBytes: 10,
        expectedContentHash: 'abc',
        oldMarkdown: '旧文',
        oldHasComplexStructure: false,
        markdown: '新文',
        hasComplexStructure: false,
        parserVersion: 1,
        warnings: [],
        diffKind: 'content-changed',
        addedLines: 1,
        removedLines: 1,
        diffLines: [
          { kind: 'remove', text: '旧文' },
          { kind: 'add', text: '新文' },
        ],
        diffTruncated: false,
        checkedAt: Date.now(),
      },
    });

    const single = makeBookmark({ id: '100:1', postNumber: 1 });
    const { rerender } = render(
      <SnapshotUpdateModal
        open
        floors={[single]}
        initialFloorId={single.id}
        hideImages
        onClose={() => undefined}
        onApplied={() => undefined}
      />,
    );

    await waitFor(() => {
      expect(sendMessageMock).toHaveBeenCalledWith(
        'checkFloorSnapshotUpdate',
        expect.objectContaining({ bookmarkId: '100:1' }),
      );
    });
    expect(await screen.findByTestId('snapshot-update-result')).toBeInTheDocument();

    sendMessageMock.mockClear();
    const reply = makeBookmark({ id: '100:11', postNumber: 11, author: 'river' });
    rerender(
      <SnapshotUpdateModal
        open={false}
        floors={[single, reply]}
        initialFloorId={single.id}
        hideImages
        onClose={() => undefined}
        onApplied={() => undefined}
      />,
    );
    rerender(
      <SnapshotUpdateModal
        open
        floors={[single, reply]}
        initialFloorId={single.id}
        hideImages
        onClose={() => undefined}
        onApplied={() => undefined}
      />,
    );

    expect(screen.getByTestId('snapshot-update-floor-select')).toBeInTheDocument();
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('MultiFloorReader 按确认版渲染主楼/#11 标题、推荐版楼层条、显式更新快照按钮与更多菜单', async () => {
    const user = userEvent.setup();
    const mainFloor = makeBookmark({ id: '100:1', postNumber: 1, author: 'chnod777' });
    const replyFloor = makeBookmark({ id: '100:11', postNumber: 11, author: 'river' });
    const onUpdate = vi.fn();

    render(
      <MultiFloorReader
        items={[mainFloor, replyFloor]}
        primaryId="100:1"
        snapshotsById={{
          '100:1': '主楼正文内容',
          '100:11': '我也换到了 Ghostty',
        }}
        loading={false}
        hideImages
        isTrashView={false}
        onToggleFloorStar={async () => undefined}
        onDeleteFloor={async () => undefined}
        onApproveFloorSuggestion={async () => undefined}
        onReclassifyFloor={async () => undefined}
        onUpdateFloorSnapshot={onUpdate}
        onSaveFloorNote={async () => undefined}
        onOpenFloorOriginal={() => undefined}
        onJumpFloor={() => undefined}
      />,
    );

    const bars = screen.getAllByTestId('floor-bar');
    expect(bars).toHaveLength(2);
    expect(bars[0]).not.toHaveClass('is-reply');
    expect(bars[1]).toHaveClass('is-reply');

    const titles = screen.getAllByTestId('floor-section-title').map((el) => el.textContent);
    expect(titles).toEqual(['主楼', '#11']);

    const updateBtns = screen.getAllByTestId('floor-update-snapshot-btn');
    await user.click(updateBtns[1]!);
    expect(onUpdate).toHaveBeenCalledWith(replyFloor);

    const moreBtns = screen.getAllByTestId('floor-more-btn');
    await user.click(moreBtns[0]!);
    expect(screen.getByTestId('floor-delete-btn')).toHaveTextContent('仅移出本楼');
  });
});
