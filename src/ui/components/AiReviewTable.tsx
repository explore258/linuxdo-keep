import { Check, CheckCheck, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import type { BookmarkRecord, FolderRecord } from '@/types';
import { Badge, Button } from '@/ui/components/ui/primitives';

export interface AiReviewTableProps {
  items: BookmarkRecord[];
  folders: FolderRecord[];
  onApprove: (
    bookmark: BookmarkRecord,
    options: { allowCreateFolder: boolean; overrideFolderId?: string },
  ) => Promise<void>;
  onApproveAll?: (items: BookmarkRecord[], overrides: Record<string, string>) => Promise<void>;
  onDismiss: (bookmarkId: string) => Promise<void>;
}

export function AiReviewTable({
  items,
  folders,
  onApprove,
  onApproveAll,
  onDismiss,
}: AiReviewTableProps) {
  const [selectedFolderOverride, setSelectedFolderOverride] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-muted)]">
        当前没有待审核的 AI 建议。
      </div>
    );
  }

  const handleApproveAll = async () => {
    setBatchBusy(true);
    try {
      if (onApproveAll) {
        await onApproveAll(items, selectedFolderOverride);
      } else {
        for (const item of items) {
          const override = selectedFolderOverride[item.id];
          await onApprove(item, {
            allowCreateFolder: !override,
            overrideFolderId: override || undefined,
          });
        }
      }
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <div data-testid="ai-review-table" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <Sparkles className="h-4 w-4 text-[var(--accent-text)]" />
          <span className="tabular-nums">待审核 {items.length} 条</span>
        </div>
        <Button variant="primary" size="sm" disabled={batchBusy} onClick={handleApproveAll}>
          <CheckCheck className="h-3.5 w-3.5" />
          {batchBusy ? '采纳中…' : '一键全部采纳'}
        </Button>
      </div>

      <div className="space-y-2">
        {items.map((item) => {
          const sug = item.aiSuggestion;
          if (!sug) return null;
          const overrideValue = selectedFolderOverride[item.id] ?? '';

          return (
            <div
              key={item.id}
              data-testid="ai-review-row"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--accent-text)]"
                    >
                      {item.title}
                    </a>
                    {typeof sug.confidence === 'number' && Number.isFinite(sug.confidence) ? (
                      <Badge tone={sug.confidence >= 0.8 ? 'emerald' : 'amber'}>
                        置信度 {Math.round(sug.confidence * 100)}%
                      </Badge>
                    ) : (
                      <Badge tone="neutral">置信度 未知</Badge>
                    )}
                    {sug.estimatedTokens && (
                      <Badge tone="neutral">~{sug.estimatedTokens} tokens</Badge>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    {sug.summary}
                  </p>
                  <div className="flex flex-wrap items-center gap-1 pt-1">
                    {sug.isNewFolder && <Badge tone="amber">建议新建：{sug.folderName}</Badge>}
                    {sug.tags.map((tag) => (
                      <Badge key={tag} tone="teal">
                        #{tag}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <select
                    aria-label={`选择 ${item.title} 的目标分类`}
                    value={overrideValue}
                    onChange={(e) =>
                      setSelectedFolderOverride((prev) => ({
                        ...prev,
                        [item.id]: e.target.value,
                      }))
                    }
                    className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="">
                      采用 AI 建议：{sug.folderName}
                      {sug.isNewFolder ? ' (新建)' : ''}
                    </option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        归入已有：{f.name}
                      </option>
                    ))}
                  </select>

                  <Button
                    variant="primary"
                    size="xs"
                    disabled={busyId === item.id}
                    onClick={async () => {
                      setBusyId(item.id);
                      try {
                        await onApprove(item, {
                          allowCreateFolder: !overrideValue,
                          overrideFolderId: overrideValue || undefined,
                        });
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    <Check className="h-3.5 w-3.5" />
                    采纳
                  </Button>

                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label="忽略该建议"
                    onClick={() => void onDismiss(item.id)}
                  >
                    <X className="h-3.5 w-3.5" />
                    忽略
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
