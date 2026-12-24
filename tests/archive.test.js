import test from 'node:test';
import assert from 'node:assert/strict';
import { ZipWriter, crc32 } from '../src/zip.js';
import { archiveMemoBody, archiveMemoMarkdown, archiveName, hostPattern, linkedMediaKind } from '../src/archive.js';
import { decryptArchivePasswords, deriveArchiveKey, encryptArchivePasswords, passwordFileIds } from '../src/archive-vault.js';
import { cssReferences, rewriteCss, rewriteCssAsync } from '../src/archive-css.js';
const encode = value => new TextEncoder().encode(value);
test('CSS의 실제 주소와 @import만 찾고 내용 문자열과 주석은 유지한다', async () => {
  const css = '@import /* comment */ url("/extensionless") layer(base); .hero{background:image-set("one\\20 image.png" 1x,url(two.png) 2x);filter:url(filters.svg#mask);content:"url(fake)"} /* url(also-fake) */';
  const references = cssReferences(css);
  assert.deepEqual(references.map(({ raw, imported }) => [raw, imported]), [
    ['/extensionless', true], ['one image.png', false], ['two.png', false], ['filters.svg#mask', false]
  ]);
  const replace = value => '/local/' + value;
  const rewritten = rewriteCss(css, replace);
  assert.equal(await rewriteCssAsync(css, async value => replace(value)), rewritten);
  assert.match(rewritten, /layer\(base\)/);
  assert.match(rewritten, /"url\(fake\)"/);
  assert.match(rewritten, /url\(also-fake\)/);
  assert.match(rewritten, /filters\.svg#mask/);
});
test('연결 미디어 탐지는 쿼리·대문자를 처리하고 스트리밍·일반 문서는 제외한다', () => {
  assert.equal(linkedMediaKind('https://example.com/music.MP3?token=x#t=2'), 'audio');
  assert.equal(linkedMediaKind('https://example.com/movie.webm?file=a.mp3'), 'video');
  for (const url of ['https://example.com/list.m3u8', 'https://example.com/list.mpd', 'https://example.com/?file=a.mp3', 'file:///music.mp3', 'javascript:music.mp3', 'invalid']) assert.equal(linkedMediaKind(url), null);
});
function sink() {
  const chunks = []; return { chunks, closed: false, aborted: false, async write(c) { chunks.push(c.slice()); }, async close() { this.closed = true; }, async abort() { this.aborted = true; } };
}
test('ZIP CRC32는 표준 벡터와 여러 청크 누적 결과가 일치한다', () => {
  assert.equal(crc32(encode('123456789')), 0xcbf43926);
  assert.equal(crc32(encode('56789'), crc32(encode('1234'))), 0xcbf43926);
});
test('ZIP은 파일 경로·크기·중앙 디렉터리·데이터 검증값을 기록한다', async () => {
  const target = sink(), zip = new ZipWriter(target);
  const result = await zip.text('index.html', '<h1>offline</h1>');
  assert.equal(result.size, 16); await zip.finish(); assert.equal(target.closed, true);
  const data = Buffer.concat(target.chunks);
  assert.equal(data.readUInt32LE(0), 0x04034b50); assert.equal(data.readUInt32LE(data.length - 22), 0x06054b50);
  assert.equal(data.readUInt16LE(data.length - 12), 1); assert.ok(data.includes(Buffer.from('index.html')));
});
test('미디어는 청크마다 기록하며 단일 파일 상한 초과는 부분 저장으로 구분한다', async () => {
  const target = sink(), zip = new ZipWriter(target);
  const stream = new ReadableStream({ start(c) { c.enqueue(encode('1234')); c.enqueue(encode('5678')); c.close(); } });
  const result = await zip.add('assets/0001.mp4', stream, { limit: 6 });
  assert.equal(result.size, 4); assert.match(result.error, /상한/); await zip.finish();
});
test('디스크 쓰기 실패와 사용자 취소는 완료로 표시하지 않는다', async () => {
  const disk = sink(); disk.write = async () => { throw new Error('disk full'); };
  const zip = new ZipWriter(disk); await assert.rejects(zip.text('index.html', 'test'), { name: 'ArchiveWriteError' }); await zip.abort(); assert.equal(disk.aborted, true);
  const cancelled = new AbortController(); cancelled.abort();
  const second = new ZipWriter(sink()); await assert.rejects(second.add('x.txt', new Blob(['test']).stream(), { signal: cancelled.signal }), { name: 'AbortError' });
});
test('ZIP 파일명은 경로 탈출과 중복 파일 덮어쓰기를 허용하지 않는다', async () => {
  const zip = new ZipWriter(sink());
  for (const name of ['../src/x', '/root/file', 'assets/../file']) await assert.rejects(zip.text(name, 'test'));
  await zip.text('x.txt', 'test'); await assert.rejects(zip.text('x.txt', 'other'));
});
test('아카이브 파일명과 사이트 권한 범위를 안전하게 만든다', () => {
  assert.ok(!/[<>:"/\\|?*]/.test(archiveName('a/b:c<>')));
  assert.equal(hostPattern('https://example.com:8443/test?q=x'), 'https://example.com/*');
  const memo = archiveMemoMarkdown({ title: '자료', url: 'https://example.com/a', memo: '다음 할 일' });
  assert.match(memo, /^---\ntitle: "자료"\nsource: "https:\/\/example\.com\/a"\n---\n/);
  assert.match(memo, /\[오프라인 페이지\]\(\.\/index\.html\)/);
  assert.equal(archiveMemoBody(memo), '다음 할 일');
  assert.equal(archiveMemoBody('# 자료\r\n\r\n- 주소: https://example.com/a\r\n\r\n- [ ] 체크\r\n'), '- [ ] 체크');
  assert.equal(archiveMemoBody('## 직접 작성한 메모\n'), '## 직접 작성한 메모\n');
  assert.equal(memo.includes('비밀번호'), false);
  assert.throws(() => hostPattern('javascript:alert(1)'));
});
test('아카이브 금고는 비밀번호를 인증 암호화하고 임의 변경과 잘못된 마스터 비밀번호를 거부한다', async () => {
  const id = '01234567-0123-4123-8123-0123456789ab';
  const values = { [id]: [{id,name:'개인',secret:'개별 자료 비밀번호'},{id:'11234567-0123-4123-8123-0123456789ab',name:'업무',secret:'또 다른 비밀번호'}] };
  const credentials = await deriveArchiveKey('archive test passphrase', null);
  const file = await encryptArchivePasswords(credentials, values);
  assert.deepEqual(passwordFileIds(file), [id]);
  assert.equal(JSON.stringify(file).includes(values[id][0].secret), false);
  assert.notEqual((await encryptArchivePasswords(credentials, values)).iv, file.iv);
  assert.deepEqual(await decryptArchivePasswords(credentials,file), values);
  await assert.rejects(decryptArchivePasswords(credentials,{...file,ids:[]}), /일치하지 않거나/);
  const wrong = await deriveArchiveKey('an incorrect passphrase', file);
  await assert.rejects(decryptArchivePasswords(wrong,file), /일치하지 않거나/);
  await assert.rejects(encryptArchivePasswords(credentials,{[id]:[values[id][0],{...values[id][1],name:'개인'}]}), /같은 이름/);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = new TextEncoder().encode(JSON.stringify([file.app,1,file.iterations,file.salt,[id]]));
  const data = new TextEncoder().encode(JSON.stringify({[id]:'이전 비밀번호'}));
  const encrypted = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:header},credentials.key,data);
  const oldFile = {...file,version:1,iv:Buffer.from(iv).toString('base64'),ciphertext:Buffer.from(encrypted).toString('base64')};
  assert.deepEqual(await decryptArchivePasswords(credentials,oldFile),{[id]:[{id,name:'기본 비밀번호',secret:'이전 비밀번호'}]});
});

test('archive requests send credentials only to the original HTTPS origin', async () => {
  const { archiveRequestCredentials } = await import('../src/archive.js');
  const page = 'https://example.test/article';
  assert.equal(archiveRequestCredentials('https://example.test/image', page), 'include');
  assert.equal(archiveRequestCredentials('https://cdn.example.test/image', page), 'omit');
  assert.equal(archiveRequestCredentials('https://example.test:8443/image', page), 'omit');
  assert.equal(archiveRequestCredentials('http://example.test/image', 'http://example.test/page'), 'omit');
  assert.equal(archiveRequestCredentials('https://example.test/image', null), 'omit');
});
