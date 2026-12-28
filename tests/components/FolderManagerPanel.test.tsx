import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkRecord, FolderRecord, LocalRule } from '@/types';
import { FolderManagerPanel } from '@/ui/components/FolderManagerPanel';

function makeFolder(
  id: string,
  name: string,
  order: number,
  extra: Partial<FolderRecord> = {},
): FolderRecord {
  return {
    id,
    name,
    order,
    createdAt: Date.now(),
    ...extra,
  };
}

function makeBookmark(id: string, folderId: string): BookmarkRecord {
  return {
    id,
    topicId: Number(id.split(':')[0]),
    postNumber: 1,
    url: `https://linux.do/t/topic/${id}`,
    title: `帖子 ${id}`,
    author: 'tester',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId,
    tags: [],
    summary: '',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'unread',
    aliveStatus: 'alive',
    hasSnapshot: false,
    snapshotSizeBytes: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

describe('FolderManagerPanel 分类管理面板', () => {
  const baseFolders: FolderRecord[] = [
    makeFolder('inbox', '待整理', 0, { isSystem: true, icon: 'folder-open' }),
    makeFolder('guides', '教程攻略', 1, { description: '实战教程', icon: 'book-open' }),
    makeFolder('tools', '开源工具', 2, { icon: 'terminal' }),
    makeFolder('empty_custom', '临时空类', 3, { icon: 'folder' }),
  ];

  const baseBookmarks: BookmarkRecord[] = [makeBookmark('1:1', 'guides')];
  const baseRules: LocalRule[] = [
    {
      id: 'r1',
      name: '工具规则',
      enabled: true,
      targetFolderId: 'tools',
      addTags: [],
      skipAi: true,
    },
  ];

  it('支持新建分类（含自选图标与说明）、重命名、更换图标、排序、合并、删除迁移与清理空分类', async () => {
    const user = userEvent.setup();
    const onCreateFolder = vi.fn().mockResolvedValue(undefined);
    const onUpdateFolder = vi.fn().mockResolvedValue(undefined);
    const onReorderFolders = vi.fn().mockResolvedValue(undefined);
    const onMergeOrDeleteFolder = vi.fn().mockResolvedValue(undefined);
    const onDeleteEmptyFolders = vi.fn().mockResolvedValue(undefined);

    render(
      <FolderManagerPanel
        folders={baseFolders}
        bookmarks={baseBookmarks}
        rules={baseRules}
        onCreateFolder={onCreateFolder}
        onUpdateFolder={onUpdateFolder}
        onReorderFolders={onReorderFolders}
        onMergeOrDeleteFolder={onMergeOrDeleteFolder}
        onDeleteEmptyFolders={onDeleteEmptyFolders}
      />,
    );

    expect(screen.getByTestId('folder-manager-panel')).toBeInTheDocument();
    expect(screen.getAllByTestId('folder-manager-row')).toHaveLength(4);
    expect(screen.getByText('1 条规则')).toBeInTheDocument();

    // 1. 新建分类：先选 wallet 图标再填名称与说明
    await user.click(screen.getByTestId('new-folder-icon-btn'));
    await user.click(screen.getByTestId('icon-option-wallet'));
    await user.type(screen.getByTestId('new-folder-name-input'), '美卡基建');
    await user.type(screen.getByTestId('new-folder-desc-input'), '海外银行卡与 ITIN');
    await user.click(screen.getByTestId('create-folder-submit-btn'));
    expect(onCreateFolder).toHaveBeenCalledWith({
      name: '美卡基建',
      description: '海外银行卡与 ITIN',
      icon: 'wallet',
    });

    // 2. 重命名并更新说明（重复名称会被禁止保存）
    await user.click(screen.getByTestId('edit-folder-btn-guides'));
    const nameInput = screen.getByTestId('edit-folder-name-guides');
    await user.clear(nameInput);
    await user.type(nameInput, '开源工具');
    expect(screen.getByText('名称与已有分类重复')).toBeInTheDocument();
    expect(screen.getByTestId('save-folder-edit-guides')).toBeDisabled();

    await user.clear(nameInput);
    await user.type(nameInput, '深度教程');
    const descInput = screen.getByTestId('edit-folder-desc-guides');
    await user.clear(descInput);
    await user.type(descInput, '高质量实战教程与排错');
    await user.click(screen.getByTestId('save-folder-edit-guides'));
    expect(onUpdateFolder).toHaveBeenCalledWith('guides', {
      name: '深度教程',
      description: '高质量实战教程与排错',
    });

    // 3. 点击分类图标更换为 globe
    await user.click(screen.getByTestId('folder-icon-btn-tools'));
    await user.click(screen.getByTestId('icon-option-globe'));
    expect(onUpdateFolder).toHaveBeenCalledWith('tools', { icon: 'globe' });

    // 4. 点击上移调整顺序（开源工具上移到教程攻略前面）
    await user.click(screen.getByTestId('move-folder-up-tools'));
    expect(onReorderFolders).toHaveBeenCalledWith(['tools', 'guides', 'empty_custom']);

    // 5. 合并分类：将「开源工具」合并到「教程攻略」
    await user.click(screen.getByTestId('merge-folder-btn-tools'));
    await user.selectOptions(screen.getByTestId('folder-migrate-target-tools'), 'guides');
    await user.click(screen.getByTestId('confirm-folder-action-tools'));
    expect(onMergeOrDeleteFolder).toHaveBeenCalledWith('tools', 'guides', 'merge');

    // 6. 删除非空分类时指定迁移目标
    await user.click(screen.getByTestId('delete-folder-btn-guides'));
    await user.selectOptions(screen.getByTestId('folder-migrate-target-guides'), 'tools');
    await user.click(screen.getByTestId('confirm-folder-action-guides'));
    expect(onMergeOrDeleteFolder).toHaveBeenCalledWith('guides', 'tools', 'delete');

    // 7. 清理空闲分类（仅包含无帖且无规则引用的 empty_custom）
    await user.click(screen.getByTestId('cleanup-empty-folders-btn'));
    await user.click(screen.getByTestId('confirm-cleanup-empty-folders-btn'));
    expect(onDeleteEmptyFolders).toHaveBeenCalledWith(['empty_custom']);
  });
});
