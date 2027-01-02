import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord, FolderRecord, MergeConflictRecord } from '@/types';
import { MergeConflictPanel } from '@/ui/components/MergeConflictPanel';

const FOLDERS: FolderRecord[] = [
  { id: 'inbox', name: '待整理', order: 0, isSystem: true, createdAt: 1_700_000_000_000 },
  { id: 'guides', name: '教程攻略', order: 1, createdAt: 1_700_000_000_000 },
  { id: 'tools', name: '开源工具', order: 2, createdAt: 1_700_000_000_000 },
];

function makeBookmark(id: string, extra: Partial<BookmarkRecord> = {}): BookmarkRecord {
  return {
    id,
    topicId: 100,
    postNumber: 1,
    url: `https://linux.do/t/demo/${id}`,
    title: '深度排查备份冲突恢复',
    author: 'tester',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: ['指南'],
    summary: '测试摘要',
    note: '本机当前批注',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'read',
    aliveStatus: 'alive',
    starred: false,
    hasSnapshot: true,
    snapshotSizeBytes: 512,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_010_000,
    fieldTimestamps: {
      note: 1_700_000_010_000,
      tags: 1_700_000_010_000,
      folderId: 1_700_000_010_000,
    },
    ...extra,
  };
}

describe('MergeConflictPanel 可视化冲突恢复面板', () => {
  it('无待处理冲突时展示克制的空状态说明', () => {
    render(
      <MergeConflictPanel
        conflicts={[]}
        bookmarks={[]}
        folders={FOLDERS}
        onResolveConflict={vi.fn().mockResolvedValue(null)}
      />,
    );

    expect(screen.getByText('暂无待处理合并冲突')).toBeInTheDocument();
    expect(
      screen.getByText('备份合并时若发现并发编辑或跨端删除冲突，会安全暂存于此供逐项对比恢复。'),
    ).toBeInTheDocument();
  });

  it('渲染对称双栏对比并支持批注保留、恢复与合并追加，以及分类名解析', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn().mockImplementation(async (id, resolution) => ({
      id,
      entityType: 'bookmark',
      entityId: '100:1',
      field: 'note',
      reason: 'concurrent-edit',
      status: 'resolved',
      resolution,
      detectedAt: 1_700_000_020_000,
      resolvedAt: Date.now(),
      updatedAt: Date.now(),
    }));

    const bookmark = makeBookmark('100:1');
    const conflicts: MergeConflictRecord[] = [
      {
        id: 'c_note',
        entityType: 'bookmark',
        entityId: '100:1',
        field: 'note',
        reason: 'concurrent-edit',
        status: 'open',
        keptValue: '本机当前批注',
        discardedValue: '另一台设备的补充批注',
        keptUpdatedAt: 1_700_000_010_000,
        discardedUpdatedAt: 1_700_000_009_000,
        detectedAt: 1_700_000_020_000,
        updatedAt: 1_700_000_020_000,
      },
      {
        id: 'c_folder',
        entityType: 'bookmark',
        entityId: '100:1',
        field: 'folderId',
        reason: 'concurrent-edit',
        status: 'open',
        keptValue: 'guides',
        discardedValue: 'tools',
        keptUpdatedAt: 1_700_000_010_000,
        discardedUpdatedAt: 1_700_000_009_000,
        detectedAt: 1_700_000_020_000,
        updatedAt: 1_700_000_019_000,
      },
    ];

    render(
      <MergeConflictPanel
        conflicts={conflicts}
        bookmarks={[bookmark]}
        folders={FOLDERS}
        onResolveConflict={onResolve}
      />,
    );

    expect(screen.getByTestId('conflict-overview-text')).toHaveTextContent(
      '待处理 2 条 · 涉及 1 项',
    );
    expect(screen.getByTestId('conflict-kept-c_note')).toHaveTextContent('本机当前批注');
    expect(screen.getByTestId('conflict-discarded-c_note')).toHaveTextContent(
      '另一台设备的补充批注',
    );
    // folderId 解析为真实中文分类名，不暴露 raw ID
    expect(screen.getByTestId('conflict-kept-c_folder')).toHaveTextContent('教程攻略');
    expect(screen.getByTestId('conflict-discarded-c_folder')).toHaveTextContent('开源工具');

    await user.click(screen.getByTestId('conflict-append-c_note'));
    expect(onResolve).toHaveBeenCalledWith('c_note', 'append', undefined);

    await user.click(screen.getByTestId('conflict-restore-c_folder'));
    expect(onResolve).toHaveBeenCalledWith('c_folder', 'restore', undefined);
  });

  it('过期冲突默认禁用候选覆盖/追加，勾选确认后显式传 expectedFieldUpdatedAt；支持安全保留最新主值', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn().mockResolvedValue({
      id: 'c_stale',
      entityType: 'bookmark',
      entityId: '100:1',
      field: 'note',
      reason: 'concurrent-edit',
      status: 'resolved',
      resolution: 'keep',
      detectedAt: 1_700_000_020_000,
      resolvedAt: Date.now(),
      updatedAt: Date.now(),
    });

    const editedBookmark = makeBookmark('100:1', {
      note: '本地最新手写批注',
      updatedAt: 1_700_000_099_000,
      fieldTimestamps: { note: 1_700_000_099_000 },
    });

    const staleConflict: MergeConflictRecord = {
      id: 'c_stale',
      entityType: 'bookmark',
      entityId: '100:1',
      field: 'note',
      reason: 'concurrent-edit',
      status: 'open',
      keptValue: '旧版保留批注',
      discardedValue: '远端历史候选批注',
      keptUpdatedAt: 1_700_000_010_000,
      discardedUpdatedAt: 1_700_000_008_000,
      detectedAt: 1_700_000_020_000,
      updatedAt: 1_700_000_020_000,
    };

    render(
      <MergeConflictPanel
        conflicts={[staleConflict]}
        bookmarks={[editedBookmark]}
        folders={FOLDERS}
        onResolveConflict={onResolve}
      />,
    );

    expect(screen.getByTestId('conflict-stale-badge-c_stale')).toBeInTheDocument();
    expect(screen.getByTestId('conflict-kept-c_stale')).toHaveTextContent('本地最新手写批注');
    expect(screen.getByTestId('conflict-restore-c_stale')).toBeDisabled();
    expect(screen.getByTestId('conflict-append-c_stale')).toBeDisabled();

    // 勾选二次确认后启用
    await user.click(screen.getByTestId('stale-override-confirm-c_stale'));
    expect(screen.getByTestId('conflict-restore-c_stale')).toBeEnabled();
    expect(screen.getByTestId('conflict-append-c_stale')).toBeEnabled();

    // 安全保留最新主值并显式传 expectedFieldUpdatedAt
    await user.click(screen.getByTestId('conflict-keep-c_stale'));
    expect(onResolve).toHaveBeenCalledWith('c_stale', 'keep', {
      expectedFieldUpdatedAt: 1_700_000_099_000,
    });
  });

  it('批量「全部保留当前值」带内联二次确认并自动跳过过期冲突', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn().mockImplementation(async (id) => ({
      id,
      entityType: 'bookmark',
      entityId: '100:1',
      field: 'folderId',
      reason: 'concurrent-edit',
      status: 'resolved',
      resolution: 'keep',
      detectedAt: 1_700_000_020_000,
      resolvedAt: Date.now(),
      updatedAt: Date.now(),
    }));

    const bookmark = makeBookmark('100:1', {
      note: '已更新批注',
      fieldTimestamps: { note: 1_700_000_099_000, folderId: 1_700_000_010_000 },
    });

    const conflicts: MergeConflictRecord[] = [
      {
        id: 'c_fresh',
        entityType: 'bookmark',
        entityId: '100:1',
        field: 'folderId',
        reason: 'concurrent-edit',
        status: 'open',
        keptValue: 'guides',
        discardedValue: 'tools',
        keptUpdatedAt: 1_700_000_010_000,
        discardedUpdatedAt: 1_700_000_008_000,
        detectedAt: 1_700_000_020_000,
        updatedAt: 1_700_000_020_000,
      },
      {
        id: 'c_stale',
        entityType: 'bookmark',
        entityId: '100:1',
        field: 'note',
        reason: 'concurrent-edit',
        status: 'open',
        keptValue: '旧批注',
        discardedValue: '远端批注',
        keptUpdatedAt: 1_700_000_010_000,
        discardedUpdatedAt: 1_700_000_008_000,
        detectedAt: 1_700_000_020_000,
        updatedAt: 1_700_000_019_000,
      },
    ];

    render(
      <MergeConflictPanel
        conflicts={conflicts}
        bookmarks={[bookmark]}
        folders={FOLDERS}
        onResolveConflict={onResolve}
      />,
    );

    await user.click(screen.getByTestId('conflict-batch-keep-trigger'));
    expect(screen.getByTestId('batch-keep-confirm-bar')).toHaveTextContent('自动跳过');

    await user.click(screen.getByTestId('batch-keep-confirm-btn'));
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith('c_fresh', 'keep');
    expect(screen.getByTestId('conflict-inline-notice')).toHaveTextContent('已跳过 1 条');
  });

  it('旧代档案（displaced-old-incarnation）展示摘要并提供导出含快照恢复包与确认已核对', async () => {
    const user = userEvent.setup();
    const onExport = vi.fn();
    const onResolve = vi.fn().mockResolvedValue({
      id: 'c_old',
      entityType: 'bookmark',
      entityId: '100:1',
      field: 'lifecycle',
      reason: 'displaced-old-incarnation',
      status: 'resolved',
      resolution: 'keep',
      detectedAt: 1_700_000_020_000,
      resolvedAt: Date.now(),
      updatedAt: Date.now(),
    });

    const bookmark = makeBookmark('100:1');
    const conflict: MergeConflictRecord = {
      id: 'c_old',
      entityType: 'bookmark',
      entityId: '100:1',
      field: 'lifecycle',
      reason: 'displaced-old-incarnation',
      status: 'open',
      keptValue: { incarnationReplaced: true, recreatedAt: 1_700_000_050_000 },
      discardedValue: {
        title: '被替换的旧代标题',
        note: '旧代批注记录',
        tags: ['旧档'],
        snapshotMarkdown: '正文内容',
        snapshotRawCharCount: 420,
      },
      keptUpdatedAt: 1_700_000_050_000,
      discardedUpdatedAt: 1_700_000_010_000,
      detectedAt: 1_700_000_060_000,
      updatedAt: 1_700_000_060_000,
    };

    render(
      <MergeConflictPanel
        conflicts={[conflict]}
        bookmarks={[bookmark]}
        folders={FOLDERS}
        onResolveConflict={onResolve}
        onExportWithSnapshots={onExport}
      />,
    );

    expect(screen.getByText('含离线快照')).toBeInTheDocument();
    expect(screen.getByText(/旧代批注记录/)).toBeInTheDocument();

    await user.click(screen.getByTestId('conflict-export-snapshots-c_old'));
    expect(onExport).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('conflict-keep-c_old'));
    expect(onResolve).toHaveBeenCalledWith('c_old', 'keep', undefined);
  });

  it('无字段时钟的首次同步遗留冲突不会被误判为已过期，且支持「全部采纳候选版本」一键批量处理', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn().mockImplementation(async (id: string, resolution: string) => ({
      id,
      entityType: 'folder',
      entityId: 'guides',
      field: 'description',
      reason: 'ambiguous-legacy',
      status: 'resolved',
      resolution,
      detectedAt: 1_700_000_020_000,
      resolvedAt: Date.now(),
      updatedAt: Date.now(),
    }));

    // 模拟首次同步合并后，实体总 updatedAt = Math.max(本地, 远端) > keptUpdatedAt，但并无 fieldTimestamps 且值未变
    const folders: FolderRecord[] = [
      {
        id: 'guides',
        name: '教程攻略',
        description: '本地说明',
        order: 1,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_015_000,
      },
    ];
    const conflict: MergeConflictRecord = {
      id: 'c_legacy_fresh',
      entityType: 'folder',
      entityId: 'guides',
      field: 'description',
      reason: 'ambiguous-legacy',
      status: 'open',
      keptValue: '本地说明',
      discardedValue: '远端设备说明',
      keptUpdatedAt: 1_700_000_010_000,
      discardedUpdatedAt: 1_700_000_015_000,
      detectedAt: 1_700_000_020_000,
      updatedAt: 1_700_000_020_000,
    };

    render(
      <MergeConflictPanel
        conflicts={[conflict]}
        bookmarks={[]}
        folders={folders}
        onResolveConflict={onResolve}
      />,
    );

    // 不应误报「本机主值已更新」，两个批量按钮均应可用
    expect(screen.queryByTestId('conflict-stale-badge-c_legacy_fresh')).not.toBeInTheDocument();
    expect(screen.getByTestId('conflict-batch-keep-trigger')).toBeEnabled();
    expect(screen.getByTestId('conflict-batch-restore-trigger')).toBeEnabled();

    await user.click(screen.getByTestId('conflict-batch-restore-trigger'));
    expect(screen.getByTestId('batch-restore-confirm-bar')).toBeInTheDocument();
    await user.click(screen.getByTestId('batch-restore-confirm-btn'));

    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith('c_legacy_fresh', 'restore');
  });
});
