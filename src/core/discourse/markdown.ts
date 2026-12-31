import type { ExtractedLink } from '@/types';
import { PARSER_VERSION } from './content-model';
import { extractUpdateCandidate, parsePostContent } from './html-ast';

export type {
  ParseLimits,
  ParsePostContentResult,
  StructuredBlock,
  StructuredListItem,
  StructuredTableBlock,
  TableCellAlign,
  TableCellBlock,
  UpdateCandidateInput,
  UpdateCandidateResult,
} from './content-model';
export { extractUpdateCandidate, PARSER_VERSION, parsePostContent };

/**
 * 纯 JS、零 DOMParser 依赖的 Discourse cooked HTML → Markdown 清洗器
 * 兼容 Chrome MV3 Service Worker、浏览器与 Node 环境；底层统一复用 parsePostContent 节点管线。
 */
export function htmlToCleanMarkdown(rawHtml: string, baseOrigin?: string): string {
  const result = parsePostContent(rawHtml, baseOrigin);
  return result.ok ? result.markdown : '';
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
