import test from 'node:test';
import assert from 'node:assert/strict';
import { safeArchivePath, DirectoryWriter } from '../src/directory-writer.js';
import { crc32 } from '../src/zip.js';

function directory() {
  const files = new Map(), entries = new Set();
  const root = { files, entries, async removeEntry(path) { entries.delete(path); }, async getDirectoryHandle() { return root; }, async getFileHandle(path, { create } = {}) {
    if (!entries.has(path) && !create) throw new DOMException('missing', 'NotFoundError');
    entries.add(path);
    return { async createWritable() {
      const chunks = []; const state = { aborted:false, closed:false }; files.set(path,state);
      return { async write(chunk) { chunks.push(chunk.slice()); }, async close() { state.closed=true; state.data=Buffer.concat(chunks); }, async abort() { state.aborted=true; } };
    } };
  } }; return root;
}
test('로컬 아카이브 파일 경로는 폴더 탈출·절대 경로·역슬래시·URL을 거부한다', () => {
  assert.deepEqual(safeArchivePath('assets/0001.png'), ['assets','0001.png']);
  for (const path of ['../src/file','assets/../file','/root/file','C:/file','assets\\file','https://example.com/file','assets//file','./file']) assert.throws(() => safeArchivePath(path));
});
test('폴더 writer는 청크를 바로 기록하고 CRC와 크기를 반환한다', async () => {
  const root = directory(), writer = new DirectoryWriter(root), result = await writer.add('assets/1.bin', new Blob(['test data']).stream());
  assert.equal(result.size, 9); assert.equal(result.crc32, crc32(new TextEncoder().encode('test data')));
  assert.equal(root.files.get('1.bin').closed, true); assert.equal(await writer.finish(), 9);
  await assert.rejects(writer.text('after.txt','later'));
});
test('폴더 writer는 용량 초과 파일을 확정하지 않고 기록을 중단한다', async () => {
  const root = directory(), writer = new DirectoryWriter(root);
  await assert.rejects(writer.add('large.bin',new Blob(['123456']).stream(),{limit:3}),/상한/);
  assert.equal(root.files.get('large.bin').aborted,true); assert.equal(root.files.get('large.bin').closed,false);
  assert.equal(root.entries.has('large.bin'), false);
  assert.equal(writer.offset, 0);
});
test('동시에 저장할 때도 아카이브 전체 용량 상한을 공유한다', async () => {
  const root = directory(), writer = new DirectoryWriter(root, 10);
  const results = await Promise.allSettled(['first.bin', 'second.bin'].map(name => writer.text(name, '123456')));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /아카이브 총/);
  assert.equal(writer.pendingBytes, 0);
  assert.equal(await writer.finish(), 6);
});
test('취소와 디스크 쓰기 실패에서 거짓 완료를 만들지 않는다', async () => {
  const root = directory(), controller = new AbortController(); controller.abort();
  await assert.rejects(new DirectoryWriter(root).add('cancel.bin',new Blob(['data']).stream(),{signal:controller.signal}),{name:'AbortError'});
  assert.equal(root.files.size,0);
  const disk = { async getFileHandle(name, { create } = {}) { if (!create) throw new DOMException('missing', 'NotFoundError'); return { async createWritable() { return { async write() { throw new Error('disk full'); }, async abort() {} }; } }; } };
  await assert.rejects(new DirectoryWriter(disk).text('file.txt','data'),{name:'ArchiveWriteError'});
});
test('응답을 기다리는 스트림도 취소 즉시 중단하고 기존 파일은 보존한다', { timeout: 3000 }, async () => {
  const root = directory();
  await new DirectoryWriter(root).text('previous.txt', 'before');
  await assert.rejects(new DirectoryWriter(root).text('previous.txt', 'after'), /이미 저장된/);
  assert.equal(root.files.get('previous.txt').data.toString(), 'before');
  let startReading;
  const started = new Promise(resolve => { startReading = resolve; });
  const controller = new AbortController();
  const stream = new ReadableStream({ pull() { startReading(); } }, { highWaterMark: 0 });
  const writing = new DirectoryWriter(root).add('pending.bin', stream, { signal: controller.signal });
  await started;
  controller.abort();
  await assert.rejects(writing, { name: 'AbortError' });
  assert.equal(root.entries.has('pending.bin'), false);
});
