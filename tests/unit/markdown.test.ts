// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  extractLinksFromMarkdown,
  htmlToCleanMarkdown,
  truncateForLlm,
} from '@/core/discourse/markdown';

describe('Discourse HTML 清洗与 Markdown 转换', () => {
  it('保留标题、语言标注代码块与外链，并剔除脚本和 SVG 图标', () => {
    const html = `
      <p>分享一个工具 <a href="https://github.com/example/demo">Demo Repo</a></p>
      <h2>部署命令</h2>
      <pre><code class="lang-bash">docker compose up -d</code></pre>
      <script>alert('xss')</script>
      <svg><path d="M0 0"></path></svg>
    `;

    const md = htmlToCleanMarkdown(html);
    expect(md).toContain('## 部署命令');
    expect(md).toContain('```bash\ndocker compose up -d\n```');
    expect(md).toContain('[Demo Repo](https://github.com/example/demo)');
    expect(md).not.toContain('alert');
    expect(md).not.toContain('<svg');
  });

  it('禁止将超大 Base64 data:image 内联进快照，普通图片保留外链', () => {
    const html = `
      <img src="data:image/png;base64,${'A'.repeat(2000)}" alt="截图1" />
      <img src="https://cdn.example.com/pic.webp" alt="架构图" />
    `;
    const md = htmlToCleanMarkdown(html);
    expect(md).toContain('[已省略内联图片: 截图1]');
    expect(md).not.toContain('data:image/png;base64');
    expect(md).toContain('![架构图](https://cdn.example.com/pic.webp)');
  });

  it('彻底过滤 Discourse 点赞反应区、操作栏、签名小尾巴与行内 emoji 图标', () => {
    const html = `
      <p>干货正文开始 <img src="https://linux.do/images/emoji/twemoji/rocket.png" class="emoji" alt=":rocket:" /></p>
      <div class="discourse-reactions-actions"><img src="https://linux.do/images/emoji/twemoji/heart.png" class="emoji" alt=":heart:" /><span>7</span></div>
      <nav class="post-controls"><button>回复</button><button data-dokeep-save-btn="1">☆ 收藏</button></nav>
      <div class="user-signature"><p>小尾巴签名</p></div>
    `;
    const md = htmlToCleanMarkdown(html);
    expect(md).toBe('干货正文开始');
    expect(md).not.toContain('heart.png');
    expect(md).not.toContain('回复');
    expect(md).not.toContain('☆ 收藏');
    expect(md).not.toContain('小尾巴签名');
  });

  it('解包 Discourse Lightbox 高清原图、补全相对路径并过滤用户头像', () => {
    const html = `
      <p>看架构图：</p>
      <div class="lightbox-wrapper">
        <a class="lightbox" href="/uploads/default/original/1X/arch.png" title="系统架构图">
          <img src="/uploads/default/optimized/1X/arch_thumb.png" alt="系统架构图" />
          <div class="meta">1920×1080 120 KB</div>
        </a>
      </div>
      <img data-src="//cdn.example.com/bench.webp" alt="跑分图" />
      <img class="avatar" src="/user_avatar/linux.do/alice/48/100.png" alt="alice" />
    `;

    const md = htmlToCleanMarkdown(html, 'https://linux.do');
    expect(md).toContain('![系统架构图](https://linux.do/uploads/default/original/1X/arch.png)');
    expect(md).not.toContain('[![系统架构图]');
    expect(md).toContain('![跑分图](https://cdn.example.com/bench.webp)');
    expect(md).not.toContain('user_avatar');
  });

  it('truncateForLlm 超长时保留头部与尾部并插入截断提示', () => {
    const longText = `HEAD_${'甲'.repeat(1000)}_TAIL`;
    const truncated = truncateForLlm(longText, 300);
    expect(truncated.length).toBeLessThanOrEqual(310);
    expect(truncated.startsWith('HEAD_')).toBe(true);
    expect(truncated.endsWith('_TAIL')).toBe(true);
    expect(truncated).toContain('截断');
  });

  it('extractLinksFromMarkdown 过滤图片与站内用户链接，仅保留高价值外链', () => {
    const md = [
      '![图片](https://cdn.example.com/a.png)',
      '[某用户](https://linux.do/u/alice)',
      '[GitHub 仓库](https://github.com/foo/bar)',
      '[官方文档](https://docs.example.com/guide)',
      '[重复仓库](https://github.com/foo/bar)',
    ].join('\n');

    const links = extractLinksFromMarkdown(md);
    expect(links).toEqual([
      { label: 'GitHub 仓库', url: 'https://github.com/foo/bar' },
      { label: '官方文档', url: 'https://docs.example.com/guide' },
    ]);
  });

  it('剥离 Discourse 标题装饰锚点，保留有序列表序号与嵌套引用结构', () => {
    const html = `
      <h2><a name="p-100-setup" class="anchor" href="#p-100-setup"></a>环境准备</h2>
      <ol>
        <li>安装 Node 24</li>
        <li>执行 pnpm install</li>
      </ol>
      <blockquote>
        <p>外层作者观点</p>
        <blockquote><p>内层被引用原文</p></blockquote>
      </blockquote>
    `;

    const md = htmlToCleanMarkdown(html, 'https://linux.do');
    expect(md).toContain('## 环境准备');
    expect(md).not.toContain('p-100-setup');
    expect(md).toContain('1. 安装 Node 24');
    expect(md).toContain('2. 执行 pnpm install');
    expect(md).toContain('> 外层作者观点');
    expect(md).toContain('> > 内层被引用原文');
  });
});
