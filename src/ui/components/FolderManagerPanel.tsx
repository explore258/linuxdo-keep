import {
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  Lock,
  Merge,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { type DragEvent, useMemo, useState } from 'react';
import type { BookmarkRecord, FolderIconKey, FolderRecord, LocalRule } from '@/types';
import { Badge, Button, FolderIcon, Input } from '@/ui/components/ui/primitives';
import { FOLDER_ICON_GROUPS, resolveFolderIconKey } from '@/ui/lib/folder-icons';
import { cn } from '@/ui/lib/utils';

export interface FolderManagerPanelProps {
  folders: FolderRecord[];
  bookmarks: BookmarkRecord[];
  trashBookmarks?: BookmarkRecord[];
  rules?: LocalRule[];
  onCreateFolder: (input: {
    name: string;
    description: string;
    icon: FolderIconKey;
  }) => Promise<void>;
  onUpdateFolder: (
    folderId: string,
    patch: { name?: string; description?: string; icon?: FolderIconKey },
  ) => Promise<void>;
  onReorderFolders: (orderedFolderIds: string[]) => Promise<void>;
  onMergeOrDeleteFolder: (
    sourceFolderId: string,
    targetFolderId: string,
    mode: 'merge' | 'delete',
  ) => Promise<void>;
  onDeleteEmptyFolders: (folderIds: string[]) => Promise<void>;
}

function IconPickerGrid({
  selectedIcon,
  onSelect,
  onClose,
}: {
  selectedIcon: FolderIconKey;
  onSelect: (key: FolderIconKey) => void;
  onClose: () => void;
}) {
  return (
    <div
      data-testid="folder-icon-picker"
      className="mt-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 shadow-sm"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-medium text-[var(--text-secondary)]">
          选择分类图标（24 款极简线框图标）
        </span>
        <button
          type="button"
          aria-label="收起图标选择"
          onClick={onClose}
          className="rounded p-0.5 text-[var(--text-muted)] hover:bg-slate-200/60 hover:text-[var(--text-primary)] dark:hover:bg-white/[0.08] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="space-y-2.5">
        {FOLDER_ICON_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="mb-1 text-[10px] font-medium text-[var(--text-muted)]">
              {group.label}
            </div>
            <div className="grid grid-cols-6 gap-1 sm:grid-cols-8">
              {group.items.map(({ key, label, Icon }) => {
                const active = selectedIcon === key;
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`icon-option-${key}`}
                    aria-label={label}
                    title={label}
                    onClick={() => onSelect(key)}
                    className={cn(
                      'flex flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-1.5 text-[10px] transition-colors duration-120 cursor-pointer',
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                        : 'border-transparent bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="w-full truncate text-center leading-none">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function FolderManagerPanel({
  folders,
  bookmarks,
  trashBookmarks = [],
  rules = [],
  onCreateFolder,
  onUpdateFolder,
  onReorderFolders,
  onMergeOrDeleteFolder,
  onDeleteEmptyFolders,
}: FolderManagerPanelProps) {
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newIcon, setNewIcon] = useState<FolderIconKey>('folder');
  const [showNewIconPicker, setShowNewIconPicker] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');

  const [iconPickerFolderId, setIconPickerFolderId] = useState<string | null>(null);

  const [actionMode, setActionMode] = useState<{
    folderId: string;
    type: 'merge' | 'delete';
    targetFolderId: string;
  } | null>(null);

  const [confirmCleanupEmpty, setConfirmCleanupEmpty] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const activeCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bookmarks) {
      map.set(b.folderId, (map.get(b.folderId) ?? 0) + 1);
    }
    return map;
  }, [bookmarks]);

  const trashCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of trashBookmarks) {
      map.set(b.folderId, (map.get(b.folderId) ?? 0) + 1);
    }
    return map;
  }, [trashBookmarks]);

  const ruleCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rules) {
      map.set(r.targetFolderId, (map.get(r.targetFolderId) ?? 0) + 1);
    }
    return map;
  }, [rules]);

  const sortableFolders = useMemo(() => folders.filter((f) => !f.isSystem), [folders]);

  const emptyCleanableFolders = useMemo(
    () =>
      sortableFolders.filter(
        (f) =>
          (activeCounts.get(f.id) ?? 0) === 0 &&
          (trashCounts.get(f.id) ?? 0) === 0 &&
          (ruleCounts.get(f.id) ?? 0) === 0,
      ),
    [sortableFolders, activeCounts, trashCounts, ruleCounts],
  );

  const describedCount = useMemo(
    () => sortableFolders.filter((f) => Boolean(f.description?.trim())).length,
    [sortableFolders],
  );

  const newNameConflict = useMemo(() => {
    const trimmed = newName.trim().toLowerCase();
    if (!trimmed) return false;
    return folders.some((f) => f.name.trim().toLowerCase() === trimmed);
  }, [newName, folders]);

  const editNameConflict = useMemo(() => {
    if (!editingId) return false;
    const trimmed = editName.trim().toLowerCase();
    if (!trimmed) return false;
    return folders.some((f) => f.id !== editingId && f.name.trim().toLowerCase() === trimmed);
  }, [editingId, editName, folders]);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || newNameConflict) return;
    setBusy(true);
    setLocalError(null);
    try {
      await onCreateFolder({
        name: trimmed,
        description: newDescription.trim(),
        icon: newIcon,
      });
      setNewName('');
      setNewDescription('');
      setNewIcon('folder');
      setShowNewIconPicker(false);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (folder: FolderRecord) => {
    setActionMode(null);
    setIconPickerFolderId(null);
    setLocalError(null);
    setEditingId(folder.id);
    setEditName(folder.name);
    setEditDescription(folder.description ?? '');
  };

  const commitEdit = async (folder: FolderRecord) => {
    const trimmed = editName.trim();
    if (!trimmed || editNameConflict) return;
    setBusy(true);
    setLocalError(null);
    try {
      await onUpdateFolder(folder.id, {
        ...(folder.isSystem ? {} : { name: trimmed }),
        description: editDescription.trim(),
      });
      setEditingId(null);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSelectIcon = async (folderId: string, icon: FolderIconKey) => {
    setBusy(true);
    setLocalError(null);
    try {
      await onUpdateFolder(folderId, { icon });
      setIconPickerFolderId(null);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const moveFolderByOffset = async (folderId: string, delta: -1 | 1) => {
    const idx = sortableFolders.findIndex((f) => f.id === folderId);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= sortableFolders.length) return;
    const nextIds = sortableFolders.map((f) => f.id);
    const [moved] = nextIds.splice(idx, 1);
    if (!moved) return;
    nextIds.splice(nextIdx, 0, moved);
    setBusy(true);
    setLocalError(null);
    try {
      await onReorderFolders(nextIds);
    } finally {
      setBusy(false);
    }
  };

  const handleDragStart = (e: DragEvent, folderId: string) => {
    setDraggingId(folderId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', folderId);
  };

  const handleDragOver = (e: DragEvent, targetId: string) => {
    e.preventDefault();
    if (!draggingId || draggingId === targetId) return;
    e.dataTransfer.dropEffect = 'move';
    if (dragOverId !== targetId) {
      setDragOverId(targetId);
    }
  };

  const handleDrop = async (e: DragEvent, targetId: string) => {
    e.preventDefault();
    const sourceId = draggingId || e.dataTransfer.getData('text/plain');
    setDraggingId(null);
    setDragOverId(null);
    if (!sourceId || sourceId === targetId) return;

    const ids = sortableFolders.map((f) => f.id);
    const fromIdx = ids.indexOf(sourceId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;

    const [moved] = ids.splice(fromIdx, 1);
    if (!moved) return;
    ids.splice(toIdx, 0, moved);

    setBusy(true);
    setLocalError(null);
    try {
      await onReorderFolders(ids);
    } finally {
      setBusy(false);
    }
  };

  const openAction = (folder: FolderRecord, type: 'merge' | 'delete') => {
    setEditingId(null);
    setIconPickerFolderId(null);
    setLocalError(null);
    const defaultTarget =
      type === 'delete'
        ? 'inbox'
        : (folders.find((f) => f.id !== folder.id && !f.isSystem)?.id ?? 'inbox');
    setActionMode({
      folderId: folder.id,
      type,
      targetFolderId: defaultTarget,
    });
  };

  const commitAction = async () => {
    if (!actionMode) return;
    setBusy(true);
    setLocalError(null);
    try {
      await onMergeOrDeleteFolder(actionMode.folderId, actionMode.targetFolderId, actionMode.type);
      setActionMode(null);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCleanupEmpty = async () => {
    if (emptyCleanableFolders.length === 0) return;
    setBusy(true);
    setLocalError(null);
    try {
      await onDeleteEmptyFolders(emptyCleanableFolders.map((f) => f.id));
      setConfirmCleanupEmpty(false);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="folder-manager-panel" className="space-y-4">
      {/* 汇总指标 */}
      <div className="grid grid-cols-3 gap-3 text-xs">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="text-[var(--text-muted)]">分类目录总数</div>
          <div className="mt-1 text-base font-bold text-[var(--accent-text)]">{folders.length}</div>
          <div className="text-[11px] text-[var(--text-muted)]">
            含 1 个系统置顶 · {sortableFolders.length} 个可自定义排序
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="text-[var(--text-muted)]">已填写分类说明</div>
          <div className="mt-1 text-base font-bold">
            {describedCount} / {sortableFolders.length}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">说明会自动作为 AI 归类参考</div>
        </div>
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="text-[var(--text-muted)]">空闲分类</div>
          <div className="mt-1 text-base font-bold text-amber-600 dark:text-amber-400">
            {emptyCleanableFolders.length}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">0 篇收藏且未被规则引用</div>
        </div>
      </div>

      {/* 新建分类 */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-[var(--text-primary)]">新建分类</h2>
          <span className="text-[11px] text-[var(--text-muted)]">
            点击左侧图标可任选 24 款极简线框图标
          </span>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="new-folder-icon-btn"
            aria-label="选择新分类图标"
            title="选择图标"
            onClick={() => setShowNewIconPicker((v) => !v)}
            className="inline-flex h-8 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--accent-text)] transition-colors duration-120 hover:border-[var(--accent)] cursor-pointer"
          >
            <FolderIcon icon={newIcon} className="h-4 w-4" />
          </button>

          <Input
            data-testid="new-folder-name-input"
            aria-label="新分类名称"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleCreate();
            }}
            placeholder="分类名称，例如：美卡基建"
            className="w-40 sm:w-44"
          />

          <Input
            data-testid="new-folder-desc-input"
            aria-label="新分类说明"
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleCreate();
            }}
            placeholder="可选：分类说明（供 AI 归类参考，如海外卡、ITIN、邮箱）"
            className="min-w-[200px] flex-1"
          />

          <Button
            data-testid="create-folder-submit-btn"
            variant="primary"
            size="md"
            disabled={busy || !newName.trim() || newNameConflict}
            onClick={() => void handleCreate()}
          >
            <Plus className="h-3.5 w-3.5" />
            新建分类
          </Button>
        </div>

        {newNameConflict && (
          <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
            已存在同名分类，请换一个名称
          </p>
        )}

        {showNewIconPicker && (
          <IconPickerGrid
            selectedIcon={newIcon}
            onSelect={(key) => {
              setNewIcon(key);
              setShowNewIconPicker(false);
            }}
            onClose={() => setShowNewIconPicker(false)}
          />
        )}
      </div>

      {/* 分类列表与拖拽排序 */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-[var(--text-primary)]">分类目录管理与排序</h2>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              拖拽左侧手柄或点上下箭头调整展示顺序；点击图标可更换图标，点击编辑可改名或补充 AI
              归类说明
            </p>
          </div>

          {emptyCleanableFolders.length > 0 && (
            <Button
              data-testid="cleanup-empty-folders-btn"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => setConfirmCleanupEmpty((v) => !v)}
            >
              <Trash2 className="h-3 w-3 text-rose-500" />
              清理空闲分类 ({emptyCleanableFolders.length})
            </Button>
          )}
        </div>

        {localError && (
          <div className="mt-3 rounded-lg border border-rose-300/60 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            {localError}
          </div>
        )}

        {confirmCleanupEmpty && emptyCleanableFolders.length > 0 && (
          <div
            data-testid="cleanup-empty-folders-confirm"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
          >
            <div className="min-w-0 flex-1">
              将删除 <strong>{emptyCleanableFolders.length}</strong>{' '}
              个空分类（均无帖子且无规则引用）：
              <span className="ml-1 opacity-85">
                {emptyCleanableFolders.map((f) => f.name).join('、')}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                data-testid="confirm-cleanup-empty-folders-btn"
                variant="danger"
                size="xs"
                disabled={busy}
                onClick={() => void handleCleanupEmpty()}
              >
                确认清理
              </Button>
              <Button variant="ghost" size="xs" onClick={() => setConfirmCleanupEmpty(false)}>
                取消
              </Button>
            </div>
          </div>
        )}

        <ul className="mt-3 divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)]">
          {folders.map((folder) => {
            const count = activeCounts.get(folder.id) ?? 0;
            const trashCount = trashCounts.get(folder.id) ?? 0;
            const ruleCount = ruleCounts.get(folder.id) ?? 0;
            const isEditing = editingId === folder.id;
            const isPickingIcon = iconPickerFolderId === folder.id;
            const isActionOpen = actionMode?.folderId === folder.id;
            const sortableIdx = sortableFolders.findIndex((f) => f.id === folder.id);
            const canMoveUp = !folder.isSystem && sortableIdx > 0;
            const canMoveDown = !folder.isSystem && sortableIdx < sortableFolders.length - 1;
            const resolvedIcon = resolveFolderIconKey(folder.icon, folder.id);
            const isDragOver = dragOverId === folder.id && draggingId !== folder.id;

            return (
              <li
                key={folder.id}
                data-testid="folder-manager-row"
                data-folder-id={folder.id}
                data-folder-name={folder.name}
                data-folder-icon={resolvedIcon}
                draggable={!folder.isSystem && !isEditing && !isActionOpen}
                onDragStart={(e) => {
                  if (!folder.isSystem) handleDragStart(e, folder.id);
                }}
                onDragOver={(e) => {
                  if (!folder.isSystem) handleDragOver(e, folder.id);
                }}
                onDragLeave={() => {
                  if (dragOverId === folder.id) setDragOverId(null);
                }}
                onDrop={(e) => {
                  if (!folder.isSystem) void handleDrop(e, folder.id);
                }}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                className={cn(
                  'px-3 py-2.5 text-xs transition-colors duration-120',
                  draggingId === folder.id && 'opacity-45',
                  isDragOver && 'bg-[var(--accent-soft)] ring-1 ring-inset ring-[var(--accent)]',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {/* 左侧：拖拽手柄 / 系统锁 + 图标按钮 + 名称与说明 */}
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <div className="mt-1 flex shrink-0 items-center text-[var(--text-muted)]">
                      {folder.isSystem ? (
                        <span title="系统收件箱固定置顶">
                          <Lock className="h-3.5 w-3.5 opacity-55" />
                        </span>
                      ) : (
                        <span
                          title="拖拽调整分类顺序"
                          className="cursor-grab active:cursor-grabbing hover:text-[var(--text-primary)]"
                        >
                          <GripVertical className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      data-testid={`folder-icon-btn-${folder.id}`}
                      aria-label={`更换 ${folder.name} 图标`}
                      title="点击更换图标"
                      onClick={() => {
                        setActionMode(null);
                        setIconPickerFolderId((curr) => (curr === folder.id ? null : folder.id));
                      }}
                      className={cn(
                        'mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors duration-120 cursor-pointer',
                        isPickingIcon
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--accent-text)] hover:border-[var(--accent)]',
                      )}
                    >
                      <FolderIcon folderId={folder.id} icon={folder.icon} className="h-3.5 w-3.5" />
                    </button>

                    {isEditing ? (
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {folder.isSystem ? (
                            <span className="font-semibold text-[var(--text-primary)]">
                              {folder.name}
                            </span>
                          ) : (
                            <Input
                              autoFocus
                              data-testid={`edit-folder-name-${folder.id}`}
                              aria-label={`编辑分类名称 ${folder.name}`}
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitEdit(folder);
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                              className="h-7 w-44 text-xs"
                            />
                          )}
                          {editNameConflict && <Badge tone="rose">名称与已有分类重复</Badge>}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input
                            data-testid={`edit-folder-desc-${folder.id}`}
                            aria-label={`编辑分类说明 ${folder.name}`}
                            value={editDescription}
                            onChange={(e) => setEditDescription(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitEdit(folder);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            placeholder="可选：分类说明（供 AI 归类参考）"
                            className="h-7 min-w-[200px] flex-1 text-xs"
                          />
                          <Button
                            data-testid={`save-folder-edit-${folder.id}`}
                            variant="primary"
                            size="xs"
                            disabled={
                              busy || (!folder.isSystem && (!editName.trim() || editNameConflict))
                            }
                            onClick={() => void commitEdit(folder)}
                          >
                            <Check className="h-3 w-3" />
                            保存
                          </Button>
                          <Button variant="ghost" size="xs" onClick={() => setEditingId(null)}>
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {folder.name}
                          </span>
                          {folder.isSystem && <Badge tone="neutral">系统置顶</Badge>}
                          <Badge tone={count > 0 ? 'teal' : 'neutral'}>{count} 篇</Badge>
                          {trashCount > 0 && <Badge tone="neutral">回收站 {trashCount} 篇</Badge>}
                          {ruleCount > 0 && <Badge tone="indigo">{ruleCount} 条规则</Badge>}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                          {folder.description?.trim()
                            ? folder.description
                            : folder.isSystem
                              ? '新收藏尚未归类时默认进入此处'
                              : '未填写说明（可在编辑中补充，供 AI 归类参考）'}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* 右侧操作区 */}
                  {!isEditing && (
                    <div className="flex shrink-0 items-center gap-1">
                      {!folder.isSystem && (
                        <>
                          <Button
                            data-testid={`move-folder-up-${folder.id}`}
                            variant="ghost"
                            size="icon"
                            aria-label={`上移分类 ${folder.name}`}
                            title="上移"
                            disabled={busy || !canMoveUp}
                            onClick={() => void moveFolderByOffset(folder.id, -1)}
                            className="h-6 w-6"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            data-testid={`move-folder-down-${folder.id}`}
                            variant="ghost"
                            size="icon"
                            aria-label={`下移分类 ${folder.name}`}
                            title="下移"
                            disabled={busy || !canMoveDown}
                            onClick={() => void moveFolderByOffset(folder.id, 1)}
                            className="h-6 w-6"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}

                      <Button
                        data-testid={`edit-folder-btn-${folder.id}`}
                        variant="ghost"
                        size="xs"
                        aria-label={`编辑分类 ${folder.name}`}
                        disabled={busy}
                        onClick={() => startEdit(folder)}
                      >
                        <Pencil className="h-3 w-3" />
                        编辑
                      </Button>

                      {!folder.isSystem && folders.length > 1 && (
                        <Button
                          data-testid={`merge-folder-btn-${folder.id}`}
                          variant="ghost"
                          size="xs"
                          aria-label={`合并分类 ${folder.name}`}
                          disabled={busy}
                          onClick={() => openAction(folder, 'merge')}
                        >
                          <Merge className="h-3 w-3" />
                          合并
                        </Button>
                      )}

                      {!folder.isSystem && (
                        <Button
                          data-testid={`delete-folder-btn-${folder.id}`}
                          variant="ghost"
                          size="icon"
                          aria-label={`删除分类 ${folder.name}`}
                          title="删除分类"
                          disabled={busy}
                          onClick={() => openAction(folder, 'delete')}
                          className="h-6 w-6 text-[var(--text-muted)] hover:text-rose-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {/* 内联图标选择器 */}
                {isPickingIcon && (
                  <IconPickerGrid
                    selectedIcon={resolvedIcon}
                    onSelect={(key) => void handleSelectIcon(folder.id, key)}
                    onClose={() => setIconPickerFolderId(null)}
                  />
                )}

                {/* 内联合并 / 删除确认与迁移目标选择 */}
                {isActionOpen && actionMode && (
                  <div
                    data-testid={`folder-action-confirm-${folder.id}`}
                    className={cn(
                      'mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs',
                      actionMode.type === 'delete'
                        ? 'border-rose-200 bg-rose-50/80 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
                        : 'border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span>
                        {actionMode.type === 'merge'
                          ? `将「${folder.name}」合并到：`
                          : count + trashCount > 0 || ruleCount > 0
                            ? `删除「${folder.name}」并将其下 ${count + trashCount} 篇收藏${ruleCount > 0 ? `与 ${ruleCount} 条规则` : ''}迁至：`
                            : `确认删除空分类「${folder.name}」？`}
                      </span>
                      {(actionMode.type === 'merge' || count + trashCount > 0 || ruleCount > 0) && (
                        <select
                          data-testid={`folder-migrate-target-${folder.id}`}
                          aria-label={`选择 ${folder.name} 的迁移目标分类`}
                          value={actionMode.targetFolderId}
                          onChange={(e) =>
                            setActionMode((curr) =>
                              curr ? { ...curr, targetFolderId: e.target.value } : null,
                            )
                          }
                          className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
                        >
                          {folders
                            .filter((f) => f.id !== folder.id)
                            .map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name} ({activeCounts.get(f.id) ?? 0} 篇)
                              </option>
                            ))}
                        </select>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        data-testid={`confirm-folder-action-${folder.id}`}
                        variant={actionMode.type === 'delete' ? 'danger' : 'primary'}
                        size="xs"
                        disabled={busy}
                        onClick={() => void commitAction()}
                      >
                        {actionMode.type === 'merge' ? '确认合并' : '确认删除'}
                      </Button>
                      <Button variant="ghost" size="xs" onClick={() => setActionMode(null)}>
                        取消
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
