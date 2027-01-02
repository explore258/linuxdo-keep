import type { StructuredBlock } from '@/core/discourse/content-model';

export interface ArchivableImageCandidate {
  /** 优先抓取的高清原图地址（若原图链接有效）或正文图片地址 */
  url: string;
  /** 规范化后的匹配键 */
  normalizedUrl: string;
  /** 图片替代文本 */
  alt: string;
  /** 缩略图规范化别名（用于 `[![alt](thumb)](origUrl)` 双向命中） */
  fallbackNormalizedUrl?: string;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|avif)(?:$|[?#])/i;
const DISCOURSE_UPLOAD_RE = /\/uploads\/[^/]+\/(?:original|optimized)\//i;

/**
 * 规范化图片 URL：
 * - 仅接受 http: / https: 协议（拒绝 data: / blob: / file: / javascript: 等）
 * - 清除 #fragment；标准化 protocol 与 hostname 小写
 * - 保留完整 pathname 与 search（避免破坏图床签名参数）
 */
export function normalizeMediaUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

/** 判定链接目标是否像真实图片原图地址（用于 `[![alt](thumb)](origUrl)` 提取判断） */
export function looksLikeImageUrl(rawUrl: string | undefined | null): boolean {
  const normalized = normalizeMediaUrl(rawUrl);
  if (!normalized) return false;
  try {
    const parsed = new URL(normalized);
    if (IMAGE_EXT_RE.test(parsed.pathname) || IMAGE_EXT_RE.test(normalized)) {
      return true;
    }
    if (DISCOURSE_UPLOAD_RE.test(parsed.pathname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * 过滤论坛噪声图：
 * - Discourse 头像：/user_avatar/、/letter_avatar_proxy/
 * - Discourse 表情：/images/emoji/、/uploads/default/original/.*emoji
 * - 外部 SVG 徽章/装饰图
 */
export function isNoiseForumImageUrl(url: string, alt?: string): boolean {
  const normalized = normalizeMediaUrl(url);
  if (!normalized) return true;
  let pathname = '';
  try {
    pathname = new URL(normalized).pathname.toLowerCase();
  } catch {
    return true;
  }
  if (pathname.includes('/user_avatar/') || pathname.includes('/letter_avatar_proxy/')) {
    return true;
  }
  if (pathname.includes('/images/emoji/')) {
    return true;
  }
  if (/\/uploads\/default\/original\/.*emoji/.test(pathname)) {
    return true;
  }
  if (pathname.endsWith('.svg')) {
    return true;
  }
  if (alt && /^:\w+:$/.test(alt.trim())) {
    return true;
  }
  return false;
}

function collectStructuredImages(
  blocks: StructuredBlock[] | undefined,
  out: Array<{ src: string; alt: string; origUrl?: string }>,
): void {
  if (!blocks || blocks.length === 0) return;
  for (const block of blocks) {
    if (block.type === 'image') {
      out.push({ src: block.src, alt: block.alt || '', origUrl: block.origUrl });
    } else if (block.type === 'quote' || block.type === 'details') {
      collectStructuredImages(block.blocks, out);
    } else if (block.type === 'list') {
      for (const item of block.items) {
        collectStructuredImages(item.children, out);
      }
    } else if (block.type === 'table') {
      for (const cell of block.headers) {
        collectStructuredImages(cell.blocks, out);
      }
      for (const row of block.rows) {
        for (const cell of row) {
          collectStructuredImages(cell.blocks, out);
        }
      }
    }
  }
}

/** 提取正文 Markdown 中的图片（同时兼容嵌套原图链接 `[![alt](thumb)](origUrl)` 与普通 `![alt](src)`） */
function extractMarkdownImages(
  markdown: string,
): Array<{ src: string; alt: string; origUrl?: string }> {
  const results: Array<{ src: string; alt: string; origUrl?: string }> = [];
  if (!markdown) return results;

  // 忽略代码块中的示例图片语法
  const withoutCodeFences = markdown.replace(/```[\s\S]*?```/g, '').replace(/~~~[\s\S]*?~~~/g, '');

  // 先匹配嵌套链接图片：[![alt](thumb)](origUrl)，再匹配普通图片：![alt](src)
  const combinedRe =
    /\[!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

  for (const match of withoutCodeFences.matchAll(combinedRe)) {
    if (match[2] !== undefined && match[3] !== undefined) {
      results.push({
        alt: match[1] ?? '',
        src: match[2],
        origUrl: match[3],
      });
    } else if (match[5] !== undefined) {
      results.push({
        alt: match[4] ?? '',
        src: match[5],
      });
    }
  }
  return results;
}

/**
 * 从快照 Markdown 及可选结构化块中提取全部可留档的有效图片 URL（按出现顺序去重）。
 */
export function extractArchivableImageUrls(input: {
  markdown: string;
  structuredBlocks?: StructuredBlock[];
}): ArchivableImageCandidate[] {
  const rawItems: Array<{ src: string; alt: string; origUrl?: string }> = [];

  if (input.structuredBlocks && input.structuredBlocks.length > 0) {
    collectStructuredImages(input.structuredBlocks, rawItems);
  }
  rawItems.push(...extractMarkdownImages(input.markdown));

  const seen = new Set<string>();
  const results: ArchivableImageCandidate[] = [];

  for (const item of rawItems) {
    const normOrig =
      item.origUrl && looksLikeImageUrl(item.origUrl) ? normalizeMediaUrl(item.origUrl) : null;
    const normSrc = normalizeMediaUrl(item.src);

    const primaryUrl = normOrig ?? normSrc;
    if (!primaryUrl) continue;
    if (isNoiseForumImageUrl(primaryUrl, item.alt)) continue;
    if (seen.has(primaryUrl)) continue;

    seen.add(primaryUrl);
    const fallbackNormalizedUrl =
      normOrig && normSrc && normSrc !== normOrig && !isNoiseForumImageUrl(normSrc, item.alt)
        ? normSrc
        : undefined;

    results.push({
      url: primaryUrl,
      normalizedUrl: primaryUrl,
      alt: item.alt || '',
      ...(fallbackNormalizedUrl ? { fallbackNormalizedUrl } : {}),
    });
  }

  return results;
}
