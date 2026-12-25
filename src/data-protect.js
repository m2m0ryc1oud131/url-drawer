import { LIMITS, bytes, canonical, cleanGroup, cleanLink, fingerprint, uid, validateBackup, folderHierarchy, folderIdentity, bookmarkIdentity, isBrowserBookmark } from './core.js';
import { validateBackupExtras } from './full-snapshot.js';

const SECRET_KEYS = new Set(['password', 'secret', 'master', 'masterPassword', 'passphrase', 'credentials', 'token']);

export function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  const copy = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEYS.has(key)) continue;
    copy[key] = redactSecrets(child);
  }
  return copy;
}

export function backupAlarmMinutes(interval) {
  if (interval === 'daily') return 24 * 60;
  if (interval === 'weekly') return 7 * 24 * 60;
  return null;
}

export async function generationSummary(records) {
  const summary = [];
  for (const record of records) {
    summary.push({ id: record.id, updatedAt: record.updatedAt || 0, hash: await fingerprint(canonical(redactSecrets(record))) });
  }
  return summary;
}

export async function changedRecords(summary, records) {
  const previous = new Map((summary || []).map(item => [item.id, item.hash]));
  const changed = [];
  const seen = new Set();
  for (const record of records) {
    seen.add(record.id);
    if (previous.get(record.id) !== await fingerprint(canonical(redactSecrets(record)))) changed.push(record);
  }
  return { changed, removedIds: [...previous.keys()].filter(id => !seen.has(id)) };
}

export async function sealBackup(records, { kind = 'full', exportedAt = new Date().toISOString(), baseName = '', baseIntegrity = '', removedIds = [], extras = null } = {}) {
  const payload = {
    app: 'url-drawer', schemaVersion: 1, kind, exportedAt,
    records: records.map(redactSecrets),
  };
  if (kind === 'incremental') {
    payload.baseName = String(baseName || '');
    payload.baseIntegrity = String(baseIntegrity || '');
    payload.removedIds = removedIds.filter(id => typeof id === 'string');
  }
  if (extras && typeof extras === 'object') {
    payload.extras = await validateBackupExtras(extras);
  }
  const integrity = await fingerprint(canonical(payload));
  const output = { ...payload, integrity };
  if (bytes(output) > LIMITS.backup) throw new Error('백업 한도를 초과했습니다. 항목을 나누어 내보내세요.');
  return output;
}

export async function openBackup(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('손상된 백업 파일입니다. JSON을 읽을 수 없습니다.');
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error('손상된 백업 파일입니다. JSON을 읽을 수 없습니다.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('손상된 백업 파일입니다.');
  if (data.app !== 'url-drawer' || !Array.isArray(data.records)) throw new Error('URL 서랍 백업 파일이 아닙니다.');
  if (data.schemaVersion === 2) throw new Error('다른 컴퓨터로 이전(마이그레이션) 전용 파일입니다. 왼쪽 마이그레이션 탭에서 가져오세요.');
  if (data.schemaVersion !== 1) throw new Error('URL 서랍 v1 백업 형식이 아닙니다.');
  const legacy = data.integrity === undefined;
  if (!legacy) {
    const { integrity, ...payload } = data;
    if (typeof integrity !== 'string' || await fingerprint(canonical(payload)) !== integrity) throw new Error('손상된 백업 파일입니다. 무결성 검사가 실패했습니다.');
  }
  const records = validateBackup(JSON.stringify({ app: 'url-drawer', schemaVersion: 1, records: data.records }));
  const extras = data.extras !== undefined ? await validateBackupExtras(data.extras) : null;
  return {
    records,
    extras,
    kind: data.kind === 'incremental' ? 'incremental' : 'full',
    legacy,
    removedIds: Array.isArray(data.removedIds) ? data.removedIds.filter(id => typeof id === 'string') : [],
    baseIntegrity: typeof data.baseIntegrity === 'string' ? data.baseIntegrity : '',
  };
}

function sameContent(existing, incoming) {
  if (!existing || existing.type !== incoming.type) return false;
  try {
    const left = existing.type === 'link' ? cleanLink(existing) : existing.type === 'group' ? cleanGroup(existing) : { title: existing.title, parentId: existing.parentId || '' };
    const right = incoming.type === 'link' ? cleanLink(incoming) : incoming.type === 'group' ? cleanGroup(incoming) : { title: incoming.title, parentId: incoming.parentId || '' };
    return canonical(left) === canonical(right) && !!existing.deletedAt === !!incoming.deletedAt;
  } catch {
    return false;
  }
}

function projectUpdate(existing, incoming) {
  const clean = incoming.type === 'link' ? cleanLink(incoming) : cleanGroup(incoming);
  return {
    ...existing, ...clean, id: existing.id, type: existing.type, createdAt: existing.createdAt,
    rev: (existing.rev || 0) + 1, updatedAt: existing.updatedAt, deletedAt: existing.deletedAt || null,
  };
}

export function planLibraryImport(existing, incoming, { mode = 'merge', duplicates = 'skip' } = {}) {
  if (!['merge', 'update'].includes(mode)) throw new Error('가져오기 방식을 선택하세요.');
  if (!['skip', 'keep', 'newer'].includes(duplicates)) throw new Error('중복 URL 처리 방식을 선택하세요.');
  const folders = existing.filter(record => record.type === 'folder');
  const links = existing.filter(record => record.type === 'link' && !record.deletedAt);
  const groups = existing.filter(record => record.type === 'group');
  const existingById = new Map(existing.map(record => [record.id, record]));
  const seenIds = new Set(existingById.keys());
  const linkKeys = new Set(links.filter(record => !isBrowserBookmark(record)).map(record => record.key));
  const bookmarkUrls = new Set(links.filter(isBrowserBookmark).map(record => record.key));
  const bookmarkKeys = new Set(links.filter(isBrowserBookmark).map(record => bookmarkIdentity(record)));
  const linkByIdentity = new Map();
  for (const link of links) {
    const identity = link.bookmarkPlacement ? `place:${bookmarkIdentity(link)}` : `${isBrowserBookmark(link) ? 'bookmark' : 'link'}:${link.key}`;
    const previous = linkByIdentity.get(identity);
    if (!previous || (link.updatedAt || 0) > (previous.updatedAt || 0)) linkByIdentity.set(identity, link);
  }
  const signatureOf = record => JSON.stringify([record.title, record.note, record.tabs, record.deletedAt, record.folderId || '']);
  const signatures = new Set(groups.map(signatureOf));
  const folderMap = new Map();
  const folderIds = new Set(folders.map(folder => folder.id));
  const foldersByName = new Map(folders.map(folder => [folderIdentity(folder), folder.id]));
  const added = [];
  const updates = [];
  let skipped = 0;
  for (const { folder } of folderHierarchy(incoming.filter(record => record.type === 'folder'))) {
    const parentId = folderMap.get(folder.parentId) || (folderIds.has(folder.parentId) ? folder.parentId : '');
    const key = folderIdentity(folder, parentId);
    const match = foldersByName.get(key);
    if (match) { folderMap.set(folder.id, match); skipped++; continue; }
    const id = seenIds.has(folder.id) ? uid() : folder.id;
    const next = { ...folder, id };
    if (parentId) next.parentId = parentId; else delete next.parentId;
    added.push(next); folderMap.set(folder.id, id); foldersByName.set(key, id); folderIds.add(id); seenIds.add(id);
  }
  for (const original of incoming.filter(record => record.type !== 'folder')) {
    const record = { ...original };
    if (record.folderId) record.folderId = folderMap.get(record.folderId) || (folderIds.has(record.folderId) ? record.folderId : '');
    if (record.type === 'link' && !record.deletedAt) {
      const identity = record.bookmarkPlacement ? `place:${bookmarkIdentity(record)}` : `${isBrowserBookmark(record) ? 'bookmark' : 'link'}:${record.key}`;
      const match = linkByIdentity.get(identity);
      const duplicate = record.bookmarkPlacement ? bookmarkKeys.has(bookmarkIdentity(record)) : (isBrowserBookmark(record) ? bookmarkUrls : linkKeys).has(record.key);
      if (duplicates !== 'keep' && duplicate && match?.id !== record.id) {
        if (duplicates === 'newer' && match && Number(record.updatedAt) > Number(match.updatedAt) && !sameContent(match, record)) updates.push({ before: match, incoming: record });
        else skipped++;
        continue;
      }
    } else if (record.type !== 'link') {
      const signature = signatureOf(record);
      if (signatures.has(signature)) { skipped++; continue; }
      signatures.add(signature);
    }
    const identical = existingById.get(record.id);
    if (identical && sameContent(identical, record)) { skipped++; continue; }
    if (mode === 'update' && identical && ['link', 'group'].includes(identical.type) && identical.type === record.type) {
      if (Number(record.updatedAt) >= Number(identical.updatedAt)) updates.push({ before: identical, incoming: record });
      else skipped++;
      continue;
    }
    if (seenIds.has(record.id)) record.id = uid();
    seenIds.add(record.id);
    added.push(record);
    if (record.type === 'link' && !record.deletedAt) {
      if (isBrowserBookmark(record)) { bookmarkUrls.add(record.key); bookmarkKeys.add(bookmarkIdentity(record)); }
      else linkKeys.add(record.key);
    }
  }
  const projected = updates.map(update => projectUpdate(update.before, update.incoming));
  const delta = added.reduce((sum, record) => sum + bytes(record), 0) + projected.reduce((sum, record, index) => sum + bytes(record) - bytes(updates[index].before), 0);
  return { added, updates, skipped, total: incoming.length, delta };
}

export function roomForImport(used, delta) {
  if (used + delta > LIMITS.data) throw new Error('가져오면 저장 공간 24MB를 넘습니다. 기존 자료는 그대로 두었습니다.');
}

export function versionEntry(file) {
  return {
    name: file.name, bytes: file.bytes, at: file.at, kind: file.kind || 'full', integrity: file.integrity || '',
  };
}

export function appendVersionList(current, entry) {
  const list = Array.isArray(current) ? current.filter(item => item && typeof item.name === 'string') : [];
  list.push(entry);
  return list.slice(-50);
}
