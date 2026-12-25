import { compareSavedGroups, folderScope } from './core.js';
import { isBrowserBookmark } from './core.js';

export const PAGE_SIZE = 50;
export const LISTING_VIEWS = Object.freeze(['all-links', 'inbox', 'favorites', 'archive', 'saved-bookmarks', 'groups', 'trash']);

const byUpdated = (a, b) => b.updatedAt - a.updatedAt || String(a.id).localeCompare(String(b.id));

export function recordViews(record) {
  if (record?.type !== 'link' && record?.type !== 'group') return [];
  if (record.deletedAt) return ['trash'];
  if (record.type === 'group') return ['groups'];
  if (isBrowserBookmark(record)) return ['all-links', 'saved-bookmarks'];
  const views = ['all-links'];
  if (record.archived) views.push('archive');
  if (record.favorite) views.push('favorites');
  if (!record.archived && !record.favorite) views.push('inbox');
  return views;
}

export function listingSearchText(record) {
  const parts = [record.title, record.url, record.note, record.sourcePath];
  if (record.category) parts.push(record.category);
  const tags = record.tags;
  if (tags) for (let i = 0; i < tags.length; i++) parts.push(tags[i]);
  const tabs = record.tabs;
  if (tabs) {
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      parts.push(tab.title, tab.url, tab.note);
    }
  }
  return parts.join('\n').toLocaleLowerCase();
}

function listingBody(record, view) {
  const { tabs, note, ...rest } = record;
  return {
    ...rest,
    listKey: `${record.id}:${view}`,
    id: record.id,
    view,
    folderId: record.folderId || '',
    updatedAt: Number(record.updatedAt) || 0,
    snippet: String(note || '').slice(0, 130),
    tabCount: Array.isArray(tabs) ? tabs.length : 0,
  };
}

export function toListings(record) {
  const views = recordViews(record);
  if (!views.length) return [];
  const text = listingSearchText(record);
  return views.map(view => {
    const listing = listingBody(record, view);
    return { listing, term: { ...listing, text } };
  });
}

export function publicListing(row) {
  if (!row) return row;
  const { listKey, view, text, ...rest } = row;
  return rest;
}

export function buildListingIndex(records) {
  const byView = new Map(), termsByView = new Map();
  for (let i = 0; i < records.length; i++) {
    const packed = toListings(records[i]);
    for (let j = 0; j < packed.length; j++) {
      const { listing, term } = packed[j];
      let rows = byView.get(listing.view);
      if (!rows) byView.set(listing.view, rows = []);
      rows.push(listing);
      let terms = termsByView.get(listing.view);
      if (!terms) termsByView.set(listing.view, terms = []);
      terms.push(term);
    }
  }
  for (const [view, rows] of byView) rows.sort(view === 'groups' ? compareSavedGroups : byUpdated);
  for (const terms of termsByView.values()) terms.sort(byUpdated);
  return { byView, termsByView };
}

function pageOf(rows, page) {
  const start = page * PAGE_SIZE;
  return { rows: rows.slice(start, start + PAGE_SIZE).map(publicListing), count: rows.length, page };
}

function matchesCategory(row, category) {
  if (!category) return true;
  return category === '__none__' ? !row.category : row.category === category;
}

function queryBookmarks(index, page, q, folderId, category, bookmark) {
  const folders = bookmark.folders || [];
  const folderIds = folderId ? folderScope(folders, folderId) : null;
  const all = index.byView.get('saved-bookmarks') || [];
  const folderCounts = new Map();
  let latestBookmark = null;
  for (let i = 0; i < all.length; i++) {
    const row = all[i];
    if (!row.folderId) continue;
    folderCounts.set(row.folderId, (folderCounts.get(row.folderId) || 0) + 1);
    if (!latestBookmark || row.createdAt > latestBookmark.at) latestBookmark = { folderId: row.folderId, at: row.createdAt };
  }
  const source = q ? index.termsByView.get('saved-bookmarks') || [] : all;
  const urls = new Set(), matched = [];
  for (let i = 0; i < source.length; i++) {
    const row = source[i];
    if (folderIds ? !folderIds.has(row.folderId) : folderId && row.folderId !== folderId) continue;
    if (!matchesCategory(row, category)) continue;
    if (q && !row.text.includes(q)) continue;
    urls.add(row.key);
    matched.push(row);
  }
  const start = page * PAGE_SIZE;
  return {
    ...pageOf(matched, page),
    rows: matched.slice(start, start + PAGE_SIZE).map(publicListing),
    count: matched.length,
    bookmarkSummary: {
      total: all.length, folders, folderCounts: [...folderCounts], unique: urls.size,
      recentImport: bookmark.recentImport ?? null, latestBookmark,
    },
  };
}

export function queryPrepared(index, options = {}, bookmark = {}) {
  const page = Math.max(0, Number(options.page) || 0);
  const view = options.view || 'inbox';
  const q = String(options.q || '').trim().toLocaleLowerCase();
  const folderId = options.folderId || '';
  const category = typeof options.category === 'string' ? options.category : '';
  if (view === 'saved-bookmarks') return queryBookmarks(index, page, q, folderId, category, bookmark);
  const listings = index.byView.get(view) || [];
  if (!q) {
    const rows = (folderId || category)
      ? listings.filter(row => (!folderId || row.folderId === folderId) && matchesCategory(row, category))
      : listings;
    return pageOf(rows, page);
  }
  const terms = index.termsByView.get(view) || [];
  if (view === 'groups') {
    const matched = [];
    for (let i = 0; i < terms.length; i++) {
      const term = terms[i];
      if (folderId && term.folderId !== folderId) continue;
      if (!term.text.includes(q)) continue;
      matched.push(publicListing(term));
    }
    matched.sort(compareSavedGroups);
    return pageOf(matched, page);
  }
  const rows = [];
  let count = 0;
  const start = page * PAGE_SIZE;
  for (let i = 0; i < terms.length; i++) {
    const term = terms[i];
    if (folderId && term.folderId !== folderId) continue;
    if (!matchesCategory(term, category)) continue;
    if (!term.text.includes(q)) continue;
    if (count >= start && rows.length < PAGE_SIZE) rows.push(publicListing(term));
    count++;
  }
  return { rows, count, page };
}
