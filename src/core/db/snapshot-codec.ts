import type {
  StructuredBlock,
  StructuredListItem,
  TableCellBlock,
} from '@/core/discourse/content-model';
import { PARSER_VERSION } from '@/core/discourse/content-model';

export const SNAPSHOT_STRUCTURE_VERSION = 1;

/** 各层独立大小上限（避免把 HTML、压缩字节、解压真实字节与备份输入混为一谈） */
export const SNAPSHOT_LIMITS = {
  /** 单篇源 HTML 片段字符上限（解析器入口） */
  maxSourceHtmlChars: 512_000,
  /** 单篇解压后 Markdown UTF-8 字节上限（1 MiB，仅限新写入与外部备份输入） */
  maxMarkdownBytes: 1_048_576,
  /** 旧库合法已存快照（无 parserVersion/structure/revision）兼容读取上限（16 MiB，避免新写限额误伤旧长文） */
  maxLegacyMarkdownReadBytes: 16 * 1024 * 1024,
  /** 单篇压缩后 Markdown gzip 字节上限（512 KiB，仅限新写入与外部备份输入） */
  maxCompressedMarkdownBytes: 524_288,
  /** 单篇解压后结构 JSON UTF-8 字节上限（512 KiB） */
  maxStructureJsonBytes: 524_288,
  /** 单篇压缩后结构 gzip 字节上限（256 KiB） */
  maxStructureCompressedBytes: 262_144,
  /** 结构树节点总数上限 */
  maxStructureNodes: 4_000,
  /** 结构树最大递归嵌套深度 */
  maxStructureDepth: 16,
  /** 单个字符串字段最大字符数 */
  maxStructureStringLength: 65_536,
  /** 备份 JSON 中单条 gzipBase64 字符串上限（1 MiB） */
  maxBackupBase64Chars: 1_048_576,
  /** 本机保留的上一版历史压缩后总字节上限（768 KiB） */
  maxLocalHistoryCompressedBytes: 786_432,
} as const;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export type StructureValidationResult =
  | { ok: true; blocks: StructuredBlock[]; nodeCount: number; maxDepth: number }
  | {
      ok: false;
      reason:
        | 'invalid-shape'
        | 'invalid-url'
        | 'node-limit'
        | 'depth-limit'
        | 'string-limit'
        | 'size-limit'
        | 'corrupt';
      detail: string;
    };

/** 流式安全解压：累计字节超出 maxBytes 立即中止，防止异常/恶意 gzip 炸弹打爆内存 */
export async function decompressTextWithLimit(
  compressed: Uint8Array,
  maxBytes: number,
): Promise<string> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const safeCopy = new Uint8Array(compressed.byteLength);
  safeCopy.set(compressed);
  // 立即吞掉写入端因流中止/坏头产生的重复 rejection，主错误统一通过 reader.read() 返回
  let writeError: unknown;
  const writePromise = writer
    .write(safeCopy)
    .then(() => writer.close())
    .catch((err) => {
      writeError = err;
    });

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalLength += value.byteLength;
      if (totalLength > maxBytes) {
        await reader.cancel(`decompressed-size-exceeds-${maxBytes}`).catch(() => undefined);
        throw new Error(`解压后内容超出上限（>${maxBytes} 字节）`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    await writePromise;
  }

  if (writeError !== undefined) {
    throw writeError instanceof Error ? writeError : new Error('解压流写入失败');
  }

  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return textDecoder.decode(merged);
}

/** 严格校验 URL：仅允许 http/https 或站内相对路径/锚点，拒绝危险协议与控制字符 */
function isSafeUrl(url: string): boolean {
  if (!url) return false;
  if (url.length > 4_096) return false;
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  const trimmed = url.trim();
  if (trimmed.startsWith('#') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

interface ValidationState {
  nodeCount: number;
  maxDepth: number;
}

function checkString(
  val: unknown,
  required: boolean,
):
  | { ok: true; value: string }
  | { ok: false; reason: 'invalid-shape' | 'string-limit'; detail: string } {
  if (val === undefined && !required) return { ok: true, value: '' };
  if (typeof val !== 'string') {
    return { ok: false, reason: 'invalid-shape', detail: '期望字符串字段' };
  }
  if (val.length > SNAPSHOT_LIMITS.maxStructureStringLength) {
    return { ok: false, reason: 'string-limit', detail: '单个文本字段超出上限' };
  }
  return { ok: true, value: val };
}

function validateCell(
  raw: unknown,
  state: ValidationState,
  depth: number,
): { ok: true; cell: TableCellBlock } | Extract<StructureValidationResult, { ok: false }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid-shape', detail: '表格单元格必须是对象' };
  }
  state.nodeCount++;
  if (state.nodeCount > SNAPSHOT_LIMITS.maxStructureNodes) {
    return { ok: false, reason: 'node-limit', detail: '结构节点总数超出上限' };
  }
  const obj = raw as Record<string, unknown>;
  const textRes = checkString(obj.text, true);
  if (!textRes.ok) return textRes;

  const cell: TableCellBlock = { text: textRes.value };
  if (obj.align === 'left' || obj.align === 'center' || obj.align === 'right') {
    cell.align = obj.align;
  }
  if (typeof obj.isHeader === 'boolean') {
    cell.isHeader = obj.isHeader;
  }
  if (
    typeof obj.colspan === 'number' &&
    Number.isInteger(obj.colspan) &&
    obj.colspan > 0 &&
    obj.colspan <= 50
  ) {
    cell.colspan = obj.colspan;
  }
  if (
    typeof obj.rowspan === 'number' &&
    Number.isInteger(obj.rowspan) &&
    obj.rowspan > 0 &&
    obj.rowspan <= 200
  ) {
    cell.rowspan = obj.rowspan;
  }
  if (obj.blocks !== undefined) {
    const inner = validateBlocksArray(obj.blocks, state, depth + 1);
    if (!inner.ok) return inner;
    cell.blocks = inner.blocks;
  }
  return { ok: true, cell };
}

function validateBlock(
  raw: unknown,
  state: ValidationState,
  depth: number,
): { ok: true; block: StructuredBlock } | Extract<StructureValidationResult, { ok: false }> {
  if (depth > SNAPSHOT_LIMITS.maxStructureDepth) {
    return { ok: false, reason: 'depth-limit', detail: '结构嵌套深度超出上限' };
  }
  if (depth > state.maxDepth) state.maxDepth = depth;
  state.nodeCount++;
  if (state.nodeCount > SNAPSHOT_LIMITS.maxStructureNodes) {
    return { ok: false, reason: 'node-limit', detail: '结构节点总数超出上限' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid-shape', detail: '结构块必须是对象' };
  }

  const obj = raw as Record<string, unknown>;
  switch (obj.type) {
    case 'heading': {
      const level = obj.level;
      if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 6) {
        return { ok: false, reason: 'invalid-shape', detail: '标题层级非法' };
      }
      const text = checkString(obj.text, true);
      if (!text.ok) return text;
      return { ok: true, block: { type: 'heading', level, text: text.value } };
    }
    case 'paragraph': {
      const text = checkString(obj.text, true);
      if (!text.ok) return text;
      return { ok: true, block: { type: 'paragraph', text: text.value } };
    }
    case 'code': {
      const lang = checkString(obj.lang, true);
      if (!lang.ok) return lang;
      const text = checkString(obj.text, true);
      if (!text.ok) return text;
      return { ok: true, block: { type: 'code', lang: lang.value, text: text.value } };
    }
    case 'hr':
      return { ok: true, block: { type: 'hr' } };
    case 'quote': {
      const blocks = validateBlocksArray(obj.blocks, state, depth + 1);
      if (!blocks.ok) return blocks;
      const block: Extract<StructuredBlock, { type: 'quote' }> = {
        type: 'quote',
        blocks: blocks.blocks,
      };
      if (obj.cite !== undefined) {
        const cite = checkString(obj.cite, false);
        if (!cite.ok) return cite;
        if (cite.value) block.cite = cite.value;
      }
      if (obj.citeUrl !== undefined) {
        const citeUrl = checkString(obj.citeUrl, false);
        if (!citeUrl.ok) return citeUrl;
        if (citeUrl.value) {
          if (!isSafeUrl(citeUrl.value)) {
            return { ok: false, reason: 'invalid-url', detail: '引用来源 URL 协议不安全' };
          }
          block.citeUrl = citeUrl.value;
        }
      }
      return { ok: true, block };
    }
    case 'list': {
      if (typeof obj.ordered !== 'boolean') {
        return { ok: false, reason: 'invalid-shape', detail: '列表 ordered 必须是布尔值' };
      }
      const start =
        typeof obj.start === 'number' && Number.isInteger(obj.start) && obj.start > 0
          ? obj.start
          : 1;
      if (!Array.isArray(obj.items)) {
        return { ok: false, reason: 'invalid-shape', detail: '列表 items 必须是数组' };
      }
      const items: StructuredListItem[] = [];
      for (const item of obj.items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return { ok: false, reason: 'invalid-shape', detail: '列表项必须是对象' };
        }
        const itemObj = item as Record<string, unknown>;
        const text = checkString(itemObj.text, true);
        if (!text.ok) return text;
        const inner = validateBlocksArray(itemObj.children, state, depth + 1);
        if (!inner.ok) return inner;
        items.push({ text: text.value, children: inner.blocks });
      }
      return { ok: true, block: { type: 'list', ordered: obj.ordered, start, items } };
    }
    case 'table': {
      if (!Array.isArray(obj.headers) || !Array.isArray(obj.rows)) {
        return { ok: false, reason: 'invalid-shape', detail: '表格 headers/rows 必须是数组' };
      }
      const headers: TableCellBlock[] = [];
      for (const h of obj.headers) {
        const res = validateCell(h, state, depth + 1);
        if (!res.ok) return res;
        headers.push(res.cell);
      }
      const rows: TableCellBlock[][] = [];
      for (const row of obj.rows) {
        if (!Array.isArray(row)) {
          return { ok: false, reason: 'invalid-shape', detail: '表格行必须是数组' };
        }
        const parsedRow: TableCellBlock[] = [];
        for (const c of row) {
          const res = validateCell(c, state, depth + 1);
          if (!res.ok) return res;
          parsedRow.push(res.cell);
        }
        rows.push(parsedRow);
      }
      const block: Extract<StructuredBlock, { type: 'table' }> = {
        type: 'table',
        headers,
        rows,
        hasComplexStructure: Boolean(obj.hasComplexStructure),
      };
      if (obj.caption !== undefined) {
        const caption = checkString(obj.caption, false);
        if (!caption.ok) return caption;
        if (caption.value) block.caption = caption.value;
      }
      return { ok: true, block };
    }
    case 'image': {
      const src = checkString(obj.src, true);
      if (!src.ok) return src;
      if (!isSafeUrl(src.value)) {
        return { ok: false, reason: 'invalid-url', detail: '图片地址协议不安全' };
      }
      const alt = checkString(obj.alt, true);
      if (!alt.ok) return alt;
      const block: Extract<StructuredBlock, { type: 'image' }> = {
        type: 'image',
        src: src.value,
        alt: alt.value,
      };
      if (obj.caption !== undefined) {
        const caption = checkString(obj.caption, false);
        if (!caption.ok) return caption;
        if (caption.value) block.caption = caption.value;
      }
      if (obj.origUrl !== undefined) {
        const origUrl = checkString(obj.origUrl, false);
        if (!origUrl.ok) return origUrl;
        if (origUrl.value) {
          if (!isSafeUrl(origUrl.value)) {
            return { ok: false, reason: 'invalid-url', detail: '原图链接协议不安全' };
          }
          block.origUrl = origUrl.value;
        }
      }
      return { ok: true, block };
    }
    case 'details': {
      const summary = checkString(obj.summary, true);
      if (!summary.ok) return summary;
      const inner = validateBlocksArray(obj.blocks, state, depth + 1);
      if (!inner.ok) return inner;
      return { ok: true, block: { type: 'details', summary: summary.value, blocks: inner.blocks } };
    }
    case 'onebox': {
      const url = checkString(obj.url, true);
      if (!url.ok) return url;
      if (!isSafeUrl(url.value)) {
        return { ok: false, reason: 'invalid-url', detail: '链接卡片 URL 协议不安全' };
      }
      const title = checkString(obj.title, true);
      if (!title.ok) return title;
      const block: Extract<StructuredBlock, { type: 'onebox' }> = {
        type: 'onebox',
        url: url.value,
        title: title.value,
      };
      if (obj.description !== undefined) {
        const desc = checkString(obj.description, false);
        if (!desc.ok) return desc;
        if (desc.value) block.description = desc.value;
      }
      return { ok: true, block };
    }
    default:
      return { ok: false, reason: 'invalid-shape', detail: `未知结构块类型: ${String(obj.type)}` };
  }
}

function validateBlocksArray(
  raw: unknown,
  state: ValidationState,
  depth: number,
): { ok: true; blocks: StructuredBlock[] } | Extract<StructureValidationResult, { ok: false }> {
  if (!Array.isArray(raw)) {
    return { ok: false, reason: 'invalid-shape', detail: '结构块集合必须是数组' };
  }
  const blocks: StructuredBlock[] = [];
  for (const item of raw) {
    const res = validateBlock(item, state, depth);
    if (!res.ok) return res;
    blocks.push(res.block);
  }
  return { ok: true, blocks };
}

/** 对外部导入或冷存储读取的结构数据进行正向白名单与限额校验 */
export function validateStructuredBlocks(input: unknown): StructureValidationResult {
  const state: ValidationState = { nodeCount: 0, maxDepth: 0 };
  const res = validateBlocksArray(input, state, 1);
  if (!res.ok) return res;
  return {
    ok: true,
    blocks: res.blocks,
    nodeCount: state.nodeCount,
    maxDepth: state.maxDepth,
  };
}

export async function encodeSnapshotStructure(
  blocks: StructuredBlock[],
  compressFn: (text: string) => Promise<Uint8Array>,
): Promise<
  | {
      ok: true;
      compressed: Uint8Array;
      rawChars: number;
      structureVersion: number;
      parserVersion: number;
    }
  | { ok: false; reason: string; detail: string }
> {
  const validated = validateStructuredBlocks(blocks);
  if (!validated.ok) {
    return { ok: false, reason: validated.reason, detail: validated.detail };
  }
  const json = JSON.stringify({
    v: SNAPSHOT_STRUCTURE_VERSION,
    blocks: validated.blocks,
  });
  const jsonBytes = textEncoder.encode(json).byteLength;
  if (jsonBytes > SNAPSHOT_LIMITS.maxStructureJsonBytes) {
    return {
      ok: false,
      reason: 'size-limit',
      detail: `结构 JSON 大小超出上限（${jsonBytes} > ${SNAPSHOT_LIMITS.maxStructureJsonBytes} 字节）`,
    };
  }
  const compressed = await compressFn(json);
  if (compressed.byteLength > SNAPSHOT_LIMITS.maxStructureCompressedBytes) {
    return {
      ok: false,
      reason: 'size-limit',
      detail: `结构压缩后超出上限（${compressed.byteLength} > ${SNAPSHOT_LIMITS.maxStructureCompressedBytes} 字节）`,
    };
  }
  return {
    ok: true,
    compressed,
    rawChars: json.length,
    structureVersion: SNAPSHOT_STRUCTURE_VERSION,
    parserVersion: PARSER_VERSION,
  };
}

export async function decodeSnapshotStructure(
  compressed: Uint8Array,
): Promise<StructureValidationResult> {
  if (compressed.byteLength === 0) {
    return { ok: false, reason: 'corrupt', detail: '结构压缩数据为空' };
  }
  if (compressed.byteLength > SNAPSHOT_LIMITS.maxStructureCompressedBytes) {
    return { ok: false, reason: 'size-limit', detail: '结构压缩数据超出上限' };
  }
  let jsonText: string;
  try {
    jsonText = await decompressTextWithLimit(compressed, SNAPSHOT_LIMITS.maxStructureJsonBytes);
  } catch (err) {
    return { ok: false, reason: 'size-limit', detail: (err as Error).message || '结构解压失败' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, reason: 'corrupt', detail: '结构 JSON 解析失败' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid-shape', detail: '结构封套必须是对象' };
  }
  const envelope = parsed as Record<string, unknown>;
  if (envelope.v !== SNAPSHOT_STRUCTURE_VERSION) {
    return {
      ok: false,
      reason: 'invalid-shape',
      detail: `不支持的结构版本: ${String(envelope.v)}`,
    };
  }
  return validateStructuredBlocks(envelope.blocks);
}
