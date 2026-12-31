import { cva, type VariantProps } from 'class-variance-authority';
import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  Ref,
} from 'react';
import type { FolderIconKey } from '@/types';
import { resolveFolderIconComponent } from '@/ui/lib/folder-icons';
import { cn } from '@/ui/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] text-xs font-medium transition-colors duration-120 ease-out active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
  {
    variants: {
      variant: {
        primary:
          'bg-[var(--accent)] text-[var(--accent-fg)] shadow-2xs hover:bg-[var(--accent-hover)]',
        secondary:
          'bg-[var(--bg-muted)] text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]',
        ghost:
          'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
        outline:
          'border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        danger: 'bg-rose-600 text-white hover:bg-rose-700 dark:bg-rose-600 dark:hover:bg-rose-500',
      },
      size: {
        xs: 'h-6 px-2 text-[11px]',
        sm: 'h-7 px-2.5 text-xs',
        md: 'h-8 px-3 text-xs',
        icon: 'h-8 w-8 p-0',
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
    VariantProps<typeof buttonVariants> {
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ className, variant, size, type = 'button', ref, ...props }: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[var(--radius-chip)] px-1.5 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: 'bg-[var(--bg-muted)] text-[var(--text-secondary)]',
        teal: 'bg-[var(--accent-soft)] text-[var(--accent-text)]',
        amber: 'bg-[var(--warning-soft)] text-[var(--warning-text)]',
        rose: 'bg-[var(--danger-soft)] text-[var(--danger-text)]',
        indigo: 'bg-[var(--indigo-soft)] text-[var(--indigo-text)]',
        emerald: 'bg-[var(--emerald-soft)] text-[var(--emerald-text)]',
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

/** 按用户自定义图标或内置分类语义渲染极简线性图标 */
export function FolderIcon({
  folderId,
  icon,
  className = 'h-3.5 w-3.5 shrink-0',
}: {
  folderId?: string;
  icon?: FolderIconKey;
  className?: string;
}) {
  const Icon = resolveFolderIconComponent(icon, folderId);
  return <Icon aria-hidden="true" className={className} />;
}

/** 统一语义图标分类胶囊（柔和青底与灰底标签形成清晰区分，无彩虹色干扰） */
export function FolderChip({
  folderId,
  icon,
  name,
  className,
}: {
  folderId?: string;
  icon?: FolderIconKey;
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
      <FolderIcon folderId={folderId} icon={icon} className="h-3 w-3 shrink-0" />
      <span>{name}</span>
    </span>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  ref?: Ref<HTMLInputElement>;
}

export function Input({ className, ref, ...props }: InputProps) {
  return (
    <input
      ref={ref}
      className={cn(
        'h-8 w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-120 focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]',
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
      className="dokeep-toast-enter fixed right-5 bottom-5 z-50 flex max-w-md items-center gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
    >
      <span className="leading-snug">{message}</span>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
