// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThemeSwatchCard, ThemeSwatchPill } from '@/ui/components/ThemeSwatchCard';
import {
  ALL_THEME_SWATCHES,
  DAY_THEME_SWATCHES,
  getThemeSwatch,
  NIGHT_THEME_SWATCHES,
  READER_THEME_SWATCH_OPTIONS,
} from '@/ui/lib/theme-swatches';

describe('theme-swatches & ThemeSwatchCard', () => {
  it('集中定义 4 套白天与 7 套夜间共 11 套主题色板且色值各具区分度', () => {
    expect(DAY_THEME_SWATCHES).toHaveLength(4);
    expect(NIGHT_THEME_SWATCHES).toHaveLength(7);
    expect(ALL_THEME_SWATCHES).toHaveLength(11);
    expect(READER_THEME_SWATCH_OPTIONS).toHaveLength(12);

    const uniqueSurfaceBgs = new Set(ALL_THEME_SWATCHES.map((s) => s.surfaceBg.toLowerCase()));
    expect(uniqueSurfaceBgs.size).toBe(11);

    const uniqueTags = new Set(ALL_THEME_SWATCHES.map((s) => s.shortTag));
    expect(uniqueTags.size).toBe(11);

    for (const swatch of ALL_THEME_SWATCHES) {
      expect(swatch.canvasBg).toBeTruthy();
      expect(swatch.sidebarBg).toBeTruthy();
      expect(swatch.surfaceBg).toBeTruthy();
      expect(swatch.border).toBeTruthy();
      expect(swatch.accent).toBeTruthy();
      expect(swatch.accentHighlight).toBeTruthy();
      expect(swatch.textPrimary).toBeTruthy();
      expect(swatch.textMuted).toBeTruthy();
      expect(getThemeSwatch(swatch.value)).toEqual(swatch);
    }
  });

  it('ThemeSwatchCard 展示迷你缩略色窗、风味标签、选中对勾与点击回调', () => {
    const onSelect = vi.fn();
    const dusk = getThemeSwatch('dusk');

    const { rerender } = render(
      <ThemeSwatchCard swatch={dusk} active={false} testId="swatch-dusk" onSelect={onSelect} />,
    );

    const btn = screen.getByTestId('swatch-dusk');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    expect(btn).toHaveTextContent('暮紫夜色');
    expect(btn).toHaveTextContent('低饱和暮紫');
    expect(btn.querySelector('[data-swatch-preview="dusk"]')).toBeInTheDocument();
    expect(btn.querySelector('[data-swatch-check="true"]')).not.toBeInTheDocument();

    fireEvent.click(btn);
    expect(onSelect).toHaveBeenCalledTimes(1);

    rerender(<ThemeSwatchCard swatch={dusk} active testId="swatch-dusk" onSelect={onSelect} />);
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(btn.querySelector('[data-swatch-check="true"]')).toBeInTheDocument();
  });

  it('ThemeSwatchPill 为跟随与具体主题渲染多色微缩色块', () => {
    const { container } = render(
      <div>
        <ThemeSwatchPill theme="follow" />
        <ThemeSwatchPill theme="warm-night" size="md" />
      </div>,
    );

    const followPill = container.querySelector('[data-swatch-pill="follow"]');
    expect(followPill).toBeInTheDocument();

    const warmPill = container.querySelector('[data-swatch-pill="warm-night"]');
    expect(warmPill).toBeInTheDocument();
    expect(warmPill?.children).toHaveLength(3);
  });
});
