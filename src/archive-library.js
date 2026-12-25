import { localConfig, storeLocalConfig } from './local-backup.js';
import { DirectoryWriter, archiveFile, safeArchivePath } from './directory-writer.js';
import { ARCHIVE_LIMITS, archiveMemoBody, archiveMemoMarkdown, saveArchive } from './archive.js';
import { decryptArchivePasswords, deriveArchiveKey, encryptArchivePasswords, legacyPasswordRecord, passwordFileIds, passwordFileVersion, passwordRecord } from './archive-vault.js';
import { rpc } from './ui.js';
import { validateMigration } from './migration.js';
import { crc32 } from './zip.js';
import { bytes, safeText, urlInfo, LIMITS } from './core.js';
import { archiveLockName, withRegularArchiveLock } from './private-drawer-bridge.js';

const privateContext = Boolean(globalThis.chrome?.extension?.inIncognitoContext);
const regularFolder = 'url-drawer-data', privateFolder = 'url-drawer-private-data';
const DATA_FOLDER = privateContext ? privateFolder : regularFolder, MAX_ENTRIES = 2000;
const EDITS_FILE = 'archive-edits.json';
const PASSWORD_FILE = 'archive-passwords.json';
const NOTE_FILE = 'NOTE.md';
const localLock = (action, signal) => navigator.locks.request(archiveLockName, signal ? { signal } : {}, action);
const lock = (action, signal) => localLock(()=>privateConfig?.shared ? withRegularArchiveLock(action,signal) : action(),signal);
// Reading a FileSystemHandle from IndexedDB can crash Chromium in incognito.
let privateConfig = null;
export const libraryConfig = async () => privateContext ? privateConfig : await localConfig('archive-library') || null;
export async function libraryPermission(config, prompt = false) {
  if (!config?.handle) throw new Error('아카이브 폴더를 먼저 연결하세요. 선택한 폴더 아래에 오프라인 보관본이 저장됩니다.');
  if (await config.handle[prompt ? 'requestPermission' : 'queryPermission']({ mode: 'readwrite' }) !== 'granted') throw new Error('아카이브 폴더 접근 허용이 필요합니다.');
  return config;
}
async function readJson(directory, name, limit = 10 * 1024 ** 2) {
  const file = await (await directory.getFileHandle(name)).getFile();
  if (file.size > limit) throw new Error(`${name} 크기 제한 초과`);
  return JSON.parse(await file.text());
}
async function readTransfer(directory) {
  const file = await (await directory.getFileHandle('transfer.json')).getFile();
  if (file.size > LIMITS.backup) throw new Error('이전 자료 32MB 상한 초과');
  return file.text();
}
export async function writeJson(directory, name, value) {
  const text = JSON.stringify(value);
  const limit = name === 'transfer.json' ? LIMITS.backup : 10 * 1024 ** 2;
  if (text.length > limit || bytes(text) > limit) throw new Error(`${name} 크기 제한 초과`);
  await writeText(directory, name, text);
}
async function writeText(directory, name, text) {
  const file = await directory.getFileHandle(name, { create: true }), writer = await file.createWritable();
  try { await writer.write(text); await writer.close(); } catch (error) { await writer.abort().catch(() => {}); throw error; }
  if (await (await file.getFile()).text() !== text) throw new Error(`${name} 저장 검증 실패`);
}
function cleanEntry(entry) {
  if (!entry || !/^[a-f0-9-]{36}$/.test(entry.id) || typeof entry.title !== 'string' || entry.title.length > 200 || !/^https?:\/\//i.test(entry.url)
    || !Number.isSafeInteger(entry.createdAt) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw new Error('아카이브 목록 항목이 올바르지 않습니다.');
  return { id: entry.id, title: entry.title, url: urlInfo(entry.url).url, createdAt: entry.createdAt, bytes: entry.bytes,
    saved: Number(entry.saved) || 0, failed: Number(entry.failed) || 0, excluded: Number(entry.excluded) || 0 };
}
async function captureIndex(config) {
  const data = await readJson(config.handle, 'library.json');
  if (data.app !== 'url-drawer-library' || data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > MAX_ENTRIES) throw new Error('URL 서랍 아카이브 목록이 아닙니다.');
  const entries = data.entries.map(cleanEntry);
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error('중복 아카이브 ID가 있습니다.');
  return { ...data, entries };
}
async function archiveEdits(config) {
  let data;
  try { data = await readJson(config.handle, EDITS_FILE); }
  catch (error) { if (error.name === 'NotFoundError') return new Map(); throw error; }
  if (data?.app !== 'url-drawer-archive-edits' || data.version !== 1 || !Array.isArray(data.edits) || data.edits.length > MAX_ENTRIES) {
    throw new Error('아카이브 변경 내역 파일이 올바르지 않습니다.');
  }
  const edits = new Map();
  for (const edit of data.edits) {
    if (!edit || !/^[a-f0-9-]{36}$/.test(edit.id) || edits.has(edit.id) || typeof edit.title !== 'string' || typeof edit.note !== 'string'
      || !Number.isSafeInteger(edit.updatedAt) || edit.updatedAt <= 0 || !Number.isSafeInteger(edit.deletedAt) || edit.deletedAt < 0) {
      throw new Error('아카이브 변경 내역에 잘못된 항목이 있습니다.');
    }
    const memo = typeof edit.memo === 'string' ? edit.memo : edit.note;
    const password = safeText(edit.password || '', 500, '비밀번호');
    edits.set(edit.id, {
      id: edit.id, title: safeText(edit.title, 200, '제목'), note: safeText(edit.note, 20000, '메모'),
      memo: safeText(memo, 20000, '메모'), ...(password ? { password } : {}),
      updatedAt: edit.updatedAt, deletedAt: edit.deletedAt,
    });
  }
  return edits;
}
const writeEdits = (config, edits) => writeJson(config.handle, EDITS_FILE, { app: 'url-drawer-archive-edits', version: 1, edits: [...edits.values()] });
async function currentFolder(config) {
  await libraryPermission(config);
  const current = await libraryConfig();
  if (!current?.handle || !await current.handle.isSameEntry(config.handle)) throw new Error('연결 폴더가 바뀌었습니다. 목록을 다시 여세요.');
}
export function withLibraryFolder(config, action) {
  return localLock(async () => {
    await currentFolder(config);
    return action(config.handle);
  });
}
async function readPasswordFile(config) {
  try { return await readJson(config.handle, PASSWORD_FILE); }
  catch (error) { if (error.name === 'NotFoundError') return null; throw error; }
}
export async function libraryPasswordInfo(config) {
  await libraryPermission(config);
  const file = await readPasswordFile(config);
  return { exists: Boolean(file), ids: file ? passwordFileIds(file) : [] };
}
export function unlockLibraryPasswords(config, passphrase, create) {
  return lock(async () => {
    await currentFolder(config);
    const file = await readPasswordFile(config);
    if (Boolean(file) === create) throw new Error('비밀번호 금고가 변경되었습니다. 대화상자를 다시 여세요.');
    const credentials = await deriveArchiveKey(passphrase, file);
    const passwords = file ? await decryptArchivePasswords(credentials, file) : {};
    const edits = await archiveEdits(config);
    let migrate = false;
    for (const edit of edits.values()) {
      if (!edit.password) continue;
      if (!Object.hasOwn(passwords, edit.id)) passwords[edit.id] = [legacyPasswordRecord(edit.id, edit.password)];
      delete edit.password;
      migrate = true;
    }
    const persist = async values => writeJson(config.handle, PASSWORD_FILE, await encryptArchivePasswords(credentials, values));
    // Write the encrypted copy before clearing the old fields so a failed write is recoverable.
    if (create || migrate || file.version !== passwordFileVersion) await persist(passwords);
    if (migrate) await writeEdits(config, edits);
    return {
      values: passwords,
      set: (id, previous, next) => lock(async () => {
        await currentFolder(config);
        const index = await libraryIndex(config);
        if (!index.entries.some(entry=>entry.id === id && !entry.deletedAt)) throw new Error('비밀번호를 수정할 수 있는 보관본이 없습니다.');
        const latest = await readPasswordFile(config);
        if (!latest) throw new Error('비밀번호 파일이 이동되었거나 삭제되었습니다.');
        const stored = await decryptArchivePasswords(credentials, latest);
        const list = stored[id] || [];
        const old = previous && list.find(record=>record.id === previous.id);
        if (previous && (!old || old.name !== previous.name || old.secret !== previous.secret)) {
          throw new Error('다른 화면에서 이 비밀번호를 변경했습니다. 다시 잠금을 해제하세요.');
        }
        const record = next ? passwordRecord(old?.id || crypto.randomUUID(),next.name,next.secret) : null;
        const remaining = old ? list.filter(item=>item.id !== old.id) : list;
        const records = record ? [...remaining,record] : remaining;
        if (records.length) stored[id] = records; else delete stored[id];
        await persist(stored);
        return {record, values:stored};
      }),
    };
  });
}
function editsForDisplay(edit) {
  if (!edit) return {};
  const { password, ...metadata } = edit;
  return { ...metadata, hasLegacyPassword: Boolean(password) };
}
export async function libraryIndex(config = null) {
  config ||= await libraryConfig(); await libraryPermission(config);
  const [index, edits] = await Promise.all([captureIndex(config), archiveEdits(config)]);
  return { ...index, entries: index.entries.map(entry => ({ ...entry, ...editsForDisplay(edits.get(entry.id)) })) };
}
const entryFolder = async (config,id) => (await config.handle.getDirectoryHandle('archives')).getDirectoryHandle(id);
async function readNoteFile(directory) {
  try {
    const file = await (await directory.getFileHandle(NOTE_FILE)).getFile();
    if (file.size > 96 * 1024) throw new Error('마크다운 메모가 96KB를 초과합니다.');
    return await file.text();
  } catch (error) { if (error.name === 'NotFoundError') return null; throw error; }
}
export async function readLibraryNote(config, entry) {
  await libraryPermission(config);
  const raw = await readNoteFile(await entryFolder(config, entry.id));
  const memo = raw === null ? entry.memo ?? entry.note ?? '' : archiveMemoBody(raw);
  return { raw, memo };
}
export async function updateLibraryEntry(config, id, expected, changes) {
  return lock(async () => {
    await currentFolder(config);
    const [index, edits] = await Promise.all([captureIndex(config), archiveEdits(config)]);
    const original = index.entries.find(entry => entry.id === id);
    if (!original) throw new Error('아카이브를 목록에서 찾지 못했습니다.');
    const entry = { ...original, ...edits.get(id) };
    if ((entry.updatedAt || 0) !== expected) throw new Error('다른 화면에서 수정한 보관본입니다. 목록을 다시 여세요.');
    const directory = await entryFolder(config, id);
    const title = changes.title === undefined ? entry.title : safeText(String(changes.title).trim(), 200, '제목');
    if (changes.title !== undefined && !title) throw new Error('제목을 입력하세요.');
    const memoSource = changes.memo !== undefined ? changes.memo : changes.note !== undefined ? changes.note : (entry.memo ?? entry.note ?? '');
    const memo = safeText(memoSource, 20000, '메모');
    const note = memo.slice(0, 20000);
    const now = Math.max(Date.now(), expected + 1);
    const deletedAt = changes.trash === undefined ? entry.deletedAt || 0 : changes.trash ? now : 0;
    edits.set(id, { id, title, note, memo, ...(entry.password ? { password: entry.password } : {}), updatedAt: now, deletedAt });
    if (changes.title === undefined && changes.memo === undefined && changes.note === undefined) return writeEdits(config, edits);
    const oldNote = await readNoteFile(directory);
    if (changes.expectedNote !== undefined && oldNote !== changes.expectedNote) {
      throw new Error('다른 앱에서 NOTE.md를 바꿨습니다. 메모를 다시 열어주세요.');
    }
    const nextNote = archiveMemoMarkdown({ title, url: original.url, createdAt: original.createdAt, memo });
    await writeText(directory, NOTE_FILE, nextNote);
    try { await writeEdits(config, edits); }
    catch (error) {
      if (await readNoteFile(directory).catch(()=>null) === nextNote) {
        await (oldNote === null ? directory.removeEntry(NOTE_FILE) : writeText(directory, NOTE_FILE, oldNote)).catch(()=>{});
      }
      throw error;
    }
  });
}
export async function connectLibrary({ shared = false } = {}) {
  if (!window.showDirectoryPicker) throw new Error('데스크톱 Chrome의 폴더 연결이 필요합니다.');
  shared = privateContext && shared;
  const folderName = shared ? regularFolder : DATA_FOLDER;
  // Invoke picker before awaiting anything else to preserve the user's gesture.
  const picked = window.showDirectoryPicker({ id: 'url-drawer-archives', mode: 'readwrite' });
  const root = await picked;
  return localLock(async () => {
    if (root.name === (folderName === regularFolder ? privateFolder : regularFolder)) {
      throw new Error('다른 모드의 보관 폴더입니다. 상위 폴더를 선택하세요.');
    }
    let handle;
    try { handle = root.name === folderName ? root : await root.getDirectoryHandle(folderName,{create:!shared}); }
    catch (error) {
      if (shared && error.name === 'NotFoundError') throw new Error('일반 창에서 연결한 url-drawer-data 폴더나 그 상위 폴더를 선택하세요.');
      throw error;
    }
    const previous = await libraryConfig();
    const sameFolder = previous?.handle && await handle.isSameEntry(previous.handle);
    const config = { handle, name: `${root.name === folderName ? '' : `${root.name}/`}${folderName}`, connectedAt: Date.now(), ...(shared ? {shared:true} : {}),
      ...(sameFolder && previous.transferIntegrity ? { transferIntegrity: previous.transferIntegrity } : {}) };
    await libraryPermission(config);
    try { await libraryIndex(config); }
    catch (error) {
      if (error.name !== 'NotFoundError') throw error;
      if (shared) throw new Error('일반 창에서 연결한 보관 폴더의 목록을 찾지 못했어요.');
      const entries = [];
      const archives = await handle.getDirectoryHandle('archives', { create: true }); let scanned = 0;
      for await (const [name, directory] of archives.entries()) {
        if (++scanned > MAX_ENTRIES) throw new Error('목록 복구 항목 제한 초과');
        if (directory.kind !== 'directory' || !/^[a-f0-9-]{36}$/.test(name)) continue;
        try { const entry = cleanEntry(await readJson(directory, 'entry.json')); if (entry.id !== name) throw new Error('아카이브 ID 불일치'); entries.push(entry); }
        catch (error) { if (error.name !== 'NotFoundError') throw error; /* Interrupted, unpublished capture. */ }
      }
      await writeJson(handle, 'library.json', { app: 'url-drawer-library', version: 1, entries: entries.sort((a, b) => b.createdAt - a.createdAt), updatedAt: Date.now() });
    }
    if (privateContext) privateConfig = config;
    else await storeLocalConfig('archive-library', config);
    return config;
  });
}
export async function syncLibraryTransfer(config = null, { initializeOnly = false } = {}) {
  if (privateContext) throw new Error('PC 이전은 일반 창의 보관함에서 실행하세요.');
  config ||= await libraryConfig();
  return lock(async () => {
    await libraryPermission(config);
    const current = await libraryConfig();
    if (!current?.handle || !await current.handle.isSameEntry(config.handle)) throw new Error('연결 폴더가 바뀌었습니다. 이동 준비를 다시 실행하세요.');
    let existing;
    try {
      if (initializeOnly) {
        await config.handle.getFileHandle('transfer.json');
        return null;
      }
      existing = await readTransfer(config.handle);
    }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
    if (existing !== undefined) {
      await validateMigration(existing);
      if (JSON.parse(existing).integrity !== current.transferIntegrity) throw new Error('폴더에 다른 서랍 자료가 있습니다. 먼저 서랍 자료를 가져온 뒤 이동 준비를 실행하세요.');
    }
    const index = await captureIndex(config);
    const transfer = await rpc('transferExport');
    await writeJson(config.handle, 'transfer.json', transfer);
    await storeLocalConfig('archive-library', { ...current, transferIntegrity: transfer.integrity });
    const next = { ...index, transferSavedAt: Date.now(), updatedAt: Date.now() };
    await writeJson(config.handle, 'library.json', next);
    const file = await config.handle.getFileHandle('README.txt', { create: true }), writer = await file.createWritable();
    await writer.write('URL 서랍 자료 폴더\n\n이 url-drawer-data 폴더 전체를 복사하세요. archives의 HTML·이미지·음성·영상과 library.json, transfer.json을 함께 옮깁니다.\n새 컴퓨터에서 URL 서랍 → 아카이브 → 폴더 연결 → 복사한 폴더 선택 → 서랍 자료 가져오기를 누르세요.\n현재 링크·메모·폴더·탭 묶음·복구본·설정을 최신으로 담으려면 복사 직전에 “이동 준비 · 전체 자료 저장”을 누르세요. 현재 열린 탭은 먼저 탭 묶음으로 저장하세요.\n기존 서랍 자료는 병합합니다. 페이지, 메모, 이전 JSON은 일반 파일입니다. 보관본 비밀번호는 archive-passwords.json에 암호화되어 있으며 새 PC에서도 같은 마스터 비밀번호로 열 수 있습니다.\n'); await writer.close();
    return { archives: index.entries.length, records: transfer.records.length, at: next.transferSavedAt };
  });
}
function checkLibrarySpace(index) {
  if (index.entries.length >= MAX_ENTRIES) throw new Error('아카이브는 폴더당 2,000개까지입니다. 새 폴더를 연결하세요.');
}
export async function openLibraryCapture(config) {
  await currentFolder(config);
  checkLibrarySpace(await captureIndex(config));
  const parent = await config.handle.getDirectoryHandle('archives', { create: true }), id = crypto.randomUUID();
  try { await parent.getDirectoryHandle(id); throw new Error('아카이브 ID가 겹칩니다. 다시 저장하세요.'); }
  catch (error) { if (error.name !== 'NotFoundError') throw error; }
  const directory = await parent.getDirectoryHandle(id, { create: true });
  let prepared = false;
  return {
    directory,
    async discard() {
      if (!prepared) await parent.removeEntry(id, { recursive: true }).catch(() => {});
    },
    async publish({ title, url, totalBytes, saved, failed, excluded, memo }, signal) {
      signal?.throwIfAborted();
      await currentFolder(config);
      const latest = await captureIndex(config);
      checkLibrarySpace(latest);
      const entry = cleanEntry({ id, title, url, createdAt: Date.now(), bytes: totalBytes, saved, failed, excluded });
      memo = safeText(memo || '', 20000, '메모');
      await writeText(directory, NOTE_FILE, archiveMemoMarkdown({ ...entry, memo }));
      await writeJson(directory, 'entry.json', entry);
      if (memo) {
        const edits = await archiveEdits(config);
        edits.set(id, { id, title: entry.title, note: memo, memo, updatedAt: entry.createdAt, deletedAt: 0 });
        await writeEdits(config, edits);
        Object.assign(entry, { note: memo, memo, updatedAt: entry.createdAt, deletedAt: 0 });
      }
      prepared = true;
      await writeJson(config.handle, 'library.json', { ...latest, entries: [entry, ...latest.entries], updatedAt: Date.now() });
      return entry;
    },
  };
}
export async function saveToLibrary(plan, options = {}) {
  const config = await libraryConfig();
  const result = await localLock(async () => {
    options.signal?.throwIfAborted();
    const capture = await openLibraryCapture(config);
    try {
      const report = await saveArchive(plan, null, { ...options, writer: new DirectoryWriter(capture.directory) });
      const publish = () => capture.publish({ ...report, url: plan.url, excluded: report.excluded.length, memo: options.memo }, options.signal);
      const entry = config.shared ? await withRegularArchiveLock(publish, options.signal) : await publish();
      return { ...report, entry };
    } catch (error) {
      await capture.discard();
      throw error;
    }
  }, options.signal);
  try { if (!privateContext) await syncLibraryTransfer(config, { initializeOnly: true }); }
  catch (error) { result.transferError = error.message; }
  return result;
}
export async function archiveDirectory(id, config = null) {
  config ||= await libraryConfig(); const index = await libraryIndex(config), entry = index.entries.find(entry => entry.id === id);
  if (!entry) throw new Error('아카이브를 목록에서 찾지 못했습니다.');
  if (entry.deletedAt) throw new Error('휴지통에 있는 보관본입니다. 아카이브의 휴지통에서 복원하세요.');
  return { entry, directory: await (await config.handle.getDirectoryHandle('archives')).getDirectoryHandle(entry.id), config };
}
export async function inspectLibrary(config = null, onProgress = () => {}) {
  config ||= await libraryConfig(); const index = await libraryIndex(config), issues = [];
  if (!index.entries.length) return { entries: 0, issues };
  const archives = await config.handle.getDirectoryHandle('archives');
  for (const [position, entry] of index.entries.entries()) {
    onProgress(position + 1, index.entries.length);
    try {
      const directory = await archives.getDirectoryHandle(entry.id);
      const report = await readJson(directory, 'archive-report.json', ARCHIVE_LIMITS.report);
      if (report.app !== 'url-drawer' || !Array.isArray(report.resources) || report.resources.length > 2000) throw new Error('리소스 보고서 오류');
      await archiveFile(directory, 'index.html');
      const saved = report.resources.filter(resource => resource.status === 'saved');
      if (report.document) saved.unshift(report.document);
      if (report.mhtml?.status === 'saved') saved.push({ ...report.mhtml, path: 'page.mhtml' });
      for (const resource of saved) {
        safeArchivePath(resource.path); const file = await (await archiveFile(directory, resource.path)).getFile();
        if (file.size !== resource.bytes) { issues.push(`${entry.title}: ${resource.path} 크기 불일치`); continue; }
        if (resource.crc32 !== undefined) {
          const reader = file.stream().getReader(); let crc = 0;
          try { for (;;) { const chunk = await reader.read(); if (chunk.done) break; crc = crc32(chunk.value, crc); } }
          finally { reader.releaseLock(); }
          if (crc !== resource.crc32) issues.push(`${entry.title}: ${resource.path} 검증값 불일치`);
        }
      }
    } catch (error) { issues.push(`${entry.title}: ${error.message}`); }
  }
  return { entries: index.entries.length, issues };
}
export async function previewLibraryTransfer() {
  const config = await libraryConfig(); await libraryPermission(config);
  const raw = await readTransfer(config.handle); await validateMigration(raw);
  const inspection = await inspectLibrary(config);
  if (inspection.issues.length) throw new Error(`아카이브 파일이 누락·변경되었습니다. ${inspection.issues.slice(0, 5).join(' / ')}`);
  const preview = await rpc('transferImport', { raw, apply: false });
  return { raw, handle: config.handle, preview, archives: inspection.entries };
}
export function importLibraryTransfer(reviewed, restoreSettings) {
  return lock(async () => {
    const fresh = await previewLibraryTransfer();
    if (fresh.raw !== reviewed.raw || !await fresh.handle.isSameEntry(reviewed.handle)) throw new Error('확인 후 자료 또는 연결 폴더가 변경되었습니다. 다시 확인하세요.');
    const result = await rpc('transferImport', { raw: fresh.raw, apply: true, restoreSettings });
    const config = await libraryConfig();
    await storeLocalConfig('archive-library', { ...config, transferIntegrity: JSON.parse(fresh.raw).integrity });
    return result;
  });
}
