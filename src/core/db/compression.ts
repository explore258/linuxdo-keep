const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        totalLength += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/** 使用浏览器/Node 原生 CompressionStream('gzip') 压缩文本 */
export async function compressText(text: string): Promise<Uint8Array> {
  const inputBytes = textEncoder.encode(text);
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(inputBytes).then(() => writer.close());
  const [result] = await Promise.all([collectStream(cs.readable), writePromise]);
  return result;
}

/** 解压 gzip Uint8Array 回 UTF-8 文本 */
export async function decompressText(compressed: Uint8Array): Promise<string> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  // 复制一份独立 ArrayBuffer，规避 SharedArrayBuffer / BufferSource 类型差异
  const safeCopy = new Uint8Array(compressed.byteLength);
  safeCopy.set(compressed);
  const writePromise = writer.write(safeCopy).then(() => writer.close());
  const [rawBytes] = await Promise.all([collectStream(ds.readable), writePromise]);
  return textDecoder.decode(rawBytes);
}
