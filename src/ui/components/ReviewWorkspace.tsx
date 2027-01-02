import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FolderPlus,
  Layers,
  Plus,
  SkipForward,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { getSuggestionVersion } from '@/core/db/repository';
import { cleanTagText } from '@/core/tags/normalize';
import type { BookmarkRecord, FolderRecord, ReaderParagraphIndent } from '@/types';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import { ReadingFallback } from '@/ui/components/ReadingFallback';
import { Badge, Button, FolderIcon, Input, SnapshotSkeleton } from '@/ui/components/ui/primitives';
import { buildFloorLabel } from '@/ui/lib/topic-grouping';
import { CONTENT_TYPE_LABELS, cn, formatBookmarkSource, formatShortDate } from '@/ui/lib/utils';

export interface ReviewDraft {
  bookmarkId: string;
  suggestionVersion: string;
  overrideFolderId: string; // '' means follow suggestion (create if new)
  tags: string[];
  summary: string;
  dirty: boolean;
}

export function createInitialReviewDraft(
  bookmark: BookmarkRecord,
  folders: FolderRecord[],
): ReviewDraft {
  const suggestion = bookmark.aiSuggestion;
  const matched = suggestion?.folderName.trim()
    ? folders.find(
        (f) => f.name.trim().toLowerCase() === suggestion.folderName.trim().toLowerCase(),
      )
    : undefined;
  return {
    bookmarkId: bookmark.id,
    suggestionVersion: getSuggestionVersion(suggestion),
    overrideFolderId: matched ? matched.id : '',
    tags: [...(suggestion?.tags ?? bookmark.tags ?? [])],
    summary: suggestion?.summary ?? bookmark.summary ?? '',
    dirty: false,
  };
}

export function isDraftEffectivelyDirty(
  draft: ReviewDraft | undefined,
  bookmark: BookmarkRecord,
  folders: FolderRecord[],
): boolean {
  if (!draft) return false;
  if (draft.dirty) return true;
  const base = createInitialReviewDraft(bookmark, folders);
  if (draft.overrideFolderId !== base.overrideFolderId) return true;
  if (draft.summary !== base.summary) return true;
  if (draft.tags.length !== base.tags.length) return true;
  return draft.tags.some((t, i) => t !== base.tags[i]);
}

export interface ReviewSessionSummary {
  appliedCount: number;
  skippedCount: number;
  createdFolders: string[];
  lastTargetFolderId?: string;
}

export interface ReviewWorkspaceProps {
  bookmark: BookmarkRecord | null;
  folders: FolderRecord[];
  snapshotMarkdown: string;
  snapshotLoading: boolean;
  hideImages: boolean;
  paragraphIndent?: ReaderParagraphIndent;
  queueCount: number;
  hasActiveFilter: boolean;
  busy: boolean;
  draft: ReviewDraft | undefined;
  sessionSummary: ReviewSessionSummary | null;
  undoBar?: React.ReactNode;
  hasReturnView: boolean;
  showBackToList?: boolean;
  pendingDirtyAction: { label: string; onConfirm: () => void } | null;
  onUpdateDraft: (bookmarkId: string, next: ReviewDraft) => void;
  onDiscardDraft: (bookmarkId: string) => void;
  onApprove: (bookmark: BookmarkRecord, draft: ReviewDraft) => Promise<void>;
  onSkip: (bookmark: BookmarkRecord) => void;
  onDismiss: (bookmark: BookmarkRecord) => Promise<void>;
  onClearFilter: () => void;
  onViewBatchBookmarks: () => void;
  onReturnToReading: () => void;
  onBackToList?: () => void;
  onOpenRecovery: () => void;
  onResolvePendingDirty: (mode: 'save' | 'discard' | 'cancel') => Promise<void>;
  onOpenOriginal: (bookmark: BookmarkRecord) => void;
}

export function ReviewWorkspace({
  bookmark,
  folders,
  snapshotMarkdown,
  snapshotLoading,
  hideImages,
  paragraphIndent,
  queueCount,
  hasActiveFilter,
  busy,
  draft,
  sessionSummary,
  undoBar,
  hasReturnView,
  showBackToList = false,
  pendingDirtyAction,
  onUpdateDraft,
  onDiscardDraft,
  onApprove,
  onSkip,
  onDismiss,
  onClearFilter,
  onViewBatchBookmarks,
  onReturnToReading,
  onBackToList,
  onOpenRecovery,
  onResolvePendingDirty,
  onOpenOriginal,
}: ReviewWorkspaceProps) {
  const [newTagText, setNewTagText] = useState('');
  const [snapshotExpanded, setSnapshotExpanded] = useState(true);
  const [skipHint, setSkipHint] = useState<string | null>(null);
  const [confirmDismissSingle, setConfirmDismissSingle] = useState(false);

  const foldersMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  if (!bookmark) {
    if (hasActiveFilter) {
      return (
        <div
          data-testid="review-workspace-empty"
          className="flex min-w-0 flex-1 flex-col items-center justify-center p-4 sm:p-8"
        >
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-5 text-center sm:p-6">
            <Sparkles className="mx-auto h-6 w-6 text-[var(--accent-text)]" />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              当前筛选条件下没有待审核建议
            </h2>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              可清除搜索词或标签筛选以查看其余待审核项。
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {showBackToList && onBackToList && (
                <Button
                  data-testid="review-back-to-list-btn"
                  variant="outline"
                  size="md"
                  onClick={onBackToList}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  返回审核列表
                </Button>
              )}
              <Button
                data-testid="review-clear-filter-btn"
                variant="primary"
                size="md"
                onClick={onClearFilter}
              >
                清除筛选条件
              </Button>
              {hasReturnView && (
                <Button variant="outline" size="md" onClick={onReturnToReading}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  回到原阅读位置
                </Button>
              )}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        data-testid="review-workspace-complete"
        className="flex min-w-0 flex-1 flex-col items-center justify-center p-4 sm:p-8"
      >
        <div className="w-full max-w-md space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-5 text-center shadow-2xs sm:p-6">
          <CheckCircle2 className="mx-auto h-7 w-7 text-[var(--emerald-text)]" />
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
            {sessionSummary ? '本批待审核建议已处理完毕' : '暂无待审核的 AI 建议'}
          </h2>
          {sessionSummary ? (
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              本会话已采纳{' '}
              <strong className="text-[var(--text-primary)]">{sessionSummary.appliedCount}</strong>{' '}
              条
              {sessionSummary.createdFolders.length > 0 &&
                `，新建分类：${sessionSummary.createdFolders.join('、')}`}
              {sessionSummary.skippedCount > 0 && `，跳过 ${sessionSummary.skippedCount} 条`}。
            </p>
          ) : (
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              可在「待整理」目录点击一键 AI 整理，或等待新收藏自动进入队列。
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {showBackToList && onBackToList && (
              <Button
                data-testid="review-back-to-list-btn"
                variant="outline"
                size="md"
                onClick={onBackToList}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                返回审核列表
              </Button>
            )}
            {sessionSummary && sessionSummary.appliedCount > 0 && (
              <Button
                data-testid="review-view-batch-btn"
                variant="primary"
                size="md"
                onClick={onViewBatchBookmarks}
              >
                查看本批收藏
              </Button>
            )}
            {hasReturnView && (
              <Button
                data-testid="review-complete-return-btn"
                variant={sessionSummary && sessionSummary.appliedCount > 0 ? 'outline' : 'primary'}
                size="md"
                onClick={onReturnToReading}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                回到原阅读位置
              </Button>
            )}
          </div>
          {undoBar && <div className="pt-2 text-left">{undoBar}</div>}
        </div>
      </div>
    );
  }

  const suggestion = bookmark.aiSuggestion;
  const activeDraft = draft ?? createInitialReviewDraft(bookmark, folders);
  const currentFolder = foldersMap.get(bookmark.folderId);
  const suggestedFolderTrimmed = suggestion?.folderName.trim() ?? '';
  const suggestedMatched = suggestedFolderTrimmed
    ? folders.find((f) => f.name.trim().toLowerCase() === suggestedFolderTrimmed.toLowerCase())
    : undefined;
  const isSuggestedNewFolder = Boolean(suggestedFolderTrimmed && !suggestedMatched);
  const isSuggestedEmpty = Boolean(suggestion && !suggestedFolderTrimmed);

  const selectedFolder = activeDraft.overrideFolderId
    ? foldersMap.get(activeDraft.overrideFolderId)
    : undefined;
  const willCreateNewFolder = !activeDraft.overrideFolderId && isSuggestedNewFolder;
  const isEmptyBlocked = !activeDraft.overrideFolderId && isSuggestedEmpty;

  const isDirty = isDraftEffectivelyDirty(activeDraft, bookmark, folders);
  const currentSuggestionVersion = getSuggestionVersion(suggestion);
  const isDraftConflicted = Boolean(
    draft &&
      suggestion &&
      draft.suggestionVersion &&
      draft.suggestionVersion !== currentSuggestionVersion,
  );

  // 计算标签增删对照（用文字标明「新增 / 移除 / 保留」，不单靠颜色）
  const currentTagLower = new Set(bookmark.tags.map((t) => t.toLowerCase()));
  const draftTagLower = new Set(activeDraft.tags.map((t) => t.toLowerCase()));
  const removedTags = bookmark.tags.filter((t) => !draftTagLower.has(t.toLowerCase()));

  const updateField = (patch: Partial<ReviewDraft>) => {
    onUpdateDraft(bookmark.id, {
      ...activeDraft,
      ...patch,
      dirty: true,
    });
  };

  const handleAddTag = () => {
    const cleaned = cleanTagText(newTagText);
    if (!cleaned) return;
    if (activeDraft.tags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setNewTagText('');
      return;
    }
    if (activeDraft.tags.length >= 8) return;
    updateField({ tags: [...activeDraft.tags, cleaned] });
    setNewTagText('');
  };

  const handleSkipClick = () => {
    if (queueCount <= 1) {
      setSkipHint('当前仅剩 1 条待审核，跳过保留待审状态且不会循环提交。');
      return;
    }
    setSkipHint(null);
    setConfirmDismissSingle(false);
    onSkip(bookmark);
  };

  return (
    <div
      data-testid="review-workspace"
      data-bookmark-id={bookmark.id}
      data-reader-indent={paragraphIndent}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--bg-surface)]"
    >
      {/* 审核工作台顶栏：单篇主操作紧贴列表分隔线锚定左上，连续处理坐标稳定不跳 */}
      <header className="flex min-h-[58px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {showBackToList && onBackToList && (
            <Button
              data-testid="review-back-to-list-btn"
              variant="outline"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              aria-label="返回审核列表"
              onClick={onBackToList}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回审核列表
            </Button>
          )}
          <Button
            data-testid="review-approve-btn"
            variant="primary"
            size="md"
            className="min-w-[104px] shrink-0 justify-center whitespace-nowrap"
            disabled={busy || !suggestion || isEmptyBlocked || isDraftConflicted}
            title={
              isDraftConflicted
                ? 'AI 建议已更新，请先放弃旧草稿再核对采纳'
                : isEmptyBlocked
                  ? '建议分类为空，请先选择已有分类'
                  : queueCount > 1
                    ? '采纳当前修改并切到下一条（不重跑模型）'
                    : '采纳当前修改（不重跑模型）'
            }
            onClick={() => {
              setSkipHint(null);
              void onApprove(bookmark, activeDraft);
            }}
          >
            <Check className="h-4 w-4 shrink-0" />
            {busy ? '写入中…' : isDirty ? '改后采纳' : queueCount > 1 ? '采纳并下一条' : '采纳'}
          </Button>
          <Button
            data-testid="review-skip-btn"
            variant="ghost"
            size="md"
            className="shrink-0 whitespace-nowrap"
            disabled={busy}
            title="保留待审核状态并跳到下一条"
            onClick={handleSkipClick}
          >
            <SkipForward className="h-3.5 w-3.5" />
            跳过
          </Button>
          <span
            aria-hidden="true"
            className="mx-1 hidden h-4 w-px bg-[var(--border-strong)] sm:inline-block"
          />
          {confirmDismissSingle ? (
            <div className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-[var(--danger-text)]/40 bg-[var(--danger-soft)] px-2 py-1">
              <span className="text-[11px] text-[var(--danger-text)] whitespace-nowrap">
                仅忽略建议，保留收藏
              </span>
              <Button
                data-testid="review-dismiss-confirm-btn"
                variant="danger"
                size="xs"
                disabled={busy}
                onClick={() => {
                  setConfirmDismissSingle(false);
                  void onDismiss(bookmark);
                }}
              >
                确认忽略
              </Button>
              <Button variant="ghost" size="xs" onClick={() => setConfirmDismissSingle(false)}>
                取消
              </Button>
            </div>
          ) : (
            <Button
              data-testid="review-dismiss-btn"
              variant="outline"
              size="md"
              className="shrink-0 whitespace-nowrap"
              disabled={busy}
              onClick={() => setConfirmDismissSingle(true)}
            >
              <X className="h-3.5 w-3.5" />
              忽略
            </Button>
          )}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {bookmark.postNumber > 1 ? (
            <Badge tone="neutral">
              <Layers className="h-3 w-3" />
              {buildFloorLabel(bookmark.postNumber)}
            </Badge>
          ) : (
            <Badge tone="neutral">主楼</Badge>
          )}
          {suggestion &&
            (typeof suggestion.confidence === 'number' && Number.isFinite(suggestion.confidence) ? (
              <Badge
                tone={
                  suggestion.confidence >= 0.9
                    ? 'emerald'
                    : suggestion.confidence < 0.8
                      ? 'amber'
                      : 'neutral'
                }
              >
                置信度 {Math.round(suggestion.confidence * 100)}%
              </Badge>
            ) : (
              <Badge tone="neutral">置信度 未知</Badge>
            ))}
          {isDirty && (
            <Badge tone="amber" data-testid="review-draft-dirty-badge">
              草稿未保存
            </Badge>
          )}
          <a
            href={bookmark.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onOpenOriginal(bookmark)}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] whitespace-nowrap"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            原帖
          </a>
        </div>
      </header>

      {/* 旧草稿与新 AI 建议版本冲突提示（严禁自动套用旧草稿覆盖新建议） */}
      {isDraftConflicted && (
        <div
          data-testid="review-draft-conflict-banner"
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-300/60 bg-[var(--danger-soft)] px-4 py-2 text-xs text-[var(--danger-text)] sm:px-6"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            该条 AI 建议已被更新，旧草稿不会自动套用。请核对最新建议或放弃旧草稿后重新编辑。
          </span>
          <Button
            data-testid="review-discard-stale-draft-btn"
            variant="outline"
            size="xs"
            onClick={() => onDiscardDraft(bookmark.id)}
          >
            放弃旧草稿
          </Button>
        </div>
      )}

      {/* 未保存草稿拦截确认条（切篇/筛选/离开时绝不静默丢稿） */}
      {pendingDirtyAction && (
        <div
          data-testid="review-dirty-guard"
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300/60 bg-[var(--warning-soft)] px-4 py-2 text-xs text-[var(--warning-text)] sm:px-6"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            当前有未保存的审核修改，{pendingDirtyAction.label}？
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              data-testid="review-dirty-save-btn"
              variant="primary"
              size="xs"
              disabled={busy || !suggestion || isEmptyBlocked}
              onClick={() => void onResolvePendingDirty('save')}
            >
              保存并继续
            </Button>
            <Button
              data-testid="review-dirty-discard-btn"
              variant="outline"
              size="xs"
              onClick={() => void onResolvePendingDirty('discard')}
            >
              放弃草稿
            </Button>
            <Button
              data-testid="review-dirty-cancel-btn"
              variant="ghost"
              size="xs"
              onClick={() => void onResolvePendingDirty('cancel')}
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {skipHint && (
        <div
          data-testid="review-skip-hint"
          className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-1.5 text-xs text-[var(--text-secondary)] sm:px-6"
        >
          {skipHint}
        </div>
      )}

      {/* 主滚动区：标题元数据 + 三列对照表单 + 本楼离线正文预览 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <div className="mx-auto max-w-4xl space-y-5">
          {/* 帖子头信息 */}
          <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-4">
            <h1 className="text-[20px] font-semibold leading-snug text-[var(--text-primary)]">
              {bookmark.title}
            </h1>
            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
              <span>作者：@{bookmark.author}</span>
              <span>来源：{formatBookmarkSource(bookmark.source)}</span>
              {bookmark.postCreatedAt && (
                <span>发帖于 {formatShortDate(bookmark.postCreatedAt)}</span>
              )}
              <span>收藏于 {new Date(bookmark.createdAt).toLocaleString('zh-CN')}</span>
              {bookmark.readStatus === 'unread' && (
                <Badge tone="teal">未读（审核浏览不会自动标已读）</Badge>
              )}
              {bookmark.note?.trim() && <Badge tone="neutral">保留个人批注</Badge>}
            </div>
          </div>

          {!suggestion ? (
            <div className="rounded-xl border border-[var(--warning-text)]/30 bg-[var(--warning-soft)] p-4 text-xs text-[var(--warning-text)]">
              该条记录处于待审核状态但缺少 AI 建议载荷，无法直接采纳；可选择忽略建议保留原收藏。
            </div>
          ) : (
            <div
              data-testid="review-diff-table"
              className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
            >
              {/* 宽屏三列表头（窄屏自动上下堆叠） */}
              <div className="hidden grid-cols-[100px_1fr_1.2fr] gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-4 py-2 text-[11px] font-semibold text-[var(--text-muted)] sm:grid">
                <div>字段</div>
                <div>当前值</div>
                <div>AI 建议（可直接修改后采纳）</div>
              </div>

              {/* 1. 目标分类 */}
              <div className="grid grid-cols-1 gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:grid-cols-[100px_1fr_1.2fr] sm:gap-4">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">目标分类</div>
                <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <FolderIcon
                    folderId={currentFolder?.id ?? bookmark.folderId}
                    icon={currentFolder?.icon}
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                  />
                  <span>{currentFolder?.name ?? '待整理'}</span>
                </div>
                <div className="space-y-1.5">
                  <select
                    data-testid="review-folder-select"
                    aria-label="审核目标分类"
                    value={activeDraft.overrideFolderId}
                    onChange={(e) => updateField({ overrideFolderId: e.target.value })}
                    className="h-8 w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="">
                      {isSuggestedEmpty
                        ? '建议分类为空（请选择已有分类）'
                        : isSuggestedNewFolder
                          ? `新建并归入：${suggestedFolderTrimmed}（将新建目录）`
                          : `采用建议：${suggestedFolderTrimmed}`}
                    </option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        归入已有：{f.name}
                      </option>
                    ))}
                  </select>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {willCreateNewFolder && (
                      <Badge tone="amber" data-testid="review-will-create-badge">
                        <FolderPlus className="h-3 w-3" />
                        将新建目录：{suggestedFolderTrimmed}
                      </Badge>
                    )}
                    {isEmptyBlocked && (
                      <Badge tone="rose" data-testid="review-empty-folder-warning">
                        <AlertTriangle className="h-3 w-3" />
                        空目录不可采纳，请改选已有分类
                      </Badge>
                    )}
                    {selectedFolder && selectedFolder.id !== bookmark.folderId && (
                      <Badge tone="teal">改为已有：{selectedFolder.name}</Badge>
                    )}
                  </div>
                </div>
              </div>

              {/* 2. 个人标签 */}
              <div className="grid grid-cols-1 gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:grid-cols-[100px_1fr_1.2fr] sm:gap-4">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">个人标签</div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {bookmark.tags.length === 0 ? (
                    <span className="text-[var(--text-muted)]">暂无个人标签</span>
                  ) : (
                    bookmark.tags.map((tag) => {
                      const removed = removedTags.includes(tag);
                      return (
                        <span
                          key={tag}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-[var(--radius-chip)] px-1.5 py-0.5 text-[11px]',
                            removed
                              ? 'bg-[var(--danger-soft)] text-[var(--danger-text)] line-through'
                              : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]',
                          )}
                        >
                          <span className={cn(removed && 'line-through')}>#{tag}</span>
                          {removed && <span className="text-[10px]">移除</span>}
                        </span>
                      );
                    })
                  )}
                </div>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeDraft.tags.map((tag) => {
                      const isNew = !currentTagLower.has(tag.toLowerCase());
                      return (
                        <span
                          key={tag}
                          data-testid="review-draft-tag"
                          className={cn(
                            'inline-flex items-center gap-1 rounded-[var(--radius-chip)] px-2 py-0.5 text-[11px] font-medium ring-1',
                            isNew
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] ring-[var(--accent)]/40'
                              : 'bg-[var(--bg-surface)] text-[var(--text-primary)] ring-[var(--border-subtle)]',
                          )}
                        >
                          <Tag className="h-2.5 w-2.5 opacity-70" />
                          <span>#{tag}</span>
                          {isNew && <span className="text-[10px]">新增</span>}
                          <button
                            type="button"
                            aria-label={`移除建议标签 ${tag}`}
                            onClick={() =>
                              updateField({
                                tags: activeDraft.tags.filter((t) => t !== tag),
                              })
                            }
                            className="ml-0.5 text-[var(--text-muted)] hover:text-[var(--danger-text)] cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Input
                      data-testid="review-add-tag-input"
                      value={newTagText}
                      onChange={(e) => setNewTagText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddTag();
                        }
                      }}
                      placeholder="补充标签回车添加（最多 8 个）"
                      className="h-7 flex-1 text-xs"
                    />
                    <Button size="xs" variant="outline" onClick={handleAddTag}>
                      <Plus className="h-3 w-3" />
                      添加
                    </Button>
                  </div>
                </div>
              </div>

              {/* 3. 内容摘要 */}
              <div className="grid grid-cols-1 gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:grid-cols-[100px_1fr_1.2fr] sm:gap-4">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">内容摘要</div>
                <div className="break-words text-xs leading-relaxed text-[var(--text-secondary)]">
                  {bookmark.summary || <span className="text-[var(--text-muted)]">暂无</span>}
                </div>
                <div>
                  <textarea
                    data-testid="review-summary-input"
                    aria-label="审核摘要编辑"
                    rows={3}
                    value={activeDraft.summary}
                    onChange={(e) => updateField({ summary: e.target.value })}
                    placeholder="编辑采纳后的摘要内容…"
                    className="w-full resize-y rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>

              {/* 4. 将随建议同步更新的结构化元信息（类型 / 时效 / 外链） */}
              <div className="grid grid-cols-1 gap-2.5 px-4 py-3 sm:grid-cols-[100px_1fr_1.2fr] sm:gap-4">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">附加元数据</div>
                <div className="text-xs text-[var(--text-muted)]">
                  {CONTENT_TYPE_LABELS[bookmark.contentType]} ·{' '}
                  {bookmark.timeliness === 'time-sensitive' ? '限时内容' : '长期有效'} · 外链{' '}
                  {bookmark.extractedLinks?.length ?? 0} 条
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <Badge tone="neutral">{CONTENT_TYPE_LABELS[suggestion.contentType]}</Badge>
                  <Badge tone={suggestion.timeliness === 'time-sensitive' ? 'amber' : 'neutral'}>
                    {suggestion.timeliness === 'time-sensitive' ? '限时内容' : '长期有效'}
                  </Badge>
                  <Badge tone="neutral">外链 {suggestion.extractedLinks?.length ?? 0} 条</Badge>
                  {suggestion.estimatedTokens && (
                    <Badge tone="neutral">~{suggestion.estimatedTokens} tokens</Badge>
                  )}
                </div>
              </div>

              {isDirty && (
                <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs">
                  <Button
                    data-testid="review-reset-draft-btn"
                    variant="ghost"
                    size="xs"
                    onClick={() => onDiscardDraft(bookmark.id)}
                  >
                    还原为原始 AI 建议
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* 本楼离线正文快照预览（审核浏览不自动标已读） */}
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50">
            <button
              type="button"
              data-testid="review-snapshot-toggle"
              aria-expanded={snapshotExpanded}
              onClick={() => setSnapshotExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span>本楼离线正文快照预览</span>
              <span className="inline-flex items-center gap-1 text-[11px] font-normal text-[var(--text-muted)]">
                {snapshotExpanded ? (
                  <>
                    收起
                    <ChevronUp className="h-3.5 w-3.5" />
                  </>
                ) : (
                  <>
                    展开
                    <ChevronDown className="h-3.5 w-3.5" />
                  </>
                )}
              </span>
            </button>
            {snapshotExpanded && (
              <div className="border-t border-[var(--border-subtle)] px-5 py-4">
                {snapshotLoading ? (
                  <SnapshotSkeleton />
                ) : snapshotMarkdown ? (
                  <MarkdownRenderer
                    markdown={snapshotMarkdown}
                    idPrefix={`review-${bookmark.id}`}
                    hideImages={hideImages}
                  />
                ) : (
                  <ReadingFallback bookmark={bookmark} onOpenRecovery={onOpenRecovery} />
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
