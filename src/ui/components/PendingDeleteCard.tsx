import { RotateCcw, Trash2, X } from 'lucide-react';
import { Button } from '@/ui/components/ui/primitives';

export interface PendingDeleteCardProps {
  title: string;
  /** 聚合整帖删除时展示所含楼层数量（>1 时提示） */
  count?: number;
  durationMs?: number;
  onUndo: () => void;
  onCommitNow: () => void;
}

/**
 * 原地 3 秒倒计时撤销卡片：
 * 替代原帖子卡片就地展示，鼠标无需移向顶栏即可直接点击「撤销」，底部附纯 GPU 3 秒倒计时进度条。
 */
export function PendingDeleteCard({
  title,
  count,
  durationMs = 3000,
  onUndo,
  onCommitNow,
}: PendingDeleteCardProps) {
  return (
    <div
      data-testid="pending-delete-card"
      role="status"
      aria-live="polite"
      className="relative overflow-hidden rounded-xl border border-rose-200/90 bg-rose-50/70 px-3 py-3 dark:border-rose-500/35 dark:bg-rose-950/35"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              {count && count > 1 ? `即将移入回收站（共 ${count} 个楼层）` : '即将移入回收站'}
            </span>
          </div>
          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400" title={title}>
            {title}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button data-testid="inline-undo-delete-btn" variant="primary" size="xs" onClick={onUndo}>
            <RotateCcw className="h-3 w-3" />
            撤销
          </Button>
          <Button
            data-testid="inline-commit-delete-btn"
            variant="ghost"
            size="icon"
            aria-label="立即移入回收站"
            title="立即移入回收站"
            onClick={onCommitNow}
            className="h-6 w-6 text-slate-400 hover:text-rose-600 dark:hover:text-rose-300"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* 底部 3 秒倒计时进度条 */}
      <div className="absolute right-0 bottom-0 left-0 h-1 bg-rose-200/60 dark:bg-rose-900/50">
        <div
          data-testid="pending-delete-progress"
          className="h-full w-full origin-left bg-rose-500/85 dark:bg-rose-400"
          style={{
            animation: `dokeep-countdown ${durationMs}ms linear forwards`,
          }}
        />
      </div>
    </div>
  );
}
