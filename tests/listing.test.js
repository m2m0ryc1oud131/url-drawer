import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildListingIndex, queryPrepared } from '../src/listing.js';
import { backfillListings, queryCatalog, transaction } from '../src/database.js';
import { ancestorIds, folderWindow, visibleFolderRows } from '../src/folder-window.js';
import { catalogCacheKey, createPageCache } from '../src/page-cache.js';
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
