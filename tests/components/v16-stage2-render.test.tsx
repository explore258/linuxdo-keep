import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { htmlToCleanMarkdown, parsePostContent } from '@/core/discourse/markdown';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';

const ORIGIN = 'https://forum.example.invalid';

describe('v1.6.0 阶段 2 阅读器结构化与增强 Markdown 渲染 (A04–A07)', () => {
  it('A04：五行三列表格经 MarkdownRenderer 渲染后行列顺序与显式换行完整', () => {
    const html = `
      <p>导语段落</p>
      <table>
        <thead><tr><th>名称</th><th>优点</th><th>缺点</th></tr></thead>
        <tbody>
          <tr><td>工具甲</td><td>轻量</td><td>扩展少</td></tr>
          <tr><td>工具乙</td><td>全面</td><td>较重</td></tr>
          <tr><td>工具丙</td><td>稳定</td><td>文档浅</td></tr>
          <tr><td>工具丁</td><td>便利</td><td>依赖多</td></tr>
          <tr><td>工具戊</td><td>简洁</td><td>门槛高</td></tr>
        </tbody>
      </table>
      <p><strong>二编</strong><br>第一行<br>第二行</p>
    `;
    const parsed = parsePostContent(html, ORIGIN);
    expect(parsed.ok).toBe(true);

    const { container } = render(<MarkdownRenderer markdown={parsed.markdown} hideImages />);
    const headers = Array.from(container.querySelectorAll('thead th')).map((n) => n.textContent);
    const bodyRows = Array.from(container.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent),
    );
    expect(headers).toEqual(['名称', '优点', '缺点']);
    expect(bodyRows).toHaveLength(5);
    expect(bodyRows[0]).toEqual(['工具甲', '轻量', '扩展少']);
    expect(bodyRows[4]).toEqual(['工具戊', '简洁', '门槛高']);
    expect(screen.getByText('二编')).toBeInTheDocument();
  });

  it('A05：Markdown 路径保留转义竖线与换行；受控 structuredBlocks 路径保留 colspan/rowspan/caption', () => {
    const html = `
      <table>
        <caption>虚构矩阵</caption>
        <thead><tr><th align="left">项</th><th align="center">规则</th><th align="right">备注</th></tr></thead>
        <tbody>
          <tr><td>空列</td><td></td><td>正常</td></tr>
          <tr><td>转义</td><td><code>a | b</code></td><td>[链接 | 名](/doc)<br>换行后</td></tr>
          <tr><td rowspan="2">合并组</td><td colspan="2">跨两列</td></tr>
          <tr><td>单格</td><td>结尾</td></tr>
        </tbody>
      </table>
    `;
    const parsed = parsePostContent(html, ORIGIN);
    expect(parsed.ok).toBe(true);

    // 1. Markdown 兼容降级路径不串列
    const mdView = render(<MarkdownRenderer markdown={parsed.markdown} hideImages />);
    expect(mdView.container.querySelectorAll('thead th')).toHaveLength(3);
    expect(mdView.container.textContent).toContain('a | b');
    expect(mdView.container.querySelectorAll('tbody br').length).toBeGreaterThanOrEqual(1);
    mdView.unmount();

    // 2. 受控 structuredBlocks 渲染路径完整保留 caption / rowspan / colspan
    const sbView = render(
      <MarkdownRenderer markdown={parsed.markdown} structuredBlocks={parsed.blocks} hideImages />,
    );
    expect(sbView.container.querySelector('caption')?.textContent).toBe('虚构矩阵');
    expect(sbView.container.querySelector('td[rowspan="2"]')?.textContent).toBe('合并组');
    expect(sbView.container.querySelector('td[colspan="2"]')?.textContent).toBe('跨两列');
  });

  it('A06 & A07：嵌套列表、代码缩进空行、折叠、图注、onebox 与无图模式零 <img> 请求', () => {
    const html = `
      <ol start="3">
        <li>步骤三<ul><li>子项一</li></ul></li>
      </ol>
      <pre><code class="lang-js">const a = 1;

  const b = "\`\`\`";</code></pre>
      <figure>
        <img src="https://cdn.example.invalid/pic.png" alt="示意图" />
        <figcaption>图注说明</figcaption>
      </figure>
      <details><summary>折叠标题</summary><p>折叠正文</p></details>
      <aside class="onebox"><h3><a href="https://docs.example.invalid/x">卡片标题</a></h3><p>卡片摘要</p></aside>
      <p>正文的回复与赞保留</p>
      <script>alert(1)</script>
    `;
    const parsed = parsePostContent(html, ORIGIN);
    expect(parsed.ok).toBe(true);

    const { container } = render(
      <MarkdownRenderer markdown={parsed.markdown} structuredBlocks={parsed.blocks} hideImages />,
    );
    expect(container.querySelector('ol')?.getAttribute('start')).toBe('3');
    expect(container.querySelector('ol ul li')?.textContent).toBe('子项一');
    expect(container.querySelector('pre code')?.textContent).toBe(
      'const a = 1;\n\n  const b = "```";',
    );
    expect(container.querySelector('details summary')?.textContent).toBe('折叠标题');
    expect(container.querySelector('figcaption')?.textContent).toBe('图注说明');
    expect(container.querySelector('[data-testid="md-onebox-card"]')?.textContent).toContain(
      '卡片标题',
    );
    expect(container.textContent).toContain('正文的回复与赞保留');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-testid="hidden-image-placeholder"]')).not.toBeNull();
  });

  it('A06：代码块经 htmlToCleanMarkdown 普通路径渲染并复制后精确保留空白、空行与末尾换行', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const exactSample = '  first  \n\n\n  second\n';
    const html = `<pre><code class="lang-txt">  first  \r\n\r\n\r\n  second\r\n</code></pre><pre><code class="lang-md">\`\`\`inner\`\`\`\n  keep\n</code></pre>`;
    const md = htmlToCleanMarkdown(html, ORIGIN);
    expect(md).toContain('```txt\n  first  \n\n\n  second\n\n```');
    expect(md).toContain('````md\n```inner```\n  keep\n\n````');

    const { container } = render(<MarkdownRenderer markdown={md} hideImages />);
    const codes = container.querySelectorAll('pre code');
    expect(codes).toHaveLength(2);
    expect(codes[0]?.textContent).toBe(exactSample);
    expect(codes[1]?.textContent).toBe('```inner```\n  keep\n');

    const copyButtons = screen.getAllByRole('button', { name: '复制' });
    fireEvent.click(copyButtons[0]!);
    expect(writeText).toHaveBeenCalledWith(exactSample);
    await screen.findAllByRole('button', { name: '已复制' });
    fireEvent.click(copyButtons[1]!);
    expect(writeText).toHaveBeenCalledWith('```inner```\n  keep\n');
    await screen.findAllByRole('button', { name: '已复制' });
  });
});
