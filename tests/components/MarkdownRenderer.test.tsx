import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { extractMarkdownHeadings, MarkdownRenderer } from '@/ui/components/MarkdownRenderer';

vi.mock('@/core/messaging/protocol', () => ({
  sendMessage: vi.fn().mockResolvedValue({ ok: false, error: 'HTTP 404' }),
}));

it.each(['markdown', 'structured'])('区分 %s 正文长段、短段和独立链接', (format) => {
  const long = '段'.repeat(60);
  const shortLines = ['短行'.repeat(12), '续行'.repeat(24)].join('\n');
  const standalone = '[独立链接](https://example.com)';
  const mixed = `[文档](https://example.com)以及${'说明'.repeat(28)}`;
  const { container } = render(
    <MarkdownRenderer
      markdown={[long, shortLines, standalone, mixed, `> ${long}`].join('\n\n')}
      structuredBlocks={
        format === 'structured'
          ? [
              { type: 'paragraph', text: long },
              { type: 'paragraph', text: shortLines },
              { type: 'paragraph', text: standalone },
              { type: 'paragraph', text: mixed },
              { type: 'quote', blocks: [{ type: 'paragraph', text: long }] },
            ]
          : undefined
      }
    />,
  );

  expect(
    Array.from(container.querySelectorAll('p'), (p) => p.getAttribute('data-md-indent')),
  ).toEqual(['long', 'short', null, 'long', null]);
});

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

  it('T04 渲染回归：带方括号标题链接、论坛装饰锚点、嵌套引用、连续短行、有序/无序列表、长表格与空 alt 图片', () => {
    const md = [
      '## [#p-12-intro](#p-12-intro) 环境说明',
      '',
      '### [](https://linux.do/t/topic/123#step-1) 第一步：查看 [【教程】[2026] Docker 部署](https://example.com/docker) 与 [[置顶] 工具清单](https://example.com/tools)',
      '',
      '第一段独立内容。',
      '',
      'idea → winc',
      'Navicat → dbx',
      'vscode → cursor',
      '',
      '1. 准备配置',
      '2. 启动容器',
      '',
      '- 检查日志',
      '- 核对端口',
      '',
      '> 外层引用说明',
      '>> 内层嵌套引用内容',
      '',
      '| 工具 | 替代方案 | 说明 | 链接 |',
      '| --- | --- | --- | --- |',
      '| IDEA | WinC | 轻量编辑器，启动更快且内存占用更低 | [官网](https://example.com/winc) |',
      '',
      '![](https://example.com/empty-alt.png)',
    ].join('\n');

    const headings = extractMarkdownHeadings(md, 'floor-1');
    expect(headings).toEqual([
      { id: 'floor-1-md-heading-0', level: 2, text: '环境说明' },
      {
        id: 'floor-1-md-heading-1',
        level: 3,
        text: '第一步：查看 【教程】[2026] Docker 部署 与 [置顶] 工具清单',
      },
    ]);

    const { container } = render(<MarkdownRenderer markdown={md} idPrefix="floor-1" />);

    // 标题不露装饰锚点标记且 ID 带楼层前缀
    const h0 = container.querySelector('#floor-1-md-heading-0');
    const h1 = container.querySelector('#floor-1-md-heading-1');
    expect(h0).toHaveTextContent('环境说明');
    expect(h0?.textContent).not.toContain('#p-12-intro');
    expect(h1?.textContent).not.toContain('https://linux.do');

    // 带方括号的链接正确解析
    const dockerLink = screen.getByRole('link', { name: '【教程】[2026] Docker 部署' });
    expect(dockerLink).toHaveAttribute('href', 'https://example.com/docker');
    const toolsLink = screen.getByRole('link', { name: '[置顶] 工具清单' });
    expect(toolsLink).toHaveAttribute('href', 'https://example.com/tools');

    // 段落不合并，连续短行保持段落而不误渲染成列表
    const paragraphs = Array.from(container.querySelectorAll('p'));
    expect(paragraphs.some((p) => p.textContent === '第一段独立内容。')).toBe(true);
    expect(paragraphs.some((p) => p.textContent?.includes('idea → winc'))).toBe(true);

    // 有序列表与无序列表分别渲染 <ol> 和 <ul>
    const olItems = container.querySelectorAll('ol > li');
    const ulItems = container.querySelectorAll('ul > li');
    expect(olItems).toHaveLength(2);
    expect(ulItems).toHaveLength(2);

    // 嵌套引用渲染真实嵌套 <blockquote>，不露出原始 >>
    const nestedQuotes = container.querySelectorAll('blockquote blockquote');
    expect(nestedQuotes).toHaveLength(1);
    expect(nestedQuotes[0]).toHaveTextContent('内层嵌套引用内容');
    expect(nestedQuotes[0]?.textContent).not.toContain('>');

    // 表格渲染在局部横向滚动容器内
    const tableWrapper = container.querySelector('[data-testid="md-table-wrapper"]');
    expect(tableWrapper).toBeInTheDocument();
    expect(tableWrapper?.querySelectorAll('table th')).toHaveLength(4);
    expect(tableWrapper?.querySelectorAll('table td')).toHaveLength(4);

    // 空 alt 图片具备兜底 alt
    const img = screen.getByTestId('snapshot-image');
    expect(img).toHaveAttribute('src', 'https://example.com/empty-alt.png');
    expect(img).toHaveAttribute('alt', '图片');

    // 无图模式下空 alt 图片也不发出任何 <img> 请求
    const noImg = render(<MarkdownRenderer markdown={md} hideImages />);
    expect(noImg.container.querySelectorAll('img')).toHaveLength(0);
    expect(noImg.getByTestId('hidden-image-placeholder')).toBeInTheDocument();
  });
});
