import type { MediaMimeType, MediaQualityPreset } from '@/types';

export const MEDIA_QUALITY_PRESETS: Record<
  MediaQualityPreset,
  { maxDimension: number; quality: number; label: string }
> = {
  compact: { maxDimension: 1280, quality: 0.75, label: '省空间（1280px）' },
  balanced: { maxDimension: 1600, quality: 0.82, label: '均衡推荐（1600px）' },
  high: { maxDimension: 2048, quality: 0.9, label: '高清晰（2048px）' },
};

export const MEDIA_LIMITS = {
  maxInputBytes: 8 * 1024 * 1024, // 8 MB
  maxStoredBytes: 2 * 1024 * 1024, // 2 MB
  maxAnimatedBytes: 3 * 1024 * 1024, // 3 MB
  minUsefulPixels: 49, // 宽 <= 48 且高 <= 48 的极小装饰图在整帖/自动留档时跳过
} as const;

export function mimeTypeToExt(mimeType: MediaMimeType): string {
  switch (mimeType) {
    case 'image/webp':
      return 'webp';
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
  }
}

export function extToMimeType(ext: string): MediaMimeType | null {
  switch (ext.toLowerCase().replace(/^\./, '')) {
    case 'webp':
      return 'image/webp';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    default:
      return null;
  }
}

/**
 * 通过文件头魔数识别真实图片格式（不盲信 HTTP Content-Type）。
 * 非支持格式（如 HTML 错误页 / Cloudflare 拦截页 / SVG）返回 null。
 */
export function detectImageMimeByMagic(bytes: Uint8Array): MediaMimeType | null {
  if (bytes.byteLength < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }

  // WebP: "RIFF" ???? "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

/** 检测 GIF 是否为多帧动图（扫描图形控制扩展块 0x21 0xF9 出现次数 >= 2） */
export function isAnimatedGif(bytes: Uint8Array): boolean {
  let count = 0;
  for (let i = 0; i < bytes.byteLength - 2; i++) {
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
      count += 1;
      if (count >= 2) return true;
    }
  }
  return false;
}

/** 检测 WebP 是否为动图（检查 VP8X 动画标志位 bit 1 或 ANIM chunk） */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 30) return false;
  // RIFF header 12 bytes, then chunks
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const c0 = bytes[offset];
    const c1 = bytes[offset + 1];
    const c2 = bytes[offset + 2];
    const c3 = bytes[offset + 3];
    const chunkSize =
      (bytes[offset + 4] ?? 0) |
      ((bytes[offset + 5] ?? 0) << 8) |
      ((bytes[offset + 6] ?? 0) << 16) |
      ((bytes[offset + 7] ?? 0) << 24);
    // "VP8X"
    if (
      c0 === 0x56 &&
      c1 === 0x50 &&
      c2 === 0x38 &&
      c3 === 0x58 &&
      offset + 9 <= bytes.byteLength
    ) {
      const flags = bytes[offset + 8] ?? 0;
      if ((flags & 0x02) !== 0) return true;
    }
    // "ANIM"
    if (c0 === 0x41 && c1 === 0x4e && c2 === 0x49 && c3 === 0x4d) {
      return true;
    }
    if (chunkSize < 0) break;
    const paddedSize = chunkSize + (chunkSize & 1);
    offset += 8 + paddedSize;
  }
  return false;
}

export interface TranscodeOptions {
  preset: MediaQualityPreset;
  /** 手动单图留档时为 true，允许保存 <= 48x48 的极小图 */
  allowTinyImage?: boolean;
}

export interface TranscodeOutput {
  bytes: Uint8Array;
  mimeType: MediaMimeType;
  width: number;
  height: number;
  originalSizeBytes: number;
  animated: boolean;
}

export interface ImageTranscoderAdapter {
  encodeToWebp(
    rawBytes: Uint8Array,
    mimeType: MediaMimeType,
    maxDimension: number,
    quality: number,
  ): Promise<{
    bytes: Uint8Array;
    width: number;
    height: number;
    scaled: boolean;
    originalWidth: number;
    originalHeight: number;
  }>;
}

/** 浏览器原生 OffscreenCanvas + createImageBitmap 转码器 */
const browserCanvasTranscoder: ImageTranscoderAdapter = {
  async encodeToWebp(rawBytes, mimeType, maxDimension, quality) {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
      throw new Error('当前环境不支持 OffscreenCanvas 图片转码');
    }
    const copy = new Uint8Array(rawBytes.byteLength);
    copy.set(rawBytes);
    const blob = new Blob([copy], { type: mimeType });
    const bitmap = await createImageBitmap(blob);
    try {
      const originalWidth = bitmap.width;
      const originalHeight = bitmap.height;
      const maxSide = Math.max(originalWidth, originalHeight, 1);
      const scale = Math.min(1, maxDimension / maxSide);
      const targetW = Math.max(1, Math.round(originalWidth * scale));
      const targetH = Math.max(1, Math.round(originalHeight * scale));

      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('无法初始化 OffscreenCanvas 2D 上下文');
      }
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      const webpBlob = await canvas.convertToBlob({ type: 'image/webp', quality });
      const arrayBuf = await webpBlob.arrayBuffer();
      return {
        bytes: new Uint8Array(arrayBuf),
        width: targetW,
        height: targetH,
        scaled: scale < 1,
        originalWidth,
        originalHeight,
      };
    } finally {
      bitmap.close();
    }
  },
};

export type TranscodeResult =
  | { ok: true; data: TranscodeOutput }
  | { ok: false; reason: 'invalid-format' | 'too-large' | 'tiny-image' | 'error'; detail: string };

/**
 * 魔数校验 + 动图保护 + OffscreenCanvas WebP 缩放压缩 + 防负优化保护。
 */
export async function transcodeImageBytes(
  rawBytes: Uint8Array,
  _mimeHint: string | undefined,
  options: TranscodeOptions,
  transcoderOverride?: ImageTranscoderAdapter,
): Promise<TranscodeResult> {
  const originalSizeBytes = rawBytes.byteLength;
  if (originalSizeBytes === 0) {
    return { ok: false, reason: 'invalid-format', detail: '图片字节为空' };
  }
  if (originalSizeBytes > MEDIA_LIMITS.maxInputBytes) {
    return {
      ok: false,
      reason: 'too-large',
      detail: `原图超过单张输入上限（${Math.round(originalSizeBytes / 1024)} KB > 8 MB）`,
    };
  }

  const detectedMime = detectImageMimeByMagic(rawBytes);
  if (!detectedMime) {
    return {
      ok: false,
      reason: 'invalid-format',
      detail: '响应体魔数校验未通过，非支持的 PNG/JPEG/WebP/GIF 图片',
    };
  }

  // 动图直存保护（避免压扁成静帧）
  const animated =
    (detectedMime === 'image/gif' && isAnimatedGif(rawBytes)) ||
    (detectedMime === 'image/webp' && isAnimatedWebp(rawBytes));
  if (animated) {
    if (originalSizeBytes > MEDIA_LIMITS.maxAnimatedBytes) {
      return {
        ok: false,
        reason: 'too-large',
        detail: `动图超过保存上限（${Math.round(originalSizeBytes / 1024)} KB > 3 MB）`,
      };
    }
    return {
      ok: true,
      data: {
        bytes: rawBytes,
        mimeType: detectedMime,
        width: 0,
        height: 0,
        originalSizeBytes,
        animated: true,
      },
    };
  }

  const presetConfig = MEDIA_QUALITY_PRESETS[options.preset];
  const transcoder = transcoderOverride ?? browserCanvasTranscoder;

  try {
    let encoded = await transcoder.encodeToWebp(
      rawBytes,
      detectedMime,
      presetConfig.maxDimension,
      presetConfig.quality,
    );

    if (
      !options.allowTinyImage &&
      encoded.originalWidth <= 48 &&
      encoded.originalHeight <= 48 &&
      encoded.originalWidth * encoded.originalHeight <= MEDIA_LIMITS.minUsefulPixels * 48
    ) {
      return {
        ok: false,
        reason: 'tiny-image',
        detail: `跳过极小装饰图（${encoded.originalWidth}×${encoded.originalHeight}）`,
      };
    }

    // 超限降质重试一次（quality = 0.65）
    if (encoded.bytes.byteLength > MEDIA_LIMITS.maxStoredBytes && presetConfig.quality > 0.65) {
      encoded = await transcoder.encodeToWebp(
        rawBytes,
        detectedMime,
        presetConfig.maxDimension,
        0.65,
      );
    }

    // 防负优化保护：未缩放且 WebP 体积 >= 原图 98% 时保留原格式
    let finalBytes = encoded.bytes;
    let finalMime: MediaMimeType = 'image/webp';
    let finalWidth = encoded.width;
    let finalHeight = encoded.height;

    if (!encoded.scaled && encoded.bytes.byteLength >= originalSizeBytes * 0.98) {
      finalBytes = rawBytes;
      finalMime = detectedMime;
      finalWidth = encoded.originalWidth;
      finalHeight = encoded.originalHeight;
    }

    if (finalBytes.byteLength > MEDIA_LIMITS.maxStoredBytes) {
      return {
        ok: false,
        reason: 'too-large',
        detail: `压缩后仍超过单张保存上限（${Math.round(finalBytes.byteLength / 1024)} KB > 2 MB）`,
      };
    }

    return {
      ok: true,
      data: {
        bytes: finalBytes,
        mimeType: finalMime,
        width: finalWidth,
        height: finalHeight,
        originalSizeBytes,
        animated: false,
      },
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'error',
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
