/**
 * @fileoverview Incremental AES-256-GCM encrypted offline-archive sync,
 * comprehensive single-file ZIP backup bundles, and closed-tab note file sync.
 *
 * Bridges File System Access API directories (`url-drawer-data/` offline pages
 * and `최근 닫은 탭.txt`) with encrypted Cloud Folder Sync, Local Folder Backup,
 * and downloadable `.zip` comprehensive backup bundles.
 */

import { safeArchivePath } from './directory-writer.js';
import { urlInfo } from './core.js';
import {
  VAULT_ITERATIONS,
  createVaultKeySession,
  decryptVaultBytes,
  encryptVaultBytes,
} from './crypto-vault.js';
import { localConfig } from './local-backup.js';
import { libraryConfig } from './archive-library.js';
import { appendClosedUrls, folderKey as closedFolderKey, noteName as closedNoteName } from './closed-tab-note.js';
import { MAX_CLOSED_NOTE_URLS } from './full-snapshot.js';
import { ZipWriter, readZipStore } from './zip.js';

export const SYNC_ARCHIVES_SUBDIR = 'url-drawer-sync-archives';
export const BACKUP_ARCHIVES_SUBDIR = 'url-drawer-backup-archives';

const ARCHIVE_INDEX_FILE = 'archive-index.udv';
const ARCHIVE_PACK_MAGIC = new Uint8Array([0x55, 0x44, 0x41, 0x31]); // 'UDA1'
const MAX_PACK_FILES = 2000;
const MAX_SINGLE_ARCHIVE_BYTES = 256 * 1024 * 1024; // 256 MiB per archived page entry
const MAX_CLOSED_NOTE_BYTES = 4 * 1024 * 1024;
const UUID_PATTERN = /^[a-f0-9-]{36}$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

async function hasReadWritePermission(handle, prompt = false) {
  if (!handle) return false;
  try {
    const status = prompt
      ? await handle.requestPermission({ mode: 'readwrite' })
      : await handle.queryPermission({ mode: 'readwrite' });
    return status === 'granted';
  } catch {
    return false;
  }
}

async function readOptionalJsonFile(dirHandle, name) {
  try {
    const fileHandle = await dirHandle.getFileHandle(name);
    const file = await fileHandle.getFile();
    return JSON.parse(await file.text());
  } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
}

async function readOptionalBytesFile(dirHandle, name) {
  try {
    const fileHandle = await dirHandle.getFileHandle(name);
    const file = await fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
}

async function writeBytesFile(dirHandle, name, data) {
  const fileHandle = await dirHandle.getFileHandle(name, { create: true });
  const writer = await fileHandle.createWritable();
  try {
    await writer.write(data);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

async function writeTextFile(dirHandle, name, text) {
  await writeBytesFile(dirHandle, name, encoder.encode(text));
}

async function entryExists(dirHandle, name) {
  try {
    await dirHandle.getFileHandle(name);
    return true;
  } catch (error) {
    if (error?.name === 'NotFoundError') return false;
    throw error;
  }
}

/**
 * Reads unique HTTP(S) URLs from the connected `최근 닫은 탭.txt` folder if available.
 * Never throws when the folder is disconnected or lacks permission.
 *
 * @param {{ prompt?: boolean, dirHandle?: FileSystemDirectoryHandle }} [options]
 */
export async function readClosedNoteUrlsFromFolder({ prompt = false, dirHandle = null } = {}) {
  const handle = dirHandle || await localConfig(closedFolderKey).catch(() => null);
  if (!handle) return { connected: false, granted: false, urls: [], name: '' };
  const granted = await hasReadWritePermission(handle, prompt);
  if (!granted) return { connected: true, granted: false, urls: [], name: handle.name || '' };
  try {
    const fileHandle = await handle.getFileHandle(closedNoteName);
    const file = await fileHandle.getFile();
    const slice = file.size > MAX_CLOSED_NOTE_BYTES ? file.slice(file.size - MAX_CLOSED_NOTE_BYTES) : file;
    const text = await slice.text();
    const seen = new Set();
    const urls = [];
    for (const line of text.split(/\r?\n/)) {
      if (urls.length >= MAX_CLOSED_NOTE_URLS) break;
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const normalized = urlInfo(trimmed).url;
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        urls.push(normalized);
      } catch {
        /* 유효하지 않은 줄은 건너뜁니다. */
      }
    }
    return { connected: true, granted: true, urls, name: handle.name || '' };
  } catch (error) {
    if (error?.name === 'NotFoundError') {
      return { connected: true, granted: true, urls: [], name: handle.name || '' };
    }
    return { connected: true, granted: false, urls: [], name: handle.name || '' };
  }
}

/**
 * Merges restored closed-tab URLs into the connected `최근 닫은 탭.txt` folder without duplicates.
 *
 * @param {Array<string>} urls
 * @param {{ prompt?: boolean, dirHandle?: FileSystemDirectoryHandle }} [options]
 */
export async function mergeClosedNoteUrlsIntoFolder(urls, { prompt = false, dirHandle = null } = {}) {
  if (!Array.isArray(urls) || !urls.length) {
    return { merged: 0, connected: false, granted: false };
  }
  const handle = dirHandle || await localConfig(closedFolderKey).catch(() => null);
  if (!handle) return { merged: 0, connected: false, granted: false };
  const granted = await hasReadWritePermission(handle, prompt);
  if (!granted) return { merged: 0, connected: true, granted: false };
  const merged = await appendClosedUrls(handle, urls);
  return { merged, connected: true, granted: true };
}

/**
 * Reads the offline archive library manifest summary if connected and permitted.
 *
 * @param {{ prompt?: boolean, libraryHandle?: FileSystemDirectoryHandle, folderName?: string }} [options]
 */
export async function readArchiveLibrarySummary({ prompt = false, libraryHandle = null, folderName = '' } = {}) {
  const cfg = libraryHandle ? { handle: libraryHandle, name: folderName || libraryHandle.name || 'url-drawer-data' } : await libraryConfig().catch(() => null);
  if (!cfg?.handle) return { connected: false, granted: false, handle: null, folderName: '', manifest: null };
  const granted = await hasReadWritePermission(cfg.handle, prompt);
  if (!granted) return { connected: true, granted: false, handle: cfg.handle, folderName: cfg.name || '', manifest: null };

  const lib = await readOptionalJsonFile(cfg.handle, 'library.json');
  if (!lib || lib.app !== 'url-drawer-library' || !Array.isArray(lib.entries)) {
    return { connected: true, granted: true, handle: cfg.handle, folderName: cfg.name || '', manifest: null };
  }
  const editsDoc = await readOptionalJsonFile(cfg.handle, 'archive-edits.json').catch(() => null);
  const editsMap = new Map(Array.isArray(editsDoc?.edits) ? editsDoc.edits.map(e => [e.id, e]) : []);
  const hasPasswords = await entryExists(cfg.handle, 'archive-passwords.json');
  const entries = lib.entries
    .filter(e => e && UUID_PATTERN.test(e.id))
    .map(e => {
      const edit = editsMap.get(e.id);
      return {
        id: e.id,
        title: String(edit?.title || e.title || '').slice(0, 200),
        url: e.url,
        createdAt: Number(e.createdAt) || 0,
        updatedAt: Number(edit?.updatedAt) || Number(e.createdAt) || 0,
        deletedAt: Number(edit?.deletedAt) || 0,
        bytes: Number(e.bytes) || 0,
      };
    });
  return {
    connected: true,
    granted: true,
    handle: cfg.handle,
    folderName: cfg.name || 'url-drawer-data',
    manifest: {
      folderName: cfg.name || 'url-drawer-data',
      entryCount: entries.length,
      totalBytes: entries.reduce((sum, item) => sum + item.bytes, 0),
      hasPasswords,
      entries,
    },
  };
}

/**
 * Recursively packs all files under a single archive directory (`archives/<uuid>`)
 * into the compact binary `UDA1` format.
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 */
export async function packDirectoryToBytes(dirHandle) {
  const files = [];
  let totalFileBytes = 0;

  async function walk(handle, prefix = '') {
    for await (const [name, child] of handle.entries()) {
      const relPath = prefix ? `${prefix}/${name}` : name;
      if (child.kind === 'directory') {
        await walk(child, relPath);
      } else if (child.kind === 'file') {
        safeArchivePath(relPath);
        if (files.length >= MAX_PACK_FILES) {
          throw new Error(`아카이브 파일 수가 상한(${MAX_PACK_FILES}개)을 초과했습니다.`);
        }
        const file = await child.getFile();
        const data = new Uint8Array(await file.arrayBuffer());
        totalFileBytes += data.byteLength;
        if (totalFileBytes > MAX_SINGLE_ARCHIVE_BYTES) {
          throw new Error('단일 오프라인 보관 페이지가 256MB를 초과해 암호화 동기화에서 건너뜁니다.');
        }
        files.push({ path: relPath, pathBytes: encoder.encode(relPath), data });
      }
    }
  }

  await walk(dirHandle);
  files.sort((a, b) => a.path.localeCompare(b.path));

  let outLen = 8;
  for (const item of files) {
    outLen += 4 + item.pathBytes.byteLength + 8 + item.data.byteLength;
  }
  const out = new Uint8Array(outLen);
  out.set(ARCHIVE_PACK_MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, files.length, true);

  let offset = 8;
  for (const item of files) {
    view.setUint32(offset, item.pathBytes.byteLength, true);
    offset += 4;
    out.set(item.pathBytes, offset);
    offset += item.pathBytes.byteLength;
    view.setBigUint64(offset, BigInt(item.data.byteLength), true);
    offset += 8;
    out.set(item.data, offset);
    offset += item.data.byteLength;
  }

  return { bytes: out, fileCount: files.length, totalBytes: totalFileBytes };
}

/**
 * Unpacks a `UDA1` binary archive entry safely into `targetDirHandle`.
 *
 * @param {Uint8Array} packedBytes
 * @param {FileSystemDirectoryHandle} targetDirHandle
 */
export async function unpackBytesToDirectory(packedBytes, targetDirHandle) {
  if (!(packedBytes instanceof Uint8Array) || packedBytes.byteLength < 8) {
    throw new Error('손상된 아카이브 팩(UDA1)입니다.');
  }
  for (let i = 0; i < 4; i++) {
    if (packedBytes[i] !== ARCHIVE_PACK_MAGIC[i]) {
      throw new Error('URL 서랍 아카이브 팩(UDA1) 시그니처가 일치하지 않습니다.');
    }
  }
  const view = new DataView(packedBytes.buffer, packedBytes.byteOffset, packedBytes.byteLength);
  const fileCount = view.getUint32(4, true);
  if (fileCount > MAX_PACK_FILES) {
    throw new Error('아카이브 팩의 파일 수가 허용 상한을 초과했습니다.');
  }

  let offset = 8;
  let totalBytes = 0;
  for (let i = 0; i < fileCount; i++) {
    if (offset + 4 > packedBytes.byteLength) throw new Error('아카이브 팩 경로 헤더가 손상되었습니다.');
    const pathLen = view.getUint32(offset, true);
    offset += 4;
    if (pathLen === 0 || pathLen > 512 || offset + pathLen + 8 > packedBytes.byteLength) {
      throw new Error('아카이브 팩 경로 길이가 올바르지 않습니다.');
    }
    const relPath = decoder.decode(packedBytes.subarray(offset, offset + pathLen));
    safeArchivePath(relPath);
    offset += pathLen;
    const dataLenBig = view.getBigUint64(offset, true);
    offset += 8;
    const dataLen = Number(dataLenBig);
    if (!Number.isSafeInteger(dataLen) || dataLen < 0 || offset + dataLen > packedBytes.byteLength) {
      throw new Error('아카이브 팩 파일 데이터가 손상되었습니다.');
    }
    const data = packedBytes.subarray(offset, offset + dataLen);
    offset += dataLen;
    totalBytes += dataLen;

    const parts = relPath.split('/');
    let dir = targetDirHandle;
    for (let p = 0; p < parts.length - 1; p++) {
      dir = await dir.getDirectoryHandle(parts[p], { create: true });
    }
    await writeBytesFile(dir, parts[parts.length - 1], data);
  }
  if (offset !== packedBytes.byteLength) {
    throw new Error('아카이브 팩 끝에 예상치 못한 잔여 데이터가 있습니다.');
  }
  return { fileCount, totalBytes };
}

function entryVersionTag(entry, edit) {
  return `${entry.bytes}:${entry.createdAt}:${edit?.updatedAt || 0}:${edit?.deletedAt || 0}`;
}

/**
 * Incrementally encrypts and mirrors the local offline archive library
 * (`library.json`, `archive-edits.json`, `archive-passwords.json`, and `archives/<uuid>/*`)
 * into `<targetDirHandle>/<subdir>/` using AES-256-GCM binary vaults.
 * Unchanged archive entries already present in `<subdir>` are skipped.
 *
 * @param {FileSystemDirectoryHandle} targetDirHandle
 * @param {string} passphrase
 * @param {object} [options]
 */
export async function pushEncryptedArchives(targetDirHandle, passphrase, {
  sourceDirHandle = null,
  subdir = SYNC_ARCHIVES_SUBDIR,
  iterations = VAULT_ITERATIONS,
  onProgress = () => {},
} = {}) {
  const srcHandle = sourceDirHandle || (await libraryConfig().catch(() => null))?.handle;
  if (!srcHandle) {
    return { total: 0, uploaded: 0, skipped: 0, failed: [], totalBytes: 0 };
  }
  const lib = await readOptionalJsonFile(srcHandle, 'library.json');
  if (!lib || lib.app !== 'url-drawer-library' || !Array.isArray(lib.entries)) {
    return { total: 0, uploaded: 0, skipped: 0, failed: [], totalBytes: 0 };
  }
  const editsDoc = await readOptionalJsonFile(srcHandle, 'archive-edits.json').catch(() => null);
  const passwordsDoc = await readOptionalJsonFile(srcHandle, 'archive-passwords.json').catch(() => null);
  const editsMap = new Map(Array.isArray(editsDoc?.edits) ? editsDoc.edits.map(e => [e.id, e]) : []);

  const destSubdir = await targetDirHandle.getDirectoryHandle(subdir, { create: true });
  const session = await createVaultKeySession(passphrase, { iterations });

  // Inspect existing remote index for incremental skip
  let previousVersions = {};
  const existingIndexBytes = await readOptionalBytesFile(destSubdir, ARCHIVE_INDEX_FILE);
  if (existingIndexBytes) {
    try {
      const opened = await decryptVaultBytes(existingIndexBytes, passphrase);
      const parsed = JSON.parse(decoder.decode(opened.bytes));
      if (parsed?.app === 'url-drawer-archive-sync' && parsed.entryVersions) {
        previousVersions = parsed.entryVersions;
      }
    } catch {
      /* 비밀번호가 바뀌었거나 기존 인덱스를 읽지 못하면 전체 항목을 새로 암호화합니다. */
    }
  }

  let archivesRoot = null;
  try {
    archivesRoot = await srcHandle.getDirectoryHandle('archives');
  } catch (error) {
    if (error?.name !== 'NotFoundError') throw error;
  }

  const nextVersions = {};
  let uploaded = 0;
  let skipped = 0;
  let totalBytes = 0;
  const failed = [];
  const entries = lib.entries.filter(e => e && UUID_PATTERN.test(e.id));

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const edit = editsMap.get(entry.id);
    const tag = entryVersionTag(entry, edit);
    const vaultName = `${entry.id}.udv`;
    onProgress({ current: i + 1, total: entries.length, title: edit?.title || entry.title, mode: 'push' });

    if (previousVersions[entry.id] === tag && await entryExists(destSubdir, vaultName)) {
      nextVersions[entry.id] = tag;
      skipped++;
      continue;
    }
    if (!archivesRoot) {
      failed.push({ id: entry.id, title: entry.title, reason: 'archives 폴더를 찾을 수 없습니다.' });
      continue;
    }
    try {
      const entryDir = await archivesRoot.getDirectoryHandle(entry.id);
      const packed = await packDirectoryToBytes(entryDir);
      const encrypted = await encryptVaultBytes(packed.bytes, session, {
        purpose: 'archive-sync',
        entryId: entry.id,
      });
      await writeBytesFile(destSubdir, vaultName, encrypted);
      nextVersions[entry.id] = tag;
      uploaded++;
      totalBytes += encrypted.byteLength;
    } catch (error) {
      failed.push({ id: entry.id, title: entry.title, reason: error.message });
    }
  }

  const indexPayload = {
    app: 'url-drawer-archive-sync',
    version: 1,
    updatedAt: Date.now(),
    library: lib,
    edits: editsDoc || null,
    passwords: passwordsDoc || null,
    entryVersions: nextVersions,
  };
  const encryptedIndex = await encryptVaultBytes(encoder.encode(JSON.stringify(indexPayload)), session, {
    purpose: 'archive-sync',
    entryId: '__archive_index__',
  });
  await writeBytesFile(destSubdir, ARCHIVE_INDEX_FILE, encryptedIndex);
  totalBytes += encryptedIndex.byteLength;

  return { total: entries.length, uploaded, skipped, failed, totalBytes };
}

/**
 * Inspects an encrypted archive sync folder without modifying the local library.
 *
 * @param {FileSystemDirectoryHandle} targetDirHandle
 * @param {string} passphrase
 * @param {{ subdir?: string }} [options]
 */
export async function inspectEncryptedArchives(targetDirHandle, passphrase, { subdir = SYNC_ARCHIVES_SUBDIR } = {}) {
  let subHandle;
  try {
    subHandle = await targetDirHandle.getDirectoryHandle(subdir);
  } catch (error) {
    if (error?.name === 'NotFoundError') {
      return { present: false, entryCount: 0, totalBytes: 0, hasPasswords: false, entries: [] };
    }
    throw error;
  }
  const indexBytes = await readOptionalBytesFile(subHandle, ARCHIVE_INDEX_FILE);
  if (!indexBytes) {
    return { present: false, entryCount: 0, totalBytes: 0, hasPasswords: false, entries: [] };
  }
  const opened = await decryptVaultBytes(indexBytes, passphrase);
  const parsed = JSON.parse(decoder.decode(opened.bytes));
  if (parsed?.app !== 'url-drawer-archive-sync' || !Array.isArray(parsed?.library?.entries)) {
    throw new Error('암호화된 오프라인 보관함 인덱스 형식이 올바르지 않습니다.');
  }
  const entries = parsed.library.entries.filter(e => e && UUID_PATTERN.test(e.id));
  return {
    present: true,
    updatedAt: Number(parsed.updatedAt) || 0,
    entryCount: entries.length,
    totalBytes: entries.reduce((sum, e) => sum + (Number(e.bytes) || 0), 0),
    hasPasswords: Boolean(parsed.passwords),
    entries,
  };
}

/**
 * Shared merge core that decrypts archive index + entries from any source
 * (`readVaultBytes(fileName)`) and merges them non-destructively into `destDirHandle`.
 */
async function mergeEncryptedArchivesIntoLibrary({
  readVaultBytes,
  passphrase,
  destDirHandle,
  onProgress = () => {},
}) {
  const indexBytes = await readVaultBytes(ARCHIVE_INDEX_FILE);
  if (!indexBytes) {
    return { present: false, total: 0, restored: 0, skipped: 0, failed: [], editsMerged: 0, passwordsRestored: false, passwordFileSkipped: false };
  }
  const openedIndex = await decryptVaultBytes(indexBytes, passphrase);
  const indexSession = await createVaultKeySession(passphrase, {
    iterations: openedIndex.header.iterations,
    masterSalt: openedIndex.header.masterSalt,
  });
  const remote = JSON.parse(decoder.decode(openedIndex.bytes));
  if (remote?.app !== 'url-drawer-archive-sync' || !Array.isArray(remote?.library?.entries)) {
    throw new Error('암호화된 오프라인 보관함 인덱스 형식이 올바르지 않습니다.');
  }

  const localLib = await readOptionalJsonFile(destDirHandle, 'library.json') || {
    app: 'url-drawer-library',
    version: 1,
    entries: [],
    updatedAt: Date.now(),
  };
  const localEditsDoc = await readOptionalJsonFile(destDirHandle, 'archive-edits.json').catch(() => null);
  const localById = new Map((localLib.entries || []).map(e => [e.id, e]));
  const localEditsMap = new Map(Array.isArray(localEditsDoc?.edits) ? localEditsDoc.edits.map(e => [e.id, e]) : []);
  const remoteEditsMap = new Map(Array.isArray(remote.edits?.edits) ? remote.edits.edits.map(e => [e.id, e]) : []);
  const archivesRoot = await destDirHandle.getDirectoryHandle('archives', { create: true });

  const remoteEntries = remote.library.entries.filter(e => e && UUID_PATTERN.test(e.id));
  let restored = 0;
  let skipped = 0;
  const failed = [];

  for (let i = 0; i < remoteEntries.length; i++) {
    const entry = remoteEntries[i];
    const remoteEdit = remoteEditsMap.get(entry.id);
    onProgress({ current: i + 1, total: remoteEntries.length, title: remoteEdit?.title || entry.title, mode: 'pull' });

    let alreadyPresentLocally = false;
    if (localById.has(entry.id)) {
      try {
        const localEntryDir = await archivesRoot.getDirectoryHandle(entry.id);
        if (await entryExists(localEntryDir, 'entry.json')) {
          const localEdit = localEditsMap.get(entry.id);
          if (!remoteEdit || (localEdit?.updatedAt || 0) >= (remoteEdit.updatedAt || 0)) {
            alreadyPresentLocally = true;
          }
        }
      } catch {
        alreadyPresentLocally = false;
      }
    }
    if (alreadyPresentLocally) {
      skipped++;
      continue;
    }

    try {
      const vaultBytes = await readVaultBytes(`${entry.id}.udv`);
      if (!vaultBytes) {
        failed.push({ id: entry.id, title: entry.title, reason: '암호화 보관 파일을 찾지 못했습니다.' });
        continue;
      }
      const decrypted = await decryptVaultBytes(vaultBytes, indexSession);
      const entryDir = await archivesRoot.getDirectoryHandle(entry.id, { create: true });
      await unpackBytesToDirectory(decrypted.bytes, entryDir);
      localById.set(entry.id, entry);
      restored++;
    } catch (error) {
      failed.push({ id: entry.id, title: entry.title, reason: error.message });
    }
  }

  // Merge library.json (preserve all local entries + add restored ones, newest first)
  const mergedEntries = [...localById.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  await writeTextFile(destDirHandle, 'library.json', JSON.stringify({
    ...localLib,
    app: 'url-drawer-library',
    version: 1,
    entries: mergedEntries,
    updatedAt: Date.now(),
  }));

  // Merge archive-edits.json (newer updatedAt wins, never overwrites newer local edits)
  let editsMerged = 0;
  for (const [id, remoteEdit] of remoteEditsMap.entries()) {
    const localEdit = localEditsMap.get(id);
    if (!localEdit || (remoteEdit.updatedAt || 0) > (localEdit.updatedAt || 0)) {
      localEditsMap.set(id, remoteEdit);
      editsMerged++;
    }
  }
  if (localEditsMap.size) {
    await writeTextFile(destDirHandle, 'archive-edits.json', JSON.stringify({
      app: 'url-drawer-archive-edits',
      version: 1,
      edits: [...localEditsMap.values()],
    }));
  }

  // Restore archive-passwords.json non-destructively (only if not yet present locally)
  let passwordsRestored = false;
  let passwordFileSkipped = false;
  if (remote.passwords) {
    const localHasPasswords = await entryExists(destDirHandle, 'archive-passwords.json');
    if (!localHasPasswords) {
      await writeTextFile(destDirHandle, 'archive-passwords.json', JSON.stringify(remote.passwords));
      passwordsRestored = true;
    } else {
      passwordFileSkipped = true;
    }
  }

  return {
    present: true,
    total: remoteEntries.length,
    restored,
    skipped,
    failed,
    editsMerged,
    passwordsRestored,
    passwordFileSkipped,
  };
}

/**
 * Pulls and decrypts offline archive pages from `<targetDirHandle>/<subdir>/`
 * into the user's connected local archive library (`destDirHandle`).
 *
 * @param {FileSystemDirectoryHandle} targetDirHandle
 * @param {string} passphrase
 * @param {object} [options]
 */
export async function pullEncryptedArchives(targetDirHandle, passphrase, {
  destDirHandle = null,
  subdir = SYNC_ARCHIVES_SUBDIR,
  onProgress = () => {},
} = {}) {
  const dest = destDirHandle || (await libraryConfig().catch(() => null))?.handle;
  if (!dest) throw new Error('오프라인 보관함을 복원할 로컬 보관 폴더를 먼저 연결하세요.');
  let subHandle;
  try {
    subHandle = await targetDirHandle.getDirectoryHandle(subdir);
  } catch (error) {
    if (error?.name === 'NotFoundError') {
      return { present: false, total: 0, restored: 0, skipped: 0, failed: [], editsMerged: 0, passwordsRestored: false, passwordFileSkipped: false };
    }
    throw error;
  }
  return mergeEncryptedArchivesIntoLibrary({
    readVaultBytes: name => readOptionalBytesFile(subHandle, name),
    passphrase,
    destDirHandle: dest,
    onProgress,
  });
}

/**
 * Builds a single downloadable `.zip` comprehensive backup bundle containing:
 *  - `url-drawer-bundle.json` (bundle manifest)
 *  - `backup-vault.json` (AES-256-GCM encrypted full snapshot of DB/settings/secret vault/closed tabs)
 *  - `archives/archive-index.udv` + `archives/<uuid>.udv` (AES-256-GCM encrypted offline archive pages)
 *
 * @param {object} params
 */
export async function buildComprehensiveZipBlob({
  vaultJsonText,
  passphrase,
  sourceDirHandle = null,
  includeArchives = true,
  iterations = VAULT_ITERATIONS,
  onProgress = () => {},
}) {
  const chunks = [];
  const sink = {
    async write(data) { chunks.push(new Uint8Array(data)); },
    async close() {},
    async abort() { chunks.length = 0; },
  };
  const writer = new ZipWriter(sink);
  const srcHandle = includeArchives ? (sourceDirHandle || (await libraryConfig().catch(() => null))?.handle) : null;

  let archiveCount = 0;
  let archiveBytes = 0;
  const failed = [];

  await writer.text('backup-vault.json', vaultJsonText);

  if (srcHandle) {
    const lib = await readOptionalJsonFile(srcHandle, 'library.json');
    if (lib && lib.app === 'url-drawer-library' && Array.isArray(lib.entries) && lib.entries.length) {
      const editsDoc = await readOptionalJsonFile(srcHandle, 'archive-edits.json').catch(() => null);
      const passwordsDoc = await readOptionalJsonFile(srcHandle, 'archive-passwords.json').catch(() => null);
      const editsMap = new Map(Array.isArray(editsDoc?.edits) ? editsDoc.edits.map(e => [e.id, e]) : []);
      const session = await createVaultKeySession(passphrase, { iterations });
      let archivesRoot = null;
      try { archivesRoot = await srcHandle.getDirectoryHandle('archives'); } catch { archivesRoot = null; }

      const entries = lib.entries.filter(e => e && UUID_PATTERN.test(e.id));
      const versions = {};
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const edit = editsMap.get(entry.id);
        onProgress({ current: i + 1, total: entries.length, title: edit?.title || entry.title, mode: 'zip' });
        if (!archivesRoot) {
          failed.push({ id: entry.id, title: entry.title, reason: 'archives 폴더를 찾을 수 없습니다.' });
          continue;
        }
        try {
          const entryDir = await archivesRoot.getDirectoryHandle(entry.id);
          const packed = await packDirectoryToBytes(entryDir);
          const encrypted = await encryptVaultBytes(packed.bytes, session, {
            purpose: 'archive-sync',
            entryId: entry.id,
          });
          await writer.add(`archives/${entry.id}.udv`, new Blob([encrypted]).stream());
          versions[entry.id] = entryVersionTag(entry, edit);
          archiveCount++;
          archiveBytes += encrypted.byteLength;
        } catch (error) {
          failed.push({ id: entry.id, title: entry.title, reason: error.message });
        }
      }

      const indexPayload = {
        app: 'url-drawer-archive-sync',
        version: 1,
        updatedAt: Date.now(),
        library: lib,
        edits: editsDoc || null,
        passwords: passwordsDoc || null,
        entryVersions: versions,
      };
      const encryptedIndex = await encryptVaultBytes(encoder.encode(JSON.stringify(indexPayload)), session, {
        purpose: 'archive-sync',
        entryId: '__archive_index__',
      });
      await writer.add(`archives/${ARCHIVE_INDEX_FILE}`, new Blob([encryptedIndex]).stream());
      archiveBytes += encryptedIndex.byteLength;
    }
  }

  const manifest = {
    app: 'url-drawer-bundle',
    version: 1,
    encrypted: true,
    createdAt: new Date().toISOString(),
    hasArchives: archiveCount > 0,
    archiveCount,
  };
  await writer.text('url-drawer-bundle.json', JSON.stringify(manifest, null, 2));
  const size = await writer.finish();

  return {
    blob: new Blob(chunks, { type: 'application/zip' }),
    size,
    archiveCount,
    archiveBytes,
    failed,
  };
}

/**
 * Unpacks and validates a single-file `.zip` comprehensive backup bundle lazily.
 *
 * @param {Blob | File | Uint8Array | ArrayBuffer} source
 */
export async function unpackComprehensiveZipFile(source) {
  const entries = await readZipStore(source);
  const byName = new Map(entries.map(e => [e.name, e]));
  const manifestEntry = byName.get('url-drawer-bundle.json');
  const vaultEntry = byName.get('backup-vault.json');
  if (!manifestEntry || !vaultEntry) {
    throw new Error('URL 서랍 종합 백업(.zip) 패키지가 아닙니다.');
  }
  const manifest = JSON.parse(await manifestEntry.readText());
  if (manifest?.app !== 'url-drawer-bundle' || manifest.version !== 1) {
    throw new Error('지원하지 않는 URL 서랍 백업 번들 버전입니다.');
  }
  const vaultJsonText = await vaultEntry.readText();
  const archiveEntries = new Map();
  for (const [name, entry] of byName.entries()) {
    if (name.startsWith('archives/')) {
      archiveEntries.set(name.slice('archives/'.length), entry);
    }
  }
  return {
    manifest,
    vaultJsonText,
    archiveEntries,
    hasArchives: archiveEntries.has(ARCHIVE_INDEX_FILE),
  };
}

/**
 * Decrypts and merges offline archive pages from an unpacked comprehensive `.zip` bundle
 * into the user's connected archive library folder.
 *
 * @param {{ archiveEntries: Map<string, { readBytes: () => Promise<Uint8Array> }> }} zipBundle
 * @param {string} passphrase
 * @param {{ destDirHandle?: FileSystemDirectoryHandle, onProgress?: (p: object) => void }} [options]
 */
export async function restoreArchivesFromZipBundle(zipBundle, passphrase, {
  destDirHandle = null,
  onProgress = () => {},
} = {}) {
  const dest = destDirHandle || (await libraryConfig().catch(() => null))?.handle;
  if (!dest) throw new Error('오프라인 보관함을 복원할 로컬 보관 폴더를 먼저 연결하세요.');
  return mergeEncryptedArchivesIntoLibrary({
    readVaultBytes: async name => {
      const entry = zipBundle?.archiveEntries?.get(name);
      return entry ? entry.readBytes() : null;
    },
    passphrase,
    destDirHandle: dest,
    onProgress,
  });
}
