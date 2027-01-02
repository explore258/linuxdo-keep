import {
  Check,
  Copy,
  Download,
  ExternalLink,
  HardDrive,
  ImageOff,
  Maximize2,
  RefreshCw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type {
  StructuredBlock,
  StructuredTableBlock,
  TableCellBlock,
} from '@/core/discourse/content-model';
import { normalizeMediaUrl } from '@/core/media/url-extract';
import { sendMessage } from '@/core/messaging/protocol';
import type { LocalMediaView } from '@/ui/hooks/useBookmarkMedia';
import {
  getLineIndentKind,
  normalizeLeadingSpacesForIndent,
  splitParagraphIntoLines,
  stripInlineMarkdown,
} from '@/ui/lib/paragraph-indent';
import { cn, formatBytes } from '@/ui/lib/utils';

export interface MarkdownHeading {
  id: string;
  level: number;
  text: string;
}

interface ListItemNode {
  id: string;
  text: string;
  children: MarkdownBlock[];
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
  | { type: 'details'; summary: string; text: string }
  | { type: 'image'; alt: string; src: string; origUrl?: string; caption?: string }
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
const FENCE_OPEN_RE = /^(`{3,})(.*)$/;
const DETAILS_OPEN_RE = /^:::details\s*(.*)$/;

/** 按未转义的竖线切分 GFM 表格行，支持 \| 与行内代码中的 \| */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      buf += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function parseListBlock(
  lines: string[],
  startIndex: number,
  baseIndent: number,
): { block: Extract<MarkdownBlock, { type: 'list' }>; nextIndex: number } {
  const firstLine = lines[startIndex] ?? '';
  const firstOl = firstLine.match(OL_ITEM_RE);
  const ordered = Boolean(firstOl);
  const start = ordered ? Number.parseInt(firstOl?.[2] ?? '1', 10) || 1 : 1;
  const items: ListItemNode[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const curLine = lines[i] ?? '';
    const ulMatch = curLine.match(UL_ITEM_RE);
    const olMatch = curLine.match(OL_ITEM_RE);
    const match = ordered ? olMatch : ulMatch;
    if (!match) break;
    const indent = match[1]?.length ?? 0;
    if (indent !== baseIndent) break;

    const itemText = ordered ? (olMatch?.[3] ?? '') : (ulMatch?.[2] ?? '');
    const id = `${ordered ? 'ol' : 'ul'}-${i}`;
    i++;

    const children: MarkdownBlock[] = [];
    while (i < lines.length) {
      const peek = lines[i] ?? '';
      if (!peek.trim()) break;
      const subUl = peek.match(UL_ITEM_RE);
      const subOl = peek.match(OL_ITEM_RE);
      const subMatch = subUl ?? subOl;
      if (subMatch && (subMatch[1]?.length ?? 0) > baseIndent) {
        const subIndent = subMatch[1]?.length ?? 0;
        const parsedSub = parseListBlock(lines, i, subIndent);
        children.push(parsedSub.block);
        i = parsedSub.nextIndex;
        continue;
      }
      break;
    }

    items.push({ id, text: itemText, children });
  }

  return {
    block: { type: 'list', ordered, start, items },
    nextIndex: i,
  };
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

    const fenceMatch = trimmed.match(FENCE_OPEN_RE);
    if (fenceMatch?.[1]) {
      const fenceLen = fenceMatch[1].length;
      const lang = (fenceMatch[2] ?? '').trim();
      const closeRe = new RegExp(`^\`{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test((lines[i] ?? '').trim())) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      blocks.push({ type: 'code', lang, text: codeLines.join('\n') });
      i++;
      continue;
    }

    const detailsMatch = trimmed.match(DETAILS_OPEN_RE);
    if (detailsMatch) {
      const summary = (detailsMatch[1] ?? '').trim() || '折叠内容';
      const innerLines: string[] = [];
      i++;
      let depth = 1;
      while (i < lines.length) {
        const curTrim = (lines[i] ?? '').trim();
        if (DETAILS_OPEN_RE.test(curTrim)) {
          depth++;
          innerLines.push(lines[i] ?? '');
        } else if (curTrim === ':::') {
          depth--;
          if (depth === 0) break;
          innerLines.push(lines[i] ?? '');
        } else {
          innerLines.push(lines[i] ?? '');
        }
        i++;
      }
      blocks.push({ type: 'details', summary, text: innerLines.join('\n') });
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

    // 区分无序列表与有序列表，支持真正的多层混合嵌套列表与起始编号
    const ulFirst = line.match(UL_ITEM_RE);
    if (ulFirst) {
      const parsedList = parseListBlock(lines, i, ulFirst[1]?.length ?? 0);
      blocks.push(parsedList.block);
      i = parsedList.nextIndex;
      continue;
    }

    const olFirst = line.match(OL_ITEM_RE);
    if (olFirst) {
      const parsedList = parseListBlock(lines, i, olFirst[1]?.length ?? 0);
      blocks.push(parsedList.block);
      i = parsedList.nextIndex;
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const curRaw = lines[i] ?? '';
      const cur = curRaw.trim();
      if (
        !cur ||
        FENCE_OPEN_RE.test(cur) ||
        DETAILS_OPEN_RE.test(cur) ||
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
  normalizedUrl?: string;
  localMedia?: LocalMediaView;
}

interface MediaRenderContext {
  localMediaMap?: Map<string, LocalMediaView>;
  onArchiveImage?: (url: string) => Promise<void>;
  onRemoveArchivedImage?: (normalizedUrl: string) => Promise<void>;
  archivingUrls?: ReadonlySet<string>;
}

interface SmartImageProps {
  src: string;
  origUrl?: string;
  alt: string;
  compact?: boolean;
  hideImages?: boolean;
  media?: MediaRenderContext;
  onZoom: (img: LightboxState) => void;
}

function formatMediaMimeLabel(mimeType: string): string {
  switch (mimeType) {
    case 'image/webp':
      return 'WebP';
    case 'image/png':
      return 'PNG';
    case 'image/jpeg':
      return 'JPEG';
    case 'image/gif':
      return 'GIF';
    default:
      return mimeType.replace('image/', '').toUpperCase();
  }
}

function formatLocalMediaSummary(localMedia: LocalMediaView): string {
  const mimeLabel = formatMediaMimeLabel(localMedia.mimeType);
  const dims =
    localMedia.width > 0 && localMedia.height > 0
      ? ` ${localMedia.width}×${localMedia.height}`
      : '';
  const sizeLabel = formatBytes(localMedia.sizeBytes);
  const savedPct =
    localMedia.originalSizeBytes > localMedia.sizeBytes
      ? Math.round((1 - localMedia.sizeBytes / localMedia.originalSizeBytes) * 100)
      : 0;
  const origPart =
    savedPct > 0 ? `（原图 ${formatBytes(localMedia.originalSizeBytes)}，节省 ${savedPct}%）` : '';
  return `本地离线留档 · ${mimeLabel}${dims} · ${sizeLabel}${origPart}`;
}

function SmartImage({ src, origUrl, alt, compact, hideImages, media, onZoom }: SmartImageProps) {
  const targetUrl = origUrl || src;
  const safeAlt = alt || '图片';
  const normOrig = normalizeMediaUrl(targetUrl);
  const normSrc = normalizeMediaUrl(src);
  const localMedia =
    (normOrig ? media?.localMediaMap?.get(normOrig) : undefined) ??
    (normSrc ? media?.localMediaMap?.get(normSrc) : undefined);
  const matchedNormalizedUrl =
    normOrig && media?.localMediaMap?.has(normOrig)
      ? normOrig
      : normSrc && media?.localMediaMap?.has(normSrc)
        ? normSrc
        : (normOrig ?? normSrc ?? undefined);

  const [resolvedSrc, setResolvedSrc] = useState(localMedia ? localMedia.objectUrl : src);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'retrying' | 'error'>(
    localMedia ? 'loaded' : 'loading',
  );
  const [proxyTried, setProxyTried] = useState(false);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [localExpandedInHideMode, setLocalExpandedInHideMode] = useState(false);

  const isArchiving = Boolean(
    media?.archivingUrls &&
      ((normOrig && media.archivingUrls.has(normOrig)) ||
        (normSrc && media.archivingUrls.has(normSrc)) ||
        media.archivingUrls.has(targetUrl)),
  );

  // 切帖或图片地址变更时无条件重置无图模式下的本地展开态，防串帖残留
  const imageKey = `${src}\u0000${origUrl ?? ''}`;
  const prevImageKeyRef = useRef(imageKey);
  if (prevImageKeyRef.current !== imageKey) {
    prevImageKeyRef.current = imageKey;
    if (localExpandedInHideMode) {
      setLocalExpandedInHideMode(false);
    }
  }

  useEffect(() => {
    if (localMedia) {
      setResolvedSrc(localMedia.objectUrl);
      setStatus('loaded');
      setErrorDetail(null);
      return;
    }
    setResolvedSrc(src);
    setStatus('loading');
    setProxyTried(false);
    setErrorDetail(null);
  }, [src, localMedia]);

  if (!isSafeHttpUrl(src) && !localMedia) return null;

  // 无图模式下命中本地留档：默认不自动展开，点击后仅使用本地 Blob URL（全程零外联）
  if (hideImages && localMedia && !localExpandedInHideMode) {
    return (
      <div className="my-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="hidden-local-image-chip"
          onClick={() => setLocalExpandedInHideMode(true)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-700 transition hover:bg-emerald-500/15 dark:text-emerald-300"
        >
          <HardDrive className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            已离线留档（{formatBytes(localMedia.sizeBytes)}）· 点击展开（零外联）
          </span>
        </button>
      </div>
    );
  }

  // 无图模式且未留档：保持零外联占位条
  if (hideImages && !localMedia) {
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
    if (localMedia) {
      setStatus('error');
      setErrorDetail('本地留档图片解码失败');
      return;
    }
    if (!proxyTried) {
      void tryProxyFetch();
    } else {
      setStatus('error');
    }
  };

  if (status === 'error' && !localMedia) {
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
          {media?.onArchiveImage && (
            <button
              type="button"
              disabled={isArchiving}
              onClick={() => void media.onArchiveImage?.(targetUrl)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
            >
              {isArchiving ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : (
                <Download className="h-3 w-3" />
              )}
              离线留存
            </button>
          )}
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
      <div className="group relative inline-flex max-w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-control)] transition hover:border-[var(--accent)]/60">
        <button
          type="button"
          aria-label={`放大查看图片：${safeAlt}`}
          onClick={() =>
            onZoom({
              src: localMedia ? localMedia.objectUrl : resolvedSrc,
              origUrl: targetUrl,
              alt: safeAlt,
              normalizedUrl: matchedNormalizedUrl,
              localMedia,
            })
          }
          className="inline-flex max-w-full cursor-zoom-in items-center justify-center bg-transparent p-0"
        >
          {status === 'retrying' && !localMedia && (
            <div className="flex items-center gap-2 px-4 py-6 text-xs text-[var(--text-muted)]">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent-text)]" />
              <span>正在带登录态代理加载图片…</span>
            </div>
          )}
          <img
            data-testid="snapshot-image"
            data-archived={localMedia ? 'true' : 'false'}
            src={localMedia ? localMedia.objectUrl : resolvedSrc}
            alt={safeAlt}
            loading="lazy"
            referrerPolicy="no-referrer"
            onLoad={() => setStatus('loaded')}
            onError={handleImgError}
            className={cn(
              'block max-w-full object-contain transition-opacity duration-200',
              compact ? 'max-h-[280px]' : 'max-h-[540px]',
              status === 'retrying' && !localMedia && 'hidden',
            )}
          />
        </button>

        {localMedia && (
          <span
            data-testid="image-archived-badge"
            title={formatLocalMediaSummary(localMedia)}
            className="pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-emerald-600/85 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs backdrop-blur-xs"
          >
            <HardDrive className="h-2.5 w-2.5" />
            已留档
          </span>
        )}

        {status === 'loaded' && (
          <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-slate-950/70 px-2 py-0.5 text-[10px] font-medium text-white opacity-0 backdrop-blur-xs transition group-hover:opacity-100">
            <Maximize2 className="h-2.5 w-2.5" />
            点击放大
          </span>
        )}
      </div>
      {((alt && alt !== '图片') || (!localMedia && media?.onArchiveImage)) && (
        <figcaption className="mt-1.5 flex flex-wrap items-center justify-center gap-2 text-center text-[11px] text-[var(--text-muted)]">
          {alt && alt !== '图片' && <span>{alt}</span>}
          {!localMedia && media?.onArchiveImage && (
            <button
              type="button"
              data-testid="image-archive-btn"
              disabled={isArchiving}
              onClick={() => void media.onArchiveImage?.(targetUrl)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)] disabled:cursor-wait disabled:opacity-60"
            >
              {isArchiving ? (
                <RefreshCw className="h-2.5 w-2.5 animate-spin" />
              ) : (
                <Download className="h-2.5 w-2.5" />
              )}
              {isArchiving ? '留存中…' : '离线留存'}
            </button>
          )}
        </figcaption>
      )}
    </figure>
  );
}

function ImageLightbox({
  image,
  media,
  onClose,
}: {
  image: LightboxState | null;
  media?: MediaRenderContext;
  onClose: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [busy, setBusy] = useState(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  if (image && !wasOpenRef.current && typeof document !== 'undefined') {
    prevFocusRef.current = document.activeElement as HTMLElement | null;
  }

  useEffect(() => {
    setZoomed(false);
    setBusy(false);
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

  const liveLocalMedia =
    (image.normalizedUrl ? media?.localMediaMap?.get(image.normalizedUrl) : undefined) ??
    image.localMedia;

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
          {!liveLocalMedia && media?.onArchiveImage && (
            <button
              type="button"
              disabled={busy}
              data-testid="lightbox-archive-btn"
              onClick={async () => {
                setBusy(true);
                try {
                  await media.onArchiveImage?.(image.origUrl);
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600/80 px-2.5 py-1 text-white hover:bg-emerald-500 disabled:opacity-60"
            >
              {busy ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {busy ? '留存中…' : '离线留存'}
            </button>
          )}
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
          src={liveLocalMedia ? liveLocalMedia.objectUrl : image.src}
          alt={image.alt || '图片'}
          referrerPolicy="no-referrer"
          className={cn(
            'relative z-10 rounded-lg shadow-2xl transition-all',
            zoomed ? 'max-w-none' : 'max-h-[82vh] max-w-[90vw] object-contain',
          )}
        />
      </div>

      {liveLocalMedia && (
        <div
          data-testid="lightbox-local-meta"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-slate-950/95 px-4 py-2 text-xs text-slate-300"
        >
          <span className="inline-flex items-center gap-1.5">
            <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
            {formatLocalMediaSummary(liveLocalMedia)}
          </span>
          {media?.onRemoveArchivedImage && image.normalizedUrl && (
            <button
              type="button"
              disabled={busy}
              data-testid="lightbox-remove-media-btn"
              onClick={async () => {
                setBusy(true);
                try {
                  await media.onRemoveArchivedImage?.(image.normalizedUrl!);
                  onClose();
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-rose-200 hover:bg-rose-500/25 disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" />
              移除本地留档
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 行内 Markdown 安全渲染（支持嵌套方括号标题链接、嵌套/独立图片、加粗、斜体、删除线、行内代码，零 dangerouslySetInnerHTML） */
function renderCellInline(
  text: string,
  options: {
    compact?: boolean;
    hideImages?: boolean;
    media?: MediaRenderContext;
    onZoom: (img: LightboxState) => void;
  },
): ReactNode[] {
  const parts = text.split(/<br\s*\/?>/i);
  if (parts.length === 1) return renderInline(text, options);
  const out: ReactNode[] = [];
  let brCounter = 0;
  for (const part of parts) {
    if (brCounter > 0) out.push(<br key={`br-${brCounter}-${part.slice(0, 8)}`} />);
    brCounter++;
    out.push(...renderInline(part, options));
  }
  return out;
}

function renderInline(
  text: string,
  options: {
    compact?: boolean;
    hideImages?: boolean;
    media?: MediaRenderContext;
    onZoom: (img: LightboxState) => void;
  },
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
          src={match[2]}
          origUrl={match[3]}
          alt={match[1] || '图片'}
          compact={options.compact}
          hideImages={options.hideImages}
          media={options.media}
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
          media={options.media}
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
          className="font-medium text-[var(--reader-link,var(--accent-text))] underline decoration-[var(--reader-link,var(--accent-text))]/45 underline-offset-2 hover:opacity-85"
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
  media?: MediaRenderContext;
  onZoom: (img: LightboxState) => void;
  headingCounter: { current: number };
  nested?: boolean;
  indentContext?: 'allow' | 'deny';
}

function renderParagraphBlock(
  text: string,
  params: {
    key: string;
    paraAnchorId?: string;
    allowIndent: boolean;
    inlineOpts: {
      compact?: boolean;
      hideImages?: boolean;
      media?: MediaRenderContext;
      onZoom: (img: LightboxState) => void;
    };
  },
): ReactNode {
  const normalized = text.replace(/\r\n/g, '\n');

  if (!params.allowIndent) {
    return (
      <p
        key={params.key}
        id={params.paraAnchorId}
        data-md-anchor={params.paraAnchorId ? 'paragraph' : undefined}
        className="whitespace-pre-wrap break-words"
      >
        {renderInline(normalized, params.inlineOpts)}
      </p>
    );
  }

  if (!normalized.includes('\n')) {
    const { text: displayText, hasExplicitIndent } = normalizeLeadingSpacesForIndent(normalized);
    const indentKind = hasExplicitIndent ? undefined : getLineIndentKind(displayText);
    return (
      <p
        key={params.key}
        id={params.paraAnchorId}
        data-md-anchor={params.paraAnchorId ? 'paragraph' : undefined}
        data-md-indent={indentKind}
        className="whitespace-pre-wrap break-words"
      >
        {renderInline(hasExplicitIndent ? normalized : displayText, params.inlineOpts)}
      </p>
    );
  }

  const segments = splitParagraphIntoLines(normalized);
  const lineNodes: ReactNode[] = [];
  for (let lineIdx = 0; lineIdx < segments.length; lineIdx++) {
    const seg = segments[lineIdx]!;
    if (lineIdx > 0) {
      lineNodes.push(
        <span key={`${params.key}-br-${lineIdx}`} className="dokeep-para-break" aria-hidden="true">
          {'\n'}
        </span>,
      );
    }
    lineNodes.push(
      <span
        key={`${params.key}-l-${lineIdx}`}
        className={cn('dokeep-para-line', seg.isEmpty && 'dokeep-para-line-empty')}
        data-md-indent={seg.indentKind}
      >
        {seg.isEmpty ? '\u00A0' : renderInline(seg.displayText, params.inlineOpts)}
      </span>,
    );
  }

  return (
    <p
      key={params.key}
      id={params.paraAnchorId}
      data-md-anchor={params.paraAnchorId ? 'paragraph' : undefined}
      className="whitespace-pre-wrap break-words"
    >
      {lineNodes}
    </p>
  );
}

function renderBlocks(blocks: MarkdownBlock[], opts: RenderBlocksOptions): ReactNode[] {
  const inlineOpts = {
    compact: opts.compact,
    hideImages: opts.hideImages,
    media: opts.media,
    onZoom: opts.onZoom,
  };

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
          media={opts.media}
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
        ? 'text-[1.12em] font-semibold leading-[1.4]'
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
          {renderBlocks(nestedBlocks, { ...opts, nested: true, indentContext: 'deny' })}
        </blockquote>
      );
    }

    if (block.type === 'table') {
      const colCount = block.headers.length;
      const isCompactTable = colCount <= 3;
      const tableNode = (
        <table
          data-table-cols={colCount}
          className={cn(
            'text-left text-[0.94em] leading-[1.55]',
            isCompactTable ? 'dokeep-md-table-compact' : 'dokeep-md-table-scroll',
          )}
        >
          <thead className="border-b border-[var(--border-strong)] bg-[var(--bg-table-head,var(--bg-control))]">
            <tr>
              {block.headers.map((header) => (
                <th
                  key={header.id}
                  scope="col"
                  style={{ textAlign: header.align }}
                  className={cn(
                    'px-3 py-2 font-semibold text-[var(--text-primary)]',
                    !isCompactTable && 'whitespace-nowrap',
                  )}
                >
                  {renderCellInline(header.text, inlineOpts)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row) => (
              <tr key={row.id} className="border-b border-[var(--border-subtle)] last:border-b-0">
                {row.cells.map((cell, colIndex) => (
                  <td
                    key={cell.id}
                    style={{ textAlign: cell.align }}
                    className={cn(
                      'px-3 py-2 align-top',
                      colIndex === 0
                        ? 'font-semibold text-[var(--text-primary)]'
                        : 'text-[var(--text-body)]',
                    )}
                  >
                    {renderCellInline(cell.text, inlineOpts)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
      if (isCompactTable) {
        return (
          <div
            key={key}
            data-testid="md-table-wrapper"
            data-table-layout="compact"
            data-table-cols={colCount}
            className="dokeep-md-table-wrapper my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)]"
          >
            {tableNode}
          </div>
        );
      }
      return (
        <section
          key={key}
          data-testid="md-table-wrapper"
          data-table-layout="scroll"
          data-table-cols={colCount}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable wide table region must be keyboard-reachable for horizontal scrolling
          tabIndex={0}
          aria-label="数据表格，可横向滚动"
          className="dokeep-md-table-wrapper my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
        >
          {tableNode}
        </section>
      );
    }

    if (block.type === 'details') {
      const innerBlocks = parseMarkdownBlocks(block.text);
      return (
        <details
          key={key}
          data-testid="md-details"
          className="my-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3.5 py-2.5"
        >
          <summary className="cursor-pointer select-none text-[0.95em] font-semibold text-[var(--text-primary)]">
            {renderInline(block.summary, inlineOpts)}
          </summary>
          <div className="mt-2 space-y-2 border-t border-[var(--border-subtle)] pt-2">
            {renderBlocks(innerBlocks, {
              ...opts,
              nested: true,
              indentContext: opts.indentContext ?? 'allow',
            })}
          </div>
        </details>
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
            <li key={item.id} className="leading-[inherit]">
              {renderInline(item.text, inlineOpts)}
              {item.children.length > 0 && (
                <div className="mt-1 space-y-1">
                  {renderBlocks(item.children, { ...opts, nested: true, indentContext: 'deny' })}
                </div>
              )}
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
    return renderParagraphBlock(block.text, {
      key,
      paraAnchorId,
      allowIndent: (opts.indentContext ?? 'allow') === 'allow',
      inlineOpts,
    });
  });
}

function renderStructuredTable(
  table: StructuredTableBlock,
  key: string,
  opts: RenderBlocksOptions,
): ReactNode {
  const inlineOpts = {
    compact: opts.compact,
    hideImages: opts.hideImages,
    media: opts.media,
    onZoom: opts.onZoom,
  };
  const colCount = Math.max(
    table.headers.reduce((sum, c) => sum + (c.colspan ?? 1), 0),
    ...table.rows.map((r) => r.reduce((sum, c) => sum + (c.colspan ?? 1), 0)),
    1,
  );
  const isCompactTable = !table.hasComplexStructure && colCount <= 3;

  const renderCellContent = (cell: TableCellBlock): ReactNode => {
    if (cell.blocks && cell.blocks.length > 0) {
      return (
        <div className="space-y-1.5">
          {renderStructuredBlocks(cell.blocks, { ...opts, nested: true, indentContext: 'deny' })}
        </div>
      );
    }
    return renderCellInline(cell.text.replace(/\n/g, '<br>'), inlineOpts);
  };

  const headerNodes: ReactNode[] = [];
  for (let ci = 0; ci < table.headers.length; ci++) {
    const h = table.headers[ci]!;
    headerNodes.push(
      <th
        key={`sth-${ci}-${h.text.slice(0, 12)}`}
        scope="col"
        colSpan={h.colspan}
        rowSpan={h.rowspan}
        style={{ textAlign: h.align }}
        className={cn(
          'px-3 py-2 font-semibold text-[var(--text-primary)]',
          !isCompactTable && 'whitespace-nowrap',
        )}
      >
        {renderCellContent(h)}
      </th>,
    );
  }

  const rowNodes: ReactNode[] = [];
  for (let ri = 0; ri < table.rows.length; ri++) {
    const row = table.rows[ri]!;
    const cellNodes: ReactNode[] = [];
    for (let ci = 0; ci < row.length; ci++) {
      const cell = row[ci]!;
      cellNodes.push(
        <td
          key={`std-${ri}-${ci}-${cell.text.slice(0, 8)}`}
          colSpan={cell.colspan}
          rowSpan={cell.rowspan}
          style={{ textAlign: cell.align }}
          className={cn(
            'px-3 py-2 align-top',
            ci === 0 && !cell.colspan
              ? 'font-semibold text-[var(--text-primary)]'
              : 'text-[var(--text-body)]',
          )}
        >
          {renderCellContent(cell)}
        </td>,
      );
    }
    rowNodes.push(
      <tr
        key={`str-${ri}-${row.length}`}
        className="border-b border-[var(--border-subtle)] last:border-b-0"
      >
        {cellNodes}
      </tr>,
    );
  }

  const tableEl = (
    <table
      data-table-cols={colCount}
      data-table-complex={table.hasComplexStructure ? 'true' : 'false'}
      className={cn(
        'text-left text-[0.94em] leading-[1.55]',
        isCompactTable ? 'dokeep-md-table-compact' : 'dokeep-md-table-scroll',
      )}
    >
      {table.caption && (
        <caption className="caption-top border-b border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 py-1.5 text-left text-[0.88em] font-medium text-[var(--text-secondary)]">
          {table.caption}
        </caption>
      )}
      {table.headers.length > 0 && (
        <thead className="border-b border-[var(--border-strong)] bg-[var(--bg-table-head,var(--bg-control))]">
          <tr>{headerNodes}</tr>
        </thead>
      )}
      <tbody>{rowNodes}</tbody>
    </table>
  );

  if (isCompactTable) {
    return (
      <div
        key={key}
        data-testid="md-table-wrapper"
        data-table-layout="compact"
        data-table-cols={colCount}
        className="dokeep-md-table-wrapper my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)]"
      >
        {tableEl}
      </div>
    );
  }
  return (
    <section
      key={key}
      data-testid="md-table-wrapper"
      data-table-layout="scroll"
      data-table-cols={colCount}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable wide or complex table region must be keyboard-reachable
      tabIndex={0}
      aria-label="数据表格，可横向滚动"
      className="dokeep-md-table-wrapper my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
    >
      {tableEl}
    </section>
  );
}

/** 受控白名单结构化节点渲染（阶段 2 内存/受控路径；阶段 3 接冷存储，阶段 4 接预览对照） */
function renderStructuredBlocks(blocks: StructuredBlock[], opts: RenderBlocksOptions): ReactNode[] {
  const inlineOpts = {
    compact: opts.compact,
    hideImages: opts.hideImages,
    media: opts.media,
    onZoom: opts.onZoom,
  };
  const nodes: ReactNode[] = [];
  for (let idx = 0; idx < blocks.length; idx++) {
    const block = blocks[idx]!;
    const key = `sb-${block.type}-${idx}`;
    switch (block.type) {
      case 'heading': {
        const headingId = opts.nested
          ? undefined
          : buildHeadingId(opts.headingCounter.current++, opts.idPrefix);
        const sizeClass = opts.compact
          ? 'text-[1.12em] font-semibold leading-[1.4]'
          : block.level === 1
            ? 'pt-3 text-[26px] font-bold leading-[1.35] tracking-tight'
            : block.level === 2
              ? 'border-b border-[var(--border-subtle)] pt-3.5 pb-1.5 text-[22px] font-semibold leading-[1.38]'
              : block.level === 3
                ? 'pt-2.5 text-[19px] font-semibold leading-[1.4]'
                : 'pt-2 text-[17px] font-semibold leading-[1.45]';
        nodes.push(
          <h3
            key={key}
            id={headingId}
            data-md-anchor={headingId ? 'heading' : undefined}
            className={cn('scroll-mt-16 text-[var(--text-primary)]', sizeClass)}
          >
            {renderInline(block.text, inlineOpts)}
          </h3>,
        );
        break;
      }
      case 'paragraph': {
        const paraAnchorId =
          !opts.nested && opts.idPrefix
            ? `${opts.idPrefix}-p-${idx}`
            : !opts.nested
              ? `md-p-${idx}`
              : undefined;
        nodes.push(
          renderParagraphBlock(block.text, {
            key,
            paraAnchorId,
            allowIndent: (opts.indentContext ?? 'allow') === 'allow',
            inlineOpts,
          }),
        );
        break;
      }
      case 'code':
        nodes.push(
          <CodeBlockView key={key} lang={block.lang} text={block.text} compact={opts.compact} />,
        );
        break;
      case 'quote':
        nodes.push(
          <blockquote
            key={key}
            className="my-2.5 space-y-2 rounded-r-lg border-l-[3px] border-[var(--accent)]/75 bg-[var(--bg-control)] py-2.5 pl-4 pr-3.5 text-[0.93em] text-[var(--text-secondary)]"
          >
            {block.cite && (
              <div className="text-[0.88em] font-semibold text-[var(--text-primary)]">
                {block.citeUrl && isSafeHttpUrl(block.citeUrl) ? (
                  <a
                    href={block.citeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[var(--reader-link,var(--accent-text))] hover:underline"
                  >
                    {block.cite}
                  </a>
                ) : (
                  block.cite
                )}
              </div>
            )}
            {renderStructuredBlocks(block.blocks, { ...opts, nested: true, indentContext: 'deny' })}
          </blockquote>,
        );
        break;
      case 'list': {
        const ListTag = block.ordered ? 'ol' : 'ul';
        const liNodes: ReactNode[] = [];
        for (let liIdx = 0; liIdx < block.items.length; liIdx++) {
          const item = block.items[liIdx]!;
          liNodes.push(
            <li key={`sli-${idx}-${liIdx}-${item.text.slice(0, 8)}`} className="leading-[inherit]">
              {item.text && renderInline(item.text, inlineOpts)}
              {item.children.length > 0 && (
                <div className="mt-1 space-y-1">
                  {renderStructuredBlocks(item.children, {
                    ...opts,
                    nested: true,
                    indentContext: 'deny',
                  })}
                </div>
              )}
            </li>,
          );
        }
        nodes.push(
          <ListTag
            key={key}
            start={block.ordered && block.start !== 1 ? block.start : undefined}
            className={cn('space-y-1.5 pl-6', block.ordered ? 'list-decimal' : 'list-disc')}
          >
            {liNodes}
          </ListTag>,
        );
        break;
      }
      case 'table':
        nodes.push(renderStructuredTable(block, key, opts));
        break;
      case 'image':
        nodes.push(
          <figure key={key} className="my-2">
            <SmartImage
              src={block.src}
              origUrl={block.origUrl}
              alt={block.alt}
              compact={opts.compact}
              hideImages={opts.hideImages}
              media={opts.media}
              onZoom={opts.onZoom}
            />
            {block.caption && block.caption !== block.alt && (
              <figcaption className="mt-1 text-center text-[11px] text-[var(--text-muted)]">
                {block.caption}
              </figcaption>
            )}
          </figure>,
        );
        break;
      case 'details':
        nodes.push(
          <details
            key={key}
            data-testid="md-details"
            className="my-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3.5 py-2.5"
          >
            <summary className="cursor-pointer select-none text-[0.95em] font-semibold text-[var(--text-primary)]">
              {block.summary}
            </summary>
            <div className="mt-2 space-y-2 border-t border-[var(--border-subtle)] pt-2">
              {renderStructuredBlocks(block.blocks, {
                ...opts,
                nested: true,
                indentContext: opts.indentContext ?? 'allow',
              })}
            </div>
          </details>,
        );
        break;
      case 'onebox':
        if (isSafeHttpUrl(block.url)) {
          nodes.push(
            <div
              key={key}
              data-testid="md-onebox-card"
              className="my-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3.5 py-2.5 text-[0.92em]"
            >
              <a
                href={block.url}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-[var(--reader-link,var(--accent-text))] hover:underline"
              >
                {block.title}
              </a>
              {block.description && (
                <p className="mt-1 text-[0.9em] text-[var(--text-secondary)]">
                  {block.description}
                </p>
              )}
            </div>,
          );
        }
        break;
      case 'hr':
        nodes.push(<hr key={key} className="my-4 border-[var(--border-subtle)]" />);
        break;
    }
  }
  return nodes;
}

export interface MarkdownRendererProps {
  markdown: string;
  /** 可选：受控白名单结构化节点，优先用于复杂表格（colspan/rowspan/caption）、折叠与链接卡片渲染 */
  structuredBlocks?: StructuredBlock[];
  compact?: boolean;
  hideImages?: boolean;
  /** 可选：标题与段落锚点前缀（多楼层连读时按楼层隔离，避免同名标题 ID 冲突） */
  idPrefix?: string;
  /** 可选：本地离线留档图片映射（命中后零外网请求优先渲染） */
  localMediaMap?: Map<string, LocalMediaView>;
  /** 可选：单图手动离线留存回调 */
  onArchiveImage?: (url: string) => Promise<void>;
  /** 可选：单图移除本地留档回调 */
  onRemoveArchivedImage?: (normalizedUrl: string) => Promise<void>;
  /** 可选：当前正在留存中的图片 URL 集合 */
  archivingUrls?: ReadonlySet<string>;
}

export function MarkdownRenderer({
  markdown,
  structuredBlocks,
  compact = false,
  hideImages = false,
  idPrefix,
  localMediaMap,
  onArchiveImage,
  onRemoveArchivedImage,
  archivingUrls,
}: MarkdownRendererProps) {
  const [lightboxImage, setLightboxImage] = useState<LightboxState | null>(null);
  const headingCounter = { current: 0 };
  const mediaContext: MediaRenderContext = {
    localMediaMap,
    onArchiveImage,
    onRemoveArchivedImage,
    archivingUrls,
  };
  const renderOpts: RenderBlocksOptions = {
    compact,
    hideImages,
    idPrefix,
    media: mediaContext,
    onZoom: setLightboxImage,
    headingCounter,
    indentContext: 'allow',
  };

  return (
    <>
      <div
        className={cn(
          'dokeep-prose text-[var(--text-body)]',
          compact ? 'dokeep-prose-compact' : 'dokeep-prose-full',
        )}
      >
        {structuredBlocks && structuredBlocks.length > 0
          ? renderStructuredBlocks(structuredBlocks, renderOpts)
          : renderBlocks(parseMarkdownBlocks(markdown), renderOpts)}
      </div>

      <ImageLightbox
        image={lightboxImage}
        media={mediaContext}
        onClose={() => setLightboxImage(null)}
      />
    </>
  );
}
