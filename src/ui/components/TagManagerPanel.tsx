import { Check, Merge, Pencil, Search, Tag, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { cleanTagText, computeTagStats } from '@/core/tags/normalize';
import type { BookmarkRecord } from '@/types';
import { Badge, Button, Input } from '@/ui/components/ui/primitives';
import { cn } from '@/ui/lib/utils';

export interface TagManagerPanelProps {
  bookmarks: BookmarkRecord[];
  onRenameOrMerge: (sourceTag: string, targetTag: string) => Promise<void>;
  onDeleteTags: (tags: string[]) => Promise<void>;
}

export function TagManagerPanel({
  bookmarks,
  onRenameOrMerge,
  onDeleteTags,
}: TagManagerPanelProps) {
  const [filterText, setFilterText] = useState('');
  const [onlyLowFreq, setOnlyLowFreq] = useState(false);
  const [editingTag, setEditingTag] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [mergingTag, setMergingTag] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState('');
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [busy, setBusy] = useState(false);

  const tagStats = useMemo(() => computeTagStats(bookmarks), [bookmarks]);
  const lowFreqTags = useMemo(() => tagStats.filter((item) => item.count === 1), [tagStats]);
  const totalRefs = useMemo(() => tagStats.reduce((sum, item) => sum + item.count, 0), [tagStats]);
  const avgPerBookmark = bookmarks.length > 0 ? (totalRefs / bookmarks.length).toFixed(1) : '0.0';

  const visibleStats = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return tagStats.filter((item) => {
      if (onlyLowFreq && item.count > 1) return false;
      if (q && !item.tag.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tagStats, filterText, onlyLowFreq]);

  const startRename = (tag: string) => {
    setMergingTag(null);
    setEditingTag(tag);
    setRenameValue(tag);
  };

  const commitRename = async () => {
    if (!editingTag) return;
    const cleaned = cleanTagText(renameValue);
    if (!cleaned || cleaned === editingTag) {
      setEditingTag(null);
      return;
    }
    setBusy(true);
    try {
      await onRenameOrMerge(editingTag, cleaned);
      setEditingTag(null);
      setRenameValue('');
    } finally {
      setBusy(false);
    }
  };

  const startMerge = (tag: string) => {
    setEditingTag(null);
    const firstCandidate = tagStats.find((s) => s.tag !== tag)?.tag ?? '';
    setMergingTag(tag);
    setMergeTarget(firstCandidate);
  };

  const commitMerge = async () => {
    if (!mergingTag || !mergeTarget || mergingTag === mergeTarget) return;
    setBusy(true);
    try {
      await onRenameOrMerge(mergingTag, mergeTarget);
      setMergingTag(null);
      setMergeTarget('');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOne = async (tag: string) => {
    setBusy(true);
    try {
      await onDeleteTags([tag]);
      if (editingTag === tag) setEditingTag(null);
      if (mergingTag === tag) setMergingTag(null);
    } finally {
      setBusy(false);
    }
  };

  const handleCleanupLowFreq = async () => {
    if (lowFreqTags.length === 0) return;
    setBusy(true);
    try {
      await onDeleteTags(lowFreqTags.map((item) => item.tag));
      setConfirmCleanup(false);
    } finally {
      setBusy(false);
    }
  };

  const renameWillMerge = useMemo(() => {
    if (!editingTag) return false;
    const cleaned = cleanTagText(renameValue).toLowerCase();
    if (!cleaned || cleaned === editingTag.toLowerCase()) return false;
    return tagStats.some((s) => s.tag.toLowerCase() === cleaned && s.tag !== editingTag);
  }, [editingTag, renameValue, tagStats]);

  return (
    <div data-testid="tag-manager-panel" className="space-y-4">
      {/* 汇总指标 */}
      <div className="grid grid-cols-3 gap-3 text-xs">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="text-[var(--text-muted)]">个人标签总数</div>
          <div className="mt-1 text-base font-bold tabular-nums text-[var(--accent-text)]">
            {tagStats.length}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">自动对齐大小写</div>
        </div>
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="text-[var(--text-muted)]">低频标签（仅 1 篇）</div>
          <div className="mt-1 text-base font-bold tabular-nums text-[var(--warning-text)]">
            {lowFreqTags.length}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">定期清理保持精炼</div>
        </div>
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="text-[var(--text-muted)]">平均每篇标签</div>
          <div className="mt-1 text-base font-bold tabular-nums text-[var(--text-primary)]">
            {avgPerBookmark}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">建议 2~4 个</div>
        </div>
      </div>

      {/* 工具与批量清理栏 */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-48">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <Input
                aria-label="筛选标签"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="筛选标签名…"
                className="pl-8 pr-7"
              />
              {filterText && (
                <button
                  type="button"
                  aria-label="清空标签筛选"
                  onClick={() => setFilterText('')}
                  className="absolute right-2 top-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setOnlyLowFreq(false)}
                className={cn(
                  'rounded-md px-2 py-1 font-medium transition cursor-pointer',
                  !onlyLowFreq
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                全部 ({tagStats.length})
              </button>
              <button
                type="button"
                onClick={() => setOnlyLowFreq(true)}
                className={cn(
                  'rounded-md px-2 py-1 font-medium transition cursor-pointer',
                  onlyLowFreq
                    ? 'bg-[var(--warning-soft)] text-[var(--warning-text)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                仅看低频 ({lowFreqTags.length})
              </button>
            </div>
          </div>

          {lowFreqTags.length > 0 && (
            <Button
              data-testid="cleanup-low-freq-tags-btn"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setConfirmCleanup((v) => !v)}
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
              清理低频标签 ({lowFreqTags.length})
            </Button>
          )}
        </div>

        {/* 内联二次确认清理低频标签 */}
        {confirmCleanup && lowFreqTags.length > 0 && (
          <div
            data-testid="cleanup-low-freq-confirm"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger-text)]"
          >
            <div className="min-w-0 flex-1">
              将从所有收藏中移除 <strong>{lowFreqTags.length}</strong> 个仅出现 1
              次的标签（不影响帖子本身）：
              <span className="ml-1 opacity-80">
                {lowFreqTags
                  .slice(0, 6)
                  .map((t) => `#${t.tag}`)
                  .join(' ')}
                {lowFreqTags.length > 6 ? ' …' : ''}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                data-testid="confirm-cleanup-low-freq-btn"
                variant="danger"
                size="xs"
                disabled={busy}
                onClick={() => void handleCleanupLowFreq()}
              >
                确认清理
              </Button>
              <Button variant="ghost" size="xs" onClick={() => setConfirmCleanup(false)}>
                取消
              </Button>
            </div>
          </div>
        )}

        {/* 标签列表 */}
        <div className="mt-4">
          {visibleStats.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-8 text-center text-xs text-[var(--text-muted)]">
              {tagStats.length === 0
                ? '当前还没有个人标签。你可以在精读页点击原帖标签一键转入，或开启 AI 分类自动生成。'
                : '没有符合筛选条件的标签'}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {visibleStats.map(({ tag, count }) => {
                const isEditing = editingTag === tag;
                const isMerging = mergingTag === tag;
                return (
                  <div
                    key={tag}
                    data-testid="tag-manager-row"
                    data-tag-name={tag}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <Tag className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      {isEditing ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input
                            autoFocus
                            aria-label={`重命名标签 ${tag}`}
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitRename();
                              if (e.key === 'Escape') setEditingTag(null);
                            }}
                            className="h-7 w-40 text-xs"
                          />
                          {renameWillMerge && (
                            <Badge tone="amber">已存在同名标签，保存后将自动合并</Badge>
                          )}
                          <Button
                            variant="primary"
                            size="xs"
                            disabled={busy}
                            onClick={() => void commitRename()}
                          >
                            <Check className="h-3 w-3" />
                            保存
                          </Button>
                          <Button variant="ghost" size="xs" onClick={() => setEditingTag(null)}>
                            取消
                          </Button>
                        </div>
                      ) : (
                        <>
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            #{tag}
                          </span>
                          <Badge tone={count > 1 ? 'teal' : 'neutral'}>{count} 篇</Badge>
                        </>
                      )}
                    </div>

                    {isMerging ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[var(--text-muted)]">合并到：</span>
                        <select
                          aria-label={`选择将 ${tag} 合并到的目标标签`}
                          value={mergeTarget}
                          onChange={(e) => setMergeTarget(e.target.value)}
                          className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                          {tagStats
                            .filter((s) => s.tag !== tag)
                            .map((s) => (
                              <option key={s.tag} value={s.tag}>
                                #{s.tag} ({s.count} 篇)
                              </option>
                            ))}
                        </select>
                        <Button
                          variant="primary"
                          size="xs"
                          disabled={busy || !mergeTarget}
                          onClick={() => void commitMerge()}
                        >
                          确认合并
                        </Button>
                        <Button variant="ghost" size="xs" onClick={() => setMergingTag(null)}>
                          取消
                        </Button>
                      </div>
                    ) : !isEditing ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          aria-label={`重命名 ${tag}`}
                          onClick={() => startRename(tag)}
                        >
                          <Pencil className="h-3 w-3" />
                          重命名
                        </Button>
                        {tagStats.length >= 2 && (
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            aria-label={`合并 ${tag}`}
                            onClick={() => startMerge(tag)}
                          >
                            <Merge className="h-3 w-3" />
                            合并
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          aria-label={`删除标签 ${tag}`}
                          className="hover:text-rose-600"
                          onClick={() => void handleDeleteOne(tag)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
