import { Check } from 'lucide-react';
import type { ReaderTheme } from '@/types';
import { getThemeSwatch, type ThemeSwatchMeta } from '@/ui/lib/theme-swatches';
import { cn } from '@/ui/lib/utils';

export interface ThemeSwatchCardProps {
  swatch: ThemeSwatchMeta;
  active: boolean;
  testId: string;
  onSelect: () => void;
  className?: string;
}

/**
 * 紧凑高颜值主题色卡：内置迷你 UI 缩略色窗（侧栏 + 画布表面 + 强调色条 + 模拟文字线），
 * 让 4 套白天与 7 套夜间主题的真实色相、冷暖与对比度差异一目了然。
 */
export function ThemeSwatchCard({
  swatch,
  active,
  testId,
  onSelect,
  className,
}: ThemeSwatchCardProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      data-theme-swatch={swatch.value}
      aria-pressed={active}
      title={`${swatch.label}（${swatch.shortTag}）— ${swatch.description}`}
      onClick={onSelect}
      className={cn(
        'group relative flex flex-col rounded-[10px] border p-1.5 text-left transition-all duration-150 cursor-pointer',
        active
          ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/35 shadow-2xs'
          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
        className,
      )}
    >
      {/* 迷你 UI 缩略色窗 */}
      <div
        aria-hidden="true"
        data-swatch-preview={swatch.value}
        className="flex h-[28px] w-full overflow-hidden rounded-[6px] border shadow-2xs"
        style={{
          backgroundColor: swatch.canvasBg,
          borderColor: swatch.border,
        }}
      >
        {/* 迷你左侧栏 */}
        <div
          className="flex w-[27%] shrink-0 flex-col justify-center gap-[3px] border-r px-[4px] py-[3px]"
          style={{
            backgroundColor: swatch.sidebarBg,
            borderColor: swatch.border,
          }}
        >
          <span
            className="block h-[3px] w-full rounded-full"
            style={{ backgroundColor: swatch.accentHighlight }}
          />
          <span
            className="block h-[2px] w-4/5 rounded-full opacity-45"
            style={{ backgroundColor: swatch.textMuted }}
          />
          <span
            className="block h-[2px] w-3/5 rounded-full opacity-30"
            style={{ backgroundColor: swatch.textMuted }}
          />
        </div>

        {/* 迷你阅读画布 + 表面卡片 */}
        <div className="flex flex-1 items-stretch p-[3px]">
          <div
            className="flex flex-1 flex-col justify-between rounded-[3.5px] border px-[5px] py-[3px]"
            style={{
              backgroundColor: swatch.surfaceBg,
              borderColor: swatch.border,
            }}
          >
            {/* 强调色主条 + 亮色微点 */}
            <div className="flex items-center gap-[3px]">
              <span
                className="block h-[3px] w-[42%] rounded-full"
                style={{ backgroundColor: swatch.accent }}
              />
              <span
                className="block h-[3px] w-[16%] rounded-full opacity-95"
                style={{ backgroundColor: swatch.accentHighlight }}
              />
            </div>
            {/* 两条模拟正文细线 */}
            <div className="space-y-[2.5px]">
              <span
                className="block h-[2.5px] w-[84%] rounded-full opacity-80"
                style={{ backgroundColor: swatch.textPrimary }}
              />
              <span
                className="block h-[2px] w-[58%] rounded-full opacity-60"
                style={{ backgroundColor: swatch.textMuted }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* 右上角选中态对勾微标 */}
      {active && (
        <span
          aria-hidden="true"
          data-swatch-check="true"
          className="absolute top-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs ring-[1.5px] ring-[var(--bg-surface)]"
        >
          <Check className="h-2.5 w-2.5 stroke-[3]" />
        </span>
      )}

      {/* 主题名 + 2-4 字风味标签 */}
      <div className="mt-1 px-0.5">
        <div className="flex items-center justify-between gap-1">
          <span
            className={cn(
              'truncate text-[11.5px] font-semibold leading-[14px]',
              active ? 'text-[var(--accent-text)]' : 'text-[var(--text-primary)]',
            )}
          >
            {swatch.label}
          </span>
          {swatch.isDefault && (
            <span className="shrink-0 rounded bg-[var(--bg-muted)] px-1 py-[0.5px] text-[9px] font-medium leading-[12px] text-[var(--text-muted)]">
              默认
            </span>
          )}
        </div>
        <div className="mt-[1px] truncate text-[10px] leading-[12px] text-[var(--text-muted)]">
          {swatch.shortTag}
        </div>
      </div>
    </button>
  );
}

export interface ThemeSwatchPillProps {
  theme: ReaderTheme;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * 窄空间（如 Aa 排版菜单、阅读区主题选择器）三色微缩色块：
 * 以「侧栏底色 / 正文表面 / 强调亮色」三段精准色带替代单调纯色小圆点。
 */
export function ThemeSwatchPill({ theme, size = 'sm', className }: ThemeSwatchPillProps) {
  const sizeClass =
    size === 'md' ? 'h-[13px] w-[20px] rounded-[4px]' : 'h-[11px] w-[16px] rounded-[3.5px]';

  if (theme === 'follow') {
    return (
      <span
        aria-hidden="true"
        data-swatch-pill="follow"
        className={cn(
          'inline-block shrink-0 border border-[var(--border-strong)] shadow-2xs',
          sizeClass,
          className,
        )}
        style={{
          background:
            'linear-gradient(135deg, #f8fafc 0% 45%, #0f766e 45% 53%, #1c1e20 53% 85%, #77d8c9 85% 100%)',
        }}
      />
    );
  }

  const swatch = getThemeSwatch(theme);
  return (
    <span
      aria-hidden="true"
      data-swatch-pill={swatch.value}
      className={cn('inline-flex shrink-0 overflow-hidden border shadow-2xs', sizeClass, className)}
      style={{ borderColor: swatch.border }}
    >
      <span className="h-full w-[34%]" style={{ backgroundColor: swatch.sidebarBg }} />
      <span className="h-full w-[40%]" style={{ backgroundColor: swatch.surfaceBg }} />
      <span className="h-full w-[26%]" style={{ backgroundColor: swatch.accentHighlight }} />
    </span>
  );
}
