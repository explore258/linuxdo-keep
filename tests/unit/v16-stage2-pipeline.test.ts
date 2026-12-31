// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { fetchPostCookedHtml } from '@/core/discourse/api';
import {
  extractUpdateCandidate,
  htmlToCleanMarkdown,
  PARSER_VERSION,
  parsePostContent,
} from '@/core/discourse/markdown';
import { DiscourseRateLimiter } from '@/core/discourse/rate-limiter';

const SYNTH_ORIGIN = 'https://forum.example.invalid';

const A04_HTML = `
  <p>第一段导语：本样本为完全虚构的工具对比记录。</p>
  <p>第二段说明：<strong>以下为汇总表格</strong>。</p>
  <table>
    <thead>
      <tr><th>名称</th><th>优点</th><th>缺点</th></tr>
    </thead>
    <tbody>
      <tr><td>工具甲</td><td>清爽、轻量</td><td>扩展较少</td></tr>
      <tr><td>工具乙</td><td>功能齐全</td><td>占用偏高、配置繁琐</td></tr>
      <tr><td>工具丙</td><td>响应快、离线稳</td><td>文档尚浅</td></tr>
      <tr><td>工具丁</td><td>同步方便</td><td>依赖额外组件</td></tr>
      <tr><td>工具戊</td><td>键盘友好</td><td>上手门槛较高</td></tr>
    </tbody>
  </table>
  <p><strong>二编</strong><br>补充说明第一行<br>补充说明第二行</p>
`;

const A05_HTML = `
  <table>
    <caption>虚构矩阵表（含合并与表注）</caption>
    <thead>
      <tr>
        <th align="left">项目</th>
        <th align="center">规则表达式</th>
        <th align="right">说明</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>空值测试</td>
        <td></td>
        <td>中间列为空</td>
      </tr>
      <tr>
        <td>竖线与链接</td>
        <td><code>a | b</code></td>
        <td><a href="/t/demo/100">文档 | 索引</a><br>第二行备注</td>
      </tr>
      <tr>
        <td rowspan="2">分组甲</td>
        <td colspan="2">跨两列说明</td>
      </tr>
      <tr>
        <td><p>多段第一段</p><p>多段第二段</p></td>
        <td>对齐正常</td>
      </tr>
    </tbody>
  </table>
`;

const A06_HTML = `
  <ol start="3">
    <li>步骤三
      <ul>
        <li>子项甲</li>
        <li>子项乙</li>
      </ul>
    </li>
    <li>步骤四</li>
  </ol>
  <aside class="quote" data-username="demo_author" data-topic="888" data-post="5">
    <div class="title">
      <div class="quote-controls"></div>
      <img class="avatar" src="/user_avatar/forum.example.invalid/demo_author/48/1.png" alt="demo_author" />
      demo_author:
    </div>
    <blockquote>
      <p>外层引用正文</p>
      <blockquote><p>内层引用正文</p></blockquote>
    </blockquote>
  </aside>
  <pre><code class="lang-ts">function demo(x: number) {
  const s = "\`\`\`nested\`\`\`";

  return x + s.length;
}</code></pre>
  <figure>
    <a class="lightbox" href="/uploads/default/original/1X/arch.png" title="架构图">
      <img src="/uploads/default/optimized/1X/arch_thumb.png" alt="架构替代文字" />
      <div class="meta">1600×900 90 KB</div>
    </a>
    <figcaption>图 1：虚构模块流程图</figcaption>
  </figure>
  <details>
    <summary>展开查看补充命令</summary>
    <p>折叠内部说明文字</p>
  </details>
`;

const A07_HTML = `
  <p>author_body 提到：这里的回复和赞都是正常正文词汇，必须保留。</p>
  <p>正常外链：<a href="/t/sample/42">相对路径链接</a> 与 <a href="https://docs.example.invalid/a">外部文档</a></p>
  <aside class="onebox" data-onebox-src="https://repo.example.invalid/demo">
    <header class="source">repo.example.invalid</header>
    <article class="onebox-body">
      <h3><a href="https://repo.example.invalid/demo">虚构仓库标题</a></h3>
      <p>虚构仓库一句话摘要。</p>
      <div class="onebox-metadata">1234 stars</div>
    </article>
  </aside>
  <div class="discourse-reactions-actions"><button>赞</button><span>9</span></div>
  <nav class="post-controls"><button>回复</button><button data-dokeep-save-btn="1">☆ 收藏</button></nav>
  <div class="user-signature"><p>小尾巴签名</p></div>
  <script>window.__xss = 1;</script>
  <img src="https://tracker.example.invalid/pixel.gif" width="1" height="1" alt="tracker" />
  <a href="javascript:alert(1)" onclick="alert(2)">危险脚本链接</a>
  <iframe src="https://embed.example.invalid/widget" title="虚构嵌入组件"></iframe>
`;

const server = setupServer(
  http.get(`${SYNTH_ORIGIN}/t/7701/11.json`, () =>
    HttpResponse.json({
      id: 7701,
      post_stream: {
        posts: [
          { id: 7710, topic_id: 7701, post_number: 10, cooked: '<p>相邻第 10 楼误干扰</p>' },
          {
            id: 7711,
            topic_id: 7701,
            post_number: 11,
            created_at: '2026-06-01T08:00:00.000Z',
            updated_at: '2026-06-02T09:30:00.000Z',
            version: 2,
            cooked: '<p>目标第 11 楼精准正文</p>',
          },
          { id: 7712, topic_id: 7701, post_number: 12, cooked: '<p>相邻第 12 楼误干扰</p>' },
        ],
      },
    }),
  ),
  http.get(`${SYNTH_ORIGIN}/t/7702/11.json`, () =>
    HttpResponse.json({
      id: 7702,
      post_stream: {
        posts: [
          { id: 7720, topic_id: 7702, post_number: 10, cooked: '<p>第 10 楼</p>' },
          { id: 7722, topic_id: 7702, post_number: 12, cooked: '<p>第 12 楼</p>' },
        ],
      },
    }),
  ),
  http.get(`${SYNTH_ORIGIN}/posts/7799.json`, () =>
    HttpResponse.json({
      id: 7799,
      topic_id: 9999,
      post_number: 11,
      cooked: '<p>错误主题返回</p>',
    }),
  ),
  http.get(`${SYNTH_ORIGIN}/posts/7788.json`, () =>
    HttpResponse.json({
      id: 7788,
      topic_id: 7701,
      post_number: 12,
      cooked: '<p>错误楼层返回</p>',
    }),
  ),
  http.get(`${SYNTH_ORIGIN}/posts/7777.json`, () =>
    HttpResponse.json({
      id: 7777,
      topic_id: 7701,
      post_number: 11,
      cooked: '   ',
    }),
  ),
  http.get(`${SYNTH_ORIGIN}/posts/7766.json`, () =>
    HttpResponse.json({
      cooked: '<p>缺少身份字段的响应</p>',
    }),
  ),
);

describe('v1.6.0 阶段 2 无 DOMParser 管线与身份校验 (A04–A08)', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  afterEach(() => server.resetHandlers());

  it('A04：五行三列表格完整保留表头、行列顺序与显式换行（无 DOMParser）', () => {
    expect(typeof globalThis.DOMParser).toBe('undefined');
    const parsed = parsePostContent(A04_HTML, SYNTH_ORIGIN);
    expect(parsed.ok).toBe(true);
    expect(parsed.parserVersion).toBe(PARSER_VERSION);

    const table = parsed.blocks.find((b) => b.type === 'table');
    expect(table?.type).toBe('table');
    if (table?.type === 'table') {
      expect(table.headers.map((c) => c.text)).toEqual(['名称', '优点', '缺点']);
      expect(table.rows).toHaveLength(5);
      expect(table.rows.map((r) => r.map((c) => c.text))).toEqual([
        ['工具甲', '清爽、轻量', '扩展较少'],
        ['工具乙', '功能齐全', '占用偏高、配置繁琐'],
        ['工具丙', '响应快、离线稳', '文档尚浅'],
        ['工具丁', '同步方便', '依赖额外组件'],
        ['工具戊', '键盘友好', '上手门槛较高'],
      ]);
    }

    const md = htmlToCleanMarkdown(A04_HTML, SYNTH_ORIGIN);
    expect(md).toContain('| 名称 | 优点 | 缺点 |');
    expect(md).toContain('**二编**\n补充说明第一行\n补充说明第二行');
    expect(md).not.toContain('**二编**\n\n补充说明第一行');
  });

  it('A05：空单元格、转义竖线、单元格换行、对齐与合并单元格/表注保留语义', () => {
    const parsed = parsePostContent(A05_HTML, SYNTH_ORIGIN);
    expect(parsed.ok).toBe(true);
    expect(parsed.hasComplexStructure).toBe(true);

    const table = parsed.blocks.find((b) => b.type === 'table');
    expect(table?.type).toBe('table');
    if (table?.type === 'table') {
      expect(table.hasComplexStructure).toBe(true);
      expect(table.caption).toBe('虚构矩阵表（含合并与表注）');
      expect(table.headers.map((h) => h.align)).toEqual(['left', 'center', 'right']);
      expect(table.rows[0]?.[1]?.text).toBe('');
      expect(table.rows[1]?.[1]?.text).toContain('a | b');
      expect(table.rows[1]?.[2]?.text).toContain('\n');
      expect(table.rows[2]?.[0]?.rowspan).toBe(2);
      expect(table.rows[2]?.[1]?.colspan).toBe(2);
      expect(table.rows[3]?.[0]?.blocks?.length).toBe(2);
    }

    expect(parsed.markdown).toContain('**表注：虚构矩阵表（含合并与表注）**');
    expect(parsed.markdown).toContain('\\|');
    expect(parsed.markdown).toContain('<br>');
    expect(parsed.markdown).toContain(':---:');
    expect(parsed.markdown).toContain('---:');
  });

  it('A06：混合嵌套列表起始编号、两层引用去头像、动态围栏代码、图注与折叠', () => {
    const parsed = parsePostContent(A06_HTML, SYNTH_ORIGIN);
    expect(parsed.ok).toBe(true);

    expect(parsed.markdown).toContain('3. 步骤三');
    expect(parsed.markdown).toContain('  - 子项甲');
    expect(parsed.markdown).toContain('4. 步骤四');

    const quote = parsed.blocks.find((b) => b.type === 'quote');
    expect(quote?.type).toBe('quote');
    if (quote?.type === 'quote') {
      expect(quote.cite).toBe('demo_author');
      expect(quote.citeUrl).toBe(`${SYNTH_ORIGIN}/t/topic/888/5`);
      const innerQuote = quote.blocks[0];
      expect(innerQuote?.type).toBe('quote');
      if (innerQuote?.type === 'quote') {
        expect(innerQuote.blocks).toHaveLength(2);
      }
    }
    expect(parsed.markdown).not.toContain('user_avatar');
    expect(parsed.markdown).toContain('> > 内层引用正文');

    // 代码内部含三反引号时自动升级为四反引号围栏，并保留缩进与空行
    expect(parsed.markdown).toContain('````ts');
    expect(parsed.markdown).toContain('  const s = "```nested```";\n\n  return x + s.length;');

    // A06 精确空白保留：行末双空格、连续两处空行、前导缩进与末尾换行，仅允许 CRLF→LF 归一化
    const exactCodeHtml =
      '<pre><code class="lang-txt">  first  \r\n\r\n\r\n  second\r\n</code></pre>';
    const exactCodeParsed = parsePostContent(exactCodeHtml, SYNTH_ORIGIN);
    expect(exactCodeParsed.ok).toBe(true);
    expect(exactCodeParsed.markdown).toBe('```txt\n  first  \n\n\n  second\n\n```');
    expect(exactCodeParsed.blocks[0]).toMatchObject({
      type: 'code',
      lang: 'txt',
      text: '  first  \n\n\n  second\n',
    });

    // 连续 <br><br> 与源码软折行的语义区分
    const brVsSoftWrap = parsePostContent(
      '<p>软折\n行仍合并<br><br>双换行保留空行</p>',
      SYNTH_ORIGIN,
    );
    expect(brVsSoftWrap.ok).toBe(true);
    expect(brVsSoftWrap.markdown).toBe('软折 行仍合并\n\n双换行保留空行');

    const img = parsed.blocks.find((b) => b.type === 'image');
    expect(img).toMatchObject({
      type: 'image',
      src: `${SYNTH_ORIGIN}/uploads/default/original/1X/arch.png`,
      alt: '架构替代文字',
      caption: '图 1：虚构模块流程图',
    });
    expect(parsed.markdown).toContain('*图 1：虚构模块流程图*');

    expect(parsed.markdown).toContain(':::details 展开查看补充命令\n折叠内部说明文字\n:::');
  });

  it('A07：精准去噪并保留正文同名「回复」「赞」、onebox 摘要与安全限制', () => {
    const parsed = parsePostContent(A07_HTML, SYNTH_ORIGIN);
    expect(parsed.ok).toBe(true);

    expect(parsed.markdown).toContain('这里的回复和赞都是正常正文词汇');
    expect(parsed.markdown).toContain(`[相对路径链接](${SYNTH_ORIGIN}/t/sample/42)`);
    expect(parsed.markdown).toContain('虚构仓库标题');
    expect(parsed.markdown).toContain('虚构仓库一句话摘要。');
    expect(parsed.markdown).not.toContain('1234 stars');
    expect(parsed.markdown).not.toContain('☆ 收藏');
    expect(parsed.markdown).not.toContain('小尾巴签名');
    expect(parsed.markdown).not.toContain('__xss');
    expect(parsed.markdown).not.toContain('pixel.gif');
    expect(parsed.markdown).not.toContain('javascript:');
    expect(parsed.markdown).not.toContain('onclick');
    expect(parsed.markdown).toContain('危险脚本链接');
    expect(parsed.markdown).toContain(
      '[外部嵌入：虚构嵌入组件](https://embed.example.invalid/widget)',
    );
    expect(parsed.warnings.some((w) => w.includes('嵌入'))).toBe(true);

    // 防御上限：超大小 / 超节点 / 超深度必须返回明确失败，不得静默截断伪装完整
    expect(
      parsePostContent('<p>a</p>'.repeat(50), SYNTH_ORIGIN, { maxInputChars: 100 }),
    ).toMatchObject({
      ok: false,
      errorReason: 'size-limit',
    });
    expect(
      parsePostContent('<span>a</span>'.repeat(30), SYNTH_ORIGIN, { maxNodes: 10 }),
    ).toMatchObject({
      ok: false,
      errorReason: 'node-limit',
    });
    expect(
      parsePostContent(`${'<div>'.repeat(20)}x${'</div>'.repeat(20)}`, SYNTH_ORIGIN, {
        maxDepth: 8,
      }),
    ).toMatchObject({
      ok: false,
      errorReason: 'depth-limit',
    });
  });

  it('A08：只解析目标楼层、拒绝跨楼/错主题/错 postId/空正文，并记录真实 editedAt', async () => {
    const limiter = new DiscourseRateLimiter({ minIntervalMs: 0, sleepFn: async () => undefined });

    const ok11 = await fetchPostCookedHtml({
      baseOrigin: SYNTH_ORIGIN,
      topicId: 7701,
      postNumber: 11,
      limiter,
    });
    expect(ok11.status).toBe('ok');
    if (ok11.status === 'ok') {
      expect(ok11.cookedHtml).toContain('目标第 11 楼精准正文');
      expect(ok11.cookedHtml).not.toContain('第 10 楼');
      expect(ok11.cookedHtml).not.toContain('第 12 楼');
      expect(ok11.editedAt).toBe(Date.parse('2026-06-02T09:30:00.000Z'));
    }

    // 目标 #11 缺失但接口返回 HTTP 200（仅 #10 和 #12）：不得误判为已删除，也不得用相邻楼层补位
    const missing11 = await fetchPostCookedHtml({
      baseOrigin: SYNTH_ORIGIN,
      topicId: 7702,
      postNumber: 11,
      limiter,
    });
    expect(missing11.status).toBe('missing-floor');

    // /posts/:id 仅返回 cooked 缺失身份字段：不得用请求参数回填
    expect(
      await fetchPostCookedHtml({
        baseOrigin: SYNTH_ORIGIN,
        topicId: 7701,
        postNumber: 11,
        postId: 7766,
        limiter,
      }),
    ).toEqual({ status: 'mismatch', reason: 'missing-identity' });

    // 错误主题 / 错误楼层 / 空正文严格区分
    expect(
      await fetchPostCookedHtml({
        baseOrigin: SYNTH_ORIGIN,
        topicId: 7701,
        postNumber: 11,
        postId: 7799,
        limiter,
      }),
    ).toEqual({ status: 'mismatch', reason: 'topic-id-mismatch' });

    expect(
      await fetchPostCookedHtml({
        baseOrigin: SYNTH_ORIGIN,
        topicId: 7701,
        postNumber: 11,
        postId: 7788,
        limiter,
      }),
    ).toEqual({ status: 'mismatch', reason: 'post-number-mismatch' });

    expect(
      await fetchPostCookedHtml({
        baseOrigin: SYNTH_ORIGIN,
        topicId: 7701,
        postNumber: 11,
        postId: 7777,
        limiter,
      }),
    ).toEqual({ status: 'empty' });

    // 纯候选提取接口拒绝身份不一致及实际身份字段缺失
    const badCandidate = extractUpdateCandidate({
      cookedHtml: '<p>内容</p>',
      baseOrigin: SYNTH_ORIGIN,
      expectedTopicId: 7701,
      expectedPostNumber: 11,
      expectedPostId: 7711,
      actualTopicId: 7701,
      actualPostNumber: 12,
      actualPostId: 7712,
    });
    expect(badCandidate).toMatchObject({ ok: false, reason: 'identity-mismatch' });

    const missingIdentityCandidate = extractUpdateCandidate({
      cookedHtml: '<p>内容</p>',
      baseOrigin: SYNTH_ORIGIN,
      expectedTopicId: 7701,
      expectedPostNumber: 11,
      expectedPostId: 7711,
    });
    expect(missingIdentityCandidate).toMatchObject({ ok: false, reason: 'identity-mismatch' });

    const missingPostIdCandidate = extractUpdateCandidate({
      cookedHtml: '<p>内容</p>',
      baseOrigin: SYNTH_ORIGIN,
      expectedTopicId: 7701,
      expectedPostNumber: 11,
      expectedPostId: 7711,
      actualTopicId: 7701,
      actualPostNumber: 11,
    });
    expect(missingPostIdCandidate).toMatchObject({ ok: false, reason: 'identity-mismatch' });

    const goodCandidate = extractUpdateCandidate({
      cookedHtml: A04_HTML,
      baseOrigin: SYNTH_ORIGIN,
      expectedTopicId: 7701,
      expectedPostNumber: 11,
      expectedPostId: 7711,
      actualTopicId: 7701,
      actualPostNumber: 11,
      actualPostId: 7711,
      editedAt: Date.parse('2026-06-02T09:30:00.000Z'),
    });
    expect(goodCandidate.ok).toBe(true);
    if (goodCandidate.ok) {
      expect(goodCandidate.postNumber).toBe(11);
      expect(goodCandidate.markdown).toContain('| 名称 | 优点 | 缺点 |');
    }
  });
});
