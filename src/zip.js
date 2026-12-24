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
