export const PARSER_VERSION = 2;

export type TableCellAlign = 'left' | 'center' | 'right';

export interface TableCellBlock {
  text: string;
  blocks?: StructuredBlock[];
  colspan?: number;
  rowspan?: number;
  align?: TableCellAlign;
  isHeader?: boolean;
}

export interface StructuredTableBlock {
  type: 'table';
  caption?: string;
  headers: TableCellBlock[];
  rows: TableCellBlock[][];
  hasComplexStructure: boolean;
}

export interface StructuredListItem {
  text: string;
  children: StructuredBlock[];
}

export type StructuredBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; cite?: string; citeUrl?: string; blocks: StructuredBlock[] }
  | { type: 'list'; ordered: boolean; start: number; items: StructuredListItem[] }
  | StructuredTableBlock
  | { type: 'image'; src: string; alt: string; caption?: string; origUrl?: string }
  | { type: 'details'; summary: string; blocks: StructuredBlock[] }
  | { type: 'onebox'; title: string; url: string; description?: string }
  | { type: 'hr' };

export interface ParseLimits {
  maxInputChars?: number;
  maxNodes?: number;
  maxDepth?: number;
}

export type ParseErrorReason = 'empty' | 'size-limit' | 'node-limit' | 'depth-limit';

export interface ParsePostContentResult {
  ok: boolean;
  markdown: string;
  blocks: StructuredBlock[];
  hasComplexStructure: boolean;
  warnings: string[];
  errorReason?: ParseErrorReason;
  parserVersion: number;
}

export interface UpdateCandidateInput {
  cookedHtml: string;
  baseOrigin: string;
  expectedTopicId: number;
  expectedPostNumber: number;
  expectedPostId?: number;
  actualTopicId?: number;
  actualPostNumber?: number;
  actualPostId?: number;
  postCreatedAt?: number;
  editedAt?: number;
  limits?: ParseLimits;
}

export type UpdateCandidateResult =
  | {
      ok: true;
      topicId: number;
      postNumber: number;
      postId?: number;
      postCreatedAt?: number;
      editedAt?: number;
      markdown: string;
      blocks: StructuredBlock[];
      hasComplexStructure: boolean;
      warnings: string[];
      parserVersion: number;
    }
  | {
      ok: false;
      reason: 'identity-mismatch' | ParseErrorReason;
      detail: string;
    };
