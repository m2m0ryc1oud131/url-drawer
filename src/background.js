
import {installDriveSync} from './drive-sync.js';
import { LIMITS, uid, urlInfo, contextUrls, cleanLink, cleanGroup, cleanTab, appendGroupTabs, groupTabIndices, collectTabs, buildTabOverview, withoutExisting, fingerprint, backupTabs, bytes, safeText, compareSavedGroups, openingSettings, validTabDelay, validTabBatch, validOpenTarget, archiveOptions, TAB_LOAD_TIMEOUT_MS, DRAWER_DEFAULTS as DEFAULTS, BOOKMARK_SOURCES, isBrowserBookmark, bookmarkDates, bookmarkIdentity, cleanFolder, folderIdentity, folderScope } from './core.js';
import { transaction, read, list, repairByteCount, backfillListings, queryCatalog } from './database.js';
import { catalogCacheKey, createPageCache } from './page-cache.js';
import {createMigration,importMigration} from './migration.js';
import {menuSettings,installContextMenus,menuId} from './context-menu.js';
import { diskConfig, diskPermission, localConfig, saveDiskBackup } from './local-backup.js';
import { acceptPrivateDrawerRequests, requestRegularDrawer } from './private-drawer-bridge.js';
import { openRegularArchive, regularArchiveReady, writeRegularArchive } from './archive-output.js';
import { mergeFolders } from './folder-merge.js';
import { backupAlarmMinutes, changedRecords, generationSummary, openBackup, planLibraryImport, redactSecrets, sealBackup } from './data-protect.js';
import { applyLibraryPlan, restoreMany, storeUndo, trashMany, undoLastProtect } from './protect-store.js';
import { startupRestoreDecision } from './startup-restore.js';
import { backgroundErrorCode, safeDiagnosticMessage } from './diagnostics.js';
import { mergeGroupTabs, filterNewTabs, moveSelection, moveSelectionStep } from './group-edit.js';
import { installClosedTabNote } from './closed-tab-note.js';
import { RESTORED_CLOSED_URLS_KEY, collectFullExtras, importFullExtras, summarizeExtras } from './full-snapshot.js';
import { LANGUAGE_STORAGE_KEY, readLanguagePref, resolveLanguage } from './i18n.js';

const privateContext = Boolean(chrome.extension.inIncognitoContext);
const closedNote = privateContext ? null : installClosedTabNote();
const privateActions = new Set(['init','list','tabs','tabOverview','openManager','settings','job','save']);
const readActions = new Set(['driveSync','syncLinks','init','list','get','tabs','tabOverview','recovery','sessions','trashExtras']);
const profileWindow = window => Boolean(window.incognito) === privateContext;
let chain = Promise.resolve(), pumpTimer = null, captureTimer = null, captureSince = 0;
let managerChain = Promise.resolve(), foregroundRequested = false;
let pumpAt = 0, waitingTabId = null;
const exclusive = fn => { const result = chain.then(fn); chain = result.catch(() => {}); return result; };
const settings = async () => {
  const saved = (await read('__settings'))?.value;
  return { ...DEFAULTS, ...saved, ...openingSettings(saved), contextMenus: menuSettings(saved?.contextMenus), archiveOptions: archiveOptions(saved?.archiveOptions) };
};
const timestamp = () => new Date().toLocaleString('ko-KR');
const pageCache = createPageCache(8);
let cacheEpoch = 0, listingsReady = false, catalogSerial = 0;
const driveSync=privateContext?null:installDriveSync(topic=>broadcast(topic));
const broadcast = (topic = 'library') => {
  if(topic==='library'||topic==='group-order')driveSync?.changed();
  if(topic==='sync-data')topic='library';
  cacheEpoch++; pageCache.clear(); chrome.runtime.sendMessage({ event: 'changed', topic }).catch(() => {}); };
async function notifyError(error) {
  await chrome.storage.local.set({ lastBackgroundError: { at: Date.now(), code: backgroundErrorCode(error) } }).catch(() => {});
}
export async function currentTabs(baseWindowId, all = false) {
  if (!Number.isInteger(baseWindowId)) baseWindowId = (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
  const tabs = await chrome.tabs.query(all ? { windowType: 'normal' } : { windowId: baseWindowId, windowType: 'normal' });
  return { ...collectTabs(tabs.filter(tab => Boolean(tab.incognito) === privateContext), baseWindowId, all, privateContext), baseWindowId };
}
async function catalog(options = {}) {
  const serial = ++catalogSerial;
  const alive = () => serial === catalogSerial;
  const key = catalogCacheKey(options);
  const hit = pageCache.get(key);
  if (hit) return structuredClone(hit);
  const epoch = cacheEpoch;
  if (!listingsReady) {
    await backfillListings();
    if (!alive()) return { aborted: true };
    listingsReady = true;
  }
  const data = await queryCatalog(options, alive);
  if (!data || data.aborted || !alive()) return { aborted: true };
  if (epoch === cacheEpoch) pageCache.set(key, structuredClone(data));
  return data;
}
async function moveSavedGroup({ id, ids, direction, targetId, folderId }) {
  return transaction('readwrite', async db => {
    const all = (await db.all('group')).filter(group => !group.deletedAt).sort(compareSavedGroups);
    const groups = folderId ? all.filter(group => group.folderId === folderId) : all;
    const requestedIds = Array.isArray(ids) && ids.length ? [...new Set(ids)] : (id ? [id] : []);
    const movingIndices = [];
    for (let i = 0; i < groups.length; i++) {
      if (requestedIds.includes(groups[i].id)) movingIndices.push(i);
    }
    if (!movingIndices.length) throw new Error('이동할 묶음을 찾지 못했습니다.');

    let order;
    if (['top', 'up', 'down', 'bottom'].includes(direction)) {
      order = moveSelectionStep(groups.length, movingIndices, direction);
    } else if (direction === 'before' || direction === 'after') {
      const target = groups.findIndex(group => group.id === targetId);
      if (target < 0) throw new Error('놓을 위치의 묶음이 사라졌습니다.');
      if (movingIndices.includes(target)) return { index: movingIndices[0], moved: false, count: movingIndices.length };
      const slot = target + Number(direction === 'after');
      order = moveSelection(groups.length, movingIndices, slot);
    } else {
      throw new Error('묶음 이동 위치를 선택하세요.');
    }

    if (order.every((oldIdx, newIdx) => oldIdx === newIdx)) {
      return { index: movingIndices[0], moved: false, count: movingIndices.length };
    }
    const reordered = order.map(oldIdx => groups[oldIdx]);
    let folderIndex = 0;
    const ordered = folderId ? all.map(item => item.folderId === folderId ? reordered[folderIndex++] : item) : reordered;
    for (const [index, item] of ordered.entries()) {
      if (item.collectionOrder !== index) await db.put({ ...item, collectionOrder: index });
    }
    const focusId = requestedIds[0];
    const nextIndex = Math.max(0, reordered.findIndex(item => item.id === focusId));
    return { index: nextIndex, moved: true, count: movingIndices.length };
  });
}
async function setItemsCategory({ items, category }) {
  if (!Array.isArray(items) || !items.length || items.length > LIMITS.urls) {
    throw new Error('카테고리를 지정할 항목을 1~1,000개 선택하세요.');
  }
  const cleanCat = category ? safeText(String(category).replace(/[\r\n\t]+/g, ' ').trim(), 40, '카테고리') : '';
  return transaction('readwrite', async db => {
    const before = [];
    const seen = new Set();
    let changed = 0;
    const now = Date.now();
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const record = await db.get(item.id);
      if (!record || !['link', 'group'].includes(record.type) || record.deletedAt) continue;
      if ((record.category || '') === cleanCat) continue;
      before.push(structuredClone(record));
      const next = { ...record, rev: (record.rev || 1) + 1, updatedAt: now };
      if (cleanCat) next.category = cleanCat;
      else delete next.category;
      await db.put(next);
      changed++;
    }
    if (before.length) await storeUndo(db, 'edit', before);
    return { changed, category: cleanCat };
  });
}
async function moveItemsToFolder({ items, folderId }) {
  if (!Array.isArray(items) || !items.length || items.length > LIMITS.urls || typeof folderId !== 'string') {
    throw new Error('이동할 항목과 대상 폴더를 선택하세요.');
  }
  return transaction('readwrite', async db => {
    const folder = folderId ? await db.get(folderId) : null;
    if (folderId && (folder?.type !== 'folder' || folder.deletedAt)) throw new Error('대상 폴더를 찾지 못했습니다.');
    const before = [];
    const seen = new Set();
    let moved = 0;
    const now = Date.now();
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const record = await db.get(item.id);
      if (!record || !['link', 'group'].includes(record.type) || record.deletedAt) continue;
      if ((record.folderId || '') === folderId) continue;
      before.push(structuredClone(record));
      await db.put({ ...record, folderId, rev: (record.rev || 1) + 1, updatedAt: now });
      moved++;
    }
    if (before.length) await storeUndo(db, 'edit', before);
    return { moved, title: folder?.title || '미분류' };
  });
}
async function moveGroupsToFolder({ items, folderId }) {
  if (!Array.isArray(items) || !items.length || items.length > 50 || typeof folderId !== 'string') throw new Error('이동할 묶음과 폴더를 선택하세요.');
  return transaction('readwrite', async db => {
    const folder = folderId ? await db.get(folderId) : null;
    if (folderId && (folder?.type !== 'folder' || folder.deletedAt)) throw new Error('대상 폴더를 찾지 못했습니다.');
    const now = Date.now(), ids = new Set();
    let moved = 0;
    for (const { id, rev } of items) {
      const group = await db.get(id);
      if (ids.has(id) || group?.type !== 'group' || group.deletedAt || group.rev !== rev) throw new Error('묶음이 다른 화면에서 변경되었습니다. 목록을 새로고침하세요.');
      ids.add(id);
      if ((group.folderId || '') === folderId) continue;
      await db.put({ ...group, folderId, rev: group.rev + 1, updatedAt: now });
      moved++;
    }
    return { moved, title: folder?.title || '미분류' };
  });
}
async function saveRecord(data, forceDuplicate = false) {
  const clean = data.type === 'group' ? cleanGroup(data) : cleanLink(data);
  return transaction('readwrite', async db => {
    const old = data.id ? await db.get(data.id) : null;
    if (data.id && !old) throw new Error('항목이 삭제되었습니다. 목록을 새로고침하세요.');
    if (old && old.rev !== data.rev) throw new Error('다른 화면에서 수정했습니다. 목록을 다시 선택해 최신 내용을 확인하세요.');
    if (old && old.type !== data.type) throw new Error('항목 종류를 바꿀 수 없습니다.');
    if (data.type !== 'group' && !old && !forceDuplicate) {
      const duplicate = (await db.urlRecords(clean.key)).find(r => r.type === 'link' && !r.deletedAt && isBrowserBookmark(r) === isBrowserBookmark(clean));
      if (duplicate) return { duplicate: { id: duplicate.id, title: duplicate.title } };
    }
    const targetFolder = clean.folderId ? await db.get(clean.folderId) : null;
    if (clean.folderId && (targetFolder?.type !== 'folder' || targetFolder.deletedAt)) clean.folderId = '';
    const now = Date.now();
    const record = { ...old, ...clean, id: old?.id || uid(), type: data.type === 'group' ? 'group' : 'link', createdAt: old?.createdAt || now, updatedAt: now, rev: (old?.rev || 0) + 1, deletedAt: old?.deletedAt || null };
    await db.put(record); return { record };
  });
}
async function changeRecord(id, action, revision) {
  return transaction('readwrite', async db => {
    const record = await db.get(id);
    if (!record || !['link', 'group'].includes(record.type)) throw new Error('항목을 찾지 못했습니다.');
    if (revision !== undefined && revision !== record.rev) throw new Error('다른 화면에서 수정했습니다. 다시 선택하세요.');
    if (action === 'delete') record.deletedAt = Date.now();
    else if (action === 'restore') {
      record.deletedAt = null;
      if (record.folderId) {
        const folder = await db.get(record.folderId);
        if (folder?.type !== 'folder' || folder.deletedAt) record.folderId = '';
      }
    }
    else if (action === 'archive' && record.type === 'link' && !isBrowserBookmark(record)) record.archived = !record.archived;
    else if (action === 'favorite' && record.type === 'link' && !isBrowserBookmark(record)) record.favorite = !record.favorite;
    else if (action === 'purge' && record.deletedAt) { await db.remove(id); return; }
    else throw new Error('지원하지 않는 작업입니다.');
    record.rev++; record.updatedAt = Date.now(); await db.put(record);
  });
}
async function appendToGroup(data) {
  return transaction('readwrite', async db => {
    const record = await db.get(data.id);
    if (!record || record.type !== 'group' || record.deletedAt) throw new Error('추가할 탭 묶음을 찾지 못했습니다. 목록을 새로고침하세요.');
    if (record.rev !== data.rev) throw new Error('다른 화면에서 묶음이 변경되었습니다. 다시 선택한 뒤 추가하세요.');
    const result = appendGroupTabs(record.tabs, data.tabs, data.dedupe !== false);
    if (result.added) {
      record.tabs = result.tabs; record.rev++; record.updatedAt = Date.now();
      await db.put(record);
    }
    return { record, added: result.added, skipped: result.skipped };
  });
}
async function checkedGroup(db, { id, rev }) {
  const group = await db.get(id);
  if (group?.type !== 'group' || group.deletedAt || group.rev !== rev) {
    throw new Error('다른 화면에서 묶음이 변경되었습니다. 목록을 새로고침하세요.');
  }
  return group;
}
async function mergeGroups({ items, destination, mode }) {
  return transaction('readwrite', async db => {
    if (!Array.isArray(items) || new Set(items.map(item => item.id)).size !== items.length) {
      throw new Error('합칠 묶음을 다시 선택하세요.');
    }
    const groups = [];
    for (const item of items) groups.push(await checkedGroup(db, item));
    const merged = mergeGroupTabs(groups, destination, mode);
    if (merged.tabs.length > LIMITS.urls) throw new Error('합치면 탭이 1,000개를 넘습니다.');
    const now = Date.now();
    const record = { ...merged.destination, tabs: merged.tabs, updatedAt: now, rev: merged.destination.rev + 1 };
    await db.put(record);
    for (const source of merged.sources) {
      await db.put({ ...source, deletedAt: now, updatedAt: now, rev: source.rev + 1 });
    }
    return { record, skipped: merged.skipped };
  });
}
async function removeGroupTabs(data){
  return transaction('readwrite',async db=>{
    const record=await db.get(data.id);
    if(record?.type!=='group'||record.deletedAt)throw new Error('삭제할 묶음을 다시 선택해주세요.');
    if(record.rev!==data.rev)throw new Error('다른 화면에서 묶음이 변경되었습니다. 최신 내용을 확인한 뒤 삭제해주세요.');
    if(!Array.isArray(data.indices)||!data.indices.length||data.indices.length>LIMITS.urls||new Set(data.indices).size!==data.indices.length||data.indices.some(i=>!Number.isInteger(i)||i<0||i>=record.tabs.length))throw new Error('삭제할 탭을 다시 선택해주세요.');
    const query=safeText(data.query||'',256,'검색어'),visible=new Set(groupTabIndices(record.tabs,query,data.scope));
    if(data.indices.some(i=>!visible.has(i)))throw new Error('검색 결과 밖의 탭은 삭제할 수 없습니다.');
    let positions = [...data.indices].sort((a,b)=>a-b);
    if (data.moveTo) {
      if (data.moveTo.id === record.id) throw new Error('다른 묶음을 선택하세요.');
      const target = await checkedGroup(db, data.moveTo);
      const incoming = positions.map(i => record.tabs[i]);
      const accepted = new Set(filterNewTabs(target.tabs, incoming, data.moveTo.mode).tabs);
      positions = positions.filter(i => accepted.has(record.tabs[i]));
      if (!positions.length) throw new Error('대상 묶음에 같은 기준의 주소가 이미 있습니다.');
      const result = appendGroupTabs(target.tabs, positions.map(i => record.tabs[i]), false);
      await db.put({ ...target, tabs: result.tabs, rev: target.rev + 1, updatedAt: Date.now() });
    }
    const selected=new Set(positions),removed=positions.map(i=>record.tabs[i]),kept=record.tabs.filter((_,i)=>!selected.has(i)),now=Date.now();
    record.rev++;record.updatedAt=now;
    if(!kept.length){record.deletedAt=now;await db.put(record);return {record,removed:removed.length,kept:0,positions,undo:{id:record.id,sourceId:record.id,whole:true,count:removed.length}};}
    record.tabs=kept;await db.put(record);
    const trash={...cleanGroup({title:`삭제한 탭 · ${record.title}`.slice(0,200),note:record.note,folderId:record.folderId,tabs:removed}),id:uid(),type:'group',rev:1,createdAt:now,updatedAt:now,deletedAt:now,restoreInfo:{groupId:record.id,positions}};
    await db.put(trash);
    return {record,removed:removed.length,kept:kept.length,positions,undo:{id:trash.id,sourceId:record.id,whole:false,count:removed.length}};
  });
}
async function restoreGroupTabs(data){
  return transaction('readwrite',async db=>{
    const trash=await db.get(data.id);if(trash?.type!=='group'||!trash.deletedAt)throw new Error('복구할 탭을 찾지 못했습니다. 휴지통을 확인해주세요.');
    if(!trash.restoreInfo){trash.deletedAt=null;trash.rev++;trash.updatedAt=Date.now();await db.put(trash);return {record:trash,restored:trash.tabs.length};}
    const record=await db.get(trash.restoreInfo.groupId);
    if(record?.type!=='group'||record.deletedAt)throw new Error('원래 묶음을 휴지통에서 먼저 복원해주세요. 삭제한 탭도 휴지통에 남아 있습니다.');
    if(record.tabs.length+trash.tabs.length>LIMITS.urls)throw new Error('복구하면 1,000개를 넘습니다. 삭제한 탭은 휴지통에서 별도 묶음으로 복원해주세요.');
    const tabs=[...record.tabs];trash.tabs.forEach((tab,i)=>tabs.splice(Math.min(trash.restoreInfo.positions[i],tabs.length),0,tab));
    record.tabs=tabs;record.rev++;record.updatedAt=Date.now();await db.remove(trash.id);await db.put(record);
    return {record,restored:trash.tabs.length};
  });
}
async function setFavorites(items, value) {
  if (!Array.isArray(items) || !items.length || items.length > LIMITS.urls || typeof value !== 'boolean' || new Set(items.map(r => r.id)).size !== items.length) throw new Error('즐겨찾기 변경은 중복 없는 링크 1~1,000개를 선택하세요.');
  return transaction('readwrite', async db => {
    let changed = 0;
    const before = [];
    for (const item of items) {
      const r = await db.get(item.id);
      if (!r || r.type !== 'link' || r.deletedAt) throw new Error('선택한 링크가 삭제되었습니다. 목록을 새로고침하세요.');
      if (isBrowserBookmark(r)) throw new Error('가져온 북마크는 북마크 탭에서 관리합니다.');
      if (item.rev !== undefined && item.rev !== r.rev) throw new Error('다른 화면에서 수정한 링크가 있습니다. 목록을 새로고침하세요.');
      if (r.favorite === value && !r.archived) continue;
      before.push(structuredClone(r));
      await db.put({ ...r, favorite: value, archived: false, updatedAt: Date.now(), rev: r.rev + 1 }); changed++;
    }
    if (before.length) await storeUndo(db, 'edit', before);
    return { changed };
  });
}
async function favoriteUrls(links, value = true) {
  if (!Array.isArray(links) || !links.length || links.length > LIMITS.urls || typeof value !== 'boolean') throw new Error('즐겨찾기에 추가할 HTTP(S) 주소를 선택하세요.');
  const valid = links.map(l => ({ ...urlInfo(l.url), title: safeText(l.title || new URL(l.url).host, 200, '제목') }));
  return transaction('readwrite', async db => {
    let changed = 0;
    for (const link of valid) {
      const matches = (await db.urlRecords(link.key)).filter(r => r.type === 'link' && !r.deletedAt && !isBrowserBookmark(r)).sort((a,b) => b.updatedAt - a.updatedAt);
      const favorites = matches.filter(r => r.favorite);
      if (value && favorites.length) continue;
      if (value) {
        const old = matches[0], now = Date.now();
        const record = old ? { ...old, favorite: true, archived: false, rev: old.rev + 1, updatedAt: now } : { ...cleanLink({ url:link.url, title:link.title, favorite:true, source:'마우스 즐겨찾기' }), id:uid(), type:'link', rev:1, createdAt:now, updatedAt:now, deletedAt:null };
        await db.put(record); changed++;
      } else for (const old of favorites) { await db.put({ ...old, favorite:false, archived:false, rev:old.rev+1, updatedAt:Date.now() }); changed++; }
    }
    return { changed };
  });
}
async function favoriteKeys(keys) {
  return transaction('readonly', async db => {
    const urls = [...new Set(keys)], result = [];
    for (let start = 0; start < urls.length; start += 64) {
      const batch = urls.slice(start, start + 64);
      const matches = await Promise.all(batch.map(key => db.urlRecords(key)));
      for (const [index, records] of matches.entries()) {
        if (records.some(r => r.type === 'link' && r.favorite && !r.deletedAt && !isBrowserBookmark(r))) result.push(batch[index]);
      }
    }
    return result;
  });
}
async function activeContextLang() {
  const pref = await readLanguagePref();
  const browserLocale = chrome.i18n?.getUILanguage?.() || globalThis.navigator?.language || 'ko';
  return resolveLanguage(pref, browserLocale);
}
async function setupContextMenus() {
  await installContextMenus((await settings()).contextMenus, await activeContextLang());
}
async function saveContextUrls(urls) {
  if (!Array.isArray(urls) || urls.length > LIMITS.urls) throw new Error('한 번에 저장할 URL이 너무 많습니다.');
  const entries = urls.map(entry=>cleanLink({ url:entry.url, title:entry.title, source:'우클릭 메뉴' }));
  return transaction('readwrite', async db => {
    let added = 0, skipped = 0;
    const now = Date.now();
    for (const entry of entries) {
      if ((await db.urlRecords(entry.key)).some(record=>record.type==='link' && !record.deletedAt && !isBrowserBookmark(record))) { skipped++;continue; }
      await db.put({ ...entry, id:uid(), type:'link', rev:1, createdAt:now, updatedAt:now, deletedAt:null });
      added++;
    }
    return {added,skipped};
  });
}
async function regularDrawerRequest(action, data) {
  if (action === 'profile') {
    const [value,folders,config] = await Promise.all([
      settings(),list('folder').then(all => all.filter(f => !f.deletedAt)),localConfig('archive-library').catch(()=>null)
    ]);
    return { settings:value, folders, limit:LIMITS.data, used:0, archiveFolder:config?.name || '', archiveReady:await regularArchiveReady(config) };
  }
  if (action === 'options') return dispatch({action:'settings',data:{archiveOptions:data?.archiveOptions}});
  if (action === 'saveLink') {
    const {url,title,note,tags,folderId,favorite} = data?.record || {};
    const saved = await saveRecord({type:'link',url,title,note,tags,folderId,favorite,source:'시크릿 탭'},data?.forceDuplicate === true);
    broadcast();
    return saved.duplicate ? {duplicate:saved.duplicate} : {id:saved.record.id};
  }
  if (action === 'saveContext' || action === 'favorite') {
    const urls = data?.urls;
    if (!Array.isArray(urls) || urls.length > LIMITS.urls) throw new Error('한 번에 저장할 URL이 너무 많습니다.');
    const result = action === 'favorite' ? await favoriteUrls(urls,true) : await saveContextUrls(urls);
    broadcast();
    return result;
  }
  throw new Error('일반 서랍에서 지원하지 않는 작업입니다.');
}
if (!privateContext) acceptPrivateDrawerRequests((action, data) => {
  if (action === 'archiveOutput') return writeRegularArchive(data);
  if (action === 'openArchivedPage') return openRegularArchive(data?.id, data?.folder === true);
  if (action === 'profile') return regularDrawerRequest(action, data);
  return exclusive(() => regularDrawerRequest(action, data));
});
async function handleContextMenu(info, tab) {
  if (!tab || Boolean(tab.incognito) !== privateContext) return;
  const config = privateContext ? (await requestRegularDrawer('profile')).settings : await settings();
  const item = config.contextMenus.find(entry => menuId(entry.id) === info.menuItemId && entry.enabled);
  if (!item) return;
  if (item.id === 'favorite') return contextFavorite(info, tab);
  try {
    if (item.id === 'archive') {
      const current = await chrome.tabs.get(tab.id);
      if (Boolean(current.incognito) !== privateContext) return;
      urlInfo(current.url);
      // Archive the tab itself, never the clicked link, selection or iframe URL.
      await openManager('offline', current.windowId, { tab: String(current.id), analyze: '1', archive: '1' });
    } else if (item.id === 'save') {
      const urls = contextUrls(info, tab, privateContext);
      const result = privateContext ? await requestRegularDrawer('saveContext',{urls}) : await saveContextUrls(urls);
      if (!privateContext) broadcast();
      await openManager('inbox', tab.windowId, { contextResult: `일반 링크 ${result.added}개 저장 · 기존 링크 ${result.skipped}개 유지` });
    } else await openManager('groups', tab.windowId);
  } catch (error) {
    await openManager(item.id === 'archive' ? 'offline' : 'inbox', tab.windowId, { contextError: String(error.message).slice(0, 200) });
  }
}
async function contextFavorite(info, tab) {
  try {
    const urls = contextUrls(info,tab,privateContext);
    if (privateContext) {
      const result = await requestRegularDrawer('favorite',{urls});
      await openManager('archive',tab.windowId,{contextResult:result.changed ? `일반 서랍에 즐겨찾기 ${result.changed}개 저장` : '이미 일반 서랍에 저장한 주소입니다.'});
      return;
    }
    const result = await favoriteUrls(urls, true); broadcast();
    await openManager('favorites', tab?.windowId, { favoriteResult:String(result.changed) });
  } catch (error) {
    if (privateContext) { await openManager('archive',tab.windowId,{contextError:error.message});return; }
    await chrome.storage.session.set({ favoriteContextError:String(error.message).slice(0,200) });
    await openManager('favorites', tab?.windowId, { favoriteError:'true' });
  }
}
async function trimRecovery(db, newestId) {
  const types = ['recovery.manual', 'recovery.auto', 'recovery.closed'];
  const offeredId = await db.meta('offeredId');
  const records = (await Promise.all(types.map(t => db.all(t)))).flat().filter(r => !r.deletedAt).sort((a, b) => b.createdAt - a.createdAt);
  const protectedIds = new Set([newestId, offeredId, records.find(r => r.type === 'recovery.manual' && r.id !== newestId)?.id]);
  let total = records.reduce((n, r) => n + bytes(r), 0);
  const survivors = [];
  for (const type of types) {
    const typed = records.filter(r => r.type === type);
    const limit = type === 'recovery.manual' ? 10 : 3;
    const keep = new Set([...typed.filter(r => protectedIds.has(r.id)), ...typed.filter(r => !protectedIds.has(r.id))].slice(0, limit).map(r => r.id));
    for (const record of typed) {
      if (!keep.has(record.id)) { await db.remove(record.id); total -= bytes(record); }
      else survivors.push(record);
    }
  }
  for (const record of survivors.sort((a, b) => a.createdAt - b.createdAt)) {
    if (total <= LIMITS.recovery) break;
    if (protectedIds.has(record.id)) continue;
    await db.remove(record.id); total -= bytes(record);
  }
  if (total > LIMITS.recovery) throw new Error('복구 데이터 3MB 상한에 도달했습니다. 기존 저장본을 백업·정리한 뒤 다시 저장하세요.');
}
async function saveSnapshot(tabs, type = 'recovery.manual', title = '') {
  if (!tabs.length) throw new Error('저장 가능한 HTTP(S) 탭이 없습니다.');
  if (tabs.length > LIMITS.urls) throw new Error('최대 1,000개 탭까지 저장합니다. 창별로 나누어 저장하세요.');
  const windows = [...new Set(tabs.map(t => t.windowId))];
  const clean = tabs.map(t => cleanTab({ ...t, windowOrder: windows.indexOf(t.windowId) }));
  const hash = await fingerprint(clean);
  const record = { id: uid(), type, title: title || `${type === 'recovery.manual' ? '종료 전 저장' : '자동 복구'} · ${timestamp()}`, note: '', tabs: clean, hash, windows: windows.length, createdAt: Date.now(), updatedAt: Date.now(), rev: 1 };
  if (bytes(record) > LIMITS.recovery / 2) throw new Error('안전한 이전 버전 보존을 위해 한 저장본은 1.5MB 이하로 나누어 저장하세요.');
  const saved = await transaction('readwrite', async db => {
    if (type !== 'recovery.manual') {
      const last = (await db.all(type)).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (last?.hash === hash) return last;
    }
    // Prune within the same transaction, so a failed budget check keeps the previous checkpoint.
    await db.put(record); await trimRecovery(db, record.id); return record;
  });
  const checked = await read(saved.id);
  if (!checked || await fingerprint(checked.tabs) !== hash) throw new Error('저장 검증에 실패했습니다. 브라우저를 닫기 전에 다시 저장하세요.');
  return checked;
}
async function recoveryList() {
  return transaction('readonly', async db => {
    const records = (await Promise.all(['recovery.manual', 'recovery.auto', 'recovery.closed'].map(t => db.all(t)))).flat().filter(r => !r.deletedAt);
    return { rows: records.sort((a, b) => b.createdAt - a.createdAt).map(({ tabs, ...r }) => ({ ...r, tabCount: tabs.length })), offeredId: await db.meta('offeredId') };
  });
}
async function capture() {
  if (!(await settings()).automatic) return;
  const result = await currentTabs(undefined, true);
  if (!result.rows.length) return;
  await saveSnapshot(result.rows, 'recovery.auto');
  await chrome.storage.session.set({ liveTabs: result.rows });
  broadcast('recovery');
}
function requestCapture() {
  if (privateContext) return;
  const now = Date.now(); captureSince ||= now;
  clearTimeout(captureTimer);
  captureTimer = setTimeout(() => { captureTimer = null; captureSince = 0; exclusive(capture).catch(notifyError); }, Math.min(1000, Math.max(0, 5000 - (now - captureSince))));
}
function openManager(view, baseWindowId, extra, { automatic = false } = {}) {
  if (!automatic) foregroundRequested = true;
  const task = managerChain.then(() => {
    if (automatic && foregroundRequested) return;
    return navigateManager(view, baseWindowId, extra, automatic);
  });
  managerChain = task.catch(() => {});
  return task;
}
async function navigateManager(view = 'groups', baseWindowId, extra = {}, automatic = false) {
  if (privateContext && !['offline','archive'].includes(view)) view = 'archive';
  const [visibleWindows, config] = await Promise.all([chrome.windows.getAll({ windowTypes: ['normal'] }), privateContext ? null : settings()]);
  const windows = visibleWindows.filter(profileWindow);
  const windowId = windows.find(window=>window.id === baseWindowId)?.id ?? windows.find(window=>window.focused)?.id ?? windows[0]?.id;
  if (privateContext && !Number.isInteger(windowId)) throw new Error('시크릿 창을 찾을 수 없습니다.');
  const params = new URLSearchParams({ view, ...extra });
  if (Number.isInteger(windowId)) params.set('window', String(windowId));
  const base = chrome.runtime.getURL('manager.html');
  const url = `${base}?${params}`;
  if (privateContext || !config.multipleDrawerTabs) {
    const tabs = (await chrome.tabs.query({})).filter(tab=>Boolean(tab.incognito) === privateContext && (tab.pendingUrl || tab.url)?.split(/[?#]/,1)[0] === base);
    const sameWindow = tabs.find(tab=>tab.windowId === windowId && tab.active) || tabs.find(tab=>tab.windowId === windowId);
    const target = sameWindow || (!privateContext && (tabs.find(tab=>tab.active) || tabs[0]));
    if (target) {
      if (automatic) return;
      if (privateContext) {
        const accepted = await chrome.runtime.sendMessage({
          event: 'private-archive-view', targetId: target.id, view, extra
        }).catch(()=>null);
        if (accepted?.accepted) {
          await chrome.tabs.update(target.id,{active:true});
          return;
        }
      }
      const matchesRequest = (target.pendingUrl || target.url) === url;
      let reuse = matchesRequest;
      if (!reuse && !privateContext && !target.discarded && !target.pendingUrl &&
          target.windowId === windowId && Object.keys(extra).every(key => key === 'tab')) {
        const response = await chrome.runtime.sendMessage({
          event: 'drawer-view', targetId: target.id, view, windowId, tabId: Number(extra.tab) || undefined
        }).catch(() => null);
        reuse = response?.accepted === true;
      }
      await chrome.tabs.update(target.id, reuse ? {active:true} : {active:true,url});
      if (!privateContext && target.windowId !== windowId && !windows.find(window => window.id === target.windowId)?.focused) {
        await chrome.windows.update(target.windowId, { focused: true });
      }
      return;
    }
  }
  if (automatic && foregroundRequested) return;
  await chrome.tabs.create({ url, active: !automatic, ...(Number.isInteger(windowId) ? { windowId } : {}) });
}
function schedulePump(delay = 0) {
  const due = Date.now() + delay;
  if (pumpTimer !== null && pumpAt <= due) return;
  clearTimeout(pumpTimer);
  pumpAt = due;
  pumpTimer = setTimeout(() => { pumpTimer = null; exclusive(pumpBatch).catch(notifyError); }, delay);
}
async function writeJob(job) { job.updatedAt = Date.now(); await transaction('readwrite', db => db.put(job)); broadcast('job'); }
async function reusableTab(selection, windowId) {
  if (!Number.isInteger(selection?.id)) throw new Error('사용할 기존 웹 탭을 선택해주세요.');
  const tab = await chrome.tabs.get(selection.id).catch(() => null);
  let currentUrl;
  try { currentUrl = urlInfo(tab?.pendingUrl || tab?.url).url; } catch { currentUrl = ''; }
  if (!tab || tab.incognito || tab.windowId !== windowId || !currentUrl || currentUrl !== selection.url) {
    throw new Error('선택한 웹 탭이 닫혔거나 주소 또는 창이 바뀌었습니다. 기존 탭을 다시 선택해주세요.');
  }
  return tab;
}
async function startJob(data) {
  const previous = await read('__job');
  if (previous && ['running', 'paused', 'review'].includes(previous.status)) throw new Error('진행 중인 탭 열기를 완료하거나 종료한 뒤 새 작업을 시작하세요.');
  let tabs = (data.tabs || []).map(cleanTab);
  if (!tabs.length || tabs.length > LIMITS.urls) throw new Error('열 주소를 1~1,000개 선택하세요.');
  if (tabs.length > 20 && !data.confirmed) throw new Error('20개 초과 탭 열기는 먼저 개수를 확인해주세요.');
  const opening = openingSettings(await settings());
  const requested = data.target ?? opening.openTarget;
  // Automatic recovery has no explicitly selected tab.
  const target = requested === 'reuse' && !data.reuseTab ? 'current' : requested;
  if (!validOpenTarget(target)) throw new Error('탭을 열 위치를 확인해주세요.');
  const windowId = target === 'new' ? null
    : data.baseWindowId ?? (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
  if (target !== 'new' && !Number.isInteger(windowId)) throw new Error('탭을 열 브라우저 창을 찾을 수 없습니다.');
  const reuseTab = target === 'reuse' ? await reusableTab(data.reuseTab, windowId) : null;
  let skipped = 0;
  if (data.skipExisting) {
    const current = await currentTabs(data.baseWindowId, true);
    const open = reuseTab ? current.rows.filter(tab => tab.id !== reuseTab.id) : current.rows;
    ({ tabs, skipped } = withoutExisting(tabs, open, true));
  }
  // Pinned tabs must be created before regular tabs to preserve relative order.
  const remaining = reuseTab ? tabs.slice(1) : tabs;
  tabs = [...(reuseTab ? tabs.slice(0, 1) : []), ...remaining.filter(t => t.pinned), ...remaining.filter(t => !t.pinned)];
  const job = { id: '__job', type: 'job', taskId: uid(), status: tabs.length ? 'running' : 'done', tabs, cursor: 0, opened: [], failures: [], skipped, pending: null, target, windowId,
    ...(reuseTab ? { reuseTab: { id: reuseTab.id, url: data.reuseTab.url } } : {}), limit: data.restore ? 20 : LIMITS.urls, sourceId: data.sourceId || null, createdAt: Date.now(), updatedAt: Date.now(), nextAt: 0, opening };
  await writeJob(job);
  if (tabs.length) { await chrome.alarms.create('url-drawer-pump', { periodInMinutes: 0.5 }); schedulePump(); }
  return job;
}
async function pumpBatch() {
  const job = await read('__job');
  if (!job || job.status !== 'running') { await chrome.alarms.clear('url-drawer-pump'); return; }
  if (job.nextAt > Date.now()) { schedulePump(job.nextAt - Date.now()); return; }
  if (job.pending) { job.status = 'review'; await writeJob(job); await chrome.alarms.clear('url-drawer-pump'); return; }
  const opening = openingSettings(job.opening);
  const batch = opening.tabBatch;
  const waitForLoad = batch === 1 && opening.waitForTabLoad;
  waitingTabId = waitForLoad ? job.waitingTabId ?? null : null;
  if (waitingTabId && job.waitUntil > Date.now()) {
    const tab = await chrome.tabs.get(waitingTabId).catch(() => null);
    const settled = Boolean(tab?.discarded || (tab && tab.status === 'complete' && !tab.pendingUrl));
    if (!settled) {
      schedulePump(250);
      return;
    }
  }
  waitingTabId = null;
  job.waitingTabId = null;
  const room = Math.min(batch, job.tabs.length - job.cursor, job.limit - job.cursor);
  for (let step = 0; step < room; step++) {
    const item = job.tabs[job.cursor];
    job.pending = { cursor: job.cursor, url: item.url }; await writeJob(job);
    try {
      let tab;
      if (job.target === 'reuse' && job.cursor === 0) {
        const selected = await reusableTab(job.reuseTab, job.windowId);
        tab = await chrome.tabs.update(selected.id, item.url === job.reuseTab.url ? { active: true } : { active: true, url: item.url });
      } else if (job.windowId == null && job.target === 'new') {
        const win = await chrome.windows.create({ url: item.url, focused: false });
        job.windowId = win.id; tab = win.tabs?.[0];
        if (!tab) tab = (await chrome.tabs.query({ windowId: win.id }))[0];
        if (item.pinned && tab) await chrome.tabs.update(tab.id, { pinned: true });
      } else tab = await chrome.tabs.create({ windowId: job.windowId, url: item.url, active: false, pinned: item.pinned });
      job.opened.push({ tabId: tab?.id, url: item.url });
      job.waitingTabId = waitForLoad ? tab?.id ?? null : null;
      waitingTabId = job.waitingTabId;
      job.waitUntil = Date.now() + TAB_LOAD_TIMEOUT_MS;
    } catch (error) { job.failures.push({ ...item, reason: String(error.message || '탭 열기 실패').slice(0, 200) }); }
    job.pending = null;
    job.cursor++;
  }
  job.nextAt = Date.now() + opening.tabDelayMs;
  if (job.cursor >= job.tabs.length) job.status = 'done';
  else if (job.cursor >= job.limit) job.status = 'paused';
  await writeJob(job);
  if (job.status === 'running') schedulePump(opening.tabDelayMs);
  else await chrome.alarms.clear('url-drawer-pump');
}
async function collectClosedTabInputs(data = {}) {
  const noteState = await localConfig('closed-tab-note-state').catch(() => null);
  let recentSessionUrls = [];
  if (data.includeClosedTabs !== false) {
    try {
      if (await chrome.permissions.contains({ permissions: ['sessions'] })) {
        const list = await recentlyClosed();
        recentSessionUrls = list.flatMap(item => item.tabs.map(tab => tab.url));
      }
    } catch {
      /* 최근 닫은 탭 권한이 없거나 조회할 수 없는 경우 건너뜁니다. */
    }
  }
  return {
    closedNoteUrls: Array.isArray(data.closedNoteUrls) ? data.closedNoteUrls : [],
    closedNotePending: Array.isArray(noteState?.pending) ? noteState.pending : [],
    closedNoteSavedAt: Number(noteState?.savedAt) || 0,
    closedNoteEnabled: noteState?.enabled === true,
    recentSessionUrls,
  };
}
async function importRecords(raw, apply, keepDuplicates = false, options = {}) {
  const opened = await openBackup(raw);
  const duplicates = options.duplicates || (keepDuplicates ? 'keep' : 'skip');
  const mode = options.mode === 'update' ? 'update' : 'merge';
  const extraOpts = {
    restoreSettings: options.restoreSettings === true,
    restoreSecretVault: options.restoreSecretVault !== false,
    overwriteSecretVault: options.overwriteSecretVault === true,
    restoreClosedTabs: options.restoreClosedTabs !== false,
  };
  const existing = await transaction('readonly', db => db.all());
  const used = await transaction('readonly', db => db.meta('bytes', 0));
  const plan = planLibraryImport(existing, opened.records, { mode, duplicates });
  const extrasPreview = await importFullExtras(opened.extras, { ...extraOpts, apply: false });
  const totalDelta = plan.delta + (extrasPreview.deltaBytes || 0);
  const preview = {
    added: plan.added.length, updated: plan.updates.length, skipped: plan.skipped, total: opened.records.length,
    kind: opened.kind, legacy: opened.legacy, removedIds: opened.removedIds.length,
    fits: used + totalDelta <= LIMITS.data,
    extras: extrasPreview,
    extrasSummary: summarizeExtras(opened.extras),
  };
  if (!apply) return preview;
  if (!preview.fits) throw new Error('가져오면 저장 공간 24MB를 넘습니다. 기존 자료는 그대로 두었습니다.');
  const written = await applyLibraryPlan(plan, used);
  const extrasApplied = await importFullExtras(opened.extras, { ...extraOpts, apply: true });
  if (extrasApplied.settingsApplied && extrasApplied.settings) {
    await setupContextMenus().catch(notifyError);
    if (!extrasApplied.settings.automatic) { clearTimeout(captureTimer); captureTimer = null; captureSince = 0; }
    if (!extrasApplied.settings.autoStart || !extrasApplied.settings.startupPrompt) await clearStartupOffer();
    await scheduleLibraryBackup(extrasApplied.settings.backupInterval, true);
  }
  return { ...preview, ...written, extras: extrasApplied };
}
async function exportLibrary(data = {}) {
  if (data.recoveryId) {
    const snapshot = await read(data.recoveryId);
    if (!snapshot?.tabs) throw new Error('복구본을 찾지 못했습니다.');
    const record = { ...cleanGroup(snapshot), id: snapshot.id, type: 'group', rev: 1, createdAt: snapshot.createdAt, updatedAt: snapshot.updatedAt };
    return sealBackup([record], { kind: 'full' });
  }
  const allDb = await transaction('readonly', db => db.all());
  const records = allDb.filter(record => ['link', 'group', 'folder'].includes(record.type) && !(record.type === 'folder' && record.deletedAt)).map(redactSecrets);
  if (data.incremental) {
    const generation = await transaction('readonly', db => db.meta('backupGeneration'));
    if (!generation?.summary?.length && records.length) throw new Error('증분 백업은 전체 백업을 한 번 저장한 뒤에 만들 수 있습니다.');
    const { changed, removedIds } = await changedRecords(generation?.summary || [], records);
    return sealBackup(changed, { kind: 'incremental', baseIntegrity: generation?.integrity || '', removedIds });
  }
  let extras = null;
  if (data.includeExtras !== false) {
    const closedInputs = await collectClosedTabInputs(data);
    extras = await collectFullExtras({
      allDbRecords: allDb,
      ...closedInputs,
      archiveManifest: data.archiveManifest || null,
      includeRecovery: data.includeRecovery !== false,
      includeTrashedFolders: data.includeTrashedFolders !== false,
      includeSettings: data.includeSettings !== false,
      includeSecretVault: data.includeSecretVault !== false,
      includeClosedTabs: data.includeClosedTabs !== false,
    });
  }
  const output = await sealBackup(records, { kind: 'full', extras });
  if (!data.deferGeneration) await rememberGeneration(output, records);
  return output;
}
async function rememberGeneration(output, records) {
  const summary = await generationSummary(records);
  await transaction('readwrite', db => db.setMeta('backupGeneration', { integrity: output.integrity, at: output.exportedAt, summary })).catch(() => {});
}
async function scheduleLibraryBackup(interval, reset = false) {
  if (reset || !backupAlarmMinutes(interval)) await chrome.alarms.clear('url-drawer-backup');
  const minutes = backupAlarmMinutes(interval);
  if (!minutes) return;
  if (!reset && await chrome.alarms.get('url-drawer-backup')) return;
  await chrome.alarms.create('url-drawer-backup', { periodInMinutes: minutes, delayInMinutes: minutes });
}
async function writeFullBackup(source) {
  const scheduled = backupAlarmMinutes((await settings()).backupInterval);
  if (!scheduled && source !== 'manual') return null;
  if (source === 'retry' && (await chrome.storage.local.get('backupStatus')).backupStatus?.ok !== false) return null;
  try {
    const config = await diskConfig();
    await diskPermission(config);
    const output = await exportLibrary({deferGeneration:true});
    const saved = await saveDiskBackup(config, output);
    await rememberGeneration(output, output.records);
    if (scheduled) await chrome.storage.local.set({ backupStatus: { ok:true, at:saved.at, name:saved.name } });
    return saved;
  } catch (error) {
    if (source !== 'manual') {
      await chrome.storage.local.set({ backupStatus: { ok:false, at:Date.now(), message:safeDiagnosticMessage(error) } });
    }
    if (source !== 'alarm') throw error;
  } finally {
    broadcast('backup');
  }
}

async function saveTabsToFolder(data) {
  const snapshot=await currentTabs(data.baseWindowId,true);
  if (!snapshot.rows.length || snapshot.rows.length>LIMITS.urls) throw new Error('전체 탭 폴더 보관은 HTTP(S) 탭 1~1,000개까지 지원합니다.');
  const windows=[...new Set(snapshot.rows.map(tab=>tab.windowId))];
  const result=await transaction('readwrite',async db=>{
    let folder;
    if (data.folderId) { folder=await db.get(data.folderId); if(folder?.type!=='folder'||folder.deletedAt)throw new Error('저장할 폴더를 찾지 못했습니다.'); }
    else {
      const title=safeText(String(data.title||'').trim(),100,'폴더 이름');
      if(!title)throw new Error('새 폴더 이름을 입력해주세요.');
      if((await db.all('folder')).some(f=>!f.deletedAt&&!f.parentId&&f.title===title))throw new Error('같은 이름의 폴더가 있습니다. 기존 폴더를 선택하거나 다른 이름을 입력해주세요.');
      folder={id:uid(),type:'folder',title,createdAt:Date.now(),updatedAt:Date.now()};await db.put(folder);
    }
    const old=await db.all('link');
    let order=Math.max(-1,...old.filter(r=>r.folderId===folder.id).map(r=>r.tabState?.order??-1))+1;
    for(const tab of snapshot.rows){
      const now=Date.now(),record=cleanLink({...tab,folderId:folder.id,source:'전체 탭 폴더 보관',tabState:{pinned:tab.pinned,windowOrder:windows.indexOf(tab.windowId),index:tab.index,order:order++}});
      await db.put({...record,id:uid(),type:'link',rev:1,createdAt:now,updatedAt:now,deletedAt:null});
    }
    return {folder,added:snapshot.rows.length,excluded:snapshot.excluded.length};
  });broadcast();return result;
}
async function folderTabs(id) {
  return transaction('readonly',async db=>{
    const f = await db.get(id);
    if (f?.type !== 'folder' || f.deletedAt) throw new Error('폴더가 삭제되었습니다.');
    const records=(await db.all('link')).filter(r=>r.folderId===id&&!r.deletedAt&&!isBrowserBookmark(r)).sort((a,b)=>(a.tabState?.order??Number.MAX_SAFE_INTEGER)-(b.tabState?.order??Number.MAX_SAFE_INTEGER)||a.createdAt-b.createdAt||a.id.localeCompare(b.id));
    if(records.length>LIMITS.urls)throw new Error('폴더 안에 1,000개를 초과하는 링크가 있습니다. 나눠서 열어주세요.');
    return records.map(r=>cleanTab({...r.tabState,url:r.url,title:r.title,note:r.note}));
  });
}
async function prepareClearBrowser() {
  const records=await transaction('readonly',db=>db.all());
  if(records.some(r=>r.type==='job' && ['running','paused','review'].includes(r.status)))throw new Error('탭 열기 작업을 먼저 종료한 뒤 비우기를 진행해주세요.');
  const counts={links:0,groups:0,folders:0,recovery:0,trash:0};
  for(const record of records){if(record.type==='link')counts.links++;if(record.type==='group')counts.groups++;if(record.type==='folder')counts.folders++;if(record.type.startsWith('recovery.'))counts.recovery++;if(record.deletedAt)counts.trash++;}
  const token=uid(),hash=await fingerprint(records);
  await chrome.storage.session.set({clearBrowserPlan:{token,hash,expires:Date.now()+300000}});
  return {token,counts,total:records.filter(r=>['link','group','folder'].includes(r.type)||r.type.startsWith('recovery.')).length};
}
async function clearBrowser(data) {
  const plan=(await chrome.storage.session.get('clearBrowserPlan')).clearBrowserPlan;
  if(!plan || plan.token!==data.token || plan.expires<Date.now() || (data.phrase!=='삭제합니다' && data.phrase!=='DELETE') || data.agreeTarget!==true || data.agreePermanent!==true)throw new Error('삭제 확인을 처음부터 다시 진행해주세요.');
  const records=await transaction('readonly',db=>db.all());
  if(await fingerprint(records)!==plan.hash)throw new Error('확인 후 브라우저 데이터가 바뀌었습니다. 삭제 대상을 다시 확인해주세요.');
  await driveSync.clear();
  if(await fingerprint(await transaction('readonly',db=>db.all()))!==plan.hash)throw Error('동기화로 자료가 바뀌었습니다. 다시 확인하세요.');
  clearTimeout(captureTimer);captureTimer=null;captureSince=0;clearTimeout(pumpTimer);pumpTimer=null;
  await chrome.alarms.clear('url-drawer-pump');
  await transaction('readwrite',async db=>{
    await db.clearDriveHistory();
    for(const record of await db.all())await db.remove(record.id);
    await db.setMeta('offeredId',null);
    await db.setMeta('recentBookmarkImport',null);
    await db.put({id:'__settings',type:'settings',value:{automatic:false,startupPrompt:false,autoRestore:false},updatedAt:Date.now()});
  });
  await closedNote('clear');
  await chrome.storage.session.remove(['clearBrowserPlan','liveTabs','startupView','startupRestoreId','favoriteContextError']);
  await chrome.storage.local.remove(['lastBackgroundError','backupStatus','quickDraft',RESTORED_CLOSED_URLS_KEY,'drawerCustomCategories']);
  await scheduleLibraryBackup('off');await setupContextMenus();broadcast();return true;
}
async function bookmarkTree() {
  if (!await chrome.permissions.contains({ permissions: ['bookmarks'] })) throw new Error('북마크 가져오기 권한을 먼저 허용하세요.');
  const output = [];
  const stack = (await chrome.bookmarks.getTree()).reverse().map(node => ({ node, sourcePath: '' }));
  while (stack.length) {
    const { node, sourcePath } = stack.pop();
    if (node.url) {
      try {
        const { url, host } = urlInfo(node.url);
        if (url.length <= 16384) output.push({ id: node.id, url, title: (node.title || host).slice(0, 200), sourcePath, ...bookmarkDates({ sourceAddedAt: node.dateAdded }) });
      } catch { /* 지원하지 않는 북마크 URL은 건너뜁니다. */ }
    } else {
      const path = [sourcePath, node.title].filter(Boolean).join(' / ').slice(0, 1000);
      const children = node.children || [];
      for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], sourcePath: path });
    }
  }
  return output;
}
async function recentlyClosed() {
  if (!await chrome.permissions.contains({ permissions: ['sessions'] })) throw new Error('최근 닫은 탭 권한을 먼저 허용하세요.');
  return (await chrome.sessions.getRecentlyClosed({ maxResults: 25 })).map(session => {
    const tabs = session.window?.incognito ? [] : session.tab ? [session.tab] : session.window?.tabs || [];
    const valid = [];
    for (const t of tabs) { try { if (!t.incognito) valid.push(cleanTab({...t,title:t.title?.slice(0,200)})); } catch { /* 지원하지 않는 최근 닫은 탭은 건너뜁니다. */ } }
    return { id: session.tab?.sessionId || session.window?.sessionId, title: session.tab?.title || `닫은 창 · ${valid.length}개 탭`, tabs: valid, createdAt: session.lastModified * 1000 };
  }).filter(s => s.tabs.length);
}
export async function dispatch(message, sender) {
  if (privateContext && !privateActions.has(message.action)) throw new Error('시크릿 창에서 이 작업을 사용할 수 없습니다.');
  if (privateContext && message.action === 'job') return null;
  const { action, data = {} } = message;
  if (privateContext && action === 'init') return requestRegularDrawer('profile');
  if (privateContext && action === 'settings') return requestRegularDrawer('options',{archiveOptions:data.archiveOptions});
  if (privateContext && action === 'save') return requestRegularDrawer('saveLink',data);
  switch (action) {
    case 'transferExport': {
      const closedInputs = await collectClosedTabInputs(data);
      return createMigration(chrome.runtime.getManifest().version, {
        ...closedInputs,
        archiveManifest: data.archiveManifest || null,
        includeSecretVault: data.includeSecretVault !== false,
        includeClosedTabs: data.includeClosedTabs !== false,
      });
    }
    case 'transferImport': {
      const result=await importMigration(data.raw,{
        apply:data.apply===true,
        restoreSettings:data.restoreSettings===true,
        restoreSecretVault:data.restoreSecretVault!==false,
        overwriteSecretVault:data.overwriteSecretVault===true,
        restoreClosedTabs:data.restoreClosedTabs!==false,
      });
      if(data.apply===true){
        if(result.settingsApplied){
          await setupContextMenus();
          await scheduleLibraryBackup(result.settings.backupInterval, true);
        }
        if(result.settingsApplied&&!result.settings.automatic){clearTimeout(captureTimer);captureTimer=null;captureSince=0;}
        if(result.settingsApplied&&(!result.settings.autoStart||!result.settings.startupPrompt))await clearStartupOffer();
        broadcast();
      }
      return result;
    }
    case 'init': {
      const [allFolders, info, config, diagnostics] = await Promise.all([
        list('folder'),
        transaction('readonly', async db => {
          const undo = await db.meta('protectUndo');
          return { used: await db.meta('bytes', 0), offeredId: await db.meta('offeredId'), protectUndo: undo?.before?.length ? { kind: undo.kind, at: undo.at, count: undo.before.length } : null };
        }),
        settings(), chrome.storage.local.get(['lastBackgroundError', 'backupStatus']),
      ]);
      const folders = allFolders.filter(folder => !folder.deletedAt);
      return { settings: config, folders, ...info, limit: LIMITS.data, backgroundError: diagnostics.lastBackgroundError, backupStatus: backupAlarmMinutes(config.backupInterval) ? diagnostics.backupStatus || null : null };
    }
    case 'diagnostics': {
      const counts = await transaction('readonly', async db => ({ links: await db.count('link'), groups: await db.count('group'), folders: await db.count('folder') }));
      const config=await settings();
      config.contextMenus=config.contextMenus.map(({id,enabled})=>({id,enabled}));
      return {app:'url-drawer-support',version:chrome.runtime.getManifest().version,createdAt:new Date().toISOString(),storage:{used:await transaction('readonly',db=>db.meta('bytes',0)),limit:LIMITS.data},counts,settings:config,lastError:(await chrome.storage.local.get('lastBackgroundError')).lastBackgroundError||null};
    }
    case 'list': return catalog(data);
    case 'moveSavedGroup': {
      const result = await moveSavedGroup(data);
      if (result.moved) broadcast('group-order');
      return result;
    }
    case 'saveCurrentGroup': {
      const {rows} = await currentTabs(data.baseWindowId);
      const result = await saveRecord({type: 'group', title: `현재 창 · ${timestamp()}`, tabs: rows});
      broadcast();
      return {id: result.record.id, count: result.record.tabs.length};
    }
    case 'get': { const r = await read(data.id); if (!r) throw new Error('항목을 찾을 수 없습니다.'); return r; }
    case 'save': { const result = await saveRecord(data.record, data.forceDuplicate); broadcast(); return result; }
    case 'moveGroupsToFolder': { const result = await moveGroupsToFolder(data); if (result.moved) broadcast(); return result; }
    case 'moveItemsToFolder': { const result = await moveItemsToFolder(data); if (result.moved) broadcast(); return result; }
    case 'setCategory': { const result = await setItemsCategory(data); if (result.changed) broadcast(); return result; }
    case 'appendGroup': { const result = await appendToGroup(data); if (result.added) broadcast(); return result; }
    case 'mergeGroups': {const result=await mergeGroups(data);broadcast();return result;}
    case 'removeGroupTabs': {const result=await removeGroupTabs(data);broadcast();return result;}
    case 'restoreGroupTabs': {const result=await restoreGroupTabs(data);broadcast();return result;}
    case 'change': { await changeRecord(data.id, data.action, data.rev); broadcast(); return true; }
    case 'setFavorites': { const result = await setFavorites(data.items, data.value); broadcast(); return result; }
    case 'favoriteUrl': { const result = await favoriteUrls([{url:data.url,title:data.title}],data.value); broadcast(); return result; }
    case 'emptyTrash': {
      await transaction('readwrite',async db=>{
        if(data.items){
          if(!Array.isArray(data.items)||data.items.length>10000||new Set(data.items.map(item=>item.id)).size!==data.items.length)throw new Error('삭제 대상을 다시 확인해주세요.');
          for(const item of data.items){const record=await db.get(item.id);if(!record?.deletedAt||!['link','group'].includes(record.type)||record.rev!==item.rev)throw new Error('휴지통 항목이 변경되었습니다. 다시 확인해주세요.');await db.remove(record.id);}
        }else if(data.includeAll){
          for(const record of await db.all())if(record.deletedAt&&(['link','group','folder'].includes(record.type)||record.type.startsWith('recovery.')))await db.remove(record.id);
        }else for(const record of await db.all())if(record.deletedAt&&['link','group'].includes(record.type))await db.remove(record.id);
      });broadcast();return true;
    }
    case 'trashExtras': {
      return transaction('readonly', async db => {
        const folders = (await db.all('folder')).filter(f => f.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);
        const recoveries = (await Promise.all(['recovery.manual', 'recovery.auto', 'recovery.closed'].map(t => db.all(t))))
          .flat().filter(r => r.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt)
          .map(({ tabs, ...rest }) => ({ ...rest, tabCount: Array.isArray(tabs) ? tabs.length : 0 }));
        return { folders, recoveries };
      });
    }
    case 'restoreFolder': {
      await transaction('readwrite', async db => {
        const folder = await db.get(data.id);
        if (folder?.type !== 'folder' || !folder.deletedAt) throw new Error('복원할 폴더를 찾지 못했습니다.');
        const parent = folder.previousParentId ? await db.get(folder.previousParentId) : null;
        const parentId = parent?.type === 'folder' && !parent.deletedAt ? parent.id : '';
        const peers = (await db.all('folder')).filter(f => !f.deletedAt && (f.parentId || '') === parentId && f.id !== folder.id);
        let title = folder.title;
        if (peers.some(f => f.title === title)) title = `${title} (복원)`.slice(0, 200);
        const now = Date.now();
        const itemIds = Array.isArray(folder.previousItemIds) ? folder.previousItemIds : [];
        const { previousParentId: _pp, previousItemIds: _pi, ...base } = folder;
        await db.put({ ...base, title, parentId, deletedAt: null, updatedAt: now });
        for (const itemId of itemIds) {
          const item = await db.get(itemId);
          if (item && ['link', 'group'].includes(item.type) && !item.deletedAt && !item.folderId) {
            await db.put({ ...item, folderId: folder.id, rev: (item.rev || 1) + 1, updatedAt: now });
          }
        }
      });
      broadcast();
      return true;
    }
    case 'purgeFolder': {
      await transaction('readwrite', async db => {
        const folder = await db.get(data.id);
        if (folder?.type !== 'folder' || !folder.deletedAt) throw new Error('삭제할 폴더를 찾지 못했습니다.');
        await db.remove(folder.id);
      });
      broadcast();
      return true;
    }
    case 'restoreRecovery': {
      await transaction('readwrite', async db => {
        const r = await db.get(data.id);
        if (!r?.type?.startsWith('recovery.') || !r.deletedAt) throw new Error('복원할 복구본을 찾지 못했습니다.');
        await db.put({ ...r, deletedAt: null, updatedAt: Date.now() });
      });
      broadcast('recovery');
      return true;
    }
    case 'purgeRecovery': {
      await transaction('readwrite', async db => {
        const r = await db.get(data.id);
        if (!r?.type?.startsWith('recovery.') || !r.deletedAt) throw new Error('삭제할 복구본을 찾지 못했습니다.');
        await db.remove(r.id);
      });
      broadcast('recovery');
      return true;
    }
    case 'mergeFolders': {
      const result = await mergeFolders(data);
      broadcast();
      return result;
    }
    case 'folder': {
      await transaction('readwrite', async db => {
        if (data.remove) {
          const folder = await db.get(data.id); if (folder?.type !== 'folder' || folder.deletedAt) throw new Error('폴더를 찾지 못했습니다.');
          if (data.updatedAt !== undefined && folder.updatedAt !== data.updatedAt) throw new Error('폴더가 변경되었습니다. 목록을 새로고침하세요.');
          const now = Date.now();
          for (const child of await db.all('folder')) {
            if (!child.deletedAt && child.parentId === data.id) await db.put({ ...child, parentId: folder.parentId || '', updatedAt: now });
          }
          const movedItemIds = [];
          for (const type of ['link', 'group']) for (const r of await db.all(type)) {
            if (r.folderId === data.id) {
              movedItemIds.push(r.id);
              await db.put({ ...r, folderId: '', rev: r.rev + 1, updatedAt: now });
            }
          }
          await db.put({ ...folder, parentId: '', deletedAt: now, previousParentId: folder.parentId || '', previousItemIds: movedItemIds, updatedAt: now });
        } else {
          const old = data.id ? await db.get(data.id) : null;
          if (data.id && (old?.type !== 'folder' || old.deletedAt)) throw new Error('폴더를 찾지 못했습니다.');
          if (old && data.updatedAt !== undefined && old.updatedAt !== data.updatedAt) throw new Error('폴더가 변경되었습니다. 목록을 새로고침하세요.');
          const title = safeText(String(data.title ?? '').trim(), 200, '폴더 이름');
          if (!title) throw new Error('폴더 이름을 입력하세요.');
          if (old?.title === title) return;
          const parentId = old ? old.parentId || '' : data.parentId || '';
          const parentRec = parentId ? await db.get(parentId) : null;
          if (parentId && (parentRec?.type !== 'folder' || parentRec.deletedAt)) throw new Error('상위 폴더를 찾지 못했습니다.');
          const peers = (await db.all('folder')).filter(f => !f.deletedAt && (f.parentId || '') === parentId && f.id !== old?.id);
          if (peers.some(f => f.title === title)) throw new Error('같은 위치에 그 이름의 폴더가 있습니다.');
          const now = Date.now();
          const record = old ? { ...old, title, updatedAt: Math.max(now, old.updatedAt + 1) }
            : { ...cleanFolder({ title, parentId, bookmarkFolder: data.bookmarkFolder }), id: uid(), type: 'folder', createdAt: now, updatedAt: now };
          if (old?.bookmarkImported && !record.bookmarkTitle) record.bookmarkTitle = old.title;
          await db.put(record);
        }
      }); broadcast(); return true;
    }
    case 'tabs': return currentTabs(data.baseWindowId, data.all);
    case 'saveTabsToFolder': return saveTabsToFolder(data);
    case 'folderTabs': return folderTabs(data.id);
    case 'prepareClearBrowser': return prepareClearBrowser();
    case 'clearBrowser': return clearBrowser(data);
    case 'backupTabs': { const opened = await openBackup(data.raw); return backupTabs(opened.records, data.scope, !!data.dedupe); }
    case 'tabOverview': {
      const [tabs, base] = await Promise.all([chrome.tabs.query({ windowType: 'normal' }),
        Number.isInteger(data.baseWindowId) ? data.baseWindowId : chrome.windows.getLastFocused({ windowTypes: ['normal'] }).then(window => window.id)]);
      const overview = buildTabOverview(tabs, base, privateContext);
      if (privateContext) return overview;
      const keys = new Set(await favoriteKeys(overview.rows.filter(r => r.savable).map(r => r.key)));
      for (const row of overview.rows) row.favorite = row.savable && keys.has(row.key);
      return overview;
    }
    case 'checkpoint': { const t = await currentTabs(data.baseWindowId, true); const record = await saveSnapshot(t.rows); broadcast('recovery'); return { record, excluded: t.excluded }; }
    case 'recovery': return recoveryList();
    case 'removeRecovery': {
      await transaction('readwrite', async db => {
        const r = await db.get(data.id);
        if (!r?.type.startsWith('recovery.') || r.deletedAt) throw new Error('복구본을 찾지 못했습니다.');
        if (data.updatedAt !== undefined && data.updatedAt !== r.updatedAt) throw new Error('복구본이 변경되었습니다. 다시 확인해주세요.');
        const now = Date.now();
        await db.put({ ...r, deletedAt: now, updatedAt: now });
        if (await db.meta('offeredId') === r.id) await db.setMeta('offeredId', null);
      });
      broadcast('recovery');
      return true;
    }
    case 'dismissOffer': await clearStartupOffer(); return true;
    case 'openManager': await openManager(data.view, data.baseWindowId, Number.isInteger(data.tabId) ? { tab: String(data.tabId) } : {}); return true;
    case 'startJob': return startJob({ ...data, baseWindowId: data.reuseTab && sender?.tab ? sender.tab.windowId : data.baseWindowId ?? sender?.tab?.windowId });
    case 'job': {
      const job = await read('__job');
      if (job?.status === 'running' && pumpTimer === null) schedulePump(Math.max(0, job.nextAt - Date.now()));
      if (data.includePhase && job?.status === 'running' && job.waitingTabId != null && job.waitUntil > Date.now()) {
        const tab = await chrome.tabs.get(job.waitingTabId).catch(() => null);
        return { ...job, waitingForLoad: tab?.status === 'loading' && !tab.discarded };
      }
      return job || null;
    }
    case 'controlJob': {
      const job = await read('__job'); if (!job) return null;
      if(data.taskId!==undefined && data.taskId!==job.taskId)throw new Error('탭 열기 작업이 변경되었습니다. 현재 작업을 다시 확인해주세요.');
      if (data.command === 'cancel') { job.status = 'cancelled'; job.pending = null; }
      else if (data.command === 'pause') job.status = 'paused';
      else if (data.command === 'resume') {
        if (job.pending) {
          if (!['skip', 'retry'].includes(data.pending)) throw new Error('중단 직전 탭이 생성됐는지 확인하고 건너뛰기 또는 재시도를 선택하세요.');
          if (data.pending === 'skip') { job.cursor++; job.skipped++; } job.pending = null;
        }
        job.limit = LIMITS.urls; job.status = job.cursor < job.tabs.length ? 'running' : 'done';
      }
      await writeJob(job);
      if (job.status === 'running') { await chrome.alarms.create('url-drawer-pump', { periodInMinutes: 0.5 }); schedulePump(); }
      else { clearTimeout(pumpTimer); pumpTimer = null; waitingTabId = null; await chrome.alarms.clear('url-drawer-pump'); }
      return job;
    }
    case 'settings': {
      const value = { ...await settings() };
      if (Object.hasOwn(data, 'archiveOptions')) {
        if (data.archiveOptions === null) throw new Error('보관 옵션 형식이 올바르지 않습니다.');
        value.archiveOptions = archiveOptions(value.archiveOptions, data.archiveOptions);
      }
      for (const k of Object.keys(DEFAULTS)) if (typeof data[k] === 'boolean') value[k] = data[k];
      if (Object.hasOwn(data, 'tabDelayMs')) {
        if (!validTabDelay(data.tabDelayMs)) throw new Error('탭 간격은 0.25~10초에서 0.25초 단위로 선택하세요.');
        value.tabDelayMs = data.tabDelayMs;
      }
      if (typeof data.waitForTabLoad === 'boolean') value.waitForTabLoad = data.waitForTabLoad;
      if (Object.hasOwn(data, 'tabBatch')) {
        if (!validTabBatch(data.tabBatch)) throw new Error('한 번에 열 탭 수는 1~5개입니다.');
        value.tabBatch = data.tabBatch;
      }
      let resetBackup = false;
      if (Object.hasOwn(data, 'backupInterval')) {
        if (!['off', 'daily', 'weekly'].includes(data.backupInterval)) throw new Error('자동 백업 주기를 선택하세요.');
        resetBackup = value.backupInterval !== data.backupInterval;
        value.backupInterval = data.backupInterval;
        if (data.backupInterval === 'off') await chrome.storage.local.remove('backupStatus');
      }
      if (Object.hasOwn(data, 'duplicatePolicy')) {
        if (!['skip', 'keep', 'newer'].includes(data.duplicatePolicy)) throw new Error('중복 URL 처리 방식을 선택하세요.');
        value.duplicatePolicy = data.duplicatePolicy;
      }
      if (Object.hasOwn(data, 'openTarget')) {
        if (!validOpenTarget(data.openTarget)) throw new Error('탭을 열 위치를 확인해주세요.');
        value.openTarget = data.openTarget;
      }
      const menuChanged = Object.hasOwn(data, 'contextMenus');
      if (menuChanged) {
        if (Object.hasOwn(data, 'expectedContextMenus') && JSON.stringify(menuSettings(data.expectedContextMenus)) !== JSON.stringify(value.contextMenus)) throw new Error('다른 화면에서 우클릭 메뉴를 변경했습니다. 설정 화면을 다시 열고 최신 설정을 확인하세요.');
        value.contextMenus = menuSettings(data.contextMenus);
        try { await installContextMenus(value.contextMenus, await activeContextLang()); }
        catch (error) { await setupContextMenus().catch(notifyError); throw error; }
      }
      try {
      await transaction('readwrite', db => db.put({ id: '__settings', type: 'settings', value, updatedAt: Date.now() }));
      } catch (error) { if (menuChanged) await setupContextMenus().catch(notifyError); throw error; }
      if (!value.automatic) { clearTimeout(captureTimer); captureTimer = null; captureSince = 0; }
      if (!value.autoStart || !value.startupPrompt) await clearStartupOffer();
      await scheduleLibraryBackup(value.backupInterval, resetBackup);
      broadcast('settings'); return value;
    }
    case 'driveSync': return driveSync.command(data);
    case 'syncLinks': return transaction('readonly', async db=>{
      const folders=new Map((await db.all('folder')).filter(r=>!r.deletedAt).map(r=>[r.id,r.title]));
      return (await db.all('link')).filter(r=>!r.deletedAt).map(({id,url,title,folderId,rev,favorite,note})=>
        ({id,url,title,folderId,rev,favorite,hasNote:!!note,folder:folders.get(folderId)||'미분류'}));
    });
    case 'fullDiskBackup': return writeFullBackup(data.retry ? 'retry' : 'manual');
    case 'export': return exportLibrary(data);
    case 'import': {
      const result = await importRecords(data.raw, data.apply, data.keepDuplicates, {
        mode: data.mode,
        duplicates: data.duplicates,
        restoreSettings: data.restoreSettings === true,
        restoreSecretVault: data.restoreSecretVault !== false,
        overwriteSecretVault: data.overwriteSecretVault === true,
        restoreClosedTabs: data.restoreClosedTabs !== false,
      });
      if (data.apply) broadcast();
      return result;
    }
    case 'restoredClosedTabs': {
      if (data.command === 'clear') {
        await chrome.storage.local.remove(RESTORED_CLOSED_URLS_KEY);
        return { urls: [] };
      }
      const res = await chrome.storage.local.get(RESTORED_CLOSED_URLS_KEY);
      return { urls: Array.isArray(res?.[RESTORED_CLOSED_URLS_KEY]) ? res[RESTORED_CLOSED_URLS_KEY] : [] };
    }
    case 'undoProtect': { const result = await undoLastProtect(); broadcast(); return result; }
    case 'trashMany': { const result = await trashMany(data.items); broadcast(); return result; }
    case 'restoreMany': { const result = await restoreMany(data.items); broadcast(); return result; }
    case 'bookmarks': return bookmarkTree();
    case 'importLinks': {
      if (!Array.isArray(data.links) || data.links.length > LIMITS.urls) throw new Error('링크 저장 요청이 너무 큽니다.');
      const preserve = data.preserveFolders === true, root = data.folderId || '';
      const source = Object.hasOwn(BOOKMARK_SOURCES, data.source) ? BOOKMARK_SOURCES[data.source] : undefined;
      const clean = data.links.map(l => cleanLink({ ...l, ...(source ? { source } : {}), folderId: root, archived: !!data.archived, bookmarkPlacement: preserve }));
      const result = await transaction('readwrite', async db => {
        const rootFolder = root ? await db.get(root) : null;
        if (root && (rootFolder?.type !== 'folder' || rootFolder.deletedAt)) throw new Error('저장할 폴더가 삭제되었습니다. 다른 폴더를 선택하세요.');
        const newRecords = [], now = Date.now();
        let added = 0, updated = 0, foldersAdded = 0, elsewhere = 0, savedHere = false;
        const destination = source && root && !preserve ? folderScope((await db.all('folder')).filter(f => !f.deletedAt), root) : null;
        if (preserve) {
          const folders = new Map((await db.all('folder')).filter(f => !f.deletedAt).map(folder => [folderIdentity(folder), folder.id]));
          const resolve = (sourceFolders = []) => {
            if (!Array.isArray(sourceFolders)) throw new Error('원본 폴더 정보가 올바르지 않습니다.');
            let parentId = root;
            for (const part of sourceFolders) {
              const folder = cleanFolder({ ...part, parentId });
              const key = folderIdentity(folder);
              if (!folders.has(key)) {
                const id = uid();
                folders.set(key, id); foldersAdded++;
                newRecords.push({ ...folder, id, type: 'folder', bookmarkImported: true, createdAt: now, updatedAt: now });
              }
              parentId = folders.get(key);
            }
            return parentId;
          };
          clean.forEach((record, index) => { record.folderId = resolve(data.links[index].sourceFolders); });
          if (Array.isArray(data.folderPaths)) data.folderPaths.forEach(resolve);
        }
        const existing = new Map();
        await Promise.all([...new Set(clean.map(r => r.key))].map(async key => {
          existing.set(key, (await db.urlRecords(key)).filter(r => r.type === 'link' && !r.deletedAt));
        }));
        for (const r of clean) {
          const related = existing.get(r.key), bookmark = isBrowserBookmark(r);
          const matches = related.filter(old => isBrowserBookmark(old) === bookmark);
          const sameSource = old => old.source === r.source && old.sourcePath === r.sourcePath;
          const legacy = old => sameSource(old) && !old.sourceAddedAt && old.title === r.title;
          const here = destination ? matches.filter(old => destination.has(old.folderId)) : matches;
          const match = preserve ? matches.find(old => bookmarkIdentity(old) === bookmarkIdentity(r) || (old.folderId === r.folderId && legacy(old)))
            : here.find(legacy) || here[0] || matches.find(legacy) || matches[0];
          if (match) {
            const outside = destination && !destination.has(match.folderId);
            if (outside) elsewhere++;
            const dates = bookmarkDates(r);
            const missing = Object.fromEntries(Object.entries(dates).filter(([key]) => !match[key]));
            if (sameSource(match) && Object.keys(missing).length && !newRecords.includes(match)) {
              if (preserve) Object.assign(match, { bookmarkPlacement: true, bookmarkTitle: r.bookmarkTitle });
              Object.assign(match, missing, { rev: match.rev + 1, updatedAt: now });
              await db.put(match); updated++;
              if (!outside) savedHere = true;
            }
            continue;
          }
          const record = { ...r, id: uid(), type: 'link', rev: 1, createdAt: now, updatedAt: now, deletedAt: null };
          related.push(record); newRecords.push(record); added++; savedHere = true;
        }
        await db.addAll(newRecords);
        if (source && savedHere) await db.setMeta('recentBookmarkImport', { folderId: root, at: now });
        return { added, updated, skipped: clean.length - added - updated, foldersAdded, elsewhere };
      }); if (result.added || result.updated || result.foldersAdded) broadcast(); return result;
    }
    case 'sessions': return recentlyClosed();
    case 'closedNote': {
      if (!['status','enable','pause','retry'].includes(data.command)) throw new Error('지원하지 않는 메모 작업입니다.');
      const recent = data.command === 'enable' && data.includeRecent
        ? (await recentlyClosed()).reverse().flatMap(item=>item.tabs.map(tab=>tab.url)) : [];
      return closedNote(data.command, recent);
    }
    default: throw new Error('지원하지 않는 요청입니다.');
  }
}
async function startup() {
  const job = await read('__job');
  if (job && ['running', 'paused', 'review'].includes(job.status)) {
    const status = job.pending ? 'review' : 'paused';
    if (job.status !== status) { job.status = status; await writeJob(job); }
  }
  await chrome.alarms.clear('url-drawer-pump');
  const config = await settings();
  if (!config.autoStart || (!config.startupPrompt && !config.autoRestore)) { await clearStartupOffer(); return; }
  const recovery = await recoveryList();
  const latest = recovery.rows.find(r => r.type === 'recovery.manual') || recovery.rows[0];
  if (!latest) { await clearStartupOffer(); return; }
  if (config.startupPrompt) {
    await transaction('readwrite', db => db.setMeta('offeredId', latest.id));
    await chrome.storage.session.set({startupView:'recovery'});
    broadcast('recovery');
  } else await clearStartupOffer();
  if (config.autoRestore && (!job || !['running', 'paused', 'review'].includes(job.status))) {
    await chrome.storage.session.set({ startupRestoreId: latest.id });
  }
  await showStartupActions();
}
async function clearStartupOffer() {
  await chrome.storage.session.remove('startupView');
  await transaction('readwrite', async db=>{
    if (await db.meta('offeredId')) await db.setMeta('offeredId',null);
  });
}
async function ensureStartup() {
  if (privateContext) return;
  // Session storage survives worker suspension but resets with a browser/profile restart.
  // This also covers unpacked extensions that load after Chrome's onStartup event.
  if ((await chrome.storage.session.get('runInitialized')).runInitialized) return;
  await startup();
  await chrome.storage.session.set({ runInitialized: true });
}
async function showStartupActions() {
  if (privateContext) return;
  const { startupView, startupRestoreId } = await chrome.storage.session.get(['startupView', 'startupRestoreId']);
  if (!startupView && !startupRestoreId) return;
  const config = await settings();
  const windows = (await chrome.windows.getAll({ windowTypes: ['normal'] })).filter(w => !w.incognito);
  const win = windows.find(w => w.focused) || windows[0];
  if (startupRestoreId) {
    const enabled = config.autoStart && config.autoRestore;
    const job = enabled && win ? await read('__job') : null;
    const record = enabled && win ? await read(startupRestoreId) : null;
    const decision = startupRestoreDecision({
      autoStart: config.autoStart, autoRestore: config.autoRestore, hasWindow: Boolean(win),
      jobStatus: job?.status, hasRecord: Boolean(record)
    });
    if (decision === 'start') {
      try {
        await startJob({ tabs: record.tabs, restore: true, confirmed: true, skipExisting: true, sourceId: record.id, baseWindowId: win.id });
        await chrome.storage.session.remove('startupRestoreId');
      } catch (error) {
        await notifyError(error);
      }
    } else if (decision === 'clear') await chrome.storage.session.remove('startupRestoreId');
  }
  if (!startupView) return;
  if (!config.autoStart || !config.startupPrompt) await clearStartupOffer();
  else if (win) {
    await chrome.storage.session.remove('startupView');
    void openManager('recovery', win.id, {}, { automatic: true }).catch(notifyError);
  }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.event || !message?.action) return;
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) { respond({ ok: false, error: '확장 화면에서만 실행할 수 있습니다.' }); return false; }
  const handle = () => dispatch(message, sender);
  const response = readActions.has(message.action) || message.action === 'openManager' ? handle() : exclusive(handle);
  response.then(value => respond({ ok: true, value }), error => respond({ ok: false, error: error.message || '작업에 실패했습니다.' }));
  return true;
});
chrome.runtime.onInstalled.addListener(() => exclusive(async () => {
  if (privateContext) return;
  await backfillListings().catch(notifyError);
  await setupContextMenus();
  await scheduleLibraryBackup((await settings()).backupInterval);
  const existing = await read('__settings');
  if (!existing) await dispatch({ action: 'settings', data: DEFAULTS });
  requestCapture();
}).catch(notifyError));
chrome.runtime.onStartup.addListener(() => exclusive(async () => { await ensureStartup(); await scheduleLibraryBackup((await settings()).backupInterval); }).catch(notifyError));
chrome.contextMenus.onClicked.addListener((info, tab) => { exclusive(() => handleContextMenu(info, tab)).catch(notifyError); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (!privateContext && area === 'local' && Object.hasOwn(changes, LANGUAGE_STORAGE_KEY)) {
    exclusive(setupContextMenus).catch(notifyError);
  }
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (privateContext) return;
  if (alarm.name === 'url-drawer-pump') schedulePump();
  if (alarm.name === 'url-drawer-backup') exclusive(() => writeFullBackup('alarm')).catch(notifyError);
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === waitingTabId && (change.status === 'complete' || change.discarded)) schedulePump();
});
chrome.tabs.onRemoved.addListener(id => { if (id === waitingTabId) schedulePump(); });
chrome.tabs.onCreated.addListener(requestCapture);
chrome.tabs.onUpdated.addListener((_id, change) => { if (change.url !== undefined || change.pinned !== undefined) requestCapture(); });
chrome.tabs.onMoved.addListener(requestCapture);
chrome.tabs.onAttached.addListener(requestCapture);
chrome.tabs.onRemoved.addListener((_id, info) => {
  if (!info.isWindowClosing) requestCapture();
});
chrome.windows.onRemoved.addListener(windowId => {
  if (privateContext) return;
  exclusive(async () => {
    if (!(await settings()).automatic) return;
    const live = (await chrome.storage.session.get('liveTabs')).liveTabs || [];
    const closed = live.filter(tab => tab.windowId === windowId);
    if (!closed.length) return;
    await saveSnapshot(closed, 'recovery.closed', `닫힌 창 · ${timestamp()}`);
    await chrome.storage.session.set({ liveTabs: live.filter(tab => tab.windowId !== windowId) });
  }).catch(notifyError);
});
chrome.windows.onCreated.addListener(() => exclusive(showStartupActions).catch(notifyError));
// Recover a suspended worker without keeping it alive with a perpetual timer.
exclusive(async () => {
  await repairByteCount().catch(notifyError);
  if (privateContext) return;
  const resumed = await read('__job');
  if (resumed?.status === 'running') waitingTabId = resumed.waitingTabId ?? null;
  await ensureStartup();
  const job = await read('__job');
  if (job?.status === 'running') {
    waitingTabId = job.waitingTabId ?? null;
    await chrome.alarms.create('url-drawer-pump', { periodInMinutes: 0.5 });
    schedulePump();
  } else waitingTabId = null;
  if (job && ['done', 'cancelled'].includes(job.status) && Date.now() - job.updatedAt > 86400000) await transaction('readwrite', db => db.remove('__job'));
}).catch(notifyError);
