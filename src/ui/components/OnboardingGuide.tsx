import {
  ArrowRight,
  Bookmark,
  Check,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Palette,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import { resolveEffectiveAppTheme } from '@/core/settings/store';
import type { AppSettings, DayAppTheme, NightAppTheme } from '@/types';
import { Badge, Button } from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import { cn } from '@/ui/lib/utils';

export interface OnboardingGuideProps {
  settings: AppSettings;
  bookmarkCount: number;
  isReplay?: boolean;
  onSelectTheme: (theme: DayAppTheme | NightAppTheme) => Promise<void>;
  onOpenNativeImport: () => void;
  onOpenAiSettings: () => void;
  onOpenSyncSettings: () => void;
  onDismiss: () => void;
}

interface FeaturedThemeOption {
  id: DayAppTheme | NightAppTheme;
  label: string;
  tone: string;
  colors: readonly [string, string, string];
}

const FEATURED_THEMES: readonly FeaturedThemeOption[] = [
  {
    id: 'light',
    label: '浅色',
    tone: '清爽明亮',
    colors: ['#eef2f6', '#ffffff', '#0f766e'],
  },
  {
    id: 'paper',
    label: '暖纸',
    tone: '柔和护眼',
    colors: ['#e3d7be', '#f1ead9', '#735121'],
  },
  {
    id: 'charcoal',
    label: '炭灰',
    tone: '低眩光默认',
    colors: ['#17191b', '#222527', '#77d8c9'],
  },
  {
    id: 'nord',
    label: '极夜冰蓝',
    tone: 'Nord 暗色',
    colors: ['#232832', '#323947', '#88c0d0'],
  },
];

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function OnboardingGuide({
  settings,
  bookmarkCount,
  isReplay = false,
  onSelectTheme,
  onOpenNativeImport,
  onOpenAiSettings,
  onOpenSyncSettings,
  onDismiss,
}: OnboardingGuideProps) {
  const [switchingTheme, setSwitchingTheme] = useState<DayAppTheme | NightAppTheme | null>(null);
  const effectiveTheme = resolveEffectiveAppTheme(
    settings.theme,
    getSystemPrefersDark(),
    settings.dayTheme,
    settings.nightTheme,
  );

  const handleSelectTheme = async (theme: DayAppTheme | NightAppTheme) => {
    setSwitchingTheme(theme);
    try {
      await onSelectTheme(theme);
    } finally {
      setSwitchingTheme((prev) => (prev === theme ? null : prev));
    }
  };

  return (
    <section
      data-testid="onboarding-guide"
      aria-label="欢迎使用 DoKeep · 30 秒开箱上手"
      className="mx-auto w-full max-w-2xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
    >
      {/* 顶栏 */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <VaultLogo className="h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                欢迎使用 DoKeep · 30 秒开箱上手
              </h1>
              {isReplay && <Badge tone="teal">重温引导</Badge>}
            </div>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              本地优先、防删帖离线留档与极简精读工作台
            </p>
          </div>
        </div>
        <Button
          data-testid="onboarding-skip-btn"
          variant="ghost"
          size="xs"
          onClick={onDismiss}
          className="shrink-0"
        >
          跳过，直接开始
        </Button>
      </header>

      {/* 三步轻引导主体 */}
      <div className="space-y-3.5 px-5 py-4">
        {/* 第 1 步 · 选一套顺眼主题 & 认识收藏入口 */}
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[11px] font-semibold text-[var(--accent-text)]">
              1
            </span>
            <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              选一套顺眼主题 & 认识收藏入口
            </h2>
          </div>

          <fieldset
            aria-label="精选主题快捷切换"
            className="grid grid-cols-2 gap-2 border-0 p-0 sm:grid-cols-4"
          >
            {FEATURED_THEMES.map((opt) => {
              const active = effectiveTheme === opt.id;
              const isBusy = switchingTheme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`onboarding-theme-${opt.id}`}
                  aria-pressed={active}
                  disabled={isBusy}
                  onClick={() => void handleSelectTheme(opt.id)}
                  className={cn(
                    'flex flex-col gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer disabled:opacity-70',
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1" aria-hidden="true">
                      {opt.colors.map((hex) => (
                        <span
                          key={hex}
                          className="h-3.5 w-3.5 rounded-full border border-black/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </span>
                    {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold leading-tight text-[var(--text-primary)]">
                      {opt.label}
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                      {opt.tone}
                    </div>
                  </div>
                </button>
              );
            })}
          </fieldset>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              <Bookmark className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
              <span>
                在 Linux.do 帖子旁点{' '}
                <strong className="font-semibold text-[var(--text-primary)]">☆ 收藏</strong>{' '}
                自动留存离线防删帖快照 · 快捷键{' '}
                <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-text)]">
                  Alt+K
                </kbd>{' '}
                侧栏 /{' '}
                <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-text)]">
                  Alt+Shift+V
                </kbd>{' '}
                大屏
              </span>
            </div>
            <a
              href="https://linux.do"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent-text)] hover:underline"
            >
              去 Linux.do 逛逛
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        {/* 第 2 步 · 已有论坛书签？一键只读迁移（可选） */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[11px] font-semibold text-[var(--accent-text)]">
                2
              </span>
              <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                已有论坛书签？一键只读迁移
              </h2>
              <Badge tone="neutral">可选</Badge>
            </div>
            <p className="pl-7 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              只读扫描并预览你在 Linux.do 的历史书签，确认后再导入本地，绝不改动或删除原站书签。
            </p>
          </div>

          <div className="shrink-0 pl-7 sm:pl-0">
            {bookmarkCount > 0 ? (
              <div
                data-testid="onboarding-import-done"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--emerald-soft)] px-3 py-1.5 text-xs font-medium text-[var(--emerald-text)]"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>已有 {bookmarkCount} 条收藏</span>
              </div>
            ) : (
              <Button
                data-testid="onboarding-import-btn"
                variant="outline"
                size="sm"
                onClick={onOpenNativeImport}
              >
                <Download className="h-3.5 w-3.5" />
                扫描并预览原站书签
              </Button>
            )}
          </div>
        </div>

        {/* 第 3 步 · 按需开启 AI 整理或跨端同步（可选） */}
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[11px] font-semibold text-[var(--accent-text)]">
                3
              </span>
              <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                按需开启 AI 整理或跨端同步
              </h2>
              <Badge tone="neutral">可选</Badge>
            </div>
            <span className="pl-7 text-[11px] text-[var(--text-muted)] sm:pl-0">
              不配置也能 100% 本地离线使用
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 pl-7">
            <Button
              data-testid="onboarding-ai-btn"
              variant="outline"
              size="sm"
              onClick={onOpenAiSettings}
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              配置 DeepSeek AI
            </Button>
            <Button
              data-testid="onboarding-sync-btn"
              variant="outline"
              size="sm"
              onClick={onOpenSyncSettings}
            >
              <Cloud className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              配置多端云同步
            </Button>
          </div>
        </div>
      </div>

      {/* 底部操作栏 */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-5 py-3.5">
        <span className="text-[11px] text-[var(--text-muted)]">
          随时可在「设置 → 帮助与关于」再次打开本引导
        </span>
        <Button data-testid="onboarding-finish-btn" variant="primary" size="md" onClick={onDismiss}>
          完成引导，开始使用
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </footer>
    </section>
  );
}
