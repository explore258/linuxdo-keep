import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { extractMarkdownHeadings, MarkdownRenderer } from '@/ui/components/MarkdownRenderer';

vi.mock('@/core/messaging/protocol', () => ({
  sendMessage: vi.fn().mockResolvedValue({ ok: false, error: 'HTTP 404' }),
}));

describe('MarkdownRenderer 图片增强渲染与灯箱组件', () => {
  it('正确渲染独立图片与兼容旧版 Lightbox 嵌套图片，支持点击打开与 Esc 关闭灯箱', async () => {
    const user = userEvent.setup();
    const md = [
      '第一张普通图：',
      '',
      '![系统架构](https://example.com/arch.png)',
      '',
      '[![旧版嵌套图](https://example.com/thumb.png)](https://example.com/orig.png)',
    ].join('\n');

    render(<MarkdownRenderer markdown={md} />);

    const imgs = screen.getAllByTestId('snapshot-image');
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toHaveAttribute('src', 'https://example.com/arch.png');
    expect(imgs[0]).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(imgs[0]).toHaveAttribute('loading', 'lazy');
    expect(imgs[1]).toHaveAttribute('src', 'https://example.com/orig.png');

    // 点击放大打开灯箱
    await user.click(screen.getByLabelText('放大查看图片：系统架构'));
    expect(screen.getByTestId('image-lightbox')).toBeInTheDocument();

    // 按 Esc 关闭灯箱
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument();
  });

  it('无图模式下隐藏 <img> 并展示轻量占位链接', () => {
    render(<MarkdownRenderer markdown="![敏感截图](https://example.com/secret.png)" hideImages />);

    expect(screen.queryByTestId('snapshot-image')).not.toBeInTheDocument();
    expect(screen.getByTestId('hidden-image-placeholder')).toHaveTextContent('无图模式已隐藏');
  });

  it('图片加载失败触发代理兜底失败后展示优雅裂图卡片', async () => {
    render(<MarkdownRenderer markdown="![失效图](https://example.com/404.png)" />);

    const img = screen.getByTestId('snapshot-image');
    fireEvent.error(img);

    await waitFor(() => {
      expect(screen.getByTestId('broken-image-card')).toBeInTheDocument();
    });
    expect(screen.getByText(/图片加载失败：失效图/)).toBeInTheDocument();
  });

  it('extractMarkdownHeadings 准确提取多级标题并生成与渲染一致的定位锚点 ID', () => {
    const md = [
      '# 一级 **总览**',
      '普通段落',
      '## 二级 `配置` 步骤',
      '### 三级 [参考文档](https://example.com)',
    ].join('\n');

    const headings = extractMarkdownHeadings(md);
    expect(headings).toEqual([
      { id: 'md-heading-0', level: 1, text: '一级 总览' },
      { id: 'md-heading-1', level: 2, text: '二级 配置 步骤' },
      { id: 'md-heading-2', level: 3, text: '三级 参考文档' },
    ]);

    const { container } = render(<MarkdownRenderer markdown={md} />);
    expect(container.querySelector('#md-heading-0')).toHaveTextContent('一级 总览');
    expect(container.querySelector('#md-heading-1')).toHaveTextContent('二级 配置 步骤');
    expect(container.querySelector('#md-heading-2')).toHaveTextContent('三级 参考文档');
  });
});
