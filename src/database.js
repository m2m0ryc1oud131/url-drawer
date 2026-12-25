import { bytes, LIMITS, compareSavedGroups, folderScope } from './core.js';
import { LISTING_VIEWS, PAGE_SIZE, publicListing, toListings } from './listing.js';

let connection;
const req = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  // Cancel the request error so a failed write does not surface as an uncaught
  // service-worker error. The transaction wrapper aborts and rolls the change back.
  request.onerror = event => { event.preventDefault(); reject(request.error); };
});
function checkStorage(used) {
  if (used > LIMITS.data) throw new Error('저장 공간 24MB 상한에 도달했습니다. 백업 후 오래된 항목을 정리하세요.');
}
function watchConnection(db) {
  db.onversionchange = () => { db.close(); connection = null; };
  db.onclose = () => { connection = null; };
}
export function databaseName() {
  const name = globalThis.__URL_DRAWER_TEST_DB;
  return typeof name === 'string' && name.startsWith('url-drawer-test-') ? name : 'url-drawer';
}
export async function openDB() {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName(), 3);
    let settled = false, blockedTimer;
    const fail = error => {
      if (settled) return;
      settled = true;
      clearTimeout(blockedTimer);
      connection = null;
      reject(error);
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.objectStoreNames.contains('records') ? request.transaction.objectStore('records') : db.createObjectStore('records', { keyPath: 'id' });
      if (!store.indexNames.contains('type')) store.createIndex('type', 'type');
      if (!store.indexNames.contains('updated')) store.createIndex('updated', 'updatedAt');
      if (!store.indexNames.contains('urlKey')) store.createIndex('urlKey', 'key');
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('listings')) {
        const listings = db.createObjectStore('listings', { keyPath: 'listKey' });
        listings.createIndex('view', 'view');
        listings.createIndex('viewUpdated', ['view', 'updatedAt']);
        listings.createIndex('place', ['view', 'folderId', 'updatedAt']);
      }
      if (!db.objectStoreNames.contains('terms')) {
        const terms = db.createObjectStore('terms', { keyPath: 'listKey' });
        terms.createIndex('viewUpdated', ['view', 'updatedAt']);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) { db.close(); return; }
      settled = true;
      clearTimeout(blockedTimer);
      watchConnection(db);
      resolve(db);
    };
    request.onerror = () => fail(request.error);
    // A blocked upgrade can still succeed once the other page closes. Rejecting
    // immediately drops that connection and the later success handler would leak it.
    request.onblocked = () => {
      if (!blockedTimer) blockedTimer = setTimeout(() => fail(new Error('다른 URL 서랍 화면을 닫고 다시 시도하세요.')), 10000);
    };
  });
  return connection;
}
function cursorEach(source, visitor) {
  return new Promise((resolve, reject) => {
    const cursor = source;
    cursor.onerror = event => { event.preventDefault(); reject(cursor.error); };
    cursor.onsuccess = () => {
      const item = cursor.result;
      if (!item) { resolve(); return; }
      Promise.resolve().then(() => visitor(item.value)).then(result => {
        if (result === false) resolve();
        else item.continue();
      }, reject);
    };
  });
}
function collectPage(source, skip, take, map, alive) {
  return new Promise((resolve, reject) => {
    let skipped = 0;
    const rows = [];
    source.onerror = event => { event.preventDefault(); reject(source.error); };
    source.onsuccess = () => {
      const cursor = source.result;
      if (!cursor || rows.length >= take || (alive && !alive())) { resolve(rows); return; }
      if (skipped < skip) {
        const jump = skip - skipped;
        skipped += jump;
        cursor.advance(jump);
        return;
      }
      rows.push(map(cursor.value));
      cursor.continue();
    };
  });
}
const viewRange = view => IDBKeyRange.bound([view, 0], [view, Number.MAX_SAFE_INTEGER]);
const placeRange = (view, folderId) => IDBKeyRange.bound([view, folderId, 0], [view, folderId, Number.MAX_SAFE_INTEGER]);
async function runTransaction(db, mode, callback) {
  const tx = db.transaction(['records', 'meta', 'listings', 'terms'], mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = event => { event.preventDefault(); reject(tx.error || new Error('저장을 완료하지 못했습니다.')); };
    tx.onabort = () => reject(tx.error || new Error('저장을 완료하지 못했습니다.'));
  });
  const records = tx.objectStore('records'), meta = tx.objectStore('meta'), listings = tx.objectStore('listings'), terms = tx.objectStore('terms');
  const deleteDerived = id => Promise.all(LISTING_VIEWS.flatMap(view => [req(listings.delete(`${id}:${view}`)), req(terms.delete(`${id}:${view}`))]));
  const syncListing = async record => {
    await deleteDerived(record.id);
    const packed = toListings(record);
    if (!packed.length) return;
    await Promise.all(packed.flatMap(item => [req(listings.put(item.listing)), req(terms.put(item.term))]));
  };
  let touched=false;
  const tracks = record => ['link','group','folder'].includes(record?.type);
  async function touchLibrary(){
    if(touched)return;
    touched=true;
    await req(meta.put({key:'syncTick',value:crypto.randomUUID()}));
  }
  const api = {
    clearDriveHistory: async () => {
      const keys=await req(meta.getAllKeys(IDBKeyRange.bound('drive:', 'drive;')));
      await Promise.all(keys.map(key=>req(meta.delete(key))));
    },
    get: id => req(records.get(id)),
    urlRecords: key => req(records.index('urlKey').getAll(key)),
    all: type => req(type ? records.index('type').getAll(type) : records.getAll()),
    meta: async (key, fallback = null) => (await req(meta.get(key)))?.value ?? fallback,
    metaEntry: key => req(meta.get(key)),
    setMeta: (key, value) => req(meta.put({ key, value })),
    count: type => req(records.index('type').count(type)),
    async put(record) {
      const old = await req(records.get(record.id));
      const used = (await api.meta('bytes', 0)) - (old ? bytes(old) : 0) + bytes(record);
      checkStorage(used);
      if(tracks(record))await touchLibrary();
      await req(records.put(record)); await syncListing(record); await api.setMeta('bytes', used); return record;
    },
    async addAll(newRecords) {
      if (!newRecords.length) return;
      if(newRecords.some(tracks))await touchLibrary();
      const used = (await api.meta('bytes', 0)) + newRecords.reduce((total, record) => total + bytes(record), 0);
      checkStorage(used);
      const writes = [api.setMeta('bytes', used)];
      for (const record of newRecords) {
        writes.push(req(records.add(record)));
        for (const item of toListings(record)) writes.push(req(listings.add(item.listing)), req(terms.add(item.term)));
      }
      await Promise.all(writes);
    },
    async remove(id) {
      const old = await req(records.get(id));
      if (!old) return;
      if(tracks(old)){
        await touchLibrary();
        if(await api.meta('drive:active'))await api.setMeta('drive:removed:'+id,true);
      }
      await req(records.delete(id)); await deleteDerived(id); await api.setMeta('bytes', Math.max(0, (await api.meta('bytes', 0)) - bytes(old)));
    },
    syncListing,
    deleteDerived,
    async fastPage(view, page, folderId, category, alive) {
      if (category) {
        const range = folderId ? placeRange(view, folderId) : viewRange(view);
        const index = folderId ? listings.index('place') : listings.index('viewUpdated');
        const rows = [];
        let count = 0;
        const start = page * PAGE_SIZE;
        await cursorEach(index.openCursor(range, 'prev'), row => {
          if (!alive()) return false;
          if (category === '__none__' ? row.category : row.category !== category) return;
          if (count >= start && rows.length < PAGE_SIZE) rows.push(publicListing(row));
          count++;
        });
        return alive() ? { rows, count, page } : { aborted: true };
      }
      const index = folderId ? listings.index('place') : listings.index('viewUpdated');
      const range = folderId ? placeRange(view, folderId) : viewRange(view);
      const count = await req(index.count(range));
      if (!alive()) return { aborted: true };
      const rows = await collectPage(index.openCursor(range, 'prev'), page * PAGE_SIZE, PAGE_SIZE, publicListing, alive);
      return { rows, count, page };
    },
    async groupPage(page, folderId) {
      let rows = await req(listings.index('view').getAll('groups'));
      if (folderId) rows = rows.filter(row => row.folderId === folderId);
      rows.sort(compareSavedGroups);
      return { rows: rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(publicListing), count: rows.length, page };
    },
    async searchPage(view, page, q, folderId, category, alive) {
      const range = viewRange(view);
      if (view === 'groups') {
        const matched = [];
        await cursorEach(terms.index('viewUpdated').openCursor(range), term => {
          if (!alive()) return false;
          if (folderId && term.folderId !== folderId) return;
          if (!term.text.includes(q)) return;
          matched.push(publicListing(term));
        });
        if (!alive()) return { aborted: true };
        matched.sort(compareSavedGroups);
        return { rows: matched.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE), count: matched.length, page };
      }
      const rows = [];
      let count = 0;
      const start = page * PAGE_SIZE;
      await cursorEach(terms.index('viewUpdated').openCursor(range, 'prev'), term => {
        if (!alive()) return false;
        if (folderId && term.folderId !== folderId) return;
        if (category && (category === '__none__' ? term.category : term.category !== category)) return;
        if (!term.text.includes(q)) return;
        if (count >= start && rows.length < PAGE_SIZE) rows.push(publicListing(term));
        count++;
      });
      return alive() ? { rows, count, page } : { aborted: true };
    },
    async bookmarkPage(options, page, q, category, alive) {
      const bookmarkFolders = (await api.all('folder')).filter(folder => !folder.deletedAt);
      const recentImport = await api.meta('recentBookmarkImport');
      const folderId = options.folderId || '';
      const folderIds = folderId ? folderScope(bookmarkFolders, folderId) : null;
      const all = await req(listings.index('view').getAll('saved-bookmarks'));
      const folderCounts = new Map();
      let latestBookmark = null;
      for (const row of all) {
        if (!row.folderId) continue;
        folderCounts.set(row.folderId, (folderCounts.get(row.folderId) || 0) + 1);
        if (!latestBookmark || row.createdAt > latestBookmark.at) latestBookmark = { folderId: row.folderId, at: row.createdAt };
      }
      const matched = [];
      const urls = new Set();
      const accept = row => {
        if (folderIds ? !folderIds.has(row.folderId) : folderId && row.folderId !== folderId) return false;
        if (category && (category === '__none__' ? row.category : row.category !== category)) return false;
        if (q && !row.text.includes(q)) return false;
        return true;
      };
      if (q) {
        await cursorEach(terms.index('viewUpdated').openCursor(viewRange('saved-bookmarks'), 'prev'), term => {
          if (!alive()) return false;
          if (!accept(term)) return;
          urls.add(term.key);
          matched.push(term);
        });
      } else {
        const rows = (folderId || category) ? all.filter(accept) : all;
        rows.sort((a, b) => b.updatedAt - a.updatedAt || String(a.id).localeCompare(String(b.id)));
        for (const row of rows) { urls.add(row.key); matched.push(row); }
      }
      if (!alive()) return { aborted: true };
      return {
        rows: matched.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(publicListing),
        count: matched.length, page,
        bookmarkSummary: { total: all.length, folders: bookmarkFolders, folderCounts: [...folderCounts], unique: urls.size, recentImport, latestBookmark },
      };
    },
    async allLinksPage(options, page, q, category, alive) {
      const folders = (await api.all('folder')).filter(folder => !folder.deletedAt);
      const folderId = options.folderId || '';
      const folderIds = folderId ? folderScope(folders, folderId) : null;
      const source = q
        ? await req(terms.index('viewUpdated').getAll(viewRange('all-links')))
        : await req(listings.index('view').getAll('all-links'));
      if (!alive()) return { aborted: true };
      const matched = [];
      for (const row of source) {
        if (folderIds ? !folderIds.has(row.folderId) : folderId && row.folderId !== folderId) continue;
        if (category && (category === '__none__' ? row.category : row.category !== category)) continue;
        if (q && !row.text.includes(q)) continue;
        matched.push(row);
      }
      matched.sort((a, b) => b.updatedAt - a.updatedAt || String(a.id).localeCompare(String(b.id)));
      return {
        rows: matched.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(publicListing),
        count: matched.length,
        page,
      };
    },
    async catalog(options = {}, alive = () => true) {
      const page = Math.max(0, Number(options.page) || 0);
      const view = options.view || 'inbox';
      const q = String(options.q || '').trim().toLocaleLowerCase();
      const folderId = options.folderId || '';
      const category = typeof options.category === 'string' ? options.category : '';
      if (!alive()) return { aborted: true };
      if (view === 'saved-bookmarks') return api.bookmarkPage(options, page, q, category, alive);
      if (view === 'all-links') return api.allLinksPage(options, page, q, category, alive);
      if (q) return api.searchPage(view, page, q, folderId, category, alive);
      if (view === 'groups') return api.groupPage(page, folderId);
      return api.fastPage(view, page, folderId, category, alive);
    },
    scan(visitor, type) {
      return cursorEach(type ? records.index('type').openCursor(type) : records.index('updated').openCursor(null, 'prev'), visitor);
    },
    forEach(visitor) {
      return cursorEach(records.openCursor(), visitor);
    }
  };
  try { const result = await callback(api); await done; return result; }
  catch (error) { try { tx.abort(); } catch { /* already aborted */ } await done.catch(() => {}); throw error; }
}
export async function transaction(mode, callback) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = await openDB();
    try { return await runTransaction(db, mode, callback); }
    catch (error) {
      // A suspended worker or a closed connection fails before any write commits.
      if (attempt === 0 && error?.name === 'InvalidStateError') { connection = null; continue; }
      throw error;
    }
  }
}
export async function repairByteCount() {
  const existing = await transaction('readonly', db => db.metaEntry('bytes'));
  if (existing) return { repaired: false, used: existing.value };
  return transaction('readwrite', async db => {
    const entry = await db.metaEntry('bytes');
    if (entry) return { repaired: false, used: entry.value };
    let used = 0;
    await db.forEach(record => { used += bytes(record); });
    await db.setMeta('bytes', used);
    return { repaired: true, used };
  });
}
export async function backfillListings() {
  const ready = await transaction('readonly', async db => Boolean(await db.meta('listingsReady', false)) && (await db.meta('listingsVersion', 0)) >= 2);
  if (ready) return { skipped: true };
  return transaction('readwrite', async db => {
    if (Boolean(await db.meta('listingsReady', false)) && (await db.meta('listingsVersion', 0)) >= 2) return { skipped: true };
    let count = 0;
    await db.forEach(async record => {
      await db.syncListing(record);
      if (record.type === 'link' || record.type === 'group') count++;
    });
    await db.setMeta('listingsReady', true);
    await db.setMeta('listingsVersion', 2);
    return { skipped: false, count };
  });
}
export const queryCatalog = (options, alive) => transaction('readonly', db => db.catalog(options, alive));
export const read = id => transaction('readonly', db => db.get(id));
export const list = type => transaction('readonly', db => db.all(type));
