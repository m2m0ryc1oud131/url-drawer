export const LIMITS = Object.freeze({ input: 1024 * 1024, urls: 1000, data: 24 * 1024 * 1024, recovery: 3 * 1024 * 1024, backup: 32 * 1024 * 1024 });
export const bytes = value => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).length;
export const uid = () => crypto.randomUUID();
export const OPENING_DEFAULTS = Object.freeze({ tabDelayMs: 500, waitForTabLoad: true, openTarget: 'current' });
export const OPEN_TARGETS = Object.freeze({ current: '현재 창에 새 탭 추가', reuse: '기존 웹 탭 사용', new: '새 창에 열기' });
export const DRAWER_DEFAULTS = Object.freeze({automatic:false, autoStart:false, startupPrompt:true, autoRestore:false, multipleDrawerTabs:false, preserveBookmarkFolders:true, backupInterval:'off', duplicatePolicy:'skip'});
export const BOOKMARK_SOURCES = Object.freeze({ file: '브라우저 북마크 HTML', current: '북마크' });
export const isBrowserBookmark = record => record.bookmarkPlacement === true || record.source === BOOKMARK_SOURCES.file || record.source === BOOKMARK_SOURCES.current;
export const ARCHIVE_OPTIONS_DEFAULTS = Object.freeze({ deferred: true, 'linked-media': false, mhtml: false, review: false });
export function archiveOptions(saved, updates = null) {
  const values = { ...ARCHIVE_OPTIONS_DEFAULTS };
  for (const key of Object.keys(values)) if (typeof saved?.[key] === 'boolean') values[key] = saved[key];
  if (updates !== null) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('보관 옵션 형식이 올바르지 않습니다.');
    for (const [key, value] of Object.entries(updates)) {
      if (!Object.hasOwn(values, key) || typeof value !== 'boolean') throw new Error('보관 옵션 값이 올바르지 않습니다.');
      values[key] = value;
    }
  }
  return values;
}
export const TAB_LOAD_TIMEOUT_MS = 20000;
export function validTabDelay(value) {
  return Number.isInteger(value) && value >= 250 && value <= 10000 && value % 250 === 0;
}
export function validOpenTarget(value) {
  return typeof value === 'string' && Object.hasOwn(OPEN_TARGETS, value);
}
export function validTabBatch(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}
export function openingSettings(value) {
  return {
    tabDelayMs: validTabDelay(value?.tabDelayMs) ? value.tabDelayMs : OPENING_DEFAULTS.tabDelayMs,
    waitForTabLoad: typeof value?.waitForTabLoad === 'boolean' ? value.waitForTabLoad : OPENING_DEFAULTS.waitForTabLoad,
    openTarget: validOpenTarget(value?.openTarget) ? value.openTarget : OPENING_DEFAULTS.openTarget,
    tabBatch: validTabBatch(value?.tabBatch) ? value.tabBatch : 1
  };
}
export function compareSavedGroups(a, b) {
  const aOrder = a.collectionOrder ?? -1, bOrder = b.collectionOrder ?? -1;
  return aOrder - bOrder || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export function urlInfo(raw, allowBare = false) {
  let input = String(raw ?? '').trim();
  if (!input || input.length > 16384) throw new Error('주소가 비어 있거나 너무 깁니다.');
  if (allowBare && !/^[a-z][a-z\d+.-]*:/i.test(input)) {
    if (!/^(?:localhost|(?:[\p{L}\d-]+\.)+[\p{L}\d-]+)(?::\d+)?(?:[/?#][^\s]*)?$/u.test(input)) throw new Error('올바른 HTTP(S) 주소를 입력하세요.');
    input = `https://${input}`;
  }
  let parsed;
  try { parsed = new URL(input); } catch { throw new Error('올바르지 않은 주소입니다.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) throw new Error('HTTP(S) 주소만 지원합니다.');
  if (parsed.username || parsed.password) throw new Error('아이디·비밀번호가 포함된 주소는 지원하지 않습니다.');
  if (/\s/.test(input)) throw new Error('주소에 공백이 있습니다.');
  return { url: parsed.href, key: parsed.href, host: parsed.host };
}
export function parseUrls(input, dedupe = true) {
  if (bytes(input) > LIMITS.input) throw new Error('입력은 1MB 이하로 나누어 넣어주세요.');
  const valid = [], invalid = [], seen = new Set();
  let duplicates = 0, candidates = 0;
  for (const line of String(input).split(/\r?\n/)) {
    const clean = line.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '');
    if (!clean) continue;
    // Whitespace boundaries preserve commas, parentheses, queries and fragments inside URLs.
    const tokens = clean.match(/https?:\/\/[^\s<>"`]+/gi) ?? clean.split(/\s+/);
    for (const token of tokens) {
      if (++candidates > LIMITS.urls) throw new Error('한 번에 URL 후보 1,000개까지 처리할 수 있습니다.');
      try {
        const item = urlInfo(token, tokens.length === 1);
        if (dedupe && seen.has(item.key)) { duplicates++; continue; }
        seen.add(item.key);
        valid.push({ ...item, ambiguous: /[.,;!?)]$/.test(token) });
      } catch (error) { invalid.push({ input: token.slice(0, 200), reason: error.message }); }
    }
  }
  return { valid, invalid, duplicates };
}
export function contextUrls(info, tab = {}, allowIncognito = false) {
  if (tab.incognito && !allowIncognito) return [];
  const urls = info.linkUrl ? [urlInfo(info.linkUrl)] : info.srcUrl ? [urlInfo(info.srcUrl)] : info.selectionText ? parseUrls(info.selectionText).valid : [{ ...urlInfo(info.pageUrl || tab.url), title:tab.title }];
  if (!urls.length) throw new Error('선택한 텍스트에서 HTTP(S) 주소를 찾지 못했습니다.');
  return urls;
}
export function safeText(value, max, label) {
  const text = String(value ?? '');
  if (text.length > max) throw new Error(`${label}은 ${max.toLocaleString()}자까지 입력할 수 있습니다.`);
  return text;
}
export function cleanLink(data) {
  const info = urlInfo(data.url, true);
  const bookmark = isBrowserBookmark(data);
  const tags = (Array.isArray(data.tags) ? data.tags : String(data.tags ?? '').split(',')).map(t => safeText(t.trim(), 30, '태그')).filter(Boolean);
  if (tags.length > 10) throw new Error('태그는 10개까지 지정할 수 있습니다.');
  const category = data.category ? safeText(String(data.category).replace(/[\r\n\t]+/g, ' ').trim(), 40, '카테고리') : '';
  return {
    url: info.url, key: info.key, title: safeText(data.title || info.host, 200, '제목'), note: safeText(data.note, 10000, '메모'),
    tags: [...new Set(tags)], folderId: String(data.folderId ?? ''), archived: !bookmark && !!data.archived, favorite: !bookmark && !!data.favorite,
    source: safeText(data.source || '직접 입력', 200, '출처'), sourcePath: safeText(data.sourcePath, 1000, '원본 경로'),
    ...(category ? { category } : {}),
    ...bookmarkDates(data),
    ...(data.bookmarkPlacement === true ? { bookmarkPlacement: true, bookmarkTitle: safeText(data.bookmarkTitle || data.title || info.host, 200, '원본 제목') } : {}),
    ...(data.tabState ? {tabState:cleanTabState(data.tabState)} : {})
  };
}
export function bookmarkDates(data) {
  const valid = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
  return Object.fromEntries(['sourceAddedAt', 'sourceModifiedAt'].filter(key => valid(data[key])).map(key => [key, data[key]]));
}
export function bookmarkTimestamp(value) {
  if (!/^\d{1,15}$/.test(value ?? '')) return undefined;
  const time = Number(value) * (value.length < 12 ? 1000 : 1);
  return bookmarkDates({ sourceAddedAt: time }).sourceAddedAt;
}
export function cleanFolder(data) {
  const title = safeText(data.title, 200, '폴더 이름');
  if (!title.trim()) throw new Error('폴더 이름을 입력하세요.');
  return { title, ...(data.parentId ? { parentId: safeText(data.parentId, 100, '상위 폴더 ID') } : {}),
    ...(data.bookmarkImported === true ? { bookmarkImported: true } : {}),
    ...(data.bookmarkFolder === true ? { bookmarkFolder: true } : {}),
    ...(data.bookmarkImported === true && data.bookmarkTitle ? { bookmarkTitle: safeText(data.bookmarkTitle, 200, '원본 폴더 이름') } : {}),
    ...(Number.isSafeInteger(data.bookmarkOrdinal) && data.bookmarkOrdinal > 0 ? { bookmarkOrdinal: data.bookmarkOrdinal } : {}), ...bookmarkDates(data) };
}
export const folderIdentity = (folder, parentId = folder.parentId || '') => JSON.stringify([parentId, folder.bookmarkTitle || folder.title, folder.bookmarkOrdinal || 0]);
export const bookmarkIdentity = (link, folderId = link.folderId || '') => JSON.stringify([link.key, folderId, link.sourceAddedAt ?? null, link.bookmarkTitle || link.title]);
export function folderHierarchy(folders) {
  const ids = new Set(folders.map(folder => folder.id)), children = new Map();
  for (const folder of folders) {
    const parent = ids.has(folder.parentId) ? folder.parentId : '';
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(folder);
  }
  const result = [], stack = (children.get('') || []).slice().reverse().map(folder => ({ folder, depth: 0 }));
  while (stack.length) {
    const next = stack.pop();
    result.push(next);
    const nested = children.get(next.folder.id) || [];
    for (let i = nested.length - 1; i >= 0; i--) stack.push({ folder: nested[i], depth: next.depth + 1 });
  }
  if (result.length !== folders.length) throw new Error('폴더 연결이 잘못되었습니다.');
  return result;
}
export function folderScope(folders, rootId) {
  const ids = new Set([rootId]);
  for (const {folder} of folderHierarchy(folders)) {
    if (ids.has(folder.parentId)) ids.add(folder.id);
  }
  return ids;
}
function cleanTabState(data) {
  const result = {pinned:!!data.pinned};
  for (const key of ['windowOrder','index','order']) {
    if (!Number.isInteger(data[key]) || data[key]<0 || data[key]>100000) throw new Error('저장된 탭 순서가 올바르지 않습니다.');
    result[key] = data[key];
  }
  return result;
}
export function cleanTab(data) {
  return { url: urlInfo(data.url).url, title: safeText(data.title || new URL(data.url).host, 200, '탭 제목'), note: safeText(data.note, 10000, '탭 메모'), pinned: !!data.pinned, windowOrder: Number.isInteger(data.windowOrder) ? data.windowOrder : 0, index: Number.isInteger(data.index) ? data.index : 0 };
}
export function cleanGroup(data) {
  if (!Array.isArray(data.tabs) || !data.tabs.length || data.tabs.length > LIMITS.urls) throw new Error('탭 묶음은 1~1,000개 URL이어야 합니다.');
  const category = data.category ? safeText(String(data.category).replace(/[\r\n\t]+/g, ' ').trim(), 40, '카테고리') : '';
  return { title: safeText(data.title || `탭 묶음 ${new Date().toLocaleString('ko-KR')}`, 200, '이름'), note: safeText(data.note, 10000, '메모'), tabs: data.tabs.map(cleanTab),
    ...(category ? { category } : {}),
    ...(data.folderId === undefined ? {} : { folderId: safeText(data.folderId, 100, '폴더 ID') }) };
}
export function appendGroupTabs(existing, incoming, dedupe = true) {
  if (!Array.isArray(incoming) || !incoming.length || incoming.length > LIMITS.urls) throw new Error('추가할 탭은 1~1,000개여야 합니다.');
  const tabs = existing.map(cleanTab), seen = new Set(tabs.map(t => t.url));
  let added = 0, skipped = 0;
  for (const value of incoming) {
    const tab = cleanTab(value);
    if (dedupe && seen.has(tab.url)) { skipped++; continue; }
    tabs.push(tab); seen.add(tab.url); added++;
  }
  if (tabs.length > LIMITS.urls) throw new Error('추가하면 묶음의 탭이 1,000개를 넘습니다. 다른 묶음으로 나누어 저장하세요.');
  return { tabs, added, skipped };
}
export function groupOrder(tabs, mode) {
  const order=tabs.map((_,index)=>index);
  if(mode==='reverse')return order.reverse();
  if(!['title','site','url'].includes(mode))throw new Error('정렬 방식을 선택하세요.');
  const value=tab=>{
    if(mode==='site'){try{return new URL(tab.url).host;}catch{return String(tab.url||'');}}
    return mode==='title'?tab.title:tab.url;
  };
  return order.sort((a,b)=>String(value(tabs[a])).localeCompare(String(value(tabs[b])),'ko',{numeric:true,sensitivity:'base'})||a-b);
}
export function moveTabOrder(length, from, to) {
  if(!Number.isInteger(length)||length<1||!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<0||from>=length||to>=length)throw new Error('옮길 탭의 위치가 올바르지 않습니다.');
  const order=Array.from({length},(_,i)=>i),[moved]=order.splice(from,1);order.splice(to,0,moved);return order;
}
export function tabDropOrder(length, from, slot) {
  if(!Number.isInteger(slot)||slot<0||slot>length)throw new Error('놓을 위치가 올바르지 않습니다.');
  return moveTabOrder(length,from,slot>from?slot-1:slot);
}
export function isLocalUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') return true;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost') || host.endsWith('.local');
  } catch { return false; }
}
export function groupTabIndices(tabs, query='', scope='') {
  const needle=String(query||'').trim().toLocaleLowerCase();
  const place = scope === 'local' || scope === 'web' ? scope : '';
  return tabs.flatMap((tab, index) => {
    const local = isLocalUrl(tab.url);
    if (place === 'local' && !local) return [];
    if (place === 'web' && local) return [];
    if (needle && ![tab.title, tab.url, tab.note].join('\n').toLocaleLowerCase().includes(needle)) return [];
    return [index];
  });
}
export function tabAddress(tab) {
  return /^https?:\/\//i.test(tab?.pendingUrl || '') ? tab.pendingUrl : tab?.url || tab?.pendingUrl || '';
}
export function collectTabs(tabs, baseWindowId, all = false, incognito = false) {
  const rows = [], excluded = [];
  const sorted = [...tabs].sort((a, b) => (a.windowId === baseWindowId ? -1 : a.windowId) - (b.windowId === baseWindowId ? -1 : b.windowId) || a.index - b.index);
  for (const tab of sorted) {
    if (!all && tab.windowId !== baseWindowId) continue;
    try {
      if (Boolean(tab.incognito) !== incognito) throw new Error(tab.incognito ? '시크릿 탭' : '일반 탭');
      const info = urlInfo(tabAddress(tab));
      rows.push({ id: tab.id, windowId: tab.windowId, index: tab.index, pinned: !!tab.pinned, title: String(tab.title || info.host).slice(0, 200), ...info });
    } catch (error) { excluded.push({ title: String(tab.title || '탭').slice(0, 100), reason: error.message }); }
  }
  return { rows, excluded };
}
export function copyText(rows, dedupe = false) {
  const urls = rows.map(t => urlInfo(t.url).url);
  return (dedupe ? [...new Set(urls)] : urls).join('\n');
}
export function summarizeTabRows(rows) {
  const web = rows.filter(r => r.savable), unique = new Set(web.map(r => r.key)), domains = new Map();
  for (const row of web) domains.set(row.host, (domains.get(row.host) || 0) + 1);
  return { total: rows.length, web: web.length, unique: unique.size, duplicates: web.length - unique.size, other: rows.length - web.length, windows: new Set(rows.map(r => r.windowId)).size, domains: [...domains].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host)) };
}
export function buildTabOverview(tabs, baseWindowId, incognito = false) {
  const sorted = tabs.filter(t => Boolean(t.incognito) === incognito).sort((a, b) => (a.windowId === baseWindowId ? -1 : a.windowId) - (b.windowId === baseWindowId ? -1 : b.windowId) || a.index - b.index);
  const windows = [...new Set(sorted.map(t => t.windowId))];
  const rows = sorted.map(t => {
    const row = { id: t.id, windowId: t.windowId, windowNumber: windows.indexOf(t.windowId) + 1, index: t.index, active: !!t.active, pinned: !!t.pinned, title: String(t.title || '제목 없는 탭').slice(0, 200), url: tabAddress(t).slice(0, 16384), savable: false };
    try { const info = urlInfo(row.url); Object.assign(row, info, { savable: true }); if (!t.title) row.title = info.host; }
    catch (error) { row.reason = error.message; }
    return row;
  });
  return { rows, current: summarizeTabRows(rows.filter(r => r.windowId === baseWindowId)), all: summarizeTabRows(rows), baseWindowId };
}
export function withoutExisting(tabs, existing, enabled) {
  if (!enabled) return { tabs, skipped: 0 };
  const counts = new Map();
  for (const tab of existing) counts.set(tab.url, (counts.get(tab.url) || 0) + 1);
  let skipped = 0;
  return { tabs: tabs.filter(tab => {
    const n = counts.get(tab.url) || 0;
    if (!n) return true;
    counts.set(tab.url, n - 1); skipped++; return false;
  }), skipped };
}
export async function fingerprint(tabs) {
  const data = new TextEncoder().encode(JSON.stringify(tabs));
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
export function matchRecord(record, options) {
  const view = options.view || 'inbox';
  if (view === 'trash' ? !record.deletedAt : !!record.deletedAt) return false;
  if (options.folderIds ? !options.folderIds.has(record.folderId) : options.folderId && record.folderId !== options.folderId) return false;
  if (view !== 'trash') {
    const bookmark = record.type === 'link' && isBrowserBookmark(record);
    if (view === 'all-links') {
      if (record.type !== 'link') return false;
    } else {
      if (view === 'saved-bookmarks' ? !bookmark : bookmark) return false;
      if (record.type === 'link') {
        if (view === 'archive' && !record.archived) return false;
        if (view === 'inbox' && (record.archived || record.favorite)) return false;
        if (view === 'favorites' && !record.favorite) return false;
      }
    }
  }
  const q = String(options.q || '').toLocaleLowerCase().trim();
  if (!q) return true;
  const fields = [record.title, record.url, record.note, record.sourcePath, record.category || '', ...(record.tags || [])];
  if (record.tabs) for (const t of record.tabs) fields.push(t.title, t.url, t.note);
  return fields.join('\n').toLocaleLowerCase().includes(q);
}
export function validateBackup(raw) {
  if (bytes(raw) > LIMITS.backup) throw new Error('백업 파일은 32MB 이하로 나누어 가져와 주세요.');
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('올바른 JSON 파일이 아닙니다.'); }
  if (!data || data.app !== 'url-drawer' || data.schemaVersion !== 1 || !Array.isArray(data.records)) throw new Error('URL 서랍 v1 백업 형식이 아닙니다.');
  const ids = new Set();
  const records = data.records.map(record => {
    if (!record || typeof record.id !== 'string' || !record.id || record.id.startsWith('__') || record.id.length > 100 || ids.has(record.id)) throw new Error('백업의 항목 ID가 잘못되었거나 중복되었습니다.');
    ids.add(record.id);
    let clean;
    if (record.type === 'link') clean = cleanLink(record);
    else if (record.type === 'group') {
      clean = cleanGroup(record);
      if (Number.isSafeInteger(record.collectionOrder) && record.collectionOrder >= 0) clean.collectionOrder = record.collectionOrder;
    }
    else if (record.type === 'folder') clean = cleanFolder(record);
    else throw new Error('지원하지 않는 항목 종류입니다.');
    return { ...clean, id: record.id, type: record.type, createdAt: Number(record.createdAt) || Date.now(), updatedAt: Number(record.updatedAt) || Date.now(), deletedAt: Number(record.deletedAt) || null, rev: 1 };
  });
  folderHierarchy(records.filter(record => record.type === 'folder'));
  return records;
}
export function backupTabs(records, scope = 'groups', dedupe = false) {
  const active = records.filter(record=>!record.deletedAt);
  let tabs = [];
  for (const record of active) {
    if (record.type==='group' && (scope==='groups' || scope==='all' || scope===`group:${record.id}`)) tabs.push(...record.tabs.map(cleanTab));
  }
  if(scope==='links'||scope==='all'){
    const links=active.filter(record=>record.type==='link').map((record,index)=>({record,index})).sort((a,b)=>(a.record.folderId||'').localeCompare(b.record.folderId||'')||(a.record.tabState?.order??Number.MAX_SAFE_INTEGER)-(b.record.tabState?.order??Number.MAX_SAFE_INTEGER)||a.index-b.index);
    for(const {record} of links)tabs.push(cleanTab({...record.tabState,url:record.url,title:record.title,note:record.note}));
  }
  if (dedupe) { const seen=new Set(); tabs=tabs.filter(tab=>{if(seen.has(tab.url))return false;seen.add(tab.url);return true;}); }
  if (tabs.length>LIMITS.urls) throw new Error('복원 대상이 1,000개를 넘습니다. 탭 묶음을 하나씩 선택해주세요.');
  if (!tabs.length) throw new Error('복원할 탭이 없습니다. 휴지통 항목은 제외합니다.');
  return tabs;
}
