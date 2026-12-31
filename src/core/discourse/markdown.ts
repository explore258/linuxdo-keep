import type { ExtractedLink } from '@/types';

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&amp;/gi, '&');
}

function getAttr(attrText: string, name: string): string {
  const match = attrText.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
  );
  return decodeHtmlEntities((match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim());
}

function resolveMaybeRelativeUrl(rawUrl: string, baseOrigin?: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (baseOrigin && trimmed.startsWith('/')) {
    return `${baseOrigin.replace(/\/+$/, '')}${trimmed}`;
  }
  return trimmed;
}

function isNonContentImage(src: string, cls: string): boolean {
  if (/\b(?:emoji|avatar)\b/i.test(cls)) return true;
  if (/\/images\/emoji\/|\/uploads\/default\/_emoji\//i.test(src)) return true;
  if (/\/user_avatar\/|\/letter_avatar(?:_proxy)?\//i.test(src)) return true;
  return false;
}

function formatImageMarkdown(
  rawSrc: string,
  rawAlt: string,
  cls: string,
  baseOrigin?: string,
): string {
  const src = resolveMaybeRelativeUrl(rawSrc, baseOrigin);
  if (!src) return '';

  // 过滤点赞/表情小图与引用头像，避免渲染成巨幅正文图片
  if (isNonContentImage(src, cls)) {
    return rawAlt && !/^:[a-z0-9_+-]+:$/i.test(rawAlt) && !/\bavatar\b/i.test(cls) ? rawAlt : '';
  }

  const safeAlt = (rawAlt || '图片').replace(/[[\]]/g, '').trim() || '图片';
  if (src.startsWith('data:image/')) {
    return `[已省略内联图片: ${safeAlt}]`;
  }
  return `\n\n![${safeAlt}](${src})\n\n`;
}

/**
 * 纯 JS、零 DOM 依赖的 Discourse cooked HTML → Markdown 清洗器
 * 兼容 Chrome MV3 Service Worker（无 DOMParser / HTMLElement）、浏览器与 Node 环境
 */
export function htmlToCleanMarkdown(rawHtml: string, baseOrigin?: string): string {
  if (!rawHtml?.trim()) return '';

  let text = rawHtml;

  // 1. 剥离脚本、样式、SVG、操作栏、点赞反应区与常见签名小尾巴
  text = text
    .replace(/<(script|style|noscript|svg|nav)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(
      /<(section|div|aside|p)\b[^>]*class="[^"]*\b(?:meta|cooked-selection-barrier|quote-controls|post-menu-area|post-controls|discourse-reactions-[a-z-]+|user-signature|post-signature|signature)\b[^"]*"[^>]*>[\s\S]*?<\/\1>/gi,
      '',
    )
    .replace(/<button\b[^>]*data-(?:dokeep|ldv)-save-btn[^>]*>[\s\S]*?<\/button>/gi, '');

  // 2. 先保护围栏代码块，避免内部字符被后续正则误改
  const codeBlocks: string[] = [];
  text = text.replace(
    /<pre\b[^>]*>\s*<code\b([^>]*)>([\s\S]*?)<\/code>\s*<\/pre>/gi,
    (_m, attrs: string, inner: string) => {
      const cls = getAttr(attrs, 'class');
      const langMatch = cls.match(/(?:lang|language)-([a-zA-Z0-9_+-]+)/);
      const lang = langMatch?.[1] ?? '';
      const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\n+$/, '');
      const token = `\u0000CODEBLOCK_${codeBlocks.length}\u0000`;
      codeBlocks.push(`\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`);
      return token;
    },
  );

  // 3. 专门解包 Discourse Lightbox（<a class="lightbox" href="高清原图"><img src="缩略图" alt="..."></a>）
  // 直接提取高清原图 URL 为独立 Markdown 图片，避免生成破坏渲染的嵌套 [![...](...)](...)
  const protectedImages: string[] = [];
  const protectImage = (md: string): string => {
    if (!md) return '';
    const token = `\u0000IMGBLOCK_${protectedImages.length}\u0000`;
    protectedImages.push(md);
    return token;
  };

  text = text.replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
    (fullMatch, attrs: string, inner: string) => {
      const cls = getAttr(attrs, 'class');
      const imgMatch = inner.match(/<img\b([^>]*)\/?>/i);
      if (!imgMatch?.[1]) return fullMatch;

      const isLightbox = /\blightbox\b/i.test(cls);
      const href = resolveMaybeRelativeUrl(getAttr(attrs, 'href'), baseOrigin);
      const imgAttrs = imgMatch[1];
      const imgSrc =
        getAttr(imgAttrs, 'src') ||
        getAttr(imgAttrs, 'data-src') ||
        getAttr(imgAttrs, 'data-orig-src');
      const imgCls = getAttr(imgAttrs, 'class');
      const imgAlt = getAttr(imgAttrs, 'alt') || getAttr(attrs, 'title') || '图片';

      if (isLightbox || /\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i.test(href)) {
        const bestSrc = href && !href.startsWith('javascript:') ? href : imgSrc;
        return protectImage(formatImageMarkdown(bestSrc, imgAlt, imgCls, baseOrigin));
      }

      // 普通超链接包裹图片：保留图片本体
      return protectImage(formatImageMarkdown(imgSrc, imgAlt, imgCls, baseOrigin));
    },
  );

  // 4. 独立 <img> 处理
  text = text.replace(/<img\b([^>]*)\/?>/gi, (_m, attrs: string) => {
    const src =
      getAttr(attrs, 'src') || getAttr(attrs, 'data-src') || getAttr(attrs, 'data-orig-src');
    const alt = getAttr(attrs, 'alt');
    const cls = getAttr(attrs, 'class');
    return protectImage(formatImageMarkdown(src, alt, cls, baseOrigin));
  });

  // 5. 先剥离 Discourse 标题装饰锚点（<a class="anchor" href="#..."></a>），再转换常规文字超链接
  text = text
    .replace(/<a\b[^>]*class="[^"]*\banchor\b[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '')
    .replace(/<a\b[^>]*href="#[^"]*"[^>]*>\s*<\/a>/gi, '')
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_m, attrs: string, inner: string) => {
      const href = resolveMaybeRelativeUrl(getAttr(attrs, 'href'), baseOrigin);
      const label = decodeHtmlEntities(
        inner
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      );
      if (!href || href.startsWith('javascript:')) return label;
      if (href.startsWith('#') && !label) return '';
      return `[${label || href}](${href})`;
    });

  // 6. 标题 h1~h6
  text = text.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_m, level: string, inner: string) => {
      const hashes = '#'.repeat(Number.parseInt(level, 10));
      const content = inner
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return `\n\n${hashes} ${content}\n\n`;
    },
  );

  // 7. 引用块（由内向外迭代展开，完整保留嵌套引用层级）
  const innerQuoteRe = /<blockquote\b[^>]*>((?:(?!<blockquote\b)[\s\S])*?)<\/blockquote>/gi;
  for (let depth = 0; depth < 6 && innerQuoteRe.test(text); depth++) {
    innerQuoteRe.lastIndex = 0;
    text = text.replace(innerQuoteRe, (_m, inner: string) => {
      const cleaned = inner
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .trim();
      if (!cleaned) return '';
      const quoted = cleaned
        .split('\n')
        .map((line) => {
          const t = line.trim();
          return t ? `> ${t}` : '>';
        })
        .join('\n');
      return `\n\n${quoted}\n\n`;
    });
  }

  // 8. 行内格式与列表/段落（先处理有序列表 <ol> 保留序号，再处理无序列表）
  text = text
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
      const clean = inner.replace(/<[^>]+>/g, '').trim();
      return `\`${clean}\``;
    })
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
    .replace(/<ol\b([^>]*)>([\s\S]*?)<\/ol>/gi, (_m, attrs: string, inner: string) => {
      const startAttr = Number.parseInt(getAttr(attrs, 'start'), 10);
      let index = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
      const rendered = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_li, liInner: string) => {
        const clean = liInner
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        return `\n${index++}. ${clean}`;
      });
      return `\n\n${rendered.trim()}\n\n`;
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
      const clean = inner
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return `\n- ${clean}`;
    })
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|ul|ol|aside|section|article|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text);

  // 9. 还原受保护的图片与代码块
  for (let i = 0; i < protectedImages.length; i++) {
    text = text.replace(`\u0000IMGBLOCK_${i}\u0000`, protectedImages[i] ?? '');
  }
  for (let i = 0; i < codeBlocks.length; i++) {
    text = text.replace(`\u0000CODEBLOCK_${i}\u0000`, codeBlocks[i] ?? '');
  }

  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 截断超长 Markdown 以控制大模型 Token 成本（保留头部主体 + 结尾关键信息） */
export function truncateForLlm(markdown: string, maxChars: number): string {
  const clean = markdown.trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars < 200) return clean.slice(0, maxChars);

  const headLen = Math.floor(maxChars * 0.78);
  const tailLen = maxChars - headLen - 32;
  return `${clean.slice(0, headLen)}\n\n...（中间内容已截断以节省 Token）...\n\n${clean.slice(-tailLen)}`;
}

/** 从 Markdown / 文本中确定性提取外部高价值链接（作为 AI 提取的补充兜底） */
export function extractLinksFromMarkdown(markdown: string, limit = 5): ExtractedLink[] {
  const results: ExtractedLink[] = [];
  const seen = new Set<string>();
  const mdLinkRegex = /(?<!!)\[([^\]\n]{1,40})\]\((https?:\/\/[^\s)]+)\)/g;

  for (const match of markdown.matchAll(mdLinkRegex)) {
    const label = (match[1] ?? '').trim();
    const url = (match[2] ?? '').trim();
    if (!url || seen.has(url)) continue;
    if (/\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i.test(url)) continue;
    if (/^https?:\/\/linux\.do\/(u|tag|c)\//i.test(url)) continue;
    seen.add(url);
    results.push({ label, url });
    if (results.length >= limit) break;
  }

  return results;
}
