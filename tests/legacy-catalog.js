import { compareSavedGroups, folderScope, isBrowserBookmark, matchRecord } from '../src/core.js';

// In-memory copy of the list query from before listing indexes.
// Every matching record is visited, and group tab arrays stay on the source records.
export function legacyCatalog(records, options = {}, bookmark = {}) {
  const page = Math.max(0, Number(options.page) || 0), result = [];
  let count = 0, bookmarkCount = 0, latestBookmark = null;
  const groupView = options.view === 'groups';
  const bookmarkView = options.view === 'saved-bookmarks';
  const folderCounts = new Map(), urls = new Set();
  const bookmarkFolders = bookmark.folders || [];
  const folderIds = bookmarkView && options.folderId ? folderScope(bookmarkFolders, options.folderId) : null;
  const filters = { ...options, folderIds };
  const ordered = records.filter(record => record && ['link', 'group'].includes(record.type) && (options.view === 'trash' || (groupView ? record.type === 'group' : record.type === 'link')));
  ordered.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || String(a.id).localeCompare(String(b.id)));
  for (const record of ordered) {
    if (bookmarkView && !record.deletedAt && isBrowserBookmark(record)) {
      bookmarkCount++;
      if (record.folderId) {
        folderCounts.set(record.folderId, (folderCounts.get(record.folderId) || 0) + 1);
        if (!latestBookmark || record.createdAt > latestBookmark.at) latestBookmark = { folderId: record.folderId, at: record.createdAt };
      }
    }
    if (!matchRecord(record, filters)) continue;
    if (bookmarkView) urls.add(record.key);
    if (groupView || (count >= page * 50 && result.length < 50)) {
      const { tabs, note, ...rest } = record;
      result.push({ ...rest, snippet: (note || '').slice(0, 130), tabCount: tabs?.length || 0 });
    }
    count++;
  }
  const rows = groupView ? result.sort(compareSavedGroups).slice(page * 50, (page + 1) * 50) : result;
  return {
    rows, count, page,
    ...(bookmarkView ? { bookmarkSummary: { total: bookmarkCount, folders: bookmarkFolders, folderCounts: [...folderCounts], unique: urls.size, recentImport: bookmark.recentImport ?? null, latestBookmark } } : {}),
  };
}
