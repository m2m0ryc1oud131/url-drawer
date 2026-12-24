import { folderHierarchy } from './core.js';

export const FOLDER_ROW_HEIGHT = 34;
export const FOLDER_OVERSCAN = 8;

export function ancestorIds(folders, id) {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const ids = [], seen = new Set();
  for (let parent = byId.get(id)?.parentId; parent && !seen.has(parent); parent = byId.get(parent)?.parentId) {
    seen.add(parent);
    ids.push(parent);
  }
  return ids;
}

export function visibleFolderRows(folders, expanded) {
  const hierarchy = folderHierarchy(folders);
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const branches = new Set();
  for (let i = 0; i < folders.length; i++) if (folders[i].parentId) branches.add(folders[i].parentId);
  const rows = [];
  for (let i = 0; i < hierarchy.length; i++) {
    const { folder, depth } = hierarchy[i];
    let hidden = false;
    for (let id = folder.parentId; id; id = byId.get(id)?.parentId) {
      if (!expanded.has(id)) { hidden = true; break; }
    }
    if (hidden) continue;
    rows.push({ id: folder.id, title: folder.title, depth, branch: branches.has(folder.id), open: expanded.has(folder.id) });
  }
  return rows;
}

export function folderWindow(rows, scrollTop = 0, viewport = FOLDER_ROW_HEIGHT, rowHeight = FOLDER_ROW_HEIGHT, overscan = FOLDER_OVERSCAN) {
  const total = rows.length;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(total, start + Math.ceil(viewport / rowHeight) + overscan * 2);
  return { start, end, items: rows.slice(start, end), total, height: total * rowHeight, offset: start * rowHeight };
}
