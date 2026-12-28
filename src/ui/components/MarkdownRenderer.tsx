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
import { type ReactNode, useEffect, useState } from 'react';
import { sendMessage } from '@/core/messaging/protocol';
import { cn } from '@/ui/lib/utils';

export interface MarkdownHeading {
  id: string;
  level: number;
  text: string;
}

type MarkdownBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; text: string }
  | { type: 'list'; items: Array<{ id: string; text: string }> }
  | { type: 'image'; alt: string; src: string; origUrl?: string }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[!\[([^\]]*)\]\([^)]+\)\]\([^)]+\)/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim();
}

/** 提取正文中的标题层级，供长文按需目录（TOC）定位使用 */
export function extractMarkdownHeadings(markdown: string): MarkdownHeading[] {
  if (!markdown.trim()) return [];
  const blocks = parseMarkdownBlocks(markdown);
  const headings: MarkdownHeading[] = [];
  let headingIndex = 0;
  for (const block of blocks) {
    if (block.type !== 'heading') continue;
    const cleanText = stripInlineMarkdown(block.text) || block.text;
    headings.push({
      id: `md-heading-${headingIndex++}`,
      level: block.level,
      text: cleanText,
    });
  }
  return headings;
}

const STANDALONE_NESTED_IMG_RE =
  /^\[!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)\]\((https?:\/\/[^\s)]+)\)$/;
const STANDALONE_IMG_RE = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/;

function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = markdown.split('\n');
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

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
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

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const items: Array<{ id: string; text: string }> = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        if (/^[-*+]\s+/.test(cur)) {
          items.push({ id: `l-${i}`, text: cur.replace(/^[-*+]\s+/, '') });
          i++;
        } else if (/^\d+\.\s+/.test(cur)) {
          items.push({ id: `l-${i}`, text: cur.replace(/^\d+\.\s+/, '') });
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? '').trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        STANDALONE_NESTED_IMG_RE.test(cur) ||
        STANDALONE_IMG_RE.test(cur) ||
        /^#{1,4}\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        /^(-{3,}|\*{3,})$/.test(cur)
      ) {
        break;
      }
      paraLines.push(lines[i] ?? '');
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
        className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
      >
        <ImageOff className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <span className="truncate">无图模式已隐藏：{alt || '图片'}（点击查看原图）</span>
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
        className="my-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/90 px-3 py-2.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-300"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ImageOff className="h-4 w-4 shrink-0 text-slate-400" />
          <div className="min-w-0">
            <div className="truncate font-medium">图片加载失败：{alt || '原图'}</div>
            {errorDetail && (
              <div className="truncate text-[11px] text-slate-400">{errorDetail}</div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void tryProxyFetch()}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
            重试
          </button>
          <a
            href={targetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-2 py-1 text-[11px] text-white hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950"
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
        aria-label={`放大查看图片：${alt || '图片'}`}
        onClick={() => onZoom({ src: resolvedSrc, origUrl: targetUrl, alt })}
        className="group relative inline-flex max-w-full overflow-hidden rounded-xl border border-slate-200/90 bg-slate-100/70 transition hover:border-teal-500/50 dark:border-slate-800 dark:bg-slate-900/70 cursor-zoom-in"
      >
        {status === 'retrying' && (
          <div className="flex items-center gap-2 px-4 py-6 text-xs text-slate-500">
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-teal-600" />
            <span>正在带登录态代理加载图片…</span>
          </div>
        )}
        <img
          data-testid="snapshot-image"
          src={resolvedSrc}
          alt={alt || '图片'}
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
        <figcaption className="mt-1.5 text-center text-[11px] text-slate-400">{alt}</figcaption>
      )}
    </figure>
  );
}

function ImageLightbox({ image, onClose }: { image: LightboxState | null; onClose: () => void }) {
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    setZoomed(false);
    if (!image) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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

/** 行内 Markdown 安全渲染（支持嵌套/独立图片、链接、加粗、行内代码，零 dangerouslySetInnerHTML） */
function renderInline(
  text: string,
  options: { compact?: boolean; hideImages?: boolean; onZoom: (img: LightboxState) => void },
): ReactNode[] {
  const tokenRegex =
    /\[!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)\]\((https?:\/\/[^\s)]+)\)|!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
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
          className="font-medium text-teal-700 underline decoration-teal-500/40 underline-offset-2 hover:text-teal-800 dark:text-teal-400 dark:hover:text-teal-300"
        >
          {match[6]}
        </a>,
      );
    } else if (match[8]) {
      nodes.push(
        <code
          key={`code-${keyCounter++}`}
          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[0.88em] text-slate-800 dark:bg-slate-800 dark:text-teal-200"
        >
          {match[8]}
        </code>,
      );
    } else if (match[9]) {
      nodes.push(
        <strong key={`b-${keyCounter++}`} className="font-semibold text-slate-900 dark:text-white">
          {match[9]}
        </strong>,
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
    <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950 text-slate-100">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3 py-1.5">
        <span className="font-mono text-[10px] uppercase tracking-wider text-teal-400">
          {lang || 'code'}
        </span>
        <button
          type="button"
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
          compact ? 'p-3 text-[11px]' : 'p-4 text-[13px]',
        )}
      >
        <code>{text}</code>
      </pre>
    </div>
  );
}

export interface MarkdownRendererProps {
  markdown: string;
  compact?: boolean;
  hideImages?: boolean;
}

export function MarkdownRenderer({
  markdown,
  compact = false,
  hideImages = false,
}: MarkdownRendererProps) {
  const [lightboxImage, setLightboxImage] = useState<LightboxState | null>(null);
  const blocks = parseMarkdownBlocks(markdown);
  const inlineOpts = { compact, hideImages, onZoom: setLightboxImage };
  let headingIndex = 0;

  return (
    <>
      <div
        className={cn(
          'text-[var(--text-primary)]/90',
          compact
            ? 'space-y-3 text-xs leading-relaxed'
            : 'space-y-4 text-[15.5px] leading-[1.8] sm:text-[16px]',
        )}
      >
        {blocks.map((block, idx) => {
          const key = `${block.type}-${idx}`;
          if (block.type === 'image') {
            return (
              <SmartImage
                key={key}
                src={block.src}
                origUrl={block.origUrl}
                alt={block.alt}
                compact={compact}
                hideImages={hideImages}
                onZoom={setLightboxImage}
              />
            );
          }
          if (block.type === 'heading') {
            const headingId = `md-heading-${headingIndex++}`;
            const sizeClass = compact
              ? 'text-sm font-semibold'
              : block.level === 1
                ? 'pt-3 text-[22px] font-bold leading-snug tracking-tight'
                : block.level === 2
                  ? 'border-b border-[var(--border-subtle)] pt-3 pb-1.5 text-[18.5px] font-semibold leading-snug'
                  : block.level === 3
                    ? 'pt-2 text-[16.5px] font-semibold leading-snug'
                    : 'pt-1.5 text-[15.5px] font-semibold leading-snug';
            return (
              <h3
                key={key}
                id={headingId}
                className={cn('scroll-mt-6 text-[var(--text-primary)]', sizeClass)}
              >
                {renderInline(block.text, inlineOpts)}
              </h3>
            );
          }
          if (block.type === 'code') {
            return (
              <CodeBlockView key={key} lang={block.lang} text={block.text} compact={compact} />
            );
          }
          if (block.type === 'quote') {
            return (
              <blockquote
                key={key}
                className="rounded-r-lg border-l-3 border-[var(--accent)] bg-[var(--bg-canvas)] py-2.5 pl-4 pr-3.5 text-[var(--text-secondary)]"
              >
                <div className="whitespace-pre-wrap">{renderInline(block.text, inlineOpts)}</div>
              </blockquote>
            );
          }
          if (block.type === 'list') {
            return (
              <ul key={key} className="list-disc space-y-2 pl-5">
                {block.items.map((item) => (
                  <li key={item.id}>{renderInline(item.text, inlineOpts)}</li>
                ))}
              </ul>
            );
          }
          if (block.type === 'hr') {
            return <hr key={key} className="border-[var(--border-subtle)]" />;
          }
          return (
            <p key={key} className="whitespace-pre-wrap break-words">
              {renderInline(block.text, inlineOpts)}
            </p>
          );
        })}
      </div>

      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </>
  );
}
