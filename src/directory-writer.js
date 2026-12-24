import { crc32 } from './zip.js';

function writeFailure(cause) {
  const error = new Error(`파일 기록 실패: ${cause.message}`, { cause });
  error.name = 'ArchiveWriteError';
  return error;
}

export function safeArchivePath(path) {
  if (typeof path !== 'string' || path.length > 180 || !/^[\w./-]+$/.test(path) || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('안전한 파일 경로가 아닙니다.');
  return path.split('/');
}
export async function archiveFile(directory, path, create = false) {
  const parts = safeArchivePath(path); let parent = directory;
  for (const name of parts.slice(0, -1)) parent = await parent.getDirectoryHandle(name, { create });
  return parent.getFileHandle(parts.at(-1), { create });
}
export class DirectoryWriter {
  constructor(directory, maxBytes = 2 * 1024 ** 3) {
    this.directory = directory;
    this.maxBytes = maxBytes;
    this.offset = 0;
    this.pendingBytes = 0;
    this.paths = new Set();
    this.folders = new Map([['', directory]]);
    this.closed = false;
  }
  async parentFolder(parts) {
    let parent = this.directory, key = '';
    for (const name of parts) {
      key += `${name}/`;
      if (!this.folders.has(key)) this.folders.set(key, parent.getDirectoryHandle(name, { create: true }));
      parent = await this.folders.get(key);
    }
    return parent;
  }
  async add(path, stream, { limit = this.maxBytes, signal, onChunk } = {}) {
    const parts = safeArchivePath(path);
    if (this.closed || this.paths.has(path) || this.paths.size >= 2100) throw new Error('파일 경로나 개수 제한을 확인하세요.');
    this.paths.add(path); signal?.throwIfAborted();
    const parent = await this.parentFolder(parts.slice(0, -1));
    const name = parts.at(-1);
    try { await parent.getFileHandle(name); throw new Error('파일 경로에 이미 저장된 파일이 있습니다.'); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
    const file = await parent.getFileHandle(name, { create: true });
    let writer, reader, size = 0, crc = 0;
    const cancelRead = () => { void reader.cancel(signal.reason).catch(() => {}); };
    try {
      try { writer = await file.createWritable(); } catch (error) { throw writeFailure(error); }
      reader = stream.getReader();
      signal?.addEventListener('abort', cancelRead, { once: true });
      for (;;) {
        signal?.throwIfAborted(); const chunk = await reader.read(); if (chunk.done) break;
        if (size + chunk.value.byteLength > limit) throw new Error('파일 크기 상한 초과');
        if (this.offset + this.pendingBytes + chunk.value.byteLength > this.maxBytes) throw new Error('아카이브 총 용량 상한에 도달했습니다.');
        size += chunk.value.byteLength;
        this.pendingBytes += chunk.value.byteLength;
        try { await writer.write(chunk.value); } catch (error) { throw writeFailure(error); }
        crc = crc32(chunk.value, crc); onChunk?.(size);
      }
      signal?.throwIfAborted();
      try { await writer.close(); } catch (error) { throw writeFailure(error); }
      this.offset += size;
      return { size, crc32: crc };
    } catch (error) {
      await writer?.abort().catch(() => {});
      await parent.removeEntry?.(name).catch(() => {});
      throw error;
    } finally {
      this.pendingBytes -= size;
      signal?.removeEventListener('abort', cancelRead);
      if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    }
  }
  text(path, text, options) { return this.add(path, new Blob([text]).stream(), options); }
  async finish() { this.closed = true; return this.offset; }
  async abort() { this.closed = true; }
}
