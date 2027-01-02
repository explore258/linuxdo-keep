// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_READER_PREFS, READER_LONG_PARAGRAPH_MIN, type ReaderPrefs } from '@/types';
import {
  ReaderTypographyMenu,
  resolveReaderFontFamily,
} from '@/ui/components/ReaderTypographyMenu';

describe('ReaderTypographyMenu', () => {
  it('resolveReaderFontFamily 仅返回本地字体栈且区分 sans/serif/mono', () => {
    expect(resolveReaderFontFamily('sans')).toContain('sans-serif');
    expect(resolveReaderFontFamily('serif')).toContain('serif');
    expect(resolveReaderFontFamily('mono')).toContain('monospace');
  });

  it('可修改字体、字号、行距、段距、净宽、暖纸主题、开关偏好并支持重置默认值', () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    const anchorRef = createRef<HTMLButtonElement>();

    const customPrefs: ReaderPrefs = {
      ...DEFAULT_READER_PREFS,
      fontSize: 19,
      readingTheme: 'paper',
      paragraphIndent: 'long',
    };

    render(
      <div>
        <button ref={anchorRef} type="button">
          Aa
        </button>
        <ReaderTypographyMenu
          open
          anchorRef={anchorRef}
          prefs={customPrefs}
          onChange={onChange}
          onClose={onClose}
        />
      </div>,
    );

    expect(screen.getByTestId('reader-typography-menu')).toBeTruthy();

    fireEvent.click(screen.getByTestId('reader-font-serif'));
    expect(onChange).toHaveBeenLastCalledWith({ fontFamily: 'serif' });

    fireEvent.click(screen.getByTestId('reader-size-21'));
    expect(onChange).toHaveBeenLastCalledWith({ fontSize: 21 });

    fireEvent.click(screen.getByTestId('reader-lh-2'));
    expect(onChange).toHaveBeenLastCalledWith({ lineHeight: 2 });

    fireEvent.click(screen.getByTestId('reader-gap-19'));
    expect(onChange).toHaveBeenLastCalledWith({ paragraphGap: 19 });

    expect(screen.getByRole('button', { name: '仅长段' })).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByText(new RegExp(`按单换行逐段判定，等效约 ${READER_LONG_PARAGRAPH_MIN}`)),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '所有正文段落' }));
    expect(onChange).toHaveBeenLastCalledWith({ paragraphIndent: 'all' });

    fireEvent.click(screen.getByTestId('reader-width-860'));
    expect(onChange).toHaveBeenLastCalledWith({ contentWidth: 860 });

    fireEvent.click(screen.getByTestId('reader-theme-paper'));
    expect(onChange).toHaveBeenLastCalledWith({ readingTheme: 'paper' });

    fireEvent.click(screen.getByTestId('reader-theme-warm-night'));
    expect(onChange).toHaveBeenLastCalledWith({ readingTheme: 'warm-night' });

    fireEvent.click(screen.getByTestId('reader-lh-1_65'));
    expect(onChange).toHaveBeenLastCalledWith({ lineHeight: 1.65 });

    fireEvent.click(screen.getByTestId('reader-gap-15'));
    expect(onChange).toHaveBeenLastCalledWith({ paragraphGap: 15 });

    fireEvent.click(screen.getByTestId('reader-width-820'));
    expect(onChange).toHaveBeenLastCalledWith({ contentWidth: 820 });

    fireEvent.click(screen.getByTestId('reader-pref-expand-summary'));
    expect(onChange).toHaveBeenLastCalledWith({ expandAiSummary: false });

    fireEvent.click(screen.getByTestId('reader-pref-auto-outline'));
    expect(onChange).toHaveBeenLastCalledWith({ autoShowOutline: false });

    // 非默认排版时展示重置按钮
    fireEvent.click(screen.getByTestId('reader-typo-reset-btn'));
    expect(onChange).toHaveBeenLastCalledWith({
      fontFamily: DEFAULT_READER_PREFS.fontFamily,
      fontSize: DEFAULT_READER_PREFS.fontSize,
      lineHeight: DEFAULT_READER_PREFS.lineHeight,
      paragraphGap: DEFAULT_READER_PREFS.paragraphGap,
      paragraphIndent: DEFAULT_READER_PREFS.paragraphIndent,
      contentWidth: DEFAULT_READER_PREFS.contentWidth,
      readingTheme: DEFAULT_READER_PREFS.readingTheme,
    });
  });

  it('12 个阅读主题选项均渲染三色微缩色块并支持完整切换与跟随提示', () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    const anchorRef = createRef<HTMLButtonElement>();

    render(
      <div>
        <button ref={anchorRef} type="button">
          Aa
        </button>
        <ReaderTypographyMenu
          open
          anchorRef={anchorRef}
          prefs={{ ...DEFAULT_READER_PREFS, readingTheme: 'follow' }}
          effectiveTheme="dusk"
          onChange={onChange}
          onClose={onClose}
        />
      </div>,
    );

    const followHint = screen.getByTestId('reader-theme-follow-hint');
    expect(followHint).toHaveTextContent('暮紫夜色');
    expect(followHint.querySelector('[data-swatch-pill="dusk"]')).toBeInTheDocument();

    const allThemes = [
      'follow',
      'light',
      'paper',
      'sage',
      'mist',
      'charcoal',
      'classic-dark',
      'warm-night',
      'forest',
      'oled',
      'nord',
      'dusk',
    ] as const;

    for (const theme of allThemes) {
      const btn = screen.getByTestId(`reader-theme-${theme}`);
      expect(btn.getAttribute('title')).toBeTruthy();
      expect(btn.querySelector(`[data-swatch-pill="${theme}"]`)).toBeInTheDocument();
    }

    fireEvent.click(screen.getByTestId('reader-theme-nord'));
    expect(onChange).toHaveBeenLastCalledWith({ readingTheme: 'nord' });

    fireEvent.click(screen.getByTestId('reader-theme-dusk'));
    expect(onChange).toHaveBeenLastCalledWith({ readingTheme: 'dusk' });
  });
});
