import { Fragment } from 'react';
import { cn } from '@/ui/lib/utils';

export interface HighlightTextProps {
  text: string;
  terms?: string[];
  className?: string;
  markClassName?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeHighlightTerms(terms?: string[]): string[] {
  if (!terms?.length) return [];
  const unique = new Map<string, string>();
  for (const raw of terms) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!unique.has(key)) {
      unique.set(key, trimmed);
    }
  }
  return Array.from(unique.values()).sort((a, b) => b.length - a.length);
}

/** 判断文本中是否存在至少一处待高亮关键词命中（大小写不敏感） */
export function hasHighlightMatch(text: string, terms?: string[]): boolean {
  if (!text) return false;
  const normalized = normalizeHighlightTerms(terms);
  if (normalized.length === 0) return false;
  const lower = text.toLowerCase();
  return normalized.some((term) => lower.includes(term.toLowerCase()));
}

/**
 * 纯 React 安全关键词高亮组件（零 dangerouslySetInnerHTML）：
 * 将命中子串渲染为 `<mark className="dokeep-search-mark ...">`，大小写不敏感。
 */
export function HighlightText({ text, terms, className, markClassName }: HighlightTextProps) {
  const normalized = normalizeHighlightTerms(terms);
  if (!text || normalized.length === 0) {
    return className ? <span className={className}>{text}</span> : text;
  }

  const pattern = new RegExp(normalized.map(escapeRegExp).join('|'), 'gi');
  const segments: Array<{ value: string; matched: boolean; start: number }> = [];
  let lastIndex = 0;

  let match = pattern.exec(text);
  while (match !== null) {
    if (match[0].length === 0) break;
    if (match.index > lastIndex) {
      segments.push({
        value: text.slice(lastIndex, match.index),
        matched: false,
        start: lastIndex,
      });
    }
    segments.push({ value: match[0], matched: true, start: match.index });
    lastIndex = match.index + match[0].length;
    match = pattern.exec(text);
  }

  if (segments.length === 0) {
    return className ? <span className={className}>{text}</span> : text;
  }

  if (lastIndex < text.length) {
    segments.push({ value: text.slice(lastIndex), matched: false, start: lastIndex });
  }

  const content = segments.map((seg) =>
    seg.matched ? (
      <mark
        key={`${seg.start}-m`}
        className={cn(
          'dokeep-search-mark rounded-[3px] bg-[var(--warning-soft)] px-0.5 text-inherit ring-1 ring-inset ring-amber-500/20',
          markClassName,
        )}
      >
        {seg.value}
      </mark>
    ) : (
      <Fragment key={`${seg.start}-t`}>{seg.value}</Fragment>
    ),
  );

  return className ? <span className={className}>{content}</span> : content;
}
