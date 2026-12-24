import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from './fake-indexeddb.js';

installFakeIndexedDB();
globalThis.__URL_DRAWER_TEST_DB = 'url-drawer-test-protect';

import { LIMITS } from '../src/core.js';
import { appendVersionList, changedRecords, generationSummary, openBackup, planLibraryImport, redactSecrets, roomForImport, sealBackup } from '../src/data-protect.js';
import { databaseName, read, transaction } from '../src/database.js';
import { mergeFolders } from '../src/folder-merge.js';
import { applyLibraryPlan, restoreMany, trashMany, undoLastProtect } from '../src/protect-store.js';

const link = (id, url, title, updatedAt, extra = {}) => ({
  id, type: 'link', url, key: url, title, note: '', tags: [], folderId: '', source: '직접 입력', sourcePath: '',
  createdAt: 1, updatedAt, deletedAt: null, rev: 1, archived: false, favorite: false, ...extra,
});

test('백업에서 비밀번호 필드를 빼고 무결성이 깨지면 거절한다', async () => {
  const sealed = await sealBackup([link('a', 'https://example.com/a', '에이', 2, { password: 'secret', note: '메모' })]);
  assert.equal(sealed.records[0].password, undefined);
  assert.equal(sealed.records[0].note, '메모');
  assert.equal(JSON.stringify(sealed).includes('secret'), false);
  const opened = await openBackup(JSON.stringify(sealed));
  assert.equal(opened.legacy, false);
  assert.equal(opened.records[0].title, '에이');
  const broken = { ...sealed, integrity: '0'.repeat(64) };
  await assert.rejects(openBackup(JSON.stringify(broken)), /무결성/);
  await assert.rejects(openBackup('{'), /손상된 백업/);
  await assert.rejects(openBackup(JSON.stringify({ app: 'url-drawer', schemaVersion: 2, kind: 'computer-transfer', records: [] })), /다른 컴퓨터/);
  const legacy = await openBackup(JSON.stringify({ app: 'url-drawer', schemaVersion: 1, records: [link('a', 'https://example.com/a', '에이', 2)] }));
  assert.equal(legacy.legacy, true);
});

test('증분 백업은 바뀐 항목만 담고 없는 항목은 지우지 않는 계획으로 가져온다', async () => {
  const older = [link('a', 'https://example.com/a', '이전', 1), link('b', 'https://example.com/b', '유지', 1)];
  const summary = await generationSummary(older);
  const newer = [link('a', 'https://example.com/a', '이후', 3), link('c', 'https://example.com/c', '추가', 3)];
  const diff = await changedRecords(summary, newer);
  assert.deepEqual(diff.changed.map(record => record.id), ['a', 'c']);
  assert.deepEqual(diff.removedIds, ['b']);
  const file = await sealBackup(diff.changed, { kind: 'incremental', baseIntegrity: 'abc', removedIds: diff.removedIds });
  const opened = await openBackup(JSON.stringify(file));
  const plan = planLibraryImport(older, opened.records, { mode: 'merge', duplicates: 'skip' });
  assert.equal(plan.added.some(record => record.id === 'b'), false);
  assert.equal(plan.updates.some(update => update.before.id === 'b'), false);
  assert.equal(opened.removedIds.includes('b'), true);
});

test('가져오기는 더 최근인 로컬 항목과 파일에 없는 자료를 유지한다', () => {
  const local = [link('local', 'https://example.com/a', '로컬', 5), link('only-here', 'https://example.com/keep', '유지', 1)];
  const incoming = [link('file', 'https://example.com/a', '파일', 2), link('fresh', 'https://example.com/new', '새 주소', 2)];
  const skipped = planLibraryImport(local, incoming, { duplicates: 'newer' });
  assert.equal(skipped.updates.length, 0);
  assert.equal(skipped.added.map(record => record.id).includes('only-here'), false);
  assert.equal(skipped.added.some(record => record.url === 'https://example.com/new'), true);
  const updated = planLibraryImport(local, [link('file', 'https://example.com/a', '더 최근 파일', 9)], { duplicates: 'newer' });
  assert.equal(updated.updates.length, 1);
  assert.equal(updated.updates[0].before.id, 'local');
  assert.equal(updated.added.length, 0);
  const olderFile = planLibraryImport([link('same', 'https://example.com/a', '로컬', 8, { note: '남김' })], [link('same', 'https://example.com/a', '파일', 4, { note: '덮어쓰기' })], { mode: 'update' });
  assert.equal(olderFile.updates.length, 0);
  assert.equal(olderFile.added.length, 0);
  assert.throws(() => roomForImport(LIMITS.data, 1), /그대로 두었습니다/);
});

test('버전 목록은 백업 파일을 지우지 않고 이름만 누적한다', () => {
  const list = appendVersionList([{ name: 'old.json' }], { name: 'new.json', bytes: 1, at: 2, kind: 'full', integrity: 'aa' });
  assert.equal(list[0].name, 'old.json');
  assert.equal(list[1].name, 'new.json');
});

test('별도 테스트 DB에서 합치기·휴지통·가져오기 실패 뒤에도 원래 자료가 남는다', async () => {
  assert.equal(databaseName(), 'url-drawer-test-protect');
  const now = 10;
  const url = 'https://example.com/merge';
  await transaction('readwrite', async db => {
    await db.put({ id: 'keep', type: 'folder', title: '남길 폴더', updatedAt: now });
    await db.put({ id: 'move', type: 'folder', title: '옮길 폴더', updatedAt: now });
    await db.put(link('older', url, '직접 저장', 1, { folderId: 'keep' }));
    await db.put(link('newer', url, '나중 저장', 5, { folderId: 'move' }));
    await db.put({ id: 'solo', type: 'link', ...link('solo', 'https://example.com/solo', '혼자', 1) });
  });
  await mergeFolders({ targetId: 'keep', items: [{ id: 'keep', updatedAt: now }, { id: 'move', updatedAt: now }] });
  assert.equal(await read('move'), undefined);
  assert.equal((await read('newer')).deletedAt != null, true);
  await undoLastProtect();
  assert.equal((await read('move')).title, '옮길 폴더');
  assert.equal((await read('newer')).folderId, 'move');
  assert.equal((await read('newer')).deletedAt, null);
  assert.equal((await read('older')).folderId, 'keep');

  await mergeFolders({ targetId: 'keep', items: [{ id: 'keep', updatedAt: (await read('keep')).updatedAt }, { id: 'move', updatedAt: (await read('move')).updatedAt }] });
  const edited = await read('older');
  await transaction('readwrite', db => db.put({ ...edited, title: '합친 뒤 수정', rev: edited.rev + 1, updatedAt: edited.updatedAt + 5 }));
  await assert.rejects(undoLastProtect(), /덮어쓰지 않았습니다/);
  assert.equal((await read('older')).title, '합친 뒤 수정');
  assert.equal(await read('move'), undefined);
  assert.equal((await read('solo')).title, '혼자');

  await trashMany([{ id: 'solo', rev: (await read('solo')).rev }]);
  assert.equal((await read('solo')).deletedAt != null, true);
  await undoLastProtect();
  assert.equal((await read('solo')).deletedAt, null);
  await trashMany([{ id: 'solo', rev: (await read('solo')).rev }]);
  await restoreMany([{ id: 'solo', rev: (await read('solo')).rev }]);
  assert.equal((await read('solo')).deletedAt, null);

  const current = await read('solo');
  const incoming = link(current.id, current.url, '가져온 제목', current.updatedAt + 10, { rev: 1, note: '갱신' });
  const plan = planLibraryImport(await transaction('readonly', db => db.all()), [incoming], { mode: 'update' });
  const used = await transaction('readonly', db => db.meta('bytes', 0));
  const applied = await applyLibraryPlan(plan, used);
  assert.equal(applied.updated, 1);
  assert.equal((await read('solo')).title, '가져온 제목');
  await undoLastProtect();
  assert.equal((await read('solo')).title, '혼자');

  await assert.rejects(applyLibraryPlan({ added: [link('blocked', 'https://example.com/blocked', '막힘', 1)], updates: [], skipped: 0, delta: LIMITS.data, total: 1 }, used), /그대로 두었습니다/);
  assert.equal(await read('blocked'), undefined);
  assert.equal((await read('solo')).title, '혼자');
  await assert.rejects(transaction('readwrite', db => db.put({ id: 'huge', type: 'link', updatedAt: 1, blob: 'x'.repeat(LIMITS.data) })), /24MB/);
  assert.equal(await read('huge'), undefined);
  assert.equal(redactSecrets({ title: '제목', password: 'nope' }).password, undefined);
});
