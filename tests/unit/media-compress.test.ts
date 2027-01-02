import { describe, expect, it, vi } from 'vitest';
import {
  detectImageMimeByMagic,
  type ImageTranscoderAdapter,
  isAnimatedGif,
  isAnimatedWebp,
  transcodeImageBytes,
} from '@/core/media/compress';

function makePngBytes(size = 100): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

function makeJpegBytes(size = 100): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0);
  return bytes;
}

function makeGifBytes(frameCount: number, size = 120): Uint8Array {
  const bytes = new Uint8Array(size);
  // GIF89a
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  let offset = 16;
  for (let i = 0; i < frameCount; i++) {
    bytes[offset] = 0x21;
    bytes[offset + 1] = 0xf9;
    bytes[offset + 2] = 0x04;
    offset += 10;
  }
  return bytes;
}

function makeAnimatedWebpBytes(size = 120): Uint8Array {
  const bytes = new Uint8Array(size);
  // RIFF .... WEBP
  bytes.set([0x52, 0x49, 0x46, 0x46, 0x60, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
  // VP8X chunk with animation bit (0x02)
  bytes.set([0x56, 0x50, 0x38, 0x58, 0x0a, 0x00, 0x00, 0x00, 0x02], 12);
  return bytes;
}

describe('media compress & magic detection', () => {
  it('detectImageMimeByMagic 正确识别 PNG/JPEG/GIF/WebP 并拒绝 HTML', () => {
    expect(detectImageMimeByMagic(makePngBytes())).toBe('image/png');
    expect(detectImageMimeByMagic(makeJpegBytes())).toBe('image/jpeg');
    expect(detectImageMimeByMagic(makeGifBytes(1))).toBe('image/gif');
    expect(detectImageMimeByMagic(makeAnimatedWebpBytes())).toBe('image/webp');
    const html = new TextEncoder().encode('<!DOCTYPE html><html>cloudflare</html>');
    expect(detectImageMimeByMagic(html)).toBeNull();
  });

  it('多帧 GIF 与动画 WebP 被识别并原样直存保护', async () => {
    const gif = makeGifBytes(2, 200);
    expect(isAnimatedGif(gif)).toBe(true);
    expect(isAnimatedGif(makeGifBytes(1, 200))).toBe(false);

    const webp = makeAnimatedWebpBytes(200);
    expect(isAnimatedWebp(webp)).toBe(true);

    const encodeSpy = vi.fn();
    const adapter: ImageTranscoderAdapter = { encodeToWebp: encodeSpy };

    const gifRes = await transcodeImageBytes(gif, 'image/gif', { preset: 'balanced' }, adapter);
    expect(gifRes.ok).toBe(true);
    if (gifRes.ok) {
      expect(gifRes.data.animated).toBe(true);
      expect(gifRes.data.mimeType).toBe('image/gif');
      expect(gifRes.data.bytes).toBe(gif);
    }

    const webpRes = await transcodeImageBytes(webp, 'image/webp', { preset: 'balanced' }, adapter);
    expect(webpRes.ok).toBe(true);
    if (webpRes.ok) {
      expect(webpRes.data.animated).toBe(true);
      expect(webpRes.data.mimeType).toBe('image/webp');
    }
    expect(encodeSpy).not.toHaveBeenCalled();
  });

  it('拒绝伪造 Content-Type 的非图片响应', async () => {
    const html = new TextEncoder().encode('<html><body>403 Forbidden</body></html>');
    const res = await transcodeImageBytes(html, 'image/png', { preset: 'balanced' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('invalid-format');
    }
  });

  it('防负优化保护：未缩放且 WebP 体积 >= 原图 98% 时保留原格式字节', async () => {
    const raw = makePngBytes(1000);
    const adapter: ImageTranscoderAdapter = {
      encodeToWebp: vi.fn().mockResolvedValue({
        bytes: new Uint8Array(995),
        width: 800,
        height: 600,
        scaled: false,
        originalWidth: 800,
        originalHeight: 600,
      }),
    };
    const res = await transcodeImageBytes(raw, 'image/png', { preset: 'balanced' }, adapter);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.mimeType).toBe('image/png');
      expect(res.data.bytes.byteLength).toBe(1000);
    }
  });

  it('极小装饰图在整帖/自动模式跳过，手动单图模式允许保存', async () => {
    const raw = makePngBytes(500);
    const adapter: ImageTranscoderAdapter = {
      encodeToWebp: vi.fn().mockResolvedValue({
        bytes: new Uint8Array(200),
        width: 32,
        height: 32,
        scaled: false,
        originalWidth: 32,
        originalHeight: 32,
      }),
    };
    const autoRes = await transcodeImageBytes(
      raw,
      'image/png',
      { preset: 'balanced', allowTinyImage: false },
      adapter,
    );
    expect(autoRes.ok).toBe(false);
    if (!autoRes.ok) {
      expect(autoRes.reason).toBe('tiny-image');
    }

    const manualRes = await transcodeImageBytes(
      raw,
      'image/png',
      { preset: 'balanced', allowTinyImage: true },
      adapter,
    );
    expect(manualRes.ok).toBe(true);
  });

  it('压缩后仍超 2MB 时自动降质至 0.65 重试一次', async () => {
    const raw = makePngBytes(3 * 1024 * 1024);
    const encodeMock = vi
      .fn()
      .mockResolvedValueOnce({
        bytes: new Uint8Array(2.5 * 1024 * 1024),
        width: 1600,
        height: 1200,
        scaled: true,
        originalWidth: 3200,
        originalHeight: 2400,
      })
      .mockResolvedValueOnce({
        bytes: new Uint8Array(800 * 1024),
        width: 1600,
        height: 1200,
        scaled: true,
        originalWidth: 3200,
        originalHeight: 2400,
      });

    const res = await transcodeImageBytes(
      raw,
      'image/png',
      { preset: 'balanced' },
      { encodeToWebp: encodeMock },
    );
    expect(encodeMock).toHaveBeenCalledTimes(2);
    expect(encodeMock.mock.calls[1]?.[3]).toBe(0.65);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.bytes.byteLength).toBe(800 * 1024);
      expect(res.data.mimeType).toBe('image/webp');
    }
  });
});
