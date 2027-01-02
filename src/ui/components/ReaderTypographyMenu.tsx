import { RotateCcw, X } from 'lucide-react';
import type { RefObject } from 'react';
import { getThemeDisplayName } from '@/core/settings/store';
import {
  DEFAULT_READER_PREFS,
  READER_LONG_PARAGRAPH_MIN,
  type ReaderFontFamily,
  type ReaderFontSize,
  type ReaderLineHeight,
  type ReaderParagraphGap,
  type ReaderParagraphIndent,
  type ReaderPrefs,
  type ReaderTheme,
  type ReaderWidth,
  type ResolvedReaderTheme,
} from '@/types';
import { AnchoredMenu } from '@/ui/components/ui/AnchoredMenu';
import { cn } from '@/ui/lib/utils';

const INDENT_OPTIONS: Array<{ value: ReaderParagraphIndent; label: string }> = [
  { value: 'off', label: '不缩进' },
  { value: 'long', label: '仅长段' },
  { value: 'all', label: '所有正文段落' },
];

export function ReaderParagraphIndentControl({
  value,
  onChange,
}: {
  value: ReaderParagraphIndent;
  onChange: (value: ReaderParagraphIndent) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">首行缩进</legend>
      <div className="grid grid-cols-[1fr_1fr_1.5fr] gap-1 rounded-lg bg-[var(--bg-control)] p-1">
        {INDENT_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            onClick={() => onChange(option.value)}
            className={cn(
              'cursor-pointer rounded-md px-1 py-1.5 text-[12px] font-medium transition-colors',
              value === option.value
                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]',
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-[var(--text-muted)]">
        缩进约两个汉字。「仅长段」按单换行逐段判定，等效约 {READER_LONG_PARAGRAPH_MIN}{' '}
        个汉字以上的正文自动缩进，自动跳过短句、独立链接/图片及引用列表。
      </p>
    </fieldset>
  );
}

export function resolveReaderFontFamily(fontFamily: ReaderFontFamily): string {
  switch (fontFamily) {
    case 'serif':
      return '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif';
    case 'mono':
      return '"JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace';
    default:
      return '"HarmonyOS Sans SC", "MiSans", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  }
}

export interface ReaderTypographyMenuProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  prefs: ReaderPrefs;
  effectiveTheme?: ResolvedReaderTheme;
  repositionKey?: string | number | boolean;
  onChange: (patch: Partial<ReaderPrefs>) => void;
  onClose: () => void;
}

export const READER_FONT_OPTIONS: Array<{ value: ReaderFontFamily; label: string }> = [
  { value: 'sans', label: '系统黑体' },
  { value: 'serif', label: '宋体' },
  { value: 'mono', label: '等宽' },
];

export const READER_SIZE_OPTIONS: ReaderFontSize[] = [15, 17, 19, 21];

export const READER_LINE_HEIGHT_OPTIONS: Array<{ value: ReaderLineHeight; label: string }> = [
  { value: 1.5, label: '紧凑' },
  { value: 1.65, label: '默认' },
  { value: 1.78, label: '舒展' },
  { value: 2, label: '宽松' },
];

export const READER_PARA_GAP_OPTIONS: Array<{ value: ReaderParagraphGap; label: string }> = [
  { value: 6, label: '小' },
  { value: 12, label: '中' },
  { value: 15, label: '默认' },
  { value: 19, label: '大' },
];

export const READER_WIDTH_OPTIONS: Array<{ value: ReaderWidth; label: string }> = [
  { value: 580, label: '580' },
  { value: 720, label: '720' },
  { value: 820, label: '820' },
  { value: 860, label: '860' },
  { value: 'full', label: '自适应' },
];

export const READER_THEME_OPTIONS: Array<{ value: ReaderTheme; label: string; swatch: string }> = [
  { value: 'follow', label: '跟随', swatch: 'bg-gradient-to-br from-[#1c1e20] to-[#fafaf9]' },
  { value: 'light', label: '浅色', swatch: 'bg-[#fafaf9]' },
  { value: 'paper', label: '暖纸', swatch: 'bg-[#f1ead9]' },
  { value: 'sage', label: '青瓷', swatch: 'bg-[#edf4ef]' },
  { value: 'mist', label: '晨雾', swatch: 'bg-[#eef3f9]' },
  { value: 'charcoal', label: '炭灰', swatch: 'bg-[#1c1e20]' },
  { value: 'classic-dark', label: '经典', swatch: 'bg-[#141b24]' },
  { value: 'warm-night', label: '暖夜', swatch: 'bg-[#292621]' },
  { value: 'forest', label: '墨松', swatch: 'bg-[#1a2420]' },
  { value: 'oled', label: '墨砚', swatch: 'bg-[#0b0d0f]' },
  { value: 'nord', label: '极夜', swatch: 'bg-[#2b313e]' },
  { value: 'dusk', label: '暮紫', swatch: 'bg-[#242133]' },
];

const FONT_OPTIONS = READER_FONT_OPTIONS;
const SIZE_OPTIONS = READER_SIZE_OPTIONS;
const LINE_HEIGHT_OPTIONS = READER_LINE_HEIGHT_OPTIONS;
const PARA_GAP_OPTIONS = READER_PARA_GAP_OPTIONS;
const WIDTH_OPTIONS = READER_WIDTH_OPTIONS;
const THEME_OPTIONS = READER_THEME_OPTIONS;

export function ReaderTypographyMenu({
  open,
  anchorRef,
  prefs,
  effectiveTheme,
  repositionKey,
  onChange,
  onClose,
}: ReaderTypographyMenuProps) {
  const isDefault =
    prefs.fontFamily === DEFAULT_READER_PREFS.fontFamily &&
    prefs.fontSize === DEFAULT_READER_PREFS.fontSize &&
    prefs.lineHeight === DEFAULT_READER_PREFS.lineHeight &&
    prefs.paragraphGap === DEFAULT_READER_PREFS.paragraphGap &&
    prefs.paragraphIndent === DEFAULT_READER_PREFS.paragraphIndent &&
    prefs.contentWidth === DEFAULT_READER_PREFS.contentWidth &&
    prefs.readingTheme === DEFAULT_READER_PREFS.readingTheme;

  const choiceBtnClass = (active: boolean) =>
    cn(
      'flex-1 rounded-md px-2 py-1.5 text-[12px] font-medium transition-colors duration-120 cursor-pointer',
      active
        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
    );

  return (
    <AnchoredMenu
      open={open}
      anchorRef={anchorRef}
      align="end"
      offset={8}
      role="dialog"
      testId="reader-typography-menu"
      ariaLabel="阅读排版偏好"
      closeOnScroll={false}
      repositionKey={repositionKey}
      onClose={onClose}
      className="w-[320px] p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-[var(--text-primary)]">阅读排版偏好</span>
        <div className="flex items-center gap-1">
          {!isDefault && (
            <button
              type="button"
              data-testid="reader-typo-reset-btn"
              title="恢复默认排版参数"
              onClick={() =>
                onChange({
                  fontFamily: DEFAULT_READER_PREFS.fontFamily,
                  fontSize: DEFAULT_READER_PREFS.fontSize,
                  lineHeight: DEFAULT_READER_PREFS.lineHeight,
                  paragraphGap: DEFAULT_READER_PREFS.paragraphGap,
                  paragraphIndent: DEFAULT_READER_PREFS.paragraphIndent,
                  contentWidth: DEFAULT_READER_PREFS.contentWidth,
                  readingTheme: DEFAULT_READER_PREFS.readingTheme,
                })
              }
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--accent-text)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              重置
            </button>
          )}
          <button
            type="button"
            aria-label="关闭排版面板"
            onClick={() => {
              onClose();
              anchorRef.current?.focus();
            }}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {/* 正文字体 */}
        <div>
          <div className="mb-1 text-[11px] text-[var(--text-muted)]">正文字体（本地字体优先）</div>
          <div className="flex gap-1 rounded-lg bg-[var(--bg-control)] p-1">
            {FONT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`reader-font-${opt.value}`}
                aria-pressed={prefs.fontFamily === opt.value}
                onClick={() => onChange({ fontFamily: opt.value })}
                className={choiceBtnClass(prefs.fontFamily === opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 正文字号 */}
        <div>
          <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>正文字号</span>
            <span className="tabular-nums">{prefs.fontSize} px</span>
          </div>
          <div className="flex gap-1 rounded-lg bg-[var(--bg-control)] p-1">
            {SIZE_OPTIONS.map((size) => (
              <button
                key={size}
                type="button"
                data-testid={`reader-size-${size}`}
                aria-pressed={prefs.fontSize === size}
                onClick={() => onChange({ fontSize: size })}
                className={choiceBtnClass(prefs.fontSize === size)}
              >
                {size}
              </button>
            ))}
          </div>
        </div>

        {/* 行距 */}
        <div>
          <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>行间距</span>
            <span className="tabular-nums">{prefs.lineHeight}</span>
          </div>
          <div className="flex gap-1 rounded-lg bg-[var(--bg-control)] p-1">
            {LINE_HEIGHT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`reader-lh-${String(opt.value).replace('.', '_')}`}
                aria-pressed={prefs.lineHeight === opt.value}
                onClick={() => onChange({ lineHeight: opt.value })}
                className={choiceBtnClass(prefs.lineHeight === opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 段距 */}
        <div>
          <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>段间距</span>
            <span className="tabular-nums">{prefs.paragraphGap} px</span>
          </div>
          <div className="flex gap-1 rounded-lg bg-[var(--bg-control)] p-1">
            {PARA_GAP_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`reader-gap-${opt.value}`}
                aria-pressed={prefs.paragraphGap === opt.value}
                onClick={() => onChange({ paragraphGap: opt.value })}
                className={choiceBtnClass(prefs.paragraphGap === opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <ReaderParagraphIndentControl
          value={prefs.paragraphIndent}
          onChange={(paragraphIndent) => onChange({ paragraphIndent })}
        />

        {/* 正文净宽 */}
        <div>
          <div className="mb-1 text-[11px] text-[var(--text-muted)]">正文净宽（px）</div>
          <div className="flex gap-1 rounded-lg bg-[var(--bg-control)] p-1">
            {WIDTH_OPTIONS.map((opt) => (
              <button
                key={String(opt.value)}
                type="button"
                data-testid={`reader-width-${opt.value}`}
                aria-pressed={prefs.contentWidth === opt.value}
                onClick={() => onChange({ contentWidth: opt.value })}
                className={cn(choiceBtnClass(prefs.contentWidth === opt.value), 'px-1.5')}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 独立阅读主题（暖纸仅作用于阅读区） */}
        <div>
          <div className="mb-1 text-[11px] text-[var(--text-muted)]">
            阅读主题（仅作用于阅读区）
          </div>
          {prefs.readingTheme === 'follow' && (
            <div
              data-testid="reader-theme-follow-hint"
              className="mb-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
            >
              当前沿用「跟随应用」模式（当前生效：
              {getThemeDisplayName(effectiveTheme ?? 'charcoal')}），点击下方任一主题可固定。
            </div>
          )}
          <div className="grid grid-cols-4 gap-1 rounded-lg bg-[var(--bg-control)] p-1">
            {THEME_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`reader-theme-${opt.value}`}
                aria-pressed={prefs.readingTheme === opt.value}
                onClick={() => onChange({ readingTheme: opt.value })}
                className={cn(
                  'flex items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[12px] font-medium transition-colors duration-120 cursor-pointer',
                  prefs.readingTheme === opt.value
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-strong)]',
                    opt.swatch,
                  )}
                />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* 行为快捷偏好 */}
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5 text-[12px]">
          <label className="flex items-center justify-between gap-2 text-[var(--text-secondary)] cursor-pointer">
            <span>默认展开 AI 摘要</span>
            <input
              type="checkbox"
              data-testid="reader-pref-expand-summary"
              checked={prefs.expandAiSummary}
              onChange={(e) => onChange({ expandAiSummary: e.target.checked })}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-[var(--text-secondary)] cursor-pointer">
            <span>宽屏长文自动显示大纲</span>
            <input
              type="checkbox"
              data-testid="reader-pref-auto-outline"
              checked={prefs.autoShowOutline}
              onChange={(e) => onChange({ autoShowOutline: e.target.checked })}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
          </label>
        </div>

        <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
          宽度受容器限制，按{' '}
          <kbd className="rounded border border-[var(--border-strong)] px-1 font-mono text-[10px]">
            F
          </kbd>{' '}
          进入专注模式可获得更宽版心。
        </p>
      </div>
    </AnchoredMenu>
  );
}
