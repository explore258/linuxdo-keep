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

    expect(screen.queryByTestId('reader-floor-nav')).toBeNull();
    expect(screen.getByTestId('reader-floor-toc-btn')).toHaveTextContent('楼层目录（2）');
    expect(screen.getAllByTestId('reader-floor-section')).toHaveLength(2);
    expect(screen.getByText('这是主楼离线正文内容')).toBeInTheDocument();
    expect(screen.getByText('这是第14楼大佬回复内容')).toBeInTheDocument();
    expect(screen.getByText('14楼补充避坑要点')).toBeInTheDocument();
    expect(screen.getByText('命中搜索')).toBeInTheDocument();

    // 打开紧凑「楼层目录」菜单并跳到 #14
    await user.click(screen.getByTestId('reader-floor-toc-btn'));
    const jumpBtns = screen.getAllByTestId('reader-floor-jump-btn');
    await user.click(jumpBtns[1]!);
    expect(onJumpFloor).toHaveBeenCalledWith('700:14');

    // 单楼采纳 AI 建议
    await user.click(screen.getByRole('button', { name: '采纳建议' }));
    expect(onApproveFloorSuggestion).toHaveBeenCalledWith(r14);

    // 打开 #14 更多菜单执行单楼加星
    await user.click(screen.getByLabelText('#14 更多操作'));
    await user.click(screen.getByTestId('floor-star-btn'));
    expect(onToggleFloorStar).toHaveBeenCalledWith(r14);

    // 打开 #14 更多菜单展开批注并失焦保存
    await user.click(screen.getByLabelText('#14 更多操作'));
    await user.click(screen.getByTestId('floor-note-btn'));
    const noteBox = screen.getByTestId('floor-note-input');
    await user.type(noteBox, '14楼脚本实测有效');
    await user.tab();
    expect(onSaveFloorNote).toHaveBeenCalledWith('700:14', '14楼脚本实测有效');

    // 打开 #14 更多菜单仅移除 #14 楼
    await user.click(screen.getByLabelText('#14 更多操作'));
    await user.click(screen.getByTestId('floor-delete-btn'));
    expect(onDeleteFloor).toHaveBeenCalledWith(r14);
  });

  it('主楼与回复楼同名标题生成独立稳定 ID，楼层 AI 摘要标题禁止折成竖排，且卸载时自动刷盘未保存楼层批注', async () => {
    const user = userEvent.setup();
    const op = makeFloor({ id: '800:1', author: 'alice', summary: '主楼摘要' });
    const f3 = makeFloor({
      id: '800:3',
      author: 'charlie',
      summary:
        '这是一段非常长的第 3 楼 AI 摘要内容，用于验证摘要标题标签绝对不会被弹性布局挤压成竖排单字换行。',
    });
    const onSaveFloorNote = vi.fn().mockResolvedValue(undefined);

    const { container, unmount } = render(
      <MultiFloorReader
        items={[op, f3]}
        primaryId="800:1"
        primarySummary={op.summary}
        snapshotsById={{
          '800:1': '## 安装步骤\n\n主楼安装说明',
          '800:3': '## 安装步骤\n\n第 3 楼补充安装说明',
        }}
        loading={false}
        hideImages={false}
        isTrashView={false}
        onToggleFloorStar={vi.fn().mockResolvedValue(undefined)}
        onDeleteFloor={vi.fn().mockResolvedValue(undefined)}
        onApproveFloorSuggestion={vi.fn().mockResolvedValue(undefined)}
        onReclassifyFloor={vi.fn().mockResolvedValue(undefined)}
        onSaveFloorNote={onSaveFloorNote}
        onOpenFloorOriginal={vi.fn()}
        onJumpFloor={vi.fn()}
      />,
    );

    // 同名标题按楼层前缀区分，无重复 DOM ID
    const headings = Array.from(container.querySelectorAll('h2, h3')).filter(
      (el) => el.textContent === '安装步骤',
    );
    expect(headings).toHaveLength(2);
    expect(headings[0]?.id).toBeTruthy();
    expect(headings[1]?.id).toBeTruthy();
    expect(headings[0]?.id).not.toBe(headings[1]?.id);

    // 摘要标题带 shrink-0 whitespace-nowrap 防竖排挤压
    const summaryLabel = screen.getByText('AI 摘要');
    expect(summaryLabel.className).toContain('shrink-0');
    expect(summaryLabel.className).toContain('whitespace-nowrap');

    // 在第 3 楼打开更多菜单输入批注后直接卸载（未失焦），自动刷盘防止丢稿
    await user.click(screen.getByLabelText('#3 更多操作'));
    await user.click(screen.getByTestId('floor-note-btn'));
    await user.type(screen.getByTestId('floor-note-input'), '第3楼未失焦批注');
    unmount();
    expect(onSaveFloorNote).toHaveBeenCalledWith('800:3', '第3楼未失焦批注');
  });
});
