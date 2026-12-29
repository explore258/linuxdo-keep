import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord } from '@/types';
import { MultiFloorReader } from '@/ui/components/MultiFloorReader';

function makeFloor(overrides: Partial<BookmarkRecord> & { id: string }): BookmarkRecord {
  const [topicStr, postStr] = overrides.id.split(':');
  return {
    topicId: Number(topicStr),
    postNumber: Number(postStr),
    url: `https://linux.do/t/topic/${topicStr}/${postStr}`,
    title: '同帖连读测试帖',
    author: `user_${postStr}`,
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: [],
    summary: '',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'unread',
    aliveStatus: 'alive',
    starred: false,
    hasSnapshot: true,
    snapshotSizeBytes: 1200,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('MultiFloorReader 同帖多楼层连读组件', () => {
  it('展示吸顶楼层导航与各楼层快照正文，支持锚点跳转、单楼加星、单楼批注与仅移除单楼', async () => {
    const user = userEvent.setup();
    const op = makeFloor({
      id: '700:1',
      author: 'alice',
      summary: '主楼总览摘要',
    });
    const r14 = makeFloor({
      id: '700:14',
      author: 'bob',
      summary: '14楼补充避坑要点',
      aiStatus: 'review',
      aiSuggestion: {
        folderName: '教程攻略',
        isNewFolder: false,
        tags: ['避坑'],
        summary: '14楼补充避坑要点',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        confidence: 0.88,
      },
    });

    const onToggleFloorStar = vi.fn().mockResolvedValue(undefined);
    const onDeleteFloor = vi.fn().mockResolvedValue(undefined);
    const onApproveFloorSuggestion = vi.fn().mockResolvedValue(undefined);
    const onReclassifyFloor = vi.fn().mockResolvedValue(undefined);
    const onSaveFloorNote = vi.fn().mockResolvedValue(undefined);
    const onOpenFloorOriginal = vi.fn();
    const onJumpFloor = vi.fn();

    render(
      <MultiFloorReader
        items={[op, r14]}
        primaryId="700:1"
        primarySummary={op.summary}
        snapshotsById={{
          '700:1': '这是主楼离线正文内容',
          '700:14': '这是第14楼大佬回复内容',
        }}
        loading={false}
        hideImages={false}
        isTrashView={false}
        matchedIds={new Set(['700:14'])}
        onToggleFloorStar={onToggleFloorStar}
        onDeleteFloor={onDeleteFloor}
        onApproveFloorSuggestion={onApproveFloorSuggestion}
        onReclassifyFloor={onReclassifyFloor}
        onSaveFloorNote={onSaveFloorNote}
        onOpenFloorOriginal={onOpenFloorOriginal}
        onJumpFloor={onJumpFloor}
      />,
    );

    expect(screen.getByTestId('reader-floor-nav')).toHaveTextContent('连读 2 楼');
    expect(screen.getAllByTestId('reader-floor-section')).toHaveLength(2);
    expect(screen.getByText('这是主楼离线正文内容')).toBeInTheDocument();
    expect(screen.getByText('这是第14楼大佬回复内容')).toBeInTheDocument();
    expect(screen.getByText('14楼补充避坑要点')).toBeInTheDocument();
    expect(screen.getByText('命中搜索')).toBeInTheDocument();

    // 点击顶部锚点跳到 #14
    const jumpBtns = screen.getAllByTestId('reader-floor-jump-btn');
    await user.click(jumpBtns[1]!);
    expect(onJumpFloor).toHaveBeenCalledWith('700:14');

    // 单楼采纳 AI 建议
    await user.click(screen.getByRole('button', { name: '采纳建议' }));
    expect(onApproveFloorSuggestion).toHaveBeenCalledWith(r14);

    // 单楼加星
    await user.click(screen.getByLabelText('给 #14 加星标'));
    expect(onToggleFloorStar).toHaveBeenCalledWith(r14);

    // 单楼批注编辑与失焦保存
    await user.click(screen.getByLabelText('编辑 #14 批注'));
    const noteBox = screen.getByTestId('floor-note-input');
    await user.type(noteBox, '14楼脚本实测有效');
    await user.tab();
    expect(onSaveFloorNote).toHaveBeenCalledWith('700:14', '14楼脚本实测有效');

    // 仅移除 #14 楼
    await user.click(screen.getByLabelText('仅移出 #14'));
    expect(onDeleteFloor).toHaveBeenCalledWith(r14);
  });
});
