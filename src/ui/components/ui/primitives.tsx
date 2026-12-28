import { cva, type VariantProps } from 'class-variance-authority';
import { Archive, BookOpen, Cpu, Folder, FolderOpen, Gift, Terminal } from 'lucide-react';
import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-all duration-120 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/50 disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
  {
    variants: {
      variant: {
        primary:
          'bg-[var(--accent)] text-[var(--accent-fg)] shadow-2xs hover:bg-[var(--accent-hover)]',
        secondary:
          'bg-slate-100 text-slate-700 hover:bg-slate-200/80 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.11]',
        ghost:
          'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-slate-100',
        outline:
          'border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        danger: 'bg-rose-600 text-white hover:bg-rose-700 dark:bg-rose-600 dark:hover:bg-rose-500',
      },
      size: {
        xs: 'h-6 px-2 text-[11px]',
        sm: 'h-7 px-2.5 text-xs',
        md: 'h-8 px-3 text-xs',
        icon: 'h-7 w-7 p-0',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'sm',
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, type = 'button', ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: 'bg-slate-100 text-slate-600 dark:bg-white/[0.06] dark:text-slate-300',
        teal: 'bg-[var(--accent-soft)] text-[var(--accent-text)]',
        amber: 'bg-amber-50 text-amber-700 dark:bg-amber-500/14 dark:text-amber-300',
        rose: 'bg-rose-50 text-rose-700 dark:bg-rose-500/14 dark:text-rose-300',
        indigo: 'bg-violet-50 text-violet-700 dark:bg-violet-500/14 dark:text-violet-300',
        emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/14 dark:text-emerald-300',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

/** 按内置分类语义渲染专属极简线性图标，自定义目录统一使用 Folder */
export function FolderIcon({
  folderId,
  className = 'h-3.5 w-3.5 shrink-0',
}: {
  folderId?: string;
  className?: string;
}) {
  switch (folderId) {
    case 'inbox':
      return <FolderOpen aria-hidden="true" className={className} />;
    case 'guides':
      return <BookOpen aria-hidden="true" className={className} />;
    case 'tools':
      return <Terminal aria-hidden="true" className={className} />;
    case 'ai':
      return <Cpu aria-hidden="true" className={className} />;
    case 'deals':
      return <Gift aria-hidden="true" className={className} />;
    case 'resources':
      return <Archive aria-hidden="true" className={className} />;
    default:
      return <Folder aria-hidden="true" className={className} />;
  }
}

/** 统一语义图标分类胶囊（柔和青底与灰底标签形成清晰区分，无彩虹色干扰） */
export function FolderChip({
  folderId,
  name,
  className,
}: {
  folderId?: string;
  name: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-[6px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap text-[var(--accent-text)]',
        className,
      )}
    >
      <FolderIcon folderId={folderId} className="h-3 w-3 shrink-0" />
      <span>{name}</span>
    </span>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-120 focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-teal-500/20',
        className,
      )}
      {...props}
    />
  );
}

/** 统一空状态组件：图标 + 标题 + 简明说明 + 可选主行动按钮 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'px-4 py-10' : 'px-6 py-14',
        className,
      )}
    >
      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
        {icon}
      </div>
      <h3 className="mt-3 text-sm font-medium text-[var(--text-primary)]">{title}</h3>
      {description && (
        <p className="mt-1 max-w-[280px] text-xs leading-relaxed text-[var(--text-muted)]">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** 轻量离线快照解压骨架屏（零闪烁替代死板加载文字） */
export function SnapshotSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div
      data-testid="snapshot-skeleton"
      role="status"
      aria-label="正在加载离线快照"
      className={cn('animate-pulse space-y-3', compact ? 'py-2' : 'py-4')}
    >
      <div className="h-5 w-2/5 rounded-md bg-slate-200/70 dark:bg-white/[0.07]" />
      <div className="space-y-2 pt-1">
        <div className="h-3.5 w-full rounded bg-slate-200/60 dark:bg-white/[0.06]" />
        <div className="h-3.5 w-11/12 rounded bg-slate-200/60 dark:bg-white/[0.06]" />
        <div className="h-3.5 w-4/5 rounded bg-slate-200/60 dark:bg-white/[0.06]" />
      </div>
      <div className="h-24 w-full rounded-xl bg-slate-200/50 dark:bg-white/[0.05]" />
      <div className="space-y-2">
        <div className="h-3.5 w-full rounded bg-slate-200/60 dark:bg-white/[0.06]" />
        <div className="h-3.5 w-3/4 rounded bg-slate-200/60 dark:bg-white/[0.06]" />
      </div>
    </div>
  );
}

/** 统一右下角悬浮轻 Toast（与帖内 Toast 保持三端同源，不挤占页面布局） */
export function FloatingToast({
  message,
  action,
  testId = 'vault-notice',
}: {
  message: string;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      role="status"
      aria-live="polite"
      className="dokeep-toast-enter fixed right-5 bottom-5 z-50 flex max-w-md items-center gap-3 rounded-xl border border-white/10 bg-[#1a2230] px-3.5 py-2.5 text-xs text-slate-100 shadow-2xl"
    >
      <span className="leading-snug">{message}</span>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
