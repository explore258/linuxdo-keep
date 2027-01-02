import { READER_LONG_PARAGRAPH_MIN } from '@/types';

export { READER_LONG_PARAGRAPH_MIN };

export type ParagraphIndentKind = 'short' | 'long';

export interface ParagraphLineSegment {
  raw: string;
  displayText: string;
  indentKind: ParagraphIndentKind | undefined;
  isEmpty: boolean;
}

/** 剥离行内 Markdown 语法标记，提取纯可见文本 */
export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[!\[([^\]]*)\]\([^)]+\)\]\([^)]+\)/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim();
}

/** 显式缩进：全角空格、Tab 或 >= 4 个半角空格（代码式缩进） */
const EXPLICIT_INDENT_RE = /^(?:\u3000|\t| {4})/;

/** 意外的 1~3 个普通半角前导空格（不应阻止正文缩进） */
const ACCIDENTAL_LEADING_SPACE_RE = /^ {1,3}(?=\S)/;

/** 独立图片或以图片开头的行 */
const IMAGE_LED_RE = /^\[?!\[/;

/** 独立链接或裸 URL 行 */
const STANDALONE_LINK_RE =
  /^(?:\[(?:[^[\]\n]|\[[^[\]\n]*\])+\]\([^\s)]+\)|<?(?:https?:\/\/|www\.)\S+>?)$/i;

/**
 * 明显的伪列表项目符号前缀行（例如 Discourse 单换行内未解析为 <ul> 的清单项）
 * 注意：正常中文叙事段（如「首先……」「（一）……」「1.」以外的正文）不受影响。
 */
const PSEUDO_LIST_PREFIX_RE = /^(?:[-*+]\s+|(?:[•▪▫▸▹►▻◦‣⁃→⇒➜➤✔✓✅☑❌✖✘🔹🔸👉📌]\uFE0F?)\s*)/u;

/** 全角/CJK 宽字符（在中文排版中约占 1 个汉字宽度） */
const WIDE_CHAR_RE =
  /[\u1100-\u115F\u2014\u2026\u2E80-\u303E\u3040-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7AF\uF900-\uFAFF\uFE10-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;

/**
 * 规范化单行的前导空白：
 * - 保留全角缩进（\u3000）、Tab 或 >=4 空格的显式缩进并标记 hasExplicitIndent=true；
 * - 去除意外的 1~3 个普通半角前导空格，避免干扰正常缩进判定与视觉对齐。
 */
export function normalizeLeadingSpacesForIndent(line: string): {
  text: string;
  hasExplicitIndent: boolean;
} {
  if (EXPLICIT_INDENT_RE.test(line)) {
    return { text: line, hasExplicitIndent: true };
  }
  if (ACCIDENTAL_LEADING_SPACE_RE.test(line)) {
    return { text: line.replace(ACCIDENTAL_LEADING_SPACE_RE, ''), hasExplicitIndent: false };
  }
  return { text: line, hasExplicitIndent: false };
}

/**
 * 计算剥离 Markdown 标记后的视觉等效字数（以 1 个全角汉字宽 = 1 为单位）：
 * - 全角 / CJK 字符及中文宽标点记 1；
 * - 半角字母、数字、标点与折叠后的词间单空格记 0.5。
 */
export function measureVisualWidth(text: string): number {
  const visible = stripInlineMarkdown(text).replace(/\s+/g, ' ').trim();
  if (!visible) return 0;

  let width = 0;
  for (const ch of visible) {
    if (WIDE_CHAR_RE.test(ch)) {
      width += 1;
    } else {
      width += 0.5;
    }
  }
  return width;
}

/** 判定单行正文的首行缩进类别 */
export function getLineIndentKind(
  line: string,
  threshold = READER_LONG_PARAGRAPH_MIN,
): ParagraphIndentKind | undefined {
  const { text: normalized, hasExplicitIndent } = normalizeLeadingSpacesForIndent(line);
  if (hasExplicitIndent) return undefined;

  const trimmed = normalized.trim();
  if (!trimmed) return undefined;
  if (IMAGE_LED_RE.test(trimmed)) return undefined;
  if (STANDALONE_LINK_RE.test(trimmed)) return undefined;
  if (PSEUDO_LIST_PREFIX_RE.test(trimmed)) return undefined;

  const visible = stripInlineMarkdown(trimmed);
  if (!/[\p{L}\p{N}]/u.test(visible)) return undefined;

  return measureVisualWidth(trimmed) >= threshold ? 'long' : 'short';
}

/** 判定整段（单行或取首行代表）的缩进类别 */
export function getParagraphIndentKind(
  text: string,
  threshold = READER_LONG_PARAGRAPH_MIN,
): ParagraphIndentKind | undefined {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? text;
  return getLineIndentKind(firstLine, threshold);
}

/** 将包含软换行（\n）的段落拆分为逐行逻辑段，分别计算缩进类别 */
export function splitParagraphIntoLines(
  text: string,
  threshold = READER_LONG_PARAGRAPH_MIN,
): ParagraphLineSegment[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return lines.map((raw) => {
    if (!raw.trim()) {
      return {
        raw,
        displayText: '',
        indentKind: undefined,
        isEmpty: true,
      };
    }
    const { text: normalized, hasExplicitIndent } = normalizeLeadingSpacesForIndent(raw);
    return {
      raw,
      displayText: hasExplicitIndent ? raw : normalized,
      indentKind: hasExplicitIndent ? undefined : getLineIndentKind(normalized, threshold),
      isEmpty: false,
    };
  });
}
