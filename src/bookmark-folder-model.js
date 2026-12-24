import { folderHierarchy } from './core.js';

export function bookmarkFolderName(folder) {
  return folder.bookmarkOrdinal ? `${folder.title} (${folder.bookmarkOrdinal + 1})` : folder.title;
}

export function bookmarkFolderPath(byId, id) {
  const path = [], seen = new Set();
  for (let folder = byId.get(id); folder && !seen.has(folder.id); folder = byId.get(folder.parentId)) {
    path.unshift(folder);
    seen.add(folder.id);
  }
  return path;
}

export function rollupBookmarkFolders(folders, folderCounts, currentId, byId) {
  const counts = new Map(folderCounts), visible = new Set();
  for (const { folder } of folderHierarchy(folders).reverse()) {
    const count = counts.get(folder.id) || 0, parent = folder.parentId;
    if (count || folder.bookmarkImported || folder.bookmarkFolder || folder.id === currentId) visible.add(folder.id);
    if (visible.has(folder.id) && byId.has(parent)) {
      counts.set(parent, (counts.get(parent) || 0) + count);
      visible.add(parent);
    }
  }
  return { counts, visible };
}
