import { Check, Copy, ExternalLink, FileText, Maximize2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getSnapshotMarkdown } from '@/core/db/repository';
import { sendMessage } from '@/core/messaging/protocol';
import type { BookmarkRecord } from '@/types';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import { Badge, Button } from '@/ui/components/ui/primitives';
import { formatBytes } from '@/ui/lib/utils';

export interface SnapshotViewerProps {
  bookmark: BookmarkRecord | null;
  hideImages?: boolean;
  onOpenExternal?: (bookmark: BookmarkRecord) => void;
  onClose: () => void;
}

export function SnapshotViewer({
  bookmark,
  hideImages = false,
  onOpenExternal,
  onClose,
}: SnapshotViewerProps) {
  const [markdown, setMarkdown] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!bookmark) return;
    let active = true;
    setLoading(true);
    void getSnapshotMarkdown(bookmark.id)
      .then((md) => {
        if (active) setMarkdown(md ?? '（该收藏暂无正文快照）');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [bookmark]);

  if (!bookmark) return null;

  const handleCopyAll = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // 忽略剪贴板权限限制
    }
  };

  return (
    <div
      data-testid="snapshot-viewer"
      className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-950"
    >
      <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5 dark:border-slate-800">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
            <h2 className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
              {bookmark.title}
            </h2>
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <Badge tone="teal">离线快照</Badge>
            <span>压缩占用 {formatBytes(bookmark.snapshotSizeBytes)}</span>
            <span>约 {markdown.length} 字</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="primary"
            size="xs"
            onClick={() => void sendMessage('openFullPage', { bookmarkId: bookmark.id })}
            title="在独立宽屏标签页打开精读"
          >
            <Maximize2 className="h-3 w-3" />
            大屏读
          </Button>
          <Button variant="outline" size="xs" onClick={() => void handleCopyAll()}>
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? '已复制' : '复制'}
          </Button>
          <a
            href={bookmark.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onOpenExternal?.(bookmark)}
            className="inline-flex h-6 items-center gap-1 rounded-lg border border-slate-200 px-2 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ExternalLink className="h-3 w-3" />
            原帖
          </a>
          <Button variant="ghost" size="icon" aria-label="关闭快照阅读器" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {loading ? (
          <p className="py-8 text-center text-xs text-slate-400">正在解压离线快照…</p>
        ) : (
          <MarkdownRenderer markdown={markdown} compact hideImages={hideImages} />
        )}
      </div>
    </div>
  );
}
