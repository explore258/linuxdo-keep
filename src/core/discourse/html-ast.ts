import {
  PARSER_VERSION,
  type ParseErrorReason,
  type ParseLimits,
  type ParsePostContentResult,
  type StructuredBlock,
  type StructuredListItem,
  type StructuredTableBlock,
  type TableCellAlign,
  type TableCellBlock,
  type UpdateCandidateInput,
  type UpdateCandidateResult,
} from './content-model';

const DEFAULT_MAX_INPUT_CHARS = 512_000;
const DEFAULT_MAX_NODES = 25_000;
const DEFAULT_MAX_DEPTH = 64;

interface HtmlElementNode {
  kind: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
}

interface HtmlTextNode {
  kind: 'text';
  value: string;
}

type HtmlNode = HtmlElementNode | HtmlTextNode;

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'textarea', 'title', 'iframe']);

const DROP_SUBTREE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'nav',
  'object',
  'embed',
  'applet',
  'form',
  'button',
  'select',
  'textarea',
  'input',
  'template',
  'link',
  'meta',
  'title',
]);

const DROP_CLASS_TOKENS = new Set([
  'post-menu-area',
  'post-controls',
  'post-actions',
  'discourse-reactions-actions',
  'discourse-reactions-picker',
  'discourse-reactions-counter',
  'discourse-reactions-list',
  'discourse-reactions-double-button',
  'discourse-reactions-state-panel',
  'user-signature',
  'post-signature',
  'signature',
  'signature-img',
  'topic-map',
  'post-links',
  'cooked-selection-barrier',
  'quote-controls',
  'expand-quote',
  'dokeep-save-btn',
  'ldv-save-btn',
  'onebox-metadata',
  'anchor',
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  copy: '©',
  reg: '®',
};

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      return full;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      return full;
    }
    return NAMED_ENTITIES[lower] ?? full;
  });
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of raw.matchAll(attrRe)) {
    const name = (m[1] ?? '').toLowerCase();
    if (!name || name.startsWith('on')) continue; // 严禁保留事件处理属性
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decodeEntities(val);
  }
  return attrs;
}

function getClasses(node: HtmlElementNode): Set<string> {
  const raw = node.attrs.class;
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/\s+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
  );
}

function isDroppedSubtree(node: HtmlElementNode): boolean {
  if (DROP_SUBTREE_TAGS.has(node.tag)) return true;
  if (
    'data-signature' in node.attrs ||
    'data-linuxdo-tail' in node.attrs ||
    'data-dokeep-save-btn' in node.attrs ||
    'data-ldv-save-btn' in node.attrs
  ) {
    return true;
  }
  const role = node.attrs.role?.toLowerCase();
  if (role === 'navigation' || role === 'toolbar') return true;
  const classes = getClasses(node);
  for (const cls of classes) {
    if (DROP_CLASS_TOKENS.has(cls)) return true;
  }
  return false;
}

function resolveSafeUrl(
  rawUrl: string | undefined,
  baseOrigin?: string,
  options?: { allowHashOnly?: boolean },
): { url: string; omittedDataImage?: boolean } | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:image/')) {
    return { url: trimmed, omittedDataImage: true };
  }
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('file:') ||
    lower.startsWith('blob:')
  ) {
    return null;
  }
  if (trimmed.startsWith('#')) {
    return options?.allowHashOnly ? { url: trimmed } : null;
  }
  if (trimmed.startsWith('//')) {
    try {
      const u = new URL(`https:${trimmed}`);
      return u.protocol === 'https:' || u.protocol === 'http:' ? { url: u.toString() } : null;
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return u.protocol === 'https:' || u.protocol === 'http:' ? { url: u.toString() } : null;
    } catch {
      return null;
    }
  }
  if (baseOrigin) {
    try {
      const u = new URL(trimmed, baseOrigin);
      return u.protocol === 'https:' || u.protocol === 'http:' ? { url: u.toString() } : null;
    } catch {
      return null;
    }
  }
  return null;
}

function isTrackingOrNoiseImage(node: HtmlElementNode, resolvedUrl: string): boolean {
  const classes = getClasses(node);
  if (classes.has('avatar')) return true;
  if (/\/user_avatar\/|\/letter_avatar(?:_proxy)?\//i.test(resolvedUrl)) return true;
  const w = Number.parseInt(node.attrs.width ?? '', 10);
  const h = Number.parseInt(node.attrs.height ?? '', 10);
  if ((w > 0 && w <= 2 && h > 0 && h <= 2) || w === 0 || h === 0) return true;
  if (/(?:\/pixel(?:\.gif|\.png)?|spacer\.gif|1x1\.(?:gif|png))(?:\?|$)/i.test(resolvedUrl)) {
    return true;
  }
  return false;
}

function isEmojiImage(node: HtmlElementNode, resolvedUrl: string): boolean {
  const classes = getClasses(node);
  return (
    classes.has('emoji') || /\/images\/emoji\/|\/uploads\/default\/_emoji\//i.test(resolvedUrl)
  );
}

/** 零 DOMParser 依赖的轻量 HTML 片段树解析器（兼容 Chrome MV3 Service Worker） */
function parseHtmlFragment(
  html: string,
  limits: Required<ParseLimits>,
):
  | { ok: true; root: HtmlElementNode; warnings: string[] }
  | { ok: false; reason: ParseErrorReason; warnings: string[] } {
  const warnings: string[] = [];
  if (html.length > limits.maxInputChars) {
    return { ok: false, reason: 'size-limit', warnings: ['HTML 正文超过单楼大小上限'] };
  }

  const root: HtmlElementNode = { kind: 'element', tag: '#root', attrs: {}, children: [] };
  const stack: HtmlElementNode[] = [root];
  let nodeCount = 0;
  let i = 0;
  const len = html.length;

  const pushText = (raw: string) => {
    if (!raw) return;
    const parent = stack[stack.length - 1]!;
    parent.children.push({ kind: 'text', value: decodeEntities(raw) });
  };

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      pushText(html.slice(i));
      break;
    }
    if (lt > i) {
      pushText(html.slice(i, lt));
    }

    // 注释 <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // 声明 <!DOCTYPE ...>
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // 寻找标签闭合 >（跳过引号内的 >）
    let gt = lt + 1;
    let quote: string | null = null;
    while (gt < len) {
      const ch = html[gt]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) {
      pushText(html.slice(lt));
      break;
    }

    const inner = html.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!inner) continue;

    // 闭合标签 </tag>
    if (inner.startsWith('/')) {
      const closeTag = inner.slice(1).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      if (!closeTag) continue;
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s]!.tag === closeTag) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    // 开始/自闭合标签
    const selfClosing = inner.endsWith('/');
    const cleaned = selfClosing ? inner.slice(0, -1).trim() : inner;
    const tagMatch = cleaned.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (!tagMatch?.[1]) {
      pushText(html.slice(lt, gt + 1));
      continue;
    }
    const tag = tagMatch[1].toLowerCase();
    const attrText = cleaned.slice(tagMatch[1].length);
    const attrs = parseAttributes(attrText);

    nodeCount++;
    if (nodeCount > limits.maxNodes) {
      return { ok: false, reason: 'node-limit', warnings: ['HTML 节点数量超过解析上限'] };
    }

    const el: HtmlElementNode = { kind: 'element', tag, attrs, children: [] };

    // 自动闭合常见同级 HTML 省略闭合标签
    const autoClosePairs: Record<string, string[]> = {
      li: ['li'],
      td: ['td', 'th'],
      th: ['td', 'th'],
      tr: ['tr', 'td', 'th'],
      p: ['p'],
      option: ['option'],
    };
    const closeList = autoClosePairs[tag];
    if (closeList) {
      const top = stack[stack.length - 1]!;
      if (closeList.includes(top.tag)) {
        stack.pop();
      }
    }

    stack[stack.length - 1]!.children.push(el);

    if (VOID_TAGS.has(tag) || selfClosing) continue;

    // 原始文本元素直接跳到匹配闭合标签，防止内部脚本/HTML 污染树
    if (RAW_TEXT_TAGS.has(tag)) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(i);
      const m = closeRe.exec(rest);
      if (m) {
        if (tag === 'iframe' || tag === 'textarea' || tag === 'title') {
          el.children.push({ kind: 'text', value: decodeEntities(rest.slice(0, m.index)) });
        }
        i += m.index + m[0].length;
      } else {
        i = len;
      }
      continue;
    }

    if (stack.length >= limits.maxDepth) {
      return { ok: false, reason: 'depth-limit', warnings: ['HTML 嵌套层级超过解析上限'] };
    }
    stack.push(el);
  }

  return { ok: true, root, warnings };
}

function getTextContent(node: HtmlNode): string {
  if (node.kind === 'text') return node.value;
  if (isDroppedSubtree(node)) return '';
  if (node.tag === 'br') return '\n';
  return node.children.map(getTextContent).join('');
}

function getRawTextContent(node: HtmlNode): string {
  if (node.kind === 'text') return node.value;
  return node.children.map(getRawTextContent).join('');
}

function findFirstByTag(node: HtmlElementNode, tag: string): HtmlElementNode | null {
  for (const child of node.children) {
    if (child.kind !== 'element') continue;
    if (child.tag === tag) return child;
    const nested = findFirstByTag(child, tag);
    if (nested) return nested;
  }
  return null;
}

function formatCodeInline(raw: string): string {
  const clean = raw.replace(/\r?\n/g, ' ');
  const runs = clean.match(/`+/g);
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 0;
  const fence = '`'.repeat(maxRun + 1);
  const pad = clean.startsWith('`') || clean.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${clean}${pad}${fence}`;
}

function makeCodeFence(code: string): string {
  const runs = code.match(/`{3,}/g);
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 2;
  return '`'.repeat(Math.max(3, maxRun + 1));
}

function escapeTablePipe(text: string): string {
  let out = '';
  let inCode = false;
  let codeFenceLen = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '`') {
      let run = 1;
      while (text[i + run] === '`') run++;
      if (!inCode) {
        inCode = true;
        codeFenceLen = run;
      } else if (run === codeFenceLen) {
        inCode = false;
        codeFenceLen = 0;
      }
      out += '`'.repeat(run);
      i += run - 1;
      continue;
    }
    if (ch === '|' && !inCode) {
      out += '\\|';
    } else if (ch === '|' && inCode) {
      out += '\\|';
    } else {
      out += ch;
    }
  }
  return out;
}

function parseAlign(node: HtmlElementNode): TableCellAlign | undefined {
  const attrAlign = node.attrs.align?.toLowerCase();
  if (attrAlign === 'left' || attrAlign === 'center' || attrAlign === 'right') return attrAlign;
  const style = node.attrs.style;
  if (style) {
    const m = style.match(/text-align\s*:\s*(left|center|right)/i);
    if (m?.[1]) return m[1].toLowerCase() as TableCellAlign;
  }
  return undefined;
}

function clampSpan(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 1) return undefined;
  return Math.min(n, 32);
}

interface BuildContext {
  baseOrigin?: string;
  warnings: string[];
  hasComplexStructure: boolean;
}

function extractImageMeta(
  node: HtmlElementNode,
  ctx: BuildContext,
  overrideHref?: string,
  overrideCaption?: string,
):
  | { kind: 'image'; src: string; alt: string; caption?: string; origUrl?: string }
  | { kind: 'text'; text: string }
  | null {
  const rawSrc = node.attrs.src || node.attrs['data-src'] || node.attrs['data-orig-src'];
  const targetCandidate = overrideHref || rawSrc;
  const resolved = resolveSafeUrl(targetCandidate, ctx.baseOrigin);
  if (!resolved) return null;

  const altRaw = (node.attrs.alt || '').replace(/[[\]]/g, '').trim();
  if (isTrackingOrNoiseImage(node, resolved.url)) return null;
  if (isEmojiImage(node, resolved.url)) {
    const text = altRaw && !/^:[a-z0-9_+-]+:$/i.test(altRaw) ? altRaw : '';
    return text ? { kind: 'text', text } : null;
  }
  if (resolved.omittedDataImage) {
    return { kind: 'text', text: `[已省略内联图片: ${altRaw || '图片'}]` };
  }
  return {
    kind: 'image',
    src: resolved.url,
    origUrl: resolved.url,
    alt: altRaw || overrideCaption || '图片',
    caption: overrideCaption || undefined,
  };
}

function collapseInlineWhitespace(text: string): string {
  return text.replace(/[ \t\r\n]+/g, ' ');
}

function renderInlineNodes(nodes: HtmlNode[], ctx: BuildContext): string {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += collapseInlineWhitespace(node.value);
      continue;
    }
    if (isDroppedSubtree(node)) continue;
    const tag = node.tag;
    if (tag === 'br') {
      out = out.replace(/[ \t]+$/, '');
      out += '\n';
      continue;
    }
    if (tag === 'code') {
      out += formatCodeInline(getRawTextContent(node));
      continue;
    }
    if (tag === 'strong' || tag === 'b') {
      const inner = renderInlineNodes(node.children, ctx).trim();
      if (inner) out += `**${inner}**`;
      continue;
    }
    if (tag === 'em' || tag === 'i') {
      const inner = renderInlineNodes(node.children, ctx).trim();
      if (inner) out += `*${inner}*`;
      continue;
    }
    if (tag === 'del' || tag === 's' || tag === 'strike') {
      const inner = renderInlineNodes(node.children, ctx).trim();
      if (inner) out += `~~${inner}~~`;
      continue;
    }
    if (tag === 'img') {
      const img = extractImageMeta(node, ctx);
      if (!img) continue;
      if (img.kind === 'text') {
        out += img.text;
      } else {
        out += `![${img.alt}](${img.src})`;
      }
      continue;
    }
    if (tag === 'a') {
      const classes = getClasses(node);
      if (classes.has('anchor')) continue;
      const hrefSafe = resolveSafeUrl(node.attrs.href, ctx.baseOrigin, { allowHashOnly: true });
      const imgChild = findFirstByTag(node, 'img');
      if (
        imgChild &&
        (classes.has('lightbox') ||
          (hrefSafe && /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(hrefSafe.url)))
      ) {
        const metaTitle = node.attrs.title?.trim() || undefined;
        const img = extractImageMeta(imgChild, ctx, hrefSafe?.url, metaTitle);
        if (img?.kind === 'image') {
          out += `![${img.alt}](${img.src})`;
          continue;
        }
      }
      const label = renderInlineNodes(node.children, ctx).trim();
      if (!hrefSafe) {
        out += label;
        continue;
      }
      if (hrefSafe.url.startsWith('#') && !label) continue;
      out += `[${(label || hrefSafe.url).replace(/\n/g, ' ')}](${hrefSafe.url})`;
      continue;
    }
    if (tag === 'iframe') {
      const srcSafe = resolveSafeUrl(node.attrs.src, ctx.baseOrigin);
      const title = node.attrs.title?.trim() || '外部嵌入内容';
      if (srcSafe) {
        out += `[${title}](${srcSafe.url})`;
        ctx.warnings.push(`外部嵌入内容已降级为原链接：${title}`);
      }
      continue;
    }
    out += renderInlineNodes(node.children, ctx);
  }
  return out;
}

function cleanParagraphText(raw: string): string {
  return raw
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim();
}

function parseListNode(node: HtmlElementNode, ctx: BuildContext): StructuredBlock {
  const ordered = node.tag === 'ol';
  const parsedStart = Number.parseInt(node.attrs.start ?? '', 10);
  const start = ordered && Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : 1;
  const items: StructuredListItem[] = [];

  for (const child of node.children) {
    if (child.kind !== 'element' || child.tag !== 'li') continue;
    const inlineParts: HtmlNode[] = [];
    const childBlocks: StructuredBlock[] = [];
    const flushInline = () => {
      if (inlineParts.length === 0) return;
      const text = cleanParagraphText(renderInlineNodes(inlineParts, ctx));
      inlineParts.length = 0;
      if (text) childBlocks.push({ type: 'paragraph', text });
    };

    for (const liChild of child.children) {
      if (
        liChild.kind === 'element' &&
        (liChild.tag === 'ul' ||
          liChild.tag === 'ol' ||
          liChild.tag === 'pre' ||
          liChild.tag === 'blockquote' ||
          liChild.tag === 'table' ||
          liChild.tag === 'details')
      ) {
        flushInline();
        childBlocks.push(...parseBlockNodes([liChild], ctx));
      } else if (liChild.kind === 'element' && liChild.tag === 'p') {
        flushInline();
        const pText = cleanParagraphText(renderInlineNodes(liChild.children, ctx));
        if (pText) childBlocks.push({ type: 'paragraph', text: pText });
      } else {
        inlineParts.push(liChild);
      }
    }
    flushInline();

    const firstPara = childBlocks[0]?.type === 'paragraph' ? childBlocks.shift() : undefined;
    items.push({
      text: firstPara?.type === 'paragraph' ? firstPara.text : '',
      children: childBlocks,
    });
  }

  return { type: 'list', ordered, start, items };
}

function parseTableNode(node: HtmlElementNode, ctx: BuildContext): StructuredTableBlock | null {
  let caption: string | undefined;
  const headerRows: HtmlElementNode[] = [];
  const bodyRows: HtmlElementNode[] = [];
  const collectRows = (container: HtmlElementNode, inHead: boolean) => {
    for (const child of container.children) {
      if (child.kind !== 'element') continue;
      if (child.tag === 'caption') {
        const cap = cleanParagraphText(getTextContent(child));
        if (cap) caption = cap;
      } else if (child.tag === 'thead') {
        collectRows(child, true);
      } else if (child.tag === 'tbody' || child.tag === 'tfoot') {
        collectRows(child, false);
      } else if (child.tag === 'tr') {
        if (inHead) headerRows.push(child);
        else bodyRows.push(child);
      }
    }
  };
  collectRows(node, false);

  if (headerRows.length === 0 && bodyRows.length > 0) {
    const firstCells = bodyRows[0]!.children.filter(
      (c): c is HtmlElementNode => c.kind === 'element' && (c.tag === 'th' || c.tag === 'td'),
    );
    if (firstCells.length > 0 && firstCells.every((c) => c.tag === 'th')) {
      headerRows.push(bodyRows.shift()!);
    }
  }

  let hasComplex = Boolean(caption) || headerRows.length > 1;
  const parseRow = (tr: HtmlElementNode, isHeadRow: boolean): TableCellBlock[] => {
    const cells: TableCellBlock[] = [];
    for (const c of tr.children) {
      if (c.kind !== 'element' || (c.tag !== 'th' && c.tag !== 'td')) continue;
      const colspan = clampSpan(c.attrs.colspan);
      const rowspan = clampSpan(c.attrs.rowspan);
      const align = parseAlign(c);
      if (colspan || rowspan) hasComplex = true;

      const hasBlockChildren = c.children.some(
        (ch) =>
          ch.kind === 'element' &&
          (ch.tag === 'p' ||
            ch.tag === 'ul' ||
            ch.tag === 'ol' ||
            ch.tag === 'pre' ||
            ch.tag === 'blockquote'),
      );
      const cellBlocks = hasBlockChildren ? parseBlockNodes(c.children, ctx) : undefined;
      if (cellBlocks && cellBlocks.length > 1) hasComplex = true;

      const text = cellBlocks
        ? cellBlocks
            .map((b) => (b.type === 'paragraph' ? b.text : blockToMarkdown(b)))
            .filter(Boolean)
            .join('\n')
        : cleanParagraphText(renderInlineNodes(c.children, ctx));

      cells.push({
        text,
        ...(cellBlocks?.length ? { blocks: cellBlocks } : {}),
        ...(colspan ? { colspan } : {}),
        ...(rowspan ? { rowspan } : {}),
        ...(align ? { align } : {}),
        ...(isHeadRow || c.tag === 'th' ? { isHeader: true } : {}),
      });
    }
    return cells;
  };

  const headers = headerRows.length > 0 ? parseRow(headerRows[0]!, true) : [];
  const rows = [
    ...headerRows.slice(1).map((tr) => parseRow(tr, true)),
    ...bodyRows.map((tr) => parseRow(tr, false)),
  ].filter((r) => r.length > 0);

  if (headers.length === 0 && rows.length === 0) return null;
  if (hasComplex) ctx.hasComplexStructure = true;

  return {
    type: 'table',
    ...(caption ? { caption } : {}),
    headers,
    rows,
    hasComplexStructure: hasComplex,
  };
}

function parseQuoteAside(node: HtmlElementNode, ctx: BuildContext): StructuredBlock | null {
  let cite: string | undefined;
  let citeUrl: string | undefined;
  const contentNodes: HtmlNode[] = [];

  for (const child of node.children) {
    if (child.kind === 'element') {
      const classes = getClasses(child);
      if (classes.has('title')) {
        const cleanTitle = getTextContent(child).replace(/\s+/g, ' ').replace(/:\s*$/, '').trim();
        if (cleanTitle) cite = cleanTitle;
        else if (node.attrs['data-username']) cite = node.attrs['data-username'];
        continue;
      }
      if (classes.has('quote-controls')) continue;
    }
    contentNodes.push(child);
  }

  if (!cite && node.attrs['data-username']) {
    cite = node.attrs['data-username'];
  }
  const topicId = node.attrs['data-topic'];
  const postNum = node.attrs['data-post'];
  if (topicId && /^\d+$/.test(topicId) && ctx.baseOrigin) {
    const suffix = postNum && /^\d+$/.test(postNum) && postNum !== '1' ? `/${postNum}` : '';
    const safe = resolveSafeUrl(`/t/topic/${topicId}${suffix}`, ctx.baseOrigin);
    if (safe) citeUrl = safe.url;
  }

  const blocks = parseBlockNodes(contentNodes, ctx);
  if (blocks.length === 0 && !cite) return null;
  return {
    type: 'quote',
    ...(cite ? { cite } : {}),
    ...(citeUrl ? { citeUrl } : {}),
    blocks,
  };
}

function parseOnebox(node: HtmlElementNode, ctx: BuildContext): StructuredBlock | null {
  const linkEl = findFirstByTag(node, 'a');
  const h3 = findFirstByTag(node, 'h3');
  const titleLink = (h3 && findFirstByTag(h3, 'a')) || linkEl;
  const hrefSafe = resolveSafeUrl(
    titleLink?.attrs.href ?? node.attrs['data-onebox-src'],
    ctx.baseOrigin,
  );
  const title = cleanParagraphText(
    titleLink ? getTextContent(titleLink) : h3 ? getTextContent(h3) : '',
  );
  const pEl = findFirstByTag(node, 'p');
  const description = pEl ? cleanParagraphText(getTextContent(pEl)) : undefined;
  if (!hrefSafe && !title) {
    return null;
  }
  if (hrefSafe) {
    ctx.hasComplexStructure = true;
    return {
      type: 'onebox',
      title: title || hrefSafe.url,
      url: hrefSafe.url,
      ...(description ? { description } : {}),
    };
  }
  return { type: 'paragraph', text: [title, description].filter(Boolean).join(' — ') };
}

function parseBlockNodes(nodes: HtmlNode[], ctx: BuildContext): StructuredBlock[] {
  const blocks: StructuredBlock[] = [];
  const inlineBuf: HtmlNode[] = [];

  const flushInline = () => {
    if (inlineBuf.length === 0) return;
    const text = cleanParagraphText(renderInlineNodes(inlineBuf, ctx));
    inlineBuf.length = 0;
    if (text) blocks.push({ type: 'paragraph', text });
  };

  for (const node of nodes) {
    if (node.kind === 'text') {
      inlineBuf.push(node);
      continue;
    }
    if (isDroppedSubtree(node)) continue;
    const tag = node.tag;
    const classes = getClasses(node);

    // 标题 h1~h6
    if (/^h[1-6]$/.test(tag)) {
      flushInline();
      const level = Number.parseInt(tag[1]!, 10);
      const text = cleanParagraphText(renderInlineNodes(node.children, ctx)).replace(/\n/g, ' ');
      if (text) blocks.push({ type: 'heading', level, text });
      continue;
    }

    // 围栏代码块
    if (tag === 'pre') {
      flushInline();
      const codeEl = findFirstByTag(node, 'code');
      const cls = codeEl?.attrs.class ?? node.attrs.class ?? '';
      const langMatch = cls.match(/(?:lang|language)-([a-zA-Z0-9_+-]+)/);
      const lang = langMatch?.[1] ?? '';
      const raw = getRawTextContent(codeEl ?? node).replace(/\r\n/g, '\n');
      blocks.push({ type: 'code', lang, text: raw });
      continue;
    }

    // 表格
    if (tag === 'table') {
      flushInline();
      const table = parseTableNode(node, ctx);
      if (table) blocks.push(table);
      continue;
    }

    // 列表
    if (tag === 'ul' || tag === 'ol') {
      flushInline();
      blocks.push(parseListNode(node, ctx));
      continue;
    }

    // Discourse 引用与标准 blockquote
    if (tag === 'aside' && classes.has('quote')) {
      flushInline();
      const q = parseQuoteAside(node, ctx);
      if (q) blocks.push(q);
      continue;
    }
    if (tag === 'blockquote') {
      flushInline();
      const innerBlocks = parseBlockNodes(node.children, ctx);
      if (innerBlocks.length > 0) blocks.push({ type: 'quote', blocks: innerBlocks });
      continue;
    }

    // Onebox 链接卡片
    if (tag === 'aside' && classes.has('onebox')) {
      flushInline();
      const card = parseOnebox(node, ctx);
      if (card) blocks.push(card);
      continue;
    }

    // 折叠 details/summary
    if (tag === 'details') {
      flushInline();
      const summaryEl = node.children.find(
        (c): c is HtmlElementNode => c.kind === 'element' && c.tag === 'summary',
      );
      const summary = summaryEl
        ? cleanParagraphText(getTextContent(summaryEl)).replace(/\n/g, ' ') || '折叠内容'
        : '折叠内容';
      const rest = node.children.filter((c) => c !== summaryEl);
      const innerBlocks = parseBlockNodes(rest, ctx);
      ctx.hasComplexStructure = true;
      blocks.push({ type: 'details', summary, blocks: innerBlocks });
      continue;
    }

    // figure / figcaption 与 Discourse lightbox-wrapper
    if (tag === 'figure' || (tag === 'div' && classes.has('lightbox-wrapper'))) {
      flushInline();
      const figcaptionEl = findFirstByTag(node, 'figcaption');
      const metaFilename = node.children.find(
        (c): c is HtmlElementNode =>
          c.kind === 'element' && c.tag === 'a' && getClasses(c).has('lightbox'),
      );
      const captionText = figcaptionEl
        ? cleanParagraphText(getTextContent(figcaptionEl)).replace(/\n/g, ' ')
        : undefined;
      const lightboxAnchor = metaFilename ?? findFirstByTag(node, 'a');
      const imgEl = findFirstByTag(node, 'img');
      if (imgEl) {
        const href =
          lightboxAnchor && (getClasses(lightboxAnchor).has('lightbox') || tag === 'figure')
            ? resolveSafeUrl(lightboxAnchor.attrs.href, ctx.baseOrigin)?.url
            : undefined;
        const img = extractImageMeta(
          imgEl,
          ctx,
          href,
          captionText || lightboxAnchor?.attrs.title?.trim() || undefined,
        );
        if (img?.kind === 'image') {
          blocks.push({
            type: 'image',
            src: img.src,
            origUrl: img.origUrl,
            alt: img.alt,
            ...(img.caption ? { caption: img.caption } : {}),
          });
          continue;
        }
        if (img?.kind === 'text') {
          blocks.push({ type: 'paragraph', text: img.text });
          continue;
        }
      }
      blocks.push(...parseBlockNodes(node.children, ctx));
      continue;
    }

    // 独立水平分隔线
    if (tag === 'hr') {
      flushInline();
      blocks.push({ type: 'hr' });
      continue;
    }

    // 独立段落
    if (tag === 'p') {
      flushInline();
      // 若 <p> 中仅包含图片（常见 Discourse 输出），提为独立图片块以保留图注结构
      const meaningful = node.children.filter((c) => !(c.kind === 'text' && !c.value.trim()));
      if (
        meaningful.length === 1 &&
        meaningful[0]?.kind === 'element' &&
        (meaningful[0].tag === 'img' ||
          (meaningful[0].tag === 'a' && findFirstByTag(meaningful[0], 'img')))
      ) {
        const el = meaningful[0];
        const imgEl = el.tag === 'img' ? el : findFirstByTag(el, 'img')!;
        const href =
          el.tag === 'a' ? resolveSafeUrl(el.attrs.href, ctx.baseOrigin)?.url : undefined;
        const img = extractImageMeta(
          imgEl,
          ctx,
          href,
          el.tag === 'a' ? el.attrs.title?.trim() || undefined : undefined,
        );
        if (img?.kind === 'image') {
          blocks.push({
            type: 'image',
            src: img.src,
            origUrl: img.origUrl,
            alt: img.alt,
            ...(img.caption ? { caption: img.caption } : {}),
          });
          continue;
        }
        if (img?.kind === 'text') {
          blocks.push({ type: 'paragraph', text: img.text });
          continue;
        }
        continue;
      }
      const pText = cleanParagraphText(renderInlineNodes(node.children, ctx));
      if (pText) blocks.push({ type: 'paragraph', text: pText });
      continue;
    }

    // 媒体与嵌入降级（不发第三方请求，仅保留有意义的标题/原链接）
    if (tag === 'iframe') {
      flushInline();
      const srcSafe = resolveSafeUrl(node.attrs.src, ctx.baseOrigin);
      const title = node.attrs.title?.trim() || '外部嵌入内容';
      if (srcSafe) {
        blocks.push({ type: 'paragraph', text: `[外部嵌入：${title}](${srcSafe.url})` });
        ctx.warnings.push(`已降级外部嵌入为链接：${title}`);
      }
      continue;
    }
    if (tag === 'video' || tag === 'audio') {
      flushInline();
      const srcEl = findFirstByTag(node, 'source');
      const srcSafe = resolveSafeUrl(node.attrs.src || srcEl?.attrs.src, ctx.baseOrigin);
      const label = tag === 'video' ? '视频媒体' : '音频媒体';
      if (srcSafe) {
        blocks.push({ type: 'paragraph', text: `[${label}](${srcSafe.url})` });
        ctx.warnings.push(`已降级${label}为原链接`);
      }
      continue;
    }

    // 未知/常规块级容器（div/section/article/header/footer/main/aside）：提取有效子内容
    if (
      tag === 'div' ||
      tag === 'section' ||
      tag === 'article' ||
      tag === 'header' ||
      tag === 'footer' ||
      tag === 'main' ||
      tag === 'aside'
    ) {
      flushInline();
      blocks.push(...parseBlockNodes(node.children, ctx));
      continue;
    }

    inlineBuf.push(node);
  }

  flushInline();
  return blocks;
}

function serializeTableMarkdown(table: StructuredTableBlock): string {
  const parts: string[] = [];
  if (table.caption) {
    parts.push(`**表注：${table.caption}**`);
  }

  // 计算展开列数以生成矩形 GFM 降级表，保障外部查看器可读且不串列
  const grid: string[][] = [];
  const rowSpanLeft: number[] = [];
  const colAligns: Array<TableCellAlign | undefined> = [];

  const placeRow = (cells: TableCellBlock[], isHeader: boolean) => {
    const outRow: string[] = [];
    let col = 0;
    const advanceOccupied = () => {
      while ((rowSpanLeft[col] ?? 0) > 0) {
        outRow[col] = '';
        rowSpanLeft[col] = (rowSpanLeft[col] ?? 1) - 1;
        col++;
      }
    };
    for (const cell of cells) {
      advanceOccupied();
      const spanC = Math.max(1, cell.colspan ?? 1);
      const spanR = Math.max(1, cell.rowspan ?? 1);
      const cellMd = escapeTablePipe(cell.text).replace(/\n/g, '<br>');
      outRow[col] = cellMd;
      if (isHeader && cell.align) colAligns[col] = cell.align;
      if (!isHeader && !colAligns[col] && cell.align) colAligns[col] = cell.align;
      if (spanR > 1) rowSpanLeft[col] = spanR - 1;
      for (let k = 1; k < spanC; k++) {
        outRow[col + k] = '';
        if (spanR > 1) rowSpanLeft[col + k] = spanR - 1;
      }
      col += spanC;
    }
    advanceOccupied();
    grid.push(outRow);
  };

  if (table.headers.length > 0) placeRow(table.headers, true);
  for (const r of table.rows) placeRow(r, false);

  const width = Math.max(1, ...grid.map((r) => r.length));
  for (const r of grid) {
    while (r.length < width) r.push('');
  }

  const formatRow = (r: string[]) => `| ${r.join(' | ')} |`;
  const sep = `| ${Array.from({ length: width }, (_, idx) => {
    const a = colAligns[idx];
    if (a === 'center') return ':---:';
    if (a === 'right') return '---:';
    return '---';
  }).join(' | ')} |`;

  const lines: string[] = [];
  if (table.headers.length > 0) {
    lines.push(formatRow(grid[0]!));
    lines.push(sep);
    for (let i = 1; i < grid.length; i++) lines.push(formatRow(grid[i]!));
  } else {
    lines.push(formatRow(Array.from({ length: width }, (_, i) => `列 ${i + 1}`)));
    lines.push(sep);
    for (const r of grid) lines.push(formatRow(r));
  }

  parts.push(lines.join('\n'));
  return parts.join('\n\n');
}

function serializeListMarkdown(
  block: Extract<StructuredBlock, { type: 'list' }>,
  depth = 0,
): string {
  const indent = '  '.repeat(depth);
  const lines: string[] = [];
  let num = block.start;

  for (const item of block.items) {
    const marker = block.ordered ? `${num++}. ` : '- ';
    const itemLines = item.text ? item.text.split('\n') : [''];
    lines.push(`${indent}${marker}${itemLines[0] ?? ''}`.trimEnd());
    for (let j = 1; j < itemLines.length; j++) {
      lines.push(`${indent}  ${itemLines[j]}`);
    }
    for (const child of item.children) {
      if (child.type === 'list') {
        lines.push(serializeListMarkdown(child, depth + 1));
      } else {
        const sub = blockToMarkdown(child)
          .split('\n')
          .map((l) => (l ? `${indent}  ${l}` : ''))
          .join('\n');
        lines.push(sub);
      }
    }
  }
  return lines.join('\n');
}

export function blockToMarkdown(block: StructuredBlock): string {
  switch (block.type) {
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, block.level)))} ${block.text}`;
    case 'paragraph':
      return block.text;
    case 'code': {
      const fence = makeCodeFence(block.text);
      return `${fence}${block.lang}\n${block.text}\n${fence}`;
    }
    case 'quote': {
      const inner = block.blocks.map(blockToMarkdown).filter(Boolean).join('\n\n');
      const header = block.cite
        ? block.citeUrl
          ? `[${block.cite}](${block.citeUrl})：`
          : `${block.cite}：`
        : '';
      const combined = [header, inner].filter(Boolean).join('\n');
      return combined
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    }
    case 'list':
      return serializeListMarkdown(block, 0);
    case 'table':
      return serializeTableMarkdown(block);
    case 'image':
      if (block.caption && block.caption !== block.alt) {
        return `![${block.alt}](${block.src})\n\n*${block.caption}*`;
      }
      return `![${block.alt}](${block.src})`;
    case 'details': {
      const inner = block.blocks.map(blockToMarkdown).filter(Boolean).join('\n\n');
      return `:::details ${block.summary}\n${inner}\n:::`;
    }
    case 'onebox': {
      const lines = [`**[${block.title}](${block.url})**`];
      if (block.description) lines.push(block.description);
      return lines.map((l) => `> ${l}`).join('\n');
    }
    case 'hr':
      return '---';
  }
}

/**
 * 统一正文解析入口（零 DOMParser，支持 Chrome MV3 后台 / 浏览器 / Node）：
 * 输出清洗后的 Markdown 与严格白名单结构化节点，供阶段 2 渲染、阶段 3 冷存储与阶段 4 更新候选复用。
 */
export function parsePostContent(
  rawHtml: string,
  baseOrigin?: string,
  limits?: ParseLimits,
): ParsePostContentResult {
  if (!rawHtml?.trim()) {
    return {
      ok: false,
      markdown: '',
      blocks: [],
      hasComplexStructure: false,
      warnings: [],
      errorReason: 'empty',
      parserVersion: PARSER_VERSION,
    };
  }

  const resolvedLimits: Required<ParseLimits> = {
    maxInputChars: limits?.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS,
    maxNodes: limits?.maxNodes ?? DEFAULT_MAX_NODES,
    maxDepth: limits?.maxDepth ?? DEFAULT_MAX_DEPTH,
  };

  const parsed = parseHtmlFragment(rawHtml, resolvedLimits);
  if (!parsed.ok) {
    return {
      ok: false,
      markdown: '',
      blocks: [],
      hasComplexStructure: false,
      warnings: parsed.warnings,
      errorReason: parsed.reason,
      parserVersion: PARSER_VERSION,
    };
  }

  const ctx: BuildContext = {
    baseOrigin,
    warnings: [...parsed.warnings],
    hasComplexStructure: false,
  };
  const blocks = parseBlockNodes(parsed.root.children, ctx);
  const markdown = blocks.map(blockToMarkdown).filter(Boolean).join('\n\n').trim();

  if (!markdown) {
    return {
      ok: false,
      markdown: '',
      blocks: [],
      hasComplexStructure: false,
      warnings: ctx.warnings,
      errorReason: 'empty',
      parserVersion: PARSER_VERSION,
    };
  }

  return {
    ok: true,
    markdown,
    blocks,
    hasComplexStructure: ctx.hasComplexStructure,
    warnings: ctx.warnings,
    parserVersion: PARSER_VERSION,
  };
}

/**
 * 供阶段 4 单楼层更新复用的纯候选提取接口：
 * 严格核对主题、楼层及可用的 postId 身份，绝不允许跨楼或超限伪造候选。
 */
export function extractUpdateCandidate(input: UpdateCandidateInput): UpdateCandidateResult {
  const isPositiveInt = (v: unknown): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v > 0;

  if (!isPositiveInt(input.actualTopicId) || input.actualTopicId !== input.expectedTopicId) {
    return {
      ok: false,
      reason: 'identity-mismatch',
      detail: `主题编号缺失或不匹配：期望 ${input.expectedTopicId}，实际 ${String(input.actualTopicId)}`,
    };
  }
  if (
    !isPositiveInt(input.actualPostNumber) ||
    input.actualPostNumber !== input.expectedPostNumber
  ) {
    return {
      ok: false,
      reason: 'identity-mismatch',
      detail: `楼层缺失或不匹配：期望 #${input.expectedPostNumber}，实际 #${String(input.actualPostNumber)}`,
    };
  }
  if (
    input.expectedPostId !== undefined &&
    (!isPositiveInt(input.actualPostId) || input.actualPostId !== input.expectedPostId)
  ) {
    return {
      ok: false,
      reason: 'identity-mismatch',
      detail: `postId 缺失或不匹配：期望 ${input.expectedPostId}，实际 ${String(input.actualPostId)}`,
    };
  }

  const parsed = parsePostContent(input.cookedHtml, input.baseOrigin, input.limits);
  if (!parsed.ok) {
    return {
      ok: false,
      reason: parsed.errorReason ?? 'empty',
      detail: parsed.warnings[0] ?? '正文解析失败或为空',
    };
  }

  return {
    ok: true,
    topicId: input.actualTopicId,
    postNumber: input.actualPostNumber,
    postId: isPositiveInt(input.actualPostId) ? input.actualPostId : undefined,
    postCreatedAt: input.postCreatedAt,
    editedAt: input.editedAt,
    markdown: parsed.markdown,
    blocks: parsed.blocks,
    hasComplexStructure: parsed.hasComplexStructure,
    warnings: parsed.warnings,
    parserVersion: parsed.parserVersion,
  };
}
