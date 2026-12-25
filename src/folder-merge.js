import { folderHierarchy, isBrowserBookmark, urlInfo } from './core.js';
import { transaction } from './database.js';
import { storeUndo } from './protect-store.js';

export function linkMergeKey(record) {
  const key = record.key || record.url || '';
  return `${isBrowserBookmark(record) ? 'bookmark' : 'link'}\n${key}`;
}

export function folderMergeTargets(folders, selected) {
  const blocked = new Set();
  for (const { folder } of folderHierarchy(folders)) {
    if (selected.has(folder.parentId) || blocked.has(folder.parentId)) blocked.add(folder.id);
  }
  return folders.filter(folder => selected.has(folder.id) && !blocked.has(folder.id));
}

export async function mergeFolders({ items, targetId } = {}) {
  if (!Array.isArray(items) || items.length < 2 || items.some(item => typeof item?.id !== 'string')) {
    throw new Error('합칠 폴더를 두 개 이상 선택하세요.');
  }
  const selected = new Map(items.map(item => [item.id, item.updatedAt]));
  if (selected.size !== items.length || !selected.has(targetId)) throw new Error('남길 폴더를 다시 선택하세요.');
  return transaction('readwrite', async db => {
    const folders = (await db.all('folder')).filter(folder => !folder.deletedAt);
    const current = new Map(folders.map(folder => [folder.id, folder]));
    for (const [id, updatedAt] of selected) {
      if (!current.has(id) || current.get(id).updatedAt !== updatedAt) throw new Error('선택한 폴더가 변경됐어요. 다시 선택하세요.');
    }
    const target = folderMergeTargets(folders, selected).find(folder => folder.id === targetId);
    if (!target) throw new Error('합칠 상위 폴더의 하위 폴더는 남길 폴더로 선택할 수 없어요.');
    const sources = new Set([...selected.keys()].filter(id => id !== targetId));
    const before = [];
    const seen = new Set();
    const remember = record => {
      if (!record || seen.has(record.id)) return;
      seen.add(record.id);
      before.push(structuredClone(record));
    };
    remember(target);
    for (const folder of folders) if (sources.has(folder.id) || sources.has(folder.parentId)) remember(folder);
    const affected = [];
    await db.forEach(record => {
      if (['link', 'group'].includes(record.type) && selected.has(record.folderId)) affected.push(record);
    });

    // Keep the destination's copy. Within one folder, the newer record wins.
    // Bookmarks and saved links with the same URL stay as separate items.
    affected.sort((a, b) => Number(b.folderId === targetId) - Number(a.folderId === targetId)
      || (b.updatedAt || 0) - (a.updatedAt || 0) || String(a.id).localeCompare(String(b.id)));
    const keptUrls = new Set();
    const now = Date.now();
    let links = 0, groups = 0, duplicates = 0;
    for (const record of affected) {
      remember(record);
      const moving = sources.has(record.folderId);
      let duplicate = false;
      if (record.type === 'link' && !record.deletedAt) {
        const key = record.key || urlInfo(record.url).key;
        const mergeKey = linkMergeKey({ ...record, key });
        duplicate = keptUrls.has(mergeKey);
        keptUrls.add(mergeKey);
        if (duplicate) duplicates++;
        else if (moving) links++;
      } else if (record.type === 'group' && !record.deletedAt && moving) groups++;
      if (moving || duplicate) await db.put({ ...record, folderId: targetId, rev: record.rev + 1,
        updatedAt: Math.max(now, record.updatedAt + 1), ...(duplicate ? { deletedAt: now } : {}) });
    }

    const taken = new Set(folders.filter(folder => folder.parentId === targetId && !sources.has(folder.id)).map(folder => folder.title));
    for (const folder of folders) {
      if (!sources.has(folder.parentId) || sources.has(folder.id)) continue;
      let title = folder.title;
      for (let suffix = 2; taken.has(title); suffix++) {
        const label = ` (${suffix})`;
        title = folder.title.slice(0, 200 - label.length) + label;
      }
      taken.add(title);
      await db.put({ ...folder, title, parentId: targetId, updatedAt: Math.max(now, folder.updatedAt + 1),
        ...(title !== folder.title && folder.bookmarkImported && !folder.bookmarkTitle ? { bookmarkTitle: folder.title } : {}) });
    }
    for (const id of sources) await db.remove(id);
    await db.put({ ...target, updatedAt: Math.max(now, target.updatedAt + 1) });
    const recent = await db.meta('recentBookmarkImport');
    if (recent && sources.has(recent.folderId)) await db.setMeta('recentBookmarkImport', { ...recent, folderId: targetId });
    await storeUndo(db, 'folder-merge', before);
    return { id: targetId, title: target.title, folders: selected.size, links, groups, duplicates };
  });
}
