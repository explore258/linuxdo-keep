import {
  Check,
  Copy,
  ExternalLink,
  ImageOff,
  Maximize2,
  RefreshCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { sendMessage } from '@/core/messaging/protocol';
import { cn } from '@/ui/lib/utils';

export interface MarkdownHeading {
  id: string;
  level: number;
  text: string;
}

interface ListItemNode {
  id: string;
  text: string;
  indent: number;
}

interface TableCellNode {
  id: string;
  text: string;
  align: 'left' | 'center' | 'right';
}

interface TableRowNode {
  id: string;
  cells: TableCellNode[];
}

type MarkdownBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: ListItemNode[] }
  | {
      type: 'table';
      headers: TableCellNode[];
      rows: TableRowNode[];
    }
  | { type: 'image'; alt: string; src: string; origUrl?: string }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

/** 剥离旧快照标题中残留的 Discourse 装饰锚点（如 [#slug](#slug)、[](https://...#anchor)、[¶](#...)） */
export function cleanHeadingMarkdown(raw: string): string {
  return raw
    .replace(/^(?:\[\s*\]\((?:https?:\/\/[^\s)]*#[^\s)]*|#[^\s)]*)\)\s*)+/g, '')
    .replace(/^(?:\[(?:#[^\]]+|¶|🔗)\]\((?:https?:\/\/[^\s)]*#[^\s)]*|#[^\s)]*)\)\s*)+/g, '')
    .replace(/(?:\s*\[\s*\]\((?:https?:\/\/[^\s)]*#[^\s)]*|#[^\s)]*)\))+$/g, '')
    .replace(/(?:\s*\[(?:#[^\]]+|¶|🔗)\]\((?:https?:\/\/[^\s)]*#[^\s)]*|#[^\s)]*)\))+$/g, '')
    .trim();
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[!\[([^\]]*)\]\([^)]+\)\]\([^)]+\)/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim();
}

export function buildHeadingId(index: number, idPrefix?: string): string {
  return idPrefix ? `${idPrefix}-md-heading-${index}` : `md-heading-${index}`;
}

/** 提取正文中的标题层级，供长文分级大纲定位使用（支持按楼层前缀生成稳定唯一 ID） */
export function extractMarkdownHeadings(markdown: string, idPrefix?: string): MarkdownHeading[] {
  if (!markdown.trim()) return [];
  const blocks = parseMarkdownBlocks(markdown);
  const headings: MarkdownHeading[] = [];
  let headingIndex = 0;
  for (const block of blocks) {
    if (block.type !== 'heading') continue;
    const cleaned = cleanHeadingMarkdown(block.text);
    const cleanText = stripInlineMarkdown(cleaned) || cleaned || block.text;
    headings.push({
      id: buildHeadingId(headingIndex++, idPrefix),
      level: block.level,
      text: cleanText,
    });
  }
  return headings;
}

const STANDALONE_NESTED_IMG_RE =
  /^\[!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)\]\((https?:\/\/[^\s)]+)\)$/;
const STANDALONE_IMG_RE = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const UL_ITEM_RE = /^(\s*)[-*+]\s+(.*)$/;
const OL_ITEM_RE = /^(\s*)(\d+)\.\s+(.*)$/;
const TABLE_SEP_CELL_RE = /^:?-{2,}:?$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseTableSeparator(line: string): Array<'left' | 'center' | 'right'> | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length < 2) return null;
  const alignments: Array<'left' | 'center' | 'right'> = [];
  for (const cell of cells) {
    if (!TABLE_SEP_CELL_RE.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) alignments.push('center');
    else if (cell.endsWith(':')) alignments.push('right');
    else alignments.push('left');
  }
  return alignments;
}

function isTableStart(lines: string[], index: number): boolean {
  const headerLine = (lines[index] ?? '').trim();
  const sepLine = (lines[index + 1] ?? '').trim();
  if (!headerLine || !sepLine || !headerLine.includes('|')) return false;
  const sep = parseTableSeparator(sepLine);
  if (!sep) return false;
  const headerCells = splitTableRow(headerLine);
  return headerCells.length >= 2;
}

function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      blocks.push({ type: 'code', lang, text: codeLines.join('\n') });
      i++;
      continue;
    }

    // 独立图片行（兼容老版本保存的 Lightbox 嵌套 [![alt](thumb)](orig) 与新版 ![alt](orig)）
    const nestedImg = trimmed.match(STANDALONE_NESTED_IMG_RE);
    if (nestedImg?.[2] && nestedImg[3]) {
      blocks.push({
        type: 'image',
        alt: nestedImg[1] || '图片',
        src: nestedImg[3],
        origUrl: nestedImg[3],
      });
      i++;
      continue;
    }
    const singleImg = trimmed.match(STANDALONE_IMG_RE);
    if (singleImg?.[2]) {
      blocks.push({
        type: 'image',
        alt: singleImg[1] || '图片',
        src: singleImg[2],
        origUrl: singleImg[2],
      });
      i++;
      continue;
    }

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch?.[1] && headingMatch[2]) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // GFM 表格块（支持局部横向滚动）
    if (isTableStart(lines, i)) {
      const tableStartLine = i;
      const rawHeaders = splitTableRow(lines[i] ?? '');
      const alignments = parseTableSeparator(lines[i + 1] ?? '') ?? rawHeaders.map(() => 'left');
      const headers: TableCellNode[] = rawHeaders.map((text, col) => ({
        id: `th-${tableStartLine}-${col}`,
        text,
        align: alignments[col] ?? 'left',
      }));
      i += 2;
      const rows: TableRowNode[] = [];
      while (i < lines.length) {
        const rowLine = (lines[i] ?? '').trim();
        if (!rowLine?.includes('|')) break;
        const cells = splitTableRow(rowLine);
        while (cells.length < headers.length) cells.push('');
        const rowLineIdx = i;
        rows.push({
          id: `tr-${rowLineIdx}`,
          cells: cells.slice(0, headers.length).map((text, col) => ({
            id: `td-${rowLineIdx}-${col}`,
            text,
            align: alignments[col] ?? 'left',
          })),
        });
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    // 区分无序列表与有序列表，保留起始编号与缩进层级
    const ulFirst = line.match(UL_ITEM_RE);
    if (ulFirst) {
      const items: ListItemNode[] = [];
      while (i < lines.length) {
        const curLine = lines[i] ?? '';
        const match = curLine.match(UL_ITEM_RE);
        if (!match) break;
        items.push({
          id: `ul-${i}`,
          indent: Math.min(3, Math.floor((match[1]?.length ?? 0) / 2)),
          text: match[2] ?? '',
        });
        i++;
      }
      blocks.push({ type: 'list', ordered: false, start: 1, items });
      continue;
    }

    const olFirst = line.match(OL_ITEM_RE);
    if (olFirst) {
      const start = Number.parseInt(olFirst[2] ?? '1', 10) || 1;
      const items: ListItemNode[] = [];
      while (i < lines.length) {
        const curLine = lines[i] ?? '';
        const match = curLine.match(OL_ITEM_RE);
        if (!match) break;
        items.push({
          id: `ol-${i}`,
          indent: Math.min(3, Math.floor((match[1]?.length ?? 0) / 2)),
          text: match[3] ?? '',
        });
        i++;
      }
      blocks.push({ type: 'list', ordered: true, start, items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const curRaw = lines[i] ?? '';
      const cur = curRaw.trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        STANDALONE_NESTED_IMG_RE.test(cur) ||
        STANDALONE_IMG_RE.test(cur) ||
        HEADING_RE.test(cur) ||
        isTableStart(lines, i) ||
        cur.startsWith('>') ||
        UL_ITEM_RE.test(curRaw) ||
        OL_ITEM_RE.test(curRaw) ||
        /^(-{3,}|\*{3,})$/.test(cur)
      ) {
        break;
      }
      paraLines.push(curRaw);
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

interface LightboxState {
  src: string;
  origUrl: string;
  alt: string;
}

interface SmartImageProps {
  src: string;
  origUrl?: string;
  alt: string;
  compact?: boolean;
  hideImages?: boolean;
  onZoom: (img: LightboxState) => void;
}

function SmartImage({ src, origUrl, alt, compact, hideImages, onZoom }: SmartImageProps) {
  const targetUrl = origUrl || src;
  const safeAlt = alt || '图片';
  const [resolvedSrc, setResolvedSrc] = useState(src);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'retrying' | 'error'>('loading');
  const [proxyTried, setProxyTried] = useState(false);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);

  useEffect(() => {
    setResolvedSrc(src);
    setStatus('loading');
    setProxyTried(false);
    setErrorDetail(null);
  }, [src]);

  if (!isSafeHttpUrl(src)) return null;

  if (hideImages) {
    return (
      <a
        href={targetUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="hidden-image-placeholder"
        className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-control)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
      >
        <ImageOff className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <span className="truncate">无图模式已隐藏：{safeAlt}（点击查看原图）</span>
        <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
      </a>
    );
  }

  const tryProxyFetch = async () => {
    setStatus('retrying');
    setProxyTried(true);
    try {
      const res = await sendMessage('fetchImageProxy', { url: targetUrl });
      if (res.ok && res.dataUrl) {
        setResolvedSrc(res.dataUrl);
        setStatus('loaded');
        setErrorDetail(null);
        return;
      }
      setErrorDetail(res.error || '无法加载图片');
      setStatus('error');
    } catch (err) {
      setErrorDetail((err as Error).message || '图片代理不可用');
      setStatus('error');
    }
  };

  const handleImgError = () => {
    if (!proxyTried) {
      void tryProxyFetch();
    } else {
      setStatus('error');
    }
  };

  if (status === 'error') {
    return (
      <div
        data-testid="broken-image-card"
        className="my-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-control)] px-3 py-2.5 text-xs text-[var(--text-secondary)]"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ImageOff className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <div className="min-w-0">
            <div className="truncate font-medium">图片加载失败：{safeAlt}</div>
            {errorDetail && (
              <div className="truncate text-[11px] text-[var(--text-muted)]">{errorDetail}</div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void tryProxyFetch()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
            重试
          </button>
          <a
            href={targetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2 py-1 text-[11px] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
          >
            <ExternalLink className="h-3 w-3" />
            打开原图
          </a>
        </div>
      </div>
    );
  }

  return (
    <figure className="my-3 flex flex-col items-center">
      <button
        type="button"
        aria-label={`放大查看图片：${safeAlt}`}
        onClick={() => onZoom({ src: resolvedSrc, origUrl: targetUrl, alt: safeAlt })}
        className="group relative inline-flex max-w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-control)] transition hover:border-[var(--accent)]/60 cursor-zoom-in"
      >
        {status === 'retrying' && (
          <div className="flex items-center gap-2 px-4 py-6 text-xs text-[var(--text-muted)]">
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent-text)]" />
            <span>正在带登录态代理加载图片…</span>
          </div>
        )}
        <img
          data-testid="snapshot-image"
          src={resolvedSrc}
          alt={safeAlt}
          loading="lazy"
          referrerPolicy="no-referrer"
          onLoad={() => setStatus('loaded')}
          onError={handleImgError}
          className={cn(
            'block max-w-full object-contain transition-opacity duration-200',
            compact ? 'max-h-[280px]' : 'max-h-[540px]',
            status === 'retrying' && 'hidden',
          )}
        />
        {status === 'loaded' && (
          <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-slate-950/70 px-2 py-0.5 text-[10px] font-medium text-white opacity-0 backdrop-blur-xs transition group-hover:opacity-100">
            <Maximize2 className="h-2.5 w-2.5" />
            点击放大
          </span>
        )}
      </button>
      {alt && alt !== '图片' && (
        <figcaption className="mt-1.5 text-center text-[11px] text-[var(--text-muted)]">
          {alt}
        </figcaption>
      )}
    </figure>
  );
}

function ImageLightbox({ image, onClose }: { image: LightboxState | null; onClose: () => void }) {
  const [zoomed, setZoomed] = useState(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  if (image && !wasOpenRef.current && typeof document !== 'undefined') {
    prevFocusRef.current = document.activeElement as HTMLElement | null;
  }

  useEffect(() => {
    setZoomed(false);
    if (!image) {
      if (wasOpenRef.current) {
        const prev = prevFocusRef.current;
        prevFocusRef.current = null;
        if (prev?.isConnected) prev.focus();
      }
      wasOpenRef.current = false;
      return;
    }
    wasOpenRef.current = true;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [image, onClose]);

  if (!image) return null;

  return (
    <div
      data-testid="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`图片灯箱：${image.alt || '图片'}`}
      className="fixed inset-0 z-[60] flex flex-col bg-slate-950/90 backdrop-blur-xs"
    >
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5 text-xs text-slate-200">
        <span className="truncate font-medium">{image.alt || '图片预览'}</span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 hover:bg-white/20 cursor-pointer"
          >
            {zoomed ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
            {zoomed ? '适配屏幕' : '原尺寸'}
          </button>
          <a
            href={image.origUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 hover:bg-white/20"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            新窗口打开原图
          </a>
          <button
            type="button"
            aria-label="关闭灯箱"
            onClick={onClose}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        <button
          type="button"
          tabIndex={-1}
          aria-label="点击背景关闭灯箱"
          onClick={onClose}
          className="fixed inset-0 top-12 z-0 cursor-zoom-out"
        />
        <img
          src={image.src}
          alt={image.alt || '图片'}
          referrerPolicy="no-referrer"
          className={cn(
            'relative z-10 rounded-lg shadow-2xl transition-all',
            zoomed ? 'max-w-none' : 'max-h-[82vh] max-w-[90vw] object-contain',
          )}
        />
      </div>
    </div>
  );
}

/** 行内 Markdown 安全渲染（支持嵌套方括号标题链接、嵌套/独立图片、加粗、斜体、删除线、行内代码，零 dangerouslySetInnerHTML） */
function renderInline(
  text: string,
  options: { compact?: boolean; hideImages?: boolean; onZoom: (img: LightboxState) => void },
): ReactNode[] {
  const tokenRegex =
    /\[!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)\]\((https?:\/\/[^\s)]+)\)|!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)|\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\((https?:\/\/[^\s)]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let keyCounter = 0;

  for (const match of text.matchAll(tokenRegex)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      nodes.push(text.slice(lastIndex, index));
    }

    if (match[2] && match[3] && isSafeHttpUrl(match[3])) {
      nodes.push(
        <SmartImage
          key={`nimg-${keyCounter++}`}
          src={match[3]}
          origUrl={match[3]}
          alt={match[1] || '图片'}
          compact={options.compact}
          hideImages={options.hideImages}
          onZoom={options.onZoom}
        />,
      );
    } else if (match[5] && isSafeHttpUrl(match[5])) {
      nodes.push(
        <SmartImage
          key={`img-${keyCounter++}`}
          src={match[5]}
          origUrl={match[5]}
          alt={match[4] || '图片'}
          compact={options.compact}
          hideImages={options.hideImages}
          onZoom={options.onZoom}
        />,
      );
    } else if (match[6] && match[7] && isSafeHttpUrl(match[7])) {
      nodes.push(
        <a
          key={`a-${keyCounter++}`}
          href={match[7]}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-[var(--accent-text)] underline decoration-[var(--accent-text)]/45 underline-offset-2 hover:opacity-85"
        >
          {match[6]}
        </a>,
      );
    } else if (match[8]) {
      nodes.push(
        <code
          key={`code-${keyCounter++}`}
          className="rounded bg-[var(--bg-muted)] px-1.5 py-0.5 font-mono text-[0.88em] text-[var(--text-primary)]"
        >
          {match[8]}
        </code>,
      );
    } else if (match[9]) {
      nodes.push(
        <strong key={`b-${keyCounter++}`} className="font-semibold text-[var(--text-primary)]">
          {match[9]}
        </strong>,
      );
    } else if (match[10]) {
      nodes.push(
        <del key={`del-${keyCounter++}`} className="opacity-75">
          {match[10]}
        </del>,
      );
    } else if (match[11]) {
      nodes.push(
        <em key={`em-${keyCounter++}`} className="italic">
          {match[11]}
        </em>,
      );
    }

    lastIndex = index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function CodeBlockView({ lang, text, compact }: { lang: string; text: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // 忽略剪贴板权限错误
    }
  };

  return (
    <div
      data-testid="md-code-block"
      className="my-3 overflow-hidden rounded-xl border border-slate-800 bg-[#0a1017] text-slate-100"
    >
      <div className="flex items-center justify-between border-b border-slate-800 bg-[#101822] px-3 py-1.5">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[#57dcc6]">
          {lang || 'code'}
        </span>
        <button
          type="button"
          data-testid="md-code-copy-btn"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre
        className={cn(
          'overflow-x-auto font-mono leading-relaxed',
          compact ? 'p-3 text-[11px]' : 'p-4 text-[14px]',
        )}
      >
        <code>{text}</code>
      </pre>
    </div>
  );
}

interface RenderBlocksOptions {
  compact: boolean;
  hideImages: boolean;
  idPrefix?: string;
  onZoom: (img: LightboxState) => void;
  headingCounter: { current: number };
  nested?: boolean;
}

function renderBlocks(blocks: MarkdownBlock[], opts: RenderBlocksOptions): ReactNode[] {
  const inlineOpts = { compact: opts.compact, hideImages: opts.hideImages, onZoom: opts.onZoom };

  return blocks.map((block, idx) => {
    const key = `${block.type}-${idx}`;
    if (block.type === 'image') {
      return (
        <SmartImage
          key={key}
          src={block.src}
          origUrl={block.origUrl}
          alt={block.alt}
          compact={opts.compact}
          hideImages={opts.hideImages}
          onZoom={opts.onZoom}
        />
      );
    }

    if (block.type === 'heading') {
      const headingId = opts.nested
        ? undefined
        : buildHeadingId(opts.headingCounter.current++, opts.idPrefix);
      const cleanedText = cleanHeadingMarkdown(block.text) || block.text;
      const sizeClass = opts.compact
        ? 'text-sm font-semibold'
        : block.level === 1
          ? 'pt-3 text-[26px] font-bold leading-[1.35] tracking-tight'
          : block.level === 2
            ? 'border-b border-[var(--border-subtle)] pt-3.5 pb-1.5 text-[22px] font-semibold leading-[1.38]'
            : block.level === 3
              ? 'pt-2.5 text-[19px] font-semibold leading-[1.4]'
              : 'pt-2 text-[17px] font-semibold leading-[1.45]';
      return (
        <h3
          key={key}
          id={headingId}
          data-md-anchor={headingId ? 'heading' : undefined}
          className={cn('scroll-mt-16 text-[var(--text-primary)]', sizeClass)}
        >
          {renderInline(cleanedText, inlineOpts)}
        </h3>
      );
    }

    if (block.type === 'code') {
      return <CodeBlockView key={key} lang={block.lang} text={block.text} compact={opts.compact} />;
    }

    if (block.type === 'quote') {
      const nestedBlocks = parseMarkdownBlocks(block.text);
      return (
        <blockquote
          key={key}
          className="my-2.5 space-y-2 rounded-r-lg border-l-[3px] border-[var(--accent)]/75 bg-[var(--bg-control)] py-2.5 pl-4 pr-3.5 text-[0.93em] text-[var(--text-secondary)]"
        >
          {renderBlocks(nestedBlocks, { ...opts, nested: true })}
        </blockquote>
      );
    }

    if (block.type === 'table') {
      return (
        <div
          key={key}
          data-testid="md-table-wrapper"
          className="my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)]"
        >
          <table className="w-full min-w-max border-collapse text-left text-[0.9em]">
            <thead className="border-b border-[var(--border-strong)] bg-[var(--bg-control)]">
              <tr>
                {block.headers.map((header) => (
                  <th
                    key={header.id}
                    style={{ textAlign: header.align }}
                    className="px-3 py-2 font-semibold whitespace-nowrap text-[var(--text-primary)]"
                  >
                    {renderInline(header.text, inlineOpts)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row) => (
                <tr key={row.id} className="border-b border-[var(--border-subtle)] last:border-b-0">
                  {row.cells.map((cell) => (
                    <td
                      key={cell.id}
                      style={{ textAlign: cell.align }}
                      className="px-3 py-2 align-top text-[var(--text-body)]"
                    >
                      {renderInline(cell.text, inlineOpts)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    if (block.type === 'list') {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag
          key={key}
          start={block.ordered && block.start !== 1 ? block.start : undefined}
          className={cn('space-y-1.5 pl-6', block.ordered ? 'list-decimal' : 'list-disc')}
        >
          {block.items.map((item) => (
            <li
              key={item.id}
              style={item.indent > 0 ? { marginLeft: `${item.indent * 18}px` } : undefined}
              className="leading-[inherit]"
            >
              {renderInline(item.text, inlineOpts)}
            </li>
          ))}
        </ListTag>
      );
    }

    if (block.type === 'hr') {
      return <hr key={key} className="my-4 border-[var(--border-subtle)]" />;
    }

    const paraAnchorId =
      !opts.nested && opts.idPrefix
        ? `${opts.idPrefix}-p-${idx}`
        : !opts.nested
          ? `md-p-${idx}`
          : undefined;
    return (
      <p
        key={key}
        id={paraAnchorId}
        data-md-anchor={paraAnchorId ? 'paragraph' : undefined}
        className="whitespace-pre-wrap break-words"
      >
        {renderInline(block.text, inlineOpts)}
      </p>
    );
  });
}

export interface MarkdownRendererProps {
  markdown: string;
  compact?: boolean;
  hideImages?: boolean;
  /** 可选：标题与段落锚点前缀（多楼层连读时按楼层隔离，避免同名标题 ID 冲突） */
  idPrefix?: string;
}

export function MarkdownRenderer({
  markdown,
  compact = false,
  hideImages = false,
  idPrefix,
}: MarkdownRendererProps) {
  const [lightboxImage, setLightboxImage] = useState<LightboxState | null>(null);
  const blocks = parseMarkdownBlocks(markdown);
  const headingCounter = { current: 0 };

  return (
    <>
      <div
        className={cn(
          'dokeep-prose text-[var(--text-body)]',
          compact ? 'space-y-3 text-xs leading-relaxed' : 'dokeep-prose-full',
        )}
      >
        {renderBlocks(blocks, {
          compact,
          hideImages,
          idPrefix,
          onZoom: setLightboxImage,
          headingCounter,
        })}
      </div>

      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </>
  );
}
