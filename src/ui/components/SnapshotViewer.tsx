import { Check, Copy, ExternalLink, FileText, Maximize2, Trash2, X } from 'lucide-react';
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
  onDelete?: (bookmarkId: string) => void;
  onClose: () => void;
}

export function SnapshotViewer({
  bookmark,
  hideImages = false,
  onOpenExternal,
  onDelete,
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
      <header
        data-testid="snapshot-viewer-header"
        className="space-y-2 border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800"
      >
        {/* 第 1 行：宽屏标题 + 关闭按钮，彻底避免窄侧边栏标题被挤压 */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
            <h2
              title={bookmark.title}
              className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-900 dark:text-slate-100"
            >
              {bookmark.title}
            </h2>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭快照阅读器"
            onClick={onClose}
            className="-mt-0.5 -mr-1 shrink-0"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* 第 2 行：元信息（单行不折行）+ 紧凑工具按钮，超窄屏自动换行绝不重叠 */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <div className="flex items-center gap-1.5 whitespace-nowrap text-[11px] text-slate-500 dark:text-slate-400">
            <Badge tone="teal">离线快照</Badge>
            <span>{formatBytes(bookmark.snapshotSizeBytes)}</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>约 {markdown.length.toLocaleString()} 字</span>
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
            {onDelete && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="移入回收站"
                title="移入回收站"
                onClick={() => {
                  onDelete(bookmark.id);
                  onClose();
                }}
                className="h-6 w-6 hover:text-rose-600 dark:hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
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
