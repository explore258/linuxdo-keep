/** 计算二进制字节的 SHA-256 小写十六进制（64 位） */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 计算字符串的稳定短哈希（FNV-1a 双 32 位拼接，16 位十六进制），用于构造 bookmarkMedia 主键 */
export function shortUrlHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
}

/** 构造 bookmarkMedia 复合主键：`${bookmarkId}::${urlHash}` */
export function makeBookmarkMediaId(bookmarkId: string, normalizedUrl: string): string {
  return `${bookmarkId}::${shortUrlHash(normalizedUrl)}`;
}
