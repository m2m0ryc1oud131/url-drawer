// ZIP32 STORE writer. Resources are written with backpressure, never collected into a giant Blob.
const encoder = new TextEncoder();
const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let n = index; for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0;
});
export function crc32(data, previous = 0) {
  let crc = previous ^ 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function block(size, signature) { const bytes = new Uint8Array(size); const view = new DataView(bytes.buffer); view.setUint32(0, signature, true); return { bytes, view }; }
export class ZipWriter {
  constructor(sink, maxBytes = 2 * 1024 ** 3) { this.sink = sink; this.offset = 0; this.files = []; this.maxBytes = maxBytes; this.closed = false; }
  async write(bytes) {
    if (this.offset + bytes.byteLength > this.maxBytes) throw new Error('ZIP 총 2GB 상한에 도달했습니다. 동영상을 제외하거나 파일을 나누어 저장하세요.');
    try { await this.sink.write(bytes); } catch (cause) { const error = new Error(`파일 기록 실패: ${cause.message}`); error.name = 'ArchiveWriteError'; throw error; }
    this.offset += bytes.byteLength;
  }
  async add(name, stream, { limit = this.maxBytes, signal, onChunk } = {}) {
    if (this.closed || this.files.length >= 2100 || !/^[\w./-]+$/.test(name) || name.split('/').includes('..') || name.startsWith('/') || this.files.some(f => f.name === name)) throw new Error('안전한 ZIP 파일 경로나 개수 제한을 확인하세요.');
    signal?.throwIfAborted();
    const encoded = encoder.encode(name), start = this.offset;
    const local = block(30, 0x04034b50); local.view.setUint16(4, 20, true); local.view.setUint16(6, 0x0808, true); local.view.setUint16(12, 0x21, true); local.view.setUint16(26, encoded.length, true);
    await this.write(local.bytes); await this.write(encoded);
    const reader = stream.getReader(); let size = 0, crc = 0, error = null;
    const cancelRead = () => { void reader.cancel(signal.reason).catch(() => {}); };
    signal?.addEventListener('abort', cancelRead, { once: true });
    try {
      for (;;) {
        signal?.throwIfAborted();
        let chunk;
        try { chunk = await reader.read(); } catch (e) { if (signal?.aborted) throw e; error = e.message || '파일 수신 중단'; break; }
        if (chunk.done) break;
        const data = chunk.value;
        if (size + data.byteLength > limit) { error = '파일 크기 상한 초과'; break; }
        await this.write(data); crc = crc32(data, crc); size += data.byteLength; onChunk?.(size);
      }
    } finally {
      signal?.removeEventListener('abort', cancelRead);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    signal?.throwIfAborted();
    const descriptor = block(16, 0x08074b50); descriptor.view.setUint32(4, crc, true); descriptor.view.setUint32(8, size, true); descriptor.view.setUint32(12, size, true); await this.write(descriptor.bytes);
    this.files.push({ name, encoded, size, crc, start }); return { size, error };
  }
  async text(name, text, options) { return this.add(name, new Blob([text]).stream(), options); }
  async finish() {
    const start = this.offset;
    for (const file of this.files) {
      const central = block(46, 0x02014b50), v = central.view;
      v.setUint16(4, 20, true); v.setUint16(6, 20, true); v.setUint16(8, 0x0808, true); v.setUint16(14, 0x21, true); v.setUint32(16, file.crc, true); v.setUint32(20, file.size, true); v.setUint32(24, file.size, true); v.setUint16(28, file.encoded.length, true); v.setUint32(42, file.start, true);
      await this.write(central.bytes); await this.write(file.encoded);
    }
    const length = this.offset - start, end = block(22, 0x06054b50);
    end.view.setUint16(8, this.files.length, true); end.view.setUint16(10, this.files.length, true); end.view.setUint32(12, length, true); end.view.setUint32(16, start, true);
    await this.write(end.bytes); await this.sink.close(); this.closed = true; return this.offset;
  }
  async abort() { if (!this.closed) { this.closed = true; await this.sink.abort().catch(() => {}); } }
}

const decoder = new TextDecoder('utf-8', { fatal: true });

function safeZipEntryName(name) {
  if (!name || name.length > 512 || name.startsWith('/') || name.includes('\\') || name.includes('\0')) {
    throw new Error('안전하지 않은 ZIP 내부 경로가 포함되어 있습니다.');
  }
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error('안전하지 않은 ZIP 내부 경로가 포함되어 있습니다.');
  }
  return name;
}

/**
 * Reads a ZIP32 STORE archive (as produced by ZipWriter) lazily from a Blob,
 * File, ArrayBuffer, or Uint8Array without loading the entire archive into RAM.
 * Verifies entry paths and CRC-32 checksums on read.
 *
 * @param {Blob | Uint8Array | ArrayBuffer} source
 * @returns {Promise<Array<{ name: string, size: number, crc: number, readBytes: () => Promise<Uint8Array>, readText: () => Promise<string> }>>}
 */
export async function readZipStore(source) {
  const blob = source instanceof Blob
    ? source
    : new Blob([source instanceof Uint8Array ? source : new Uint8Array(source)]);
  const totalSize = blob.size;
  if (totalSize < 22) throw new Error('올바른 ZIP 파일이 아닙니다.');

  const tailSize = Math.min(totalSize, 65557);
  const tailBuf = new Uint8Array(await blob.slice(totalSize - tailSize, totalSize).arrayBuffer());
  const tailView = new DataView(tailBuf.buffer, tailBuf.byteOffset, tailBuf.byteLength);

  let eocdPos = -1;
  for (let pos = tailBuf.length - 22; pos >= 0; pos--) {
    if (tailView.getUint32(pos, true) === 0x06054b50) {
      const commentLen = tailView.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === tailBuf.length) {
        eocdPos = pos;
        break;
      }
    }
  }
  if (eocdPos < 0) throw new Error('ZIP 중앙 디렉터리 끝(EOCD)을 찾지 못했습니다.');

  const entryCount = tailView.getUint16(eocdPos + 10, true);
  const cdSize = tailView.getUint32(eocdPos + 12, true);
  const cdOffset = tailView.getUint32(eocdPos + 16, true);
  if (entryCount > 4096 || cdOffset + cdSize > totalSize) {
    throw new Error('ZIP 구조 또는 항목 수 상한이 올바르지 않습니다.');
  }

  const cdBuf = new Uint8Array(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const cdView = new DataView(cdBuf.buffer, cdBuf.byteOffset, cdBuf.byteLength);
  const entries = [];
  const seen = new Set();
  let cursor = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdBuf.length || cdView.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('ZIP 중앙 디렉터리 헤더가 손상되었습니다.');
    }
    const method = cdView.getUint16(cursor + 10, true);
    if (method !== 0) {
      throw new Error('URL 서랍 종합 백업 ZIP 형식(무압축 STORE)만 지원합니다.');
    }
    const crc = cdView.getUint32(cursor + 16, true);
    const compSize = cdView.getUint32(cursor + 20, true);
    const uncompSize = cdView.getUint32(cursor + 24, true);
    const nameLen = cdView.getUint16(cursor + 28, true);
    const extraLen = cdView.getUint16(cursor + 30, true);
    const commentLen = cdView.getUint16(cursor + 32, true);
    const localOffset = cdView.getUint32(cursor + 42, true);
    if (compSize !== uncompSize) throw new Error('ZIP 항목 크기 정보가 일치하지 않습니다.');
    if (cursor + 46 + nameLen + extraLen + commentLen > cdBuf.length) {
      throw new Error('ZIP 중앙 디렉터리 길이가 손상되었습니다.');
    }
    const name = safeZipEntryName(decoder.decode(cdBuf.subarray(cursor + 46, cursor + 46 + nameLen)));
    if (seen.has(name)) throw new Error(`중복된 ZIP 항목이 있습니다: ${name}`);
    seen.add(name);

    const localHeaderBuf = new Uint8Array(await blob.slice(localOffset, localOffset + 30).arrayBuffer());
    if (localHeaderBuf.length < 30) throw new Error('ZIP 로컬 헤더가 손상되었습니다.');
    const localView = new DataView(localHeaderBuf.buffer, localHeaderBuf.byteOffset, localHeaderBuf.byteLength);
    if (localView.getUint32(0, true) !== 0x04034b50) {
      throw new Error('ZIP 로컬 파일 시그니처가 올바르지 않습니다.');
    }
    const localNameLen = localView.getUint16(26, true);
    const localExtraLen = localView.getUint16(28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + uncompSize;
    if (dataEnd > totalSize) throw new Error('ZIP 항목 데이터가 파일 범위를 벗어났습니다.');

    const readBytes = async () => {
      const data = new Uint8Array(await blob.slice(dataStart, dataEnd).arrayBuffer());
      if (data.byteLength !== uncompSize || crc32(data) !== crc) {
        throw new Error(`ZIP 항목 무결성(CRC-32) 검증에 실패했습니다: ${name}`);
      }
      return data;
    };
    entries.push({
      name,
      size: uncompSize,
      crc,
      readBytes,
      readText: async () => decoder.decode(await readBytes()),
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}
