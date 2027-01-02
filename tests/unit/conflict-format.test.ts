import { describe, expect, it } from 'vitest';
import type { BookmarkRecord, FolderRecord, MergeConflictRecord } from '@/types';
import {
  buildConflictViewItems,
  computeTagDiff,
  detectConflictStale,
  filterConflictItems,
  formatConflictFieldLabel,
  formatConflictReason,
  formatConflictTime,
  formatConflictValue,
  getConflictActions,
  groupConflictsByEntity,
} from '@/ui/lib/conflict-format';

function makeFolder(id: string, name: string, extra: Partial<FolderRecord> = {}): FolderRecord {
  return {
    id,
    name,
    order: 1,
    createdAt: 1_700_000_000_000,
    ...extra,
  };
}

function makeBookmark(id: string, extra: Partial<BookmarkRecord> = {}): BookmarkRecord {
  return {
    id,
    topicId: Number(id.split(':')[0]) || 100,
    postNumber: Number(id.split(':')[1]) || 1,
    url: `https://linux.do/t/demo/${id}`,
    title: 'Linux.do 离线留档指南',
    author: 'alice',
    discourseCategory: '开发调优',
    discourseTags: [],
    folderId: 'guides',
    tags: ['指南', '备份'],
    summary: '一篇关于离线留档的指南',
    note: '本机当前批注',
    contentType: 'guide',
    timeliness: 'evergreen',
    extractedLinks: [],
    aiStatus: 'done',
    readStatus: 'read',
    aliveStatus: 'alive',
    starred: true,
    hasSnapshot: true,
    snapshotSizeBytes: 1024,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_010_000,
    fieldTimestamps: {
      note: 1_700_000_010_000,
      tags: 1_700_000_010_000,
      folderId: 1_700_000_010_000,
      readStatus: 1_700_000_010_000,
      starred: 1_700_000_010_000,
      deletedAt: 1_700_000_010_000,
    },
    ...extra,
  };
}

function makeConflict(overrides: Partial<MergeConflictRecord>): MergeConflictRecord {
  return {
    id: 'c_default',
    entityType: 'bookmark',
    entityId: '100:1',
    field: 'note',
    reason: 'concurrent-edit',
    status: 'open',
    keptValue: '本机当前批注',
    discardedValue: '远端候选批注',
    keptUpdatedAt: 1_700_000_010_000,
    discardedUpdatedAt: 1_700_000_008_000,
    detectedAt: 1_700_000_020_000,
    updatedAt: 1_700_000_020_000,
    ...overrides,
  };
}

describe('conflict-format 纯逻辑模块', () => {
  const folders: FolderRecord[] = [
    makeFolder('inbox', '待整理', { order: 0, isSystem: true }),
    makeFolder('guides', '教程攻略', { order: 1 }),
    makeFolder('tools', '开源工具', { order: 2 }),
  ];
  const folderMap = new Map(folders.map((f) => [f.id, f]));

  it('将时间、字段名与冲突原因转化为人类可读中文语义', () => {
    expect(formatConflictTime(undefined)).toBe('时间未知');
    expect(formatConflictTime(0)).toBe('时间未知');
    expect(formatConflictTime(1_700_000_000_000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

    expect(formatConflictFieldLabel('bookmark', 'folderId')).toBe('所属分类');
    expect(formatConflictFieldLabel('bookmark', 'readStatus')).toBe('阅读状态');
    expect(formatConflictFieldLabel('bookmark', 'note')).toBe('个人批注');
    expect(formatConflictFieldLabel('folder', 'description')).toBe('分类说明');

    expect(formatConflictReason('concurrent-edit').label).toBe('并发编辑');
    expect(formatConflictReason('remote-tombstone-vs-local-live').tone).toBe('rose');
    expect(formatConflictReason('displaced-old-incarnation').label).toBe('旧代档案保留');
  });

  it('格式化 bookmark 各类标量与复合字段，绝不暴露原始 ID 或裸 JSON', () => {
    expect(
      formatConflictValue({
        entityType: 'bookmark',
        field: 'folderId',
        reason: 'concurrent-edit',
        side: 'kept',
        value: 'tools',
        folderMap,
      }).primary,
    ).toBe('开源工具');

    expect(
      formatConflictValue({
        entityType: 'bookmark',
        field: 'folderId',
        reason: 'concurrent-edit',
        side: 'discarded',
        value: 'folder_missing_999',
        folderMap,
      }).primary,
    ).toBe('未知分类');

    expect(
      formatConflictValue({
        entityType: 'bookmark',
        field: 'readStatus',
        reason: 'concurrent-edit',
        side: 'kept',
        value: 'archived',
        folderMap,
      }).primary,
    ).toBe('已归档');

    expect(
      formatConflictValue({
        entityType: 'bookmark',
        field: 'starred',
        reason: 'concurrent-edit',
        side: 'kept',
        value: true,
        folderMap,
      }).primary,
    ).toBe('已加星标');

    expect(
      formatConflictValue({
        entityType: 'bookmark',
        field: 'deletedAt',
        reason: 'concurrent-edit',
        side: 'kept',
        value: undefined,
        folderMap,
      }).primary,
    ).toBe('活跃收藏');

    expect(
      formatConflictValue({
        entityType: 'bookmark',
        field: 'deletedAt',
        reason: 'concurrent-edit',
        side: 'discarded',
        value: 1_700_000_000_000,
        folderMap,
      }).primary,
    ).toMatch(/^回收站（\d{4}-\d{2}-\d{2} \d{2}:\d{2}）$/);

    const aiDisplay = formatConflictValue({
      entityType: 'bookmark',
      field: 'ai',
      reason: 'concurrent-edit',
      side: 'kept',
      value: { summary: '精炼摘要', contentType: 'tool', aiStatus: 'done' },
      folderMap,
    });
    expect(aiDisplay.kind).toBe('summary-list');
    expect(aiDisplay.lines).toContain('摘要：精炼摘要');
    expect(aiDisplay.lines).toContain('内容类型：工具脚本');

    const aliveDisplay = formatConflictValue({
      entityType: 'bookmark',
      field: 'aliveStatus',
      reason: 'concurrent-edit',
      side: 'kept',
      value: { aliveStatus: 'deleted', lastCheckedAt: 1_700_000_000_000 },
      folderMap,
    });
    expect(aliveDisplay.primary).toBe('原帖已删（404）');

    const metaDisplay = formatConflictValue({
      entityType: 'bookmark',
      field: 'meta',
      reason: 'concurrent-edit',
      side: 'kept',
      value: { title: '新标题', author: 'bob', discourseCategory: '前沿快讯' },
      folderMap,
    });
    expect(metaDisplay.lines).toContain('作者：@bob');
    expect(metaDisplay.lines).toContain('原板块：前沿快讯');
  });

  it('计算结构化标签 diff（完整数组与原子候选均准确区分新增/移除/保留）', () => {
    const fullDiff = computeTagDiff(['指南', '备份'], ['指南', '同步', '开源']);
    expect(fullDiff.isPartialCandidate).toBe(false);
    expect(fullDiff.unchanged).toEqual(['指南']);
    expect(fullDiff.added).toEqual(['同步', '开源']);
    expect(fullDiff.removed).toEqual(['备份']);

    const partialDiff = computeTagDiff(['指南'], { added: ['并发标签'] });
    expect(partialDiff.isPartialCandidate).toBe(true);
    expect(partialDiff.added).toEqual(['并发标签']);
    expect(partialDiff.removed).toEqual([]);
  });

  it('格式化 lifecycle（远端删除隔离与旧代档案）及 folder 字段', () => {
    const displaced = formatConflictValue({
      entityType: 'bookmark',
      field: 'lifecycle',
      reason: 'displaced-old-incarnation',
      side: 'discarded',
      value: {
        title: '旧版帖子标题',
        folderId: 'tools',
        tags: ['旧标签'],
        note: '旧版珍贵批注',
        snapshotMarkdown: '# 正文内容',
        snapshotRawCharCount: 320,
        priorConflicts: [{ id: 'old_1' }],
      },
      folderMap,
    });
    expect(displaced.hasSnapshot).toBe(true);
    expect(displaced.lines?.some((l) => l.includes('开源工具'))).toBe(true);
    expect(displaced.lines?.some((l) => l.includes('旧版珍贵批注'))).toBe(true);
    expect(displaced.lines?.some((l) => l.includes('320'))).toBe(true);

    const colorDisplay = formatConflictValue({
      entityType: 'folder',
      field: 'color',
      reason: 'concurrent-edit',
      side: 'kept',
      value: '#14b8a6',
      folderMap,
    });
    expect(colorDisplay.kind).toBe('color');
    expect(colorDisplay.colorHex).toBe('#14b8a6');

    const orderDisplay = formatConflictValue({
      entityType: 'folder',
      field: 'order',
      reason: 'concurrent-edit',
      side: 'kept',
      value: 2,
      folderMap,
    });
    expect(orderDisplay.primary).toBe('第 3 位');
  });

  it('精准检测过期冲突（isStale）并计算对应安全动作集合', () => {
    const freshBookmark = makeBookmark('100:1');
    const editedBookmark = makeBookmark('100:1', {
      note: '用户在收藏库里刚改的新批注',
      updatedAt: 1_700_000_050_000,
      fieldTimestamps: {
        ...freshBookmark.fieldTimestamps,
        note: 1_700_000_050_000,
      },
    });
    const noteConflict = makeConflict({ id: 'c_note', field: 'note' });

    const freshCheck = detectConflictStale(
      noteConflict,
      new Map([[freshBookmark.id, freshBookmark]]),
      folderMap,
    );
    expect(freshCheck.isStale).toBe(false);

    const staleCheck = detectConflictStale(
      noteConflict,
      new Map([[editedBookmark.id, editedBookmark]]),
      folderMap,
    );
    expect(staleCheck.isStale).toBe(true);
    expect(staleCheck.currentFieldTs).toBe(1_700_000_050_000);
    expect(staleCheck.currentValue).toBe('用户在收藏库里刚改的新批注');

    const staleActions = getConflictActions(
      noteConflict,
      new Map([[editedBookmark.id, editedBookmark]]),
      folderMap,
      staleCheck,
    );
    expect(staleActions.keepLabel).toBe('保留最新主值并结束冲突');
    expect(staleActions.canRestore).toBe(true);
    expect(staleActions.canAppend).toBe(true);

    const displacedConflict = makeConflict({
      id: 'c_displaced',
      field: 'lifecycle',
      reason: 'displaced-old-incarnation',
    });
    const displacedActions = getConflictActions(
      displacedConflict,
      new Map([[freshBookmark.id, freshBookmark]]),
      folderMap,
      { isStale: false, entityMissing: false },
    );
    expect(displacedActions.showExportWithSnapshots).toBe(true);
    expect(displacedActions.canRestore).toBe(false);
    expect(displacedActions.canKeep).toBe(true);
  });

  it('支持按实体分组、按状态/类型筛选与关键词搜索', () => {
    const bookmark = makeBookmark('100:1');
    const conflicts: MergeConflictRecord[] = [
      makeConflict({
        id: 'c1',
        entityType: 'bookmark',
        entityId: '100:1',
        field: 'note',
        updatedAt: 300,
      }),
      makeConflict({
        id: 'c2',
        entityType: 'bookmark',
        entityId: '100:1',
        field: 'folderId',
        keptValue: 'guides',
        discardedValue: 'tools',
        updatedAt: 200,
      }),
      makeConflict({
        id: 'c3',
        entityType: 'folder',
        entityId: 'tools',
        field: 'description',
        keptValue: '当前说明',
        discardedValue: '候选说明',
        updatedAt: 250,
      }),
      makeConflict({
        id: 'c4',
        entityType: 'bookmark',
        entityId: '100:1',
        field: 'starred',
        status: 'resolved',
        resolution: 'keep',
        resolvedAt: 400,
        updatedAt: 400,
      }),
    ];

    const items = buildConflictViewItems(conflicts, [bookmark], folders);
    const openAll = filterConflictItems(items, { status: 'open', entityType: 'all', query: '' });
    expect(openAll).toHaveLength(3);

    const groups = groupConflictsByEntity(openAll);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.entityId).toBe('100:1');
    expect(groups[0]?.items).toHaveLength(2);
    expect(groups[1]?.entityId).toBe('tools');

    const folderOnly = filterConflictItems(items, {
      status: 'open',
      entityType: 'folder',
      query: '',
    });
    expect(folderOnly).toHaveLength(1);
    expect(folderOnly[0]?.entityTitle).toBe('开源工具');

    const searchTools = filterConflictItems(items, {
      status: 'open',
      entityType: 'all',
      query: '开源工具',
    });
    expect(searchTools).toHaveLength(2); // bookmark folderId discardedValue=开源工具 + folder tools
  });
});
