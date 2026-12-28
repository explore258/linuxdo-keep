import { describe, expect, it } from 'vitest';
import { compressText, decompressText } from '@/core/db/compression';

describe('gzip 快照压缩与解压 (compression)', () => {
  it('能无损往返中英文混合、Emoji 与代码块长文本并达到高压缩比', async () => {
    const sample = [
      '# Cloudflare R2 + Workers 免费图床完整指南 🚀',
      '',
      '本文介绍如何零成本搭建个人静态图床，适合 Linux.do 论坛日常贴图与文档归档。'.repeat(60),
      '',
      '```bash',
      'npx wrangler deploy --env production',
      '```',
    ].join('\n');

    const rawBytes = new TextEncoder().encode(sample).byteLength;
    const compressed = await compressText(sample);
    const restored = await decompressText(compressed);

    expect(restored).toBe(sample);
    expect(compressed.byteLength).toBeLessThan(rawBytes * 0.3);
  });

  it('支持空字符串与极短文本安全压缩解压', async () => {
    for (const input of ['', 'a', '你好']) {
      const compressed = await compressText(input);
      expect(await decompressText(compressed)).toBe(input);
    }
  });
});
