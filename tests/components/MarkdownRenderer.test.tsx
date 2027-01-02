import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { extractMarkdownHeadings, MarkdownRenderer } from '@/ui/components/MarkdownRenderer';

vi.mock('@/core/messaging/protocol', () => ({
  sendMessage: vi.fn().mockResolvedValue({ ok: false, error: 'HTTP 404' }),
}));

it.each(['markdown', 'structured'])(
  '区分 %s 正文长段、软换行多行、短段、独立链接、details 折叠块与引用块',
  (format) => {
    const long45 =
      '在论坛帖子精读场景下，四十五个汉字的中文段落已经在常规版心下折成两行，因此应当自动触发首行缩进。';
    const shortLead = '以下为单换行混排示例：';
    const softLong1 =
      '第一条单换行后的长正文同样超过视觉宽度门槛，在仅长段模式下应当独立拥有首行缩进效果。';
    const softLong2 =
      '第二条单换行后的长正文也不会被第一行短导语拖累，逐行拆分为块级行片段后均可精准缩进。';
    const mixedSoft = [shortLead, softLong1, softLong2].join('\n');
    const standalone = '[独立链接](https://example.com)';
    const mixedLink = `[文档](https://example.com)以及${'补充说明'.repeat(10)}`;
    const leadingOneSpace =
      ' 这段中文正文前面不小心多敲了一个半角空格，但不应该因此失去正常的首行缩进排版效果。';
    const fullWidthIndented =
      '\u3000\u3000这段中文正文已经自带了两个全角空格显式缩进，不能再次叠加额外的首行缩进样式。';
    const detailsLong =
      '折叠块内部的长篇教程正文同样属于自然段，展开阅读时应当与正文保持一致的首行缩进体验。';

    const md = [
      long45,
      mixedSoft,
      standalone,
      mixedLink,
      leadingOneSpace,
      fullWidthIndented,
      `:::details 展开查看详情\n${detailsLong}\n:::`,
      `> ${long45}`,
      `- ${long45}`,
    ].join('\n\n');

    const { container } = render(
      <MarkdownRenderer
        markdown={md}
        structuredBlocks={
          format === 'structured'
            ? [
                { type: 'paragraph', text: long45 },
                { type: 'paragraph', text: mixedSoft },
                { type: 'paragraph', text: standalone },
                { type: 'paragraph', text: mixedLink },
                { type: 'paragraph', text: leadingOneSpace },
                { type: 'paragraph', text: fullWidthIndented },
                {
                  type: 'details',
                  summary: '展开查看详情',
                  blocks: [{ type: 'paragraph', text: detailsLong }],
                },
                { type: 'quote', blocks: [{ type: 'paragraph', text: long45 }] },
                {
                  type: 'list',
                  ordered: false,
                  start: 1,
                  items: [{ text: '', children: [{ type: 'paragraph', text: long45 }] }],
                },
              ]
            : undefined
        }
      />,
    );

    const paragraphs = Array.from(container.querySelectorAll('p'));
    // 1. 单行 45 字中文长段直接标在 <p> 上，零多余 .dokeep-para-line 包裹
    expect(paragraphs[0]?.getAttribute('data-md-indent')).toBe('long');
    expect(paragraphs[0]?.querySelectorAll('.dokeep-para-line')).toHaveLength(0);

    // 2. 软换行多行段落：<p> 本身不设 data-md-indent（避免继承污染短行），内部每行用 .dokeep-para-line 独立判定且保留 \n 文本语义
    expect(paragraphs[1]?.getAttribute('data-md-indent')).toBeNull();
    expect((paragraphs[1]?.textContent?.match(/\n/g) ?? []).length).toBe(2);
    const softLines = Array.from(paragraphs[1]?.querySelectorAll('.dokeep-para-line') ?? []);
    expect(softLines.map((el) => el.getAttribute('data-md-indent'))).toEqual([
      'short',
      'long',
      'long',
    ]);

    // 3. 独立链接跳过缩进；链接 + 长正文正常缩进
    expect(paragraphs[2]?.getAttribute('data-md-indent')).toBeNull();
    expect(paragraphs[3]?.getAttribute('data-md-indent')).toBe('long');

    // 4. 意外前导单个半角空格清理并正常缩进；全角缩进原样保留不缩进
    expect(paragraphs[4]?.getAttribute('data-md-indent')).toBe('long');
    expect(paragraphs[4]?.textContent?.startsWith(' ')).toBe(false);
    expect(paragraphs[5]?.getAttribute('data-md-indent')).toBeNull();

    // 5. <details> 内部长段允许缩进，而 <blockquote> 与 <li> 内部段落禁止缩进
    const detailsPara = container.querySelector('details p');
    const quotePara = container.querySelector('blockquote p');
    expect(detailsPara?.getAttribute('data-md-indent')).toBe('long');
    expect(quotePara?.getAttribute('data-md-indent')).toBeNull();
    for (const liPara of container.querySelectorAll('li p')) {
      expect(liPara.getAttribute('data-md-indent')).toBeNull();
    }
  },
);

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
