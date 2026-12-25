import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildListingIndex, queryPrepared } from '../src/listing.js';
import { backfillListings, queryCatalog, transaction } from '../src/database.js';
import { ancestorIds, folderWindow, visibleFolderRows } from '../src/folder-window.js';
import { catalogCacheKey, createPageCache } from '../src/page-cache.js';
import { restoreMany } from '../src/protect-store.js';
import { installFakeIndexedDB } from './fake-indexeddb.js';
import { legacyCatalog } from './legacy-catalog.js';

installFakeIndexedDB();

function link(id, extra = {}) {
  return {
    id, type: 'link', title: `링크 ${id}`, url: `https://example.com/${id}`, key: `https://example.com/${id}`,
    note: `${id} 메모`, tags: ['태그'], folderId: 'parent', updatedAt: extra.updatedAt, createdAt: extra.updatedAt,
    favorite: false, archived: false, rev: 1, deletedAt: null, ...extra,
  };
}

function samePage(actual, expected) {
  const normalize = value => {
    const copy = structuredClone(value);
    copy.rows = copy.rows.map(row => ({ ...row, folderId: row.folderId || '' }));
    if (copy.bookmarkSummary) copy.bookmarkSummary.folderCounts.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return copy;
  };
  assert.deepEqual(normalize(actual), normalize(expected));
}

test('준비된 목록 조회는 기존 전체 검사와 같은 페이지를 반환한다', () => {
  const folders = [
    { id: 'parent', type: 'folder', title: '상위', parentId: '', updatedAt: 1 },
    { id: 'child', type: 'folder', title: '하위', parentId: 'parent', updatedAt: 2 },
  ];
  const records = [
    ...folders,
    link('inbox', { updatedAt: 10, note: '받은 메모는 충분히 깁니다' }),
    link('star', { updatedAt: 20, favorite: true }),
    link('both', { updatedAt: 30, favorite: true, archived: true, note: '겹치는 메모' }),
    link('book', { updatedAt: 40, bookmarkPlacement: true, source: '북마크', folderId: 'child', sourcePath: '상위/하위' }),
    link('gone', { updatedAt: 50, deletedAt: 50, folderId: '' }),
    { id: 'group-a', type: 'group', title: '가 묶음', folderId: 'parent', updatedAt: 60, createdAt: 60, rev: 1, deletedAt: null, collectionOrder: 1, tabs: [{ url: 'https://example.com/tab-a', title: '탭 A', note: '' }] },
    { id: 'group-b', type: 'group', title: '나 묶음', folderId: '', updatedAt: 70, createdAt: 70, rev: 1, deletedAt: null, collectionOrder: 0, tabs: [{ url: 'https://example.com/hidden-tab', title: '숨은 탭', note: '묶음메모' }] },
  ];
  const index = buildListingIndex(records);
  const bookmark = { folders, recentImport: { at: 40 } };
  for (const options of [
    { view: 'inbox', page: 0 },
    { view: 'favorites', page: 0 },
    { view: 'archive', page: 0 },
    { view: 'groups', page: 0 },
    { view: 'groups', page: 0, q: 'hidden-tab' },
    { view: 'inbox', page: 0, q: '받은' },
    { view: 'trash', page: 0 },
    { view: 'saved-bookmarks', page: 0, folderId: 'parent' },
    { view: 'inbox', page: 0, folderId: 'parent' },
  ]) {
    samePage(queryPrepared(index, options, bookmark), legacyCatalog(records, options, bookmark));
  }
  assert.equal(queryPrepared(index, { view: 'groups', page: 0 }).rows[0].tabs, undefined);
  assert.equal(queryPrepared(index, { view: 'groups', page: 0 }).rows[0].tabCount, 1);
  assert.equal(queryPrepared(index, { view: 'favorites' }).count, 2);
  assert.equal(queryPrepared(index, { view: 'inbox' }).rows.some(row => row.id === 'both'), false);
});

test('목록 창은 저장 인덱스에서 한 페이지만 읽고 탭 배열을 포함하지 않는다', async () => {
  const records = [];
  for (let i = 0; i < 100; i++) records.push(link(`n${String(i).padStart(2, '0')}`, { updatedAt: 1000 + i, folderId: i % 2 ? 'parent' : '' }));
  records.push({ id: 'fat-group', type: 'group', title: '큰 묶음', folderId: '', updatedAt: 2000, createdAt: 2000, rev: 1, deletedAt: null, collectionOrder: 0, tabs: Array.from({ length: 5 }, (_, index) => ({ url: `https://example.com/g/${index}`, title: `탭 ${index}` })) });
  await transaction('readwrite', db => db.addAll(records));
  const index = buildListingIndex(records);
  const stored = await queryCatalog({ view: 'inbox', page: 1 });
  samePage(stored, queryPrepared(index, { view: 'inbox', page: 1 }));
  samePage(stored, legacyCatalog(records, { view: 'inbox', page: 1 }));
  assert.equal(stored.count, 100);
  assert.equal(stored.rows.length, 50);
  assert.equal(stored.rows.some(row => Object.hasOwn(row, 'tabs')), false);
  const groups = await queryCatalog({ view: 'groups', page: 0, q: 'example.com/g/4' });
  assert.equal(groups.rows[0].id, 'fat-group');
  assert.equal(groups.rows[0].tabs, undefined);
  assert.equal(groups.count, 1);
  await transaction('readwrite', async db => {
    await db.deleteDerived('n00');
    await db.setMeta('listingsReady', false);
  });
  const rebuilt = await backfillListings();
  assert.equal(rebuilt.skipped, false);
  assert.equal(rebuilt.count >= 100, true);
  const again = await backfillListings();
  assert.equal(again.skipped, true);
  const restored = await queryCatalog({ view: 'inbox', page: 0, q: 'n00' });
  assert.equal(restored.rows.some(row => row.id === 'n00'), true);
  const cancelled = await queryCatalog({ view: 'inbox', page: 0 }, () => false);
  assert.equal(cancelled.aborted, true);
});

test('폴더 창은 화면에 보이는 행만 고르고 접힌 가지는 숨긴다', () => {
  const folders = Array.from({ length: 30 }, (_, index) => ({
    id: `f${index}`, type: 'folder', title: `폴더 ${index}`, parentId: index ? 'f0' : '', updatedAt: index,
  }));
  assert.deepEqual(ancestorIds(folders, 'f3'), ['f0']);
  const collapsed = visibleFolderRows(folders, new Set());
  assert.equal(collapsed.length, 1);
  const open = visibleFolderRows(folders, new Set(['f0']));
  const view = folderWindow(open, 34 * 4, 34 * 5);
  assert.equal(view.total, 30);
  assert.ok(view.items.length < view.total);
  assert.equal(view.items.length, view.end - view.start);
  assert.equal(catalogCacheKey({ view: 'Inbox', q: ' AbC ', page: 2, folderId: 'f0' }), catalogCacheKey({ view: 'Inbox', q: 'abc', page: 2, folderId: 'f0' }));
  const cache = createPageCache(2);
  cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), 2);
});

test('all-links 검색·카테고리 교차 페이지 필터·삭제 폴더 링크 복원이 정상 동작한다', async () => {
  await transaction('readwrite', async db => {
    await db.put({ id: 'cat-folder', type: 'folder', title: '개발폴더', parentId: '', updatedAt: 3000 });
    await db.put({ id: 'dead-folder', type: 'folder', title: '삭제폴더', parentId: '', updatedAt: 3001, deletedAt: 3001 });
    await db.put(link('cat-dev-1', { updatedAt: 3100, title: '알고리즘 노트', category: '개발', folderId: 'cat-folder' }));
    await db.put(link('cat-none-1', { updatedAt: 3101, title: '알고리즘 미분류', category: '', folderId: 'cat-folder' }));
    await db.put(link('trashed-ghost', { updatedAt: 3102, title: '복원대상', folderId: 'dead-folder', deletedAt: 3102 }));
  });

  // 1. all-links 검색이 terms.index('viewUpdated')로 오류 없이 동작해야 함
  const searchRes = await queryCatalog({ view: 'all-links', page: 0, q: '알고리즘' });
  assert.equal(searchRes.count, 2);
  assert.deepEqual(searchRes.rows.map(r => r.id).sort(), ['cat-dev-1', 'cat-none-1']);

  // 2. 카테고리 필터 및 미분류(__none__) 필터 + 캐시 키 구분
  const devOnly = await queryCatalog({ view: 'all-links', page: 0, q: '알고리즘', category: '개발' });
  assert.equal(devOnly.count, 1);
  assert.equal(devOnly.rows[0].id, 'cat-dev-1');
  const uncategorized = await queryCatalog({ view: 'all-links', page: 0, q: '알고리즘', category: '__none__' });
  assert.equal(uncategorized.count, 1);
  assert.equal(uncategorized.rows[0].id, 'cat-none-1');
  assert.notEqual(
    catalogCacheKey({ view: 'all-links', page: 0, q: '', folderId: '', category: '개발' }),
    catalogCacheKey({ view: 'all-links', page: 0, q: '', folderId: '', category: '' }),
  );

  // 3. 삭제된(휴지통) 폴더에 속했던 링크를 복원하면 유령 폴더 ID를 비우고 미분류로 복원
  await restoreMany([{ id: 'trashed-ghost', rev: 1 }]);
  const restoredLink = await transaction('readonly', db => db.get('trashed-ghost'));
  assert.equal(restoredLink.deletedAt, null);
  assert.equal(restoredLink.folderId, '');
});
